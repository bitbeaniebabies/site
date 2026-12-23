// "Send to mint" bot: watches the deposit address, adds up SOL per wallet,
// mints 1 random NFT per full 0.1 SOL to the sender. Leftover below 0.1 stays.
import { generateSigner, some, publicKey, transactionBuilder } from '@metaplex-foundation/umi';
import { mintV1, fetchCandyMachine } from '@metaplex-foundation/mpl-core-candy-machine';
import { setComputeUnitLimit, addMemo } from '@metaplex-foundation/mpl-toolbox';
import { Connection, PublicKey } from '@solana/web3.js';
import { makeUmi, readConfig, RPC, sleep, rpcOptions } from './common.mjs';
import { analyze, syncHistory, MEMO_PREFIX, LAMPORTS, getParsedTxAny } from '../lib/ledger.mjs';
import { update, transfer, fetchAssetV1, fetchAssetsByCollection } from '@metaplex-foundation/mpl-core';
import { revealList, revealSeed, mintNumberFromName } from './reveal.mjs';
import { syncGuard, burnCollected } from './beanie.mjs';

const cfg = readConfig();
if (!cfg.ready) { console.log('Candy Machine not set up yet'); process.exit(0); }
const { umi, signer: bot } = makeUmi('BOT_KEY');
if (bot.publicKey.toString() !== cfg.deposit) throw new Error('BOT_KEY does not match config.deposit');
const conn = new Connection(RPC, rpcOptions);
const deposit = new PublicKey(cfg.deposit);
const priceLamports = Math.round(cfg.priceSol * LAMPORTS);
const until = Date.now() + Number(process.env.MAX_MIN || 55) * 60_000;
const cache = new Map();
// Mainnet: send-to-mint payments land on the bot wallet. Keep a small float for mint fees and
// move the rest to the treasury (Woof's wallet) every few minutes.
const FLOAT = Number(process.env.FLOAT_SOL || 0.05) * LAMPORTS;
let lastSweep = 0;
async function sweep() {
  if (cfg.network !== 'mainnet-beta' || Date.now() - lastSweep < 5 * 60_000) return;
  lastSweep = Date.now();
  const bal = await conn.getBalance(deposit);
  const amount = bal - FLOAT;
  if (amount < 0.05 * LAMPORTS) return;
  const { transferSol } = await import('@metaplex-foundation/mpl-toolbox');
  const { lamports } = await import('@metaplex-foundation/umi');
  await transferSol(umi, { destination: publicKey(cfg.treasury), amount: lamports(amount) }).sendAndConfirm(umi);
  console.log('swept', amount / LAMPORTS, 'SOL to treasury');
}

