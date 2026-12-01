// Oberflächen-Prüfung im echten Browser (Playwright/Chromium):  node apps-script/dev/ui-check.js
//
// Alle Zustände (Start, Prüfen, Treffer, Wunsch mit Entwurf, Fehler, Daten), hell und dunkel, bei 1440, 1024 und 375 px Breite:
//   xss       Testdaten und Eingaben enthalten HTML/Skript; nichts davon darf ausgeführt oder als Element erscheinen
//   js        keine Skriptfehler im Browser
//   text      keine Schrift unter 11 px
//   contrast  Text mindestens 4,5:1 (große Schrift 3:1)
//   surface   keine Verläufe auf Flächen (außer Diagrammen), kein Milchglas
//   a11y      genau eine h1, jedes Eingabefeld mit Label, jedes Bedienelement mit Namen, Bilder mit alt
//   layout    kein waagerechtes Scrollen der Seite
//   i18n      Englisch rendert ohne Fehler
// Ausnahmen stehen mit Begründung in ALLOW. Ergebnis als Text; Exit-Code 1 bei Befunden.
'use strict';

const http = require('http');
const { createRuntime, renderIndex } = require('./runtime');

let chromium;
try { ({ chromium } = require('playwright')); } catch (e) {
  console.log('Playwright fehlt: npm i -D playwright (oder vorinstalliertes Chromium nutzen)');
  process.exit(2);
}

const EVIL = '<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>"\'><svg onload="window.__xss=1">';
const WIDTHS = [1440, 1024, 375];

// Ausnahmen, je mit Grund. Schlüssel: Regel + CSS-Selektor des Elements.
const ALLOW = {
  // Glas ist ausdrücklich gewünscht (23.11.2026) und sitzt nur dort, wo Inhalt darunter durchläuft:
  // Kopfzeile, Eingabe über dem Gespräch, Kopf der rechten Hälfte, Abdunklung hinter dem Detailfenster.
  'surface header.top': 'Glas-Kopfzeile', 'surface div.dock': 'Glas-Eingabe', 'surface div.insp-head': 'Glas-Kopf rechts', 'surface button.scrim': 'Abdunklung',
};

function startServer() {
  const rt = createRuntime({ scriptProperties: { DATA_SOURCE: 'mock' } });
  // Bösartige Inhalte in alle Quellen, die die Oberfläche zeigt
  const d = rt.MOCK_DATA;
  d.issues.slice(0, 12).forEach((i) => { i.summary = 'Titel ' + EVIL; i.description = 'Text ' + EVIL; });
  d.pages.slice(0, 3).forEach((p) => { p.title = 'Seite ' + EVIL; p.body = 'Bestellvorschlag ' + EVIL; });
  d.bugs.forEach((b) => { b.short_description = 'Bug ' + EVIL; b.description = 'Bestellvorschlag ' + EVIL; });
  d.changes.slice(0, 5).forEach((c) => { c.title = 'Change ' + EVIL; c.author = 'Felix ' + EVIL; });
  d.documents.slice(0, 2).forEach((doc) => { doc.title = 'Doku ' + EVIL; doc.body = 'Inhalt ' + EVIL; });
  const shim = `<script>var google = { script: { run: (function () {
    function r(ok, fail) { return new Proxy({}, { get: function (_, n) {
      if (n === 'withSuccessHandler') return function (f) { return r(f, fail); };
      if (n === 'withFailureHandler') return function (f) { return r(ok, f); };
      return function () { var a = Array.prototype.slice.call(arguments);
        fetch('/api', { method: 'POST', body: JSON.stringify(a) }).then(function (x) { return x.json(); })
          .then(function (d) { if (d.error) { if (fail) fail(new Error(d.error)); } else if (ok) ok(d.result); }); }; } }); }
    return r(null, null); })() } };</script>`;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api') {
      let body = ''; req.on('data', (c) => { body += c; });
      req.on('end', () => {
        let out; try { out = { result: rt.apiRequest.apply(null, JSON.parse(body)) }; } catch (e) { out = { error: e.message }; }
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(out));
      });
      return;
    }
    // --bundle: die ausgelieferte, gekürzte Fassung (bundle/Index.html) statt src/ prüfen.
    const vars = { appName: rt.loadSettings().appName, appLogo: process.env.APP_LOGO || '', startPath: '', perf: /[?&]perf=1(&|$)/.test(req.url), viewer: 'dev', canData: true };
    const tpl = process.argv.includes('--bundle') ? require('fs').readFileSync(require('path').join(__dirname, '..', 'bundle', 'Index.html'), 'utf8') : undefined;
    const html = renderIndex(vars, tpl).replace('<body>', '<body>\n' + shim);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server)));
}

