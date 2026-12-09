// Sets the collection picture (wallets, marketplaces) to docs/heart-logo.png. Free upload (<100 KiB).
// Waits until arweave.net serves the new files, then updates the collection on-chain.
import fs from 'node:fs';
import { publicKey } from '@metaplex-foundation/umi';
import { updateCollection } from '@metaplex-foundation/mpl-core';
import { TurboFactory } from '@ardrive/turbo-sdk';
import { makeUmi, readConfig, sleep } from './common.mjs';
const cfg = readConfig();
const { umi } = makeUmi('ADMIN_KEY');
const turbo = TurboFactory.authenticated({ privateKey: process.env.ADMIN_KEY.trim(), token: 'solana', gatewayUrl: process.env.RPC_URL });
const up = async (buf, type) => 'https://arweave.net/' + (await turbo.uploadFile({ fileStreamFactory: () => buf, fileSizeFactory: () => buf.length, dataItemOpts: { tags: [{ name: 'Content-Type', value: type }, { name: 'App-Name', value: 'bitBeanieBabies' }] } })).id;
const img = await up(fs.readFileSync('docs/heart-logo.png'), 'image/png');
const json = await up(Buffer.from(JSON.stringify({
  name: 'bitBeanieBabies', symbol: 'BEANIE',
  description: 'bitBeanieBabies: 2,010 pixel Beanies with heart swing tags. Inspired by the 2010 bitcointalk bitBeanieBabies idea.',
  image: img, external_url: 'https://bitbeaniebabies.com/', seller_fee_basis_points: 0,
  properties: { files: [{ uri: img, type: 'image/png' }], category: 'image' },
})), 'application/json');
console.log('uploaded', img, json);
const ok = async (u) => { try { return (await fetch(u)).ok; } catch { return false; } };
for (let i = 0; i < 60 && !((await ok(img)) && (await ok(json))); i++) await sleep(20_000);
if (!((await ok(img)) && (await ok(json)))) { console.log('arweave.net not serving yet, try again later'); process.exit(1); }
await updateCollection(umi, { collection: publicKey(cfg.collection), uri: json }).sendAndConfirm(umi);
console.log('COLLECTION PICTURE UPDATED', json);
