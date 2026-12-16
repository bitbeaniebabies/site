import { Connection, PublicKey } from '@solana/web3.js';
import { readConfig } from './common.mjs';
const cfg = readConfig();
const conn = new Connection(process.env.RPC2, 'confirmed');
const sigs = await conn.getSignaturesForAddress(new PublicKey(cfg.collection), { limit: 12 });
for (const s of sigs) {
  const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
  const keys = tx.transaction.message.accountKeys;
  const logs = (tx.meta.logMessages || []).filter((l) => /Instruction: |Program log: (Mint|Update|Transfer)/.test(l)).map((l) => l.replace('Program log: ', '')).slice(0, 6).join(' | ');
  console.log(new Date(s.blockTime * 1000).toISOString(), s.err ? 'ERR' : 'ok', 'payer', keys[0].pubkey.toBase58().slice(0, 6), 'signers', keys.filter((k) => k.signer).map((k) => k.pubkey.toBase58().slice(0, 6)).join(','), '::', logs);
}
const ata = new PublicKey('5UHmXBTEHayjR6vf2Zc9gNE7fwmvWpHKpo732stMXQQp');
const acc = await conn.getAccountInfo(ata); console.log('treasury BEANIE raw', acc ? acc.data.readBigUInt64LE(64).toString() : 'none');
