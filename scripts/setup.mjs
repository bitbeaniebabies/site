// One-time devnet setup: collection + Core Candy Machine + guards + 2,010 config lines.
// Safe to re-run: it continues where it stopped.
import { generateSigner, some, sol, publicKey, transactionBuilder } from '@metaplex-foundation/umi';
import { create, addConfigLines, fetchCandyMachine, fetchCandyGuard, deleteCandyMachine, deleteCandyGuard } from '@metaplex-foundation/mpl-core-candy-machine';
import { createCollection, fetchCollection } from '@metaplex-foundation/mpl-core';
import { Connection, PublicKey, LAMPORTS_PER_SOL } from '@solana/web3.js';
import fs from 'node:fs';
import { makeUmi, readConfig, writeConfig, RPC, sleep } from './common.mjs';
import { groupsFor, LOCKED_UNTIL } from './guards.mjs';
import { PLACEHOLDER_FILE, HIDDEN_NAME, revealSeed, commitmentHash } from './reveal.mjs';
process.on('unhandledRejection', (e) => console.log('ignored async error:', String(e?.message || e).slice(0, 120)));

const SITE = 'https://bitbeaniebabies.com/';
const NETWORK = process.env.NETWORK || 'devnet';
const URIS = NETWORK === 'mainnet-beta' ? JSON.parse(fs.readFileSync(new URL('./mainnet-uris.json', import.meta.url), 'utf8')) : null;
const PRICE = 0.1;
const lines = JSON.parse(fs.readFileSync(new URL('./lines.json', import.meta.url), 'utf8'));
const { umi, signer: admin } = makeUmi('ADMIN_KEY');
const { signer: bot } = makeUmi('BOT_KEY');
const conn = new Connection(RPC, 'confirmed');
const cfg = readConfig();
// MODE=hidden: every mint is a sealed box (hidden settings); the bot reveals it right after.
// Switching mode starts a fresh collection + Candy Machine.
const MODE = process.env.MODE || cfg.mode || 'open';
// FRESH=1: close the old machine (its deposit comes back) and start a new collection + machine.
if (process.env.FRESH === '1' && cfg.candyMachine) {
  const { umi: u } = makeUmi('ADMIN_KEY');
  for (const [fn, k, name] of [[deleteCandyMachine, 'candyMachine', 'machine'], [deleteCandyGuard, 'candyGuard', 'guard']]) {
    try { await fn(u, { [k]: publicKey(cfg[k]) }).sendAndConfirm(u); console.log('closed old', name, cfg[k]); } catch (e) { console.log('could not close old', name, e.message?.slice(0, 120)); }
  }
  for (const k of ['collection', 'candyMachine', 'candyGuard', 'ready', 'launched', 'launchAt']) delete cfg[k];
}
if ((cfg.mode || 'open') !== MODE) {
  console.log(`mode ${cfg.mode || 'open'} -> ${MODE}: starting a fresh collection and Candy Machine`);
  for (const k of ['collection', 'candyMachine', 'candyGuard', 'ready']) delete cfg[k];
}
cfg.mode = MODE;
cfg.placeholder = MODE === 'hidden' ? (URIS ? URIS.box : SITE + PLACEHOLDER_FILE) : undefined;
if (cfg.network && cfg.network !== NETWORK) { console.log(`network ${cfg.network} -> ${NETWORK}: fresh start`); for (const k of ['collection', 'candyMachine', 'candyGuard', 'ready', 'launched', 'launchAt']) delete cfg[k]; }
cfg.network = NETWORK;
cfg.priceSol = PRICE;
cfg.treasury = process.env.TREASURY || admin.publicKey.toString(); // mainnet: Woof's own wallet
cfg.deposit = bot.publicKey.toString();
cfg.total = lines.length;
cfg.site = SITE;

async function balance(pk) { return (await conn.getBalance(new PublicKey(pk.toString()))) / LAMPORTS_PER_SOL; }
async function airdrop(pk, want) {
  for (let a = 0; a < 6 && (await balance(pk)) < want; a++) {
    try {
      const sig = await conn.requestAirdrop(new PublicKey(pk.toString()), 1 * LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, 'confirmed');
      console.log('airdrop ok', pk.toString());
    } catch (e) { console.log('airdrop failed:', e.message?.slice(0, 120)); await sleep(5000 * (a + 1)); }
  }
}

