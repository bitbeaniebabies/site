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
process.exit(bad ? 1 : 0);
