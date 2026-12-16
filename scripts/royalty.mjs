// Sets the collection royalty (Core Royalties plugin on the collection; every Beanie inherits it).
// ruleSet None: marketplaces read and charge it, transfers (and the bot's deliveries) are never blocked.
import { publicKey } from '@metaplex-foundation/umi';
import { fetchCollection, addCollectionPlugin, updateCollectionPlugin, ruleSet } from '@metaplex-foundation/mpl-core';
import { makeUmi, readConfig } from './common.mjs';
const cfg = readConfig();
const bps = Number(process.env.BPS || 500);
const { umi } = makeUmi('ADMIN_KEY');
const col = await fetchCollection(umi, publicKey(cfg.collection));
console.log('collection', cfg.collection, 'update authority', col.updateAuthority.toString(), 'current royalties', JSON.stringify(col.royalties ?? null));
const plugin = { type: 'Royalties', basisPoints: bps, creators: [{ address: publicKey(cfg.treasury), percentage: 100 }], ruleSet: ruleSet('None') };
const ix = col.royalties ? updateCollectionPlugin(umi, { collection: col.publicKey, plugin }) : addCollectionPlugin(umi, { collection: col.publicKey, plugin });
await ix.sendAndConfirm(umi);
const after = await fetchCollection(umi, publicKey(cfg.collection));
console.log('ROYALTY NOW', after.royalties?.basisPoints, 'bps to', after.royalties?.creators?.map((c) => c.address.toString() + ' ' + c.percentage + '%').join(', '));
