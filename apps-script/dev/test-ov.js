// Tests für den Nachtlauf (Ov.gs, OvChannels.gs, OvOptimize.gs, OvReport.gs) in der schweren Testwelt (dev/ovworld.js).
// Die Zahlen hier sind keine Qualitätsaussage: Vertex ist nachgebildet. Geprüft wird das Verhalten.
'use strict';
const assert = require('assert');
const { ovWorld } = require('./ovworld');

const FOLDER = 'ov-ordner-0001';

/** Welt mit festem Lauf-Kennzeichen (gleiche Zufallsauswahl in zwei Welten) und kleinen Etappen. */
function world(opts) {
  const w = ovWorld(Object.assign({ n: 110 }, opts || {}));
  w.rt.Utilities.getUuid = () => 'fest-0001';
  w.rt.EVAL_V3_ = { wishes: 300, pairs: 30, neu: 6, streams: 6 };
  if (!(opts && opts.fullSteps)) {
    // kleine Etappen: jede Phase braucht mehrere Läufe (wie bei 2000 Tickets in 270 Sekunden)
    const steps = w.rt.OV_STEPS_;
    ['RETRIEVAL_CACHE', 'BUILD', 'BUILD_RANKS'].forEach((p) => {
      const orig = steps[p];
      steps[p] = (c, st) => { let k = 0; const n = p === 'BUILD' ? 2 : 12; return orig(c, st, { valueOf: () => (k++ < n ? Infinity : 0) }); };
    });
    const evalRun = w.rt.evalRun_;
    w.rt.evalRun_ = (c, o) => { let k = 0; return evalRun(c, Object.assign({}, o, { deadline: { valueOf: () => (k++ < 30 ? Infinity : 0) } })); };
  }
  return w;
}
const phases = (st) => st.log.map((l) => / ([A-Z_]+): /.exec(l)[1]);
const outcome = (st) => JSON.stringify({ phase: st.phase, error: st.error || null, winner: st.winner && st.winner.name, val: st.valResult && [st.valResult.verdict, st.valResult.b.metrics.wish10],
  lock: st.lockResult && st.lockResult.verdict, act: st.activation && [st.activation.ok, st.activation.name], build: st.build && [st.build.at, st.build.made] });

const BASE = { w: { lex: 1, vec: 1, card: 0.5, lexW: 2, vecW: 2, vecP: 0.5 }, k: 10, depth: 60, pool: 0, fin: 'g', wr: 1 };
/** Welt mit aktivem Suchweg wie heute in QAS (Gemini-Reranker über die Fusion), ohne Aufbau. */
function rankWorld(opts) {
  const w = world(Object.assign({ n: 300 }, opts || {}));
  // genug Fälle je Schutzkennzahl (mindestens 10 je Hälfte) und eine nicht leere Lockbox v4
  w.rt.EVAL_V3_ = { wishes: 300, pairs: 60, neu: 40, streams: 40 };
  w.faults.rankDown = true; // wie im Projekt: Ranking API 403
  const store = w.rt.buildContainer().store;
  store.write_('reqalign-ov-active.json', { v: 1, cfg: BASE, name: w.rt.ovCfgName_(BASE), at: '2026-12-09T08:00:00Z', run: 'vorher', prev: null });
  store.save();
  w.rt.CacheService.getScriptCache().remove('ov:active');
  return w;
}

