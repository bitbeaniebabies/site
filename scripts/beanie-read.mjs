import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { mplCandyMachine, fetchCandyGuard } from '@metaplex-foundation/mpl-core-candy-machine';
import { publicKey } from '@metaplex-foundation/umi';
import { Connection, PublicKey } from '@solana/web3.js';
import { readConfig } from './common.mjs';
import { readGroup, destAta } from './beanie.mjs';
const cfg = readConfig(); const RPC = 'https://solana-rpc.publicnode.com';
const umi = createUmi(RPC, 'confirmed').use(mplCandyMachine());
const g = await fetchCandyGuard(umi, publicKey(cfg.candyGuard));
console.log('groups', g.groups.map((x) => x.label).join(','));
console.log('beanie', JSON.stringify(readGroup(g)));
const ata = destAta(umi, cfg).toString();
try { const b = await new Connection(RPC).getTokenAccountBalance(new PublicKey(ata)); console.log('treasury BEANIE', ata, b.value.uiAmountString); } catch (e) { console.log('treasury ATA', ata, 'not found'); }
