import './rpc-failover.js';
import { Buffer } from 'buffer';
globalThis.Buffer = Buffer;
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { generateSigner, some, publicKey, transactionBuilder, sol, lamports, isSome } from '@metaplex-foundation/umi';
import { walletAdapterIdentity } from '@metaplex-foundation/umi-signer-wallet-adapters';
import { mplCandyMachine, mintV1, fetchCandyMachine, fetchCandyGuard } from '@metaplex-foundation/mpl-core-candy-machine';
import { findAssociatedTokenPda } from '@metaplex-foundation/mpl-toolbox';
import { mplCore, fetchAssetV1 } from '@metaplex-foundation/mpl-core';
import { setComputeUnitLimit, setComputeUnitPrice, addMemo, transferSol, createAccount } from '@metaplex-foundation/mpl-toolbox';
import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
import QRCode from 'qrcode';
import { analyze, syncHistory, MEMO_PREFIX } from '../lib/ledger.mjs';

// free browser RPCs, tried in order; some networks block one or the other, so the first that answers wins
const RPCS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
let RPC = RPCS[0];
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => a ? a.slice(0, 4) + '…' + a.slice(-4) : '';
const solFmt = (l) => (l / LAMPORTS_PER_SOL).toLocaleString(undefined, { maximumFractionDigits: 4 });
const ago = (t) => { if (!t) return ''; const s = Math.max(0, Date.now() / 1000 - t); return s < 60 ? 'just now' : s < 3600 ? Math.floor(s / 60) + ' min ago' : s < 86400 ? Math.floor(s / 3600) + ' h ago' : Math.floor(s / 86400) + ' d ago'; };
const TIER_COL = { Grail: '#e4313b', Rare: '#8a4dff', Uncommon: '#1f9e72', Common: '#6f5f86' };
let conn = new Connection(RPC, 'confirmed');
let umi = createUmi(RPC, 'confirmed').use(mplCandyMachine()).use(mplCore());
let cfg = {}, site = {}, wallet = null, walletName = '';
const metaCache = new Map();

