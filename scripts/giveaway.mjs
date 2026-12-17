// Giveaway: mint one random sealed Beanie per winner wallet for free, through the admin-only guard group
// (the same path as the team/test mints). Nobody pays 0.1 SOL: the admin wallet pays only the small
// network + storage fees. The Beanie is minted to the holding wallet with memo "bbfor:<winner> bbgift";
// the running reveal bot reveals it and delivers it to the winner, exactly like a normal mint.
// WALLETS = winner addresses (spaces, commas or new lines). DRY=1 only checks, sends nothing.
import { generateSigner, some, publicKey, transactionBuilder } from '@metaplex-foundation/umi';
import { mintV1, fetchCandyMachine, fetchCandyGuard } from '@metaplex-foundation/mpl-core-candy-machine';
import { setComputeUnitLimit, addMemo } from '@metaplex-foundation/mpl-toolbox';
import { fetchAssetV1 } from '@metaplex-foundation/mpl-core';
import { PublicKey, Connection } from '@solana/web3.js';
import { makeUmi, readConfig, sleep, RPC, rpcOptions } from './common.mjs';

export const GIFT_TAG = 'bbgift';
const FEE_EACH = 0.006; // SOL kept aside per giveaway (asset rent + reveal + storage + fees), on the safe side
const cfg = readConfig();
const DRY = /^(1|true|yes)$/i.test(process.env.DRY || '');
const raw = (process.env.WALLETS || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);

const winners = [], skipped = [];
for (const w of raw) {
  let pk; try { pk = new PublicKey(w); } catch { skipped.push(w + ' (not a Solana address)'); continue; }
  if (!PublicKey.isOnCurve(pk.toBytes())) { skipped.push(w + ' (not a normal wallet address)'); continue; }
  if ([cfg.deposit, cfg.candyMachine, cfg.collection].includes(w)) { skipped.push(w + ' (project address)'); continue; }
  if (winners.includes(w)) { skipped.push(w + ' (listed twice, sent once)'); continue; }
  winners.push(w);
}
for (const s of skipped) console.log('SKIPPED', s);
if (!winners.length) { console.log('No valid winner wallets.'); process.exit(1); }

const { umi, signer: admin } = makeUmi('ADMIN_KEY');
const conn = new Connection(RPC, rpcOptions);
const guard = await fetchCandyGuard(umi, publicKey(cfg.candyGuard));
const adminGroup = guard.groups.find((g) => g.label === 'admin');
if (!adminGroup) throw new Error('The admin guard group is missing on the Candy Guard');
const cm = await fetchCandyMachine(umi, publicKey(cfg.candyMachine));
const left = Number(cm.data.itemsAvailable) - Number(cm.itemsRedeemed);
const bal = (await conn.getBalance(new PublicKey(admin.publicKey.toString()))) / 1e9;
const need = winners.length * FEE_EACH;
console.log(`winners ${winners.length} | Beanies left ${left} | admin wallet ${bal} SOL, needs about ${need.toFixed(3)} SOL`);
if (winners.length > left) throw new Error('Not enough Beanies left');
if (bal < need) throw new Error(`Admin wallet too low: send about ${(need - bal + 0.01).toFixed(3)} SOL to ${admin.publicKey}`);
if (DRY) { for (const w of winners) console.log('WOULD SEND 1 Beanie to', w); console.log('DRY RUN: nothing sent'); process.exit(0); }

const sent = [];
for (const w of winners) {
  const asset = generateSigner(umi);
  try {
    await transactionBuilder().add(setComputeUnitLimit(umi, { units: 800_000 }))
      .add(mintV1(umi, { candyMachine: publicKey(cfg.candyMachine), asset, collection: publicKey(cfg.collection), owner: publicKey(cfg.deposit), mintArgs: { addressGate: some({ address: umi.identity.publicKey }) }, group: some('admin') }))
      .add(addMemo(umi, { memo: `bbfor:${w} ${GIFT_TAG}` }))
      .sendAndConfirm(umi, { confirm: { commitment: 'confirmed' } });
    console.log('MINTED', asset.publicKey.toString(), 'for', w);
    sent.push({ w, asset: asset.publicKey });
  } catch (e) { console.log('MINT FAILED for', w, e.message?.slice(0, 200)); }
  await sleep(1500);
}
// wait for the reveal bot to reveal and deliver each one
const t0 = Date.now();
const done = new Set();
while (done.size < sent.length && Date.now() - t0 < 6 * 60_000) {
  for (const s of sent) {
    if (done.has(s.w + s.asset)) continue;
    try {
      const a = await fetchAssetV1(umi, s.asset);
      if (a.uri !== cfg.placeholder && a.owner.toString() === s.w) { done.add(s.w + s.asset); console.log(`DELIVERED ${a.name} -> ${s.w} (${Math.round((Date.now() - t0) / 1000)} s) asset ${s.asset}`); }
    } catch {}
  }
  await sleep(3000);
}
for (const s of sent) if (!done.has(s.w + s.asset)) console.log('NOT DELIVERED YET (bot will finish it when it runs):', s.asset.toString(), 'for', s.w);
console.log(`GIVEAWAY DONE: ${sent.length} minted, ${done.size} delivered, ${winners.length - sent.length} failed`);
process.exit(sent.length === winners.length ? 0 : 1);
