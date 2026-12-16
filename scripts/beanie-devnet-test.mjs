// DEVNET end-to-end test of the $BEANIE payment (no mainnet keys, no mainnet changes).
// Makes a Token-2022 test token, a tiny hidden Candy Machine with the same groups as mainnet plus "beanie",
// then: add group from live $BEANIE price -> buyer mints with test tokens -> pause blocks mints -> resume -> reprice -> remove.
import { generateSigner, some, publicKey, transactionBuilder, sol, keypairIdentity, createSignerFromKeypair } from '@metaplex-foundation/umi';
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { mplCandyMachine, create, mintV1, fetchCandyGuard, fetchCandyMachine } from '@metaplex-foundation/mpl-core-candy-machine';
import { mplCore, createCollection, fetchAssetV1 } from '@metaplex-foundation/mpl-core';
import { setComputeUnitLimit, transferSol, token2022, findAssociatedTokenPda } from '@metaplex-foundation/mpl-toolbox';
import { Connection, PublicKey } from '@solana/web3.js';
import { makeUmi, sleep } from './common.mjs';
import { groupsFor } from './guards.mjs';
import { syncGuard, readGroup, TOKEN_2022, destAta } from './beanie.mjs';

const RPC = 'https://api.devnet.solana.com';
process.env.RPC_URL = RPC;
const { umi, signer: admin } = makeUmi('ADMIN_KEY');
const { signer: bot } = makeUmi('BOT_KEY');
const conn = new Connection(RPC, 'confirmed');
const bal = await conn.getBalance(new PublicKey(admin.publicKey.toString()));
console.log('devnet admin', admin.publicKey.toString(), 'balance', bal / 1e9, 'SOL');
if (bal < 0.08e9) { console.log('NOT ENOUGH DEVNET SOL (need ~0.08)'); process.exit(1); }
let fails = 0;
const check = (ok, msg) => { console.log(ok ? 'PASS' : 'FAIL', msg); if (!ok) fails++; };

// 1) Token-2022 test token, 6 decimals, like $BEANIE
const mint = generateSigner(umi);
await (await token2022.createMintWithExtensions(umi, { mint, decimals: 6, mintAuthority: admin })).sendAndConfirm(umi);
console.log('test token', mint.publicKey.toString());
// 2) buyer with 0.03 SOL and 200,000 test tokens
const buyerUmi = createUmi(RPC, 'confirmed').use(mplCandyMachine()).use(mplCore());
const buyerKp = buyerUmi.eddsa.generateKeypair(); buyerUmi.use(keypairIdentity(buyerKp));
const buyer = createSignerFromKeypair(buyerUmi, buyerKp);
const buyerAta = findAssociatedTokenPda(umi, { mint: mint.publicKey, owner: buyer.publicKey, tokenProgramId: TOKEN_2022 })[0];
await transactionBuilder()
  .add(transferSol(umi, { destination: buyer.publicKey, amount: sol(0.03) }))
  .add(token2022.createAssociatedTokenIdempotent(umi, { owner: buyer.publicKey, mint: mint.publicKey, ata: buyerAta, tokenProgram: TOKEN_2022 }))
  .add(token2022.mintToChecked(umi, { mint: mint.publicKey, token: buyerAta, mintAuthority: admin, amount: 200_000n * 10n ** 6n, decimals: 6 }))
  .sendAndConfirm(umi);
// 3) collection + hidden CM (3 items) with mainnet-like groups public/bot/admin
const collection = generateSigner(umi);
await createCollection(umi, { collection, name: 'beanie pay test', uri: 'https://bitbeaniebabies.com/collection.json' }).sendAndConfirm(umi);
await sleep(3000);
const cmS = generateSigner(umi);
const cfg = { network: 'devnet', priceSol: 0.1, treasury: admin.publicKey.toString(), deposit: bot.publicKey.toString(), candyMachine: cmS.publicKey.toString(),
  beanie: { mint: mint.publicKey.toString(), priceMint: 'jHT5o1s9yMBgjfeGEUAsVxfmLDN6YBKtTL5eMJCpump', decimals: 6, discount: 0.2, dest: 'treasury', enabled: true } };
await (await create(umi, { candyMachine: cmS, collection: collection.publicKey, collectionUpdateAuthority: admin, itemsAvailable: 3, authority: admin.publicKey, isMutable: true,
  hiddenSettings: some({ name: 'test #$ID+1$', uri: 'https://bitbeaniebabies.com/box.json', hash: new Uint8Array(32) }),
  guards: {}, groups: groupsFor(cfg, admin, bot, null, true) })).sendAndConfirm(umi);
