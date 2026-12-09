// End-to-end devnet test: a throwaway buyer wallet does one wallet mint (public group)
// and one "send to mint" payment of 0.15 SOL (expects 1 NFT + "0.05 more needed").
import { generateSigner, some, publicKey, transactionBuilder, sol, keypairIdentity } from '@metaplex-foundation/umi';
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { mplCandyMachine, mintV1, fetchCandyMachine } from '@metaplex-foundation/mpl-core-candy-machine';
import { mplCore, fetchAssetV1 } from '@metaplex-foundation/mpl-core';
import { setComputeUnitLimit, transferSol } from '@metaplex-foundation/mpl-toolbox';
import { makeUmi, readConfig, RPC, sleep } from './common.mjs';
process.on('unhandledRejection', (e) => console.log('ignored async error:', String(e?.message || e).slice(0, 120)));
const cfg = readConfig();
const { umi: admin } = makeUmi('ADMIN_KEY');
const bal = async (u, pk) => Number((await u.rpc.getBalance(pk)).basisPoints) / 1e9;
console.log('admin balance', await bal(admin, admin.identity.publicKey));
const buyerUmi = createUmi(RPC, 'confirmed').use(mplCandyMachine()).use(mplCore());
const buyer = generateSigner(buyerUmi);
buyerUmi.use(keypairIdentity(buyer));
console.log('test buyer', buyer.publicKey.toString());
await transferSol(admin, { destination: buyer.publicKey, amount: sol(0.3) }).sendAndConfirm(admin);
console.log('funded buyer', await bal(buyerUmi, buyer.publicKey));
// 1) wallet mint, same call as the website
const asset = generateSigner(buyerUmi);
await transactionBuilder().add(setComputeUnitLimit(buyerUmi, { units: 800_000 }))
  .add(mintV1(buyerUmi, { candyMachine: publicKey(cfg.candyMachine), asset, collection: publicKey(cfg.collection),
    mintArgs: { solPayment: some({ destination: publicKey(cfg.treasury) }) }, group: some('public') }))
  .sendAndConfirm(buyerUmi, { confirm: { commitment: 'confirmed' } });
let a = await fetchAssetV1(buyerUmi, asset.publicKey);
console.log('WALLET MINT OK', a.name, a.uri, 'owner', a.owner.toString());
async function waitReveal(pk) {
  let x = await fetchAssetV1(buyerUmi, pk);
  const t0 = Date.now();
  while (cfg.placeholder && x.uri === cfg.placeholder && Date.now() - t0 < 240_000) { await sleep(3000); x = await fetchAssetV1(buyerUmi, pk); }
  const ok = !cfg.placeholder || x.uri !== cfg.placeholder;
  console.log(ok ? `REVEAL OK after ${Math.round((Date.now() - t0) / 1000)} s:` : 'REVEAL NOT DONE', x.name, x.uri);
  return x;
}
if (cfg.mode === 'hidden') a = await waitReveal(asset.publicKey);
const meta = await (await fetch(a.uri)).json();
console.log('metadata', meta.name, meta.image);
// 2) send-to-mint payment: 0.15 SOL -> expect 1 Beanie from the bot, 0.05 more needed
await transferSol(buyerUmi, { destination: publicKey(cfg.deposit), amount: sol(0.15) }).sendAndConfirm(buyerUmi);
console.log('sent 0.15 SOL to', cfg.deposit, '- waiting for the bot');
const start = Number((await fetchCandyMachine(buyerUmi, publicKey(cfg.candyMachine))).itemsRedeemed);
for (let i = 0; i < 30; i++) {
  await sleep(10_000);
  const cm = await fetchCandyMachine(buyerUmi, publicKey(cfg.candyMachine));
  const owned = (cm.items || []).filter((x) => x.minted).length;
  console.log('cm minted so far', Number(cm.itemsRedeemed), owned);
  if (Number(cm.itemsRedeemed) > start) { console.log('BOT MINT OK'); break; }
}
if (cfg.mode === 'hidden') {
  const { fetchAssetsByOwner } = await import('@metaplex-foundation/mpl-core');
  await sleep(5000);
  for (const x of await fetchAssetsByOwner(buyerUmi, buyer.publicKey)) if (x.publicKey.toString() !== asset.publicKey.toString()) await waitReveal(x.publicKey);
}
console.log('buyer balance left', await bal(buyerUmi, buyer.publicKey));
