// Tests zu den Auflagen des Prüf-Rats, Teil C (Faelle.gs, Eval.gs, Diagnose.gs, OvChannels.gs).
// Lauf: node dev/run-ov-only.js "Rat C" ./test-rat-C
'use strict';
const assert = require('assert');
const { world, rankWorld, BASE, phases } = require('./test-ov'); // eslint-disable-line no-unused-vars

/** Kleine Welt für evalCaseSetV4_: Lockbox-Fälle als Wünsche auf L0…L(n-1), Links nach Wunsch. */
function v4World(n, links, opts) {
  const rt = world({ fullSteps: true }).rt;
  const ids = [];
  for (let i = 0; i < n; i++) ids.push('L' + i);
  (opts && opts.extra || []).forEach((k) => ids.push(k));
  const jira = {};
  ids.forEach((k) => { jira[k] = { dl: [] }; });
  links.forEach(([a, b]) => { jira[a].dl.push(b); });
  const cases = [];
  for (let i = 0; i < n; i++) cases.push({ id: 'W-' + i, kind: 'w', wish: true, from: 'L' + i, text: 'Wunsch ' + i, gold: { ['jira:L' + i]: 2 }, hide: [] });
  rt.evalCaseSetV3_ = () => ({ cases: cases.slice(), fp: 'v3lFEST' });
  rt.evalHalf_ = (k) => (/^D/.test(String(k)) ? 'dev' : 'lockbox'); // D… liegt in der Entwicklungshälfte
  const c = { store: { meta: () => ({ docs: { jira } }) } };
  const built = { docs: ids.map((k) => ({ source: 'jira', id: k })) };
  return { rt, c, built };
}

