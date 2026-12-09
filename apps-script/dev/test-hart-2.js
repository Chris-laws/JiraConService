// Härtung 2: Endreihung (ovRankFinal_), Offline-Bewertung (ovrEvaluate_), Gleichstandsregel der Auswahl (ovrSelect_)
// und das Modell der zweiten Stufe (Liste) im echten Suchweg der App (ovRetrieve_ → ovRerankG_ → ovListwiseMany_).
// Alles auf Funktionsebene: kein ganzer Lauf, die Testwelt dient nur als Laufzeit und als nachgebildetes Vertex.
'use strict';
const assert = require('assert');
const { world, rankWorld, BASE } = require('./test-ov');

const order = (rt, top, scores, a, list, ln, lb) => rt.ovRankFinal_(top, scores, a, list, ln, lb).join('');
const TOP = ['A', 'B', 'C', 'D', 'E']; // Reihenfolge der Fusion
const SC = () => new Map([['A', 10], ['B', 20], ['C', 30], ['D', 40], ['E', 50]]); // Einzelwerte genau umgekehrt zur Fusion

/** Datensatz der Auswahl wie ovrLoad_ ihn liefert: Ziel t, Fusion top, Einzelwerte V je Variante, Listen L, Fusionsplatz fr. */
function rec(id, k, t, top, V, fr) { return { id, k, t, top, V, L: {}, fr }; }

/** Auswahl mit vorgegebenen Datensätzen (ovrLoad_ ersetzt), ohne Lauf 2; Modelle: nur die genannten antworten. */
function select(rt, okModels) {
  const keys = Array.from({ length: 60 }, (_, i) => 'jira:K-' + i);
  const same = keys.map((_, i) => 100 - i); // jede Variante bewertet gleich: Wunsch@10 und Wunsch@1 gleichauf
  const recs = [];
  for (let i = 0; i < 24; i++) {
    const pos = i % 15; // Ziel auf Platz 1 … 15, nie hinter 60: kein Lauf 2
    recs.push(rec('w' + i, 'w', keys[pos], keys, { g1: same, g2: same, 'g2@gemini-3.5-flash-lite': same, 'g2@gemini-3.8-flash': same }, pos + 1));
  }
  rt.ovrLoad_ = () => recs;
  const models = {};
  ['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'].forEach((m) => { models[m] = { ok: okModels.indexOf(m) >= 0 }; });
  const st = { kind: 'rank', id: 'r', phase: 'R_SEL', ref: 'gemini-2.5-flash', models, base: BASE, sel: {}, cap: { llm: 30000, usd: 65 },
    endAt: Date.now() + 3600000, log: [] };
  rt.ovrSelect_(rt.buildContainer(), st);
  return st;
}

