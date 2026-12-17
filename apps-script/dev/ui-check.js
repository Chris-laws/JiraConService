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
  // Nachbau der fremden Maske (Mockup vom 07.12.2026): die Landesflagge ist Teil des nachgebauten Systems, kein Schmuck.
  'surface i.adf-flag': 'Flagge im Masken-Nachbau',
};

function startServer() {
  const rt = createRuntime({ scriptProperties: { DATA_SOURCE: 'mock' } });
  // Bösartige Inhalte in alle Quellen, die die Oberfläche zeigt
  const d = rt.MOCK_DATA;
  d.issues.slice(0, 12).forEach((i) => { i.summary = 'Titel ' + EVIL; i.description = 'Text ' + EVIL; });
  d.pages.slice(0, 3).forEach((p) => { p.title = 'Seite ' + EVIL; p.body = 'Bestellvorschlag ' + EVIL; });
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
    if ((await page.locator('#top [data-lang], header [data-lang], [data-lang]').count()) !== 2) note('js', ['[data-lang]'], tag, 'Umschalter Deutsch/Englisch fehlt in der Kopfzeile');
    if (await page.locator('.top-note').count()) note('js', ['.top-note'], tag, '„Beispieldaten“ steht wieder in der Kopfzeile');
    if (!(await page.locator('.side-foot a[href="#/einstellungen"]').count())) note('js', ['.side-foot'], tag, 'Einstellungen fehlen unten links');
    // Freier Chat: die erste Nachricht ohne @suche geht an Gemini, keine Suche; schlägt Gemini eine Suche vor, gibt es den Knopf dafür
    await page.route('**/api', (route) => {
      const args = JSON.parse(route.request().postData() || '[]');
      if (args[1] !== '/abgleich/folge') return route.continue();
      const q = args[2].frage[0];
      const json = /Kasse/.test(q) ? { neu: false, art: 'suche', antwort: 'Dafür schaue ich in Jira und Confluence nach.', vorschlag: 'Kasse Pfandbon Kamera', belege: [] }
        : { neu: false, art: 'frei', antwort: 'Mir geht es gut, danke! ' + EVIL, belege: [] };
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: JSON.stringify({ json, status: 200 }) }) });
    });
    await page.fill('#text', 'hi wie gehts dir');
    await page.click('#composer button[type=submit]');
    await page.waitForSelector('.turn.is-chat .fu-a', { timeout: 8000 }).catch(() => note('js', ['.is-chat'], tag, 'Erste Nachricht wird nicht als Chat beantwortet'));
    if (await page.locator('[id^=h-verdict]').count()) note('js', ['.is-chat'], tag, 'Plaudern hat eine Suche gestartet');
    await page.fill('#text', 'Gibt es schon etwas zur Kasse mit Pfandbons?');
    await page.click('#composer button[type=submit]');
    await page.waitForSelector('[data-fu-search]', { timeout: 8000 }).catch(() => note('js', ['[data-fu-search]'], tag, 'Knopf „Als Suche starten“ fehlt'));
    if ((await page.locator('.turn.is-chat').count()) !== 1) note('js', ['.is-chat'], tag, 'Chat-Nachrichten landen nicht im selben Gespräch');
    await check(page, 'Chat ' + tag);
    await page.unroute('**/api');
    await page.click('[data-new]');
    await page.waitForFunction(() => !document.querySelector('.turn'), null, { timeout: 8000 }).catch(() => note('js', ['[data-new]'], tag, '„Neue Anfrage“ leert das Gespräch nicht'));
    // Prüfen: Treffer aus den (bösartig präparierten) Testdaten, Eingabe selbst ebenfalls bösartig
    await page.fill('#text', '@suche Bestellvorschlag Feiertage Wareneingang Teillieferungen ' + EVIL);
    await page.press('#text', 'Enter');
    await page.waitForSelector('[id^=h-verdict]', { timeout: 8000 }).catch(() => note('js', ['main'], tag, 'Ergebnis wurde nicht gezeichnet'));
    await page.waitForTimeout(1200);
    if (!(await page.locator('#main button.tline[data-station]').count())) note('js', ['.tline'], tag, 'keine Technikzeile gezeichnet');
    if (!(await page.locator('#main .wcover .cv tr, #main .wcover .cv [role=row]').count())) note('js', ['.wcover'], tag, 'keine Abdeckungstabelle gezeichnet');
    await check(page, 'Prüfen ' + tag);
    // Quelle in der Abdeckungstabelle öffnet ihren Detailbereich
    const src = page.locator('#main .wcover button.pt-ref').first();
    if (await src.count()) await src.click(); else note('js', ['.wcover'], tag, 'Tabelle ohne Quelle zum Öffnen');
    await page.waitForSelector('#insp:not([hidden]) #insp-title', { timeout: 8000 }).catch(() => note('js', ['#insp'], tag, 'Detailbereich wurde nicht geöffnet'));
    await page.waitForTimeout(700);
    await check(page, 'Treffer ' + tag);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#insp-title', { state: 'detached', timeout: 8000 }).catch(() => note('js', ['#insp'], tag, 'Escape schließt den Detailbereich nicht'));
    // Folgefrage zum Ergebnis: geht an /abgleich/folge (hier mit fester Antwort), keine neue Suche, Beleg sichtbar
    await page.route('**/api', (route) => {
      const args = JSON.parse(route.request().postData() || '[]');
      if (args[1] !== '/abgleich/folge') return route.continue();
      const tk = JSON.parse(args[2].tickets[0])[0] || { id: 'X-1', source: 'jira' };
      const json = { neu: false, antwort: 'Das steht in ' + tk.id + '. ' + EVIL, belege: [{ id: tk.id, source: tk.source, url: 'javascript:alert(1)', title: EVIL, quote: '<p>Zitat<br>zweite&nbsp;Zeile &amp; mehr</p>h3. Titel ' + EVIL }] };
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: JSON.stringify({ json, status: 200 }) }) });
    });
    const turns0 = await page.locator('.turn').count();
    await page.fill('#text', 'Zu welchem Epic gehört das?');
    await page.click('#composer button[type=submit]');
    await page.waitForSelector('.fu .fu-proof blockquote', { timeout: 8000 }).catch(() => note('js', ['.fu'], tag, 'Folgefrage ohne Antwort mit Beleg'));
    if ((await page.locator('.turn').count()) !== turns0) note('js', ['.fu'], tag, 'Folgefrage hat eine neue Suche gestartet');
    if (await page.locator('.fu a[href^="javascript"]').count()) note('js', ['.fu-proof'], tag, 'unsicherer Link im Beleg');
    const bq = await page.locator('.fu-proof blockquote').first().innerText().catch(() => '');
    if (/<br|<p>|&nbsp;|&amp;|h3\./.test(bq) || !/zweite Zeile & mehr/.test(bq)) note('js', ['.fu-proof'], tag, 'Zitat zeigt HTML- oder Wiki-Reste: ' + bq.slice(0, 80));
    // „@suche …“ startet nach einem Ergebnis eine neue Suche, die unter das Gespräch kommt
    await page.fill('#text', '@Suche Bestellvorschlag Feiertage Wareneingang Teillieferungen');
    await page.click('#composer button[type=submit]');
    await page.waitForFunction((n) => document.querySelectorAll('.turn').length === n + 1 && !document.querySelector('.think'), turns0, { timeout: 8000 })
      .catch(() => note('js', ['@suche'], tag, '„@suche“ startet keine neue Suche'));
    const lastQ = await page.locator('.turn > .q .q-bubble').last().innerText().catch(() => '');
    if (/@suche/i.test(lastQ)) note('js', ['@suche'], tag, 'Markierung steht noch in der Anfrage');
    await check(page, 'Folgefrage ' + tag);
    await page.unroute('**/api');
    // Aufteilung nach Stream: zwei neue Teile in verschiedenen Streams, Vorschlag im Chat, ein Teil-Ticket einzeln prüfen
    await page.fill('#text', '@suche Der Bestellvorschlag soll Wetterdaten je Region nutzen. Im Wareneingang sollen Rollcontainer beim Abladen per Scan gezählt werden. ' + EVIL);
    await page.click('#composer button[type=submit]');
    await page.waitForSelector('#main .split-plan [data-split]', { timeout: 8000 }).catch(() => note('js', ['.split-plan'], tag, 'kein Vorschlag zur Aufteilung'));
    await page.waitForTimeout(900);
    await check(page, 'Aufteilung ' + tag);
    if (w === 1440 && theme === 'light' && lang !== 'en' && process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/aufteilung-1440.png', fullPage: false });
    if (w === 375 && theme === 'dark' && lang !== 'en' && process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/aufteilung-375-dunkel.png', fullPage: false });
    const turnsBefore = await page.locator('.turn').count();
    await page.locator('#main [data-split]').first().click();
    // Das Teil-Ticket wird als eigener Beitrag unter das Gespräch gehängt; der Vorschlag darüber bleibt stehen
    await page.waitForFunction((n) => { const ts = document.querySelectorAll('.turn'); const last = ts[ts.length - 1]; return ts.length === n + 1 && last.querySelector('[id^=h-verdict]') && !last.querySelector('.split-plan') && !document.querySelector('.think'); }, turnsBefore, { timeout: 8000 })
      .catch(() => note('js', ['[data-split]'], tag, 'Teil-Ticket startet keine eigene Prüfung'));
    // Wunsch: erst prüfen, dann per Knopf in derselben Antwort zum Wunsch machen (Stream, Entwurf, Vorbilder)
    await page.fill('#text', '@suche Im Wareneingang sollen Teillieferungen einer Palette erfasst werden können, damit offene Restmengen sichtbar bleiben ' + EVIL +
      '. Außerdem soll das Palettenetikett beim Wareneingang gescannt werden. Die offene Restmenge soll beim Lieferanten angefragt werden.');
    await page.click('#composer button[type=submit]');
    await page.waitForFunction(() => document.querySelectorAll('[data-as-wish]').length && !document.querySelector('.turn:last-child .think'), null, { timeout: 8000 }).catch(() => note('js', ['[data-as-wish]'], tag, 'Knopf „Wunsch“ fehlt'));
    await page.waitForTimeout(1200);
    await check(page, 'Wissen ' + tag);
    // Was ist wirklich neu? Station „Antworten“: Teilpunkte mit Beleg, neue Punkte markiert
    await page.click('#main [data-station="5"]');
    await page.waitForSelector('#insp:not([hidden]) .tps', { timeout: 8000 }).catch(() => note('js', ['.tps'], tag, 'Antworten zeigt keine Teilpunkte'));
    await page.evaluate(() => document.querySelectorAll('#insp .pt-proof').forEach((d) => { d.open = true; }));
    const pts = await page.evaluate(() => { const last = [...document.querySelectorAll('.tps')].pop(); return last ? { n: last.querySelectorAll('.tp').length, fresh: last.querySelectorAll('.tp.is-new').length, marks: last.querySelectorAll('.pt-quote mark').length } : null; });
    if (!pts || pts.n < 3 || !pts.fresh || !pts.marks) note('js', ['.pts'], tag, 'Punkte fehlen oder ohne Beleg: ' + JSON.stringify(pts));
    // Beleg eines Punkts öffnet die Quelle
    await page.locator('.tps button.pt-ref').last().click();
    await page.waitForSelector('#insp:not([hidden]) #insp-title', { timeout: 8000 }).catch(() => note('js', ['.pt-ref'], tag, 'Beleg öffnet die Quelle nicht'));
    await page.keyboard.press('Escape');
    await page.waitForSelector('#insp-title', { state: 'detached', timeout: 8000 }).catch(() => note('js', ['#insp'], tag, 'Escape schließt die Quelle aus dem Beleg nicht'));
    // Schritt 2: der Knopf führt auf die Seite „Anforderungen formulieren“
    await page.locator('#main [data-as-wish]').last().click();
    // Ticket-Werkstatt: Gespräch links, Ticket als Maske; der Trichter fragt, die Antwort landet im Feld
    await page.waitForSelector('.ws-chat', { timeout: 8000 }).catch(() => note('js', ['.ws-chat'], tag, 'Werkstatt wurde nicht gezeichnet'));
    await page.waitForTimeout(900);
    if (!/#\/anforderung/.test(page.url())) note('js', ['#/anforderung'], tag, 'Anforderung steht nicht auf ihrer Seite');
    await check(page, 'Werkstatt ' + tag);
    if (await page.locator('.is-crit').count()) note('js', ['.is-crit'], tag, 'Akzeptanzkriterien gehören erst auf die Seite Test');
    if ((await page.locator('.ws-dl .ws-row [data-ws-copy]').count()) < 11) note('js', ['.ws-dl'], tag, 'Detailfelder wie in Jira fehlen oder ohne eigenen Kopierknopf');
    if (!(await page.locator('[data-ws-copy="title"]').count()) || !(await page.locator('[data-ws-copy="desc"]').count())) note('js', ['[data-ws-copy]'], tag, 'Zusammenfassung und Beschreibung nicht getrennt kopierbar');
    const asked = await page.locator('.ws-field.is-asked').count();
    if (!asked) note('js', ['.ws-field.is-asked'], tag, 'kein Feld ist als gefragt markiert');
    await page.fill('#text', 'Heute wird erst bei vollständiger Lieferung gebucht. ' + EVIL);
    await page.press('#text', 'Enter');
    await page.waitForFunction(() => document.querySelectorAll('.ws-ai').length >= 2 && !document.querySelector('.ws-chat .think'), null, { timeout: 8000 })
      .catch(() => note('js', ['.ws-ai'], tag, 'Werkstatt antwortet nicht'));
    await page.waitForTimeout(600);
    await check(page, 'Werkstatt Antwort ' + tag);
    // Weiter zu Test: Kriterien entstehen erst jetzt, die Spur steht auf der Seite Test
    await page.locator('[data-ws-test]').first().click();
    await page.waitForSelector('[data-play-test]', { timeout: 8000 }).catch(() => note('js', ['[data-view]'], tag, 'Test-Seite wurde nicht gezeichnet'));
    await page.waitForTimeout(900);
    const spur = await page.evaluate(() => ({ k: document.querySelectorAll('.tr-n').length, t: document.querySelectorAll('[data-test]').length, hash: location.hash }));
    if (spur.hash !== '#/test' || spur.k < 3 || !spur.t) note('js', ['.tr-grid'], tag, 'Spur unvollständig: ' + JSON.stringify(spur));
    await check(page, 'Spur ' + tag);
    // Nachbau der Maske: ein Test wird durchgeklickt und gilt danach als durchgeklickt
    await page.click('[data-play-test]');
    await page.waitForSelector('.tr-ok', { timeout: 15000 }).catch(() => note('js', ['.adf'], tag, 'Test im Nachbau läuft nicht durch'));
    await page.waitForTimeout(600);
    await check(page, 'Maske ' + tag);
    if (await page.locator('[data-view="karte"]').count()) note('js', ['[data-view]'], tag, 'Wissenskarte doppelt unter Test');
    for (const [v, sel, name] of [['leit', '#leit', 'Leitlinie']]) {
      await page.click('[data-view="' + v + '"]');
      await page.waitForSelector('#main ' + sel, { timeout: 8000 }).catch(() => note('js', [sel], tag, name + ' wurde nicht gezeichnet'));
      await page.waitForTimeout(500);
      await check(page, name + ' ' + tag);
    }
    await page.evaluate(() => { location.hash = '#/abgleich'; });
    await page.waitForSelector('#text', { timeout: 8000 }).catch(() => note('js', ['#text'], tag, 'Rückweg zu „Wissen finden“ fehlt'));
    await page.waitForTimeout(600);
    // Zu kurze Eingabe: Hinweis unter dem Feld, keine Anfrage
    await page.fill('#text', '@suche kurz');
    await page.click('#composer button[type=submit]');
    await page.waitForSelector('#hint.err', { timeout: 8000 }).catch(() => note('js', ['#hint'], tag, 'Hinweis bei zu kurzer Eingabe fehlt'));
    await check(page, 'Fehler ' + tag);
    // Daten
    await page.goto(base + '#/einstellungen', { waitUntil: 'networkidle' });
    await page.waitForSelector('.set-list [data-lang]', { timeout: 8000 }).catch(() => note('js', ['.set-list'], tag, 'Einstellungen wurden nicht gezeichnet'));
    await check(page, 'Einstellungen ' + tag);
    await page.goto(base + '#/daten', { waitUntil: 'networkidle' });
    await page.waitForSelector('#h-advice', { timeout: 8000 }).catch(() => note('js', ['main'], tag, 'Datenseite wurde nicht gezeichnet'));
    await page.waitForTimeout(900);
    await check(page, 'Daten ' + tag);
    // Tastatur: Umschalter und Knöpfe sind mit Tab erreichbar und zeigen einen Fokusring
    if (w === 1440 && theme === 'light' && lang === 'de') {
      await page.goto(base, { waitUntil: 'networkidle' });
      await page.waitForSelector('#composer');
      const seen = new Set();
      for (let i = 0; i < 24; i++) { // der Verlauf in der Seitenleiste hat inzwischen mehr Einträge
        await page.keyboard.press('Tab');
        seen.add(await page.evaluate(() => { const a = document.activeElement; const s = getComputedStyle(a); const lab = a.closest('label');
          const ring = s.outlineStyle !== 'none' || (lab && [...lab.querySelectorAll('span'), lab].some((x) => getComputedStyle(x).outlineStyle !== 'none'));
          return (a.name || a.id || a.className || a.tagName) + (ring ? '' : ' OHNE-RING'); }));
      }
      for (const need of ['text', 'quelle']) if (![...seen].some((x) => x.startsWith(need))) note('a11y', ['tab'], tag, 'mit Tab nicht erreichbar: ' + need);
      [...seen].filter((x) => / OHNE-RING$/.test(x) && !/^BODY /.test(x)).forEach((x) => note('a11y', ['focus'], tag, 'kein Fokusring: ' + x));
    }
    await ctx.close();
  }
  await browser.close();
  server.close();
  const list = [...found.values()];
  console.log(`${pagesChecked} Seitenansichten geprüft (Start, Prüfen, Treffer, Station, Wissen, Anforderung, Spur, Maske, Leitlinie, Fehler, Daten; hell/dunkel, ${WIDTHS.join('/')} px, Englisch)`);
  if (!list.length) { console.log('Keine Befunde'); return; }
  for (const f of list) console.log(`${f.rule.padEnd(8)} ${f.sel} ${f.msg}  [${f.where.slice(0, 3).join(', ')}${f.where.length > 3 ? ' …' : ''}]`);
  process.exitCode = 1;
})();
