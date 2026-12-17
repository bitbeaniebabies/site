// Read-only: are any Beanies listed or sold on secondary? Prints only public data.
import fs from 'node:fs';
const RPC = process.env.MAINNET_RPC_URL;
const cfg = JSON.parse(fs.readFileSync('docs/config.json', 'utf8'));
const ours = new Set([cfg.treasury, cfg.deposit, '4G8orWvcxTRJ36JoBXx8CEzSzNAk97tQPFhnWqZNUXrB']);
const MKT = {
  M2mx93ekt1fmXSVkTrUL9xVFHkmME8HTUi5Cyc5aF7K: 'MagicEden', M3mxk5W2tt27WGT7THox7PmgRDp4m6NEhL5xvxrBfS1T: 'MagicEden-MMM',
  mmm3XBJg5gk8XJxEKBvdgptZz6SgK4tXvn36sodowMc: 'MagicEden-MMM', TCMPhJdwDryooaGtiocG1u3xcYbRpiJzb283XfCZsDp: 'Tensor',
  TSWAPaqyCSx2KABk68Shruf4rp7CxcNi8hAsbdwmHbN: 'TensorSwap', TAMM6ub33ij1mbetoMyVBLeKY5iP41i4UPUJQGkhfsg: 'TensorAMM',
  hadeK9DLv9eA7ya5KCTqSvSvRZeJC3JgD5a9Y3CNbvu: 'Hadeswap', '5SKmrbAxnHV2sgqyDXkGrLrokZYtWWVEEZoFcMgLeqmF': 'OpenSea?',
};
const rpc = async (method, params) => { for (let i = 0; i < 10; i++) { let r; try { r = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json(); } catch { r = {}; } if (r.result !== undefined) { await new Promise((s) => setTimeout(s, 110)); return r.result; } await new Promise((s) => setTimeout(s, 2000 * (i + 1))); } throw new Error(method + ' failed'); };
const assets = []; for (let page = 1; page < 10; page++) { const r = await rpc('getAssetsByGroup', { groupKey: 'collection', groupValue: cfg.collection, page, limit: 1000 }); assets.push(...r.items); if (r.items.length < 1000) break; }
console.log('ASSETS', assets.length);
let delegated = 0, frozen = 0, mktOwned = 0; const owners = new Map();
for (const a of assets) { const o = a.ownership || {}; owners.set(o.owner, (owners.get(o.owner) || 0) + 1);
  if (o.delegated || o.frozen || MKT[o.owner]) console.log('LISTED?', a.content?.metadata?.name, a.id, 'owner', o.owner, 'delegate', o.delegate, 'frozen', o.frozen);
  if (o.delegated) delegated++; if (o.frozen) frozen++; if (MKT[o.owner]) mktOwned++; }
console.log('delegated', delegated, 'frozen', frozen, 'owned by marketplace', mktOwned, 'unique owners', owners.size);
const ESC='1BWutmTvYPwDtmw9abTkS4Ssr8no61spGAvW1X6NDix'; const team=new Set([...ours]); let people=0, listed=owners.get(ESC)||0; for (const [o] of owners) if (!team.has(o) && o!==ESC) people++; console.log('HOLDERS wallets (excl. team, holding, ME escrow)', people, '| listed in ME escrow', listed, '| team/holding owned', [...team].map(t=>owners.get(t)||0).join('/')); process.exit(0);
let sales = 0, mktTx = 0, transfers = 0;
for (const a of assets) {
  const sigs = await rpc('getSignaturesForAddress', [a.id, { limit: 100 }]);
  for (const s of sigs) { if (s.err) continue;
    const tx = await rpc('getTransaction', [s.signature, { maxSupportedTransactionVersion: 0, encoding: 'json' }]);
    if (!tx) continue; const keys = [...tx.transaction.message.accountKeys, ...(tx.meta.loadedAddresses?.writable || []), ...(tx.meta.loadedAddresses?.readonly || [])];
    const signer = keys[0]; const ix = [...new Set((tx.meta.logMessages || []).filter((l) => l.includes('Instruction:')).map((l) => l.replace('Program log: Instruction: ', '')))].join('|'); const solDelta = tx.meta.postBalances.map((b, i) => [keys[i], (b - tx.meta.preBalances[i]) / 1e9]).filter(([, d]) => Math.abs(d) > 0.001).map(([k, d]) => k.slice(0, 6) + ':' + d.toFixed(3)).join(' '); const hits = keys.filter((k) => MKT[k]).map((k) => MKT[k]);
    if (hits.length) { mktTx++; console.log('MARKET TX', a.content?.metadata?.name, 'ASSET', a.id, 'OWNER', a.ownership?.owner, new Date(tx.blockTime * 1000).toISOString(), [...new Set(hits)].join(','), 'signer', signer, 'ix', ix, 'sol', solDelta, s.signature); }
    else if (!ours.has(signer)) { transfers++; if (0) console.log('OTHER TX by holder', a.content?.metadata?.name, new Date(tx.blockTime * 1000).toISOString(), 'signer', signer, 'ix', ix, 'sol', solDelta, s.signature); }
  }
  await new Promise((s) => setTimeout(s, 120));
}
console.log('SUMMARY assets', assets.length, '| marketplace txs', mktTx, '| other holder txs', transfers, '| currently delegated/frozen', delegated, frozen);
