// $BEANIE mint payment: a second Candy Guard group "beanie" (token2022Payment) next to the 0.1 SOL "public" group.
// The token price moves all the time, so the bot keeps the $BEANIE amount in line with 0.1 SOL minus a discount:
//  - price = volume-weighted average of the last hour (12 x 5-minute candles of the biggest pool, GeckoTerminal)
//  - cross-checked against Jupiter's live price; SOL/USD from Jupiter
//  - the guard is only rewritten when the amount moves by more than 5% (each update is one small admin tx)
//  - $BEANIE minting PAUSES (group start date pushed to 2099) when the price swings more than 50% in an hour,
//    when the price sources disagree, when the pool is too thin, or when price data is missing/stale.
// cfg.beanie = { mint, decimals, discount, dest: 'burn' | 'treasury', enabled }
import { some, publicKey, dateTime, isSome, transactionBuilder } from '@metaplex-foundation/umi';
import { fetchCandyGuard, updateCandyGuard } from '@metaplex-foundation/mpl-core-candy-machine';
import { findAssociatedTokenPda, createIdempotentAssociatedToken, token2022 } from '@metaplex-foundation/mpl-toolbox';
import { LOCKED_UNTIL } from './guards.mjs';

export const TOKEN_2022 = publicKey('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb');
const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const RULES = { maxSwing: 0.5, maxSourceGap: 0.15, minLiqUsd: 5000, minUpdate: 0.05, maxCandleAgeMin: 15 };

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`);
  return r.json();
}
// Round UP to a clean number (Woof: "like 48000 or 57000"): whole thousands from 10,000 up.
// Smaller amounts (only if $BEANIE pumps ~4x+) round up to hundreds / tens so a mint never costs >10% extra.
export function niceAmount(x) {
  if (!(x > 0) || !isFinite(x)) return 0;
  const step = x >= 10_000 ? 1000 : x >= 1000 ? 100 : x >= 100 ? 10 : 1;
  return Math.ceil(x / step) * step;
}

export async function quote(cfg) {
  const b = cfg.beanie, CA = b.priceMint || b.mint; // priceMint: devnet tests price a test token like real $BEANIE
  const out = { at: new Date().toISOString(), ok: false, pause: true, reasons: [] };
  const ds = await getJson(`https://api.dexscreener.com/latest/dex/tokens/${CA}`);
  const pairs = (ds.pairs || []).filter((p) => p.chainId === 'solana' && p.baseToken?.address === CA)
    .sort((x, y) => (y.liquidity?.usd || 0) - (x.liquidity?.usd || 0));
  const main = pairs[0];
  if (!main) { out.reasons.push('no pool found'); return out; }
  Object.assign(out, { pool: main.pairAddress, dex: main.dexId, liqUsd: main.liquidity?.usd || 0, mcUsd: main.marketCap || main.fdv || 0, dsUsd: Number(main.priceUsd), h1Pct: main.priceChange?.h1 ?? null });

  const g = await getJson(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${main.pairAddress}/ohlcv/minute?aggregate=5&limit=12&currency=usd&token=base`);
  const c = (g?.data?.attributes?.ohlcv_list || []).map((r) => r.map(Number)).sort((x, y) => x[0] - y[0]); // oldest first
  if (c.length < 9) { out.reasons.push('not enough price history'); return out; }
  const ageMin = (Date.now() / 1000 - c[c.length - 1][0]) / 60;
  let pv = 0, v = 0;
  for (const [, , h, l, cl, vol] of c) { pv += ((h + l + cl) / 3) * vol; v += vol; }
  out.avgUsd = v > 0 ? pv / v : c.reduce((s, r) => s + r[4], 0) / c.length;
  out.hourAgoUsd = c[0][1];
  out.lastCandleUsd = c[c.length - 1][4];

  const jp = await getJson(`https://lite-api.jup.ag/price/v3?ids=${CA},${SOL_MINT}`);
  out.jupUsd = Number(jp?.[CA]?.usdPrice);
  out.solUsd = Number(jp?.[SOL_MINT]?.usdPrice);
  if (!(out.solUsd > 0) || !(out.jupUsd > 0)) { out.reasons.push('no live price from Jupiter'); return out; }
  out.nowUsd = out.jupUsd;

  // safety checks
  if (ageMin > RULES.maxCandleAgeMin + 5) out.reasons.push(`price history is stale (${Math.round(ageMin)} min)`);
  if (out.liqUsd < RULES.minLiqUsd) out.reasons.push(`pool too thin ($${Math.round(out.liqUsd)})`);
  const gap = Math.abs(out.jupUsd / out.dsUsd - 1);
  if (gap > RULES.maxSourceGap) out.reasons.push(`price sources disagree by ${Math.round(gap * 100)}%`);
  out.swing = Math.max(Math.abs(out.nowUsd / out.hourAgoUsd - 1), Math.abs(out.nowUsd / out.avgUsd - 1), Math.abs((out.h1Pct ?? 0) / 100));
  if (out.swing > RULES.maxSwing) out.reasons.push(`price moved ${Math.round(out.swing * 100)}% within the hour`);

  const targetUsd = cfg.priceSol * out.solUsd * (1 - (b.discount ?? 0.2));
  out.targetSol = cfg.priceSol * (1 - (b.discount ?? 0.2));
  // Use the LOWER of the 1h average and the live price: after a dump the average is still high, and pricing off it
  // would make $BEANIE mints much cheaper than planned. This way a $BEANIE mint is never more than the discount off.
  out.priceUsedUsd = Math.min(out.avgUsd, out.nowUsd);
  out.amount = niceAmount(targetUsd / out.priceUsedUsd);
  out.ok = true;
  out.pause = out.reasons.length > 0;
  return out;
}

