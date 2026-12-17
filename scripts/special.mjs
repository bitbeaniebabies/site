// bitBeanieBabies: Tributes - one-of-one Beanies for friends of the project, in their OWN Core collection,
// apart from the 2,010. The art stays encrypted in the repo (specials/tributes.tar.enc, key = REVEAL_SEED)
// until it is minted, so nothing leaks early.
// STEP=collection  makes the Tributes collection once (prints its address; save it as repo variable SPECIALS_COLLECTION).
// STEP=mint        uploads <ID>.png + .json to Arweave and mints that 1/1 straight to OWNER.
// DRY=true (default) checks everything and prints the info + costs, sends nothing.
import fs from 'node:fs';
import path from 'node:path';
import { publicKey, generateSigner } from '@metaplex-foundation/umi';
import { createCollection, create, fetchCollection, fetchAsset } from '@metaplex-foundation/mpl-core';
import { makeUmi, readConfig } from './common.mjs';
import { turboClient, upload } from './arweave.mjs';

const cfg = readConfig();
const DIR = process.env.SPECIALS_DIR || 'specials-open';   // decrypted by the workflow
const DRY = String(process.env.DRY ?? 'true') !== 'false';
const STEP = process.env.STEP || 'mint';
const NAME = (process.env.COLLECTION_NAME || '').trim() || 'bitBeanieBabies: Tributes';
const { umi } = makeUmi('ADMIN_KEY');
const admin = umi.identity.publicKey.toString();
const lam = async (k) => Number((await umi.rpc.getBalance(publicKey(k))).basisPoints);
const bal = await lam(admin);
console.log('admin', admin, 'balance', bal / 1e9, 'SOL', DRY ? '(DRY RUN: nothing is sent)' : '');
const rent = async (bytes) => Number((await umi.rpc.getRent(bytes)).basisPoints);

let turbo = null;
async function storageCost(files) {
  turbo ||= turboClient(process.env.ADMIN_KEY.trim(), process.env.RPC_URL);
  const big = files.map((f) => fs.statSync(f).size).filter((b) => b >= 100 * 1024); // under 100 KiB is free
  if (!big.length) return { lamports: 0, note: 'all files under 100 KiB: free' };
  const costs = await turbo.getUploadCosts({ bytes: big });
  const winc = costs.reduce((a, c) => a + BigInt(c.winc), 0n);
  const credit = BigInt((await turbo.getBalance()).winc);
  return { lamports: credit >= winc ? 0 : 10_000_000, note: `needs ${winc} winc, have ${credit} winc` + (credit >= winc ? ' (enough credit)' : ' (one 0.01 SOL top-up)') };
}

// arweave.net 404s for a few minutes after upload and wallets that look too early cache a broken picture,
// so wait until arweave.net serves the file before minting.
async function arweaveReady(id) {
  const url = 'https://arweave.net/' + id;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(url, { method: 'HEAD' }); if (r.ok) return url; } catch {}
    await new Promise((r) => setTimeout(r, 10_000));
  }
  throw new Error('arweave.net still not serving ' + url + ' after 10 min; rerun later (uploads are already paid, cheap to redo)');
}
async function put(file, type) {
  if (DRY) { console.log('would upload', file, fs.statSync(file).size, 'bytes'); return 'https://arweave.net/DRY-' + path.basename(file); }
  turbo ||= turboClient(process.env.ADMIN_KEY.trim(), process.env.RPC_URL);
  const fast = await upload(file, type, [{ name: 'Collection', value: NAME }]);
  const uri = await arweaveReady(fast.split('/').pop());
  console.log('uploaded', file, '->', uri);
  return uri;
}
const TX_FEE = 15_000; // a few signatures, generous

if (STEP === 'collection') {
  const have = process.env.SPECIALS_COLLECTION || cfg.specialsCollection;
  if (have) throw new Error('Tributes collection already exists: ' + have);
  const logo = 'docs/heart-logo.png';
  const meta = { name: NAME, symbol: 'BEANIE', seller_fee_basis_points: 0,
    description: 'One-of-one bitBeanieBabies made for friends of the project. Each Tribute is a single piece, separate from the 2,010.',
    image: '', external_url: 'https://bitbeaniebabies.com/tributes.html', properties: { files: [], category: 'image' } };
  const st = await storageCost([logo]);
  const cost = (await rent(300)) + st.lamports + TX_FEE;
  console.log('storage', st.note);
  console.log('COST collection ~', cost / 1e9, 'SOL (account rent + fees' + (st.lamports ? ' + storage top-up' : '') + ')', bal >= cost + 5_000_000 ? 'OK' : 'ADMIN NEEDS MORE SOL');
  const img = await put(logo, 'image/png');
  meta.image = img; meta.properties.files = [{ uri: img, type: 'image/png' }];
  const tmp = '/tmp/tributes-collection.json'; fs.writeFileSync(tmp, JSON.stringify(meta));
  const uri = await put(tmp, 'application/json');
  console.log('collection info', JSON.stringify(meta, null, 1));
  console.log('royalty: none (0%)');
  if (DRY) process.exit(0);
  const col = generateSigner(umi);
  await createCollection(umi, { collection: col, name: NAME, uri }).sendAndConfirm(umi); // no royalty (Woof: 0% for Tributes)
  console.log('SPECIALS_COLLECTION', col.publicKey.toString(), '(update authority = admin)');
  process.exit(0);
}

