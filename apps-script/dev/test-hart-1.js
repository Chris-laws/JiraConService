// Härtung 1: Tests gegen überlebende Mutationen des Rats (M23, M24, M10, M11, M02, M03, M04, M05).
// Lauf: node dev/run-ov-only.js "" ./test-hart-1
'use strict';
const assert = require('assert');
const { world, rankWorld, BASE } = require('./test-ov');

// Pflicht-Schutzkennzahlen des Ranking-Laufs laut Auftrag, hier bewusst ausgeschrieben (nicht aus ovrRequired_ gelesen)
const PFLICHT = ['wish1', 'new_false_all', 'wish_mut_all', 'dup_recall10', 'new_vec_dup', 'wish_own_cited', 'ms_p95', 'ms_full_p95'];
const PFLICHT_ONE = PFLICHT.concat(['stream_wrong', 'wish_stream_wrong']);

/** Schutzkennzahlen wie qualPaired3_ sie liefert: Laufzeiten als a/b, sonst Zeilen mit n Fällen. */
function guardsOf(names, n) {
  return names.map((name) => (/^ms_/.test(name) ? { name, a: 800, b: 850, bad: false } : { name, row: { n: n === undefined ? 40 : n, better: 0, worse: 0 }, bad: false }));
}
/** Vergleich über JSON: Felder aus der Laufzeit stammen aus einem anderen Realm. */
const same = (a, b, msg) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);
function cmpOf(rt, guards) {
  return { main: { better: 30, worse: 3, p: rt.qualSignP_(30, 3) }, guards, low: null, human: null };
}

/** ovAbPhase_ eines Ranking-Laufs mit echter Pflichtliste und echter Annahmeregel; Messung und Vergleich nachgebildet. */
function abPhase(guards, split, one) {
  const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
  const arm = { run: { metrics: { wish10: 0.5 }, n: {}, per_case: {}, cases: 50, case_fp: 'v4test' } };
  rt.qualAbStage_ = (c2, v) => { v.armA = arm; v.armB = arm; return { done: true }; };
  rt.qualPaired3_ = () => cmpOf(rt, guards);
  const cfg = Object.assign({}, BASE, { rv: 2, fin: 'g' }, one ? { one: true } : {});
  const st = { kind: 'rank', id: 'hart1', phase: split === 'dev' ? 'VALIDATION' : 'LOCKBOX', base: BASE, winner: { cfg, name: 'w' },
    lock4: { n: 50, w: 30, info: {} } };
  const note = rt.ovAbPhase_(c, st, Date.now() + 200000, split);
  return { st, note, res: split === 'dev' ? st.valResult : st.lockResult };
}

/** Kleine Welt für evalCaseSetV4_: Lockbox-Fälle L0…L(n-1) als Wünsche; D… liegt in der Entwicklungshälfte. */
function v4World(n, links) {
  const rt = world({ fullSteps: true }).rt;
  const ids = [];
  for (let i = 0; i < n; i++) ids.push('L' + i);
  ['D1', 'D2'].forEach((k) => ids.push(k));
  const jira = {};
  ids.forEach((k) => { jira[k] = { dl: [] }; });
  links.forEach(([a, b]) => { jira[a].dl.push(b); });
  const cases = [];
  for (let i = 0; i < n; i++) cases.push({ id: 'W-' + i, kind: 'w', wish: true, from: 'L' + i, text: 'Wunsch ' + i, gold: { ['jira:L' + i]: 2 }, hide: [] });
  rt.evalCaseSetV3_ = () => ({ cases: cases.slice(), fp: 'v3lFEST' });
  rt.evalHalf_ = (k) => (/^D/.test(String(k)) ? 'dev' : 'lockbox');
  const c = { store: { meta: () => ({ docs: { jira } }) } };
  const built = { docs: ids.map((k) => ({ source: 'jira', id: k })) };
  return { rt, c, built };
}