module.exports = function (test) {
  let ref = null; // Referenzlauf (ganze Kette mit Aufbau), von mehreren Tests genutzt
  const refWorld = () => {
    if (!ref) {
      const w = world({ rankMax: 100 });
      w.rt.OV_TARGET_ = 1.01; // Ziel unerreichbar: der Aufbau (Doc2Query) läuft sicher
      const ix0 = w.file('reqalign-ix-active.json');
      w.rt.overnightStart();
      const paused = w.rt.PropertiesService.getScriptProperties().getProperty('OV_PAUSE_BIS');
      const syncWhile = w.rt.abgleich();
      const r = w.run(400);
      ref = { w, r, ix0, paused, syncWhile };
    }
    return ref;
  };

  test('Nachtlauf: ganze Kette in Etappen bis DONE, mit Aufbau, Validierung, Lockbox, Aktivierung und Bericht', () => {
    const { w, r, ix0, paused, syncWhile } = refWorld(), st = r.st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log));
    assert.ok(!st.error, st.error);
    const ph = phases(st);
    ['PRECHECK', 'BASELINE', 'RETRIEVAL_CACHE', 'SCREENING', 'OPTIMIZATION', 'BUILD', 'BUILD_RANKS', 'FINALISTS', 'VALIDATION', 'LOCKBOX', 'ACTIVATE', 'REPORT']
      .forEach((p) => assert.ok(ph.includes(p), 'Phase ' + p + ' fehlt: ' + ph.join(' ')));
    assert.ok(r.runs >= 15, 'in vielen Etappen: ' + r.runs);
    assert.ok(ph.filter((p) => p === 'RETRIEVAL_CACHE').length >= 3 && ph.filter((p) => p === 'BUILD').length >= 2, 'Zwischenspeicher und Aufbau über mehrere Etappen');
    // Prüfung vorab: gemessener Bestand, Paketgröße der Ranking API (1000 und 200 abgelehnt → 100)
    assert.ok(st.inv.docs > 100 && st.inv.len[1] > 0 && st.api.emb && st.api.llm, JSON.stringify(st.inv));
    assert.strictEqual(st.api.rank, 100, 'größere Pakete lehnt die nachgebildete API ab');
    assert.ok(w.log.rank > 0 && w.log.rankRecords / w.log.rank <= 100);
    // Aufbau über alle Jira-Tickets, nicht nur die Ziele der Prüfwünsche
    const jira = w.data.tickets.length;
    assert.strictEqual(st.build.at, jira);
    assert.ok(st.build.made === jira && st.build.queries === 3 * jira, JSON.stringify(st.build));
    // Kein Prüfwunsch fließt in die Anreicherung: Doc2Query-Aufrufe enthalten keinen Wunschtext
    const d2q = w.log.prompts.filter((p) => /Unten stehen Tickets aus einem IT-Projekt/.test(p));
    assert.ok(d2q.length >= jira / 3);
    w.data.wishes.forEach((x) => d2q.forEach((p) => assert.ok(p.indexOf(x.query.slice(0, 40)) < 0, 'Wunsch im Aufbau: ' + x.id)));
    // Lockbox erst nach der Validierung, genau einmal im Verlauf vermerkt
    assert.ok(ph.lastIndexOf('VALIDATION') < ph.indexOf('LOCKBOX'));
    const hist = w.file('reqalign-eval.json');
    assert.strictEqual(hist.lockbox.filter((x) => x.ov).length, 1);
    // Aktiviert: Datei atomar, die App nutzt dieselbe Suche wie die Messung
    assert.ok(st.activation.ok, JSON.stringify(st.activation));
    const act = w.file('reqalign-ov-active.json');
    assert.strictEqual(act.name, st.winner.name);
    assert.strictEqual(act.prev, null);
    const res = JSON.parse(w.rt.apiRequest('POST', '/abgleich', { text: [w.data.wishes[0].query] })).ctx.result;
    assert.strictEqual(res.search.ov, st.winner.name, 'die App sucht mit der aktivierten Einstellung');
    // Während des Laufs: Abgleich pausiert, Index unverändert; danach Pause aufgehoben, kein Auslöser übrig
    assert.ok(Number(paused) > Date.now() && syncWhile && syncWhile.paused, JSON.stringify(syncWhile));
    assert.deepStrictEqual(w.file('reqalign-ix-active.json'), ix0, 'kein Teilindex aktiviert');
    assert.strictEqual(w.rt.PropertiesService.getScriptProperties().getProperty('OV_PAUSE_BIS'), null);
    assert.strictEqual(w.triggers().length, 0);
    // Nur lesend an Jira und Confluence
    assert.deepStrictEqual(w.log.writes, []);
  });

  test('Nachtlauf: Rangfolge im Zwischenspeicher (offline) gleich der Suche der App (online) für die Gewinner-Einstellung', () => {
    const { w } = refWorld(), st = w.state(), rt = w.rt;
    const c = rt.buildContainer(), data = rt.ovLoadCases_(c, st), cfg = st.winner.cfg;
    const head = w.file('reqalign-ov-cache-0.json');
    const off = rt.ovEvaluate_(cfg, data.cases);
    let checked = 0;
    data.cases.slice(0, 12).forEach((cs, i) => {
      const src = head.cases.find((x) => x.id === cs.id);
      const on = rt.ovRetrieve_(rt.buildContainer(), src.text, cfg, { sources: rt.RAG_SOURCES_, exclude: src.hide });
      const posOn = on.res.order.indexOf(src.target) + 1;
      assert.strictEqual(posOn, off.per[i], 'Fall ' + cs.id + ': offline ' + off.per[i] + ', online ' + posOn);
      checked += 1;
    });
    assert.strictEqual(checked, 12);
  });

  test('Nachtlauf: Bericht ist teilbar (Selbstprüfung, keine Titel, Nummern oder Wünsche), Status nennt Phase und Budget', () => {
    const { w } = refWorld();
    const text = w.rt.overnightReport();
    assert.ok(/Selbstprüfung/.test(text) && /Gewinner|Einstellung/.test(text), text.slice(0, 400));
    assert.ok(!/\bADF-\d+\b/.test(text), 'keine Ticketnummer');
    w.data.tickets.forEach((t) => assert.ok(text.indexOf(t.summary) < 0, 'kein Titel'));
    w.data.wishes.forEach((x) => assert.ok(text.indexOf(x.query.slice(0, 30)) < 0, 'kein Wunsch'));
    const check = w.rt.diagSelfCheck_(text);
    assert.strictEqual(check.text, text, 'Selbstprüfung ändert nichts mehr');
    const status = w.rt.overnightStatus();
    assert.ok(/DONE/.test(status), status);
  });

  test('Nachtlauf: Abbruch durch Google in jeder Phase (nichts gespeichert, nur der Wächter bleibt): gleiches Ergebnis wie ohne Abbruch', () => {
    const { w: wr } = refWorld();
    const w = world({ rankMax: 100 });
    w.rt.OV_TARGET_ = 1.01;
    const killed = new Set(['PRECHECK']);
    const snap0 = JSON.parse(JSON.stringify(w.drive[FOLDER]));
    w.rt.overnightStart();
    // schon die erste Etappe bricht ab: gesichert ist nur der leere Lauf (Phase PRECHECK)
    const st0 = w.state();
    assert.strictEqual(st0.phase, 'BASELINE');
    w.drive[FOLDER].splice(0, w.drive[FOLDER].length, ...snap0);
    const store0 = w.rt.buildContainer().store;
    store0.write_('reqalign-ov-state.json', Object.assign({}, st0, { phase: 'PRECHECK', log: st0.log.slice(0, 1), prechecked: false, runs: 0 }));
    store0.save();
    let runs = 0;
    while (w.triggers().length && runs < 500) {
      const st = w.state(), p = st.phase;
      if (!killed.has(p) && p !== 'DONE') {
        killed.add(p);
        const snap = JSON.parse(JSON.stringify(w.drive[FOLDER]));
        const props = Object.assign({}, w.rt.PropertiesService.getScriptProperties().getProperties());
        w.rt.overnightWeiter();
        // Google bricht die Ausführung ab, bevor sie speichert: Drive und Eigenschaften wie vorher, nur der Wächter-Auslöser steht
        w.drive[FOLDER].splice(0, w.drive[FOLDER].length, ...snap);
        const sp = w.rt.PropertiesService.getScriptProperties();
        Object.keys(sp.getProperties()).forEach((k) => { if (!(k in props)) sp.deleteProperty(k); });
        Object.keys(props).forEach((k) => sp.setProperty(k, props[k]));
        w.rt.CacheService.getScriptCache().remove('ov:active');
        w.rt.__triggers.length = 0;
        w.rt.ScriptApp.newTrigger('overnightWeiter').timeBased().after(w.rt.OV_GUARD_MS_).create();
      } else w.rt.overnightWeiter();
      runs += 1;
    }
    const st = w.state();
    ['PRECHECK', 'BASELINE', 'RETRIEVAL_CACHE', 'SCREENING', 'OPTIMIZATION', 'BUILD', 'BUILD_RANKS', 'FINALISTS', 'VALIDATION', 'LOCKBOX', 'ACTIVATE', 'REPORT']
      .forEach((p) => assert.ok(killed.has(p), 'Abbruch in ' + p + ' nicht geprüft'));
    assert.strictEqual(outcome(st), outcome(wr.state()), 'Abbrüche ändern das Ergebnis nicht');
    assert.strictEqual(w.file('reqalign-eval.json').lockbox.filter((x) => x.ov).length, 1, 'Lockbox trotz Abbruch nur einmal vermerkt');
  });

  test('Nachtlauf: Quote (429) und Überlast pausieren mit wachsender Wartezeit und laufen danach weiter', () => {
    const w = world();
    w.rt.overnightStart();
    w.run(400, (st) => st.phase === 'RETRIEVAL_CACHE');
    w.faults.rank429 = 1e9;
    const waits = [];
    for (let i = 0; i < 3; i++) { w.rt.overnightWeiter(); waits.push(w.triggers()[0].after); }
    assert.deepStrictEqual(waits, [120000, 300000, 600000], 'Wartezeit 2, 5, 10 Minuten');
    assert.ok(/Quote oder Überlast/.test(w.state().log.join('\n')));
    w.faults.rank429 = 0;
    const st = w.run(400).st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.ok(!st.error && st.quota === 0);
  });

  test('Nachtlauf: Quote in Validierung und Lockbox zählt keinen Fall und keinen Stillstand; Lauf endet gleich', () => {
    const ref = world(); ref.rt.overnightStart(); const r0 = ref.run(600).st;
    const w = world();
    w.rt.overnightStart();
    w.run(600, (st) => st.phase === 'VALIDATION');
    for (let i = 0; i < 8; i++) { w.faults.rank429 = 1e9; w.rt.overnightWeiter(); }
    let st = w.state();
    assert.strictEqual(st.phase, 'VALIDATION', JSON.stringify(st.log.slice(-12)));
    assert.strictEqual(st.stall, 0);
    w.faults.rank429 = 0;
    w.run(600, (s) => s.phase === 'LOCKBOX');
    w.faults.rank429 = 1e9; w.rt.overnightWeiter(); w.rt.overnightWeiter(); w.faults.rank429 = 0;
    st = w.run(600).st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.deepStrictEqual(st.valResult.main, r0.valResult.main, 'Validierung wie ohne Quote');
    assert.strictEqual(!!(st.activation && st.activation.ok), !!(r0.activation && r0.activation.ok));
  });

  test('Nachtlauf: harte Kostengrenze beendet den Lauf ohne Aktivierung; Ranking-Abfragen werden je 100 Datensätze gezählt', () => {
    const w = world();
    w.rt.OV_COST_MAX_ = { rq: 60, llm: 1e9 };
    w.rt.overnightStart();
    const st = w.run(600).st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.ok(st.costStop, 'Kostengrenze gemeldet');
    assert.ok(!(st.activation && st.activation.ok), 'nichts aktiviert');
    assert.ok(st.usage.rq >= 60 && st.usage.rq < 60 + 200, 'gezählt: ' + st.usage.rq);
    assert.ok(st.log.some((l) => /Kostengrenze erreicht/.test(l)));
  });

  test('Nachtlauf: Ranking API ganz gesperrt (403): Lauf läuft ohne sie durch, nur Einstellungen ohne Ranking API', () => {
    const w = world();
    w.faults.rankDown = true;
    w.rt.overnightStart();
    const st = w.run(600).st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.ok(!st.error, st.error);
    assert.strictEqual(st.api.rank, 0);
    assert.ok(st.optCases >= 20, JSON.stringify(st.log));
    if (st.winner) assert.strictEqual(st.winner.cfg.fin, 'f');
    assert.ok(st.log.some((l) => /HTTP \d{3}/.test(l)), 'HTTP-Code sichtbar: ' + st.log[0]);
  });

  test('Nachtlauf: ohne Ranking API, danach overnightMitGemini: Gewinner mit Gemini-Reranker validiert, Lockbox, Aktivierung, keine Ranking-Aufrufe', () => {
    const w = world();
    w.faults.rankDown = true;
    w.rt.overnightStart();
    let st = w.run(600).st;
    assert.strictEqual(st.phase, 'DONE');
    assert.ok(st.winner, JSON.stringify(st.log.slice(-6)));
    const rank0 = w.log.rank;
    w.rt.overnightMitGemini();
    st = w.run(600).st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.strictEqual(st.winner.cfg.fin, 'g');
    assert.ok(st.lockResult, 'Lockbox gelaufen: ' + JSON.stringify(st.log.slice(-6)));
    assert.ok(st.lockResult.b.n <= 100 || st.lockResult.b.cases <= 100, 'höchstens 100 Fälle');
    assert.strictEqual(w.log.rank, rank0, 'keine Ranking-Aufrufe');
    assert.ok(st.usage.llm > 0 && st.usageBefore);
    if (st.activation && st.activation.ok) {
      const out = w.rt.ragAnalyse_(w.rt.buildContainer(), 'Bitte den Lieferschein in Polen anpassen', 'pruefen', {});
      assert.ok(out.hits.length >= 0 && out.search.ov === st.winner.name);
    }
  });

  test('Nachtlauf: Gemini liefert kein JSON: Lauf endet sauber ohne Wunsch-Karte und Aufbau, App unverändert nutzbar', () => {
    const w = world();
    w.rt.OV_TARGET_ = 1.01;
    w.faults.llmBad = true;
    w.rt.overnightStart();
    const st = w.run(500).st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-8)));
    assert.ok(!st.error, st.error);
    const head = w.file('reqalign-ov-cache-1.json');
    assert.ok(Object.values(head.cases).every((x) => !x.card && !x.parts), 'keine erfundene Karte oder Zerlegung');
    if (st.build) assert.strictEqual(st.build.made, 0, 'unbrauchbare Antworten ergeben keinen Aufbau');
    const res = JSON.parse(w.rt.apiRequest('POST', '/abgleich', { text: [w.data.wishes[1].query] })).ctx;
    assert.ok(res.result && Array.isArray(res.result.hits), JSON.stringify(res).slice(0, 300));
  });

  test('Nachtlauf: Gemini fällt im Aufbau ganz aus: Aufbau wird nach sechs Etappen ohne Fortschritt übersprungen, Rest läuft', () => {
    const w = world();
    w.rt.OV_TARGET_ = 1.01;
    w.rt.overnightStart();
    w.run(400, (st) => st.phase === 'BUILD');
    w.faults.llmDown = true;
    const st = w.run(500).st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-8)));
    assert.ok(st.buildFailed && !st.error, JSON.stringify(st.log.slice(-10)));
    assert.ok(/keine Fortschritte in 6 Etappen/.test(st.log.join('\n')));
    assert.ok(!st.winner || !w.rt.ovNeeds_(st.winner.cfg).B, 'ohne Aufbau keine Aufbau-Wege');
  });

  test('Nachtlauf: Sperre belegt (zweiter Auslöser, Abgleich): Etappe wartet, nichts doppelt; zweiter Start legt keinen neuen Lauf an', () => {
    const w = world();
    w.rt.overnightStart();
    const id = w.state().id, at0 = JSON.stringify(w.state());
    const lock = w.rt.LockService.getScriptLock;
    w.rt.LockService.getScriptLock = () => ({ tryLock: () => false, releaseLock: () => {} });
    assert.strictEqual(w.rt.overnightWeiter(), null);
    assert.strictEqual(JSON.stringify(w.state()), at0, 'Stand unverändert');
    assert.strictEqual(w.triggers().length, 1, 'genau ein Auslöser für den nächsten Versuch');
    assert.strictEqual(w.rt.overnightStart(), null);
    w.rt.LockService.getScriptLock = lock;
    w.rt.overnightStart();
    assert.strictEqual(w.state().id, id, 'laufender Nachtlauf bleibt');
    assert.strictEqual(w.triggers().length, 1);
  });

  test('Nachtlauf: ohne Index oder ohne Prüfwünsche bricht er mit klarer Meldung ab, gibt den Abgleich frei, plant nichts', () => {
    [[{ noIndex: true }, /Kein Suchindex/], [{ noWishes: true }, /Keine Prüfwünsche/]].forEach(([o, rx]) => {
      const w = world(o);
      let err = null;
      try { w.rt.overnightStart(); w.run(20); } catch (e) { err = e; }
      assert.ok(err && rx.test(err.message), String(err && err.message));
      const st = w.state();
      assert.ok(st.phase === 'DONE' && rx.test(st.error), JSON.stringify(st.log));
      assert.strictEqual(w.triggers().length, 0);
      assert.strictEqual(w.rt.PropertiesService.getScriptProperties().getProperty('OV_PAUSE_BIS'), null);
    });
  });

  test('Nachtlauf: anhalten und fortsetzen; kaputte Stand-Datei; Zeitbudget abgelaufen: Abschluss ohne Aktivierung', () => {
    const w = world();
    w.rt.overnightStart();
    w.run(400, (st) => st.phase === 'SCREENING');
    w.rt.overnightStop();
    assert.strictEqual(w.triggers().length, 0);
    assert.strictEqual(w.rt.PropertiesService.getScriptProperties().getProperty('OV_PAUSE_BIS'), null);
    assert.ok(w.state().stopped);
    w.rt.overnightResume();
    // Zeitbudget vorbei, bevor validiert wurde: Bericht, keine Aktivierung
    const f = w.drive[FOLDER].find((x) => x.name === 'reqalign-ov-state.json'), st0 = JSON.parse(f.text);
    st0.endAt = Date.now() - 1000;
    f.text = JSON.stringify(st0);
    const st = w.run(400).st;
    assert.strictEqual(st.phase, 'DONE');
    assert.ok(/Zeitbudget erreicht/.test(st.log.join('\n')));
    assert.ok(!st.activation && !w.file('reqalign-ov-active.json'), 'nichts aktiviert');
    // kaputte Stand-Datei: der Auslöser versucht es später wieder, ein neuer Start überschreibt sie
    f.text = '{kaputt';
    w.rt.PropertiesService.getScriptProperties().setProperty('OV_PAUSE_BIS', String(Date.now() + 3600000));
    w.rt.ScriptApp.newTrigger('overnightWeiter').timeBased().after(60000).create();
    assert.strictEqual(w.rt.overnightWeiter(), null);
    assert.strictEqual(w.triggers()[0].after, 300000);
    w.rt.overnightStart();
    assert.ok(w.state().phase === 'BASELINE' && w.state().runs === 1 && w.triggers().length === 1, 'neuer Lauf');
  });

  test('Nachtlauf: Rauchtest scheitert → automatisch zurück; overnightRollback von Hand; kaputte Aktiv-Datei → heutiger Weg', () => {
    const w = world();
    w.rt.overnightStart();
    w.run(400, (st) => st.phase === 'ACTIVATE');
    if (w.state().phase !== 'ACTIVATE') return assert.fail('kein Gewinner zum Aktivieren: ' + JSON.stringify(w.state().log.slice(-5)));
    const active = w.rt.ovActiveCfg_;
    w.rt.ovActiveCfg_ = (c) => (c.ovActive = null); // frischer Container sieht die neue Einstellung nicht
    w.run(5);
    w.rt.ovActiveCfg_ = active;
    let st = w.state();
    assert.ok(st.activation && st.activation.ok === false && /Zurückgeschaltet/.test(st.activation.note), JSON.stringify(st.activation));
    assert.strictEqual(w.file('reqalign-ov-active.json').cfg, null, 'heutiger Weg aktiv');
    // von Hand: auf eine gültige Einstellung schalten, dann zurück
    const store = w.rt.buildContainer().store;
    store.write_('reqalign-ov-active.json', { v: 1, cfg: st.winner.cfg, name: st.winner.name, prev: null });
    store.save();
    w.rt.CacheService.getScriptCache().remove('ov:active');
    const ask = () => JSON.parse(w.rt.apiRequest('POST', '/abgleich', { text: [w.data.wishes[2].query] })).ctx.result.search.ov;
    assert.strictEqual(ask(), st.winner.name);
    assert.ok(/heutigen Weg/.test(w.rt.overnightRollback().note));
    assert.strictEqual(ask(), null, 'nach dem Zurückschalten sofort der heutige Weg');
    // beschädigte oder unsinnige Aktiv-Datei: die App sucht weiter mit dem heutigen Weg
    const f = w.drive[FOLDER].find((x) => x.name === 'reqalign-ov-active.json');
    f.text = '{kaputt';
    w.rt.CacheService.getScriptCache().remove('ov:active');
    assert.strictEqual(ask(), null);
    f.text = JSON.stringify({ v: 1, cfg: { w: { gibtsnicht: 5 }, k: 60, depth: 60, pool: 60, fin: 'r', wr: 1 } });
    w.rt.CacheService.getScriptCache().remove('ov:active');
    assert.strictEqual(ask(), null);
  });

  test('Nachtlauf: Lockbox nur einmal; zweiter Lauf endet vor der Lockbox ohne Aktivierung, außer OV_LOCKBOX_WIEDER = ja', () => {
    const w = world();
    w.rt.overnightStart();
    let st = w.run(500).st;
    assert.ok(st.lockResult, 'erster Lauf öffnet die Lockbox: ' + JSON.stringify(st.log.slice(-5)));
    const act0 = JSON.stringify(w.file('reqalign-ov-active.json'));
    w.rt.Utilities.getUuid = () => 'fest-0002';
    w.rt.overnightStart();
    st = w.run(500).st;
    assert.ok(st.lockboxUsed && !st.lockResult && !st.activation, JSON.stringify(st.log.slice(-5)));
    assert.strictEqual(JSON.stringify(w.file('reqalign-ov-active.json')), act0, 'Aktivierung unverändert');
    assert.ok(/Lockbox wurde schon geöffnet/.test(st.log.join('\n')));
    w.rt.PropertiesService.getScriptProperties().setProperty('OV_LOCKBOX_WIEDER', 'ja');
    w.rt.Utilities.getUuid = () => 'fest-0003';
    w.rt.overnightStart();
    st = w.run(500).st;
    assert.ok(st.lockResult, 'mit Freigabe ein zweites Mal');
    assert.strictEqual(w.file('reqalign-eval.json').lockbox.filter((x) => x.ov).length, 2);
  });
  // ---------- Ranking-Lauf (OvRank.gs) ----------
  let rankRef = null;
  const rankRefWorld = () => {
    if (!rankRef) { const w = rankWorld(); w.faults.v1Noise = true; w.rt.overnightRankingStart(); rankRef = { w, r: w.run(800) }; }
    return rankRef;
  };

  test('Ranking-Lauf: Kette bis DONE (Vorprüfung, Auswahl, Validierung, Lockbox v4), wählt das bessere Modell, Ranking API gesperrt (403)', () => {
    const { w, r } = rankRefWorld(), st = r.st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-8)));
    assert.ok(!st.error, st.error);
    assert.strictEqual(st.kind, 'rank');
    const ph = phases(st);
    ['R_PRE', 'R_CASES', 'R_POINT', 'R_SEL', 'VALIDATION', 'REPORT'].forEach((p) => assert.ok(ph.includes(p), 'Phase ' + p + ' fehlt: ' + ph.join(' ')));
    assert.ok(!ph.includes('BUILD') && !ph.includes('RETRIEVAL_CACHE'), 'kein Neuaufbau');
    assert.ok(Object.keys(st.models).length >= 2 && Object.values(st.models).every((m) => m.ok), JSON.stringify(st.models));
    const sel = st.selResult;
    assert.ok(sel && sel.win && sel.ref && sel.n >= 10, JSON.stringify(sel));
    assert.ok(sel.win.wish10 >= sel.ref.wish10, 'Gewinner nicht schlechter als die heutige Einstellung');
    assert.ok(st.winner.cfg.rm === 'gemini-3.8-flash' || st.winner.cfg.lm === 'gemini-3.8-flash', 'in der Testwelt ist 3.8 klar besser: ' + st.winner.name);
    assert.strictEqual(st.winner.cfg.one, true, 'alter zweiter Reranker entfällt');
    assert.ok((w.log.models['gemini-3.8-flash'] || 0) > 0 && (w.log.models['gemini-3.5-flash-lite'] || 0) > 0, JSON.stringify(w.log.models));
    assert.ok(st.usage.usd > 0 && st.usage.usd < st.cap.usd, 'Kosten gezählt: ' + st.usage.usd);
    // Validierung: alle Pflicht-Schutzkennzahlen gemessen (fehlend wäre abgelehnt)
    assert.ok(st.valResult, JSON.stringify(st.log.slice(-6)));
    if (process.env.OV_SHOW) console.log(st.log.join('\n') + '\n' + JSON.stringify({ sel: sel.top, win: sel.win, ref: sel.ref, val: st.valResult.verdict, lock: st.lockResult && st.lockResult.verdict, act: st.activation, usd: st.usage.usd, llm: st.usage.llm }));
    assert.deepStrictEqual(st.valResult.missing || [], [], 'Schutzkennzahl fehlt: ' + st.valResult.verdict);
    assert.ok(st.lockResult && st.activation && st.activation.ok, 'schwacher alter Reranker: neuer Weg gewinnt und wird aktiviert: ' + JSON.stringify(st.log.slice(-4)));
    assert.ok(w.file('reqalign-eval.json').lockbox.some((x) => x.set === 'v4'), 'Lockbox v4 im Verlauf');
    assert.ok(w.log.writes.length === 0, 'nichts an Jira oder Confluence geschrieben');
  });

  test('Ranking-Lauf: Kandidaten sind genau die an Gemini übergebenen Tickets; Trichter K und M', () => {
    const { w } = rankRefWorld(), rt = w.rt, c = rt.buildContainer();
    const cfg = Object.assign({}, BASE, { rv: 2, n: 20, one: true });
    const wish = w.data.wishes[0];
    const out = rt.ovRetrieve_(c, wish.query, cfg, { sources: rt.RAG_SOURCES_, exclude: [] });
    assert.strictEqual(out.found.candidates.length, 20);
    assert.deepStrictEqual(out.found.candidates, out.found.ov.passed);
    assert.deepStrictEqual(out.found.candidates, out.found.ov.fused.slice(0, 20));
    assert.strictEqual(out.ms.legacy, 0, 'kein zweiter Reranker');
    // Trichter: Ziel auf Rang 30 der Fusion → K; übergeben ohne Bewertung → M
    const ov = out.found.ov, keep = rt.evalFunnel_;
    rt.evalFunnel_ = () => ({ r: 0, s: 0 });
    try {
      const k = rt.evalFunnelOv_({ ov }, [], [], ov.fused[29], {}, null);
      assert.strictEqual(k.st, 'K'); assert.strictEqual(k.fr, 30);
      const sc = new Map(ov.scores); sc.delete(ov.passed[3]);
      assert.strictEqual(rt.evalFunnelOv_({ ov: Object.assign({}, ov, { scores: sc }) }, [], [], ov.passed[3], {}, null).st, 'M');
      assert.strictEqual(rt.evalFunnelOv_({ ov }, [], [], 'jira:GIBTSNICHT', {}, null).st, 'W');
    } finally { rt.evalFunnel_ = keep; }
  });

  test('Ranking-Lauf: fehlende Schutzkennzahl zählt als nicht bestanden', () => {
    const rt = world().rt;
    const cmp = { guards: [{ name: 'wish1', a: 0.5, b: 0.6, bad: false }], main: { better: 20, worse: 2, p: 0.001 } };
    const res = rt.ovAccept_(cmp, 'dev', ['wish1', 'ms_full_p95']);
    assert.strictEqual(res.accept, false);
    assert.deepStrictEqual(res.missing, ['ms_full_p95']);
    assert.ok(/nicht gemessen/.test(res.verdict));
    assert.strictEqual(rt.ovAccept_(cmp, 'dev', ['wish1']).accept, true);
  });

  test('Ranking-Lauf: Modell nicht erreichbar (404) wird übersprungen, HTTP-Code im Protokoll, Lauf geht weiter', () => {
    const w = rankWorld();
    w.faults.modelDown = 'gemini-3.5-flash-lite';
    w.rt.overnightRankingStart();
    const st = w.run(800, (s) => s.phase === 'R_SEL' || s.phase === 'VALIDATION').st;
    assert.ok(!st.error, st.error);
    assert.strictEqual(st.models['gemini-3.5-flash-lite'].ok, false);
    assert.ok(/HTTP 404/.test(st.models['gemini-3.5-flash-lite'].note), st.models['gemini-3.5-flash-lite'].note);
    assert.ok(st.models['gemini-3.8-flash'].ok);
  });

  test('Ranking-Lauf: harte Kostengrenze beendet ohne Aktivierung; heutiger Suchweg bleibt aktiv', () => {
    const w = rankWorld();
    w.rt.OVR_CAP_ = { llm: 120, usd: 65 };
    w.rt.overnightRankingStart();
    const st = w.run(800).st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.ok(st.costStop, 'Kostengrenze gemeldet: ' + JSON.stringify(st.log.slice(-4)));
    assert.ok(!(st.activation && st.activation.ok));
    assert.deepStrictEqual(w.file('reqalign-ov-active.json').cfg, BASE);
  });

  test('Ranking-Lauf: Bericht teilbar (Selbstprüfung ohne Ersetzung); nach Aktivierung führt overnightRollback zurück auf den Stand vorher', () => {
    const { w } = rankRefWorld(), st = w.state();
    const text = w.rt.overnightReport();
    assert.strictEqual(w.rt.diagSelfCheck_(text).text, text, 'Selbstprüfung ändert nichts');
    assert.ok(/Ranking|Reranker/.test(text), text.slice(0, 300));
    w.data.wishes.forEach((x) => assert.ok(text.indexOf(x.query.slice(0, 30)) < 0, 'kein Wunsch'));
    if (st.activation && st.activation.ok) {
      assert.strictEqual(w.file('reqalign-ov-active.json').name, st.winner.name);
      w.rt.overnightRollback();
      assert.deepStrictEqual(w.file('reqalign-ov-active.json').cfg, BASE, 'zurück auf den aktiven Stand vor dem Lauf');
    } else assert.deepStrictEqual(w.file('reqalign-ov-active.json').cfg, BASE, 'nicht aktiviert: Stand vorher bleibt');
  });
  test('Ranking-Lauf: Lockbox v4 nur einmal; zweiter Ranking-Lauf endet vor der Lockbox ohne Aktivierung', () => {
    const { w } = rankRefWorld();
    const store = w.rt.buildContainer().store;
    store.write_('reqalign-ov-active.json', { v: 1, cfg: BASE, name: w.rt.ovCfgName_(BASE), at: '2026-12-09T08:00:00Z', prev: null });
    store.save();
    w.rt.CacheService.getScriptCache().remove('ov:active');
    w.rt.Utilities.getUuid = () => 'fest-0009';
    w.rt.overnightRankingStart();
    const st = w.run(800).st;
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-5)));
    assert.ok(st.lockboxUsed && !st.lockResult && !(st.activation && st.activation.ok), JSON.stringify(st.log.slice(-5)));
    assert.deepStrictEqual(w.file('reqalign-ov-active.json').cfg, BASE);
  });
};

module.exports.world = world;
module.exports.rankWorld = rankWorld;
module.exports.BASE = BASE;
module.exports.phases = phases;