function audit() {
  const res = [];
  const sel = (el) => {
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '';
    return el.tagName.toLowerCase() + cls;
  };
  const key = (el) => {
    const parent = el.parentElement;
    return [sel(el), parent ? sel(parent) + ' > ' + sel(el) : ''].filter(Boolean);
  };
  const vis = (el) => { const b = el.getBoundingClientRect(); const s = getComputedStyle(el); return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && +s.opacity > 0.05; };
  const parse = (c) => { const m = c.match(/[\d.]+/g); if (!m) return null; return { rgb: m.slice(0, 3).map(Number), a: m[3] === undefined ? 1 : +m[3] }; };
  const lum = (rgb) => { const v = rgb.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  const bgOf = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage !== 'none' && !/url\(/.test(s.backgroundImage)) return null; // Verlauf/Bild: nicht messbar
      const c = parse(s.backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a > 0.95) break; }
    }
    let rgb = [255, 255, 255];
    if (!layers.length || layers[layers.length - 1].a <= 0.95) rgb = document.documentElement.dataset.theme === 'dark' ? [11, 12, 16] : [255, 255, 255];
    for (let i = layers.length - 1; i >= 0; i--) rgb = rgb.map((v, k) => layers[i].rgb[k] * layers[i].a + v * (1 - layers[i].a));
    return rgb;
  };
  // Text
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  while (walker.nextNode()) {
    const t = walker.currentNode; const text = t.textContent.trim(); if (!text) continue;
    const el = t.parentElement; if (!el || seen.has(el) || !vis(el) || el.closest('svg,script,style,[aria-hidden="true"],.sr-only')) continue;
    seen.add(el);
    const s = getComputedStyle(el); const fs = parseFloat(s.fontSize);
    if (fs < 11) res.push(['text', key(el), fs + 'px „' + text.slice(0, 24) + '“']);
    const fg = parse(s.color); const bg = bgOf(el);
    if (fg && bg && fg.a > 0.5) {
      const L1 = lum(fg.rgb), L2 = lum(bg); const cr = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
      const large = fs >= 24 || (fs >= 18.66 && +s.fontWeight >= 700);
      if (cr < (large ? 3 : 4.5)) res.push(['contrast', key(el), cr.toFixed(2) + ':1 „' + text.slice(0, 24) + '“']);
    }
  }
  document.querySelectorAll('body *').forEach((el) => {
    if (!vis(el) || el.closest('svg')) return; const s = getComputedStyle(el);
    if (/gradient/.test(s.backgroundImage)) res.push(['surface', key(el), 'Verlauf']);
    if (/blur/.test(s.backdropFilter || '') && !el.closest('dialog')) res.push(['surface', key(el), 'Milchglas']);
  });
  document.querySelectorAll('button, a[href], input, select, textarea').forEach((el) => {
    if (!vis(el) || el.type === 'hidden') return;
    const lab = el.id && document.querySelector('label[for="' + el.id + '"]');
    const name = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.value || '').trim();
    if (/INPUT|SELECT|TEXTAREA/.test(el.tagName) && !/submit|button/.test(el.type) && !lab && !el.closest('label') && !el.getAttribute('aria-label')) res.push(['a11y', key(el), 'Eingabefeld ohne Label']);
    else if (!name && !lab) res.push(['a11y', key(el), 'Bedienelement ohne Namen']);
  });
  const h1 = [...document.querySelectorAll('h1')].filter(vis).length; if (h1 !== 1) res.push(['a11y', ['h1'], h1 + ' sichtbare h1']);
  document.querySelectorAll('img:not([alt])').forEach((el) => res.push(['a11y', key(el), 'Bild ohne alt']));
  if (document.documentElement.scrollWidth > innerWidth + 1) res.push(['layout', ['html'], 'Seite scrollt waagerecht (' + document.documentElement.scrollWidth + ' > ' + innerWidth + ')']);
  // XSS: eingeschleuste Elemente
  if (window.__xss) res.push(['xss', ['window'], 'eingeschleustes Skript wurde ausgeführt']);
  document.querySelectorAll('img[src="x"], svg[onload], [onerror]').forEach((el) => res.push(['xss', key(el), 'eingeschleustes Element im DOM']));
  return res;
}

