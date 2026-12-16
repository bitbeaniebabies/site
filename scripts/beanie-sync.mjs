// One-shot $BEANIE price sync. DRY=1 (default) only prints what it would do and needs no keys.
// The bot runs the same sync every few minutes during its shift (see bot.mjs).
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { mplCandyMachine } from '@metaplex-foundation/mpl-core-candy-machine';
import { makeUmi, readConfig, RPC } from './common.mjs';
import { syncGuard, quote } from './beanie.mjs';
const cfg = readConfig();
cfg.beanie = { mint: cfg.tokenCA, decimals: 6, discount: 0.2, dest: 'treasury', enabled: false, ...(cfg.beanie || {}), ...JSON.parse(process.env.BEANIE_JSON || '{}') };
const dry = process.env.DRY !== '0';
const q = await quote(cfg);
console.log(JSON.stringify(q, null, 1));
const umi = dry ? createUmi(RPC, 'confirmed').use(mplCandyMachine()) : makeUmi('ADMIN_KEY').umi;
await syncGuard(umi, cfg, { dry });
// LOOP_MIN: keep syncing every minute (bridges the gap until the next bot shift runs the same check)
const until = Date.now() + Number(process.env.LOOP_MIN || 0) * 60_000;
while (Date.now() < until) { await new Promise((r) => setTimeout(r, 60_000)); try { await syncGuard(umi, cfg, { dry }); } catch (e) { console.log('[beanie] error', e.message?.slice(0, 160)); } }
process.exit(0);
