// Read-only: classify every mint in the collection by how it was paid.
import { Connection, PublicKey } from '@solana/web3.js';
import fs from 'node:fs';
const cfg = JSON.parse(fs.readFileSync('docs/config.json', 'utf8'));
const conn = new Connection(process.env.MAINNET_RPC_URL, 'confirmed');
const ADMIN = '4G8orWvcxTRJ36JoBXx8CEzSzNAk97tQPFhnWqZNUXrB';
const CG = ['CMAGAKJ67e9hRZgfC5SFTbZH8MgEmtqazKXjmkaJjWTJ', 'CMACYFENjoBMHzapRXyo1JZkVS6EtaDDzkjMrmQLvr4J'];
let sigs = [], before;
for (;;) { const b = await conn.getSignaturesForAddress(new PublicKey(cfg.collection), { limit: 1000, before }); sigs.push(...b); if (b.length < 1000) break; before = b.at(-1).signature; }
sigs = sigs.filter((s) => !s.err).reverse();
const out = { sol_wallet: 0, send_to_mint: 0, beanie: 0, admin: [], other: [] }; let beanieTok = 0;
for (const s of sigs) {
  let tx; for (let i = 0; i < 4 && !tx; i++) { try { tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0 }); } catch { await new Promise((r) => setTimeout(r, 1500)); } }
  if (!tx) { out.other.push(['unread', s.signature]); continue; }
  const msg = tx.transaction.message, keys = msg.accountKeys.map((k) => k.pubkey.toString());
  if (!msg.instructions.some((ix) => CG.includes(ix.programId.toString()))) continue; // reveal/delivery, not a mint
  const payer = keys[0], ti = keys.indexOf(cfg.treasury);
  const treas = ti >= 0 ? (tx.meta.postBalances[ti] - tx.meta.preBalances[ti]) / 1e9 : 0;
  const tok = (tx.meta.postTokenBalances || []).filter((b) => b.mint === cfg.beanie?.mint);
  const tokDelta = tok.reduce((a, b) => { const pre = (tx.meta.preTokenBalances || []).find((p) => p.accountIndex === b.accountIndex); return a + Math.max(0, (b.uiTokenAmount.uiAmount || 0) - (pre?.uiTokenAmount.uiAmount || 0)); }, 0);
  const when = new Date(s.blockTime * 1000).toISOString().slice(0, 16);
  if (payer === ADMIN) out.admin.push([when, s.signature]);
  else if (payer === cfg.deposit) out.send_to_mint++;
  else if (treas >= 0.099) out.sol_wallet++;
  else if (tok.length) { out.beanie++; beanieTok += tokDelta; }
  else out.other.push([when, payer.slice(0, 6), treas, s.signature]);
}
console.log('MINTS sol_wallet', out.sol_wallet, '| send_to_mint', out.send_to_mint, '| beanie', out.beanie, '(tokens to treasury/burn', Math.round(beanieTok), ') | admin', out.admin.length, '| other', out.other.length);
for (const a of out.admin) console.log('ADMIN', a.join(' '));
for (const a of out.other) console.log('OTHER', a.join(' '));