await sleep(3000);
cfg.candyGuard = (await fetchCandyMachine(umi, cmS.publicKey)).mintAuthority.toString();
console.log('CM', cfg.candyMachine, 'guard', cfg.candyGuard);

const groupState = async () => readGroup(await fetchCandyGuard(umi, publicKey(cfg.candyGuard)));
const labels = async () => (await fetchCandyGuard(umi, publicKey(cfg.candyGuard))).groups.map((g) => g.label).join(',');
const tokBal = async (ata) => { try { return Number((await conn.getTokenAccountBalance(new PublicKey(ata.toString()))).value.uiAmount); } catch { return 0; } };
async function buyerMint(destinationAta) {
  const asset = generateSigner(buyerUmi);
  await transactionBuilder().add(setComputeUnitLimit(buyerUmi, { units: 400_000 }))
    .add(mintV1(buyerUmi, { candyMachine: publicKey(cfg.candyMachine), asset, collection: collection.publicKey, owner: publicKey(cfg.deposit),
      mintArgs: { token2022Payment: some({ mint: mint.publicKey, destinationAta }) }, group: some('beanie') }))
    .sendAndConfirm(buyerUmi, { confirm: { commitment: 'confirmed' } });
  return asset.publicKey;
}

// A) add group from the live $BEANIE price (force "not paused" so the test runs even if the market is wild)
const r1 = await syncGuard(umi, cfg, { override: { ok: true, pause: false, reasons: [] } });
await sleep(2000);
let g = await groupState();
check(g && g.amount === r1.q.amount && !g.paused, `group added: ${g?.amount} test-BEANIE (quote ${r1.q.amount}), not paused`);
check((await labels()) === 'public,bot,admin,beanie', 'other groups kept: ' + (await labels()));
check(g.destinationAta === destAta(umi, cfg).toString(), 'pays into the treasury token account');
// B) buyer mints with tokens
const before = await tokBal(buyerAta), tBefore = await tokBal(g.destinationAta);
const a1 = await buyerMint(publicKey(g.destinationAta)); await sleep(2000);
const after = await tokBal(buyerAta), tAfter = await tokBal(g.destinationAta);
check(Math.abs(before - after - g.amount) < 1e-6, `buyer paid ${before - after} (expected ${g.amount})`);
check(Math.abs(tAfter - tBefore - g.amount) < 1e-6, `treasury received ${tAfter - tBefore}`);
const asset = await fetchAssetV1(umi, a1);
check(asset.owner.toString() === cfg.deposit, 'asset went to the holding wallet (bot reveals + delivers)');
// C) pause: mint must fail
await syncGuard(umi, cfg, { override: { ok: true, pause: true, reasons: ['test swing'] } }); await sleep(2000);
g = await groupState(); check(g.paused, 'paused after a big swing');
let blocked = false; try { await buyerMint(publicKey(g.destinationAta)); } catch (e) { blocked = true; console.log('  mint refused:', e.message.split('\n')[0].slice(0, 120)); }
check(blocked, 'mint refused while paused');
// D) resume
await syncGuard(umi, cfg, { override: { ok: true, pause: false, reasons: [] } }); await sleep(2000);
g = await groupState(); check(!g.paused, 'resumed');
// E) reprice when the amount moves > 5%
await syncGuard(umi, cfg, { override: { ok: true, pause: false, reasons: [], amount: Math.round(g.amount * 1.5) } }); await sleep(2000);
const g2 = await groupState(); check(g2.amount === Math.round(g.amount * 1.5), `repriced ${g.amount} -> ${g2.amount}`);
const r = await syncGuard(umi, cfg, { override: { ok: true, pause: false, reasons: [], amount: Math.round(g2.amount * 1.02) } });
check(r.action === 'none', 'no update for a 2% move');
// F) not enough tokens -> refused
await syncGuard(umi, cfg, { override: { ok: true, pause: false, reasons: [], amount: 500_000 } }); await sleep(2000);
let poor = false; try { await buyerMint(publicKey(g.destinationAta)); } catch { poor = true; }
check(poor, 'mint refused when the buyer has too few tokens');
// G) switch off removes the group, others stay
cfg.beanie.enabled = false; await syncGuard(umi, cfg); await sleep(2000);
check((await labels()) === 'public,bot,admin', 'switch-off removes only the beanie group: ' + (await labels()));
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
process.exit(fails ? 1 : 0);