const trait = (m, k) => m.attributes?.find((a) => a.trait_type === k)?.value;
function rankOf(m) {
  const a = (m.attributes || []).find((x) => x.trait_type === 'Rarity Rank');
  return Number(m.x_bitbeanie?.rarity_rank || m.rank || (a && a.value)) || 0;
}
function rankBadge(r, total = 2010) {
  if (!r) return '';
  const pct = Math.max(1, Math.ceil(100 * r / total));
  const cls = r === 1 ? 'r0' : pct <= 1 ? 'r1' : pct <= 5 ? 'r5' : pct <= 10 ? 'r10' : pct <= 25 ? 'r25' : '';
  const lab = r === 1 ? ' · The 1 of 1' : pct <= 50 ? ` · Top ${pct}%` : '';
  return `<div class="rank ${cls}"><b>Rank #${r.toLocaleString()}</b><span>of ${total.toLocaleString()}${lab}</span></div>`;
}
function oddsPct(type, v) {
  const p = site?.odds?.[type]?.[v];
  if (p == null) return '';
  return ` <em>${p < 1 ? p.toFixed(1) : Math.round(p)}%</em>`;
}
function sealedCard(extra = '') {
  return `<article class="card sealed"><div class="ph"><div class="sealbox"><img src="heart-logo.png" alt=""><b>Opening the box…</b><span>Revealed in a moment</span></div></div>
  <div class="body"><h3>Sealed bitBeanie</h3>${extra}</div></article>`;
}
function card(m, img, extra = '') {
  const id = m.x_bitbeanie?.beanie_id || m.beanie;
  const c = site.catalog?.[id] || {};
  const tier = trait(m, 'Tier') || c.t || '';
  const chips = ['Tag Generation', 'Tag Icon', 'Tag Condition', 'Background']
    .map((k) => [k, trait(m, k)]).filter(([k, v]) => v && v !== 'None' && !(k === 'Tag Condition' && v === 'No Tag'))
    .map(([k, v]) => `<span title="${esc(k)}">${esc(v)}${oddsPct(k, v)}</span>`).join('');
  const ed = trait(m, 'Edition');
  return `<article class="card"><div class="ph"><span class="tier" style="background:${TIER_COL[tier] || '#555'}">${esc(tier)}</span>${ed ? `<span class="ed">${esc(ed.replace(' of ', '/'))}</span>` : ''}<img src="${esc(img || m.image)}" alt="${esc(m.name)}" loading="lazy"></div>
  <div class="body">${rankBadge(rankOf(m))}<h3>${esc(c.n || m.name)}</h3><div class="v">${esc([c.a, c.v, c.y].filter(Boolean).join(' · '))}</div>
  <div class="chips">${chips}</div>${rankOf(m) && site.odds ? '<a class="what" href="/rarity">What do the rank and % mean?</a>' : ''}
  ${c.w ? `<p>${esc(c.w)}</p>` : ''}${c.src ? `<a class="srcl" href="${esc(c.src)}" target="_blank" rel="noopener">Photo and details: Beaniepedia</a>` : ''}${extra}</div></article>`;
}
// Fresh Arweave uploads take a few minutes to appear on arweave.net, but Turbo's gateway has them at once.
const fast = (u) => String(u || '').replace(/^https:\/\/arweave\.net\//, 'https://turbo-gateway.com/');
async function meta(uri) {
  if (!metaCache.has(uri)) metaCache.set(uri, fetch(fast(uri)).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .catch(() => fetch(uri).then((r) => r.json()))
    .then((m) => ({ ...m, image: fast(m.image) })));
  return metaCache.get(uri);
}

/* ---------- wallet ---------- */
function providers() {
  const list = [];
  const ph = window.phantom?.solana || (window.solana?.isPhantom ? window.solana : null);
  if (ph) list.push(['Phantom', ph]);
  if (window.solflare?.isSolflare || window.solflare) list.push(['Solflare', window.solflare]);
  return list;
}
function openWalletMenu() {
  const ps = providers();
  const here = encodeURIComponent(location.href);
  $('wmList').innerHTML = (ps.length ? ps.map(([n], i) => `<button class="btn big" data-i="${i}">${n}</button>`).join('') : '<p>No wallet found in this browser.</p>') +
    `<p class="small">On a phone? Open this page inside your wallet app:</p><div class="row"><a class="btn ghost" href="https://phantom.app/ul/browse/${here}?ref=${here}">Open in Phantom</a><a class="btn ghost" href="https://solflare.com/ul/v1/browse/${here}?ref=${here}">Open in Solflare</a></div>
    <p class="small">No wallet yet? Get <a href="https://phantom.app/download" target="_blank" rel="noopener">Phantom</a> or <a href="https://solflare.com/download" target="_blank" rel="noopener">Solflare</a>.</p>`;
  $('wmList').querySelectorAll('button[data-i]').forEach((b) => b.onclick = () => connect(...ps[+b.dataset.i]));
  $('walletModal').hidden = false;
}
async function connect(name, p) {
  try {
    const r = await p.connect();
    const pk = (r && r.publicKey) || p.publicKey;
    wallet = {
      publicKey: new PublicKey(pk.toString()),
      signTransaction: (t) => p.signTransaction(t),
      signAllTransactions: (t) => p.signAllTransactions(t),
      signMessage: async (m) => { const s = await p.signMessage(m); return s.signature || s; },
    };
    walletName = name;
    umi = createUmi(RPC, 'confirmed').use(mplCandyMachine()).use(mplCore()).use(walletAdapterIdentity(wallet));
    $('walletModal').hidden = true;
    p.on?.('accountChanged', () => location.reload());
    renderWallet();
    refreshBalance();
    renderFeed();
    if ($('holdForm')) lookupWallet(wallet.publicKey.toString());
  } catch (e) { if ($('status')) setStatus('Wallet connection was cancelled.', 'warn'); }
}
function renderWallet() {
  if ($('walletBtn')) $('walletBtn').textContent = wallet ? `${walletName} · ${short(wallet.publicKey.toString())}` : 'Connect wallet';
  if (!$('mintBtn')) return;
  $('walletBtn').textContent = wallet ? `${walletName} · ${short(wallet.publicKey.toString())}` : 'Connect wallet';
  $('mintBtn').textContent = !isOpen() ? 'Opening soon' : wallet ? 'Mint 1 Beanie · 0.1 SOL' : 'Connect wallet to mint';
  $('mintBtn').disabled = !isOpen();
  renderBeanBtn();
}
// Before launch the machine is locked: no minting, and the send-to-mint address stays hidden.
// Hidden mint: the Beanie goes to the holding wallet first, is revealed, then the bot sends it to you.
function holdingOwner() { return cfg.mode === 'hidden' && cfg.deposit ? { owner: publicKey(cfg.deposit) } : {}; }
function isOpen() { return cfg.network !== 'mainnet-beta' || (cfg.launched && (!cfg.launchAt || Date.now() >= Date.parse(cfg.launchAt))); }
async function refreshBalance() {
  if (!wallet) return;
  try {
    const b = await conn.getBalance(wallet.publicKey);
    const t = beanOn() ? await beanBalance() : null;
    $('bal').textContent = `Your balance: ${solFmt(b)} SOL` + (t != null ? ` · ${fmtInt(t)} $BEANIE` : '');
  } catch {}
}
function setStatus(t, kind = '') { const s = $('status'); s.textContent = t; s.className = 'status ' + kind; }

/* ---------- $BEANIE: live price ticker + pay with $BEANIE ---------- */
// The amount in $BEANIE lives in the Candy Guard ("beanie" group). The bot keeps it equal to 0.1 SOL minus the
// discount, using the 1-hour average price, and pauses the group when the price swings too hard.
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const fmtInt = (n) => Math.floor(n).toLocaleString('en-US');
const usd = (n) => !(n > 0) ? '–' : n >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? '$' + Math.round(n / 1e3) + 'k' : n >= 1 ? '$' + n.toFixed(2) : '$' + n.toPrecision(3);
let bean = null; // { amount, paused } from the guard
const beanOn = () => !!(cfg.beanie?.enabled && cfg.beanie?.mint);
async function refreshTicker() {
  const ca = cfg.beanie?.mint || cfg.tokenCA;
  if (!ca || !$('beanTicker')) return;
  try {
    const d = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${ca}`).then((r) => r.json());
    const p = (d.pairs || []).filter((x) => x.chainId === 'solana' && x.baseToken?.address === ca).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))[0];
    if (!p) return;
    $('tkPrice').textContent = usd(Number(p.priceUsd));
    $('tkMc').textContent = usd(p.marketCap || p.fdv);
    $('tkLink').href = p.url || `https://dexscreener.com/solana/${ca}`;
    $('beanTicker').hidden = false;
  } catch (e) { console.warn('ticker', e); }
}
async function refreshBean() {
  if (location.hash.startsWith('#beanpreview')) { cfg.beanie = { mint: cfg.tokenCA, decimals: 6, discount: 0.2, enabled: true }; bean = { amount: 43000, paused: location.hash.includes('paused') }; renderWallet(); return; }
  if (!beanOn() || !cfg.candyGuard) return;
  try {
    const g = await fetchCandyGuard(umi, publicKey(cfg.candyGuard));
    const grp = g.groups.find((x) => x.label === 'beanie');
    if (!grp || !isSome(grp.guards.token2022Payment)) { bean = null; }
    else {
      const t = grp.guards.token2022Payment.value;
      bean = {
        amount: Number(t.amount / 10n ** BigInt(cfg.beanie.decimals ?? 6)),
        paused: isSome(grp.guards.startDate) && Number(grp.guards.startDate.value.date) * 1000 > Date.now(),
        destinationAta: t.destinationAta,
      };
    }
  } catch (e) { console.warn('beanie guard', e); }
  renderBeanBtn();
}
function renderBeanBtn() {
  const b = $('beanBtn'); if (!b) return;
  if (!beanOn()) return; // live site before switch-on: keep the "coming soon" button
  const off = Math.round(100 * (cfg.beanie.discount ?? 0.2));
  $('beanPrice').hidden = !bean;
  if (bean) { $('beanAmt').textContent = fmtInt(bean.amount) + ' $BEANIE'; $('beanOff').textContent = off + '% off'; }
  b.classList.remove('soon'); b.classList.add('bean');
  if (!bean) { b.textContent = 'Pay with $BEANIE · loading…'; b.disabled = true; return; }
  if (bean.paused) { b.textContent = '$BEANIE paused for a moment'; b.disabled = true; b.classList.remove('bean'); b.classList.add('soon'); $('beanNote').textContent = 'Paying in $BEANIE is paused for a moment while the price feed catches up. Minting with SOL still works.'; return; }
  b.classList.remove('soon'); b.disabled = !isOpen();
  b.textContent = !isOpen() ? 'Opening soon' : wallet ? `Mint 1 Beanie · ${fmtInt(bean.amount)} $BEANIE` : 'Connect wallet to pay with $BEANIE';
  $('beanNote').textContent = `Pay with $BEANIE and save ${off}%. The token amount follows the live price.`;
}
function myBeanAta() {
  return findAssociatedTokenPda(umi, { mint: publicKey(cfg.beanie.mint), owner: publicKey(wallet.publicKey.toString()), tokenProgramId: publicKey(TOKEN_2022) })[0];
}
async function beanBalance() {
  // publicnode refuses getTokenAccountBalance ("indexed request"), so read the token account itself:
  // the amount is a u64 at byte 64 (same layout for Token-2022). No account = 0.
  const acc = await conn.getAccountInfo(new PublicKey(myBeanAta().toString()));
  if (!acc) return 0;
  const raw = new DataView(acc.data.buffer, acc.data.byteOffset + 64, 8).getBigUint64(0, true);
  return Number(raw) / 10 ** (cfg.beanie.decimals ?? 6);
}
async function mintBean() {
  if (!wallet) return openWalletMenu();
  if (!cfg.ready || !isOpen() || !bean || bean.paused) return;
  const btn = $('beanBtn'); btn.disabled = true;
  try {
    await refreshBean();
    if (!bean || bean.paused) return;
    const [have, solBal] = await Promise.all([beanBalance(), conn.getBalance(wallet.publicKey)]);
    if (have < bean.amount) { setStatus(`You need ${fmtInt(bean.amount)} $BEANIE (you have ${fmtInt(have)}).`, 'warn'); return; }
    if (solBal < 0.01 * LAMPORTS_PER_SOL) { setStatus('You also need about 0.01 SOL for network fees.', 'warn'); return; }
    setStatus(`Approve the transaction in your wallet (${fmtInt(bean.amount)} $BEANIE)…`);
    const asset = generateSigner(umi);
    const builder = transactionBuilder()
      .add(setComputeUnitLimit(umi, { units: 400_000 }))
      .add(mintV1(umi, {
        candyMachine: publicKey(cfg.candyMachine), asset, collection: publicKey(cfg.collection), ...holdingOwner(),
        mintArgs: { token2022Payment: some({ mint: publicKey(cfg.beanie.mint), destinationAta: bean.destinationAta }) }, group: some('beanie'),
      }));
    const bh = await umi.rpc.getLatestBlockhash({ commitment: 'confirmed' });
    let tx = builder.setBlockhash(bh).build(umi);
    tx = await umi.identity.signTransaction(tx);
    tx = await asset.signTransaction(tx);
    setStatus('Sending…');
    const sig = await umi.rpc.sendTransaction(tx, { skipPreflight: false, commitment: 'confirmed' });
    const res = await umi.rpc.confirmTransaction(sig, { strategy: { type: 'blockhash', ...bh }, commitment: 'confirmed' });
    if (res.value.err) throw new Error('Transaction failed on chain');
    setStatus('Minted with $BEANIE! Unwrapping your Beanie. This takes about 5 to 10 seconds.', 'ok');
    await reveal(asset.publicKey.toString());
    refreshCounter(); refreshBalance(); loadRecent();
  } catch (e) {
    console.error(e);
    const msg = String(e?.message || e);
    setStatus(/reject|cancel|denied/i.test(msg) ? 'Mint cancelled in the wallet.' : 'Mint failed: ' + msg.slice(0, 140), 'warn');
  } finally { renderBeanBtn(); }
}

/* ---------- counter ---------- */
async function refreshCounter() {
  if (!cfg.candyMachine) return;
  try {
    const cm = await fetchCandyMachine(umi, publicKey(cfg.candyMachine));
    const n = Number(cm.itemsRedeemed), tot = Number(cm.data.itemsAvailable);
    $('minted').textContent = n.toLocaleString();
    $('total').textContent = tot.toLocaleString();
    $('bar').style.width = (100 * n / tot).toFixed(2) + '%';
    if (n >= tot) { $('mintBtn').disabled = true; $('mintBtn').textContent = 'Sold out'; }
  } catch (e) {
    console.warn(e);
    // Solana RPC busy or blocked for this visitor: use the minted list the site refreshes every 5 minutes
    try {
      if ($('minted').textContent !== '0') return;
      const ix = await fetch('assets.json?t=' + Math.floor(Date.now() / 60000), { cache: 'no-store' }).then((r) => r.json());
      const n = Object.keys(ix.owners || {}).length, tot = cfg.total || 2010;
      if (n) { $('minted').textContent = n.toLocaleString(); $('bar').style.width = (100 * n / tot).toFixed(2) + '%'; }
    } catch {}
  }
}

/* ---------- mint + reveal ---------- */
async function mint() {
  if (!wallet) return openWalletMenu();
  if (!cfg.ready || !isOpen()) return setStatus('The mint is not open yet. Check back soon!', 'warn');
  const btn = $('mintBtn'); btn.disabled = true;
  try {
    const bal = await conn.getBalance(wallet.publicKey);
    if (bal < 0.11 * LAMPORTS_PER_SOL) { setStatus('You need about 0.11 SOL in your wallet (0.1 price + small network fees).', 'warn'); return; }
    setStatus('Approve the transaction in your wallet…');
    const asset = generateSigner(umi);
    const builder = transactionBuilder()
      .add(setComputeUnitLimit(umi, { units: 400_000 }))
      .add(mintV1(umi, {
        candyMachine: publicKey(cfg.candyMachine), asset, collection: publicKey(cfg.collection), ...holdingOwner(),
        mintArgs: { solPayment: some({ destination: publicKey(cfg.treasury) }) }, group: some('public'),
      }));
    const bh = await umi.rpc.getLatestBlockhash({ commitment: 'confirmed' });
    let tx = builder.setBlockhash(bh).build(umi);
    // Phantom asks dapps to let the wallet sign FIRST and add other signatures after.
    tx = await umi.identity.signTransaction(tx);
    tx = await asset.signTransaction(tx);
    setStatus('Sending…');
    const sig = await umi.rpc.sendTransaction(tx, { skipPreflight: false, commitment: 'confirmed' });
    const res = await umi.rpc.confirmTransaction(sig, { strategy: { type: 'blockhash', ...bh }, commitment: 'confirmed' });
    if (res.value.err) throw new Error('Transaction failed on chain');
    setStatus('Minted! Unwrapping your Beanie. This takes about 5 to 10 seconds.', 'ok');
    await reveal(asset.publicKey.toString());
    refreshCounter(); refreshBalance(); loadRecent();
  } catch (e) {
    console.error(e);
    const msg = String(e?.message || e);
    setStatus(/reject|cancel|denied/i.test(msg) ? 'Mint cancelled in the wallet.' : 'Mint failed: ' + msg.slice(0, 140), 'warn');
  } finally { btn.disabled = false; }
}
async function reveal(assetAddr) {
  $('reveal').hidden = false;
  const rc = $('revealCard');
  rc.className = '';
  rc.innerHTML = '<div class="box3d"><b>?</b></div>';
  $('revealTitle').textContent = cfg.placeholder ? 'Opening the box… (about 5 to 10 seconds)' : 'Opening the box…'; $('revealTitle').classList.remove('in', 'hide');
  let a = null;
  for (let i = 0; i < 8 && !a; i++) { try { a = await fetchAssetV1(umi, publicKey(assetAddr)); } catch { await new Promise((r) => setTimeout(r, 1500)); } }
  if (!a) { $('revealTitle').textContent = 'Minted! It will show up in your wallet shortly.'; return; }
  // Hidden mint: it starts as a sealed box and the bot swaps in the real Beanie within about a minute.
  const sealed = (x) => cfg.placeholder && x.uri === cfg.placeholder;
  for (let i = 0; i < 120 && sealed(a); i++) {
    if (i === 8) $('revealTitle').textContent = 'Almost there, still unwrapping…';
    await new Promise((r) => setTimeout(r, 1500));
    try { a = await fetchAssetV1(umi, publicKey(assetAddr)); } catch {}
  }
  if (sealed(a)) { $('revealTitle').textContent = 'Minted! Your Beanie is still being unwrapped. It will show in your wallet in a few minutes.'; return; }
  await showReveal(await meta(a.uri), assetAddr);
}
// One smooth step: the card is built UNDER the shaking box (same size and place), the picture is decoded
// while still covered, then the box fades away. Headline and details follow 0.3 s later.
async function showReveal(m, assetAddr, img = m.image) {
  const rc = $('revealCard'), title = $('revealTitle');
  const tier = trait(m, 'Tier');
  const link = assetAddr ? `<a class="srcl" href="https://explorer.solana.com/address/${esc(assetAddr)}" target="_blank" rel="noopener">View on Solana Explorer</a><p class="small" style="margin-top:6px">Not in your wallet yet? Look under Collectibles. Some wallets put new collections in a Hidden section at first.</p>` : '';
  // 1) fully download + decode the picture first, with a plain (never lazy) image
  const pre = new Image(); pre.decoding = 'sync'; pre.src = img;
  try { await pre.decode(); } catch { await new Promise((r) => { if (pre.complete) return r(); pre.onload = pre.onerror = r; setTimeout(r, 8000); }); }
  // 2) build the card UNDER the box (eager image, same cached file)
  const tmp = document.createElement('div');
  tmp.innerHTML = card(m, img, link).replace('loading="lazy"', 'loading="eager" decoding="sync"');
  const el = tmp.firstElementChild;
  const pic = el.querySelector('.ph img');
  const body = el.querySelector('.body');
  const grow = document.createElement('div'); grow.className = 'grow';
  const inner = document.createElement('div'); body.replaceWith(grow); inner.appendChild(body); grow.appendChild(inner);
  const box = rc.querySelector('.box3d');
  el.querySelector('.ph').appendChild(box);
  rc.replaceChildren(el);
  try { await pic.decode(); } catch {}
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  // 3) open the box: old text goes away at the same moment, only the Beanie is visible
  title.classList.remove('in'); title.classList.add('hide');
  rc.classList.add('open');
  // 4) headline 0.3 s after the box has fully faded (the fade is awaited, never guessed by a timer)
  const fade = box.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.08)' }], { duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 350, easing: 'ease', fill: 'forwards' });
  await fade.finished.catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  title.classList.remove('hide');
  const rk = rankOf(m); title.textContent = rk === 1 ? 'THE 1 OF 1! The rarest Beanie of all!' : tier === 'Grail' ? 'A GRAIL! Incredible pull!' : rk && rk <= 201 ? `A top ${Math.max(1, Math.ceil(100 * rk / 2010))}% pull!` : `You got ${/^[AEIOU]/.test(tier) ? 'an' : 'a'} ${tier} Beanie!`;
  title.classList.add('in'); rc.classList.add('shown');
  setTimeout(() => box.remove(), 300);
}
if (location.hash.startsWith('#revealtest=')) {
  window.__revealTest = async () => {
    const id = location.hash.split('=')[1];
    const m = await fetch(`n/${id}.json`).then((r) => r.json());
    $('reveal').hidden = false; $('revealCard').className = ''; $('revealCard').innerHTML = '<div class="box3d"><b>?</b></div>';
    $('revealTitle').textContent = 'Opening the box…'; $('revealTitle').classList.remove('in', 'hide');
    await new Promise((r) => setTimeout(r, 1500));
    await showReveal(m, '', `n/${id}.webp`);
  };
}

