// Prüfsatz mit echten Daten (Pruefsatz.gs): Tabelle anlegen, App prüft in Etappen, Auswertung nur mit Zahlen.
'use strict';
const assert = require('assert');
const { rankWorld } = require('./test-ov');

/** Nachbildung einer Google-Tabelle (ein Blatt) für SpreadsheetApp. */
function fakeSheet(init, book) {
  const cells = init || [];
  const sh = {
    cells, url: 'https://docs.example/pruefsatz', name: 'Prüfsatz automatisch',
    getLastRow: () => cells.length,
    getName: () => sh.name, setName: (n) => { sh.name = n; return sh; },
    clear: () => { cells.length = 0; },
    setFrozenRows: () => {},
    getParent: () => ({ getUrl: () => sh.url, getSheets: () => book.sheets }),
    copies: [],
    copyTo: () => { const copy = fakeSheet(JSON.parse(JSON.stringify(cells)), book); copy.name = ''; sh.copies.push(copy); book.sheets.push(copy); return copy; },
    getRange: (r, c, nr, nc) => ({
      setValues: (vals) => { vals.forEach((row, i) => { const at = r - 1 + i; while (cells.length <= at) cells.push([]); row.forEach((v, j) => { cells[at][c - 1 + j] = v; }); }); return { setFontWeight: () => {} }; },
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (cells[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })),
      clearContent: () => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (cells[r - 1 + i]) cells[r - 1 + i][c - 1 + j] = ''; },
      setDataValidation: () => {},
    }),
  };
  if (!book) { book = { sheets: [] }; }
  if (!book.sheets.includes(sh)) book.sheets.push(sh);
  return sh;
}

function psWorld() {
  const w = rankWorld(), rt = w.rt, sh = fakeSheet();
  let exists = false;
  rt.DriveStore.prototype.sheet_ = function (name, create) { if (!exists && !create) return null; exists = true; return { getSheets: () => [sh] }; };
  const chain = { requireValueInList: () => chain, setAllowInvalid: () => chain, build: () => ({}) };
  rt.SpreadsheetApp = { newDataValidation: () => chain, flush: () => {} };
  rt.PS_WORKERS_ = 1; // Ablauf eines Strangs; parallel: eigener Test
  return { w, rt, sh };
}

