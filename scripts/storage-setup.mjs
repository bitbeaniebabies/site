// Free uploads (all under 100 KiB): collection logo, sealed-box image, collection + box metadata.
// Also proves the decrypted pack is complete. Writes scripts/mainnet-uris.json.
import fs from 'node:fs';
import path from 'node:path';
import { TurboFactory } from '@ardrive/turbo-sdk';
const ASSETS = process.env.ASSETS_DIR || path.resolve('assets');
const png = fs.readdirSync(path.join(ASSETS, 'png')).length, meta = fs.readdirSync(path.join(ASSETS, 'meta')).length;
console.log('pack:', png, 'images,', meta, 'metadata');
if (png !== 2010 || meta !== 2010) process.exit(1);
const turbo = TurboFactory.authenticated({ privateKey: process.env.ADMIN_KEY.trim(), token: 'solana', gatewayUrl: process.env.RPC_URL });
console.log('storage credit (winc):', (await turbo.getBalance()).winc);
const G = 'https://arweave.net/';
async function up(buf, type) {
  if (buf.length >= 100 * 1024) throw new Error('not free: ' + buf.length);
  const r = await turbo.uploadFile({ fileStreamFactory: () => buf, fileSizeFactory: () => buf.length, dataItemOpts: { tags: [{ name: 'Content-Type', value: type }, { name: 'App-Name', value: 'bitBeanieBabies' }] } });
  return G + r.id;
}
const logo = await up(fs.readFileSync('docs/logo.png'), 'image/png');
const boxImg = await up(fs.readFileSync('docs/teaser/mystery.webp'), 'image/webp');
const collection = await up(Buffer.from(JSON.stringify({
  name: 'bitBeanieBabies', symbol: 'BEANIE',
  description: 'bitBeanieBabies: 2,010 pixel Beanies with heart swing tags. Inspired by the 2010 bitcointalk bitBeanieBabies idea.',
  image: logo, external_url: 'https://bitbeaniebabies.com/', seller_fee_basis_points: 0,
  properties: { files: [{ uri: logo, type: 'image/png' }], category: 'image' },
})), 'application/json');
const box = await up(Buffer.from(JSON.stringify({
  name: 'Sealed bitBeanie', symbol: 'BEANIE', description: 'A sealed bitBeanieBabies box. It opens by itself a few seconds after minting.',
  image: boxImg, external_url: 'https://bitbeaniebabies.com/', seller_fee_basis_points: 0,
  attributes: [{ trait_type: 'Status', value: 'Sealed' }], properties: { files: [{ uri: boxImg, type: 'image/webp' }], category: 'image' },
})), 'application/json');
const out = { logo, boxImg, collection, box };
fs.writeFileSync('scripts/mainnet-uris.json', JSON.stringify(out, null, 2) + '\n');
console.log(out);