/* ---------- saved history ---------- */
// Free RPCs forget transactions after a day or two. docs/history.json (refreshed every few minutes by
// scripts/mint-history.mjs) has the older mints and payments; the RPC only adds what is newer.
let historyLoad = null;
const loadHistory = () => historyLoad ||= fetch('history.json?t=' + Math.floor(Date.now() / 60000), { cache: 'no-store' }).then((r) => r.json()).catch(() => { historyLoad = null; return { mints: [], ledger: [] }; });
// back to the shape of a parsed transaction, so lib/ledger.mjs reads saved and live ones the same way
function savedTx(r) {
  const keys = r.b ? [{ pubkey: cfg.deposit, signer: true }, { pubkey: r.a, signer: true }] : [{ pubkey: r.p[0][0], signer: true }];
  const instructions = (r.p || []).map(([source, lamports]) => ({ program: 'system', parsed: { type: 'transfer', info: { source, destination: cfg.deposit, lamports } } }));
  if (r.b) instructions.push({ program: 'spl-memo', parsed: MEMO_PREFIX + r.b });
  return { signature: r.s, blockTime: r.t, tx: { transaction: { message: { accountKeys: keys, instructions } }, meta: {} } };
}

/* ---------- send to mint: QR + live feed ---------- */
const feedCache = new Map();
let feedState = null;
async function setupSend() {
  if (!cfg.deposit) return;
  if (!isOpen()) { $('depAddr').textContent = 'The address appears here when the mint opens.'; return; }
  $('depAddr').textContent = cfg.deposit;
  const url = `solana:${cfg.deposit}?amount=${cfg.priceSol}&label=${encodeURIComponent('bitBeanieBabies')}&message=${encodeURIComponent('Mint a mystery Beanie')}`;
  $('qr').src = await QRCode.toDataURL(url, { margin: 1, width: 360, color: { dark: '#22152f', light: '#ffffff' } });
  $('copyBtn').onclick = async () => { try { await navigator.clipboard.writeText(cfg.deposit); $('copyBtn').textContent = 'Copied!'; } catch { $('copyBtn').textContent = 'Select and copy above'; } setTimeout(() => $('copyBtn').textContent = 'Copy address', 2000); };
  pollFeed();
}
async function pollFeed() {
  try {
    for (const r of (await loadHistory()).ledger) if (!feedCache.has(r.s)) feedCache.set(r.s, savedTx(r));
    let txs;
    try { ({ txs } = await syncHistory(conn, new PublicKey(cfg.deposit), feedCache, { max: 300, cap: 40, concurrency: 1, delay: 350 })); }
    catch (e) { if (!feedCache.size) throw e; console.warn('feed', e); txs = [...feedCache.values()]; }
    feedState = analyze(txs, cfg.deposit, { priceLamports: Math.round(cfg.priceSol * LAMPORTS_PER_SOL), exclude: [cfg.treasury] });
    renderFeed();
  } catch (e) { console.warn('feed', e); }
  setTimeout(pollFeed, 20000);
}
function buyerStatus(b) {
  const parts = [];
  if (b.minted) parts.push(`<span class="pill ok">${b.minted} minted ✓</span>`);
  if (b.owed) parts.push(`<span class="pill busy">${b.owed} minting…</span>`);
  if (b.needed) parts.push(`<span class="pill warn">${solFmt(b.needed)} SOL more needed for the next one</span>`);
  return parts.join(' ');
}
function renderFeed() {
  if (!feedState) return;
  const me = wallet?.publicKey.toString();
  const rows = feedState.payments.slice(0, 25).map((p) => {
    const b = feedState.buyers.get(p.from);
    return `<li class="${p.from === me ? 'me' : ''}"><div><b>${p.from === me ? 'You' : esc(short(p.from))}</b> sent <b>${solFmt(p.lamports)} SOL</b> <span class="muted">· ${ago(p.time)} · total ${solFmt(p.totalAfter)} SOL</span></div><div>${buyerStatus(b)}</div></li>`;
  }).join('');
  $('feed').innerHTML = rows || '<li class="muted">No payments yet. Be the first!</li>';
  const mine = me && feedState.buyers.get(me);
  $('myPay').innerHTML = mine ? `<b>Your wallet:</b> sent ${solFmt(mine.paid)} SOL → earned ${mine.earned} Beanie${mine.earned === 1 ? '' : 's'}. ${buyerStatus(mine)}` + (mine.mints.length ? ` <button class="btn ghost sm" id="seeMine">See my Beanies</button>` : '') : '';
  const sm = $('seeMine'); if (sm) sm.onclick = () => reveal(mine.mints[mine.mints.length - 1].asset);
}

