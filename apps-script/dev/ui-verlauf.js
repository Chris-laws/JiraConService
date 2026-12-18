// Verlauf je Person im Browser prüfen (Server-Verlauf + Browser-Kopie zusammenführen, hochladen). Vorschau muss laufen: node apps-script/dev/server.js 8790
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); let fail = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail++; };
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage(); const errs = []; page.on('pageerror', e => errs.push(e.message));
  const posts = [];
  const srv = [{ text: 'Vom anderen Gerät: Pfandbons an der Kasse', full: 'Vom anderen Gerät: Pfandbons an der Kasse', modus: 'pruefen', country: 'DE', quellen: ['jira'], level: 'new', at: Date.now() - 3600e3, result: null }];
  await page.route('**/api/apiRequest', (r) => {
    const a = JSON.parse(r.request().postData());
    if (a[1] !== '/verlauf') return r.continue();
    let json;
    if (a[0] === 'GET') json = { verlauf: srv, konto: true };
    else { posts.push(JSON.parse(a[2].verlauf[0])); json = { gespeichert: 1 }; }
    r.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: JSON.stringify({ json, status: 200 }) }) });
  });
  await page.addInitScript(() => { if (!sessionStorage.getItem('x')) { sessionStorage.setItem('x', 1); localStorage.setItem('verlauf', JSON.stringify([{ text: 'Nur in diesem Browser: Restmengen', full: 'Nur in diesem Browser: Restmengen', modus: 'pruefen', country: 'DE', quellen: ['jira'], level: 'new', at: Date.now(), result: null }])); } });
  await page.goto((process.env.BASE || 'http://127.0.0.1:8790/'), { waitUntil: 'networkidle' }); await page.waitForTimeout(800);
  const side = await page.locator('#hist').innerText();
  ok(/anderen Gerät/.test(side) && /Nur in diesem Browser/.test(side), 'Sidebar zeigt Server- und Browser-Verlauf zusammen');
  ok(posts.length === 1 && posts[0].length === 2, 'zusammengeführter Verlauf wird hochgeladen (' + (posts[0] || []).length + ')');
  await page.fill('#text', '@suche Im Wareneingang sollen Teillieferungen einer Palette erfasst werden können.');
  await page.click('#composer button[type=submit]');
  await page.waitForFunction(() => document.querySelector('[id^=h-verdict]') && !document.querySelector('.think'), null, { timeout: 15000 });
  await page.waitForTimeout(1800);
  ok(posts.length >= 2 && posts[posts.length - 1].length === 3, 'neue Suche landet im zentralen Verlauf');
  ok(!errs.length, 'keine Skriptfehler ' + errs.join(' '));
  await b.close(); process.exitCode = fail ? 1 : 0;
})();
