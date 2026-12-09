// One real mainnet test mint through the admin-only group, before launch. The Beanie goes to the treasury wallet.
import { generateSigner, some, publicKey, transactionBuilder } from '@metaplex-foundation/umi';
import { mintV1 } from '@metaplex-foundation/mpl-core-candy-machine';
import { setComputeUnitLimit, addMemo } from '@metaplex-foundation/mpl-toolbox';
import { fetchAssetV1 } from '@metaplex-foundation/mpl-core';
import { makeUmi, readConfig, sleep } from './common.mjs';
const cfg = readConfig();
const OWNER = process.env.TEST_OWNER?.trim() || cfg.treasury;
const { umi } = makeUmi('ADMIN_KEY');
const asset = generateSigner(umi);
await transactionBuilder().add(setComputeUnitLimit(umi, { units: 800_000 }))
  .add(mintV1(umi, { candyMachine: publicKey(cfg.candyMachine), asset, collection: publicKey(cfg.collection), owner: publicKey(cfg.deposit), mintArgs: { addressGate: some({ address: umi.identity.publicKey }) }, group: some('admin') }))
  .add(addMemo(umi, { memo: 'bbfor:' + OWNER }))
  .sendAndConfirm(umi, { confirm: { commitment: 'confirmed' } });
let a = await fetchAssetV1(umi, asset.publicKey);
console.log('TEST MINT OK', asset.publicKey.toString(), a.name, a.uri);
const t0 = Date.now();
while (a.uri === cfg.placeholder && Date.now() - t0 < 300_000) { await sleep(3000); a = await fetchAssetV1(umi, asset.publicKey); }
console.log(a.uri === cfg.placeholder ? 'NOT REVEALED (is the bot running?)' : `REVEALED after ${Math.round((Date.now() - t0) / 1000)} s: ${a.name} ${a.uri}`);
while (a.owner.toString() !== OWNER && Date.now() - t0 < 300_000) { await sleep(2000); a = await fetchAssetV1(umi, asset.publicKey); }
console.log(a.owner.toString() === OWNER ? `DELIVERED to ${OWNER} after ${Math.round((Date.now() - t0) / 1000)} s` : 'NOT DELIVERED, owner ' + a.owner.toString());

const m = await (await fetch(a.uri)).json().catch(() => ({}));
console.log('PICTURE LINK right after reveal:', m.image);
