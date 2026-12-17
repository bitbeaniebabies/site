const puppeteer = require('puppeteer');
const fs = require('fs');
(async () => {
  const b = await puppeteer.launch({ args: ['--no-sandbox'] });
  const cases = JSON.parse(process.env.CASES);
  for (const [label, q, views] of cases) {
    for (const [w, h, m] of views) {
      const p = await b.newPage();
      await p.setViewport({ width: w, height: h, isMobile: m, deviceScaleFactor: m ? 2 : 1 });
      const t0 = Date.now();
      p.on('pageerror', (e) => console.log(label, 'pageerror', e.message.slice(0, 200)));
      p.on('console', (c) => { if (c.type() !== 'log') console.log(label, 'console', c.type(), c.text().slice(0, 200)); });
      await p.goto('http://localhost:8000/holders.html' + q, { waitUntil: 'domcontentloaded' });
      if (label === 'typed') { await new Promise((r) => setTimeout(r, 2500)); await p.type('#holdAddr', process.env.TYPED); await p.click('#holdBtn'); }
      try { await p.waitForFunction(() => { const o = document.getElementById('holdOut'); return o && o.innerHTML && !o.querySelector('.loading') && [...document.querySelectorAll('#holdOut img')].every((i) => i.complete); }, { timeout: 90000 }); } catch { console.log(label, 'TIMEOUT'); }
      await new Promise((r) => setTimeout(r, 1500));
      console.log(label, w, 'secs', ((Date.now() - t0) / 1000).toFixed(1), 'TEXT', (await p.evaluate(() => document.getElementById('holdOut').innerText)).replace(/\s+/g, ' ').slice(0, 300));
      const buf = await p.screenshot({ type: 'jpeg', quality: 70, fullPage: true });
      fs.mkdirSync('shots', { recursive: true }); fs.writeFileSync(`shots/${label}_${w}.jpg`, buf);
      await p.close();
    }
  }
  await b.close();
})();
