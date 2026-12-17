// Writes docs/assets.json: every Beanie asset address in the collection (read-only, Helius DAS).
// Also stores each asset's owner, so the "My Beanies" page needs almost no RPC calls (free RPCs rate-limit
// per visitor IP). The page checks only that wallet's Beanies live, plus mints newer than `until`.
import fs from 'node:fs';
const RPC = process.env.MAINNET_RPC_URL;
const cfg = JSON.parse(fs.readFileSync('docs/config.json', 'utf8'));
const call = async (method, params) => {
  const r = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (!('result' in r)) throw new Error(method + ': ' + JSON.stringify(r.error || r).slice(0, 160));
  return r.result;
};
// a signature a little back from the newest, taken first: anything minted while DAS catches up is re-checked live by the page
const recent = await call('getSignaturesForAddress', [cfg.collection, { limit: 5 }]);
const newest = recent[recent.length - 1];
const owners = {}, uris = {};
for (let page = 1; page < 30; page++) {
  const r = await call('getAssetsByGroup', { groupKey: 'collection', groupValue: cfg.collection, page, limit: 1000 });
  for (const it of r.items || []) if (!it.burnt) { owners[it.id] = it.ownership?.owner || ''; uris[it.id] = (it.content?.json_uri || '').replace('https://arweave.net/', 'ar:'); }
  if ((r.items || []).length < 1000) break;
}
const assets = Object.keys(owners).sort();
const own = Object.fromEntries(assets.map((a) => [a, owners[a]]));
const uri = Object.fromEntries(assets.map((a) => [a, uris[a]]));
const out = 'docs/assets.json';
const old = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
if (JSON.stringify(old.owners) === JSON.stringify(own) && JSON.stringify(old.uris) === JSON.stringify(uri)) { console.log('UNCHANGED', assets.length); process.exit(0); }
fs.writeFileSync(out, JSON.stringify({ updated: new Date().toISOString(), until: newest?.signature || null, owners: own, uris: uri }) + '\n');
console.log('WROTE', assets.length, 'assets, until', newest?.signature);
