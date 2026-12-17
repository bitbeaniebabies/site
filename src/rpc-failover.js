// Loaded before everything else: the Solana libraries grab window.fetch when they load.
// Free RPCs sometimes block one visitor for a while (429/403) or are unreachable on some networks.
// Every call to one of our RPCs is retried on the next one, and the one that worked is used first from then on.
export const RPC_LIST = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
const realFetch = globalThis.fetch.bind(globalThis);
let best = 0;
const norm = (u) => String(u).replace(/\/+$/, '');
globalThis.fetch = async function (input, init) {
  const url = typeof input === 'string' ? input : input?.url;
  if (!url || !RPC_LIST.includes(norm(url)) || typeof input !== 'string') return realFetch(input, init);
  let last;
  for (let k = 0; k < RPC_LIST.length; k++) {
    const i = (best + k) % RPC_LIST.length;
    try {
      const r = await realFetch(RPC_LIST[i], init);
      if (r.status === 429 || r.status === 403 || r.status >= 500) { last = r; continue; }
      best = i;
      return r;
    } catch (e) { last = e; }
  }
  if (last instanceof Response) return last;
  throw last;
};
