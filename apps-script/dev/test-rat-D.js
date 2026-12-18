// Auflagen des Prüf-Rats an den Bericht des Ranking-Laufs (OvReport.gs): künstlicher Stand mit allen Feldern.
'use strict';
const assert = require('assert');
const { world, rankWorld, BASE, phases } = require('./test-ov'); // eslint-disable-line no-unused-vars

/** Stand eines fertigen Ranking-Laufs, in dem jedes Feld gesetzt ist, das der Bericht auswerten soll. */
function fullState(over) {
  const metrics = (w10) => ({ wish10: w10, wish1: 0.6, dup_recall10: 0.9, stream_wrong: 0.05, new_false_all: 0.02, wish_own_cited: 0.8, wish_mut_all: 0.1,
    wish_stream_wrong: 0.04, ms_p95: 4000, ms_full_p95: 9000 });
  const ab = (w10a, w10b, main, thin) => ({ verdict: 'angenommen', accept: true, main, guards: [{ name: 'stream_wrong', bad: false }], missing: [], thin,
    a: { metrics: metrics(w10a) }, b: { metrics: metrics(w10b) } });
  const win = Object.assign({}, BASE, { rv: 2, rm: 'gemini-3.8-flash', a: 0.4, n: 60, lm: 'gemini-3.8-flash', ln: 30, lb: 0.5, one: true });
  return Object.assign({
    kind: 'rank', id: 'fest-0001', started: '2026-12-09T08:00:00Z', t0: Date.now() - 3600000, phase: 'DONE', base: BASE, ref: 'gemini-3.5-flash-lite',
    models: { 'gemini-3.5-flash-lite': { ok: true, loc: 'europe-west3' }, 'gemini-3.8-flash': { ok: true, loc: 'global' },
      'gemini-3.8-pro': { ok: false, loc: 'global', note: 'HTTP 404: Publisher Model projects/geheim-123/locations/global not found' } },
    cap: { llm: 30000, usd: 65 },
    usage: { llm: 21000, usd: 48.5, lost: 2, lostUsd: 1.25, tok: {} },
    cases: { w: 200, d: 40 },
    lock4: { n: 150, w: 90, kinds: { w: 90, d: 30, n: 20, s: 10 }, info: { used: 5, mixed: 7 } },
    selResult: { n: 240, combos: 48, recall: { 30: 0.8, 60: 0.88, 100: 0.92, 150: 0.94 }, ref: { wish10: 0.73, wish1: 0.5, dup10: 0.9 },
      top: [{ name: 'g2@gemini-3.8-flash|a0.4|Lgemini-3.8-flash|b0.5|n60', wish10: 0.86, wish1: 0.62, dup10: 0.9 }],
      win: { name: 'g2@gemini-3.8-flash|a0.4|Lgemini-3.8-flash|b0.5|n60', wish10: 0.86, wish1: 0.62, dup10: 0.9 },
      listApprox: true, bound: { r60: 0.84, r100: 0.9 }, partial: { 'g2@gemini-3.8-flash': 3, g1: 0 } },
    winner: { cfg: win, name: 'x' },
    oneTried: { verdict: 'abgelehnt: Schutzkennzahl schlechter (stream_wrong)', bad: ['stream_wrong', 'wish_stream_wrong'] },
    valResult: ab(0.73, 0.82, { n: 200, better: 30, worse: 10, p: 0.002 }, ['new_vec_dup']),
    lockResult: ab(0.72, 0.8, { n: 100, better: 12, worse: 4, p: 0.04 }, ['wish_own_cited']),
    activation: { ok: true, name: 'x' }
  }, over || {});
}