module.exports = function (test) {
  test('Prüfsatz: Tabelle aus echten Links; Duplikat-Paar fragt mit dem neueren Ticket (ausgeblendet), Wahrheit vorgetragen; Neu-Fälle ohne Links', () => {
    const { w, rt, sh } = psWorld();
    const r = rt.pruefsatzAnlegen();
    assert.ok(r.created && r.pairs > 0 && r.neu > 0, JSON.stringify(r));
    const C = rt.PS_C_, rows = sh.cells.slice(1), meta = rt.buildContainer().store.meta().docs.jira;
    assert.deepStrictEqual(JSON.parse(JSON.stringify(sh.cells[0])), JSON.parse(JSON.stringify(rt.PS_COLS_)));
    rows.filter((x) => x[C.Art] === 'Jira-Duplikat').forEach((x) => {
      const asked = x[C.Ausgeblendet];
      assert.strictEqual(x[C['Richtiges Urteil']], 'gibt es schon');
      x[C['Richtiges Ticket']].split(', ').forEach((gold) => {
        assert.ok(rt.evalKeyNo_(asked) >= rt.evalKeyNo_(gold), 'gefragt wird mit dem neueren');
        assert.ok((meta[asked].dl || []).indexOf(gold) >= 0 || (meta[gold].dl || []).indexOf(asked) >= 0, 'echter Duplikat-Link');
      });
      assert.ok(!/\b[A-Z]{2,}-\d+\b/.test(x[C.Wunsch]), 'keine Ticketnummer im Wunsch');
    });
    const asked = rows.filter((x) => x[C.Art] === 'Jira-Duplikat').map((x) => x[C.Ausgeblendet]);
    assert.strictEqual(new Set(asked).size, asked.length, 'ein Fall je neuerem Ticket');
    rows.filter((x) => x[C.Art] === 'Ticket als neuer Wunsch').forEach((x) => {
      const k = x[C.Ausgeblendet];
      assert.strictEqual(x[C['Richtiges Urteil']], '', 'Wahrheit tragen Menschen ein');
      assert.ok(!(meta[k].dl || []).length && !(meta[k].rl || []).length, 'ohne Links');
    });
    // zweiter Aufruf ändert nichts (Wahrheit von Hand bleibt)
    sh.cells[1][C.Notiz] = 'von Hand';
    assert.strictEqual(rt.pruefsatzAnlegen().created, false);
    assert.strictEqual(sh.cells[1][C.Notiz], 'von Hand');
    void w;
  });

  test('Prüfsatz automatisch: baut sich selbst (Wahrheit aus den Tickets, Train/Test je Ticket), prüft und wertet am Ende selbst aus', () => {
    const { rt, sh } = psWorld();
    const C = rt.PS_C_, logs = [];
    const realLog = rt.Logger.log; rt.Logger.log = (x) => { logs.push(String(x)); };
    const parts = [{ text: 'Der Bestellvorschlag soll je Filiale gesperrt werden können', fields: { object: 'Bestellvorschlag' }, verdict: 'identisch', ref: { id: 'jira:ADFCR-1' } },
      { text: 'Dies gilt für alle Länder', fields: { object: '' }, verdict: 'teilweise', ref: { id: 'jira:ADFCR-999' } },
      { text: 'Neue Auswertung', fields: { object: 'Auswertung' }, verdict: 'kein_treffer', ref: null }];
    rt.ragAnalyse_ = (c, text, modus, opts) => ({ verdict: { state: opts.exclude.length ? 'neu' : 'abgedeckt', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: parts } });
    // Aufteilen je Fall: Bezugsteil ohne Gegenstand, Treffer im richtigen und in einem fremden Ticket, nur Zahlen
    assert.strictEqual(rt.psParts_(parts, 'ADFCR-1, ADFCR-2'), 't=3 r=1 rh=1 g=1 o=1 k=1 iu=0 ii=0 ig=0 ia=0');
    assert.strictEqual(rt.psParts_(parts, ''), 't=3 r=1 rh=1 g=0 o=2 k=1 iu=0 ii=0 ig=0 ia=0');
    assert.strictEqual(JSON.stringify(rt.psPartsRead_('t=3 r=1 rh=1 g=0 o=2 k=1')), JSON.stringify({ t: 3, r: 1, rh: 1, g: 0, o: 2, k: 1 }));
    assert.strictEqual(rt.psPartsRead_(''), null);
    const r = rt.pruefsatzAutomatisch();
    rt.Logger.log = realLog;
    const rows = sh.cells.slice(1), arts = new Set(rows.map((x) => x[C.Art]));
    ['Jira-Duplikat', 'Ticket wie es ist', 'Ticket plus Zusatz', 'Ticket als neuer Wunsch'].forEach((a) => assert.ok(arts.has(a), a + ' fehlt: ' + [...arts].join(', ')));
    rows.forEach((x) => {
      assert.ok(['gibt es schon', 'teilweise', 'neu'].includes(x[C['Richtiges Urteil']]), 'Wahrheit automatisch: ' + x[C.Art]);
      assert.ok(['Train', 'Test'].includes(x[C.Notiz]), 'Hälfte');
      assert.ok(!/\b[A-Z]{2,}-\d+\b/.test(x[C.Wunsch]), 'keine Ticketnummer im Wunsch');
    });
    const by = (a) => rows.filter((x) => x[C.Art] === a);
    by('Ticket plus Zusatz').forEach((x) => { assert.strictEqual(x[C['Richtiges Urteil']], 'teilweise'); assert.ok(rt.EVAL_MUTATIONS_REAL_.some((m) => x[C.Wunsch].endsWith(m))); assert.strictEqual(x[C.Ausgeblendet], ''); });
    assert.ok(!arts.has('Zwei Tickets'), 'keine aneinandergeklebten Tickets (Chris 11.12.)');
    rows.forEach((x) => { assert.ok(/^t=3 r=1 rh=1 g=[01] o=[12] k=1 iu=0 ii=0 ig=0 ia=0$/.test(x[C['App-Teile']]), 'App-Teile: ' + x[C['App-Teile']]); assert.ok(x[C.Wunsch].split(/\n\n/).length < 40); });
    by('Ticket wie es ist').forEach((x) => { assert.strictEqual(x[C['Richtiges Urteil']], 'gibt es schon'); assert.strictEqual(x[C.Ausgeblendet], ''); });
    by('Ticket als neuer Wunsch').forEach((x) => { assert.strictEqual(x[C['Richtiges Urteil']], 'neu'); assert.ok(x[C.Ausgeblendet]); });
    // dasselbe Ticket nie in beiden Hälften
    const half = {};
    rows.forEach((x) => [x[C.Ausgeblendet], x[C['Richtiges Ticket']]].join(',').split(/[\s,]+/).filter(Boolean).forEach((k) => {
      if (x[C.Art] === 'Jira-Duplikat') return; // Hälfte nach dem älteren Ticket
      assert.ok(!half[k] || half[k] === x[C.Notiz], 'Ticket ' + k + ' in beiden Hälften'); half[k] = x[C.Notiz];
    }));
    assert.ok(rows.some((x) => x[C.Notiz] === 'Train') && rows.some((x) => x[C.Notiz] === 'Test'));
    // gleiche Fälle bei gleichem Bestand
    const first = JSON.stringify(rows.map((x) => x.slice(0, C['App-Urteil'])));
    assert.strictEqual(r.open, 0, JSON.stringify(r));
    assert.ok(logs.some((l) => /Prüfsatz-Auswertung „Prüfsatz automatisch“/.test(l) && /Train \(zum Verbessern\)/.test(l) && /Test \(nur zur Bestätigung\)/.test(l) && /fälschlich „gibt es schon“/.test(l)), logs.join('\n').slice(0, 600));
    assert.ok(!logs.some((l) => /Prüfsatz-Auswertung/.test(l) && /\b[A-Z]{2,}-\d+\b/.test(l)), 'Bericht ohne Ticketnummern');
    assert.ok(logs.some((l) => /Aufteilen in Teilanforderungen/.test(l) && /Schnipsel-Treffer/.test(l) && /ohne eigenen Gegenstand/.test(l) && /obwohl der Wunsch neu ist/.test(l)), 'Aufteilen im Bericht');
    rt.pruefsatzAutomatisch();
    assert.strictEqual(JSON.stringify(sh.cells.slice(1).map((x) => x.slice(0, C['App-Urteil']))), first, 'neu angelegt, gleiche Fälle');
    // Richtungstest (Chris' Handtest als Skript): je Ticket drei Wünsche von Gemini, jede Runde andere Tickets, wertet selbst aus
    const realBuild = rt.buildContainer; let asked = [];
    rt.buildContainer = () => { const c = realBuild(); c.llm = { available: true, generateAll: (ps) => { asked = ps; return ps.map((p, n) => n === 1 ? '```kaputt' : JSON.stringify({
      duplikat: 'Wir möchten genau das, was hier beschrieben ist, nur in unseren eigenen Worten formuliert.', erweitert: 'Wir möchten das Beschriebene vollständig und zusätzlich noch eine weitere neue Funktion dazu.', verwandt: 'Derselbe Gegenstand, aber wir brauchen dafür eine ganz andere Funktion als bisher.',
      irrefuehrend: 'Ein Wunsch aus einem ganz anderen Fachgebiet, der nur dieselben Fachwörter benutzt wie ADFCR-1.' })); } }; return c; };
    rt.ragAnalyse_ = (c, text) => ({ verdict: /eigenen Worten/.test(text) ? { state: 'teilweise', label: 'Alle Teilanforderungen stehen in ADFCR-1, aber der ganze Wunsch deckt sich nicht damit (anderer Zusammenhang)' } : { state: 'neu', label: 'L' },
      search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: parts, overall: { whole: { checked: 2, context_no: ['ADFCR-999'], dup: '', quote_no: 2, loose: 1, quote_why: { umgestellt: 1, frei: 1 }, near: '', denied: 'ADFCR-1' } } } });
    logs.length = 0; rt.Logger.log = (x) => { logs.push(String(x)); };
    const q = rt.pruefsatzSchnell();
    const qr = sh.cells.slice(1), qa = (a) => qr.filter((x) => x[C.Art] === a);
    assert.ok(qr.length >= 4 && qr.length % 4 === 0 && qr.length <= 60, 'Richtungstest: ' + qr.length);
    assert.strictEqual(qa('Variante Duplikat').length, qr.length / 4);
    qa('Variante Ticket plus Funktion').forEach((x) => { assert.strictEqual(x[C['Richtiges Urteil']], 'teilweise'); assert.ok(x[C['Richtiges Ticket']]); });
    assert.ok(qr.every((x) => / iu=\d+ ii=\d+ ig=\d+ ia=\d+ gp=2 gx=1 gd=0 gg=0 gq=2 gu=1 gi=0 gz=1 gs=0 qs=0 qk=0 qu=1 qf=1 qa=0$/.test(x[C['App-Teile']])), qr[0][C['App-Teile']]);
    qa('Variante Duplikat').forEach((x) => { assert.strictEqual(x[C['Richtiges Urteil']], 'gibt es schon'); assert.ok(x[C['Richtiges Ticket']]); assert.strictEqual(x[C.Ausgeblendet], ''); });
    qa('Variante verwandt').concat(qa('Variante irreführend')).forEach((x) => assert.strictEqual(x[C['Richtiges Urteil']], 'neu'));
    qr.forEach((x) => { assert.ok(!/\b[A-Z]{2,}-\d+\b/.test(x[C.Wunsch]), 'keine Ticketnummer im Wunsch'); assert.ok(/^R\d+-\d{3}$/.test(x[C.Fall])); assert.ok(x[C['App-Urteil']]); });
    assert.ok(asked.length >= 2 && asked.every((p) => /"irrefuehrend"/.test(p) && !/\bADFCR-\d+\b/.test(p)), 'Prompt ohne Ticketnummern');
    assert.strictEqual(q.open, 0);
    const rep = logs.find((l) => /Prüfsatz-Auswertung/.test(l)) || '';
    assert.ok(/Variante Duplikat/.test(rep) && /Variante irreführend/.test(rep) && /soll 0 sein/.test(rep), rep.slice(0, 900));
    assert.ok(/Ganzprüfung je Ticket/.test(rep) && /Variante irreführend: gelaufen bei \d+ von \d+ Wünschen, \d+ Tickets geprüft, \d+ wegen anderem Zusammenhang gestrichen/.test(rep), rep.slice(-1200));
    assert.ok(!/Variante verwandt: Wahrheit/.test(rep), 'verwandt: neu oder teilweise ist richtig');
    assert.ok(/Falsche Urteile nach Art, Urteil und Grund/.test(rep) && /Variante Duplikat: Wahrheit „gibt es schon“, App „teilweise“, Gegenprobe am ganzen Ticket lehnt ab \(anderer Zusammenhang\)/.test(rep), rep.slice(-700));
    assert.ok(!/\b[A-Z]{2,}-\d+\b/.test(rep), 'Bericht ohne Ticketnummern');
    assert.ok(logs.some((l) => /Richtungstest: 1 von \d+ Tickets ohne Wünsche/.test(l)), 'kaputte Antwort wird gezählt, nicht verschwiegen');
    // nächste Runde: andere Tickets (bei genug Bestand), Rundennummer im Fall
    const firstKeys = new Set(qr.map((x) => x[C['Richtiges Ticket']]));
    rt.pruefsatzSchnell();
    const r2 = sh.cells.slice(1);
    assert.ok(r2.every((x) => /^R2-/.test(x[C.Fall])), 'Runde 2');
    assert.ok(r2.some((x) => !firstKeys.has(x[C['Richtiges Ticket']])) || firstKeys.size < 15, 'Runde 2 nimmt andere Tickets');
    // großer Test (Pruefsatz.gs → pruefsatzGross): mehr Tickets, Varianten in Paketen, Rundenzähler springt über die genutzten Tickets
    const sizes = [], viaBuild = rt.buildContainer;
    rt.buildContainer = () => { const c = viaBuild(), g = c.llm.generateAll; c.llm.generateAll = (ps, j, o) => { sizes.push(ps.length); return g(ps, j, o); }; return c; };
    rt.PS_BIG_TICKETS_ = 20; rt.PS_VAR_BATCH_ = 3; rt.PS_BIG_PAIRS_ = 2;
    const props = rt.PropertiesService.getScriptProperties();
    rt.pruefsatzGross();
    const all = sh.cells.slice(1), big = all.filter((x) => /^Variante/.test(x[C.Art])), bigKeys = new Set(big.map((x) => x[C['Richtiges Ticket']]));
    assert.ok(big.every((x) => /^R3-/.test(x[C.Fall])), 'Runde 3');
    assert.ok(sizes.length >= 2 && sizes.every((n) => n <= 3), 'Varianten in Paketen: ' + sizes);
    assert.ok(bigKeys.size > 1 && big.length === bigKeys.size * 4 && all.every((x) => x[C['App-Urteil']]), 'je Ticket vier Fälle, alle geprüft');
    // dazu echte Jira-Duplikatpaare (von Menschen geschrieben), nie mit einem Varianten-Ticket überschneidend
    const pairs = all.filter((x) => x[C.Art] === 'Jira-Duplikat');
    assert.strictEqual(pairs.length, 2, 'Jira-Paare im großen Test');
    assert.strictEqual(all.length, big.length + 2, 'nur Varianten und Paare');
    pairs.forEach((x) => { assert.strictEqual(x[C['Richtiges Urteil']], 'gibt es schon'); assert.ok(!bigKeys.has(x[C.Ausgeblendet]) && !x[C['Richtiges Ticket']].split(', ').some((k) => bigKeys.has(k))); });
    assert.strictEqual(new Set(all.map((x) => x[C.Fall])).size, all.length, 'Fallnummern eindeutig');
    // Variante Duplikat realistisch: schreibt jemand, der das Ticket nicht kennt, ohne dessen Begriffe
    assert.ok(/das Ticket NICHT kennt/.test(rt.PS_VAR_PROMPT_) && /keine System-, Masken- oder Feldnamen/.test(rt.PS_VAR_PROMPT_) && !/vollständig, aber anders formuliert/.test(rt.PS_VAR_PROMPT_));
    assert.strictEqual(props.getProperty('PRUEFSATZ_RUNDE'), '4', '20 Tickets = zwei Runden zu 15');
    assert.ok(/var PS_WORKERS_ = 8;/.test(require('fs').readFileSync(require('path').join(__dirname, '../src/Pruefsatz.gs'), 'utf8')), 'acht Stränge im Betrieb');
    ['pruefsatzWeiter4', 'pruefsatzWeiter5', 'pruefsatzWeiter6', 'pruefsatzWeiter7'].forEach((f) => assert.strictEqual(typeof rt[f], 'function', f));
    rt.Logger.log = realLog; rt.buildContainer = realBuild;
    assert.strictEqual(rt.psWhy_('Alle Teilanforderungen gibt es schon, aber verteilt auf 2 Tickets oder Seiten; keins deckt den ganzen Wunsch'), 'Teile verteilt auf mehrere Tickets');
    assert.strictEqual(rt.psWhy_('X deckt sich nicht damit (Geheimer Fachtext)'), 'Gegenprobe am ganzen Ticket lehnt ab (Unterschied genannt)');
    // Fortsetzen und Auswerten bleiben bei der automatischen Tabelle (QAS 11.12.: pruefsatzPruefen schaltete auf die Hand-Tabelle um)
    rt.pruefsatzPruefen();
    assert.strictEqual(rt.psName_(), 'Prüfsatz automatisch');
    assert.ok(/Prüfsatz automatisch/.test(rt.pruefsatzAuswerten()));
    // steht die Auswahl auf einer Tabelle, die es nicht gibt, nimmt Fortsetzen und Auswerten die automatische
    const realSheet = rt.DriveStore.prototype.sheet_;
    rt.DriveStore.prototype.sheet_ = function (name, create) { return name === 'Gibt es nicht' ? null : realSheet.call(this, name, create); };
    rt.psUse_('Gibt es nicht');
    assert.ok(/Prüfsatz automatisch/.test(rt.pruefsatzAuswerten()));
    assert.strictEqual(rt.psName_(), 'Prüfsatz automatisch');
    rt.DriveStore.prototype.sheet_ = realSheet;
    // die manuelle Tabelle wird danach wieder gewählt
    rt.pruefsatzAnlegen();
    assert.strictEqual(rt.psName_(), 'Prüfsatz');
  });

  test('Prüfsatz: App prüft jede Zeile mit Wunsch und ohne Ergebnis, mit ausgeblendetem Ticket; Etappe hält bei der Zeitgrenze, Auslöser setzt fort', () => {
    const { w, rt, sh } = psWorld();
    rt.pruefsatzAnlegen();
    const C = rt.PS_C_, seen = [];
    sh.cells.push(rt.PS_COLS_.map(() => ''));
    sh.cells[sh.cells.length - 1][C.Wunsch] = 'Eigener echter Wunsch';
    const total = sh.cells.length - 1;
    rt.ragAnalyse_ = (c, text, modus, opts) => { seen.push(opts.exclude); return { verdict: { state: seen.length % 2 ? 'abgedeckt' : 'neu', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }, { id: 'ADFCR-2' }, { id: 'ADFCR-3' }], points: { method: 'gemini', items: [{ ref: { id: 'ADFCR-1', quote: 'Q' } }] } }; };
    rt.PS_STAGE_MS_ = -1; // Etappe sofort voll: genau eine Zeile, Rest offen
    const r1 = rt.pruefsatzPruefen();
    rt.PS_STAGE_MS_ = 240 * 1000;
    assert.ok(r1.done === 1 && r1.open === total - 1 && r1.again, JSON.stringify(r1));
    assert.ok(rt.__triggers.some((t) => t.fn === 'pruefsatzWeiter'), 'Folgeetappe');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(seen[0])), ['jira:' + sh.cells[1][C.Ausgeblendet]]);
    const r2 = rt.pruefsatzWeiter();
    assert.strictEqual(r2.open, 0); assert.strictEqual(seen.length, total);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(seen[total - 1])), [], 'echter Wunsch: nichts ausgeblendet');
    assert.strictEqual(sh.cells[1][C['App-Ticket 1']], 'ADFCR-1');
    assert.strictEqual(sh.cells[1][C['App-Tickets 2–5']], 'ADFCR-2, ADFCR-3');
    assert.ok(['gibt es schon', 'neu'].indexOf(sh.cells[1][C['App-Urteil']]) >= 0);
    // Urteil ohne KI oder Rückfall auf den alten Suchweg: nicht als Ergebnis eintragen
    rt.ragAnalyse_ = () => ({ verdict: { state: 'neu', label: 'L' }, search: { ov: 'aktiv' }, hits: [], points: { method: 'offline', items: [] } });
    sh.cells[1][C['App-Urteil']] = '';
    rt.pruefsatzPruefen();
    assert.strictEqual(sh.cells[1][C['App-Urteil']], '', 'Urteil ohne KI zählt nicht');
    rt.ragAnalyse_ = () => ({ verdict: { state: 'neu', label: 'L' }, search: { ov: null }, hits: [], points: { method: 'gemini', items: [] } });
    rt.pruefsatzPruefen();
    assert.strictEqual(sh.cells[1][C['App-Urteil']], '', 'alter Suchweg statt aktivem zählt nicht');
    // KI nicht erreichbar: Zeile bleibt offen, nach 3 leeren Etappen kein neuer Auslöser
    let calls = 0;
    rt.ragAnalyse_ = () => { calls += 1; throw new rt.LlmUnavailable('HTTP 429'); };
    rt.pruefsatzNeuPruefen(); // löscht alle Ergebnisse, die Wahrheit bleibt
    assert.strictEqual(calls, 2, 'nach zwei Fehlern wartet die Etappe');
    assert.strictEqual(sh.cells[1][C['Richtiges Urteil']] !== undefined, true);
    rt.pruefsatzWeiter(); const r3 = rt.pruefsatzWeiter();
    assert.strictEqual(r3.again, false); assert.ok(r3.open > 0);
  });

  test('Prüfsatz parallel: vier Stränge teilen die Zeilen, prüfen ohne Sperre, schreiben unter der Sperre; Auswertung erst, wenn alle fertig sind', () => {
    const { rt, sh } = psWorld();
    rt.pruefsatzAnlegen();
    rt.PS_WORKERS_ = 4;
    let held = false;
    rt.LockService = { getScriptLock: () => ({ tryLock: () => { if (held) return false; held = true; return true; }, releaseLock: () => { held = false; } }) };
    const seen = [];
    rt.ragAnalyse_ = (c, text) => { assert.strictEqual(held, false, 'keine Sperre während der Prüfung'); seen.push(text); return { verdict: { state: 'neu', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: [] } }; };
    const C = rt.PS_C_, rows = sh.cells.slice(1).filter((r) => String(r[C.Wunsch] || '').trim());
    const r0 = rt.pruefsatzPruefen();
    assert.strictEqual(held, false, 'Sperre am Ende frei');
    assert.strictEqual(r0.done, sh.cells.slice(1).filter((r, i) => i % 4 === 0 && String(r[C.Wunsch] || '').trim()).length);
    const fns = rt.__triggers.map((t) => t.fn);
    ['pruefsatzWeiter1', 'pruefsatzWeiter2', 'pruefsatzWeiter3'].forEach((f) => assert.ok(fns.includes(f), f + ' geplant'));
    assert.ok(/Strang 1: Letzte Etappe: beendet/.test(rt.pruefsatzStatus()) && /Strang 2: Etappe: seit diesem Paket hat noch keine gearbeitet/.test(rt.pruefsatzStatus()));
    rt.pruefsatzWeiter1(); rt.pruefsatzWeiter2(); rt.pruefsatzWeiter3();
    assert.strictEqual(seen.length, rows.length, 'jede Zeile genau einmal');
    assert.strictEqual(new Set(seen).size, new Set(rows.map((r) => r[C.Wunsch])).size);
    assert.ok(sh.cells.slice(1).every((r) => !String(r[C.Wunsch] || '').trim() || r[C['App-Urteil']]));
    // Sperre beim Schreiben besetzt (Abgleich): Zeile bleibt offen, nichts verloren
    sh.cells.slice(1).forEach((r) => { r[C['App-Urteil']] = ''; });
    rt.ragAnalyse_ = () => { held = true; return { verdict: { state: 'neu', label: 'L' }, search: { ov: 'aktiv' }, hits: [], points: { method: 'gemini', items: [] } }; };
    held = false;
    const r1 = rt.pruefsatzWeiter();
    assert.strictEqual(r1.done, 0); assert.ok(r1.open > 0 && r1.again);
    held = false;
  });

  test('Prüfsatz: Ergebnis landet beim richtigen Fall, auch wenn jemand während der Etappe sortiert', () => {
    const { rt, sh } = psWorld();
    rt.pruefsatzAnlegen();
    const C = rt.PS_C_, first = sh.cells[1][C.Fall];
    let n = 0;
    rt.ragAnalyse_ = (c, text) => {
      n += 1;
      if (n === 1) { const t = sh.cells[1]; sh.cells[1] = sh.cells[2]; sh.cells[2] = t; } // sortiert, während die App prüft
      return { verdict: { state: n === 1 ? 'abgedeckt' : 'neu', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'X-' + n }], points: { method: 'gemini', items: [] } };
    };
    rt.pruefsatzPruefen();
    const row = sh.cells.find((x) => x[C.Fall] === first);
    assert.strictEqual(row[C['App-Urteil']], 'gibt es schon');
    assert.strictEqual(row[C['App-Ticket 1']], 'X-1');
  });

  test('Prüfsatz: Auswertung nur mit Zahlen; „gibt es schon“ richtig, fälschlich, erkannt, Platz 1 und unter den ersten 5', () => {
    const { rt } = psWorld();
    const rows = [
      { art: 'Jira-Duplikat', truth: 'gibt es schon', ticket: 'ADFCR-6, ADFCR-1', app: 'gibt es schon', top1: 'ADFCR-1', top5: '' },
      { art: 'Jira-Duplikat', truth: 'gibt es schon', ticket: 'ADFCR-2', app: 'teilweise', top1: 'ADFCR-9', top5: 'ADFCR-7, adfcr-2' },
      { art: 'Ticket als neuer Wunsch', truth: 'neu', ticket: '', app: 'gibt es schon', top1: 'ADFCR-5', top5: '' },
      { art: 'Ticket als neuer Wunsch', truth: '', ticket: '', app: 'neu', top1: '', top5: '' },
      { art: 'Ticket als neuer Wunsch', truth: 'teilweise', ticket: 'ADFCR-4', app: 'neu', top1: 'ADFCR-8', top5: '' },
    ];
    const s = rt.psStats_(rows);
    assert.strictEqual(s.labeled, 4);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.precision)), [1, 2]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.false_dup)), [1, 2]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.dup_found)), [1, 2]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.dup_seen)), [2, 2]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.top1)), [1, 3]);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(s.top5)), [2, 3]);
    assert.strictEqual(s.matrix.neu['gibt es schon'], 1);
    assert.ok(/^1 von 2 \(50 %, \d+–\d+ %\)$/.test(rt.psShare_(1, 2)));
  });

  test('Anforderungs-Benchmark: Hit@k, Recall@10, MRR, nDCG, Precision/Recall/F1 je Urteil, Macro-F1; verwandt zählt getrennt', () => {
    const { rt } = psWorld();
    const A = rt.PS_ART_, T = (n) => Array.from({ length: 10 }, (_, i) => 'X-' + (i + n));
    const rows = [
      // richtiges Ticket auf Platz 1
      { art: A.vdup, truth: 'gibt es schon', ticket: 'ADFCR-1', app: 'gibt es schon', top: ['ADFCR-1'].concat(T(0).slice(1)), parts: { t: 2, g: 2, o: 0, iu: 2, ii: 0, ig: 0, ia: 0 } },
      // auf Platz 4, App sagt teilweise
      { art: A.vdup, truth: 'gibt es schon', ticket: 'ADFCR-2', app: 'teilweise', top: ['X-1', 'X-2', 'X-3', 'adfcr-2'].concat(T(10).slice(4)), parts: { t: 2, g: 1, o: 1, iu: 0, ii: 1, ig: 0, ia: 1 } },
      // nicht unter den ersten 10
      { art: A.vplus, truth: 'teilweise', ticket: 'ADFCR-3', app: 'teilweise', top: T(20), parts: { t: 3, g: 0, o: 1, iu: 0, ii: 0, ig: 1, ia: 0 } },
      { art: A.vfar, truth: 'neu', ticket: 'ADFCR-4', app: 'teilweise', top: ['ADFCR-4'], parts: { t: 2, g: 1, o: 0, iu: 0, ii: 0, ig: 0, ia: 0 } },
      { art: A.vfar, truth: 'neu', ticket: 'ADFCR-5', app: 'neu', top: [], parts: { t: 2, g: 0, o: 0, iu: 0, ii: 0, ig: 0, ia: 0 } },
      // verwandt: weder Wahrheit „neu“ noch App-Urteil gehen in die Klassen ein
      { art: A.vrel, truth: 'neu', ticket: 'ADFCR-6', app: 'teilweise', top: ['ADFCR-6'], parts: { t: 1, g: 1, o: 0 } },
      { art: A.vrel, truth: 'neu', ticket: 'ADFCR-7', app: 'gibt es schon', top: ['ADFCR-7'], parts: { t: 1, g: 1, o: 0 } },
    ];
    const J = (v) => JSON.parse(JSON.stringify(v)), b = rt.psBench_(rows), near = (a, e) => assert.ok(Math.abs(a - e) < 1e-9, a + ' ≠ ' + e);
    assert.deepStrictEqual(J([b.ret.n, b.ret.h1, b.ret.h5, b.ret.h10]), [3, 1, 2, 2]);
    near(b.ret.rec, 2 / 3); near(b.ret.mrr, (1 + 1 / 4) / 3); near(b.ret.ndcg, (1 + 1 / Math.log2(5)) / 3);
    assert.deepStrictEqual(J([b.cls['gibt es schon'].tp, b.cls['gibt es schon'].said, b.cls['gibt es schon'].real]), [1, 1, 2]);
    near(b.cls['gibt es schon'].f1, 2 * 1 * 0.5 / 1.5);
    assert.deepStrictEqual(J([b.cls.teilweise.tp, b.cls.teilweise.said, b.cls.teilweise.real]), [1, 3, 1]);
    assert.deepStrictEqual(J([b.cls.neu.tp, b.cls.neu.said, b.cls.neu.real]), [1, 1, 2]);
    near(b.macro, (2 / 3 + 0.5 + 2 / 3) / 3);
    assert.strictEqual(b.lab, 5, 'verwandt nicht in der Klassifikation');
    assert.deepStrictEqual(J(b.rel), [1, 2]);
    assert.deepStrictEqual(J(b.ev), [7, 5, 3], 'belegte Teile bei gibt es schon/teilweise');
    assert.deepStrictEqual(J(b.ctx), [4, 1, 7, 2], 'fachfremd bei irreführend, anderes Ticket sonst');
    assert.deepStrictEqual(J(b.impl), { iu: 2, ii: 1, ig: 1, ia: 1 });
    assert.strictEqual(rows.filter((r) => r.art === A.vrel && r.truth === 'neu').length, 2, 'Wahrheit unverändert');
  });

  test('Anforderungs-Benchmark: Start sichert die Ergebnisse als eigenes Blatt, leert nur App-Spalten, prüft dieselben Wünsche neu und berichtet ohne Texte', () => {
    const { rt, sh } = psWorld();
    rt.pruefsatzAnlegen();
    let n = 0;
    rt.ragAnalyse_ = () => ({ verdict: { state: n++ % 2 ? 'teilweise' : 'abgedeckt', label: 'L' }, search: { ov: 'aktiv' },
      hits: Array.from({ length: 12 }, (_, i) => ({ id: 'ADFCR-' + (i + 1) })), points: { method: 'gemini', items: [{ text: 'Teil eins zwei', verdict: 'identisch', ref: { id: 'ADFCR-1' }, impl: { state: 'umgesetzt' } }] } });
    rt.pruefsatzPruefen();
    const C = rt.PS_C_, wishes = sh.cells.slice(1).map((r) => r[C.Wunsch]), before = sh.cells.slice(1).map((r) => r[C['App-Urteil']]);
    assert.ok(before.every(Boolean));
    assert.ok(sh.cells.slice(1).every((r) => r[C['App-Tickets 6–10']] === 'ADFCR-6, ADFCR-7, ADFCR-8, ADFCR-9, ADFCR-10'));
    rt.ragAnalyse_ = () => { throw new Error('stop'); };
    let cleared = null;
    const orig = rt.psRun_;
    rt.psRun_ = () => { cleared = sh.cells.slice(1).map((r) => r[C['App-Urteil']] + r[C['App-Teile']]); return {}; };
    rt.anforderungsBenchmarkStart();
    rt.psRun_ = orig;
    assert.strictEqual(sh.copies.length, 1);
    assert.ok(/^Sicherung \d{4}-\d\d-\d\d/.test(sh.copies[0].name));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(sh.copies[0].cells.slice(1).map((r) => r[C['App-Urteil']]))), JSON.parse(JSON.stringify(before)), 'Sicherung enthält die alten Urteile');
    assert.ok(cleared.every((x) => x === ''), 'App-Spalten leer vor dem Neulauf');
    assert.deepStrictEqual(sh.cells.slice(1).map((r) => r[C.Wunsch]), wishes, 'dieselben Wünsche');
    assert.strictEqual(sh.cells[0][C['App-Tickets 6–10']], 'App-Tickets 6–10');
    rt.ragAnalyse_ = () => ({ verdict: { state: 'abgedeckt', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: [] } });
    rt.pruefsatzPruefen();
    const text = rt.anforderungsBenchmark();
    assert.ok(/Hit@10/.test(text) && /Macro-F1/.test(text) && /Precision/.test(text) && /Umsetzung/.test(text));
    assert.ok(!/\b[A-Z]{2,}-\d+\b/.test(text), 'keine Ticketnummer');
  });

  test('Anforderungs-Benchmark: Übergänge gegenüber der Sicherung (behoben, neu falsch, kritische Fehler) nur mit Kategorien und Zahlen', () => {
    const { rt } = psWorld(), A = rt.PS_ART_;
    const P = (art, truth, was, now) => ({ art, truth, was, now });
    const L = rt.psTransitions_([
      P(A.vdup, 'gibt es schon', 'teilweise', 'gibt es schon'), // verfehltes Duplikat behoben
      P(A.vdup, 'gibt es schon', 'gibt es schon', 'teilweise'), // Duplikat neu verfehlt
      P(A.vdup, 'gibt es schon', 'neu', 'neu'), // verfehlt geblieben
      P(A.vrel, 'neu', 'gibt es schon', 'teilweise'), // falsches „gibt es schon“ behoben (verwandt: teilweise ist richtig)
      P(A.vfar, 'neu', 'teilweise', 'gibt es schon'), // falsches „gibt es schon“ neu entstanden
      P(A.vfar, 'neu', 'teilweise', 'neu'), // behoben
      P(A.vplus, 'teilweise', 'teilweise', 'teilweise'), // richtig geblieben
    ]).join('\n');
    assert.ok(/richtig geblieben 1 • falsch geblieben 2 • behoben 3 • neu falsch 1 \(Vorzeichentest p 0\.63\)/.test(L), L);
    assert.ok(/falsches „gibt es schon“: behoben 1 • neu entstanden 1 • geblieben 0/.test(L), L);
    assert.ok(/verfehltes Duplikat: behoben 1 • neu entstanden 1 • geblieben 1/.test(L), L);
    assert.ok(L.includes('1× ' + A.vfar + ': „teilweise“ → „gibt es schon“\n') || L.endsWith('1× ' + A.vfar + ': „teilweise“ → „gibt es schon“'), L);
    assert.ok(L.includes('1× ' + A.vdup + ': „gibt es schon“ → „teilweise“ (neu falsch)'), L);
    assert.ok(L.includes('1× ' + A.vrel + ': „gibt es schon“ → „teilweise“ (behoben)'), L);
    assert.ok(Math.abs(rt.psBinom_(4, 0) - 1 / 16) < 1e-12);
    // im Bericht: gegen das jüngste Blatt „Sicherung …“, gleiche Fälle über die Spalte Fall
    const w = psWorld(), sh = w.sh;
    w.rt.pruefsatzAnlegen();
    w.rt.ragAnalyse_ = () => ({ verdict: { state: 'teilweise', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: [] } });
    w.rt.pruefsatzPruefen();
    const orig = w.rt.psRun_;
    w.rt.psRun_ = () => ({});
    w.rt.anforderungsBenchmarkStart();
    w.rt.psRun_ = orig;
    w.rt.ragAnalyse_ = () => ({ verdict: { state: 'abgedeckt', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: [] } });
    w.rt.pruefsatzPruefen();
    const text = w.rt.anforderungsBenchmark(), n = sh.cells.length - 1;
    assert.ok(new RegExp('Übergänge gegenüber „Sicherung [^“]+“ \\(dieselben Wünsche, n=\\d+\\)').test(text), text);
    assert.ok(/„teilweise“ → „gibt es schon“/.test(text), text);
    assert.ok(!/\b[A-Z]{2,}-\d+\b/.test(text), 'keine Ticketnummer');
    assert.ok(n > 0);
  });

  test('Prüfsatz: zweite Prüfung und abweichende Belege als Kürzel in App-Teile und im Bericht', () => {
    const { rt } = psWorld();
    const t = rt.psParts_([], '', { checked: 1, context_no: [], counter: 'gegenbeispiel', quote_why: { abweichung: 2 } });
    assert.ok(/\bce=1\b/.test(t) && /\bqa=2\b/.test(t), t);
    assert.ok(!/\bcb=/.test(rt.psParts_([], '', { checked: 1, context_no: [] })), 'ohne zweite Prüfung kein Kürzel');
    const g = rt.psParts_([], '', { checked: 1, context_no: [], counter: 'nachgeprueft', gap: { n: 3, t: 1, w: 1 } });
    assert.ok(/\bcr=1\b/.test(g) && /\blp=3\b/.test(g) && /\blt=1\b/.test(g) && /\blw=1\b/.test(g), g);
    assert.ok(!/\blp=/.test(t), 'ohne Lückenprüfung kein Kürzel');
  });

  test('Prüfsatz: Probe „teilweise“-Regeln rechnet Gewinn und Schaden je Regel nur aus Zahlen', () => {
    const { rt, sh } = psWorld();
    rt.pruefsatzAnlegen();
    const C = rt.PS_C_, rows = sh.cells.slice(1);
    const set = (i, art, truth, app, teile) => { const r = rows[i]; r[C.Art] = art; r[C['Richtiges Urteil']] = truth; r[C['App-Urteil']] = app; r[C['App-Teile']] = teile; };
    set(0, 'Variante irreführend', 'neu', 'teilweise', 't=3 g=1 o=0');   // Gewinn bei Regel 1–4
    set(1, 'Variante Ticket plus Funktion', 'teilweise', 'teilweise', 't=4 g=1 o=0'); // Schaden bei 1–4
    set(2, 'Variante Ticket plus Funktion', 'teilweise', 'teilweise', 't=4 g=3 o=0'); // nie betroffen
    set(3, 'Variante irreführend', 'neu', 'teilweise', 't=2 g=0 o=1');   // nur Regel 2 (und 3: 1*2<2 nein; 4: 3<=2 nein)
    set(4, 'Variante irreführend', 'neu', 'neu', 't=3 g=0 o=0');         // kein teilweise: zählt nicht
    for (let i = 5; i < rows.length; i++) rows[i][C['App-Urteil']] = '';
    const text = rt.teilweiseRegelPruefen();
    assert.ok(/4 Fälle mit App-Urteil teilweise/.test(text), text);
    assert.ok(/genau 1 belegter Teil bei 3 oder mehr Teilen: betrifft 2 • richtig neu 1 • schadet \(Wahrheit teilweise\/gibt es schon\) 1/.test(text), text);
    assert.ok(/genau 1 belegter Teil bei 2 oder mehr Teilen: betrifft 3 • richtig neu 2 • schadet \([^)]*\) 1 /.test(text), text);
    assert.ok(/Variante irreführend \(2\): 1\/2 ×1, 1\/3 ×1/.test(text), text);
    assert.ok(!/\b[A-Z]{2,}-\d+\b/.test(text), 'keine Ticketnummer');
  });

  test('Prüfsatz: Bericht enthält keine Texte und keine Ticketnummern', () => {
    const { rt, sh } = psWorld();
    rt.pruefsatzAnlegen();
    rt.ragAnalyse_ = () => ({ verdict: { state: 'abgedeckt', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: [] } });
    rt.pruefsatzPruefen();
    const text = rt.pruefsatzAuswerten();
    assert.ok(/Prüfsatz-Auswertung/.test(text) && /Jira-Duplikat/.test(text));
    assert.ok(!/\b[A-Z]{2,}-\d+\b/.test(text), 'keine Ticketnummer');
    const wish = String(sh.cells[1][rt.PS_C_.Wunsch]).slice(0, 30);
    assert.ok(wish.length < 10 || text.indexOf(wish) < 0, 'kein Wunschtext');
  });

  test('Prüfsatz: Sperre besetzt (Abgleich oder andere Etappe läuft): nichts geprüft, Folgelauf in einer Minute statt in sieben', () => {
    const { rt } = psWorld();
    rt.LockService = { getScriptLock: () => ({ tryLock: () => false, releaseLock: () => {} }) };
    const out = rt.pruefsatzWeiter();
    assert.strictEqual(out.busy, true);
    const tr = rt.__triggers.filter((t) => t.fn === 'pruefsatzWeiter' || t.handler === 'pruefsatzWeiter' || (t.getHandlerFunction && t.getHandlerFunction() === 'pruefsatzWeiter'));
    assert.strictEqual(tr.length, 1);
    assert.strictEqual(tr[0].after, 60 * 1000);
  });

  test('Prüfsatz-Status: zeigt geprüfte und offene Fälle, laufende Etappe mit Fall, beendete Etappe und Fehler; ohne Texte und Ticketnummern', () => {
    const { rt } = psWorld();
    assert.ok(/Tabelle fehlt oder ist leer/.test(rt.pruefsatzStatus()));
    rt.pruefsatzAnlegen();
    let t = rt.pruefsatzStatus();
    assert.ok(/Geprüft: 0 von \d+ Fällen/.test(t) && /Noch kein Urteil/.test(t) && /noch keine gearbeitet/.test(t), t);
    let during = '';
    rt.ragAnalyse_ = () => { if (!during) during = rt.pruefsatzStatus(); return { verdict: { state: 'abgedeckt', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: [] } }; };
    rt.pruefsatzPruefen();
    assert.ok(/Etappe LÄUFT seit \d+ s, arbeitet an Fall \S+ seit/.test(during), during);
    t = rt.pruefsatzStatus();
    const m = t.match(/Geprüft: (\d+) von (\d+) Fällen, offen 0\. Letztes Urteil vor/);
    assert.ok(m && m[1] === m[2] && Number(m[1]) > 0, t);
    assert.ok(/Letzte Etappe: beendet vor \d+ s, \d+ geprüft, 0 offen/.test(t), t);
    assert.ok(!/\b[A-Z]{2,}-\d+\b/.test(t), 'keine Ticketnummer');
    rt.pruefsatzNeuPruefen && null;
    rt.psSheet_ = () => { throw new Error('Speicher weg'); };
    assert.throws(() => rt.pruefsatzWeiter());
  });

  test('Suche: ausgeblendete Tickets erscheinen weder in Treffern noch im Urteil (Prüfsatz)', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const wish = 'Bitte den Lieferschein in Polen anpassen';
    const a = rt.ragAnalyse_(c, wish, 'pruefen', {});
    assert.ok(a.hits.length > 0);
    const hide = a.hits.slice(0, 2).map((h) => h.source + ':' + h.id);
    const b = rt.ragAnalyse_(rt.buildContainer(), wish, 'pruefen', { exclude: hide });
    b.hits.forEach((h) => assert.ok(hide.indexOf(h.source + ':' + h.id) < 0, 'Treffer ausgeblendet'));
    (b.points.items || []).forEach((it) => assert.ok(!it.ref || hide.indexOf(it.ref.source + ':' + it.ref.id) < 0, 'Urteil ausgeblendet'));
  });
};
