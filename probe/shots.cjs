const puppeteer = require('puppeteer');
const fs = require('fs');
(async () => {
  const b = await puppeteer.launch({ args: ['--no-sandbox'] });
  const cases = JSON.parse(process.env.CASES);
  for (const [label, q, views] of cases) {
    for (const [w, h, m] of views) {
      const p = await b.newPage();
      await p.setViewport({ width: w, height: h, isMobile: m, deviceScaleFactor: m ? 2 : 1 });
      const t0 = Date.now(); let rpc = 0; p.on('request', (r) => { if (/publicnode|mainnet-beta/.test(r.url())) rpc++; });
      p.on('pageerror', (e) => console.log(label, 'pageerror', e.message.slice(0, 200)));
      p.on('console', (c) => { if (c.type() !== 'log') console.log(label, 'console', c.type(), c.text().slice(0, 200)); });
      p.on('response', async (r) => { if (r.status() >= 400) { let body = ''; try { body = (await r.text()).slice(0, 200); } catch {} console.log(label, 'HTTP', r.status(), r.url().slice(0, 80), (r.request().postData() || '').slice(0, 120), body); } });
      if (label.startsWith('blocked')) { await p.setRequestInterception(true); p.on('request', (r) => /publicnode|mainnet-beta/.test(r.url()) ? r.abort() : r.continue()); }
      await p.goto('http://localhost:8000/holders.html' + q, { waitUntil: 'domcontentloaded' });
      if (label === 'typed') { await new Promise((r) => setTimeout(r, 2500)); await p.type('#holdAddr', process.env.TYPED); await p.click('#holdBtn'); }
      try { await p.waitForFunction(() => { const o = document.getElementById('holdOut'); return o && o.innerHTML && !o.querySelector('.loading') && [...document.querySelectorAll('#holdOut img')].every((i) => i.complete); }, { timeout: 90000 }); } catch { console.log(label, 'TIMEOUT'); }
      await new Promise((r) => setTimeout(r, 1500));
      console.log(label, w, 'RPC', rpc, 'secs', ((Date.now() - t0) / 1000).toFixed(1), 'TEXT', (await p.evaluate(() => document.getElementById('holdOut').innerText)).replace(/\s+/g, ' ').slice(0, 300));
      const buf = await p.screenshot({ type: 'jpeg', quality: 70, fullPage: true });
      fs.mkdirSync('shots', { recursive: true }); fs.writeFileSync(`shots/${label}_${w}.jpg`, buf); console.log('SHOT ' + label + '_' + w + ' ' + buf.toString('base64'));
      await p.close();
    }
  }
  await b.close();
})();
