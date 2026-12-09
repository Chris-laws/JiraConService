// Kurzer Ranking-Test (OvRank.gs → rankingTestStart): feste Variante, nur Lockbox v4, etwa eine Stunde.
'use strict';
const assert = require('assert');
const { rankWorld, BASE, phases } = require('./test-ov');

module.exports = function (test) {
  test('Kurztest: ohne Auswahl direkt Lockbox v4 mit fester Variante (aktiver Weg plus Liste 3.8), dann Bericht', () => {
    const w = rankWorld(), rt = w.rt;
    rt.rankingTestStart();
    const st = w.run(300).st, ph = phases(st);
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.ok(!st.error, st.error);
    assert.ok(st.quick && st.cap.usd === rt.OVR_QUICK_.usd);
    assert.ok(!ph.includes('R_POINT') && !ph.includes('R_SEL') && !ph.includes('VALIDATION'), ph.join(' '));
    assert.ok(ph.includes('LOCKBOX'), ph.join(' '));
    assert.strictEqual(st.winner.cfg.lm, 'gemini-3.8-flash');
    assert.strictEqual(st.winner.cfg.ln, 30);
    assert.strictEqual(st.winner.cfg.k, BASE.k, 'sonst alles wie der aktive Weg');
    assert.ok(st.lockResult && /^v4/.test(st.lockResult.b.case_fp), JSON.stringify(st.lockResult && st.lockResult.b.case_fp));
    assert.strictEqual(st.lockResult.b.cases, st.lock4.n);
    assert.ok(Object.keys(w.log.models).some((m) => /3\.8/.test(m)), JSON.stringify(w.log.models));
    assert.ok(!Object.keys(w.log.models).some((m) => /3\.5-flash-lite/.test(m)), 'keine Zusatzmodelle außer der Liste');
    const text = rt.overnightReport();
    assert.ok(typeof text === 'string' && text.length > 100);
    assert.strictEqual(rt.diagSelfCheck_(text.split('\n\n')[0]).replaced, 0, text);
  });

  test('Kurztest: Listenmodell antwortet nicht (404): Abbruch mit HTTP-Code, nichts aktiviert', () => {
    const w = rankWorld(), rt = w.rt;
    w.faults.modelDown = 'gemini-3.8-flash';
    const act0 = JSON.stringify(w.file('reqalign-ov-active.json'));
    assert.throws(() => { rt.rankingTestStart(); w.run(50); }, (e) => /Listenmodell gemini-3\.8-flash antwortet nicht.*HTTP 404/.test(e.message));
    assert.strictEqual(JSON.stringify(w.file('reqalign-ov-active.json')), act0);
  });
  test('Kurztest: rankingTestVerlaengern schiebt das Zeitbudget, die Messung läuft danach weiter und endet normal', () => {
    const w = rankWorld(), rt = w.rt;
    rt.rankingTestStart();
    let st = w.run(300, (s) => s.phase === 'LOCKBOX').st;
    assert.strictEqual(st.phase, 'LOCKBOX');
    // Zeit weit über die Grenze: ohne Verlängerung bräche die Messung ab
    st.endAt = Date.now() - 3 * 3600000;
    w.rt.buildContainer().store.write_('reqalign-ov-state.json', st);
    w.rt.buildContainer().store.save();
    const ext = rt.rankingTestVerlaengern();
    assert.ok(ext.endAt > Date.now() + 3.9 * 3600000);
    st = w.run(300).st;
    assert.strictEqual(st.phase, 'DONE');
    assert.ok(st.lockResult && st.lockResult.b.cases === st.lock4.n, JSON.stringify(st.log.slice(-4)));
    assert.ok(!st.log.some((l) => /weit überschritten/.test(l)));
    assert.strictEqual(rt.rankingTestVerlaengern(), null, 'fertiger Lauf: nichts zu verlängern');
  });
};
