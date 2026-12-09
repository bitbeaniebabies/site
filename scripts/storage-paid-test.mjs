// One paid upload test: tops up 0.01 SOL of storage credit and uploads one Beanie (image + metadata).
import { turboClient, uploadBeanie } from './arweave.mjs';
const t = turboClient(process.env.ADMIN_KEY.trim(), process.env.RPC_URL);
console.log('credit before (winc):', (await t.getBalance()).winc);
const uri = await uploadBeanie(process.env.HEX || '0085bc7f');
console.log('METADATA', uri);
const m = await (await fetch(uri)).json().catch(() => null);
console.log('IMAGE', m?.image, '| name', m?.name, '| royalty', m?.seller_fee_basis_points);
console.log('credit after (winc):', (await t.getBalance()).winc);