/* ---------- recently minted ---------- */
const recentSeen = new Map(), assetCache = new Map();
let recentLimit = 12;
async function loadRecent() {
  if (!cfg.candyMachine) return;
  try {
    const saved = (await loadHistory()).mints;
    for (const x of saved) recentSeen.set(x.s, { addr: x.a, via: x.v });
    let sigs = [];
    try { sigs = (await conn.getSignaturesForAddress(new PublicKey(cfg.collection), { limit: Math.min(1000, recentLimit * 2 + 10) })).filter((s) => !s.err); }
    catch (e) { if (!saved.length) throw e; console.warn('recent', e); }
    const assets = [];
    // fetch unknown transactions in parallel instead of one by one with pauses (was ~40 s)
    const todo = sigs.filter((s) => !recentSeen.has(s.signature));
    if (todo.length) {
      let txs = [];
      // 3 requests at a time (the RPC refuses JSON batch requests; more gets visitors rate-limited)
      txs = new Array(todo.length).fill(null); let next = 0;
      await Promise.all(Array.from({ length: 3 }, async () => {
        while (next < todo.length) { const i = next++; try { txs[i] = await conn.getParsedTransaction(todo[i].signature, { maxSupportedTransactionVersion: 0 }); } catch {} }
      }));
      todo.forEach((s, i) => {
        const tx = txs[i]; if (!tx) return;
        recentSeen.set(s.signature, null);
        const keys = tx.transaction.message.accountKeys;
        const fee = keys[0].pubkey.toString();
        if (!tx.transaction.message.instructions.some((ix) => ix.programId.toString() === 'CMAGAKJ67e9hRZgfC5SFTbZH8MgEmtqazKXjmkaJjWTJ' || ix.programId.toString() === 'CMACYFENjoBMHzapRXyo1JZkVS6EtaDDzkjMrmQLvr4J')) return;
        const asset = keys.find((k) => k.signer && k.pubkey.toString() !== fee && k.pubkey.toString() !== cfg.deposit);
        if (asset) recentSeen.set(s.signature, { addr: asset.pubkey.toString(), via: fee === cfg.deposit ? 'send to mint' : 'wallet mint' });
      });
    }
    const live = new Set(sigs.map((s) => s.signature));
    const all = [...sigs, ...saved.filter((x) => !live.has(x.s)).map((x) => ({ signature: x.s, blockTime: x.t }))].sort((a, b) => b.blockTime - a.blockTime);
    for (const s of all) {
      if (assets.length >= recentLimit) break;
      const v = recentSeen.get(s.signature); if (v) assets.push({ ...v, time: s.blockTime });
    }
    if (!assets.length) { $('recent').innerHTML = '<p class="muted">Nothing minted yet. The first Beanies will appear here.</p>'; return; }
    const cards = (await Promise.all(assets.map(async (x) => {
      try {
        if (!assetCache.has(x.addr)) assetCache.set(x.addr, fetchAssetV1(umi, publicKey(x.addr)).catch((e) => { assetCache.delete(x.addr); throw e; }));
        const a = await assetCache.get(x.addr);
        if (cfg.placeholder && a.uri === cfg.placeholder) assetCache.delete(x.addr); // still sealed: look again next time
        const by = `<div class="minted-by">${cfg.placeholder && a.uri === cfg.placeholder ? 'Just minted' : 'Owner ' + esc(short(a.owner.toString()))} · ${esc(x.via)} · ${ago(x.time)}</div>`;
        if (cfg.placeholder && a.uri === cfg.placeholder) return sealedCard(by);
        const m = await meta(a.uri);
        return card(m, m.image, by);
      } catch { return ''; }
    }))).filter(Boolean);
    $('recent').innerHTML = cards.join('');
    if (cards.some((c) => c.includes('card sealed'))) { clearTimeout(loadRecent.t); loadRecent.t = setTimeout(loadRecent, 10000); } // look again soon until revealed
    if ($('moreBtn')) $('moreBtn').hidden = assets.length < recentLimit || recentLimit >= 60;
  } catch (e) { console.warn('recent', e); }
}

