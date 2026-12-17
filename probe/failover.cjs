const puppeteer = require('puppeteer');
(async () => {
  const b = await puppeteer.launch({ args: ['--no-sandbox'] });
  for (const mode of ['normal', 'publicnode429']) {
    const p = await b.newPage();
    const n = { pn: 0, mb: 0 };
    await p.setRequestInterception(true);
    p.on('request', (r) => {
      const u = r.url();
      if (/publicnode/.test(u)) { n.pn++; if (mode !== 'normal') return r.respond({ status: 429, contentType: 'application/json', body: '{"error":"rate"}' }); }
      if (/mainnet-beta/.test(u)) n.mb++;
      r.continue();
    });
    p.on('pageerror', (e) => console.log(mode, 'pageerror', e.message.slice(0, 200)));
    await p.goto('http://localhost:8000/mint.html', { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 30000));
    const st = await p.evaluate(() => ({ minted: document.getElementById('minted')?.textContent, bean: document.getElementById('beanBtn')?.textContent, recent: (document.getElementById('recent')?.innerText || '').slice(0, 80).replace(/\s+/g, ' ') }));
    console.log('FAILOVER', mode, JSON.stringify(n), JSON.stringify(st));
    await p.close();
  }
  await b.close();
})();