module.exports = function (test) {
  let rt = null;
  const runtime = () => rt || (rt = world().rt);

  test('Rat D: Bericht des Ranking-Laufs nennt Lockbox-Wirkung mit Wilson-Intervall, offline-Werte, Obergrenze und zweiten Versuch', () => {
    const r = runtime(), text = r.ovReportText_(fullState(), false);
    // (12 - 4) / 100 = 8 Prozentpunkte; Wilson für 12 von 16: 50,5 bis 89,8 Prozent
    assert.ok(text.includes('Wirkung Lockbox: wish10 B minus A +8,0 Prozentpunkte (100 Fälle, besser 12, schlechter 4)'), text);
    assert.ok(text.includes('Anteil besser unter den Fällen mit Unterschied 75,0 Prozent, 95 Prozent Intervall nach Wilson 50,5 Prozent bis 89,8 Prozent'), text);
    assert.ok(text.includes('Die Wirkung schätzt nur die Lockbox; die Werte auf dev sind durch die Auswahl verzerrt'), text);
    assert.ok(/Gewinner der Auswahl: .*wish10 offline 86,0 Prozent \(offline, keine erwartete Wirkung\)/.test(text), text);
    assert.ok(!/Gewinner offline/.test(text), 'kein Offline-Gewinn als Wirkung');
    assert.ok(text.includes('Listen Schritt offline genähert'), text);
    assert.ok(text.includes('Obergrenze mit diesem Kandidatenkreis: wish10 höchstens 84,0 Prozent (erste 60 der Fusion), 90,0 Prozent (erste 100); ' +
      'Ziel 85 Prozent damit nicht erreichbar mit 60, erreichbar mit 100'), text);
    assert.ok(text.includes('zweiter Versuch, strengere Schwelle') && text.includes('(schlechter: stream wrong, wish stream wrong)'), text);
    assert.strictEqual(r.diagSelfCheck_(text).text, text, 'Selbstprüfung ändert nichts');
    assert.ok(/Selbstprüfung/.test(text) && !/▢/.test(text), text.slice(-300));
  });

  test('Rat D: Bericht nennt dünne Schutzkennzahlen, Lockbox v4 Arten, abgebrochene Etappen, Endpunkte, Teilantworten', () => {
    const r = runtime(), text = r.ovReportText_(fullState(), false);
    assert.ok(text.includes('Schutzkennzahl dünn (zu wenige Fälle, nur in der Validierung geprüft): wish own cited'), text);
    assert.ok(text.includes('Schutzkennzahl dünn (zu wenige Fälle, nur in der Validierung geprüft): new vec dup'), text);
    assert.ok(text.includes('150 Fälle, 90 Wünsche, 30 Duplikat Paare, 20 ohne Duplikat, 10 Stream'), text);
    assert.ok(!text.includes('Lockbox v4 nicht sicher getrennt'), text);
    assert.ok(text.includes('davon geschätzt für 2 abgebrochene Etappen: 1,25 Dollar'), text);
    assert.ok(text.includes('gemini-3.5-flash-lite ja (Endpunkt regional)') && text.includes('gemini-3.8-pro nein HTTP 404 (Endpunkt global)'), text);
    assert.ok(!/geheim|Publisher|europe/.test(text), 'keine Rohtexte und keine Region aus der Fehlermeldung');
    assert.ok(text.includes('Teilantworten (Gemini bewertete nicht alle Kandidaten): neuer Prompt Modell gemini-3.8-flash 3 Fälle'), text);
    assert.strictEqual(r.diagSelfCheck_(text).text, text);
  });

  test('Rat D: Übergabe-Notiz nennt gesetzte Felder mit Bedeutung, Datenresidenz bei globalem Endpunkt und den Rückweg', () => {
    const r = runtime(), text = r.ovReportText_(fullState(), false);
    assert.ok(text.includes('Übergabe Notiz: in der aktiven Einstellung gesetzte Felder: rv, rm, a, n, lm, ln, lb, one'), text);
    ['rv 2: Version des Reranker Prompts', 'rm gemini-3.8-flash: Gemini Modell des Rerankers', 'a 0,4: Anteil der Fusion', 'n 60: so viele Plätze',
      'lm gemini-3.8-flash: Modell der zweiten Stufe', 'ln 30: so viele Plätze ordnet', 'lb 0,5: Gewicht der zweiten Stufe', 'one an: gemeinsamer Suchweg']
      .forEach((x) => assert.ok(text.includes(x), x + '\n' + text));
    assert.ok(text.includes('Hinweis: das aktivierte Modell gemini-3.8-flash läuft über den Endpunkt global; Datenresidenz prüfen'), text);
    assert.ok(text.includes('Rückweg: Pruefstand.gs → overnightRollback stellt den Stand vor dem Lauf wieder her'), text);
    assert.strictEqual(r.diagSelfCheck_(text).text, text);
    // nicht aktiviert: die Notiz beschreibt den bisherigen aktiven Weg (BASE ohne Ranking-Felder), kein Hinweis auf ein aktiviertes Modell
    const t2 = r.ovReportText_(fullState({ activation: { ok: false, note: 'nein' } }), false);
    assert.ok(t2.includes('gesetzte Felder: keine') && !t2.includes('Datenresidenz') && t2.includes('Rückweg'), t2);
    assert.strictEqual(r.diagSelfCheck_(t2).text, t2);
  });

  test('Rat D: overnightStatus warnt, dass er Roh-Fehlertexte enthält und nicht teilbar ist', () => {
    const r = runtime();
    const text = r.ovStatusText_(fullState({ error: 'HTTP 500: interner Text', log: ['x'] }));
    assert.ok(/^ACHTUNG: Dieser Status enthält Roh-Fehlertexte .*Nicht teilen\. Teilbar ist nur der Bericht \(Pruefstand\.gs → overnightReport\)\./.test(text), text);
  });
  test('Bericht rechnet die Reranker-Kosten je Anfrage hoch (1000 Anfragen am Tag), heute und mit dem Gewinner', () => {
    const r = runtime(), st = fullState();
    st.usage.tok = { 'gemini-3.5-flash-lite': [6000000, 200000, 0, 1000], 'gemini-3.8-flash': [12000000, 400000, 0, 1000] };
    const text = r.ovReportText_(st, false);
    assert.ok(text.includes('heute 0,54 Cent, Gewinner 3,46 Cent') && text.includes('etwa 162 Dollar im Monat heute, 1037 Dollar mit dem Gewinner'), text);
    // ohne Messung keine erfundene Zahl
    assert.ok(!r.ovReportText_(fullState(), false).includes('Betriebskosten'));
  });
  test('Bericht nennt einen aus Kostengründen verworfenen teureren Reranker in Worten', () => {
    const r = runtime(), st = fullState();
    st.selResult = Object.assign({}, st.selResult, { costNote: 'x' });
    const text = r.ovReportText_(st, false);
    assert.ok(text.includes('Teurerer Reranker verworfen: weniger als 3 Prozentpunkte besser als der beste nicht teurere'), text);
    assert.strictEqual(r.diagSelfCheck_(text).text, text);
  });
};