// ---- Reveal (hidden mode): swap the sealed box for the real Beanie, right after mint ----
const hidden = cfg.mode === 'hidden';
const admin = hidden ? makeUmi('ADMIN_KEY') : null;
const list = hidden ? revealList(revealSeed(cfg.network, cfg.candyMachine)) : null;
const collectionPk = new PublicKey(cfg.collection);
const seenSigs = new Set();
const revealed = new Set();
const isBox = (a) => a.uri === cfg.placeholder;
async function finalUri(art) {
  // devnet: metadata already sits on the site. mainnet: upload this one Beanie to Arweave now (pay per mint).
  if (cfg.network === 'mainnet-beta') {
    const { turboClient, uploadBeanie } = await import('./arweave.mjs');
    turboClient(process.env.ADMIN_KEY.trim(), RPC);
    process.env.SITE_IMG_BASE ||= cfg.site + 'n/';
    return uploadBeanie(art.uri.replace(/\.json$/, ''));
  }
  return cfg.site + 'n/' + art.uri;
}
// New Beanies are minted to the bot wallet (holding spot), revealed there, then sent to the buyer.
// So the buyer's wallet only ever sees the real Beanie (wallets cache the first picture they see).
const FOR_PREFIX = 'bbfor:';
const intended = new Map(); // asset -> buyer
function buyerFromTx(tx) {
  const payer = tx.transaction.message.accountKeys[0].pubkey.toString();
  const ixs = [...tx.transaction.message.instructions, ...(tx.meta?.innerInstructions || []).flatMap((i) => i.instructions)];
  for (const pre of [FOR_PREFIX, MEMO_PREFIX]) {
    for (const ix of ixs) {
      const memo = ix.program === 'spl-memo' && typeof ix.parsed === 'string' ? ix.parsed : '';
      const at = memo.indexOf(pre);
      if (at >= 0) { const m = memo.slice(at + pre.length).match(/[1-9A-HJ-NP-Za-km-z]{32,44}/); if (m) return m[0]; }
    }
  }
  return payer !== cfg.deposit ? payer : null;
}
async function buyerOf(assetPk) {
  if (intended.has(assetPk)) return intended.get(assetPk);
  const sigs = await conn.getSignaturesForAddress(new PublicKey(assetPk), { limit: 1000 }, 'confirmed');
  const first = sigs.filter((x) => !x.err).pop();
  if (!first) return null;
  const tx = await getParsedTxAny(conn, first.signature).catch(() => null);
  const b = tx ? buyerFromTx(tx) : null;
  if (b) intended.set(assetPk, b);
  return b;
}
async function revealAsset(asset) {
  // One transaction: reveal (admin signs) + deliver to the buyer (holding wallet signs).
  const key = asset.publicKey.toString();
  const coll = { publicKey: publicKey(cfg.collection) };
  let tb = transactionBuilder(), what = [];
  if (isBox(asset)) {
    const n = mintNumberFromName(asset.name);
    if (!n || n > list.length) { console.log('cannot read mint number from', asset.name); return; }
    const art = list[n - 1];
    const uri = await finalUri(art);
    if (/^https:\/\/turbo-gateway\.com\//.test(uri)) fastPending.set(key, uri);
    tb = tb.add(update(umi, { asset, collection: coll, name: art.name, uri, authority: admin.signer }));
    what.push('revealed #' + n + ' ' + art.name);
  }
  if (asset.owner.toString() === cfg.deposit) {
    const to = await buyerOf(key);
    if (to) { tb = tb.add(transfer(umi, { asset, collection: coll, newOwner: publicKey(to) })); what.push('delivered to ' + to); }
    else console.log('no buyer found for', key);
  }
  if (what.length) {
    await tb.sendAndConfirm(umi, { confirm: { commitment: 'confirmed' } });
    console.log(new Date().toISOString(), key, what.join(', '));
  }
  revealed.add(key);
}
// Phase 2: once arweave.net has the new upload (a few minutes), point the Beanie at the permanent
// arweave.net link. Wallets re-read the info when the link changes, so they pick up the real picture.
const fastPending = new Map(); // asset -> current fast uri
let lastFinal = 0;
let lastFullSweep = Date.now(); // safety net: re-check every Beanie for sealed / undelivered every 5 min
async function finalizeLinks() {
  if (cfg.network !== 'mainnet-beta' || !fastPending.size || Date.now() - lastFinal < 30_000) return;
  lastFinal = Date.now();
  const { finalUriFor, isFast, turboClient } = await import('./arweave.mjs');
  turboClient(process.env.ADMIN_KEY.trim(), RPC);
  for (const [key, uri] of [...fastPending]) {
    try {
      const r = await finalUriFor(uri);
      if (!r) continue;
      if (r.reupload) { fastPending.set(key, r.reupload); console.log('re-uploaded info for', key); continue; }
      const asset = await fetchAssetV1(umi, publicKey(key));
      if (!isFast(asset.uri)) { fastPending.delete(key); continue; }
      await update(umi, { asset, collection: { publicKey: publicKey(cfg.collection) }, uri: r.final, authority: admin.signer }).sendAndConfirm(umi);
      fastPending.delete(key);
      console.log(new Date().toISOString(), 'final link', key, r.final);
    } catch (e) { console.log('finalize failed', key, e.message?.slice(0, 120)); }
  }
}
async function revealSweepAll() {
  const assets = await fetchAssetsByCollection(umi, publicKey(cfg.collection));
  for (const a of assets) if (/^https:\/\/turbo-gateway\.com\//.test(a.uri)) fastPending.set(a.publicKey.toString(), a.uri);
  const todo = assets.filter((a) => isBox(a) || a.owner.toString() === cfg.deposit);
  console.log('sweep:', assets.length, 'minted,', todo.length, 'to reveal or deliver');
  for (const a of todo) { try { await revealAsset(a); } catch (e) { console.log('reveal failed', a.publicKey.toString(), e.message?.slice(0, 160)); } }
}
async function revealNew() {
  // New mints touch the collection account: look at its recent transactions only.
  const sigs = await conn.getSignaturesForAddress(collectionPk, { limit: 100 }, 'confirmed');
  const fresh = sigs.filter((s) => !s.err && !seenSigs.has(s.signature)).reverse();
  for (const s of fresh) {
    let tx;
    try { tx = await getParsedTxAny(conn, s.signature); }
    catch (e) {
      // never let one unreadable tx stop all reveals: skip it, the regular full sweep picks up its Beanie
      console.log('skip unreadable tx', s.signature.slice(0, 12), e.message?.slice(0, 80)); seenSigs.add(s.signature); continue;
    }
    if (!tx) continue; // try again next round
    const keys = tx.transaction.message.accountKeys;
    const payer = keys[0].pubkey.toString();
    let ok = true;
    for (const k of keys.filter((k) => k.signer && k.pubkey.toString() !== payer && k.pubkey.toString() !== cfg.deposit)) {
      const pk = k.pubkey.toString();
      if (revealed.has(pk)) continue;
      const b = buyerFromTx(tx); if (b) intended.set(pk, b);
      try { await revealAsset(await fetchAssetV1(umi, pk)); } catch (e) { if (!/not found|AccountNotFound|Invalid|not of the expected type/i.test(e.message || '')) { ok = false; console.log('reveal error', e.message?.slice(0, 160)); } }
    }
    if (ok) seenSigs.add(s.signature);
  }
}

async function mintFor(buyer) {
  const asset = generateSigner(umi);
  await transactionBuilder()
    .add(setComputeUnitLimit(umi, { units: 800_000 }))
    .add(mintV1(umi, {
      candyMachine: publicKey(cfg.candyMachine),
      asset,
      collection: publicKey(cfg.collection),
      owner: hidden ? publicKey(cfg.deposit) : publicKey(buyer),
      mintArgs: { thirdPartySigner: some({ signer: bot }) },
      group: some('bot'),
    }))
    .add(addMemo(umi, { memo: MEMO_PREFIX + buyer }))
    .sendAndConfirm(umi, { confirm: { commitment: 'confirmed' } });
  console.log(new Date().toISOString(), 'minted', asset.publicKey.toString(), 'to', buyer);
}

// $BEANIE payment: keep the guard's $BEANIE amount in line with the 1h price (every minute), burn what was paid.
// Optional RPC_URL_2 (2nd Helius key): the $BEANIE checks use it, so they never eat into the reveal bot's limit.
let lastBean = 0, beanUmi = null;
async function beanieTick() {
  if (!cfg.beanie?.mint || !admin || Date.now() - lastBean < 60_000) return;
  lastBean = Date.now();
  beanUmi ||= process.env.RPC_URL_2?.trim() ? makeUmi('ADMIN_KEY', process.env.RPC_URL_2.trim()).umi : admin.umi;
  try { await syncGuard(beanUmi, cfg); }
  catch (e) { if (beanUmi === admin.umi) throw e; console.log('[beanie] 2nd RPC failed, using main', e.message?.slice(0, 80)); await syncGuard(admin.umi, cfg); }
  await burnCollected(umi, conn, cfg);
}

let wake = null;
if (hidden) { try { conn.onLogs(collectionPk, () => { if (wake) { const w = wake; wake = null; w(); } }, 'confirmed'); } catch (e) { console.log('no live feed, polling only'); } }
const nap = (ms) => new Promise((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r(); }; });
console.log('watching', cfg.deposit, 'until', new Date(until).toISOString(), hidden ? '(hidden mode: reveals on)' : '');
if (hidden && (await conn.getBalance(deposit)) < 0.003 * LAMPORTS) {
  // the holding wallet pays tiny fees to deliver Beanies: give it 0.01 SOL from the admin wallet
  const { transferSol } = await import('@metaplex-foundation/mpl-toolbox');
  const { sol } = await import('@metaplex-foundation/umi');
  try { await transferSol(admin.umi, { destination: publicKey(cfg.deposit), amount: sol(0.01) }).sendAndConfirm(admin.umi); console.log('funded holding wallet with 0.01 SOL'); } catch (e) { console.log('funding failed', e.message?.slice(0, 120)); }
}
if (hidden) { try { await revealSweepAll(); } catch (e) { console.log('sweep failed', e.message?.slice(0, 160)); } }
while (Date.now() < until) {
  if (hidden) { try { await revealNew(); } catch (e) { console.log('reveal loop error', e.message?.slice(0, 160)); } }
  if (hidden && Date.now() - lastFullSweep > 5 * 60_000) { lastFullSweep = Date.now(); try { await revealSweepAll(); } catch (e) { console.log('sweep failed', e.message?.slice(0, 160)); } }
  try {
    const { txs, complete } = await syncHistory(conn, deposit, cache, { max: 100000 });
    if (!complete) { console.log('history incomplete, waiting'); await sleep(8000); continue; }
    const { buyers } = analyze(txs, cfg.deposit, { priceLamports, exclude: [cfg.treasury] });
    const owed = [...buyers.values()].filter((b) => b.owed > 0);
    if (owed.length) {
      const cm = await fetchCandyMachine(umi, publicKey(cfg.candyMachine));
      let left = Number(cm.data.itemsAvailable) - Number(cm.itemsRedeemed);
      // one mint per buyer per round, oldest buyer first, then re-read history (no double mints)
      for (const b of owed.sort((x, y) => x.lastTime - y.lastTime)) {
        if (left <= 0) { console.log('SOLD OUT, cannot mint for', b.address); break; }
        try { await mintFor(b.address); left--; } catch (e) { console.log('mint failed for', b.address, e.message?.slice(0, 200)); await sleep(45_000); break; }
      }
      cache.clear(); // re-read so the new memo txs are counted before minting again
      continue;
    }
  } catch (e) { console.log('loop error', e.message?.slice(0, 200)); }
  try { await finalizeLinks(); } catch (e) { console.log('finalize error', e.message?.slice(0, 120)); }
  try { await sweep(); } catch (e) { console.log('sweep failed', e.message?.slice(0, 160)); }
  try { await beanieTick(); } catch (e) { console.log('[beanie] error', e.message?.slice(0, 160)); }
  if (hidden) await nap(3_000); else await sleep(10_000);
}
console.log('bot shift over');
process.exit(0); // open sockets would otherwise keep the job alive until the timeout
