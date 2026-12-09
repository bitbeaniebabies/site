// Opens the mainnet mint for everyone (removes the start-date lock). LAUNCH_AT (ISO time) can schedule it instead.
import { publicKey } from '@metaplex-foundation/umi';
import { updateCandyGuard, fetchCandyGuard } from '@metaplex-foundation/mpl-core-candy-machine';
import { makeUmi, readConfig, writeConfig } from './common.mjs';
import { groupsFor } from './guards.mjs';
const cfg = readConfig();
const { umi, signer: admin } = makeUmi('ADMIN_KEY');
const { signer: bot } = makeUmi('BOT_KEY');
const at = process.env.LAUNCH_AT?.trim() || null;
const groups = groupsFor(cfg, admin, bot, at, true);
const guard = await fetchCandyGuard(umi, publicKey(cfg.candyGuard));
await updateCandyGuard(umi, { candyGuard: guard.publicKey, guards: guard.guards, groups }).sendAndConfirm(umi);
cfg.launched = true;
if (at) cfg.launchAt = at; else delete cfg.launchAt;
writeConfig(cfg);
console.log(at ? 'mint opens at ' + at : 'MINT IS OPEN');
