// Shared by the site (live payment feed) and the bot (who to mint for).
// Reads the deposit address's on-chain history and adds up what each wallet sent.
export const LAMPORTS = 1_000_000_000;
export const MEMO_PREFIX = 'bbmint:';

function allIx(tx) {
  const out = [...(tx.transaction.message.instructions || [])];
  for (const inner of tx.meta?.innerInstructions || []) out.push(...inner.instructions);
  return out;
}
// Newer wallets can send "version 1" transactions, which this web3.js version refuses to read.
// Ask the RPC for them directly (accepts version 1), so one such tx never blocks the bot or the feed.
export async function getParsedTxAny(conn, signature) {
  try { return await conn.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }); }
  catch (e) {
    if (!/Transaction version|not supported/i.test(e.message || '')) throw e;
    const r = await fetch(conn.rpcEndpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }] }) });
    const j = await r.json();
    if (j.error) throw new Error('v1 tx read failed: ' + (j.error.message || '').slice(0, 80));
    return j.result;
  }
}
const key = (k) => (typeof k === 'string' ? k : k.pubkey ? k.pubkey.toString() : k.toString());

// txs: [{ signature, blockTime, tx }] where tx = parsed transaction (jsonParsed)
export function analyze(txs, deposit, { priceLamports, exclude = [] }) {
  const buyers = new Map();
  const payments = [];
  const get = (a) => {
    if (!buyers.has(a)) buyers.set(a, { address: a, paid: 0, minted: 0, mints: [], lastTime: 0 });
    return buyers.get(a);
  };
  const sorted = [...txs].filter((t) => t.tx && !t.tx.meta?.err).sort((a, b) => (a.blockTime || 0) - (b.blockTime || 0));
  for (const t of sorted) {
    const keys = t.tx.transaction.message.accountKeys.map((k) => ({ pubkey: key(k), signer: k.signer }));
    const feePayer = keys[0].pubkey;
    const ixs = allIx(t.tx);
    // incoming SOL payments
    let byFrom = {};
    for (const ix of ixs) {
      if (ix.program === 'system' && ix.parsed?.type === 'transfer') {
        const { source, destination, lamports } = ix.parsed.info;
        if (destination === deposit && source !== deposit && !exclude.includes(source)) {
          byFrom[source] = (byFrom[source] || 0) + Number(lamports);
        }
      }
    }
    for (const [from, lamports] of Object.entries(byFrom)) {
      const b = get(from);
      b.paid += lamports;
      b.lastTime = Math.max(b.lastTime, t.blockTime || 0);
      payments.push({ signature: t.signature, time: t.blockTime, from, lamports, totalAfter: b.paid });
    }
    // mints the bot did for a buyer (memo "bbmint:<buyer>" in a tx paid by the bot)
    if (feePayer === deposit) {
      for (const ix of ixs) {
        const memo = (ix.program === 'spl-memo' && typeof ix.parsed === 'string') ? ix.parsed : null;
        // the memo text can carry a 4-byte length prefix, so search for the tag anywhere
        const at = memo ? memo.indexOf(MEMO_PREFIX) : -1;
        if (at >= 0) {
          const buyer = (memo.slice(at + MEMO_PREFIX.length).match(/[1-9A-HJ-NP-Za-km-z]{32,44}/) || [''])[0];
          if (!buyer) continue;
          const asset = keys.find((k) => k.signer && k.pubkey !== deposit)?.pubkey;
          const b = get(buyer);
          b.minted += 1;
          b.mints.push({ signature: t.signature, asset, time: t.blockTime });
        }
      }
    }
  }
  for (const b of buyers.values()) {
    b.earned = Math.floor(b.paid / priceLamports);
    b.owed = Math.max(0, b.earned - b.minted);
    const rem = b.paid - b.earned * priceLamports;
    b.leftover = rem;
    b.needed = rem > 0 ? priceLamports - rem : 0;
  }
  return { buyers, payments: payments.reverse() };
}

// Fetch the full (or newest) history of an address with a web3.js Connection, caching parsed txs.
export async function syncHistory(conn, address, cache, { max = 1000, concurrency = 3, delay = 0, cap = 0 } = {}) {
  const sigs = [];
  let before;
  while (sigs.length < max) {
    const page = await conn.getSignaturesForAddress(address, { before, limit: 1000 }, 'confirmed');
    if (!page.length) break;
    let hitKnown = false;
    for (const s of page) {
      if (cache.has(s.signature)) { hitKnown = true; break; }
      sigs.push(s);
    }
    if (hitKnown || page.length < 1000) break;
    before = page[page.length - 1].signature;
  }
  if (cap && sigs.length > cap) sigs.length = cap; // browsers: only the newest few (free RPCs block heavy visitors)
  if (!cache.missing) cache.missing = new Map();
  const todo = [...sigs.filter((s) => !s.err), ...cache.missing.values()];
  cache.missing.clear();
  for (const s of sigs.filter((s) => s.err)) cache.set(s.signature, { signature: s.signature, blockTime: s.blockTime, tx: null });
  let i = 0;
  async function worker() {
    while (i < todo.length) {
      const s = todo[i++];
      let tx = null;
      for (let a = 0; a < 4 && !tx; a++) {
        try { tx = await getParsedTxAny(conn, s.signature); }
        catch (e) { await new Promise((r) => setTimeout(r, 1500 * (a + 1))); }
      }
      if (tx) cache.set(s.signature, { signature: s.signature, blockTime: s.blockTime ?? tx.blockTime, tx });
      else cache.missing.set(s.signature, s);
      if (delay) await new Promise((r) => setTimeout(r, delay));
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  return { txs: [...cache.values()], complete: cache.missing.size === 0 };
}
