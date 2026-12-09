// Auflagen des Prüf-Rats, Teil A (Ov.gs, Measure.gs): Annahmeregel, Lockbox v4, Kosten je Etappe, Aktivierung, Zugriff.
'use strict';
const assert = require('assert');
const { world, rankWorld, BASE, phases } = require('./test-ov');

/** Vergleich wie qualPaired3_ ihn liefert, mit frei wählbaren Schutzkennzahlen. */
function cmpOf(rt, better, worse, guards) {
  return { main: { better, worse, p: rt.qualSignP_(better, worse) }, guards: guards || [], low: null, human: null };
}
const row = (name, n) => ({ name, row: { n, better: 0, worse: 0 }, bad: false });
const ms = (name, a, b) => ({ name, a, b, bad: false });
const props = (rt) => rt.PropertiesService.getScriptProperties();

/** Einen Lauf eine Etappe weiter bringen und die Frist sehen, die die Phase bekommt. */
function peekStep(w, fn) {
  const ph = w.state().phase, orig = w.rt.OV_STEPS_[ph];
  w.rt.OV_STEPS_[ph] = (c, st, d) => { fn(d, st); return orig(c, st, d); };
  try { w.rt.overnightWeiter(); } finally { w.rt.OV_STEPS_[ph] = orig; }
}

