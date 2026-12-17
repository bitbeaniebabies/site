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

export async function upload(file, contentType, extraTags = []) {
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
  // The picture link inside the info is always the permanent arweave.net one (wallets handle it best).
  const img = toArweave(await upload(png, 'image/png'));
  // Right after reveal arweave.net doesn't have the new picture yet, so the first info points the
  // picture at the copy on our own site (loads at once in wallets). A few minutes later the bot
  // switches to the permanent info with the arweave.net picture (kept below in properties.files).
  meta.image = process.env.SITE_IMG_BASE ? process.env.SITE_IMG_BASE + hex + '.webp' : img;
  meta.properties.files = [{ uri: img, type: 'image/png' }];
  const tmp = path.join(ASSETS, 'meta', hex + '.final.json');
  fs.writeFileSync(tmp, JSON.stringify(meta));
  return upload(tmp, 'application/json');
}

export const toArweave = (u) => u.replace(/^https:\/\/turbo-gateway\.com\//, 'https://arweave.net/');
export const isFast = (u) => /^https:\/\/turbo-gateway\.com\//.test(u || '');
const ok = async (u) => { try { const r = await fetch(u, { method: 'GET', redirect: 'follow' }); return r.ok; } catch { return false; } };
// Returns the final arweave.net metadata link once arweave.net serves both the info and the picture,
// re-uploading the info (free) if it still points at the fast gateway. null = not ready yet.
export async function finalUriFor(fastUri) {
  const meta = await (await fetch(fastUri)).json();
  const perm = toArweave(meta.properties?.files?.find((f) => /png/.test(f.type || ''))?.uri || meta.image);
  if (meta.image !== perm) {
    meta.image = perm;
    meta.properties = { ...(meta.properties || {}), files: [{ uri: meta.image, type: 'image/png' }] };
    const tmp = path.join(ASSETS, 'meta', 'refix-' + Date.now() + '.json');
    fs.writeFileSync(tmp, JSON.stringify(meta));
    return { reupload: await upload(tmp, 'application/json') };
  }
  const json = toArweave(fastUri);
  return (await ok(meta.image)) && (await ok(json)) ? { final: json } : null;
}