module.exports = function (test) {
  // ---------- C1 Faelle.gs → evalCaseSetV4_ ----------
  test('Rat C: Lockbox v4 mit höchstens 100 Fällen: alle gelten als geöffnet, keiner bleibt', () => {
    const { rt, c, built } = v4World(60, []);
    const v4 = rt.evalCaseSetV4_(c, built);
    assert.strictEqual(v4.cases.length, 0, 'gesehene Fälle dürfen nicht in die neue Lockbox');
    assert.strictEqual(v4.info.used, 60);
    assert.strictEqual(v4.info.opened, 60);
  });

  test('Rat C: Lockbox v4 meldet, ob der Fingerabdruck der Fallmenge 3 passt (ok, abweichend, unbekannt)', () => {
    const { rt, c, built } = v4World(200, []);
    assert.strictEqual(rt.evalCaseSetV4_(c, built, 'v3lFEST').info.fp, 'ok');
    assert.strictEqual(rt.evalCaseSetV4_(c, built, 'v3lANDERS').info.fp, 'abweichend');
    assert.strictEqual(rt.evalCaseSetV4_(c, built).info.fp, 'unbekannt');
    assert.strictEqual(rt.evalCaseSetV4_(c, built, '').info.fp, 'unbekannt');
  });

  test('Rat C: Lockbox v4 schließt die ganze Gruppe verlinkter Tickets geöffneter Fälle aus; Fingerabdruck folgt der Auswahl', () => {
    // 200 Fälle: geöffnet sind die geraden (L0, L2, …). L0 – L101 – L103: L103 hängt nur über L101 an einem geöffneten Fall.
    const plain = v4World(200, []);
    const base = plain.rt.evalCaseSetV4_(plain.c, plain.built);
    assert.strictEqual(base.cases.length, 100);
    assert.strictEqual(base.info.used, 100);
    const { rt, c, built } = v4World(200, [['L0', 'L101'], ['L101', 'L103']]);
    const v4 = rt.evalCaseSetV4_(c, built), kept = v4.cases.map((x) => x.from);
    assert.ok(!kept.includes('L101'), 'direkter Nachbar eines geöffneten Falls');
    assert.ok(!kept.includes('L103'), 'gleiche Gruppe, nur über einen Umweg verlinkt');
    assert.ok(kept.includes('L105'));
    assert.strictEqual(v4.cases.length, 98);
    assert.strictEqual(v4.info.used, 102, 'info zählt alle wegen geöffneter Fälle ausgeschlossenen');
    assert.notStrictEqual(v4.fp, base.fp, 'andere Auswahl, anderer Fingerabdruck');
    assert.strictEqual(rt.evalCaseSetV4_(c, built).fp, v4.fp, 'gleiche Auswahl, gleicher Fingerabdruck');
  });

  test('Rat C: Lockbox v4 bei sehr großer Gruppe: nur direkte Nachbarn geöffneter Fälle fallen weg', () => {
    const { rt, c, built } = v4World(200, [['L0', 'L101'], ['L101', 'L103']]);
    rt.EVAL_V4_COMP_MAX_ = 2; // Gruppe aus drei Tickets gilt als sehr groß
    const kept = rt.evalCaseSetV4_(c, built).cases.map((x) => x.from);
    assert.ok(!kept.includes('L101'));
    assert.ok(kept.includes('L103'), 'nicht direkt verlinkt: bleibt bei großer Gruppe');
  });

  // ---------- C2 Eval.gs → evalRun_ ----------
  test('Rat C: evalRun_ mit lockbox4 gibt den Fingerabdruck der Fallmenge 3 (lock3fp) an evalCaseSetV4_', () => {
    const w = world({ fullSteps: true }), rt = w.rt, c = rt.buildContainer();
    let got = null;
    rt.evalCaseSetV4_ = function (cc, b, fp) { got = { n: arguments.length, fp }; return { cases: [], fp: 'v4x', info: {} }; };
    assert.throws(() => rt.evalRun_(c, { split: 'lockbox4', lock3fp: 'v3lABC', built: { docs: [] }, save: false }), /Noch keine Tickets/);
    assert.ok(got, 'evalCaseSetV4_ aufgerufen');
    assert.strictEqual(got.fp, 'v3lABC');
  });

  test('Rat C: evalRun_ ohne gemessenen Fall: Laufzeit p50 und p95 fehlen (null statt 0)', () => {
    const w = world({ fullSteps: true }), rt = w.rt, c = rt.buildContainer();
    rt.evalCaseSet_ = () => ({ cases: [{ id: 'X', kind: 'n', wish: false, query: 'X', text: 'irgendwas', gold: null, hide: [] }], fp: 'f' });
    const run = rt.evalRun_(c, { built: { docs: [] }, deadline: Date.now() - 1, save: false });
    assert.strictEqual(run.cases, 0);
    assert.strictEqual(run.metrics.ms_p50, null);
    assert.strictEqual(run.metrics.ms_p95, null);
  });

  test('Rat C: evalRun_ Ende zu Ende: die Zeit der Stream-Einstufung zählt in jede Wartezeit des Falls', () => {
    const w = world({ fullSteps: true }), rt = w.rt, c = rt.buildContainer();
    const t = w.data.tickets[0], wait = 60;
    rt.evalCaseSet_ = () => ({ cases: [{ id: 'W1', kind: 'w', wish: true, from: t.key || t.id, text: w.data.wishes[0].query, gold: { ['jira:' + (t.key || t.id)]: 2 }, stream: 'Disposition', dups: false, hide: [] }], fp: 'f' });
    rt.requirementsAnalyse_ = () => ({ overall: { state: 'neu', covering: [] }, method: 'test', timing: {} });
    rt.streamClassify_ = () => { const e = Date.now() + wait; while (Date.now() < e) { /* warten wie eine langsame Einstufung */ } return { assigned: [], candidates: [] }; };
    const run = rt.evalRun_(c, { save: false });
    assert.strictEqual(run.cases, 1, JSON.stringify(run.stopped));
    assert.ok(typeof run.metrics.ms_full_p50 === 'number', 'Wartezeit mit Urteil gemessen');
    assert.ok(run.metrics.ms_full_p50 >= run.metrics.ms_p50 + wait, JSON.stringify([run.metrics.ms_p50, run.metrics.ms_full_p50]));
  });

  // ---------- C3 Diagnose.gs → evalFunnelOv_ ----------
  test('Rat C: Trichter ohne Bewertungen (nur Fusion): übergebener Kandidat ist nicht M', () => {
    const rt = world({ fullSteps: true }).rt;
    rt.evalFunnel_ = () => ({ r: 1, s: 1 });
    const ov = { fused: ['jira:A', 'jira:B', 'jira:C'], passed: ['jira:A', 'jira:B'], scores: null };
    assert.strictEqual(rt.evalFunnelOv_({ ov }, [], [], 'jira:B', {}, null).st, 'ok');
    assert.strictEqual(rt.evalFunnelOv_({ ov }, [], [], 'jira:C', {}, null).st, 'K');
    // mit Bewertungen bleibt M, wenn die Bewertung fehlt
    assert.strictEqual(rt.evalFunnelOv_({ ov: Object.assign({}, ov, { scores: new Map([['jira:A', 0.5]]) }) }, [], [], 'jira:B', {}, null).st, 'M');
  });

  // ---------- C4 OvChannels.gs ----------
  test('Rat C: Quote erkennt auch die Tageskontingente von Apps Script', () => {
    const rt = world({ fullSteps: true }).rt, rx = rt.OV_QUOTA_RX_;
    ['Service invoked too many times for one day: urlfetch.', 'Exception: Service invoked too many times: urlfetch',
      'Too many times for one day', 'Bandbreitenkontingent überschritten: Bandbreite', 'Bandwidth quota exceeded: urlfetch']
      .forEach((m) => assert.ok(rx.test(m.replace(/^Too/, 'too')), m));
    assert.ok(!rx.test('HTTP 403 PERMISSION_DENIED'), 'gesperrte API ist keine Quote');
  });

  test('Rat C: ovRetrieve_ gibt nur zulässige Schlüssel weiter; Kandidaten bleiben exakt die übergebenen', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const cfg = Object.assign({}, BASE, { rv: 2, n: 20, one: true });
    const chan = rt.ovChannels_;
    rt.ovChannels_ = function () { const ch = chan.apply(null, arguments); Object.keys(ch.lists).forEach((k) => { ch.lists[k] = ['jira:GEHEIM-1'].concat(ch.lists[k] || []); }); return ch; };
    const out = rt.ovRetrieve_(c, w.data.wishes[0].query, cfg, { sources: rt.RAG_SOURCES_, exclude: [] });
    assert.ok(!out.found.ov.fused.includes('jira:GEHEIM-1'), 'Fusion ohne unzulässigen Schlüssel');
    assert.ok(!out.found.ov.passed.includes('jira:GEHEIM-1'), 'Übergebene ohne unzulässigen Schlüssel');
    assert.deepStrictEqual(out.found.candidates, out.found.ov.passed);
    assert.strictEqual(out.found.candidates.length, 20);
  });

  test('Rat C: ovRetrieve_ prüft Treffer und Kandidaten für Urteil und Stream noch einmal gegen den Zugriff', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const cfg = Object.assign({}, BASE, { rv: 2, n: 20, one: true }), so = { sources: rt.RAG_SOURCES_, exclude: [] };
    const first = rt.ovRetrieve_(c, w.data.wishes[0].query, cfg, so);
    const top = first.rr.rows[0];
    assert.ok(top && first.rr.orig.some((r) => r.doc_id === top.doc_id));
    // Nur die Ausgabe-Prüfung (c.access.filter) kennt die Sperre, Suche und Tabelle nicht (zweite Sicherung wie Rag.gs)
    const filter = c.access.filter.bind(c.access);
    c.access.filter = (rows) => filter(rows).filter((r) => !(r.source === top.source && r.doc_id === top.doc_id));
    const out = rt.ovRetrieve_(c, w.data.wishes[0].query, cfg, so);
    assert.ok(!out.rr.rows.some((r) => r.doc_id === top.doc_id), 'Treffer ohne entzogenes Ticket');
    assert.ok(!out.rr.orig.some((r) => r.doc_id === top.doc_id), 'Kandidaten für Urteil und Stream ohne entzogenes Ticket');
    assert.deepStrictEqual(out.found.candidates, out.found.ov.passed);
  });
};