module.exports = function (test) {
  test('Härtung 2: ovRankFinal_ mischt Einzelwerte und Fusion mit Gewicht a (a = 0 und a = 0,6)', () => {
    const rt = world().rt;
    // a = 0: allein die Einzelwerte, höchster zuerst
    assert.strictEqual(order(rt, TOP, SC(), 0, null, 0, 0), 'EDCBA');
    // a = 0,6: Gewicht 0,6 auf den Platz der Fusion, 0,4 auf den Platz nach Einzelwert (handgerechnet:
    // A 0,4/15+0,6/11 = 0,0812; B 0,0786; C 1/13 = 0,0769; E 0,4/11+0,6/15 = 0,0764; D 0,0762)
    assert.strictEqual(order(rt, TOP, SC(), 0.6, null, 0, 0), 'ABCED');
    // fehlende Einzelwerte (−1) nach hinten, Gleichstand nach Fusion
    const part = new Map([['E', 30], ['C', 30]]);
    assert.strictEqual(order(rt, TOP, part, 0, null, 0, 0), 'CEABD');
    assert.strictEqual(order(rt, TOP, part, 0.6, null, 0, 0), 'ACBED');
    // ohne Einzelwerte bleibt die Fusion
    assert.strictEqual(order(rt, TOP, null, 0, null, 0, 0), 'ABCDE');
  });

  test('Härtung 2: ovRankFinal_ gewichtet die Liste mit lb (1, 0,7, 0,5) und nur auf den ersten ln', () => {
    const rt = world().rt, L = ['A', 'B', 'C', 'D', 'E'];
    assert.strictEqual(order(rt, TOP, SC(), 0, L, 5, 1), 'ABCDE', 'lb = 1: allein die Liste');
    // lb = 0,7: A 0,7/11+0,3/15 = 0,0836 vor E 0,7/15+0,3/11 = 0,0739
    assert.strictEqual(order(rt, TOP, SC(), 0, L, 5, 0.7), 'ABCDE');
    // lb = 0,5: Liste und bisherige Reihenfolge gleich schwer; Gleichstand (A/E, B/D) nach bisheriger Reihenfolge
    assert.strictEqual(order(rt, TOP, SC(), 0, L, 5, 0.5), 'EADBC');
    // nur die ersten ln = 4 werden umgeordnet; Schlüssel außerhalb von head (D) zählen nicht, nicht genannte folgen
    // (nach a = 0,6: ABCED, head ABCE; E Listenplatz 0, A 1, B 2, C 3)
    assert.strictEqual(order(rt, TOP, SC(), 0.6, ['D', 'E'], 4, 0.7), 'AEBCD');
    // ln = 0 oder keine Liste: Liste wirkt nicht
    assert.strictEqual(order(rt, TOP, SC(), 0, L, 0, 1), 'EDCBA');
    // doppelte und unbekannte Schlüssel in der Liste zählen einmal bzw. gar nicht
    assert.strictEqual(order(rt, TOP, SC(), 0, ['C', 'X', 'C', 'D'], 3, 1), 'CDEBA');
  });

  test('Härtung 2: ovrEvaluate_ zählt Wunsch@10 nur bis Platz 10, auch über den Fusionsplatz außerhalb von n', () => {
    const rt = world().rt;
    const keys = Array.from({ length: 30 }, (_, i) => 'jira:K-' + i);
    const up = keys.map((_, i) => i); // Einzelwerte steigen: die Bewertung kehrt die ersten n der Fusion um
    const combo = { v: { id: 'g1' }, a: 0, l: null, b: 1, n: 12 }; // bewertet werden die ersten 12: K-11 … K-0
    const recs = [
      rec('w1', 'w', keys[11], keys, { g1: up }, 12), // Platz 1
      rec('w2', 'w', keys[2], keys, { g1: up }, 3), // Platz 10
      rec('w3', 'w', keys[1], keys, { g1: up }, 2), // Platz 11
      rec('w4', 'w', keys[14], keys, { g1: up }, 15), // nicht bewertet, Fusionsplatz 15 > n: zählt als Platz 15
      rec('w5', 'w', 'jira:FEHLT', keys, { g1: up }, 0), // Ziel nirgends
      rec('d1', 'd', keys[5], keys, { g1: up }, 6), // Duplikat auf Platz 7
      rec('d2', 'd', keys[20], keys, { g1: up }, 21), // Duplikat außerhalb
    ];
    const m = rt.ovrEvaluate_(combo, recs);
    assert.strictEqual(m.n, 7);
    assert.strictEqual(m.wish10, 2 / 5, 'nur Platz 1 und 10 zählen: ' + JSON.stringify(m));
    assert.strictEqual(m.wish1, 1 / 5);
    assert.strictEqual(m.dup10, 1 / 2);
    // Gegenprobe ohne Bewertung dieser Variante: die Fusion bleibt (Ziel K-11 auf Platz 12, K-2 auf 3, K-1 auf 2)
    const plain = rt.ovrEvaluate_(Object.assign({}, combo, { v: { id: 'g2' } }), recs);
    assert.strictEqual(plain.wish10, 2 / 5);
    assert.strictEqual(plain.wish1, 0);
  });

  test('Härtung 2: ovrSelect_ nimmt bei Gleichstand (Wunsch@10 und @1) das günstigere, dann das schnellere Modell', () => {
    // alle Modelle: g1 mit dem Modell der App ist am günstigsten (2.5 Flash 0,30 gegen lite 0,25 × 1,4 und 3.8) → g1 gewinnt
    const st = select(world().rt, ['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']);
    assert.ok(st.selResult, JSON.stringify(st.log));
    assert.strictEqual(st.selResult.win.name, 'g1|a0|n60', JSON.stringify(st.selResult.top));
    // ohne g1 bleibt unter den neuen Prompts lite (günstiger und schneller als 2.5 und 3.8)
    const rt3 = world().rt, keep = rt3.ovrVariants_;
    rt3.ovrVariants_ = (s) => keep(s).filter((v) => v.id !== 'g1');
    assert.strictEqual(select(rt3, ['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash']).selResult.win.name, 'g2@gemini-3.5-flash-lite|a0|n60');
    assert.strictEqual(JSON.stringify(st.selResult.variants), JSON.stringify(['g1', 'g2', 'g2@gemini-3.5-flash-lite', 'g2@gemini-3.8-flash']));
    // gleich schnell (nur das Modell der App): g1 ist günstiger als g2 (Faktor 1,4)
    const st2 = select(world().rt, ['gemini-2.5-flash']);
    assert.strictEqual(st2.selResult.win.name, 'g1|a0|n60', JSON.stringify(st2.selResult.top));
    // kein Gewinn gegenüber der aktiven Einstellung (g1|a0|n60): der aktive Weg bleibt
    assert.strictEqual(st2.phase, 'REPORT');
  });

  test('Härtung 2: Liste im Suchweg der App geht an cfg.lm, Einzelbewertung an cfg.rm (w.log.models)', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer(), wish = w.data.wishes[0].query;
    const so = { sources: rt.RAG_SOURCES_, exclude: [] };
    const listPrompts = () => w.log.prompts.filter((p) => /^Du ordnest Suchtreffer/.test(p)).length;
    const pointPrompts = () => w.log.prompts.filter((p) => /^Du prüfst für einen neuen fachlichen Wunsch/.test(p)).length;
    const probe = (rm, lm) => {
      const before = Object.assign({}, w.log.models || {}), l0 = listPrompts(), p0 = pointPrompts();
      const cfg = Object.assign({}, BASE, { rv: 2, rm, lm, n: 20, one: true });
      const out = rt.ovRetrieve_(c, wish, cfg, so);
      const d = (m) => ((w.log.models || {})[m] || 0) - (before[m] || 0);
      return { out, d, list: listPrompts() - l0, point: pointPrompts() - p0 };
    };
    // Einzelbewertung auf lite, Liste auf 3.8: genau ein Aufruf an 3.8, und das ist die Liste
    const a = probe('gemini-3.5-flash-lite', 'gemini-3.8-flash');
    assert.strictEqual(a.list, 1, 'genau eine Liste');
    assert.ok(a.point >= 1, 'Einzelbewertung gesendet');
    assert.strictEqual(a.d('gemini-3.8-flash'), 1, 'Liste an cfg.lm: ' + JSON.stringify(w.log.models));
    assert.strictEqual(a.d('gemini-3.5-flash-lite'), a.point, 'Einzelbewertung an cfg.rm');
    assert.ok(Array.isArray(a.out.found.ov.passed) && a.out.found.ov.passed.length === 20);
    // umgekehrt: Einzelbewertung auf 3.8, Liste auf lite
    const b = probe('gemini-3.8-flash', 'gemini-3.5-flash-lite');
    assert.strictEqual(b.list, 1);
    assert.strictEqual(b.d('gemini-3.5-flash-lite'), 1, 'Liste an cfg.lm: ' + JSON.stringify(w.log.models));
    assert.strictEqual(b.d('gemini-3.8-flash'), b.point, 'Einzelbewertung an cfg.rm');
  });
};