console.log('admin', admin.publicKey.toString(), await balance(admin.publicKey), 'SOL');
console.log('bot  ', bot.publicKey.toString(), await balance(bot.publicKey), 'SOL');
if (!cfg.candyMachine && NETWORK === 'devnet') await airdrop(admin.publicKey, 1.5);
const bal = await balance(admin.publicKey);
if (bal < (MODE === 'hidden' ? 0.03 : 0.9) && !cfg.candyMachine) {
  console.log(`\nNOT ENOUGH DEVNET SOL. Send about 1.5 devnet SOL to ${admin.publicKey} (faucet.solana.com) and run again.`);
  process.exit(1);
}

if (!cfg.collection) {
  const collection = generateSigner(umi);
  await createCollection(umi, { collection, name: URIS ? 'bitBeanieBabies' : 'bitBeanieBabies (devnet test)', uri: URIS ? URIS.collection : SITE + 'collection.json' }).sendAndConfirm(umi);
  cfg.collection = collection.publicKey.toString();
  writeConfig(cfg);
  console.log('collection', cfg.collection);
}

if (!cfg.candyMachine) {
  const candyMachine = generateSigner(umi);
  const maxName = Math.max(...lines.map((l) => l.name.length));
  const maxUri = Math.max(...lines.map((l) => l.uri.length));
  const tx = await create(umi, {
    candyMachine,
    collection: publicKey(cfg.collection),
    collectionUpdateAuthority: umi.identity,
    itemsAvailable: lines.length,
    authority: umi.identity.publicKey,
    isMutable: true,
    ...(MODE === 'hidden'
      ? { hiddenSettings: some({ name: HIDDEN_NAME, uri: cfg.placeholder, hash: commitmentHash(revealSeed(cfg.network, candyMachine.publicKey.toString())) }) }
      : { configLineSettings: some({ prefixName: '', nameLength: maxName, prefixUri: SITE + 'n/', uriLength: maxUri, isSequential: false }) }),
    guards: {},
    groups: groupsFor(cfg, admin, bot, NETWORK === 'mainnet-beta' ? LOCKED_UNTIL : null),
  });
  await tx.sendAndConfirm(umi);
  cfg.candyMachine = candyMachine.publicKey.toString();
  writeConfig(cfg);
  console.log('candy machine', cfg.candyMachine);
}

let cm = await fetchCandyMachine(umi, publicKey(cfg.candyMachine));
cfg.candyGuard = cm.mintAuthority.toString();
writeConfig(cfg);
if (MODE === 'hidden') {
  cfg.ready = true;
  writeConfig(cfg);
  console.log(JSON.stringify(cfg, null, 2));
  process.exit(0);
}
console.log('items loaded', cm.itemsLoaded, '/', lines.length);
const BATCH = 16;
const loadedSet = new Set(cm.items.map((it) => it.index));
const batches = [];
for (let i = 0; i < lines.length; i += BATCH) {
  const idx = [...Array(Math.min(BATCH, lines.length - i)).keys()].map((k) => i + k);
  if (idx.every((x) => loadedSet.has(x))) continue;
  batches.push(i);
}
let done = 0;
async function worker() {
  while (batches.length) {
    const i = batches.shift();
    const chunk = lines.slice(i, i + BATCH);
    for (let a = 0; a < 8; a++) {
      try {
        await addConfigLines(umi, { candyMachine: publicKey(cfg.candyMachine), index: i, configLines: chunk }).sendAndConfirm(umi);
        break;
      } catch (e) { console.log('retry batch', i, e.message?.slice(0, 100)); await sleep(5000 * (a + 1)); }
    }
    if (++done % 10 === 0) console.log('batches done', done, 'of', done + batches.length);
    await sleep(1500);
  }
}
await worker();
cm = await fetchCandyMachine(umi, publicKey(cfg.candyMachine));
console.log('items loaded', cm.itemsLoaded, '/', lines.length);
cfg.ready = cm.itemsLoaded === lines.length;
writeConfig(cfg);
console.log(JSON.stringify(cfg, null, 2));
if (!cfg.ready) process.exit(1);
