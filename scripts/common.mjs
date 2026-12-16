import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { keypairIdentity, createSignerFromKeypair } from '@metaplex-foundation/umi';
import { mplCandyMachine } from '@metaplex-foundation/mpl-core-candy-machine';
import { mplCore } from '@metaplex-foundation/mpl-core';
import bs58 from 'bs58';
import fs from 'node:fs';

export const RPC = process.env.RPC_URL || 'https://api.devnet.solana.com';
export const CONFIG_PATH = new URL('../docs/config.json', import.meta.url);
export const readConfig = () => (fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {});
export const writeConfig = (c) => fs.writeFileSync(CONFIG_PATH, JSON.stringify(c, null, 2) + '\n');

// Backup connection: if the main RPC says "too many requests" (429), errors (5xx) or can't be reached,
// the same request is sent once to RPC_URL_2 (a 2nd Helius account). Without RPC_URL_2 nothing changes.
const RPC2 = process.env.RPC_URL_2?.trim() || '';
let backupUses = 0;
export async function rpcFetch(url, init) {
  if (!RPC2 || String(url) === RPC2) return fetch(url, init);
  try {
    const r = await fetch(url, init);
    if (r.status !== 429 && r.status < 500) return r;
  } catch (e) { /* network error: try the backup */ }
  if (++backupUses % 50 === 1) console.log('[rpc] main connection busy or down, using backup (' + backupUses + ' times so far)');
  return fetch(RPC2, init);
}
export const rpcOptions = { commitment: 'confirmed', fetch: rpcFetch };

export function makeUmi(secretEnv, rpc = RPC) {
  const secret = process.env[secretEnv];
  if (!secret) throw new Error(`Missing secret ${secretEnv}`);
  const umi = createUmi(rpc, rpcOptions).use(mplCandyMachine()).use(mplCore());
  const kp = umi.eddsa.createKeypairFromSecretKey(bs58.decode(secret.trim()));
  umi.use(keypairIdentity(kp));
  return { umi, signer: createSignerFromKeypair(umi, kp) };
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
