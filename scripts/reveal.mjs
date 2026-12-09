// Hidden mint + reveal helpers.
// Mint number N (1-based, set by the Candy Machine in order) gets art lines[order[N-1]].
// `order` is a shuffle from a SECRET seed (REVEAL_SEED), so nobody can tell in advance
// which mint number gets which Beanie. The hash of the final list goes on-chain at setup,
// and the seed can be published after sell-out so anyone can check the order was fixed.
import crypto from 'node:crypto';
import fs from 'node:fs';

export const PLACEHOLDER_FILE = 'box.json';
export const HIDDEN_NAME = 'bitBeanie #$ID+1$';
export const lines = JSON.parse(fs.readFileSync(new URL('./lines.json', import.meta.url), 'utf8'));

// The order is tied to one machine: a fresh machine gets a fresh, different order.
export function revealSeed(network, candyMachine) {
  let s = process.env.REVEAL_SEED?.trim();
  if (!s && network === 'devnet') s = 'devnet-public-test-seed'; // devnet only: nothing to protect
  if (!s) throw new Error('Missing secret REVEAL_SEED');
  return network === 'mainnet-beta' ? `${s}:${candyMachine}` : s;
}

// Deterministic Fisher-Yates driven by SHA-256(seed:counter).
export function shuffledOrder(seed, n = lines.length) {
  const order = [...Array(n).keys()];
  let counter = 0, pool = Buffer.alloc(0);
  const rand32 = () => {
    if (pool.length < 4) { pool = Buffer.concat([pool, crypto.createHash('sha256').update(`${seed}:${counter++}`).digest()]); }
    const v = pool.readUInt32BE(0); pool = pool.subarray(4); return v;
  };
  for (let i = n - 1; i > 0; i--) {
    const lim = Math.floor(0x100000000 / (i + 1)) * (i + 1);
    let r; do { r = rand32(); } while (r >= lim);
    const j = r % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// The list in mint order; its hash is the on-chain commitment.
export function revealList(seed) {
  return shuffledOrder(seed).map((k) => lines[k]);
}
export function commitmentHash(seed) {
  return new Uint8Array(crypto.createHash('sha256').update(JSON.stringify(revealList(seed))).digest());
}
export function mintNumberFromName(name) {
  const m = /#(\d+)\s*$/.exec(name || '');
  return m ? Number(m[1]) : null;
}
