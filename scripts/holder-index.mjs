// Writes docs/assets.json: every Beanie asset address in the collection (read-only, Helius DAS).
// The "My Beanies" page reads this list and checks owners live, because free browser RPCs
// refuse owner searches (getProgramAccounts). Mints newer than `until` are found live on the page.
import fs from 'node:fs';
const RPC = process.env.MAINNET_RPC_URL;
const cfg = JSON.parse(fs.readFileSync('docs/config.json', 'utf8'));
const call = async (method, params) => {
  const r = await (await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  if (!('result' in r)) throw new Error(method + ': ' + JSON.stringify(r.error || r).slice(0, 160));
  return r.result;
};
// a signature a little back from the newest, taken first: anything minted while DAS catches up is re-checked live by the page
const recent = await call('getSignaturesForAddress', [cfg.collection, { limit: 15 }]);
const newest = recent[recent.length - 1];
const ids = new Set();
for (let page = 1; page < 30; page++) {
  const r = await call('getAssetsByGroup', { groupKey: 'collection', groupValue: cfg.collection, page, limit: 1000 });
  for (const it of r.items || []) if (!it.burnt) ids.add(it.id);
  if ((r.items || []).length < 1000) break;
}
const assets = [...ids].sort();
const out = 'docs/assets.json';
const old = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
if (JSON.stringify(old.assets) === JSON.stringify(assets)) { console.log('UNCHANGED', assets.length); process.exit(0); }
fs.writeFileSync(out, JSON.stringify({ updated: new Date().toISOString(), until: newest?.signature || null, assets }) + '\n');
console.log('WROTE', assets.length, 'assets, until', newest?.signature);