export function destOwner(cfg) { return publicKey(cfg.beanie.dest === 'treasury' ? cfg.treasury : cfg.deposit); }
export function destAta(umi, cfg) {
  return findAssociatedTokenPda(umi, { mint: publicKey(cfg.beanie.mint), owner: destOwner(cfg), tokenProgramId: TOKEN_2022 })[0];
}
export function beanieGroup(umi, cfg, amount, paused) {
  const raw = BigInt(Math.round(amount)) * 10n ** BigInt(cfg.beanie.decimals ?? 6);
  return {
    label: 'beanie',
    guards: {
      ...(paused ? { startDate: some({ date: dateTime(LOCKED_UNTIL) }) } : {}),
      token2022Payment: some({ amount: raw, mint: publicKey(cfg.beanie.mint), destinationAta: destAta(umi, cfg) }),
    },
  };
}
export function readGroup(guard, decimals = 6) {
  const g = guard.groups.find((x) => x.label === 'beanie');
  if (!g || !isSome(g.guards.token2022Payment)) return null;
  const amount = Number(g.guards.token2022Payment.value.amount / 10n ** BigInt(decimals));
  const paused = isSome(g.guards.startDate) && Number(g.guards.startDate.value.date) * 1000 > Date.now();
  return { amount, paused, destinationAta: g.guards.token2022Payment.value.destinationAta.toString() };
}

let lastGoodQuote = Date.now();
// Compare what the guard says with what it should say; rewrite it only when needed. dry = only print.
export async function syncGuard(umi, cfg, { dry = false, log = console.log, override = null } = {}) {
  let q = await quote(cfg).catch((e) => ({ ok: false, pause: true, reasons: ['price fetch failed: ' + e.message] }));
  if (override) q = { ...q, ...override }; // tests only
  // one failed price fetch (e.g. a rate limit) should not pause $BEANIE minting: hold the current price for up to
  // 15 minutes, and only pause if the price stays unknown longer than that
  if (q.ok) lastGoodQuote = Date.now();
  else if (cfg.beanie.enabled && Date.now() - lastGoodQuote < 15 * 60_000) { log(`[beanie] no quote (${q.reasons.join('; ')}), keeping the current price for now`); return { q, cur: null, action: 'hold' }; }
  const guard = await fetchCandyGuard(umi, publicKey(cfg.candyGuard));
  const cur = readGroup(guard, cfg.beanie.decimals);
  const enabled = !!cfg.beanie.enabled;
  const amount = q.amount || cur?.amount || 0;
  const paused = q.pause;
  let action = 'none';
  if (!enabled) action = cur ? 'remove' : 'none';
  else if (!amount) action = 'none';
  else if (!cur) action = 'add';
  else if (cur.paused !== paused) action = paused ? 'pause' : 'resume';
  else if (!paused && Math.abs(amount / cur.amount - 1) > RULES.minUpdate) action = 'reprice';
  else if (cur.destinationAta !== destAta(umi, cfg).toString()) action = 'redirect';
  log(`[beanie] ${q.ok ? `avg $${q.avgUsd?.toPrecision(3)} now $${q.nowUsd?.toPrecision(3)} SOL $${q.solUsd?.toFixed(2)} swing ${Math.round((q.swing || 0) * 100)}% -> ${amount.toLocaleString('en-US')} BEANIE` : 'no quote'}` +
    ` | guard: ${cur ? `${cur.amount.toLocaleString('en-US')}${cur.paused ? ' (paused)' : ''}` : 'no beanie group'} | ${paused ? 'PAUSE: ' + q.reasons.join('; ') : 'ok'} | action ${action}${dry ? ' (dry run)' : ''}`);
  if (action === 'none' || dry) return { q, cur, action };

  const groups = guard.groups.filter((g) => g.label !== 'beanie');
  if (action !== 'remove') {
    groups.push(beanieGroup(umi, cfg, paused && cur ? (cur.amount || amount) : amount, paused));
    // the guard can only pay into a token account that exists: create it once (about 0.002 SOL rent)
    await createIdempotentAssociatedToken(umi, { ata: destAta(umi, cfg), owner: destOwner(cfg), mint: publicKey(cfg.beanie.mint), tokenProgram: TOKEN_2022 })
      .sendAndConfirm(umi);
  }
  await updateCandyGuard(umi, { candyGuard: guard.publicKey, guards: guard.guards, groups }).sendAndConfirm(umi);
  log(`[beanie] guard updated (${action})`);
  return { q, cur, action };
}

// dest = 'burn': payments land in the bot wallet's $BEANIE account; burn whatever is there.
export async function burnCollected(umi, conn, cfg, { log = console.log } = {}) {
  if (cfg.beanie?.dest !== 'burn') return 0;
  const ata = destAta(umi, cfg);
  let raw = 0n;
  try { raw = BigInt((await conn.getTokenAccountBalance(new (await import('@solana/web3.js')).PublicKey(ata.toString()))).value.amount); } catch { return 0; }
  if (raw <= 0n) return 0;
  await transactionBuilder().add(token2022.burnChecked(umi, { account: ata, mint: publicKey(cfg.beanie.mint), authority: umi.identity, amount: raw, decimals: cfg.beanie.decimals ?? 6 }))
    .sendAndConfirm(umi);
  const ui = Number(raw) / 10 ** (cfg.beanie.decimals ?? 6);
  log(`[beanie] burned ${ui.toLocaleString('en-US')} BEANIE`);
  return ui;
}
