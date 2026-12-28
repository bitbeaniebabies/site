// Writes docs/history.json: the newest mints and every send-to-mint payment (read-only).
// The free browser RPCs forget transactions after a day or two, so the mint page starts from this file
// and only asks them for what is newer. Runs in holder-index.yml every 5 minutes, reading new transactions only.
import fs from 'node:fs';
import { MEMO_PREFIX } from '../lib/ledger.mjs';
const RPC = process.env.MAINNET_RPC_URL;
const cfg = JSON.parse(fs.readFileSync('docs/config.json', 'utf8'));
const OUT = 'docs/history.json';
const KEEP_MINTS = 80; // the page shows 60 at most; a few spare for burned Beanies
const CM = ['CMAGAKJ67e9hRZgfC5SFTbZH8MgEmtqazKXjmkaJjWTJ', 'CMACYFENjoBMHzapRXyo1JZkVS6EtaDDzkjMrmQLvr4J'];
const old = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { mints: [], ledger: [] };
const nap = (ms) => new Promise((ok) => setTimeout(ok, ms));
const call = async (method, params) => {
  for (let t = 0; ; t++) {
    let r = null, txt = '';
    try {
      const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      txt = await res.text(); r = JSON.parse(txt);
    } catch (e) { txt ||= String(e.message); }
    // null = transaction not readable yet: try again too, so nothing is skipped for good
    if (r && r.result != null) return r.result;
    if (t >= 6) throw new Error(method + ': ' + (r ? JSON.stringify(r.error || r) : txt).slice(0, 160));
    await nap(1500 * (t + 1));
  }
};
// all successful signatures newer than `until`, newest first
async function sigsSince(address, until, max) {
  const out = []; let before;
  while (out.length < max) {
    const page = await call('getSignaturesForAddress', [address, { limit: Math.min(1000, max - out.length), until, before, commitment: 'finalized' }]);
    out.push(...page);
    if (!page.length || page.length < 1000) break;
    before = page[page.length - 1].signature;
  }
  return out;
}
// CACHE_FILE (first run only): keeps read transactions on disk, so an interrupted run continues where it stopped
const CACHE = process.env.CACHE_FILE;
const txCache = new Map(CACHE && fs.existsSync(CACHE) ? fs.readFileSync(CACHE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
async function getTx(sig) {
  if (!txCache.has(sig)) {
    txCache.set(sig, await call('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'finalized' }]));
    if (CACHE) fs.appendFileSync(CACHE, JSON.stringify([sig, txCache.get(sig)]) + '\n');
    await nap(Number(process.env.PACE_MS || 150));
  }
  return txCache.get(sig);
}
const keysOf = (tx) => tx.transaction.message.accountKeys;

// ---- recently minted ----
const colSigs = await sigsSince(cfg.collection, old.colUntil, old.colUntil ? 1000 : 400);
const mints = [];
for (const s of colSigs) {
  if (s.err || mints.length >= KEEP_MINTS) continue;
  const tx = await getTx(s.signature), keys = keysOf(tx), fee = keys[0].pubkey;
  if (!tx.transaction.message.instructions.some((ix) => CM.includes(ix.programId))) continue;
  const a = keys.find((k) => k.signer && k.pubkey !== fee && k.pubkey !== cfg.deposit);
  if (a) mints.push({ s: s.signature, t: s.blockTime, a: a.pubkey, v: fee === cfg.deposit ? 'send to mint' : 'wallet mint' });
}

// ---- payment feed: only what lib/ledger.mjs needs. Payment = [from, lamports]; bot mint = buyer + asset ----
const depSigs = await sigsSince(cfg.deposit, old.depUntil, 100000);
const ledger = [];
for (const s of depSigs) {
  if (s.err) continue;
  const tx = await getTx(s.signature), keys = keysOf(tx);
  const ixs = [...tx.transaction.message.instructions, ...(tx.meta?.innerInstructions || []).flatMap((i) => i.instructions)];
  const row = { s: s.signature, t: s.blockTime };
  const pays = ixs.filter((ix) => ix.program === 'system' && ix.parsed?.type === 'transfer' && ix.parsed.info.destination === cfg.deposit && ix.parsed.info.source !== cfg.deposit)
    .map((ix) => [ix.parsed.info.source, Number(ix.parsed.info.lamports)]);
  if (pays.length) row.p = pays;
  if (keys[0].pubkey === cfg.deposit) for (const ix of ixs) {
    const memo = ix.program === 'spl-memo' && typeof ix.parsed === 'string' ? ix.parsed : '', at = memo.indexOf(MEMO_PREFIX);
    const buyer = at >= 0 && (memo.slice(at + MEMO_PREFIX.length).match(/[1-9A-HJ-NP-Za-km-z]{32,44}/) || [])[0];
    if (buyer) { row.b = buyer; row.a = keys.find((k) => k.signer && k.pubkey !== cfg.deposit)?.pubkey; }
  }
  if (row.p || row.b) ledger.push(row);
}

if (!mints.length && !ledger.length && old.colUntil) { console.log('HISTORY unchanged'); process.exit(0); }
const next = {
  updated: new Date().toISOString(),
  colUntil: colSigs[0]?.signature || old.colUntil, depUntil: depSigs[0]?.signature || old.depUntil,
  mints: [...mints, ...old.mints].slice(0, KEEP_MINTS), ledger: [...ledger, ...old.ledger],
};
fs.writeFileSync(OUT, JSON.stringify(next) + '\n');
console.log('HISTORY', next.mints.length, 'mints,', next.ledger.length, 'ledger rows, new:', mints.length, ledger.length);