// ---- mint one 1/1
const ID = (process.env.ID || '').trim();                       // e.g. 001-goatee-poorgoat
const OWNER = (process.env.OWNER || '').trim();                  // the receiver's Solana wallet
if (!ID || !fs.existsSync(`${DIR}/${ID}.png`) || !fs.existsSync(`${DIR}/${ID}.json`)) throw new Error(`missing ${DIR}/<ID>.png/.json for ID=` + ID);
let owner = null;
if (OWNER) { try { owner = publicKey(OWNER); } catch { throw new Error('OWNER is not a valid Solana address: ' + OWNER); } }
if (!owner && !DRY) throw new Error('OWNER (receiver wallet) is required');
if (owner) {
  const info = await umi.rpc.getAccount(owner);
  console.log('receiver', OWNER, info.exists ? `exists, ${Number(info.lamports.basisPoints) / 1e9} SOL, owner program ${info.owner}` : 'NOT FOUND on chain (new/empty wallet: still fine to receive)');
  if (info.exists && info.owner.toString() !== '11111111111111111111111111111111') throw new Error('OWNER is not a normal wallet (owned by ' + info.owner + '): check the address');
}
const COL = process.env.SPECIALS_COLLECTION || cfg.specialsCollection;
if (!COL && !DRY) throw new Error('set SPECIALS_COLLECTION first (run STEP=collection)');
if (COL) console.log('Tributes collection', (await fetchCollection(umi, publicKey(COL))).name, COL);
else console.log('Tributes collection not made yet (dry run continues)');

const meta = JSON.parse(fs.readFileSync(`${DIR}/${ID}.json`, 'utf8'));
meta.seller_fee_basis_points = 0; // Tributes: no royalty
const st = await storageCost([`${DIR}/${ID}.png`]);
const cost = (await rent(400)) + st.lamports + TX_FEE;
console.log('storage', st.note);
console.log('COST mint ~', cost / 1e9, 'SOL (asset rent + fees' + (st.lamports ? ' + storage top-up' : '') + ')', bal >= cost + 5_000_000 ? 'OK' : 'ADMIN NEEDS MORE SOL');
// upload image + JSON first, then wait for arweave.net to serve BOTH at the same time (halves the wait)
let img, uri;
if (DRY) {
  img = await put(`${DIR}/${ID}.png`, 'image/png');
  meta.image = img; meta.properties.files = [{ uri: img, type: 'image/png' }];
  const tmp = `/tmp/${ID}.json`; fs.writeFileSync(tmp, JSON.stringify(meta));
  uri = await put(tmp, 'application/json');
} else {
  turbo ||= turboClient(process.env.ADMIN_KEY.trim(), process.env.RPC_URL);
  const imgId = (await upload(`${DIR}/${ID}.png`, 'image/png', [{ name: 'Collection', value: NAME }])).split('/').pop();
  img = 'https://arweave.net/' + imgId;
  meta.image = img; meta.properties.files = [{ uri: img, type: 'image/png' }];
  const tmp = `/tmp/${ID}.json`; fs.writeFileSync(tmp, JSON.stringify(meta));
  const jsonId = (await upload(tmp, 'application/json', [{ name: 'Collection', value: NAME }])).split('/').pop();
  console.log('uploaded', img, 'and https://arweave.net/' + jsonId, '- waiting for arweave.net to serve both');
  [, uri] = await Promise.all([arweaveReady(imgId), arweaveReady(jsonId)]);
}
console.log('NFT info', JSON.stringify(meta, null, 1));
console.log('to wallet', OWNER || '(not given)');
if (DRY) process.exit(0);
const asset = generateSigner(umi);
await create(umi, { asset, collection: await fetchCollection(umi, publicKey(COL)), name: meta.name, uri, owner }).sendAndConfirm(umi);
const a = await fetchAsset(umi, asset.publicKey);
console.log('MINTED', meta.name, asset.publicKey.toString(), 'owner', a.owner.toString(), 'uri', uri);
console.log('admin balance after', (await lam(admin)) / 1e9, 'SOL');
