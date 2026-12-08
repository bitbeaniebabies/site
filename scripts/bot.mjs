// "Send to mint" bot: watches the deposit address, adds up SOL per wallet,
// mints 1 random NFT per full 0.1 SOL to the sender. Leftover below 0.1 stays.
import { generateSigner, some, publicKey, transactionBuilder } from '@metaplex-foundation/umi';
import { mintV1, fetchCandyMachine } from '@metaplex-foundation/mpl-core-candy-machine';
import { setComputeUnitLimit, addMemo } from '@metaplex-foundation/mpl-toolbox';
import { Connection, PublicKey } from '@solana/web3.js';
import { makeUmi, readConfig, RPC, sleep } from './common.mjs';
import { analyze, syncHistory, MEMO_PREFIX, LAMPORTS } from '../lib/ledger.mjs';

const cfg = readConfig();
if (!cfg.ready) { console.log('Candy Machine not set up yet'); process.exit(0); }
const { umi, signer: bot } = makeUmi('BOT_KEY');
if (bot.publicKey.toString() !== cfg.deposit) throw new Error('BOT_KEY does not match config.deposit');
const conn = new Connection(RPC, 'confirmed');
const deposit = new PublicKey(cfg.deposit);
const priceLamports = Math.round(cfg.priceSol * LAMPORTS);
const until = Date.now() + Number(process.env.MAX_MIN || 55) * 60_000;
const cache = new Map();

async function mintFor(buyer) {
  const asset = generateSigner(umi);
  await transactionBuilder()
    .add(setComputeUnitLimit(umi, { units: 800_000 }))
    .add(mintV1(umi, {
      candyMachine: publicKey(cfg.candyMachine),
      asset,
      collection: publicKey(cfg.collection),
      owner: publicKey(buyer),
      mintArgs: { thirdPartySigner: some({ signer: bot }) },
      group: some('bot'),
    }))
    .add(addMemo(umi, { memo: MEMO_PREFIX + buyer }))
    .sendAndConfirm(umi, { confirm: { commitment: 'confirmed' } });
  console.log(new Date().toISOString(), 'minted', asset.publicKey.toString(), 'to', buyer);
}

console.log('watching', cfg.deposit, 'until', new Date(until).toISOString());
while (Date.now() < until) {
  try {
    const { txs, complete } = await syncHistory(conn, deposit, cache, { max: 100000 });
    if (!complete) { console.log('history incomplete, waiting'); await sleep(8000); continue; }
    const { buyers } = analyze(txs, cfg.deposit, { priceLamports, exclude: [cfg.treasury] });
    const owed = [...buyers.values()].filter((b) => b.owed > 0);
    if (owed.length) {
      const cm = await fetchCandyMachine(umi, publicKey(cfg.candyMachine));
      let left = Number(cm.data.itemsAvailable) - Number(cm.itemsRedeemed);
      // one mint per buyer per round, oldest buyer first, then re-read history (no double mints)
      for (const b of owed.sort((x, y) => x.lastTime - y.lastTime)) {
        if (left <= 0) { console.log('SOLD OUT, cannot mint for', b.address); break; }
        try { await mintFor(b.address); left--; } catch (e) { console.log('mint failed for', b.address, e.message?.slice(0, 200)); await sleep(45_000); break; }
      }
      cache.clear(); // re-read so the new memo txs are counted before minting again
      continue;
    }
  } catch (e) { console.log('loop error', e.message?.slice(0, 200)); }
  await sleep(10_000);
}
console.log('bot shift over');