(async () => {
  const server = await startServer();
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  const browser = await chromium.launch();
  const found = new Map();
  const note = (rule, keys, where, msg) => {
    if (keys.some((k) => ALLOW[rule + ' ' + k])) return;
    const id = rule + ' ' + keys[0] + ' ' + msg.replace(/[\d.]+(:1|px)/, '#');
    if (!found.has(id)) found.set(id, { rule, sel: keys[0], msg, where: [] });
    found.get(id).where.push(where);
  };
  const runs = [];
  for (const theme of ['light', 'dark']) for (const w of WIDTHS) runs.push({ theme, w, lang: 'de' });
  runs.push({ theme: 'light', w: 1440, lang: 'en' });
  let pagesChecked = 0;
  const check = async (page, where) => {
    await page.waitForTimeout(150);
    for (const [rule, keys, msg] of await page.evaluate(audit)) note(rule, keys, where, msg);
    pagesChecked++;
  };
  for (const { theme, w, lang } of runs) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 } });
    await ctx.addInitScript(([t, l]) => { try { localStorage.setItem('theme', t); localStorage.setItem('lang', l); } catch (e) { /* egal */ } }, [theme, lang]);
    const page = await ctx.newPage();
    const tag = `${theme} ${w}${lang === 'en' ? ' en' : ''}`;
    page.on('pageerror', (e) => note('js', ['window'], tag, e.message));
    page.on('dialog', (d) => { note('xss', ['dialog'], tag, 'Dialog geöffnet: ' + d.message()); d.dismiss(); });
    // Start: leere Seite mit Eingabe
    await page.goto(base, { waitUntil: 'networkidle' });
    await page.waitForSelector('#composer', { timeout: 8000 }).catch(() => note('js', ['main'], tag, 'Startseite wurde nicht gezeichnet'));
    await check(page, 'Start ' + tag);
    // Prüfen: Treffer aus den (bösartig präparierten) Testdaten, Eingabe selbst ebenfalls bösartig
    await page.fill('#text', 'Bestellvorschlag Feiertage Wareneingang Teillieferungen ' + EVIL);
    await page.press('#text', 'Enter');
    await page.waitForSelector('[id^=h-verdict]', { timeout: 8000 }).catch(() => note('js', ['main'], tag, 'Ergebnis wurde nicht gezeichnet'));
    await page.waitForTimeout(1200);
    if (!(await page.locator('.hit').count())) note('js', ['.hit'], tag, 'keine Treffer gezeichnet');
    await check(page, 'Prüfen ' + tag);
    // Treffer im Detailbereich
    await page.click('.hit-main');
    await page.waitForSelector('#insp:not([hidden]) #insp-title', { timeout: 8000 }).catch(() => note('js', ['#insp'], tag, 'Detailbereich wurde nicht geöffnet'));
    await page.waitForTimeout(700);
    await check(page, 'Treffer ' + tag);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#insp-title', { state: 'detached', timeout: 8000 }).catch(() => note('js', ['#insp'], tag, 'Escape schließt den Detailbereich nicht'));
    // Wunsch: erst prüfen, dann per Knopf in derselben Antwort zum Wunsch machen (Stream, Entwurf, Vorbilder)
    await page.fill('#text', 'Im Wareneingang sollen Teillieferungen einer Palette erfasst werden können, damit offene Restmengen sichtbar bleiben ' + EVIL +
      '. Außerdem soll das Palettenetikett beim Wareneingang gescannt werden. Die offene Restmenge soll beim Lieferanten angefragt werden.');
    await page.click('#composer button[type=submit]');
    await page.waitForFunction(() => document.querySelectorAll('[data-as-wish]').length && !document.querySelector('.turn:last-child .think'), null, { timeout: 8000 }).catch(() => note('js', ['[data-as-wish]'], tag, 'Knopf „Wunsch“ fehlt'));
    await page.locator('.turn:last-child .verdict [data-as-wish]').click();
    // Fehlen Angaben, fragt die App zuerst nach: Antwort über das Eingabefeld
    await page.waitForSelector('[data-draft], .clarify-q', { timeout: 8000 }).catch(() => note('js', ['.clarify'], tag, 'weder Rückfragen noch Entwurf'));
    if (await page.$('.clarify-q')) {
      await check(page, 'Rückfragen ' + tag);
      await page.fill('#text', 'Damit die Filiale offene Restmengen nachbestellen kann. Heute wird erst bei vollständiger Lieferung gebucht. ' + EVIL);
      await page.press('#text', 'Enter');
    }
    await page.waitForSelector('[data-draft]', { timeout: 8000 }).catch(() => note('js', ['[data-draft]'], tag, 'Entwurf wurde nicht gezeichnet'));
    await page.waitForTimeout(1200);
    // Breit öffnet sich der Entwurf von selbst, schmal per Klick
    if (!(await page.$('#insp .rich'))) await page.click('[data-draft]');
    await page.waitForSelector('#insp .rich', { timeout: 8000 }).catch(() => note('js', ['.rich'], tag, 'Entwurf öffnet sich nicht'));
    await page.waitForTimeout(700);
    await check(page, 'Wunsch ' + tag);
    await page.click('#insp [data-insp-close]');
    await page.waitForSelector('#insp-title', { state: 'detached', timeout: 8000 }).catch(() => note('js', ['#insp'], tag, 'Schließen-Knopf schließt den Detailbereich nicht'));
    // Was ist wirklich neu? Punkte mit Beleg, neue Punkte markiert
    const pts = await page.evaluate(() => { const last = [...document.querySelectorAll('.pts')].pop(); return last ? { n: last.querySelectorAll('.pt').length, fresh: last.querySelectorAll('.pt.is-new').length, marks: last.querySelectorAll('.pt-quote mark').length, bar: last.querySelectorAll('.pt-bar').length } : null; });
    if (!pts || pts.n < 3 || !pts.fresh || !pts.marks) note('js', ['.pts'], tag, 'Punkte fehlen oder ohne Beleg: ' + JSON.stringify(pts));
    // Beleg eines Punkts öffnet die Quelle
    await page.locator('.pts button.pt-ref').last().click();
    await page.waitForSelector('#insp:not([hidden]) #insp-title', { timeout: 8000 }).catch(() => note('js', ['.pt-ref'], tag, 'Beleg öffnet die Quelle nicht'));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#insp-title', { state: 'detached', timeout: 8000 }).catch(() => note('js', ['#insp'], tag, 'Escape schließt die Quelle aus dem Beleg nicht'));
    // Zu kurze Eingabe: Hinweis unter dem Feld, keine Anfrage
    await page.fill('#text', 'kurz');
    await page.click('#composer button[type=submit]');
    await page.waitForSelector('#hint.err', { timeout: 8000 }).catch(() => note('js', ['#hint'], tag, 'Hinweis bei zu kurzer Eingabe fehlt'));
    await check(page, 'Fehler ' + tag);
    // Daten
    await page.goto(base + '#/daten', { waitUntil: 'networkidle' });
    await page.waitForSelector('#h-advice', { timeout: 8000 }).catch(() => note('js', ['main'], tag, 'Datenseite wurde nicht gezeichnet'));
    await page.waitForTimeout(900);
    await check(page, 'Daten ' + tag);
    // Tastatur: Umschalter und Knöpfe sind mit Tab erreichbar und zeigen einen Fokusring
    if (w === 1440 && theme === 'light' && lang === 'de') {
      await page.goto(base, { waitUntil: 'networkidle' });
      await page.waitForSelector('#composer');
      const seen = new Set();
      for (let i = 0; i < 14; i++) {
        await page.keyboard.press('Tab');
        seen.add(await page.evaluate(() => { const a = document.activeElement; const s = getComputedStyle(a); const lab = a.closest('label');
          const ring = s.outlineStyle !== 'none' || (lab && [...lab.querySelectorAll('span'), lab].some((x) => getComputedStyle(x).outlineStyle !== 'none'));
          return (a.name || a.id || a.className || a.tagName) + (ring ? '' : ' OHNE-RING'); }));
      }
      for (const need of ['text', 'quelle']) if (![...seen].some((x) => x.startsWith(need))) note('a11y', ['tab'], tag, 'mit Tab nicht erreichbar: ' + need);
      [...seen].filter((x) => / OHNE-RING$/.test(x)).forEach((x) => note('a11y', ['focus'], tag, 'kein Fokusring: ' + x));
    }
    await ctx.close();
  }
  await browser.close();
  server.close();
  const list = [...found.values()];
  console.log(`${pagesChecked} Seitenansichten geprüft (Start, Prüfen, Treffer, Wunsch, Fehler, Daten; hell/dunkel, ${WIDTHS.join('/')} px, Englisch)`);
  if (!list.length) { console.log('Keine Befunde'); return; }
  for (const f of list) console.log(`${f.rule.padEnd(8)} ${f.sel} ${f.msg}  [${f.where.slice(0, 3).join(', ')}${f.where.length > 3 ? ' …' : ''}]`);
  process.exitCode = 1;
})();
