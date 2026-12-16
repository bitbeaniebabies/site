import { Connection, PublicKey } from '@solana/web3.js';
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { mplCore, fetchAssetV1 } from '@metaplex-foundation/mpl-core';
import { publicKey } from '@metaplex-foundation/umi';
import { readConfig } from './common.mjs';
const cfg = readConfig();
const conn = new Connection(process.env.RPC2, 'confirmed');
const umi = createUmi(process.env.RPC2).use(mplCore());
const sigs = await conn.getSignaturesForAddress(new PublicKey(cfg.collection), { limit: 6 });
for (const s of sigs) {
  const tx = await conn.getParsedTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
  if (!(tx.meta.logMessages || []).some((l) => /TransferChecked/.test(l))) continue;
  const keys = tx.transaction.message.accountKeys; const asset = keys.find((k) => k.signer && k !== keys[0]).pubkey.toBase58();
  const a = await fetchAssetV1(umi, publicKey(asset));
  const m = await fetch(a.uri.replace('https://arweave.net/', 'https://turbo-gateway.com/')).then((r) => r.json()).catch(() => ({}));
  console.log('BEANIE MINT', s.signature, 'asset', asset, 'name', a.name, 'owner', a.owner.toString(), 'rank', JSON.stringify((m.attributes || []).filter((x) => /Rank|Tier|Edition/.test(x.trait_type))));
}
