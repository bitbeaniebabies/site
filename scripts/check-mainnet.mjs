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
process.exit(bad ? 1 : 0);