/* ---------- teaser ---------- */
function renderTeaser() {
  const T = site.teaser;
  $('wall').innerHTML = [3, 0, 6, 5, 1, 10, 7, 4, 8].map((i) => `<div class="t"><img src="img/s${i}.webp" alt=""></div>`).join('');
  // order chosen so no two neighbours (including the wrap-around) share a background
  const set = [0, 1, 3, 2, 4, 5, 6, 9, 7, 10, 8, 11].map((i) => `<img src="img/s${i}.webp" alt="">`).join('');
  const fill = () => {
    const item = window.innerWidth < 560 ? 98 : 134; // image + margin
    const reps = Math.ceil(window.innerWidth / (12 * item)) + 1;
    const half = set.repeat(reps);
    $('marq').innerHTML = half + half; // two identical halves -> seamless -50% loop
    $('marq').style.setProperty('--dur', (reps * 40) + 's');
  };
  fill();
  let rw; window.addEventListener('resize', () => { clearTimeout(rw); rw = setTimeout(fill, 200); });
  const tiers = ['Grail', 'Rare', 'Uncommon', 'Common'];
  if ($('tiers')) $('tiers').innerHTML = tiers.map((t) => {
    const n = site.tiers[t], pct = (100 * n / site.total);
    return `<div class="tt"><span class="tier" style="background:${TIER_COL[t]}">${t}</span><b>${pct.toFixed(1)}%</b><span>${n.toLocaleString()} exist</span><div class="ob"><i style="width:${Math.max(pct, 2)}%;background:${TIER_COL[t]}"></i></div></div>`;
  }).join('') + `<div class="tt one"><span class="tier" style="background:#c99a00;color:#1b0f00">1 of 1</span><b>0.05%</b><span>One Ultimate Beanie hides in the box. Nobody knows which one until it's minted.</span><div class="q">?</div></div>`;
  if ($('examples')) $('examples').innerHTML = [0, 1, 3, 4, 7, 11].map((i) => card({ ...T[i], x_bitbeanie: { beanie_id: T[i].beanie, rarity_rank: T[i].rank } }, T[i].img)).join('');
}
function setupTabs() {
  const tabs = [['tabW', 'paneW'], ['tabS', 'paneS']];
  tabs.forEach(([t, p]) => $(t).onclick = () => tabs.forEach(([t2, p2]) => { $(t2).setAttribute('aria-selected', t2 === t); $(p2).hidden = t2 !== t; }));
}

