const CORE = 'CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d';
const COL = '7HbWh5aLdAv7R6eufCBtCpuyYdqyDAsF219hwjM39g7V';
const RPCS = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];
const owners = ['1BWutmTvYPwDtmw9abTkS4Ssr8no61spGAvW1X6NDix', '9xw5sRS8WxHGnXZjcMmVn4PmVzfFrfoRzM7PD8cJWYfh', 'ApXzNroPRuKvAqZnkWuGHnxELX1sRojTjP6xoTLwW9Ub'];
async function call(u, body) {
  const t = Date.now();
  try {
    const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://bitbeaniebabies.com' }, body: JSON.stringify(body) });
    const txt = await r.text();
    let j; try { j = JSON.parse(txt); } catch { j = null; }
    return { ms: Date.now() - t, status: r.status, cors: r.headers.get('access-control-allow-origin'), n: j?.result?.length, err: j?.error ? JSON.stringify(j.error).slice(0, 200) : (!j ? txt.slice(0, 200) : undefined) };
  } catch (e) { return { ms: Date.now() - t, fail: e.message }; }
}
for (const u of RPCS) for (const o of owners) {
  console.log('OWNER', u, o, JSON.stringify(await call(u, { jsonrpc: '2.0', id: 1, method: 'getProgramAccounts', params: [CORE, { encoding: 'base64', dataSlice: { offset: 0, length: 66 }, filters: [{ memcmp: { offset: 0, bytes: '2' } }, { memcmp: { offset: 1, bytes: o } }] }] })));
}
