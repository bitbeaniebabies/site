// "Send to mint" bot: watches the deposit address, adds up SOL per wallet,
// mints 1 random NFT per full 0.1 SOL to the sender. Leftover below 0.1 stays.
import { generateSigner, some, publicKey, transactionBuilder } from '@metaplex-foundation/umi';
import { mintV1, fetchCandyMachine } from '@metaplex-foundation/mpl-core-candy-machine';
import { setComputeUnitLimit, addMemo } from '@metaplex-foundation/mpl-toolbox';
import { Connection, PublicKey } from '@solana/web3.js';
import { makeUmi, readConfig, RPC, sleep } from './common.mjs';
import { analyze, syncHistory, MEMO_PREFIX, LAMPORTS } from '../lib/ledger.mjs';
import { update, fetchAssetV1, fetchAssetsByCollection } from '@metaplex-foundation/mpl-core';
import { revealList, revealSeed, mintNumberFromName } from './reveal.mjs';

const cfg = readConfig();
if (!cfg.ready) { console.log('Candy Machine not set up yet'); process.exit(0); }
const { umi, signer: bot } = makeUmi('BOT_KEY');
if (bot.publicKey.toString() !== cfg.deposit) throw new Error('BOT_KEY does not match config.deposit');
const conn = new Connection(RPC, 'confirmed');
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
const list = hidden ? revealList(revealSeed(cfg.network)) : null;
const collectionPk = new PublicKey(cfg.collection);
const seenSigs = new Set();
const revealed = new Set();
const isBox = (a) => a.uri === cfg.placeholder;
async function finalUri(art) {
  // devnet: metadata already sits on the site. mainnet: upload this one Beanie to Arweave now (pay per mint).
  if (cfg.network === 'mainnet-beta') {
    const { turboClient, uploadBeanie } = await import('./arweave.mjs');
    turboClient(process.env.ADMIN_KEY.trim(), RPC);
    return uploadBeanie(art.uri.replace(/\.json$/, ''));
  }
  return cfg.site + 'n/' + art.uri;
}
async function revealAsset(asset) {
  const key = asset.publicKey.toString();
  if (revealed.has(key) || !isBox(asset)) { revealed.add(key); return; }
  const n = mintNumberFromName(asset.name);
  if (!n || n > list.length) { console.log('cannot read mint number from', asset.name); return; }
  const art = list[n - 1];
  await update(admin.umi, { asset, collection: { publicKey: publicKey(cfg.collection) }, name: art.name, uri: await finalUri(art) })
    .sendAndConfirm(admin.umi, { confirm: { commitment: 'confirmed' } });
  revealed.add(key);
  console.log(new Date().toISOString(), 'revealed', n, key, art.name);
}
async function revealSweepAll() {
  const assets = await fetchAssetsByCollection(umi, publicKey(cfg.collection));
  const boxes = assets.filter(isBox);
  console.log('sweep:', assets.length, 'minted,', boxes.length, 'sealed');
  for (const a of boxes) { try { await revealAsset(a); } catch (e) { console.log('reveal failed', a.publicKey.toString(), e.message?.slice(0, 160)); } }
}
async function revealNew() {
  // New mints touch the collection account: look at its recent transactions only.
  const sigs = await conn.getSignaturesForAddress(collectionPk, { limit: 100 }, 'confirmed');
  const fresh = sigs.filter((s) => !s.err && !seenSigs.has(s.signature)).reverse();
  for (const s of fresh) {
    const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' });
    if (!tx) continue; // try again next round
    const keys = tx.transaction.message.accountKeys;
    const payer = keys[0].pubkey.toString();
    let ok = true;
    for (const k of keys.filter((k) => k.signer && k.pubkey.toString() !== payer && k.pubkey.toString() !== cfg.deposit)) {
      try { await revealAsset(await fetchAssetV1(umi, k.pubkey.toString())); } catch (e) { if (!/not found|AccountNotFound|Invalid/i.test(e.message || '')) { ok = false; console.log('reveal error', e.message?.slice(0, 160)); } }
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
      owner: publicKey(buyer),
      mintArgs: { thirdPartySigner: some({ signer: bot }) },
      group: some('bot'),
    }))
    .add(addMemo(umi, { memo: MEMO_PREFIX + buyer }))
    .sendAndConfirm(umi, { confirm: { commitment: 'confirmed' } });
  console.log(new Date().toISOString(), 'minted', asset.publicKey.toString(), 'to', buyer);
}

console.log('watching', cfg.deposit, 'until', new Date(until).toISOString(), hidden ? '(hidden mode: reveals on)' : '');
if (hidden) { try { await revealSweepAll(); } catch (e) { console.log('sweep failed', e.message?.slice(0, 160)); } }
while (Date.now() < until) {
  if (hidden) { try { await revealNew(); } catch (e) { console.log('reveal loop error', e.message?.slice(0, 160)); } }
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
  try { await sweep(); } catch (e) { console.log('sweep failed', e.message?.slice(0, 160)); }
  await sleep(hidden ? 4_000 : 10_000);
}
console.log('bot shift over');