module.exports = function (test) {
  // ---------- A1 Annahmeregel ----------
  test('Rat A: A1a Laufzeit 0, NaN oder unendlich gilt als nicht gemessen', () => {
    const rt = world().rt, req = ['ms_p95', 'ms_full_p95'];
    [[0, 900], [900, 0], [NaN, 900], [900, Infinity], [null, 900], [-5, 900]].forEach(([a, b]) => {
      const res = rt.ovAccept_(cmpOf(rt, 20, 2, [ms('ms_p95', a, b), ms('ms_full_p95', 800, 900)]), 'dev', req, 10, { rank: true });
      assert.deepStrictEqual(res.missing, ['ms_p95'], a + '/' + b);
      assert.strictEqual(res.accept, false);
    });
    const ok = rt.ovAccept_(cmpOf(rt, 20, 2, [ms('ms_p95', 800, 900), ms('ms_full_p95', 800, 900)]), 'dev', req, 10, { rank: true });
    assert.strictEqual(ok.accept, true, ok.verdict);
  });

  test('Rat A: A1b dev verlangt mindestens 10 Fälle je Pflicht-Kennzahl; Lockbox meldet wenige Fälle als thin', () => {
    const rt = world().rt, req = ['wish1', 'new_false_all'];
    const dev9 = rt.ovAccept_(cmpOf(rt, 20, 2, [row('wish1', 50), row('new_false_all', 9)]), 'dev', req, rt.OVR_GUARD_MIN_, { rank: true });
    assert.strictEqual(rt.OVR_GUARD_MIN_, 10);
    assert.strictEqual(JSON.stringify(dev9.missing), JSON.stringify(['new_false_all']));
    assert.strictEqual(dev9.accept, false);
    assert.strictEqual(rt.ovAccept_(cmpOf(rt, 20, 2, [row('wish1', 50), row('new_false_all', 10)]), 'dev', req, 10, { rank: true }).accept, true);
    // Nachtlauf ohne minN: wie bisher (ein Fall reicht)
    assert.strictEqual(rt.ovAccept_(cmpOf(rt, 20, 2, [row('wish1', 50), row('new_false_all', 3)]), 'dev', req).accept, true);
    const lb = rt.ovAccept_(cmpOf(rt, 12, 2, [row('wish1', 50), row('new_false_all', 3)]), 'lockbox', req, 10, { rank: true });
    assert.strictEqual(lb.accept, true, lb.verdict);
    assert.strictEqual(JSON.stringify(lb.thin), JSON.stringify(['new_false_all']));
    const lb0 = rt.ovAccept_(cmpOf(rt, 12, 2, [row('wish1', 50), row('new_false_all', 0)]), 'lockbox', req, 10, { rank: true });
    assert.strictEqual(JSON.stringify(lb0.missing), JSON.stringify(['new_false_all']));
    assert.strictEqual(lb0.accept, false);
  });

  test('Rat A: A1c Lockbox des Ranking-Laufs braucht 8 Fälle mit Unterschied und einseitig p < 0,1; Nachtlauf unverändert', () => {
    const rt = world().rt;
    const lock = (b, w, rank) => rt.ovAccept_(cmpOf(rt, b, w), 'lockbox', [], 10, { rank }).accept;
    assert.strictEqual(lock(5, 2, true), false, 'nur 7 Fälle mit Unterschied');
    assert.strictEqual(lock(7, 4, true), false, 'Richtung allein reicht nicht (p zweiseitig 0,55)');
    assert.strictEqual(lock(9, 3, true), true, 'p zweiseitig 0,146 < 0,2');
    assert.strictEqual(lock(5, 2, false), true, 'Nachtlauf: Richtung reicht wie bisher');
    assert.strictEqual(lock(7, 4, false), true);
  });

  test('Rat A: A1d zweiter Versuch ohne one gilt auf dev nur mit p < 0,025 und ist gekennzeichnet', () => {
    const rt = world().rt, p = rt.qualSignP_(14, 4);
    assert.ok(p > 0.025 && p < 0.05, String(p));
    const first = rt.ovAccept_(cmpOf(rt, 14, 4, [row('wish1', 40)]), 'dev', ['wish1'], 10, { rank: true });
    assert.strictEqual(first.accept, true);
    const second = rt.ovAccept_(cmpOf(rt, 14, 4, [row('wish1', 40)]), 'dev', ['wish1'], 10, { rank: true, second: true });
    assert.strictEqual(second.accept, false);
    assert.strictEqual(second.second, true);
    assert.ok(/zweiter Versuch/.test(second.verdict), second.verdict);
    // ovAbPhase_ gibt den zweiten Versuch weiter (st.oneTried) und schreibt ihn in Ergebnis und Protokoll
    const run = (oneTried) => {
      const w = world(), rt2 = w.rt, c = rt2.buildContainer();
      rt2.qualAbStage_ = () => ({ done: true });
      rt2.qualPaired3_ = () => cmpOf(rt2, 14, 4, [row('wish1', 40)]);
      rt2.ovrRequired_ = () => ['wish1'];
      const arm = { run: { metrics: { wish10: 0.5 }, n: {}, per_case: {} } };
      const st = { kind: 'rank', id: 'r', phase: 'VALIDATION', base: BASE, winner: { cfg: Object.assign({}, BASE, { rv: 2 }), name: 'w' },
        val: { split: 'dev', probe: true, armA: arm, armB: arm } };
      if (oneTried) st.oneTried = { verdict: 'abgelehnt', bad: ['stream_wrong'] };
      const note = rt2.ovAbPhase_(c, st, Date.now() + 200000, 'dev');
      return { st, note };
    };
    const a = run(false);
    assert.ok(a.st.valResult.accept && a.st.phase === 'LOCKBOX' && !a.st.valResult.second, a.note);
    const b = run(true);
    assert.strictEqual(b.st.valResult.accept, false);
    assert.strictEqual(b.st.valResult.second, true);
    assert.strictEqual(b.st.phase, 'REPORT');
    assert.ok(/^Validierung \(zweiter Versuch\): /.test(b.note) && /zweiter Versuch/.test(b.st.valResult.verdict), b.note);
  });

  // ---------- A2 Lockbox v4 ----------
  test('Rat A: A2 Lockbox v4 nur sauber getrennt; Merker OV_LOCKBOX4 hält auch ohne Verlauf; lock3fp geht an die Messung', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    let seen = null;
    rt.qualAbStage_ = (c2, v) => { seen = v; return { done: false, note: 'läuft' }; };
    const mk = (id, fp) => ({ kind: 'rank', id, phase: 'LOCKBOX', base: BASE, winner: { cfg: BASE, name: 'w' }, lock4: { n: 50, w: 40, info: { fp } }, lock3fp: 'f3-' + id });
    const v4 = () => (rt.evalHistory_(c.store).lockbox || []).filter((x) => x.set === 'v4');
    // nicht sauber getrennt: nicht öffnen, nichts vermerken
    const s0 = mk('r0', 'gemischt');
    const n0 = rt.ovAbPhase_(c, s0, Date.now() + 200000, 'lockbox');
    assert.strictEqual(n0, 'Lockbox v4 nicht sicher getrennt (Fingerabdruck gemischt): keine Aktivierung');
    assert.strictEqual(s0.phase, 'REPORT');
    assert.strictEqual(s0.lock4Unsafe, 'gemischt');
    assert.ok(!s0.lock && seen === null && v4().length === 0 && !props(rt).getProperty('OV_LOCKBOX4'));
    // sauber: öffnen, Merker setzen, lock3fp im Zustand der Messung
    const s1 = mk('r1', 'ok');
    assert.strictEqual(rt.ovAbPhase_(c, s1, Date.now() + 200000, 'lockbox'), 'läuft');
    assert.strictEqual(seen.lock3fp, 'f3-r1');
    assert.strictEqual(seen.split, 'lockbox4');
    const mark = props(rt).getProperty('OV_LOCKBOX4');
    assert.ok(mark && !isNaN(Date.parse(mark)), String(mark));
    assert.strictEqual(v4().length, 1);
    // derselbe Lauf nach hartem Abbruch (st.lock nicht gesichert): eigener Merker sperrt nicht
    seen = null;
    assert.strictEqual(rt.ovAbPhase_(c, mk('r1', 'ok'), Date.now() + 200000, 'lockbox'), 'läuft');
    // anderer Lauf: gesperrt, auch wenn der Verlauf geleert ist
    const hist = rt.evalHistory_(c.store);
    hist.lockbox = [];
    c.store.write_(rt.EVAL_FILE_, hist);
    seen = null;
    const s2 = mk('r2', 'ok');
    assert.ok(/Lockbox wurde schon geöffnet/.test(rt.ovAbPhase_(c, s2, Date.now() + 200000, 'lockbox')));
    assert.strictEqual(s2.lockboxUsed, mark);
    assert.ok(s2.phase === 'REPORT' && seen === null);
    // Freigabe hebt einmal auf
    props(rt).setProperty('OV_LOCKBOX_WIEDER', 'ja');
    assert.strictEqual(rt.ovAbPhase_(c, mk('r3', 'ok'), Date.now() + 200000, 'lockbox'), 'läuft');
    assert.ok(!props(rt).getProperty('OV_LOCKBOX_WIEDER'));
    assert.ok(/Lockbox wurde schon geöffnet/.test(rt.ovAbPhase_(c, mk('r4', 'ok'), Date.now() + 200000, 'lockbox')));
  });

  // ---------- A3 Measure.gs ----------
  test('Rat A: A3 qualAbStage_ reicht lock3fp an evalRun_ weiter', () => {
    const w = world(), rt = w.rt, c = rt.buildContainer(), got = [];
    rt.evalRun_ = (c2, o) => { got.push(o); return { case_fp: 'x', planned: 1, next: null, carry: null, stopped: '', metrics: {}, per_case: {} }; };
    rt.qualAbStage_(c, { split: 'lockbox4', probe: true, ov: BASE, ovA: BASE, fp: null, limit: 0, lock3fp: 'f3-abc' });
    assert.ok(got.length >= 1 && got.every((o) => o.lock3fp === 'f3-abc'), JSON.stringify(got.map((o) => o.lock3fp)));
    got.length = 0;
    rt.qualAbStage_(c, { split: 'dev', probe: true, ov: BASE, ovA: BASE, fp: null, limit: 0 });
    assert.ok(got.length >= 1 && got.every((o) => o.lock3fp === null));
  });

  // ---------- A4 Kosten und Pause je Etappe ----------
  test('Rat A: A4a hart abgebrochene Etappe: Kosten geschätzt, st.open während der Etappe gesichert', () => {
    const w = rankWorld(), rt = w.rt;
    rt.overnightRankingStart();
    const st = w.state();
    assert.strictEqual(st.open, 0, 'nach normalem Ende zurückgesetzt');
    const usd0 = st.usage.usd;
    assert.ok(usd0 < 1, 'Grundlage: kleine Kosten, also greift das Minimum ' + usd0);
    st.open = Date.now() - 600000; st.runs = 2; st.usage.llm = 300;
    rt.ovSave_(rt.buildContainer().store, st);
    let during = null;
    peekStep(w, () => { during = w.state(); });
    assert.ok(during.open > 0 && during.open !== st.open, 'Etappe offen vermerkt, bevor die Phase läuft');
    assert.strictEqual(during.usage.lost, 1);
    assert.strictEqual(during.usage.llm, 450, 'llm + max(150, 300/2)');
    assert.strictEqual(during.usage.usd, Math.round((usd0 + 0.5) * 100) / 100, 'usd + max(0,5, usd/2)');
    const after = w.state();
    assert.strictEqual(after.open, 0);
    // Am Etappenende rechnet ovUsage_ usd aus den Tokens neu: die Schätzung muss erhalten bleiben
    assert.ok(after.usage.usd >= usd0 + 0.5 && after.usage.llm >= 450, JSON.stringify(after.usage));
    assert.ok(after.log.some((l) => /vorige Etappe abgebrochen, Kosten geschätzt/.test(l)));
  });

  test('Rat A: A4b/c Kostengrenze mitten in der Etappe beendet die Phase (Frist wird 0), Nachtlauf bekommt die Zahl', () => {
    const w = rankWorld(), rt = w.rt;
    rt.overnightRankingStart();
    const st = w.state(), cap = st.cap;
    assert.strictEqual(rt.ovCostNow_({ cap, usage: { llm: cap.llm - 5, usd: 0 } }), false);
    rt.PERF_.vx.llm_calls = 5;
    assert.strictEqual(rt.ovCostNow_({ cap, usage: { llm: cap.llm - 5, usd: 0 } }), true, 'laufende Etappe zählt mit');
    rt.PERF_.vx.llm_calls = 0;
    let before = null, hit = null, qual = null, back = null;
    peekStep(w, (d) => {
      before = +d;
      rt.PERF_.vx.llm_calls = cap.llm;
      hit = +d; qual = +rt.QUAL_DEADLINE_;
      rt.PERF_.vx.llm_calls = 0;
      back = +d;
    });
    assert.ok(before > Date.now(), 'Frist in der Zukunft');
    assert.strictEqual(hit, 0, 'Kostengrenze: Frist sofort vorbei');
    assert.strictEqual(qual, 0, 'QUAL_DEADLINE_ ebenso');
    assert.strictEqual(back, before);
    const w2 = world(), rt2 = w2.rt, orig = rt2.OV_STEPS_.PRECHECK;
    let kind = null;
    rt2.OV_STEPS_.PRECHECK = (c, s, d) => { kind = typeof d; return orig(c, s, d); };
    rt2.overnightStart();
    assert.strictEqual(kind, 'number', 'Nachtlauf unverändert');
  });

  test('Rat A: A4d jede Etappe erneuert die Abgleich-Pause (Ranking-Lauf und Nachtlauf)', () => {
    const w = rankWorld(), rt = w.rt;
    rt.overnightRankingStart();
    props(rt).deleteProperty('OV_PAUSE_BIS');
    rt.overnightWeiter();
    assert.ok(Number(props(rt).getProperty('OV_PAUSE_BIS')) > Date.now(), 'Ranking-Lauf');
    const w2 = world(), rt2 = w2.rt;
    rt2.overnightStart();
    props(rt2).deleteProperty('OV_PAUSE_BIS');
    rt2.overnightWeiter();
    assert.ok(Number(props(rt2).getProperty('OV_PAUSE_BIS')) > Date.now(), 'Nachtlauf');
  });

  // ---------- A5 Aktivierung ----------
  test('Rat A: A5 Aktivierung nur mit 150 s Restzeit, sonst nichts geschrieben', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const act0 = JSON.stringify(w.file('reqalign-ov-active.json'));
    const st = { kind: 'rank', id: 'r', phase: 'ACTIVATE', base: BASE, winner: { cfg: Object.assign({}, BASE, { rv: 2 }), name: 'w' } };
    const note = rt.ovActivate_(c, st, Date.now() + 100000);
    assert.strictEqual(note, 'Aktivierung in der nächsten Etappe (zu wenig Zeit für Integrations- und Rauchtest)');
    assert.strictEqual(st.phase, 'ACTIVATE');
    assert.ok(!st.activation);
    assert.strictEqual(JSON.stringify(w.file('reqalign-ov-active.json')), act0);
  });

  // ---------- A6 Zugriff ----------
  test('Rat A: A6 Nachtlauf-Funktionen nur für Auslöser, Besitzer und Admins', () => {
    const w = world(), rt = w.rt;
    const as = (mail) => { rt.Session.getActiveUser = () => ({ getEmail: () => mail }); };
    const fns = ['overnightStart', 'overnightResume', 'overnightStop', 'overnightRollback', 'overnightMitGemini', 'overnightWeiter'];
    as('fremd@example.test');
    fns.forEach((f) => assert.throws(() => rt[f](), (e) => e instanceof rt.ConfigError && e.message === 'Nur für Admins im Editor.', f));
    assert.ok(!w.state(), 'nichts gestartet');
    // Rolle INT reicht nicht
    props(rt).setProperty('USER_ROLES', '{"a@example.test": "Admin", "b@example.test": "INT"}');
    as('b@example.test');
    assert.throws(() => rt.overnightStop(), /Nur für Admins/);
    // Admin, Besitzer im Editor und Auslöser (ohne E-Mail) dürfen
    as('A@example.test');
    rt.overnightStop();
    as('besitzer@example.test');
    rt.Session.getEffectiveUser = () => ({ getEmail: () => 'besitzer@example.test' });
    rt.overnightStop();
    as('');
    rt.overnightStop();
  });
};
