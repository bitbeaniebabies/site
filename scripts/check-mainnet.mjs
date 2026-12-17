// Checks the mainnet secrets without printing them: derives public addresses, checks the seed, reads balances.
import { Keypair, Connection, PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
const want = { MAINNET_ADMIN_KEY: '4G8orWvcxTRJ36JoBXx8CEzSzNAk97tQPFhnWqZNUXrB', MAINNET_BOT_KEY: 'DxoCJd761CQRTkj4DeYvs4cZC2PbXtUCGNxGcuhgKZMU' };
const conn = new Connection(process.env.MAINNET_RPC_URL, 'confirmed');
let bad = 0;
for (const [k, addr] of Object.entries(want)) {
  try {
    const pk = Keypair.fromSecretKey(bs58.decode((process.env[k] || '').trim())).publicKey.toBase58();
    const ok = pk === addr; if (!ok) bad++;
    console.log(k, ok ? 'OK' : 'WRONG (gives ' + pk + ')', '| balance', (await conn.getBalance(new PublicKey(pk))) / 1e9, 'SOL');
  } catch (e) { bad++; console.log(k, 'MISSING or not readable'); }
}
const seed = (process.env.REVEAL_SEED || '').trim();
console.log('REVEAL_SEED', /^[0-9a-f]{64}$/.test(seed) ? 'OK' : 'WRONG or missing (length ' + seed.length + ')'); if (!/^[0-9a-f]{64}$/.test(seed)) bad++;
console.log('treasury balance', (await conn.getBalance(new PublicKey('ApXzNroPRuKvAqZnkWuGHnxELX1sRojTjP6xoTLwW9Ub'))) / 1e9, 'SOL');
try {
  const { TurboFactory } = await import('@ardrive/turbo-sdk');
  const t = TurboFactory.authenticated({ privateKey: process.env.MAINNET_ADMIN_KEY.trim(), token: 'solana', gatewayUrl: process.env.MAINNET_RPC_URL });
  const { winc } = await t.getBalance();
  const [c] = await t.getUploadCosts({ bytes: [240_000] });
  console.log('storage credit covers about', Math.floor(Number(winc) / Number(c.winc)), 'Beanie images (', winc, 'winc, one image', c.winc, ')');
  const [w] = await t.getWincForToken({ tokenAmount: 10_000_000 }).then((x) => [x]);
  console.log('0.01 SOL buys about', Math.floor(Number(w.winc) / Number(c.winc)), 'images');
} catch (e) { console.log('storage check failed', e.message?.slice(0, 120)); }

// mint count (read-only)
try {
  const { createUmi } = await import('@metaplex-foundation/umi-bundle-defaults');
  const { mplCandyMachine, fetchCandyMachine } = await import('@metaplex-foundation/mpl-core-candy-machine');
  const { publicKey } = await import('@metaplex-foundation/umi');
  const fs = await import('node:fs');
  const cfg = JSON.parse(fs.readFileSync('docs/config.json', 'utf8'));
  const umi = createUmi(process.env.MAINNET_RPC_URL).use(mplCandyMachine());
  const cm = await fetchCandyMachine(umi, publicKey(cfg.candyMachine));
  console.log('MINTED', Number(cm.itemsRedeemed), 'of', Number(cm.data.itemsAvailable));
  console.log('deposit (send-to-mint) balance', (await conn.getBalance(new PublicKey(cfg.deposit))) / 1e9, 'SOL');
} catch (e) { console.log('mint count failed', e.message?.slice(0, 160)); }

// top ranks among minted (read-only)
try {
  const { createUmi } = await import('@metaplex-foundation/umi-bundle-defaults');
  const { mplCore, fetchAssetsByCollection } = await import('@metaplex-foundation/mpl-core');
  const { publicKey } = await import('@metaplex-foundation/umi');
  const fs = await import('node:fs');
  const cfg = JSON.parse(fs.readFileSync('docs/config.json', 'utf8'));
  const umi = createUmi(process.env.MAINNET_RPC_URL).use(mplCore());
  // Helius DAS index (cheap) instead of scanning the whole Core program
  const assets = []; for (let page = 1; page < 30; page++) {
    const r = await (await fetch(process.env.MAINNET_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAssetsByGroup', params: { groupKey: 'collection', groupValue: cfg.collection, page, limit: 1000 } }) })).json();
    const items = r.result?.items || []; if (!r.result) throw new Error('DAS: ' + JSON.stringify(r.error || r).slice(0, 120));
    for (const it of items) assets.push({ uri: it.content?.json_uri, name: it.content?.metadata?.name, owner: { toString: () => it.ownership?.owner || '' } });
    if (items.length < 1000) break;
  }
  const rows = [];
  for (const a of assets) {
    if (a.uri === cfg.placeholder) { rows.push({ name: 'SEALED', rank: 99999 }); continue; }
    try {
      const m = await (await fetch(a.uri.replace('https://arweave.net/', 'https://turbo-gateway.com/'))).json();
      const at = (k) => m.attributes?.find((x) => x.trait_type === k)?.value;
      rows.push({ meta: m, name: m.name, rank: Number(m.x_bitbeanie?.rarity_rank || at('Rarity Rank') || 0) || 99998, tier: at('Tier'), owner: a.owner.toString().slice(0, 4) });
    } catch { rows.push({ name: a.name, rank: 99997 }); }
  }
  rows.sort((x, y) => x.rank - y.rank);
  console.log('ASSETS', assets.length);
  for (const r of rows.slice(0, 12)) console.log('TOP', r.rank, '|', r.name, '|', r.tier, '|', r.owner);
  console.log('TOPMETA', JSON.stringify(rows[0].meta));
  console.log('SEALEDCOUNT', rows.filter((r) => r.name === 'SEALED').length);
} catch (e) { console.log('top ranks failed', e.message?.slice(0, 160)); }
// giveaways (read-only): free mints by the admin wallet carry memo "bbfor:<winner> bbgift"
try {
  const sigs = await conn.getSignaturesForAddress(new PublicKey(want.MAINNET_ADMIN_KEY), { limit: 1000 }, 'confirmed');
  // the memo field in this list is not always filled in, so read the newest admin txs themselves
  const gifts = [];
  for (const s of sigs.slice(0, 150)) {
    if (s.err) continue;
    await new Promise((r) => setTimeout(r, 250));
    let memo = s.memo || '';
    if (!memo) {
      let tx = null;
      for (let t = 0; t < 4 && !tx; t++) { try { tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0 }); break; } catch (e) { await new Promise((r) => setTimeout(r, 2000)); } }
      memo = (tx?.transaction.message.instructions || []).filter((i) => i.program === 'spl-memo').map((i) => i.parsed).join(' ');
    }
    if (memo.includes('bbgift')) gifts.push({ ...s, memo });
  }
  console.log('GIVEAWAYS', gifts.length);
  for (const g of gifts) console.log('GIFT', new Date((g.blockTime || 0) * 1000).toISOString(), (g.memo.match(/bbfor:([1-9A-HJ-NP-Za-km-z]{32,44})/) || [])[1]);
} catch (e) { console.log('giveaway count failed', e.message?.slice(0, 120)); }
process.exit(bad ? 1 : 0);
