// Prüfsatz mit echten Daten (Pruefsatz.gs): Tabelle anlegen, App prüft in Etappen, Auswertung nur mit Zahlen.
'use strict';
const assert = require('assert');
const { rankWorld } = require('./test-ov');

/** Nachbildung einer Google-Tabelle (ein Blatt) für SpreadsheetApp. */
function fakeSheet() {
  const cells = [];
  const sh = {
    cells, url: 'https://docs.example/pruefsatz',
    getLastRow: () => cells.length,
    clear: () => { cells.length = 0; },
    setFrozenRows: () => {},
    getParent: () => ({ getUrl: () => sh.url }),
    getRange: (r, c, nr, nc) => ({
      setValues: (vals) => { vals.forEach((row, i) => { const at = r - 1 + i; while (cells.length <= at) cells.push([]); row.forEach((v, j) => { cells[at][c - 1 + j] = v; }); }); return { setFontWeight: () => {} }; },
      getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => { const v = (cells[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })),
      clearContent: () => { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (cells[r - 1 + i]) cells[r - 1 + i][c - 1 + j] = ''; },
      setDataValidation: () => {},
    }),
  };
  return sh;
}

function psWorld() {
  const w = rankWorld(), rt = w.rt, sh = fakeSheet();
  let exists = false;
  rt.DriveStore.prototype.sheet_ = function (name, create) { if (!exists && !create) return null; exists = true; return { getSheets: () => [sh] }; };
  const chain = { requireValueInList: () => chain, setAllowInvalid: () => chain, build: () => ({}) };
  rt.SpreadsheetApp = { newDataValidation: () => chain, flush: () => {} };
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