/* ---------- wallet check page ---------- */
async function memoTest() {
  if (!wallet) return openWalletMenu();
  const out = $('memoOut');
  try {
    out.textContent = 'Approve the test in your wallet…';
    const bh = await umi.rpc.getLatestBlockhash({ commitment: 'confirmed' });
    let tx = transactionBuilder().add(addMemo(umi, { memo: 'bitBeanieBabies wallet check' })).setBlockhash(bh).build(umi);
    tx = await umi.identity.signTransaction(tx);
    const sig = await umi.rpc.sendTransaction(tx, { skipPreflight: false, commitment: 'confirmed' });
    out.textContent = 'Test passed. Your wallet signed a harmless note (no SOL moved except a tiny fee).';
  } catch (e) { out.textContent = 'Test result: ' + String(e?.message || e).slice(0, 160); }
}

// extra wallet checks: each one isolates one part of the mint transaction
async function runCheck(id, outId, build, extraSign) {
  if (!wallet) return openWalletMenu();
  const out = $(outId);
  try {
    out.textContent = 'Approve the test in your wallet…';
    const bh = await umi.rpc.getLatestBlockhash({ commitment: 'confirmed' });
    let tx = (await build()).setBlockhash(bh).build(umi);
    tx = await umi.identity.signTransaction(tx);
    for (const k of extraSign || []) tx = await k.signTransaction(tx);
    const sig = await umi.rpc.sendTransaction(tx, { skipPreflight: false, commitment: 'confirmed' });
    out.textContent = 'Passed. The wallet signed without a red warning.';
    return sig;
  } catch (e) { out.textContent = 'Result: ' + String(e?.message || e).slice(0, 160); }
}
function payTest() {
  return runCheck('payTest', 'payOut', () => transactionBuilder().add(transferSol(umi, { destination: publicKey(cfg.treasury), amount: sol(0.01) })));
}
function signerTest() {
  const kp = generateSigner(umi);
  return runCheck('signerTest', 'signerOut', async () => {
    const rent = await umi.rpc.getRent(0);
    return transactionBuilder().add(createAccount(umi, { newAccount: kp, lamports: rent, space: 0, programId: publicKey('11111111111111111111111111111111') }));
  }, [kp]);
}
async function tunedMintTest() {
  const asset = generateSigner(umi);
  const sig = await runCheck('tunedTest', 'tunedOut', async () => transactionBuilder()
    .add(setComputeUnitPrice(umi, { microLamports: 1000 }))
    .add(setComputeUnitLimit(umi, { units: 300_000 }))
    .add(mintV1(umi, {
      candyMachine: publicKey(cfg.candyMachine), asset, collection: publicKey(cfg.collection), ...holdingOwner(),
      mintArgs: { solPayment: some({ destination: publicKey(cfg.treasury) }) }, group: some('public'),
    })), [asset]);
  if (sig) { $('tunedOut').textContent = 'Passed and minted! Opening your Beanie…'; await reveal(asset.publicKey.toString()); }
}


