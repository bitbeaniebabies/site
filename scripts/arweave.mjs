// Pay-per-mint permanent storage: when a Beanie is revealed, upload its PNG and metadata
// to Arweave via Turbo, paid with SOL from the admin wallet. Unsold Beanies cost nothing.
import { TurboFactory } from '@ardrive/turbo-sdk';
import fs from 'node:fs';
import path from 'node:path';

// turbo-gateway.com serves new uploads at once (arweave.net only after a few minutes, and wallets
// that look too early keep the old picture). Same permanent Arweave data, any gateway can serve it.
const GATEWAY = 'https://turbo-gateway.com/';
const ASSETS = process.env.ASSETS_DIR || path.resolve('assets'); // decrypted pack: png/<hex>.png, meta/<hex>.json
const TOPUP_LAMPORTS = Number(process.env.TOPUP_LAMPORTS || 10_000_000); // 0.01 SOL per top-up
const MAX_TOPUPS = Number(process.env.MAX_TOPUPS || 10); // per bot shift, safety cap
let turbo = null, topups = 0;

export function turboClient(adminSecretB58, rpcUrl) {
  turbo ||= TurboFactory.authenticated({ privateKey: adminSecretB58, token: 'solana', gatewayUrl: rpcUrl });
  return turbo;
}

async function ensureCredits(bytes) {
  const [{ winc }, costs] = await Promise.all([turbo.getBalance(), turbo.getUploadCosts({ bytes: [bytes] })]);
  if (BigInt(winc) >= BigInt(costs[0].winc)) return;
  if (topups >= MAX_TOPUPS) throw new Error('storage credit top-up cap reached for this shift');
  topups++;
  console.log('topping up storage credit with', TOPUP_LAMPORTS / 1e9, 'SOL');
  await turbo.topUpWithTokens({ tokenAmount: TOPUP_LAMPORTS });
}

async function upload(file, contentType, extraTags = []) {
  const size = fs.statSync(file).size;
  if (size >= 100 * 1024) await ensureCredits(size); // under 100 KiB is free
  const r = await turbo.uploadFile({
    fileStreamFactory: () => fs.createReadStream(file),
    fileSizeFactory: () => size,
    dataItemOpts: { tags: [{ name: 'Content-Type', value: contentType }, { name: 'App-Name', value: 'bitBeanieBabies' }, ...extraTags] },
  });
  return GATEWAY + r.id;
}

// Returns the metadata URI for one Beanie (uploads image first, then JSON pointing at it).
export async function uploadBeanie(hex) {
  const png = path.join(ASSETS, 'png', hex + '.png');
  const meta = JSON.parse(fs.readFileSync(path.join(ASSETS, 'meta', hex + '.json'), 'utf8'));
  const img = await upload(png, 'image/png');
  meta.image = img;
  meta.properties.files = [{ uri: img, type: 'image/png' }];
  const tmp = path.join(ASSETS, 'meta', hex + '.final.json');
  fs.writeFileSync(tmp, JSON.stringify(meta));
  return upload(tmp, 'application/json');
}
