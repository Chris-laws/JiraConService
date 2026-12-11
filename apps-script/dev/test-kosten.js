// Kostenregel der Auswahl (OvRank.gs → ovrSelect_): ein teurerer Reranker als heute muss klar besser sein.
'use strict';
const assert = require('assert');
const { rankWorld } = require('./test-ov');

module.exports = function (test) {
  // Auswahl mit festen Bewertungen: zwei Varianten, deren Wunsch@10 vorgegeben wird
  const run = (dearW10, cheapW10) => {
    const w = rankWorld(), rt = w.rt;
    const st = { id: 'k', phase: 'R_SEL', log: [], ref: 'gemini-2.5-flash', base: { w: { lex: 1 }, k: 10, depth: 60, pool: 0, fin: 'g', wr: 1 },
      models: { 'gemini-2.5-flash': { ok: true }, 'gemini-3.8-flash': { ok: true }, 'gemini-3.5-flash-lite': { ok: true } },
      sel: { pass: 1, at: 0, p2Done: true }, cap: { usd: 65, llm: 30000 }, usage: { usd: 0 }, endAt: Date.now() };
    rt.ovrListModels_ = () => [];
    rt.ovrLoad_ = () => [{ k: 'w', fr: 1, V: {}, L: {} }].concat(Array.from({ length: 30 }, (_, i) => ({ k: 'w', fr: 1, V: {}, L: {}, i })));
    rt.ovrEvaluate_ = (x) => {
      const w10 = x.v.rm === 'gemini-3.8-flash' ? dearW10 : x.v.rm === 'gemini-3.5-flash-lite' ? cheapW10 : 0.7;
      return { wish10: w10 - x.a * 0.001, wish1: 0.5, dup10: 0.9 };
    };
    rt.ovrVariants_ = () => [{ id: 'g1' }, { id: 'g2@gemini-3.5-flash-lite', rv: 2, rm: 'gemini-3.5-flash-lite' }, { id: 'g2@gemini-3.8-flash', rv: 2, rm: 'gemini-3.8-flash' }];
    rt.OVR_COVER_ = 0;
    rt.ovrSelect_(rt.buildContainer(), st);
    return st;
  };
  test('Kosten: teureres Modell mit nur 2 Prozentpunkten Vorsprung verliert gegen das günstigere', () => {
    const st = run(0.80, 0.78);
    assert.strictEqual(st.winner.cfg.rm, 'gemini-3.5-flash-lite', JSON.stringify(st.selResult.win));
    assert.ok(st.selResult.costNote && /verworfen/.test(st.selResult.costNote));
  });
  test('Kosten: teureres Modell mit 4 Prozentpunkten Vorsprung gewinnt', () => {
    const st = run(0.82, 0.78);
    assert.strictEqual(st.winner.cfg.rm, 'gemini-3.8-flash');
    assert.strictEqual(st.selResult.costNote, null);
  });
};