/* ---------- mobile: example swipe dots + swinging hang tag ---------- */
function setupExampleSwipe() {
  const row = $('examples'), dots = $('exDots');
  if (!row || !dots) return;
  const cards = [...row.children];
  dots.innerHTML = cards.map(() => '<i></i>').join('');
  const mark = () => {
    const mid = row.scrollLeft + row.clientWidth / 2;
    let best = 0, bd = 1e9;
    cards.forEach((c, i) => { const d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid); if (d < bd) { bd = d; best = i; } });
    cards.forEach((c, i) => c.classList.toggle('on', i === best));
    [...dots.children].forEach((d, i) => d.classList.toggle('on', i === best));
  };
  row.addEventListener('scroll', () => requestAnimationFrame(mark), { passive: true });
  mark();
}
function setupHangTag() {
  // phone: small tag in the lore (#hangtag); PC: big pixel heart in the side column (#bigtag)
  const tags = ['hangtag', 'bigtag'].map($).filter(Boolean);
  if (!tags.length) return;
  const nav = document.querySelector('nav'), clip = $('navclip');
  const live = () => tags.find((t) => t.offsetParent !== null);
  const setNav = () => {
    document.documentElement.style.setProperty('--navh', nav.getBoundingClientRect().height + 'px');
    // clip position comes from the layout box (offsetLeft ignores the swing), so it never follows the swing
    const t = live();
    if (clip && t) { clip.hidden = false; clip.style.left = Math.round(t.parentElement.getBoundingClientRect().left + t.offsetLeft + Number(t.dataset.pinx) - 6) + 'px'; }
    else if (clip) clip.hidden = true;
  };
  let lastW = innerWidth;
  setNav(); addEventListener('load', setNav);
  addEventListener('resize', () => { if (innerWidth !== lastW) { lastW = innerWidth; setNav(); } else document.documentElement.style.setProperty('--navh', nav.getBoundingClientRect().height + 'px'); });
  const hook = () => tags.forEach((t) => t.parentElement.classList.toggle('hooked', Math.abs(t.parentElement.getBoundingClientRect().top - nav.getBoundingClientRect().bottom) < 1.5));
  addEventListener('scroll', hook, { passive: true }); hook();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let angle = 0, vel = 0, lastY = scrollY, running = false, cur = null;
  const step = () => {
    // only a tag hooked onto the header clip swings; a loose tag rests still in its pose
    if (!cur.parentElement.classList.contains('hooked')) { cur.style.transform = ''; angle = vel = 0; running = false; return; }
    const heavy = cur && cur.id === 'bigtag';
    vel += -(heavy ? 0.045 : 0.06) * angle; vel *= heavy ? 0.94 : 0.92;
    const lim = heavy ? 14 : 28; angle = Math.max(-lim, Math.min(lim, angle + vel));
    cur.style.transform = `rotate(${angle.toFixed(2)}deg)`;
    if (Math.abs(angle) > 0.05 || Math.abs(vel) > 0.05) requestAnimationFrame(step);
    else { cur.style.transform = ''; angle = vel = 0; running = false; }
  };
  addEventListener('scroll', () => {
    const dy = scrollY - lastY; lastY = scrollY;
    const t = live(); if (!t) return;
    if (cur && cur !== t) cur.style.transform = '';
    cur = t;
    if (!t.parentElement.classList.contains('hooked')) return;
    vel += Math.max(-3, Math.min(3, dy * (t.id === 'bigtag' ? 0.035 : 0.06)));
    if (!running) { running = true; requestAnimationFrame(step); }
  }, { passive: true });
}

