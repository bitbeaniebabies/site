// Re-point revealed Beanies at a gateway that serves new uploads at once (or back to arweave.net).
import { publicKey } from '@metaplex-foundation/umi';
import { update, fetchAssetV1 } from '@metaplex-foundation/mpl-core';
import { makeUmi, readConfig } from './common.mjs';
const cfg = readConfig();
const { umi } = makeUmi('ADMIN_KEY');
const to = process.env.GATEWAY || 'https://turbo-gateway.com/';
for (const id of process.env.ASSETS.split(/[\s,]+/).filter(Boolean)) {
  const a = await fetchAssetV1(umi, publicKey(id));
  const uri = a.uri.replace(/^https:\/\/[^/]+\//, to);
  if (uri === a.uri) { console.log('same', id); continue; }
  await update(umi, { asset: a, collection: { publicKey: publicKey(cfg.collection) }, uri }).sendAndConfirm(umi);
  console.log('repointed', id, a.name, uri);
}