module.exports = function (test) {
  // ---------- M23 und M24: ein ganzer Lauf ----------
  test('Härtung 1: Ranking-Lauf bis DONE – Auswahl nur auf dev-Fällen (kein Fall aus Lockbox oder v4), Lockbox misst Fallmenge 4 (Fingerabdruck v4, Fallzahl = st.lock4.n)', () => {
    const w = rankWorld();
    w.faults.v1Noise = true;
    w.rt.overnightRankingStart();
    const st = w.run(800).st, rt = w.rt;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.ok(!st.error, st.error);
    const c = rt.buildContainer(), built = c.corpus.build_();
    const dev = rt.evalCaseSetV3_(c, built, 'dev'), lb = rt.evalCaseSetV3_(c, built, 'lockbox'), v4 = rt.evalCaseSetV4_(c, built);
    // M23: die Auswahl (Zwischenspeicher der Fälle) stammt nur aus der Entwicklungshälfte
    const cache = w.file(rt.ovrCacheName_(0));
    const ids = cache.cases.map((x) => x.id);
    assert.ok(ids.length >= 20, 'genug Auswahlfälle: ' + ids.length);
    same(ids, dev.cases.filter((x) => x.kind === 'w' || x.kind === 'd').map((x) => x.id), 'Auswahl = Wünsche und Duplikat-Paare der dev-Hälfte');
    assert.strictEqual(cache.fp, dev.fp);
    assert.ok(/^v3d/.test(st.fp), 'Fingerabdruck der Auswahl aus der dev-Hälfte: ' + st.fp);
    const lbIds = new Set(lb.cases.map((x) => x.id)), v4Ids = new Set(v4.cases.map((x) => x.id));
    same(ids.filter((id) => lbIds.has(id)), [], 'kein Lockbox-Fall in der Auswahl');
    same(ids.filter((id) => v4Ids.has(id)), [], 'kein Fall der neuen Lockbox in der Auswahl');
    cache.cases.forEach((x) => assert.strictEqual(rt.evalHalf_(String(x.target).replace(/^jira:/, '')), 'dev', 'Ziel ' + x.target + ' liegt in der dev-Hälfte'));
    // M24: die Lockbox des Ranking-Laufs misst Fallmenge 4, nicht die verschlossene Hälfte der Fallmenge 3
    assert.ok(st.lock4 && st.lock4.n > 0 && st.lock4.n < lb.cases.length, JSON.stringify(st.lock4));
    const lr = st.lockResult;
    assert.ok(lr && lr.a && lr.b, 'Lockbox gemessen: ' + JSON.stringify(st.log.slice(-4)));
    ['a', 'b'].forEach((arm) => {
      assert.ok(/^v4/.test(lr[arm].case_fp), 'Arm ' + arm + ': Fingerabdruck ' + lr[arm].case_fp);
      assert.strictEqual(lr[arm].case_fp, v4.fp, 'Arm ' + arm + ' auf genau den Fällen von evalCaseSetV4_');
      assert.strictEqual(lr[arm].cases, st.lock4.n, 'Arm ' + arm + ': Fallzahl gleich st.lock4.n');
    });
    assert.notStrictEqual(lr.a.case_fp, lb.fp);
  });

  // ---------- M10 und M11: evalCaseSetV4_ ----------
  test('Härtung 1: Lockbox v4 schließt Gruppen mit Verbindung zur dev-Hälfte (auch über Umweg) und die geöffneten Fälle samt Nachbarn aus', () => {
    // 40 Fälle, geöffnet sind 10 (L0, L4, …, L36). L1–D1 direkt, L2–L3–D2 über Umweg, L6–L4 hängt an einem geöffneten Fall.
    const { rt, c, built } = v4World(40, [['L1', 'D1'], ['L2', 'L3'], ['L3', 'D2'], ['L6', 'L4']]);
    rt.EVAL_V4_USED_ = 10;
    const v4 = rt.evalCaseSetV4_(c, built), kept = v4.cases.map((x) => x.from);
    const opened = [];
    for (let i = 0; i < 40; i += 4) opened.push('L' + i);
    assert.strictEqual(v4.info.opened, 10);
    // M11: geöffnete Fälle und ihre verlinkten Tickets fallen weg
    same(kept.filter((k) => opened.includes(k)), [], 'kein geöffneter Fall in der neuen Lockbox');
    assert.ok(!kept.includes('L6'), 'mit geöffnetem Fall verlinkt');
    assert.strictEqual(v4.info.used, 11);
    // M10: Gruppe verlinkter Tickets mit Verbindung zur dev-Hälfte fällt ganz weg
    assert.ok(!kept.includes('L1'), 'direkt mit dev verlinkt');
    assert.ok(!kept.includes('L2') && !kept.includes('L3'), 'über einen Umweg mit dev verlinkt');
    assert.strictEqual(v4.info.mixed, 3);
    const expect = [];
    for (let i = 0; i < 40; i++) if (i % 4 && ![1, 2, 3, 6].includes(i)) expect.push('L' + i);
    same(kept, expect);
    assert.ok(/^v4/.test(v4.fp), v4.fp);
  });

  // ---------- M02, M03, M04: Pflicht-Schutzkennzahlen ----------
  test('Härtung 1: Validierung im Ranking-Lauf übergibt die Pflichtliste; fehlt ms_full_p95, wird abgelehnt (dev und Lockbox)', () => {
    // Gegenprobe: alle Pflichtkennzahlen gemessen → angenommen
    const ok = abPhase(guardsOf(PFLICHT_ONE), 'dev', true);
    assert.strictEqual(ok.res.accept, true, ok.note);
    assert.strictEqual(ok.st.phase, 'LOCKBOX');
    // ms_full_p95 fehlt in der Messung
    const noFull = PFLICHT_ONE.filter((x) => x !== 'ms_full_p95');
    const dev = abPhase(guardsOf(noFull), 'dev', true);
    assert.strictEqual(dev.res.accept, false, dev.note);
    same(dev.res.missing, ['ms_full_p95']);
    assert.strictEqual(dev.st.phase, 'REPORT', 'keine Lockbox, keine Aktivierung');
    assert.ok(/nicht gemessen \(ms_full_p95\)/.test(dev.note), dev.note);
    // dasselbe ohne one (Pflichtliste ohne Stream-Kennzahlen)
    const devA = abPhase(guardsOf(PFLICHT.filter((x) => x !== 'ms_full_p95')), 'dev', false);
    same(devA.res.missing, ['ms_full_p95']);
    // in der Lockbox ebenso: keine Aktivierung
    const lock = abPhase(guardsOf(noFull), 'lockbox', true);
    assert.strictEqual(lock.res.accept, false, lock.note);
    same(lock.res.missing, ['ms_full_p95']);
    assert.strictEqual(lock.st.phase, 'REPORT');
    // mit one gehören die Stream-Kennzahlen dazu
    const noStream = abPhase(guardsOf(PFLICHT_ONE.filter((x) => x !== 'stream_wrong')), 'dev', true);
    same(noStream.res.missing, ['stream_wrong']);
    // Pflichtliste selbst
    const req = w0().rt.ovrRequired_({});
    assert.ok(req.includes('ms_full_p95') && req.includes('ms_p95'), JSON.stringify(req));
  });

  test('Härtung 1: Schutzkennzahl mit n = 0 gilt als nicht gemessen (ohne Mindestzahl, in der Lockbox und im Ranking-Lauf)', () => {
    const rt = world().rt;
    const guards = guardsOf(['wish1', 'new_false_all']).map((g) => (g.name === 'new_false_all' ? Object.assign({}, g, { row: { n: 0, better: 0, worse: 0 } }) : g));
    const req = ['wish1', 'new_false_all'];
    // Nachtlauf ohne Mindestzahl
    const plain = rt.ovAccept_(cmpOf(rt, guards), 'dev', req);
    same(plain.missing, ['new_false_all']);
    assert.strictEqual(plain.accept, false);
    // Lockbox des Ranking-Laufs: 1 bis 9 Fälle sind nur „thin“, 0 Fälle fehlen
    const lb = rt.ovAccept_(cmpOf(rt, guards), 'lockbox', req, 10, { rank: true });
    same(lb.missing, ['new_false_all']);
    same(lb.thin, []);
    assert.strictEqual(lb.accept, false);
    // im Ablauf: Lockbox mit n = 0 bei einer Pflichtkennzahl führt nicht zur Aktivierung
    const run = abPhase(guardsOf(PFLICHT_ONE).map((g) => (g.name === 'wish_mut_all' ? Object.assign({}, g, { row: { n: 0, better: 0, worse: 0 } }) : g)), 'lockbox', true);
    same(run.res.missing, ['wish_mut_all']);
    assert.strictEqual(run.st.phase, 'REPORT');
  });

  // ---------- M05: Kandidaten von Arm A (ohne one) ----------
  test('Härtung 1: Arm A ohne one – found.candidates sind die an Gemini übergebenen Tickets, nicht die der alten Suche', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const cfg = Object.assign({}, BASE);
    assert.ok(!cfg.one && cfg.fin === 'g');
    let given = null;
    const orig = rt.ovRerankG_;
    rt.ovRerankG_ = function () { const g = orig.apply(this, arguments); given = g.passed.slice(); return g; };
    let out;
    try { out = rt.ovRetrieve_(c, w.data.wishes[0].query, cfg, { sources: rt.RAG_SOURCES_, exclude: [] }); } finally { rt.ovRerankG_ = orig; }
    assert.ok(out.ms.legacy >= 0 && out.rr.orig, 'alter Weg mit eigenem Reranker läuft');
    assert.ok(given && given.length === rt.OV_GEMINI_TOP_, 'an Gemini übergeben: ' + (given && given.length));
    same(out.found.candidates, given);
    same(out.found.candidates, out.found.ov.passed);
    same(out.found.candidates, out.found.ov.fused.slice(0, rt.OV_GEMINI_TOP_));
    const legacy = c.retriever.search(w.data.wishes[0].query, { sources: rt.RAG_SOURCES_, exclude: [] });
    assert.notStrictEqual(JSON.stringify(out.found.candidates), JSON.stringify(legacy.candidates), 'Gegenprobe: die alte Suche hat andere Kandidaten');
  });
};

function w0() { return world({ fullSteps: true }); }