/* ---------- my Beanies (holder lookup) ---------- */
// Free RPCs refuse "all assets owned by X" searches, so docs/assets.json lists every Beanie asset
// (written by holder-index.yml), newer mints are found live from the collection's history,
// and the owners are read live in batches of 100.
const CORE_ID = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';
const CM_PROGRAMS = ['CMAGAKJ67e9hRZgfC5SFTbZH8MgEmtqazKXjmkaJjWTJ', 'CMACYFENjoBMHzapRXyo1JZkVS6EtaDDzkjMrmQLvr4J'];
const ME_ESCROW = '1BWutmTvYPwDtmw9abTkS4Ssr8no61spGAvW1X6NDix';
let holdIndex = null;
function readCoreAsset(d) {
  // AssetV1: key(1) owner(32) updateAuthority(tag 1 + 32) name(u32+bytes) uri(u32+bytes)
  if (!d || d[0] !== 1) return null;
  const owner = new PublicKey(d.subarray(1, 33)).toBase58();
  const tag = d[33]; let o = 34;
  const coll = tag === 2 ? new PublicKey(d.subarray(34, 66)).toBase58() : null;
  if (tag !== 0) o += 32;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const nl = dv.getUint32(o, true); o += 4; const name = new TextDecoder().decode(d.subarray(o, o + nl)); o += nl;
  const ul = dv.getUint32(o, true); o += 4; const uri = new TextDecoder().decode(d.subarray(o, o + ul));
  return { owner, coll, name, uri };
}
// Mints newer than the index: few, so read them slowly (2 at a time, at most 25) to stay under the free RPC's limits.
async function newMintsSince(until) {
  const sigs = (await conn.getSignaturesForAddress(new PublicKey(cfg.collection), { until: until || undefined, limit: 25 })).filter((s) => !s.err);
  const todo = sigs.filter((s) => !recentSeen.has(s.signature));
  const txs = new Array(todo.length).fill(null); let next = 0;
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (next < todo.length) { const i = next++; try { txs[i] = await conn.getParsedTransaction(todo[i].signature, { maxSupportedTransactionVersion: 0 }); } catch {} }
  }));
  todo.forEach((s, i) => {
    const tx = txs[i]; if (!tx) return;
    recentSeen.set(s.signature, null);
    const keys = tx.transaction.message.accountKeys; const fee = keys[0].pubkey.toString();
    if (!tx.transaction.message.instructions.some((ix) => CM_PROGRAMS.includes(ix.programId.toString()))) return;
    const a = keys.find((k) => k.signer && k.pubkey.toString() !== fee && k.pubkey.toString() !== cfg.deposit);
    if (a) recentSeen.set(s.signature, { addr: a.pubkey.toString() });
  });
  return sigs.map((s) => recentSeen.get(s.signature)?.addr).filter(Boolean);
}
function holdMsg(html) { $('holdOut').innerHTML = html; }
async function lookupWallet(addr) {
  addr = String(addr || '').trim();
  let pk; try { pk = new PublicKey(addr); } catch { holdMsg('<p class="status warn">That doesn\'t look like a Solana wallet address. Paste the whole address (32 to 44 letters and numbers).</p>'); return; }
  addr = pk.toBase58();
  $('holdAddr').value = addr;
  history.replaceState(null, '', '?wallet=' + addr);
  $('holdBtn').disabled = true;
  holdMsg('<p class="muted loading">Looking through all the Beanies…</p>');
  try {
    // The index (refreshed every few minutes) already knows every owner. Live calls only confirm this
    // wallet's Beanies and catch mints newer than the index: a handful of requests instead of hundreds.
    // Results come from the site's own list (every Beanie, its owner and metadata, refreshed every 5 minutes),
    // so a lookup works even when the free Solana servers are busy or block this visitor.
    // The only live call looks for mints newer than that list, with a short time limit.
    holdIndex = await fetch('assets.json?t=' + Math.floor(Date.now() / 60000), { cache: 'no-store' }).then((r) => r.json());
    const owners = holdIndex.owners || {}, uris = holdIndex.uris || {};
    const total = Object.keys(owners).length;
    if (!total) throw new Error('no Beanie list');
    const arw = (u) => String(u || '').replace(/^ar:/, 'https://arweave.net/');
    const mine = Object.keys(owners).filter((k) => owners[k] === addr && uris[k]).map((k) => ({ addr: k, uri: arw(uris[k]), name: 'bitBeanie' }));
    let live = true;
    try {
      const fresh = await Promise.race([newMintsSince(holdIndex.until), new Promise((_, no) => setTimeout(() => no(new Error('slow')), 7000))]);
      const unknown = fresh.filter((k) => !(k in owners)).slice(0, 10);
      if (unknown.length) {
        const infos = await conn.getMultipleAccountsInfo(unknown.map((x) => new PublicKey(x)));
        infos.forEach((inf, j) => {
          if (!inf || inf.owner.toString() !== CORE_ID) return;
          const a = readCoreAsset(inf.data);
          if (a && a.owner === addr && a.coll === cfg.collection) mine.push({ ...a, addr: unknown[j] });
        });
      }
    } catch { live = false; }
    const who = addr === ME_ESCROW ? 'Magic Eden\'s escrow' : short(addr);
    if (!mine.length) {
      holdMsg(`<div class="empty"><h3>No Beanies in ${esc(who)} right now</h3><p class="muted">Checked all ${total.toLocaleString()} minted Beanies. If you just minted, give it a minute and look again.</p></div>`);
      return;
    }
    const items = await Promise.all(mine.map(async (a) => {
      if (cfg.placeholder && a.uri === cfg.placeholder) return { rank: 1e9, html: sealedCard() };
      try { const m = await meta(a.uri); return { rank: rankOf(m) || 1e8, tier: trait(m, 'Tier'), html: card(m, m.image, `<a class="minted-by" href="https://solscan.io/token/${esc(a.addr)}" target="_blank" rel="noopener">View on Solscan</a>`) }; }
      catch { return { rank: 1e8, html: `<article class="card"><div class="body"><h3>${esc(a.name)}</h3><p class="muted">Picture is still loading. Try again soon.</p></div></article>` }; }
    }));
    items.sort((x, y) => x.rank - y.rank);
    const tiers = ['Grail', 'Rare', 'Uncommon', 'Common'].map((t) => [t, items.filter((x) => x.tier === t).length]).filter(([, n]) => n);
    const best = items[0].rank < 1e8 ? items[0].rank : 0;
    holdMsg(`<div class="sum"><div><b>${mine.length}</b><span>${mine.length === 1 ? 'Beanie' : 'Beanies'} in ${esc(who)}</span></div>
      ${best ? `<div><b>#${best.toLocaleString()}</b><span>best rank</span></div>` : ''}
      <div class="tiers2">${tiers.map(([t, n]) => `<span class="tier" style="background:${TIER_COL[t]}">${n} ${t}</span>`).join('')}</div></div>
      <div class="grid">${items.map((x) => x.html).join('')}</div>${live ? '' : '<p class="small" style="margin-top:18px">Mints from the last few minutes may not show yet. Look again soon.</p>'}`);
  } catch (e) {
    console.warn('lookup', e);
    holdMsg('<p class="status warn">Can\'t reach the Solana network from this connection right now. Try again in a minute, turn off VPN or ad blocker, or use mobile data.</p>');
  } finally { $('holdBtn').disabled = false; }
}
function setupHolders() {
  $('holdForm').onsubmit = (e) => { e.preventDefault(); lookupWallet($('holdAddr').value); };
  $('holdConnect').onclick = () => wallet ? lookupWallet(wallet.publicKey.toString()) : openWalletMenu();
  const q = new URLSearchParams(location.search).get('wallet');
  if (q) lookupWallet(q);
}

/* ---------- rarity page ---------- */
function renderRarity() {
  const box = $('oddsTables'); if (!box || !site.odds) return;
  const labels = { 'Tier': 'Tier', 'Tag Generation': 'Tag generation', 'Tag Icon': 'Tag icon', 'Tag Condition': 'Tag condition', 'Background': 'Background' };
  box.innerHTML = Object.keys(labels).map((t) => {
    const rows = Object.entries(site.odds[t]).filter(([v]) => !(t === 'Tag Condition' && v === 'No Tag') && v !== 'None');
    const max = Math.max(...rows.map(([, p]) => p));
    return `<div class="otab"><h3>${labels[t]}</h3>${rows.map(([v, p]) => `<div class="orow"><span>${esc(v)}</span><i><b style="width:${(100 * p / max).toFixed(1)}%"></b></i><em>${p < 1 ? p.toFixed(1) : p.toFixed(p < 10 ? 1 : 0)}%</em></div>`).join('')}</div>`;
  }).join('');
}

async function pickRpc() {
  for (const u of RPCS) {
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 5000);
      const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"getSlot"}', signal: ctl.signal });
      clearTimeout(t);
      if (r.ok && (await r.json()).result) return u;
    } catch {}
  }
  return null;
}

/* ---------- boot ---------- */
{
  const isMint = !!$('mintBtn');
  if ($('memoTest')) { $('memoTest').onclick = memoTest; $('payTest').onclick = payTest; $('signerTest').onclick = signerTest; $('tunedTest').onclick = tunedMintTest; }
  if ($('walletBtn')) $('walletBtn').onclick = () => wallet ? null : openWalletMenu();
  if (isMint) $('mintBtn').onclick = mint;
  if ($('beanBtn')) $('beanBtn').onclick = mintBean;
  if ($('moreBtn')) $('moreBtn').onclick = () => { recentLimit = Math.min(recentLimit + 12, 60); $('moreBtn').disabled = true; loadRecent().finally(() => { $('moreBtn').disabled = false; }); };
  document.querySelectorAll('[data-close]').forEach((b) => b.onclick = () => { b.closest('.modal').hidden = true; });
  (async () => {
    [cfg, site] = await Promise.all([fetch('config.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => ({})), fetch('site.json').then((r) => r.json())]);
    renderRarity();
    if ($('wall')) { renderTeaser(); setupExampleSwipe(); setupHangTag(); }
    if ($('holdForm')) setupHolders(); // works from the site's list; no need to wait for an RPC check
    if (!isMint) return;
    renderWallet(); setupTabs(); refreshTicker(); if (location.hash.startsWith('#beanpreview')) refreshBean(); setInterval(refreshTicker, 30000);
    if (!cfg.ready) setStatus('The test machine is still being set up. Check back in a few minutes.', 'warn');
    RPC = await pickRpc();
    if (!RPC) {
      const msg = '<li class="muted">Can\'t reach the Solana network from this connection right now. Try again in a minute, turn off VPN or ad blocker, or use mobile data.</li>';
      if ($('feed')) $('feed').innerHTML = msg; if ($('recent')) $('recent').innerHTML = '<p class="muted">Can\'t reach the Solana network from this connection right now. Try again in a minute.</p>';
      setStatus('Can\'t reach the Solana network from this connection. Sending SOL to the mint address still works.', 'warn');
      RPC = RPCS[0];
    }
    conn = new Connection(RPC, 'confirmed');
    umi = createUmi(RPC, 'confirmed').use(mplCandyMachine()).use(mplCore());
    refreshCounter(); setupSend(); loadRecent(); refreshBean(); setInterval(refreshBean, 60000);
    setInterval(refreshCounter, 30000); setInterval(loadRecent, 90000); setInterval(refreshBalance, 45000);
  })();
}
