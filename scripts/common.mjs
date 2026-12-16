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

export function makeUmi(secretEnv, rpc = RPC) {
  const secret = process.env[secretEnv];
  if (!secret) throw new Error(`Missing secret ${secretEnv}`);
  const umi = createUmi(rpc, 'confirmed').use(mplCandyMachine()).use(mplCore());
  const kp = umi.eddsa.createKeypairFromSecretKey(bs58.decode(secret.trim()));
  umi.use(keypairIdentity(kp));
  return { umi, signer: createSignerFromKeypair(umi, kp) };
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
