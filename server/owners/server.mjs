// bitBeanieBabies owner settings server (Fly.io). No dependencies.
// GET  /profiles          -> { "<asset>": { wallet, x, note, ns, stage, floor, parts, sale, t } }
// POST /profile  {asset, wallet, settings, time, sig}
//   sig = base58 ed25519 signature by `wallet` of message(asset, wallet, settings, time).
//   The server checks the signature, the time (10 min window) and that `wallet` owns `asset` right now
//   (Helius DAS getAsset, collection must be ours). The page only shows a profile while its wallet still owns the Beanie.
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';

const PORT = +process.env.PORT || 8080;
const RPC = process.env.RPC_URL;
const COLLECTION = process.env.COLLECTION || '7HbWh5aLdAv7R6eufCBtCpuyYdqyDAsF219hwjM39g7V';
const ESCROW = '1BWutmTvYPwDtmw9abTkS4Ssr8no61spGAvW1X6NDix'; // marketplace listing account: not a real owner
const FILE = process.env.DATA_FILE || '/data/profiles.json';
const ORIGINS = ['https://bitbeaniebabies.com', 'https://www.bitbeaniebabies.com', 'https://bitbeaniebabies.github.io'];

let profiles = {};
try { profiles = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
const save = () => { fs.mkdirSync(FILE.replace(/\/[^/]+$/, ''), { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(profiles)); fs.renameSync(FILE + '.tmp', FILE); };

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function b58decode(s) {
  if (typeof s !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(s) || s.length > 100) throw new Error('bad base58');
  let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c));
  const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Buffer.from(out);
}
const isAddr = (a) => { try { return b58decode(a).length === 32; } catch { return false; } };
function verify(msg, sigB58, walletB58) {
  const pub = b58decode(walletB58), sig = b58decode(sigB58);
  if (pub.length !== 32 || sig.length !== 64) return false;
  const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub]), format: 'der', type: 'spki' });
  return crypto.verify(null, Buffer.from(msg, 'utf8'), key, sig);
}

// settings allowed (same lists as the page)
const NOTES = ['never selling', 'diamond paws', 'my first mint', 'gift for my kid', '90s kid forever', 'open to offers']; // same list as the page
const NS = ['pixel', 'clean', 'sticker', 'neon'], STAGE = ['', 'gold', 'pink', 'blue', 'green', 'red', 'violet'];
const FLOOR = ['', 'glow', 'tiles', 'rug', 'none'], PARTS = ['', 'sparks', 'hearts', 'coins', 'stars', 'none'], SALE = ['', 'none', 'sale'];
function clean(s) {
  if (!s || typeof s !== 'object') throw new Error('settings missing');
  const pick = (v, list) => { v = v ?? ''; if (!list.includes(v)) throw new Error('bad value ' + v); return v; };
  const x = String(s.x ?? '').replace(/^@/, '');
  if (x && !/^[A-Za-z0-9_]{1,15}$/.test(x)) throw new Error('bad X handle');
  const note = String(s.note ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
  if (note && !NOTES.includes(note)) throw new Error('pick a note from the list');
  return { x, note, ns: pick(s.ns || 'pixel', NS), stage: pick(s.stage, STAGE), floor: pick(s.floor, FLOOR), parts: pick(s.parts, PARTS), sale: pick(s.sale, SALE) };
}
// keep the exact key order: the page signs the same string
const settingsText = (c) => JSON.stringify({ x: c.x, note: c.note, ns: c.ns, stage: c.stage, floor: c.floor, parts: c.parts, sale: c.sale });
const message = (asset, wallet, c, time) => `bitBeanieBabies owner settings\nAsset: ${asset}\nWallet: ${wallet}\nSettings: ${settingsText(c)}\nTime: ${time}`;

async function ownerOf(asset) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAsset', params: { id: asset } }) });
  const j = await r.json(); const a = j.result;
  if (!a) throw new Error('asset not found');
  if (a.burnt) throw new Error('asset burnt');
  if (!(a.grouping || []).some((g) => g.group_key === 'collection' && g.group_value === COLLECTION)) throw new Error('not a bitBeanie');
  return a.ownership?.owner || '';
}

const hits = new Map(); // tiny per-IP limit: 20 saves per 10 min
function limited(ip) { const now = Date.now(), l = (hits.get(ip) || []).filter((t) => now - t < 600000); l.push(now); hits.set(ip, l); return l.length > 20; }

function send(res, req, code, body) {
  const o = req.headers.origin;
  const h = { 'content-type': 'application/json', 'cache-control': 'no-store', vary: 'Origin' };
  if (o && (ORIGINS.includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o))) Object.assign(h, { 'access-control-allow-origin': o, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' });
  res.writeHead(code, h); res.end(body === undefined ? '' : JSON.stringify(body));
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'OPTIONS') return send(res, req, 204);
    if (req.method === 'GET' && url.pathname === '/health') return send(res, req, 200, { ok: true, n: Object.keys(profiles).length });
    if (req.method === 'GET' && url.pathname === '/profiles') return send(res, req, 200, profiles);
    if (req.method === 'POST' && url.pathname === '/profile') {
      const ip = req.headers['fly-client-ip'] || req.socket.remoteAddress;
      if (limited(ip)) return send(res, req, 429, { error: 'Too many saves, try again in a few minutes.' });
      let raw = ''; for await (const c of req) { raw += c; if (raw.length > 4000) return send(res, req, 413, { error: 'too big' }); }
      const b = JSON.parse(raw || '{}');
      if (!isAddr(b.asset) || !isAddr(b.wallet)) return send(res, req, 400, { error: 'bad address' });
      const t = Date.parse(b.time);
      if (!t || Math.abs(Date.now() - t) > 10 * 60 * 1000) return send(res, req, 400, { error: 'Signature expired, please try again.' });
      const reset = b.settings === null;
      const c = reset ? null : clean(b.settings);
      const msg = reset ? `bitBeanieBabies owner settings\nAsset: ${b.asset}\nWallet: ${b.wallet}\nSettings: reset\nTime: ${b.time}` : message(b.asset, b.wallet, c, b.time);
      if (!verify(msg, b.sig, b.wallet)) return send(res, req, 401, { error: 'Signature does not match this wallet.' });
      const owner = await ownerOf(b.asset);
      if (owner !== b.wallet) return send(res, req, 403, { error: owner === ESCROW ? 'This Beanie is listed for sale right now. Cancel the listing to change its page.' : 'This wallet does not own this Beanie.' });
      if (reset) delete profiles[b.asset]; else profiles[b.asset] = { wallet: b.wallet, ...c, t: new Date().toISOString() };
      save();
      return send(res, req, 200, { ok: true, profile: profiles[b.asset] || null });
    }
    send(res, req, 404, { error: 'not found' });
  } catch (e) { console.error(e.message); send(res, req, 400, { error: String(e.message).slice(0, 120) }); }
}).listen(PORT, () => console.log('owners server on', PORT, Object.keys(profiles).length, 'profiles'));
