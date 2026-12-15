// Urteil v2 (Requirements.gs, rq 2) und Urteilstest (OvRank.gs → urteilTestStart).
'use strict';
const assert = require('assert');
const { rankWorld, BASE, phases } = require('./test-ov');

/** Kleiner Container: zwei Tickets, ADFCR-1 mit Ist-Zustand im ersten und Soll-Zustand im zweiten Abschnitt. */
function fakeC(answer, seen) {
  const content = {
    'jira:ADFCR-1': [[1, 'Soll-Zustand', 'Der Safety Stock wird je Store für O+G gepflegt.'], [0, 'Ist-Zustand', 'Heute gibt es keinen Sicherheitsbestand.']],
    'jira:ADFCR-2': [[0, '', 'Leergut am Automaten zählen.']],
  };
  return {
    llm: { generate: (prompt) => { seen.push(prompt); return JSON.stringify(answer(prompt)); } },
    retriever: { segments_: () => [{ mask: {}, view: { content: (keys) => { const o = {}; keys.forEach((k) => { o[k] = content[k] || []; }); return o; } } }] },
  };
}
const ROW1 = { source: 'jira', doc_id: 'ADFCR-1', title: 'Sicherheitsbestand O+G', heading: 'Ist-Zustand', text: 'Heute gibt es keinen Sicherheitsbestand.' };
const ROW2 = { source: 'jira', doc_id: 'ADFCR-2', title: 'Leergut', heading: '', text: 'Leergut am Automaten zählen.' };
const PARTS = [{ text: 'Sicherheitsbestand je Filiale für Obst und Gemüse pflegen', fields: {} }, { text: 'Dies soll für alle Länder gelten', fields: {} }];
// Antwort der zweiten Prüfung (Requirements.gs → rqCounter_), die ein Duplikat bestätigt
const CONF = { same_context: true, same_function: true, counterexample: '', uncovered_requirements: [], contradictions: [], fully_covered: true };
const num = (prompt, id) => Number((new RegExp('\\[(\\d+)\\] Ticket ' + id + ' ').exec(prompt) || [])[1]);

module.exports = function (test) {
  test('Urteil v2: ganzes Ticket und ganzer Wunsch im Prompt, jeder Kandidat einmal, Beleg aus einem späteren Abschnitt zählt', () => {
    const rt = rankWorld().rt, seen = [];
    const ans = (p) => ({ items: [
      { part: 1, verdict: 'identisch', source: num(p, 'ADFCR-1'), quote: 'Der Safety Stock wird je Store für O+G gepflegt.' },
      { part: 2, verdict: 'identisch', source: num(p, 'ADFCR-2'), quote: 'Leergut am Automaten zählen.' }] });
    const out = rt.rqMatchLlm_(fakeC(ans, seen), PARTS, [[ROW1, ROW2], [ROW1]], { rq: 2, wish: 'Ganzer Wunsch: Sicherheitsbestand für O+G, dies für alle Länder.' });
    const p = seen[0];
    assert.ok(/Wunsch:\nGanzer Wunsch/.test(p), 'ganzer Wunsch als Bezug');
    assert.ok(/Safety Stock wird je Store/.test(p), 'zweiter Abschnitt des Tickets steht im Prompt');
    assert.ok(p.indexOf('Ist-Zustand: Heute') < p.indexOf('Soll-Zustand: Der Safety'), 'Abschnitte in ihrer Reihenfolge');
    assert.strictEqual((p.match(/\] Ticket ADFCR-1 /g) || []).length, 1, 'jeder Kandidat nur einmal');
    assert.ok(/Sicherheitsbestand = Safety Stock/.test(p), 'deutsch-englische Fachwörter');
    assert.strictEqual(out[0].verdict, 'identisch', JSON.stringify(out[0]));
    assert.ok(/Safety Stock/.test(out[0].quote));
    assert.strictEqual(out[1].verdict, 'unklar', 'Quelle nicht unter den Kandidaten dieses Teils');
  });

  test('Urteil v1 bleibt: Beleg nur im ersten Abschnitt geprüft, Zitat aus einem anderen Abschnitt heißt höchstens teilweise', () => {
    const rt = rankWorld().rt, seen = [];
    const ans = (p) => ({ items: [{ part: 1, verdict: 'identisch', source: num(p, 'ADFCR-1'), quote: 'Der Safety Stock wird je Store für O+G gepflegt.' }] });
    const out = rt.rqMatchLlm_(fakeC(ans, seen), PARTS.slice(0, 1), [[ROW1]], {});
    assert.ok(!/Wunsch:\n/.test(seen[0]) && !/Safety Stock wird/.test(seen[0]), 'v1 sieht nur den Abschnitt');
    assert.strictEqual(out[0].verdict, 'teilweise');
  });

  test('Urteil v2: erfundenes Zitat wird ersetzt und heißt höchstens teilweise (Leitplanke bleibt)', () => {
    const rt = rankWorld().rt, seen = [];
    const ans = (p) => ({ items: [{ part: 1, verdict: 'identisch', source: num(p, 'ADFCR-1'), quote: 'Steht so nirgends.' }] });
    const out = rt.rqMatchLlm_(fakeC(ans, seen), PARTS.slice(0, 1), [[ROW1]], { rq: 2, wish: 'x' });
    assert.strictEqual(out[0].verdict, 'teilweise');
    assert.ok(out[0].quote && !/nirgends/.test(out[0].quote));
  });

  test('Urteil v2: „dies soll für alle Länder gelten“ ist nur identisch, wenn dasselbe Ticket den Gegenstand abdeckt', () => {
    const rt = rankWorld().rt;
    const run = (src2) => rt.rqMatchLlm_(fakeC((p) => ({ items: [
      { part: 1, verdict: 'identisch', source: num(p, 'ADFCR-1'), quote: 'Der Safety Stock wird je Store für O+G gepflegt.' },
      { part: 2, verdict: 'identisch', source: num(p, src2), quote: src2 === 'ADFCR-1' ? 'Der Safety Stock wird je Store für O+G gepflegt.' : 'Leergut am Automaten zählen.' }] }), []),
    PARTS, [[ROW1, ROW2], [ROW1, ROW2]], { rq: 2, wish: 'w' });
    assert.deepStrictEqual(run('ADFCR-1').map((x) => x.verdict), ['identisch', 'identisch']);
    const other = run('ADFCR-2');
    assert.deepStrictEqual(other.map((x) => x.verdict), ['identisch', 'verwandt'], 'Bezugsteil in einem anderen Ticket zählt nie allein (Rat R8)');
    assert.ok(rt.RQ_REF_RX_.test('Das soll auch für Österreich gelten') && !rt.RQ_REF_RX_.test('Das Bestellsystem soll Feiertage kennen'));
  });

  test('Urteil v2: ganzes Ticket als Wunsch (lang, viele Teile) heißt „gibt es schon“ nur mit bestandener Ganzprüfung; ohne sie höchstens teilweise', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    let missing = [], withFull = true, wholeOk = true;
    const Q = 'Der Safety Stock wird je Store für O+G gepflegt.';
    const row = { source: 'jira', doc_id: 'ADFCR-9', title: 'T', heading: '', text: 'x' };
    rt.rqMatchLlm_ = (cc, parts) => { const out = parts.map(() => ({ verdict: 'identisch', row, quote: Q, same: [] })); out.missing = missing; if (withFull) out.full = { 'jira:ADFCR-9': Q }; return out; };
    const parts = [1, 2, 3, 4, 5, 6].map((i) => ({ text: 'Teil ' + i, fields: {} }));
    c.llm = { available: true, generate: (p) => (wholeOk && /^Prüfe unabhängig/.test(p) ? JSON.stringify(CONF) : !wholeOk || !/Prüfe, ob ein vorhandenes Ticket/.test(p) ? 'kein JSON'
      : JSON.stringify({ ticket_context: 'a', wish_context: 'a', same_context: true, parts: parts.map((x, i) => ({ part: i + 1, verdict: 'identisch', quote: Q })), extra: [], duplicate: true })) };
    const long = 'Ticket als Wunsch. '.repeat(200); // 3800 Zeichen: über der alten Grenze von 3000
    const run = (opts) => rt.requirementsAnalyse_(c, long, [], [], rt.RAG_SOURCES_, Object.assign({ parts }, opts));
    const ok = run({ rq: 2 });
    assert.strictEqual(ok.overall.state, 'abgedeckt', JSON.stringify(ok.overall));
    assert.strictEqual(ok.overall.confirmed.id, 'ADFCR-9');
    assert.deepStrictEqual(ok.cands.length, 6, 'Kandidaten je Teil für die Messung');
    // Ganzprüfung ohne lesbare Antwort: nicht fertig geprüft, nie „gibt es schon“
    wholeOk = false;
    let r = run({ rq: 2 });
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.strictEqual(r.overall.capped, 'gegenprobe');
    assert.ok(/nicht vollständig geprüft/.test(r.overall.label), r.overall.label);
    // die Teile-Prüfung sieht eine weitere Anforderung und die Ganzprüfung fällt aus: der Grund bleibt stehen
    missing = ['Freigabe durch die Bereichsleitung'];
    r = run({ rq: 2 });
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.strictEqual(r.overall.capped, 'rest');
    assert.ok(/Bereichsleitung/.test(r.overall.label), r.overall.label);
    // ganzer Text des Tickets nicht verfügbar: keine Ganzprüfung, höchstens teilweise
    missing = []; wholeOk = true; withFull = false;
    assert.strictEqual(run({ rq: 2 }).overall.state, 'teilweise');
    const v1 = run({}); // Urteil v1 unverändert: langer Text bleibt gekappt
    assert.strictEqual(v1.overall.state, 'teilweise');
    assert.strictEqual(v1.overall.capped, 'lang');
  });

  test('Beleg aus mehreren Stellen einer Aufzählung: jede Stelle wörtlich, mit „…“ verbunden, Aufzählungszeichen zählen nicht', () => {
    const rt = rankWorld().rt;
    const hay = 'The panel should look as follows: 1) WH - maintenance per warehouse 2) item no - more granular than now 8) values between 0 and 5 should be possible 9) Bulk operation - to allow mass maintenance.';
    const q3 = 'maintenance per warehouse … values between 0 and 5 should be possible … to allow mass maintenance';
    assert.strictEqual(rt.rqQuoteIn_(q3, hay, true), 2);
    assert.strictEqual(rt.rqQuoteIn_(q3, hay), 0, 'ohne Erlaubnis keine verbundenen Stellen');
    assert.strictEqual(rt.rqQuoteIn_('1) WH maintenance per warehouse', hay.replace('WH - ', 'WH ')), 1, 'Aufzählungszeichen zählen nicht');
    assert.ok(!rt.rqQuoteIn_('maintenance per warehouse … values between 1 and 9', hay, true), 'jede Stelle muss wörtlich stehen');
    assert.ok(!rt.rqQuoteIn_('maintenance per warehouse … more granular', hay, true), 'jede Stelle mindestens drei Wörter');
    const far = hay + ' ' + 'Füllwort '.repeat(120) + 'Lieferung erfolgt am Montag früh.';
    assert.ok(!rt.rqQuoteIn_('maintenance per warehouse … Lieferung erfolgt am Montag', far, true), 'Stellen weit auseinander: kein Beleg');
    assert.ok(!rt.rqQuoteIn_('allow mass maintenance … allow mass maintenance … allow mass maintenance … allow mass maintenance … allow mass maintenance', hay, true), 'höchstens vier Stellen');
    assert.ok(!rt.rqQuoteIn_('panel', hay), 'ein Wort ist kein Beleg');
    assert.ok(rt.rqQuoteIn_('… more granular than now', hay), 'Auslassung vorn');
  });

  test('Prüfung 10.12.: Zusatz im Satz eines Teils bleibt als fehlende Anforderung stehen', () => {
    const rt = rankWorld().rt, realMatch = rt.rqMatchLlm_;
    // Meldung „Teil + Zusatz“ wird nicht als schon geprüfter Teil gestrichen
    const content = { 'jira:ADFCR-1': [[0, 'Ziel', 'Der Safety Stock wird je Store für O+G gepflegt.']] };
    const c2 = { llm: { generate: (p) => { if (/Ein Ticket enthält schon Teile/.test(p)) return JSON.stringify({ items: [] });
        const n = Number((/\[(\d+)\] Ticket ADFCR-1 /.exec(p) || [])[1]);
        return JSON.stringify({ items: [{ part: 1, verdict: 'identisch', source: n, quote: 'Der Safety Stock wird je Store für O+G gepflegt.' }], missing: ['Safety Stock pflegen nur für Filialen in Österreich und mit Freigabe', 'Safety Stock pflegen'] }); } },
      retriever: { segments_: () => [{ mask: {}, view: { content: (keys) => { const o = {}; keys.forEach((k) => { o[k] = content[k] || []; }); return o; } } }] } };
    const out = realMatch(c2, [{ text: 'Safety Stock pflegen', fields: {} }], [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(JSON.stringify(out.missing), JSON.stringify(['Safety Stock pflegen nur für Filialen in Österreich und mit Freigabe']));
  });

  test('Prüfung 10.12. (Runde 2): Stellen für offene Punkte sind eigene, passende Stellen; Zusatzwort hält die Meldung fest', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const row = { source: 'jira', doc_id: 'ADFCR-9', title: 'T', heading: '', text: 'x' };
    const full = { 'jira:ADFCR-9': 'Der Safety Stock wird je Store für O+G gepflegt. Die Pflege erfolgt im Dispo-System. Weitere Details folgen später.' };
    const realMatch = rt.rqMatchLlm_;
    let verdicts, quotes, answer;
    rt.rqMatchLlm_ = (cc, parts) => { const o = parts.map((p, i) => ({ verdict: verdicts[i], row, quote: quotes[i], same: ['action'] })); o.missing = []; o.full = full; return o; };
    c.llm = { available: true, generate: () => JSON.stringify(answer) };
    const MAIN = 'Der Safety Stock wird je Store für O+G gepflegt.';
    const four = [{ text: 'Safety Stock je Filiale pflegen', fields: {} }, { text: 'Pflege nur für Österreich', fields: {} }, { text: 'Freigabe durch Bereichsleitung', fields: {} }, { text: 'Pflege im Dispo-System', fields: {} }];
    const run = (parts) => rt.requirementsAnalyse_(c, 'Wunsch.', [], [], rt.RAG_SOURCES_, { parts, rq: 2 }).overall;
    verdicts = ['identisch', 'teilweise', 'teilweise', 'identisch']; quotes = [MAIN, MAIN, MAIN, 'Die Pflege erfolgt im Dispo-System.'];
    const ans = (covered) => ({ same_goal: true, differences: [{ text: 'Österreich', kind: 'detail' }, { text: 'Freigabe', kind: 'detail' }], quote: MAIN, covered });
    answer = ans([{ point: 1, quote: 'Die Pflege erfolgt im Dispo-System' }, { point: 2, quote: 'Pflege erfolgt im Dispo-System.' }]);
    assert.ok(!run(four).dup, 'zwei überlappende Ausschnitte desselben Satzes');
    answer = ans([{ point: 1, quote: 'Die Pflege erfolgt im Dispo-System.' }, { point: 2, quote: 'Safety Stock wird je Store … Weitere Details folgen später' }]);
    assert.ok(!run(four).dup, 'Teil des Ziel-Belegs mit „…“ verbunden');
    answer = ans([{ point: 1, quote: 'Die Pflege erfolgt im Dispo-System.' }, { point: 2, quote: 'Weitere Details folgen später' }]);
    assert.ok(!run(four).dup, 'Stelle ohne Wort des Punkts');
    // Bezugsteil, der nur den Satz eines anderen Teils als Beleg hat, ist offen
    verdicts = ['identisch', 'identisch']; quotes = [MAIN, MAIN];
    answer = { same_goal: true, differences: [], quote: MAIN, covered: [] };
    assert.ok(!run([{ text: 'Safety Stock je Filiale pflegen', fields: {} }, { text: 'Dies soll nur für Österreich gelten', fields: {} }]).dup);
    rt.rqMatchLlm_ = realMatch;
    // „Teil + nur für Österreich“ / „aber nicht in Österreich“ bleiben fehlend
    const content = { 'jira:ADFCR-1': [[0, 'Ziel', MAIN]] };
    const c2 = { llm: { generate: (p) => { if (/Ein Ticket enthält schon Teile/.test(p)) return JSON.stringify({ items: [] });
        const n = Number((/\[(\d+)\] Ticket ADFCR-1 /.exec(p) || [])[1]);
        return JSON.stringify({ items: [{ part: 1, verdict: 'identisch', source: n, quote: MAIN }], missing: ['Safety Stock pflegen nur für Österreich', 'Safety Stock pflegen, aber nicht in Österreich', 'Safety Stock pflegen.'] }); } },
      retriever: { segments_: () => [{ mask: {}, view: { content: (keys) => { const o = {}; keys.forEach((k) => { o[k] = content[k] || []; }); return o; } } }] } };
    const out = realMatch(c2, [{ text: 'Safety Stock pflegen', fields: {} }], [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(JSON.stringify(out.missing), JSON.stringify(['Safety Stock pflegen nur für Österreich', 'Safety Stock pflegen, aber nicht in Österreich']));
  });

  test('Prüfstand 11.12.: Teile identisch in verschiedenen Tickets heißen teilweise (verteilt), nie „gibt es schon“', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const r1 = { source: 'jira', doc_id: 'ADFCR-1', title: 'A', heading: '', text: 'x' }, r2 = { source: 'jira', doc_id: 'ADFCR-2', title: 'B', heading: '', text: 'y' };
    rt.rqMatchLlm_ = (cc, parts) => { const o = parts.map((p, i) => ({ verdict: 'identisch', row: [r1, r2][i], quote: 'Der Safety Stock wird gepflegt.', same: ['action'] })); o.missing = []; o.full = {}; return o; };
    let calls = 0;
    c.llm = { available: true, generate: () => { calls += 1; return '{}'; } };
    const parts = [{ text: 'Safety Stock pflegen', fields: {} }, { text: 'Leergut zählen', fields: {} }];
    const r = rt.requirementsAnalyse_(c, 'Wunsch.', [], [], rt.RAG_SOURCES_, { parts, rq: 2 });
    assert.strictEqual(r.overall.state, 'teilweise', JSON.stringify(r.overall));
    assert.strictEqual(JSON.stringify(r.overall.spread), JSON.stringify(['ADFCR-1', 'ADFCR-2']));
    assert.ok(/verteilt auf 2 Tickets/.test(r.overall.label), r.overall.label);
    assert.ok(!r.overall.dup && !r.overall.via, 'kein Weg zu „gibt es schon“');
    assert.strictEqual(rt.psAppTruth_(r.overall.state), 'teilweise');
  });

  test('Ticket als Wunsch: Text wie eingefügt (ohne HTML), mit Platz für die Zusatzanforderung unter der Grenze, Ticket und Verlinkte ausgeblendet', () => {
    const rt = rankWorld().rt;
    const body = '&lt;p dir=&quot;auto&quot;&gt;Feiertage je Land im Bestellvorschlag, siehe ADFCR-77.&lt;/p&gt; ' + 'Mehr Text. '.repeat(700);
    const x = rt.evalLiveCase_({ 'ADFCR-5': { title: 'Feiertage', body } }, { id: 'ADFCR-5', hide: ['jira:ADFCR-5', 'jira:ADFCR-77'] });
    assert.ok(!/&lt;|<p/.test(x.text) && /Feiertage je Land/.test(x.text) && /\[Ticket\]/.test(x.text), x.text.slice(0, 120));
    const longest = Math.max(...rt.EVAL_MUTATIONS_.concat(rt.EVAL_MUTATIONS_REAL_).map((m) => m.length));
    assert.ok(x.text.length + longest + 2 < rt.RQ_WISH_CHARS_, 'Ticket plus Zusatz unter der Grenze: ' + x.text.length);
    assert.strictEqual(rt.evalMutate_(x, true).length < rt.RQ_WISH_CHARS_, true);
    assert.strictEqual(x.kind, 'l');
    assert.strictEqual(x.dups, false);
    assert.strictEqual(JSON.stringify(x.without), '["jira:ADFCR-5","jira:ADFCR-77"]');
    assert.strictEqual(x.hide.length, 0, 'die Suche sieht das Ticket wie in der App');
  });

  test('Urteil v2: Prompt fragt nach Anforderungen außerhalb der Teile, Antwort wird gelesen', () => {
    const rt = rankWorld().rt, seen = [];
    const ans = (p) => ({ items: [{ part: 1, verdict: 'identisch', source: num(p, 'ADFCR-1'), quote: 'Der Safety Stock wird je Store für O+G gepflegt.' }], missing: ['  - Export als Excel; '] });
    const out = rt.rqMatchLlm_(fakeC(ans, seen), PARTS.slice(0, 1), [[ROW1]], { rq: 2, wish: 'w' });
    assert.ok(/"missing"/.test(seen[0]) && /in keiner Teilanforderung/.test(seen[0]));
    assert.strictEqual(JSON.stringify(out.missing), '["Export als Excel"]');
    const v1 = rt.rqMatchLlm_(fakeC(ans, []), PARTS.slice(0, 1), [[ROW1]], {});
    assert.strictEqual(v1.missing, undefined, 'v1 unverändert');
  });

  test('Urteil: Zitat mit Auslassung vorn oder hinten gilt als wörtlich; missing als Objekte wird lesbar', () => {
    const rt = rankWorld().rt;
    ['… am Automaten zählen.', 'Leergut am Automaten...'].forEach((q) => {
      const out = rt.rqMatchLlm_(fakeC((p) => ({ items: [{ part: 1, verdict: 'identisch', source: num(p, 'ADFCR-2'), quote: q }], missing: [{ text: 'Export als CSV' }] }), []),
        [{ text: 'Leergut zählen', fields: {} }], [[ROW2]], { rq: 2, wish: 'w' });
      assert.strictEqual(out[0].verdict, 'identisch', q);
      assert.strictEqual(JSON.stringify(out.missing), '["Export als CSV"]');
    });
    const bad = rt.rqMatchLlm_(fakeC((p) => ({ items: [{ part: 1, verdict: 'identisch', source: num(p, 'ADFCR-2'), quote: 'Leergut … zählen.' }] }), []),
      [{ text: 'Leergut zählen', fields: {} }], [[ROW2]], { rq: 2, wish: 'w' });
    assert.strictEqual(bad[0].verdict, 'teilweise', 'Auslassung in der Mitte bleibt kein wörtliches Zitat');
  });

  test('Belege ohne HTML: als Text kodierte Tags (Jira) verschwinden aus Beleg und Prompt', () => {
    const rt = rankWorld().rt, seen = [];
    const row = { source: 'jira', doc_id: 'ADFCR-3', title: 'T', heading: '', text: '&lt;p dir=&quot;auto&quot;&gt;Feiertage je Land im Bestellvorschlag.&lt;/p&gt;' };
    const out = rt.rqMatchLlm_({ llm: { generate: (p) => { seen.push(p); return JSON.stringify({ items: [{ part: 1, verdict: 'teilweise', source: 1, quote: 'falsch' }] }); } } },
      [{ text: 'Feiertage je Land im Bestellvorschlag', fields: {} }], [[row]], { rq: 2, wish: 'w' });
    assert.ok(!/dir=|&lt;|<p/.test(seen[0]), seen[0]);
    assert.strictEqual(out[0].quote, 'Feiertage je Land im Bestellvorschlag.');
    assert.strictEqual(rt.rqPlain_('&lt;p dir=&quot;auto&quot;&gt;Hallo&lt;/p&gt;'), 'Hallo');
    assert.strictEqual(rt.rqPlain_('Pfad /api/<storeId>/orders, a<b und c>d'), 'Pfad /api/<storeId>/orders, a<b und c>d', 'Platzhalter bleiben');
    assert.strictEqual(rt.htmlToText_('Platzhalter &lt;Filialnummer&gt;'), 'Platzhalter <Filialnummer>', 'Einlesen unverändert');
  });

  test('Urteil v2: gefundener Abschnitt hinter 1500 Zeichen steht trotzdem im Prompt, Überschrift nur einmal', () => {
    const rt = rankWorld().rt, seen = [], ist = 'Ist-Zustand\n' + 'Heute läuft alles von Hand. '.repeat(70);
    const c = { llm: { generate: (p) => { seen.push(p); return JSON.stringify({ items: [{ part: 1, verdict: 'kein_treffer' }] }); } },
      retriever: { segments_: () => [{ mask: {}, view: { content: () => ({ 'jira:ADFCR-9': [[0, 'Ist-Zustand', ist], [1, 'Ist-Zustand', '… von Hand. Mehr Text.'], [2, 'Soll-Zustand', 'Soll-Zustand\nDer Safety Stock wird je Store gepflegt.']] }) } }] } };
    rt.rqMatchLlm_(c, PARTS.slice(0, 1), [[{ source: 'jira', doc_id: 'ADFCR-9', title: 'T', chunk_no: 2, text: 'x' }]], { rq: 2, wish: 'w' });
    assert.ok(/Safety Stock wird je Store/.test(seen[0]), 'Leitabschnitt im Prompt');
    assert.ok(seen[0].indexOf('Ist-Zustand: Ist-Zustand') < 0 || (seen[0].match(/Ist-Zustand: /g) || []).length === 1, 'Überschrift nicht je Stück wiederholt');
  });

  test('Annahme Urteilstest: 1 neuer und 1 behobener falscher Fall lehnt ab (kein Fall darf neu dazukommen)', () => {
    const rt = rankWorld().rt;
    const cmp = { main: { better: 9, worse: 0, p: 0.004, n: 20 }, guards: [{ name: 'new_false_all', row: { n: 12, worse: 1, better: 1, p: 1, b: 0.08 }, bad: true }] };
    assert.ok(!rt.ovAccept_(cmp, 'dev', [], 0, { noFalseRise: true }).accept);
    cmp.guards[0].row = { n: 12, worse: 0, better: 0, p: 1, b: 0.08 }; // derselbe Fehler in A und B: nicht schlechter, absolute Grenze gilt hier nicht
    assert.ok(rt.ovAccept_(cmp, 'dev', [], 0, { noFalseRise: true }).accept);
  });

  test('Einstellung: rq 2 gültig und im Namen, rq 3 ungültig', () => {
    assert.ok(!rankWorld().rt.ovCfgValid_(Object.assign({}, BASE, { rq: 1 })), 'nur rq 2 gibt es');
    const rt = rankWorld().rt;
    assert.ok(rt.ovCfgValid_(Object.assign({}, BASE, { rq: 2 })));
    assert.ok(!rt.ovCfgValid_(Object.assign({}, BASE, { rq: 3 })));
    assert.ok(/\|rq2$/.test(rt.ovCfgName_(Object.assign({}, BASE, { rq: 2 }))));
  });

  test('Annahme Urteilstest: ein Fall mehr mit falschem „gibt es schon“ lehnt ab, auch ohne Signifikanz', () => {
    const rt = rankWorld().rt;
    const row = (worse, better) => ({ n: 20, worse, better, p: 1 });
    const cmp = { main: { better: 9, worse: 0, p: 0.004, n: 20 }, guards: [{ name: 'wish_mut_all', row: row(1, 0), bad: false }, { name: 'new_false_all', row: row(0, 0), bad: false }] };
    assert.ok(rt.ovAccept_(cmp, 'dev', [], 0, {}).accept, 'ohne die Regel angenommen');
    const acc = rt.ovAccept_(cmp, 'dev', [], 0, { noFalseRise: true });
    assert.ok(!acc.accept && acc.bad.includes('wish_mut_all'), JSON.stringify(acc));
  });

  test('Urteilstest: ohne Auswahl und Lockbox, Arme ohne Listenstufe, nur Wünsche und Neu-Fälle mit Gegenprobe, Bericht teilbar', () => {
    const w = rankWorld(), rt = w.rt;
    const act = w.file('reqalign-ov-active.json');
    act.cfg = Object.assign({}, BASE, { lm: 'gemini-3.8-flash', ln: 30, lb: 0.5 });
    const store = rt.buildContainer().store; store.write_('reqalign-ov-active.json', act); store.save();
    rt.CacheService.getScriptCache().remove('ov:active');
    // eine erfundene Teilanforderung, die in der Testwelt kein Ticket abdeckt: Gegenprobe sauber, Annahme möglich
    rt.EVAL_MUTATIONS_REAL_ = ['Außerdem muss jede Abweichung automatisch als Comic im Intranet veröffentlicht werden.'];
    rt.OVR_URTEIL_.w = 60; // Testwelt: nur Wünsche mit Land sind eindeutig abgedeckt, dafür braucht es mehr Fälle
    rt.urteilTestStart();
    const st = w.run(400).st, ph = phases(st);
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.ok(!st.error, st.error);
    assert.strictEqual(st.quick, 'urteil');
    assert.ok(ph.includes('VALIDATION') && !ph.includes('LOCKBOX') && !ph.includes('R_POINT'), ph.join(' '));
    assert.strictEqual(st.winner.cfg.rq, 2);
    assert.strictEqual(st.winner.cfg.lm, 'gemini-3.8-flash', 'aktiviert würde der volle aktive Weg');
    // Messung ohne Listenstufe; nur der Integrationstest der Aktivierung (zwei Suchen) nutzt den vollen Weg mit Liste
    assert.ok((w.log.models['gemini-3.8-flash'] || 0) <= 4, 'Messung ohne Listenstufe: ' + JSON.stringify(w.log.models));
    const r = st.valResult;
    assert.strictEqual(r.main.key, 'wish_own_all');
    assert.strictEqual(r.b.cases, rt.OVR_URTEIL_.w + rt.OVR_URTEIL_.n + rt.OVR_URTEIL_.l, 'nur die gewählten Fälle');
    // ganze Tickets als Wunsch, wie Chris' Test in der App: jeder Schritt gemessen
    const bm = r.b.metrics, am = r.a.metrics;
    ['live1', 'live_own_all', 'live_mut_all', 'live_false_all', 'l_long', 'l_parts', 'l_cand', 'l_part_own', 'l_capped', 'l_rest', 'w_cand', 'w_part_own'].forEach((k) => assert.strictEqual(typeof bm[k], 'number', k + ' ' + JSON.stringify(bm)));
    assert.ok(bm.live_own_all > am.live_own_all, 'v2 erkennt das ganze Ticket öfter: ' + am.live_own_all + ' → ' + bm.live_own_all);
    assert.strictEqual(bm.live_mut_all, 0, 'Ticket plus erfundene Anforderung nie „gibt es schon“');
    assert.strictEqual(bm.live_false_all, 0, 'ohne eigenes Ticket nie „gibt es schon“');
    assert.ok(bm.l_cand > 0.9, 'eigenes Ticket unter den Kandidaten: ' + bm.l_cand);
    assert.ok(bm.wish1 === am.wish1 && typeof bm.wish1 === 'number', 'Ticket-Fälle zählen nicht in die Wunsch-Kennzahlen');
    assert.ok(typeof r.b.metrics.wish_own_all === 'number' && typeof r.b.metrics.new_false_all === 'number', JSON.stringify(r.b.metrics));
    assert.ok(w.log.prompts.some((p) => /Prüfe für jede Teilanforderung eines Wunsches/.test(p)), 'Arm B nutzt Urteil v2');
    const now = w.file('reqalign-ov-active.json');
    assert.ok(r.accept && r.main.better > r.main.worse, r.verdict);
    assert.ok(ph.includes('ACTIVATE'), ph.join(' '));
    assert.strictEqual(now.cfg.rq, 2);
    assert.strictEqual(now.cfg.lm, 'gemini-3.8-flash', 'aktiv ist der volle Weg mit Liste und Urteil v2');
    assert.strictEqual(now.prev.cfg.lm, 'gemini-3.8-flash', 'Rückweg auf den Stand davor');
    assert.strictEqual(now.prev.cfg.rq, undefined);
    const text = rt.overnightReport();
    assert.ok(/Urteilstest/.test(text) && /wish own all A/.test(text) && /Ticket als Wunsch Schritte: Teile je Fall/.test(text), text);
    assert.strictEqual(rt.diagSelfCheck_(text.split('\n\n')[0]).replaced, 0, text);
  });

  test('Urteilstest: Urteil v2 sagt bei einer erfundenen Teilanforderung einmal mehr „gibt es schon“: abgelehnt, nichts aktiviert', () => {
    const w = rankWorld(), rt = w.rt;
    const act0 = JSON.stringify(w.file('reqalign-ov-active.json'));
    rt.OVR_URTEIL_.w = 60;
    // die Zusatzanforderung deckt in der Testwelt ein anderes Ticket (Excel): v2 sagt dann beim Wunsch samt Zusatz „gibt es schon“
    rt.EVAL_MUTATIONS_REAL_ = ['Außerdem wollen wir das in Excel haben.'];
    rt.urteilTestStart();
    const st = w.run(400).st, r = st.valResult;
    assert.strictEqual(st.phase, 'DONE');
    assert.ok(r.main.better > r.main.worse, 'Gewinn bei der Haupt-Kennzahl');
    assert.ok(!r.accept && /wish_mut_all/.test(r.verdict), r.verdict);
    assert.ok(!phases(st).includes('ACTIVATE'));
    assert.strictEqual(JSON.stringify(w.file('reqalign-ov-active.json')), act0);
  });

  test('Urteil v2: ein einzelnes Fachwort ist kein Beleg (höchstens teilweise, Satz aus dem Ticket, als solcher markiert)', () => {
    const rt = rankWorld().rt, seen = [];
    const ans = (p) => ({ items: [{ part: 1, verdict: 'identisch', source: num(p, 'ADFCR-1'), quote: 'Store' }] });
    const out = rt.rqMatchLlm_(fakeC(ans, seen), [PARTS[0]], [[ROW1]], { rq: 2, wish: PARTS[0].text });
    assert.strictEqual(out[0].verdict, 'teilweise', JSON.stringify(out[0]));
    assert.ok(out[0].auto && out[0].quote.length > 10, out[0].quote);
    const ok = rt.rqMatchLlm_(fakeC((p) => ({ items: [{ part: 1, verdict: 'identisch', source: num(p, 'ADFCR-1'), quote: 'Safety Stock' }] }), []), [PARTS[0]], [[ROW1]], { rq: 2, wish: PARTS[0].text });
    assert.strictEqual(ok[0].verdict, 'identisch', 'zwei Wörter reichen');
  });

  test('Bezugsteil: „dies …“ immer, „Es soll möglich sein, den Bestellvorschlag …“ mit eigenem Gegenstand nicht', () => {
    const rt = rankWorld().rt;
    assert.strictEqual(rt.rqIsRef_({ text: 'Dies soll für alle Länder gelten', fields: { object: 'Länder' } }), true);
    assert.strictEqual(rt.rqIsRef_({ text: 'Es soll für alle Länder gelten', fields: {} }), true);
    assert.strictEqual(rt.rqIsRef_({ text: 'Es soll möglich sein, den Bestellvorschlag zu sperren', fields: { object: 'Bestellvorschlag' } }), false);
    assert.strictEqual(rt.rqIsRef_({ text: 'Sicherheitsbestand pflegen', fields: {} }), false);
  });

  test('Entwurf: Abgrenzung nur bei „nur das Neue“, sonst Bezug; Widerspruch eigener Abschnitt', () => {
    const rt = rankWorld().rt;
    const ref = { id: 'ADFCR-1', url: '', title: 'T' };
    const pts = { items: [{ text: 'A', status: 'exists', verdict: 'identisch', ref }, { text: 'B', status: 'new', verdict: 'widerspruechlich', ref: { id: 'ADFCR-2', url: '', title: 'U' } }] };
    assert.ok(/Abgrenzung \(gibt es schon\)/.test(rt.scopeMarkup_(pts, true)));
    assert.ok(/Bezug \(dazu gibt es schon\)/.test(rt.scopeMarkup_(pts, false)));
    assert.ok(/Widerspruch, vor der Umsetzung klären\n\* B: widerspricht ADFCR-2/.test(rt.scopeMarkup_(pts, true)));
  });

  test('Gemini: JSON-Aufrufe mit Temperatur 0 (gleicher Wunsch, gleiches Urteil), Fließtext 0,2', () => {
    const rt = rankWorld().rt;
    assert.strictEqual(rt.generateBody('x', true, true).generationConfig.temperature, 0);
    assert.strictEqual(rt.generateBody('x', false, false).generationConfig.temperature, 0.2);
  });

  test('Ganzprüfung: Treffer zählt nur, wenn sein Ticket sie besteht; anderer Zusammenhang streicht das Ticket; Duplikat nur mit wörtlichen Belegen für alle Teile', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const Q9 = 'Der Safety Stock wird je Store für O+G gepflegt.', Q9b = 'Die Pflege erfolgt im Dispo-System.', Q8 = 'Die Pflege der Tourenplanung erfolgt im Dispo-System.';
    const r9 = { source: 'jira', doc_id: 'ADFCR-9', title: 'Sicherheitsbestand O+G', heading: '', text: 'x' };
    const r8 = { source: 'jira', doc_id: 'ADFCR-8', title: 'Tourenplanung', heading: '', text: 'x' };
    const full = { 'jira:ADFCR-9': Q9 + ' ' + Q9b, 'jira:ADFCR-8': Q8 };
    rt.rqMatchLlm_ = (cc, parts) => {
      const out = [{ verdict: 'identisch', row: r9, quote: Q9, same: ['object', 'action'] }, { verdict: 'teilweise', row: r8, quote: Q8, same: ['object', 'action'] }];
      out.missing = []; out.full = full; return out;
    };
    let whole = {}, strict, strictCalls = 0, ctxCalls = [], gap, gapCalls = 0, gapPrompt = '';
    c.llm = { available: true, generate: (prompt) => {
      if (/^Eine Prüfung meint, dass einem Ticket/.test(prompt)) { gapCalls += 1; gapPrompt = prompt; return gap === undefined ? '{}' : typeof gap === 'string' ? gap : JSON.stringify(gap); }
      if (/^Prüfe unabhängig, ob ein vorhandenes Ticket/.test(prompt)) {
        strictCalls += 1;
        assert.ok(!/erste Prüfung|Duplikat/i.test(prompt), 'zweite Prüfung blind: kein Hinweis auf das erste Urteil');
        assert.ok(/Gegenbeispiel|counterexample/.test(prompt) && /Hauptgegenstand des Wunsches: Sicherheitsbestand O\+G/.test(prompt));
        const v = strict === undefined ? CONF : strict; return typeof v === 'string' ? v : JSON.stringify(v);
      }
      if (!/Prüfe, ob ein vorhandenes Ticket/.test(prompt)) return '{}';
      assert.ok(/Hauptgegenstand des Wunsches: Sicherheitsbestand O\+G/.test(prompt), 'Hauptsache im Prompt');
      const id = /Ticket (ADFCR-\d+) „/.exec(prompt)[1];
      if (/^Gegenprobe des Zusammenhangs/.test(prompt)) ctxCalls.push(id);
      return typeof whole[id] === 'string' ? whole[id] : JSON.stringify(whole[id]);
    } };
    const parts = [{ text: 'Sicherheitsbestand je Filiale für Obst und Gemüse pflegen', fields: {}, main: 'Sicherheitsbestand O+G' }, { text: 'Pflege im Dispo-System', fields: {}, main: 'Sicherheitsbestand O+G' }];
    const run = () => rt.requirementsAnalyse_(c, 'Wunsch: Sicherheitsbestand je Filiale für O+G pflegen, im Dispo-System.', [], [], rt.RAG_SOURCES_, { parts, rq: 2 });
    const ok9 = (p2, extra, dup) => ({ ticket_context: 'a', wish_context: 'a', same_context: true, parts: [{ part: 1, verdict: 'identisch', quote: Q9 }, p2], extra: extra || [], duplicate: !!dup });
    // 1. das zweite Ticket hat einen anderen Zusammenhang: es verschwindet, der Wunsch bleibt teilweise
    whole = { 'ADFCR-9': ok9({ part: 2, verdict: 'fehlt', quote: '' }), 'ADFCR-8': { ticket_context: 'b', wish_context: 'a', same_context: false, parts: [], extra: [], duplicate: false } };
    let r = run();
    assert.strictEqual(r.overall.state, 'teilweise', JSON.stringify(r.overall));
    assert.strictEqual(r.items[1].verdict, 'kein_treffer');
    assert.strictEqual(r.items[1].why, 'anderer Zusammenhang');
    assert.strictEqual(r.items[1].ref, null, 'das fremde Ticket taucht nicht auf');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.overall.whole.context_no)), ['ADFCR-8']);
    // 2. die Ganzprüfung des zweiten Tickets fällt aus: sein Treffer zählt nicht, bleibt aber als verwandt sichtbar
    whole['ADFCR-8'] = 'kein JSON';
    r = run();
    assert.strictEqual(r.items[1].verdict, 'verwandt', JSON.stringify(r.items[1]));
    assert.strictEqual(r.items[1].why, 'am ganzen Ticket nicht geprüft');
    assert.strictEqual(r.overall.whole.loose, 1);
    assert.strictEqual(r.items[0].verdict, 'identisch');
    // 3. ein Ticket deckt alles mit wörtlichen Belegen: Duplikat
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: Q9b }, [], true);
    r = run();
    assert.strictEqual(r.overall.state, 'abgedeckt', JSON.stringify(r.overall));
    assert.strictEqual(r.overall.confirmed.id, 'ADFCR-9');
    assert.strictEqual(r.overall.whole.near, '');
    assert.strictEqual(r.items[1].ref.id, 'ADFCR-9', 'der Teil zeigt auf das Ticket, das ihn wirklich deckt');
    assert.strictEqual(strictCalls, 1, 'vor „gibt es schon“ läuft genau eine zweite Prüfung');
    assert.strictEqual(r.overall.whole.counter, 'bestaetigt');
    // 3a. die zweite Prüfung nennt eine nicht abgedeckte Anforderung: kein „gibt es schon“, Grund in der Kopfzeile; Ticket bleibt teilweise
    strict = Object.assign({}, CONF, { uncovered_requirements: ['gilt nur für Österreich'], fully_covered: false });
    ctxCalls = [];
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise', JSON.stringify(r.overall));
    assert.ok(/zweite Prüfung bestätigt das Duplikat nicht \(zusätzlich: „Gilt nur für Österreich“\)/i.test(r.overall.label), r.overall.label);
    assert.strictEqual(r.overall.whole.denied, 'ADFCR-9');
    assert.strictEqual(r.overall.whole.counter, 'nicht_abgedeckt');
    assert.strictEqual(r.items[0].ref.id, 'ADFCR-9', 'gleicher Zusammenhang und Funktion bestätigt: Quelle bleibt als teilweise');
    assert.ok(!ctxCalls.includes('ADFCR-9'), 'Zusammenhang schon von der zweiten Prüfung geprüft: keine weitere Gegenprobe');
    // 3b. die zweite Prüfung fällt aus (keine lesbare Antwort): nicht bestätigt
    strict = 'kein JSON';
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.strictEqual(r.overall.whole.counter, 'ausfall');
    // 3c. nur ein Gegenbeispiel, sonst alles bestätigt: nicht bestätigt
    strict = Object.assign({}, CONF, { counterexample: 'Eine Umsetzung, die nur im Zentrallager pflegt, erfüllt das Ticket, aber nicht den Wunsch.' });
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.strictEqual(r.overall.whole.counter, 'gegenbeispiel');
    // 3d. kein Gegenbeispiel, aber fully_covered false: ein fehlendes Gegenbeispiel allein genügt nicht
    strict = Object.assign({}, CONF, { fully_covered: false });
    assert.strictEqual(run().overall.state, 'teilweise');
    strict = Object.assign({}, CONF, { same_function: undefined });
    r = run();
    assert.notStrictEqual(r.overall.state, 'abgedeckt', 'same_function fehlt: nicht bestätigt');
    assert.ok(r.items.every((it) => !it.ref || it.ref.id !== 'ADFCR-9'), 'Funktion nicht positiv bestätigt: Quelle fällt weg');
    // 3e. Widerspruch: nicht bestätigt, Kopfzeile nennt ihn
    strict = Object.assign({}, CONF, { contradictions: ['Ticket verbietet die Pflege im Dispo-System'] });
    r = run();
    assert.ok(/\(Widerspruch: „Ticket verbietet/.test(r.overall.label), r.overall.label);
    assert.strictEqual(r.overall.whole.counter, 'widerspruch');
    // 3f. andere Funktion oder anderer Zusammenhang: die Quelle fällt ganz weg (gemeinsamer Gegenstand allein reicht nicht)
    for (const bad of [{ same_function: false }, { same_context: false }]) {
      strict = Object.assign({}, CONF, bad);
      r = run();
      assert.notStrictEqual(r.overall.state, 'abgedeckt');
      assert.ok(r.items.every((it) => !it.ref || it.ref.id !== 'ADFCR-9'), 'ADFCR-9 taucht nicht mehr auf: ' + JSON.stringify(r.items));
      assert.strictEqual(r.items[0].why, 'anderer Zusammenhang');
      assert.ok(r.overall.whole.context_strict.includes('ADFCR-9'));
    }
    // 3g. „keine“ in den Listen der zweiten Prüfung ist kein Befund
    strict = Object.assign({}, CONF, { counterexample: 'Kein Gegenbeispiel.', uncovered_requirements: ['Keine'], contradictions: ['none'] });
    assert.strictEqual(run().overall.state, 'abgedeckt');
    // 3h. Lückenprüfung (QAS 15.12.2026): eine Lücke der zweiten Prüfung hält nur, wenn der Wunsch sie wörtlich verlangt und keine
    // wörtliche Ticketstelle sie schließt
    const WISH_AT = 'im Dispo-System';
    const gapRun = (g, extra) => { gap = g; gapCalls = 0; strict = Object.assign({}, CONF, { uncovered_requirements: ['Pflege im Dispo-System'], fully_covered: false }, extra || {}); return run(); };
    r = gapRun({ points: [{ point: 1, wish_quote: WISH_AT, ticket_quote: Q9b }] });
    assert.strictEqual(r.overall.state, 'abgedeckt', 'wörtliche Ticketstelle schließt die Lücke: ' + JSON.stringify(r.overall));
    assert.strictEqual(r.overall.whole.counter, 'nachgeprueft');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.overall.whole.gap)), { n: 1, t: 1, w: 0 });
    assert.strictEqual(gapCalls, 1);
    assert.ok(/Punkte:\n1\. Pflege im Dispo-System/.test(gapPrompt) && /Ticket ADFCR-9 „/.test(gapPrompt) && /Wunsch:\nWunsch: Sicherheitsbestand/.test(gapPrompt), gapPrompt);
    r = gapRun({ points: [{ point: 1, wish_quote: '', ticket_quote: '' }] });
    assert.strictEqual(r.overall.state, 'abgedeckt', 'der Wunsch verlangt den Punkt nicht');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.overall.whole.gap)), { n: 1, t: 0, w: 1 });
    // offen: Ticketstelle nicht wörtlich, nur ähnlich, zu kurz oder mit anderer Zahl; Wunschzitat nicht wörtlich im Wunsch; Punkt ohne Antwort
    for (const g of [{ point: 1, wish_quote: WISH_AT, ticket_quote: 'Gepflegt wird im Dispositionssystem.' },
      { point: 1, wish_quote: WISH_AT, ticket_quote: 'Dispo-System' },
      { point: 1, wish_quote: 'Pflege im Zentralsystem', ticket_quote: '' },
      { point: 2, wish_quote: '', ticket_quote: Q9b }]) {
      r = gapRun({ points: [g] });
      assert.strictEqual(r.overall.state, 'teilweise', JSON.stringify(g));
      assert.strictEqual(r.overall.whole.counter, 'nicht_abgedeckt', JSON.stringify(g));
      assert.ok(/zusätzlich: „Pflege im Dispo-System“/.test(r.overall.label), r.overall.label);
    }
    // Ausfall der Lückenprüfung: Ablehnung bleibt
    for (const g of ['kein JSON', { points: 'x' }]) {
      r = gapRun(g);
      assert.strictEqual(r.overall.state, 'teilweise');
      assert.strictEqual(r.overall.whole.counter, 'nicht_abgedeckt');
      assert.strictEqual(r.overall.whole.gap, null);
    }
    // zwei Punkte, einer geschlossen: der offene bleibt und steht in der Kopfzeile
    r = gapRun({ points: [{ point: 1, wish_quote: WISH_AT, ticket_quote: Q9b }, { point: 2, wish_quote: 'O+G', ticket_quote: '' }] },
      { uncovered_requirements: ['Pflege im Dispo-System', 'nur für Obst und Gemüse'] });
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.ok(/zusätzlich: „Nur für Obst und Gemüse“/i.test(r.overall.label), r.overall.label);
    // auch das Gegenbeispiel wird nachgeprüft; ohne Lücken mit Beleg bestätigt
    r = gapRun({ points: [{ point: 1, wish_quote: WISH_AT, ticket_quote: Q9b }] }, { uncovered_requirements: [], counterexample: 'Eine Umsetzung ohne Dispo-System erfüllt das Ticket, aber nicht den Wunsch.' });
    assert.strictEqual(r.overall.state, 'abgedeckt');
    // ohne Lückenprüfung: Widerspruch, andere Funktion, anderer Zusammenhang, „nicht ganz“ ohne genannte Lücke
    for (const bad of [{ contradictions: ['Ticket verbietet die Pflege im Dispo-System'] }, { same_function: false }, { same_context: false }, { uncovered_requirements: [] }]) {
      r = gapRun({ points: [{ point: 1, wish_quote: WISH_AT, ticket_quote: Q9b }] }, bad);
      assert.notStrictEqual(r.overall.state, 'abgedeckt', JSON.stringify(bad));
      assert.strictEqual(gapCalls, 0, JSON.stringify(bad));
    }
    gap = undefined;
    strict = undefined; strictCalls = 0;
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'fehlt', quote: '' });
    run();
    assert.strictEqual(strictCalls, 0, 'ohne Duplikat-Kandidat keine zweite Prüfung');
    // 4. Beleg nicht wörtlich im Ticket: kein Treffer für den Teil, kein Duplikat; gezählt für den Bericht
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: 'Gepflegt wird im Dispositionssystem der Zentrale.' }, [], true);
    r = run();
    assert.notStrictEqual(r.overall.state, 'abgedeckt');
    assert.strictEqual(r.overall.whole.quote_no, 1);
    // 4a. das Modell meldet ein Duplikat, aber ein Teil steht nur teilweise im Ticket: kein „gibt es schon“, eigene Kopfzeile
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'teilweise', quote: Q9b }, [], true);
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise', JSON.stringify(r.overall));
    assert.ok(/^Fast deckungsgleich mit ADFCR-9/.test(r.overall.label), r.overall.label);
    assert.strictEqual(r.overall.whole.near, 'ADFCR-9');
    // 4b. „Keine zusätzlichen Anforderungen“ in extra ist kein Zusatz; „Keine automatische Freigabe am Sonntag“ schon
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: Q9b }, ['Keine zusätzlichen Anforderungen.', '-', 'None', 'Es gibt keine weiteren Anforderungen'], true);
    assert.strictEqual(run().overall.state, 'abgedeckt');
    for (const x of ['Keine automatische Freigabe am Sonntag', 'No automatic approval for blocked articles', 'Kein Export für gesperrte Artikel']) {
      whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: Q9b }, [x], true);
      r = run();
      assert.strictEqual(r.overall.state, 'teilweise', x);
      assert.ok(r.overall.label.indexOf('zusätzlich: „' + x) >= 0, r.overall.label);
    }
    // 4c. Beleg mit Auslassung in eckigen Klammern über zwei Stellen zählt
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: 'Der Safety Stock wird je Store [...] Pflege erfolgt im Dispo-System.' }, [], true);
    assert.strictEqual(run().overall.state, 'abgedeckt');
    // 5. die erste Prüfung meldet „Duplikat“ und nennt trotzdem einen Zusatz: widersprüchlich, nie „gibt es schon“, auch wenn die zweite nichts findet
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: Q9b }, ['wöchentliche Pflege'], true);
    strictCalls = 0;
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.ok(/verlangt mehr \(zusätzlich: „Wöchentliche Pflege“\)/.test(r.overall.label), r.overall.label);
    assert.strictEqual(strictCalls, 0, 'kein Duplikat-Kandidat: keine zweite Prüfung');
    // 6. ohne „Duplikat“ der ersten Prüfung bleibt es bei teilweise, mit dem Zusatz in der Kopfzeile
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: Q9b }, ['wöchentliche Pflege'], false);
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.ok(/verlangt mehr \(zusätzlich/.test(r.overall.label), r.overall.label);
  });

  test('Gegenprobe des Zusammenhangs: Ticket mit Teil-Treffern fällt weg, wenn die strenge Prüfung „anderer Zusammenhang“ sagt; Ausfall lässt das erste Urteil; bestätigtes Duplikat braucht sie nicht', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const Q9 = 'Der Safety Stock wird je Store für O+G gepflegt.', Q9b = 'Die Pflege erfolgt im Dispo-System.';
    const r9 = { source: 'jira', doc_id: 'ADFCR-9', title: 'Sicherheitsbestand O+G', heading: '', text: 'x' };
    rt.rqMatchLlm_ = () => { const out = [{ verdict: 'identisch', row: r9, quote: Q9, same: ['object'] }, { verdict: 'fehlt', row: null, quote: '' }]; out.missing = []; out.full = { 'jira:ADFCR-9': Q9 + ' ' + Q9b }; return out; };
    const ok = (p2, dup) => ({ ticket_context: 'a', wish_context: 'a', same_context: true, parts: [{ part: 1, verdict: 'identisch', quote: Q9 }, p2], extra: [], duplicate: !!dup });
    let first, ctx, ctxCalls = 0;
    let counter = CONF;
    c.llm = { available: true, generate: (prompt) => {
      if (/^Prüfe unabhängig/.test(prompt)) return JSON.stringify(counter);
      if (!/Prüfe, ob ein vorhandenes Ticket/.test(prompt)) return '{}';
      if (/^Gegenprobe des Zusammenhangs/.test(prompt)) { ctxCalls += 1; assert.ok(/Hauptgegenstand des Wunsches: Kassenbon/.test(prompt)); return typeof ctx === 'string' ? ctx : JSON.stringify(ctx); }
      return JSON.stringify(first);
    } };
    const parts = [{ text: 'Kassenbon zeigt den Sicherheitsbestand', fields: {}, main: 'Kassenbon' }, { text: 'Anzeige an der Kasse', fields: {}, main: 'Kassenbon' }];
    const run = () => rt.requirementsAnalyse_(c, 'Wunsch: Kassenbon soll den Safety Stock je Store zeigen.', [], [], rt.RAG_SOURCES_, { parts, rq: 2 });
    // 1. erste Prüfung: gleicher Zusammenhang, ein Teil belegt; Gegenprobe: anderer Zusammenhang → Ticket fällt weg, Wunsch neu
    first = ok({ part: 2, verdict: 'fehlt', quote: '' });
    ctx = { ticket_context: 'b', wish_context: 'a', same_context: false, parts: [], extra: [], duplicate: false };
    let r = run();
    assert.strictEqual(ctxCalls, 1);
    assert.strictEqual(r.items[0].verdict, 'kein_treffer', JSON.stringify(r.items[0]));
    assert.strictEqual(r.items[0].why, 'anderer Zusammenhang');
    assert.strictEqual(r.items[0].ref, null, 'das fremde Ticket taucht nicht auf');
    assert.strictEqual(r.overall.state, 'neu', JSON.stringify(r.overall));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.overall.whole.context_strict)), ['ADFCR-9']);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.overall.whole.context_no)), ['ADFCR-9']);
    // 2. Gegenprobe bestätigt: Treffer bleibt, teilweise
    ctx = first;
    r = run();
    assert.strictEqual(r.items[0].verdict, 'identisch');
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r.overall.whole.context_strict)), []);
    // 3. Gegenprobe fällt aus (kein JSON): das erste Urteil bleibt
    ctx = 'kein JSON';
    assert.strictEqual(run().items[0].verdict, 'identisch');
    // 4. bestätigtes Duplikat (zweite Prüfung bestanden): keine Gegenprobe nötig
    first = ok({ part: 2, verdict: 'identisch', quote: Q9b }, true);
    ctxCalls = 0;
    r = run();
    assert.strictEqual(r.overall.state, 'abgedeckt', JSON.stringify(r.overall));
    assert.strictEqual(ctxCalls, 0);
    // 5. abgelehntes Duplikat, gleicher Zusammenhang und Funktion bestätigt: bleibt teilweise, keine weitere Gegenprobe (sie strich früher das richtige Ticket)
    counter = Object.assign({}, CONF, { uncovered_requirements: ['Anzeige an der Kasse'], fully_covered: false });
    ctx = { ticket_context: 'b', wish_context: 'a', same_context: false, parts: [], extra: [], duplicate: false };
    r = run();
    assert.strictEqual(ctxCalls, 0);
    assert.strictEqual(r.overall.state, 'teilweise', JSON.stringify(r.overall));
    assert.strictEqual(r.items[0].ref.id, 'ADFCR-9');
    // 6. abgelehnt, andere Funktion: Quelle fällt ganz weg, Wunsch neu
    counter = Object.assign({}, CONF, { same_function: false });
    r = run();
    assert.strictEqual(r.overall.state, 'neu', JSON.stringify(r.overall));
    assert.strictEqual(r.items[0].ref, null);
    // 7. zweite Prüfung fällt aus: Duplikat nicht bestätigt, die Gegenprobe entscheidet wie bei jedem anderen Ticket
    counter = 'x';
    c.llm.generate = ((g) => (prompt) => (/^Prüfe unabhängig/.test(prompt) ? 'kein JSON' : g(prompt)))(c.llm.generate);
    r = run();
    assert.strictEqual(ctxCalls, 1);
    assert.strictEqual(r.overall.state, 'neu', JSON.stringify(r.overall));
    assert.strictEqual(r.overall.whole.counter, 'ausfall');
  });

  test('Ganzprüfung: die ersten zwei Tickets der Trefferliste werden immer geprüft, auch wenn kein Teil sie nennt (Text wird nachgeladen)', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const Q7 = 'Der Safety Stock wird je Store für O+G gepflegt.';
    const r9 = { source: 'jira', doc_id: 'ADFCR-9', title: 'Anderes', heading: '', text: 'x' };
    rt.rqMatchLlm_ = () => { const out = [{ verdict: 'kein_treffer', row: null, quote: '', same: [] }]; out.missing = []; out.full = { 'jira:ADFCR-9': 'Etwas anderes steht hier.' }; return out; };
    const loaded = [];
    rt.rqFullTexts_ = (cc, rows) => { const o = {}; rows.forEach((r) => { loaded.push(r.doc_id); o[r.source + ':' + r.doc_id] = [[0, 'Ziel', Q7]]; }); return o; };
    const asked = [];
    c.llm = { available: true, generate: (prompt) => {
      if (/^Prüfe unabhängig/.test(prompt)) { asked.push('2:' + /Ticket (ADFCR-\d+) „/.exec(prompt)[1]); return JSON.stringify(CONF); }
      if (!/Prüfe, ob ein vorhandenes Ticket/.test(prompt)) return '{}';
      const id = /Ticket (ADFCR-\d+) „/.exec(prompt)[1]; asked.push(id);
      return JSON.stringify(id === 'ADFCR-7' ? { ticket_context: 'a', wish_context: 'a', same_context: true, parts: [{ part: 1, verdict: 'identisch', quote: Q7 }], extra: [], duplicate: true }
        : { ticket_context: 'b', wish_context: 'a', same_context: false, parts: [], extra: [], duplicate: false });
    } };
    const parts = [{ text: 'Sicherheitsbestand je Filiale für Obst und Gemüse pflegen', fields: {}, main: 'Sicherheitsbestand O+G' }];
    const hits = [{ source: 'jira', id: 'ADFCR-7', title: 'Sicherheitsbestand O+G' }, { source: 'confluence', id: 'C-1', title: 'Seite' }, { source: 'jira', id: 'ADFCR-9', title: 'Anderes' }, { source: 'jira', id: 'ADFCR-5', title: 'Drittes' }];
    const r = rt.requirementsAnalyse_(c, 'Wunsch: Sicherheitsbestand je Filiale für O+G pflegen.', [r9], hits, rt.RAG_SOURCES_, { parts, rq: 2 });
    assert.deepStrictEqual(asked.slice().sort(), ['2:ADFCR-7', 'ADFCR-7', 'ADFCR-9'], 'nur die ersten zwei Jira-Treffer, das Duplikat ein zweites Mal (zweite Prüfung)');
    assert.deepStrictEqual(loaded, ['ADFCR-7'], 'nur der fehlende Text wird nachgeladen');
    assert.strictEqual(r.overall.state, 'abgedeckt', JSON.stringify(r.overall));
    assert.strictEqual(r.items[0].ref.id, 'ADFCR-7');
  });

  test('Ganzprüfung: Beleg zählt Wort für Wort, Satzzeichen und Tabellenstriche nicht; erfundene oder zu kurze Belege fallen durch', () => {
    const rt = rankWorld().rt, H = 'Vorkauf | Feld | Wert | | Max. Menge | 6 Wochen Bedarf lt. Prognose | | Freigabe | Category Lead | Der Safety Stock wird je Store gepflegt.';
    assert.ok(rt.rqQuoteWhole_('Max. Menge: 6 Wochen Bedarf lt. Prognose', H), 'Tabellenzeile mit Doppelpunkt zitiert');
    assert.ok(rt.rqQuoteWhole_('Freigabe: Category Lead', H));
    assert.ok(rt.rqQuoteWhole_('Max. Menge | 6 Wochen […] Der Safety Stock wird je Store gepflegt.', H), 'Auslassung in eckigen Klammern');
    assert.ok(rt.rqQuoteWhole_('max. menge 6 wochen ... safety stock wird', H));
    assert.ok(!rt.rqQuoteWhole_('Max. Menge: 8 Wochen Bedarf', H), 'andere Zahl');
    assert.ok(!rt.rqQuoteWhole_('Menge Wochen Prognose', H), 'Wörter nicht in Folge');
    assert.ok(!rt.rqQuoteWhole_('Category', H) && !rt.rqQuoteWhole_('Category Lead', H), 'zu kurz');
    assert.ok(!rt.rqQuoteWhole_('Freigabe … Category … Lead … Store … Wert', H), 'mehr als vier Stücke');
    assert.ok(!rt.rqQuoteWhole_('Freigabe Category Lead … steht so nicht da', H), 'ein Stück fehlt');
    assert.ok(!rt.rqQuoteWhole_('Stock wird je Stor', H), 'kein Teilwort');
    assert.ok(rt.rqQuoteWhole_('Der Safety Stock wird je Store gepflegt Max. Menge 6 Wochen', H), 'zwei wörtliche Stücke ohne Auslassungszeichen');
    assert.strictEqual(rt.rqQuoteWhy_('Menge Wochen Prognose Store', H), 'umgestellt', 'lose Wörter zählen nie');
    assert.ok(rt.rqQuoteShortOk_('Category Lead', H, 'Freigabe durch den Category Lead'), 'Zwei-Wort-Beleg, den der Teil nennt');
    assert.ok(!rt.rqQuoteShortOk_('Category Lead', H, 'Freigabe durch die Filiale'), 'Zwei-Wort-Beleg, den der Teil nicht nennt');
    assert.ok(!rt.rqQuoteShortOk_('Lead Category', H, 'Category Lead'), 'nicht am Stück im Ticket');
    const T = 'Soll-Zustand - Safety stock in pieces per store and article. - Order proposal = forecast + safety stock. - Maintenance by the regional dispatcher. Scope: all stores.';
    assert.ok(rt.rqQuoteWhole_('Safety stock in pieces per store and article. - Maintenance by the regional dispatcher.', T), 'zwei Aufzählungspunkte ohne Auslassungszeichen aneinandergereiht');
    assert.ok(rt.rqQuoteWhole_('Order proposal = forecast + safety stock. Scope: all stores.', T));
    assert.ok(!rt.rqQuoteWhole_('Safety stock in pieces per store and article. - Maintenance by the central dispatcher.', T), 'ein Satz steht so nicht im Ticket');
    assert.ok(!rt.rqQuoteWhole_('Safety stock by the regional dispatcher', T), 'Wörter aus zwei Sätzen ohne Satzgrenze zusammengezogen');
    assert.strictEqual(rt.rqQuoteWhy_('Safety stock in pieces per store and article.', T), '');
    assert.strictEqual(rt.rqQuoteWhy_('Safety stock by the regional dispatcher', T), 'umgestellt', 'Wörter da, Folge anders');
    assert.strictEqual(rt.rqQuoteWhy_('Der Sicherheitsbestand wird je Filiale pro Artikel in Stück gepflegt', T), 'frei', 'übersetzt');
    assert.strictEqual(rt.rqQuoteWhy_('a … b … c … d … e', T), 'stuecke');
    assert.strictEqual(rt.rqQuoteWhy_('Scope', T), 'kurz');
  });

  test('Ganzprüfung: Beleg aus Stücken zählt nie, wenn eine Zahl oder Verneinung vom Ticket abweicht (ChatGPT-Gegengutachten 14.12.2026)', () => {
    const rt = rankWorld().rt;
    const D = 'Die maximale Dauer der Sperre beträgt 6 Tage je Filiale und Artikel, danach wird sie automatisch aufgehoben und protokolliert.';
    const E = 'Die automatische Freigabe der Bestellung ist erlaubt für alle Filialen im Land und wird im Protokoll vermerkt.';
    const N = 'Die automatische Freigabe der Bestellung ist nicht erlaubt für alle Filialen im Land und wird im Protokoll vermerkt.';
    // Fehlerbilder: andere Zahl, Verneinung dazu, Verneinung weggelassen
    assert.strictEqual(rt.rqQuoteWhy_('Die maximale Dauer der Sperre beträgt 8 Tage je Filiale und Artikel, danach wird sie automatisch aufgehoben und protokolliert.', D), 'abweichung');
    assert.strictEqual(rt.rqQuoteWhy_('Die automatische Freigabe der Bestellung ist nicht erlaubt für alle Filialen im Land und wird im Protokoll vermerkt.', E), 'abweichung');
    assert.strictEqual(rt.rqQuoteWhy_('Die automatische Freigabe der Bestellung ist erlaubt für alle Filialen im Land und wird im Protokoll vermerkt.', N), 'abweichung');
    assert.strictEqual(rt.rqQuoteWhy_('erlaubt für alle Filialen im Land', N), 'abweichung', 'wörtliches Stück direkt hinter einer Verneinung');
    // korrekte Gegenbeispiele: wörtlich, umgestellt ohne Sinnänderung, Verneinung mitzitiert
    assert.strictEqual(rt.rqQuoteWhy_('Die maximale Dauer der Sperre beträgt 6 Tage je Filiale und Artikel', D), '');
    assert.strictEqual(rt.rqQuoteWhy_('Die automatische Freigabe der Bestellung ist nicht erlaubt', N), '');
    assert.strictEqual(rt.rqQuoteWhy_('danach wird sie automatisch aufgehoben und protokolliert die maximale Dauer der Sperre beträgt 6 Tage', D), '', 'umgestellte Stücke, Zahl gleich');
    assert.strictEqual(rt.rqQuoteWhy_('erlaubt für alle Filialen im Land', E), '');
    assert.strictEqual(rt.rqQuoteWhy_('Freigabe der Bestellung ist erlaubt', 'Keine Sperre. Freigabe der Bestellung ist erlaubt.'), '', 'Verneinung im Satz davor zählt nicht');
    assert.ok(rt.rqNoPoint_('Keine zusätzlichen Anforderungen.') && rt.rqNoPoint_('none') && rt.rqNoPoint_('-') && rt.rqNoPoint_(''));
    assert.ok(!rt.rqNoPoint_('Keine automatische Freigabe am Sonntag') && !rt.rqNoPoint_('No automatic approval for blocked articles'));
  });

  test('Hauptsache (Chris 11.12.): Funktion Y für eine andere Maske ist nur verwandt, für dieselbe Maske ein Treffer', () => {
    const rt = rankWorld().rt;
    const Q = 'Die Liste kann nach Excel exportiert werden.';
    const content = { 'jira:ADFCR-1': [[0, 'Ziel', Q]] };
    let prompt0 = '';
    const mk = (verdict, mainSame) => ({
      llm: { generate: (prompt) => { prompt0 = prompt; const n = Number((/\[(\d+)\] Ticket ADFCR-1 /.exec(prompt) || [])[1]);
        const it = { part: 1, verdict, source: n, quote: Q, same: ['action'] };
        if (mainSame !== undefined) it.main_same = mainSame;
        return JSON.stringify({ main: 'Maske Leergutabrechnung', items: [it], missing: [] }); } },
      retriever: { segments_: () => [{ mask: {}, view: { content: (keys) => { const o = {}; keys.forEach((k) => { o[k] = content[k] || []; }); return o; } } }] },
    });
    const parts = [{ text: 'Die Liste der Leergutabrechnung nach Excel exportieren', fields: { object: 'Liste' } }];
    const run = (v, m) => rt.rqMatchLlm_(mk(v, m), parts, [[ROW1]], { rq: 2, wish: 'Neue Maske Leergutabrechnung mit Excel-Export.' });
    let out = run('identisch', false);
    assert.strictEqual(out[0].verdict, 'kein_treffer', JSON.stringify(out[0]));
    assert.strictEqual(out[0].why, 'andere Hauptsache');
    assert.strictEqual(out[0].row, null, 'das fremde Ticket taucht nicht auf');
    assert.strictEqual(run('teilweise', false)[0].verdict, 'kein_treffer');
    assert.strictEqual(run('verwandt', false)[0].row, null, 'auch nicht als verwandt');
    assert.strictEqual(run('verwandt', true)[0].verdict, 'verwandt');
    assert.strictEqual(run('identisch', true)[0].verdict, 'identisch', 'dieselbe Hauptsache bleibt Treffer');
    assert.strictEqual(run('identisch', undefined)[0].verdict, 'identisch', 'ohne Angabe ändert sich nichts');
    assert.strictEqual(run('widerspruechlich', false)[0].verdict, 'widerspruechlich', 'nur Treffer werden gesenkt');
    assert.strictEqual(out.main, 'Maske Leergutabrechnung');
    assert.ok(/Hauptgegenstand/.test(prompt0) && /"main_same"/.test(prompt0), 'Prompt fragt nach der Hauptsache');
  });

  test('Urteil v2: „teilweise“ ohne gleiche Aktion und ohne gleichen Zielzustand ist nur verwandt (Thema gleich)', () => {
    const rt = rankWorld().rt;
    const content = { 'jira:ADFCR-1': [[0, 'Ziel', 'Der Safety Stock wird je Store für O+G gepflegt.']] };
    const mk = (same) => ({
      llm: { generate: (prompt) => { const n = Number((/\[(\d+)\] Ticket ADFCR-1 /.exec(prompt) || [])[1]);
        return JSON.stringify({ items: [{ part: 1, verdict: 'teilweise', source: n, quote: 'Der Safety Stock wird je Store für O+G gepflegt.', same }], missing: [] }); } },
      retriever: { segments_: () => [{ mask: {}, view: { content: (keys) => { const o = {}; keys.forEach((k) => { o[k] = content[k] || []; }); return o; } } }] },
    });
    const parts = [{ text: 'Sicherheitsbestand vor Feiertagen automatisch an die Tafel melden', fields: {} }];
    let out = rt.rqMatchLlm_(mk(['object', 'process']), parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].verdict, 'verwandt', JSON.stringify(out[0]));
    out = rt.rqMatchLlm_(mk(['object', 'action']), parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].verdict, 'teilweise');
    out = rt.rqMatchLlm_(mk(['object', 'process']), parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].why, 'nur Thema gleich');
    out = rt.rqMatchLlm_(mk(['object', 'target']), parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].verdict, 'teilweise', 'gleicher Zielzustand reicht');
    out = rt.rqMatchLlm_(mk([]), parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].verdict, 'verwandt', 'ohne Merkmale der KI: nicht belegt, also verwandt (Rat R5)');
    out = rt.rqMatchLlm_(mk(['object', 'scope']), [{ text: 'Dies soll für alle Länder gelten', fields: {} }], [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].verdict, 'verwandt', 'Bezugsteil ohne Gegenstand im selben Ticket: nur verwandt (Rat R8)');
    assert.strictEqual(out[0].why, 'Bezugsteil nicht im selben Ticket');
    assert.ok(/"same": \["…"\]/.test(rt.RQ_MATCH2_PROMPT_), 'Beispiel im Prompt legt keine Merkmale nahe');
    assert.ok(/Wareneingang/.test(rt.RQ_MATCH2_PROMPT_), 'Prozessrichtung im Prompt (Rat F4)');
  });

  test('Regelwerk (Rat 10.12.2026): Gesamturteil, Offline-Leitplanke, Widerspruch nur mit Beleg', () => {
    const rt = rankWorld().rt;
    const it = (verdict, id, why) => ({ verdict, why, ref: id ? { source: 'jira', id, title: 't', url: '' } : null });
    // R11: technischer Ausfall zählt wie kein Treffer, nicht als „unklar“
    assert.strictEqual(rt.rqOverall_([it('unklar', null, 'kein Beleg im Kandidaten'), it('unklar', null, 'ohne Urteil der KI')]).state, 'neu');
    assert.strictEqual(rt.rqOverall_([it('unklar', null, 'zu kurz für ein Urteil'), it('unklar', null, 'zu kurz für ein Urteil')]).state, 'unklar');
    // R13: ohne KI nie „gibt es schon“ oder „teilweise“
    const c = { embedder: { name: 'default', embed: () => { throw new rt.LlmUnavailable('aus'); } } };
    const row = { source: 'jira', doc_id: 'ADFCR-1', title: 'Safety Stock je Store pflegen', text: 'Der Safety Stock wird je Store für O+G gepflegt.' };
    const off = rt.rqMatchOffline_(c, [{ text: 'Safety Stock je Store für O+G pflegen' }], [[row]]);
    assert.ok(['verwandt', 'unklar'].indexOf(off[0].verdict) >= 0, JSON.stringify(off[0]));
  });

  test('Regelwerk (Rat 10.12.2026, F1): viele gemeinsame Fachwörter und ein dünnes Ein-Satz-Ticket ergeben kein „teilweise“', () => {
    const rt = rankWorld().rt;
    // Synthetischer Fall wie Tafel/Feiertag: gleiches Thema (O+G, Feiertag), andere Änderung (Spende statt Bestellung)
    const content = { 'jira:ADFCR-1': [[0, 'Ziel', 'Vor Feiertagen wird die O+G-Bestellung erhöht.']] };
    const mk = (verdict, same) => ({
      llm: { generate: (prompt) => { const n = Number((/\[(\d+)\] Ticket ADFCR-1 /.exec(prompt) || [])[1]);
        return JSON.stringify({ items: [{ part: 1, verdict, source: n, quote: 'Vor Feiertagen wird die O+G-Bestellung erhöht.', same }], missing: [] }); } },
      retriever: { segments_: () => [{ mask: {}, view: { content: (keys) => { const o = {}; keys.forEach((k) => { o[k] = content[k] || []; }); return o; } } }] },
    });
    const parts = [{ text: 'Übrige O+G-Ware vor Feiertagen automatisch der Tafel als Spende melden', fields: {} }];
    const out = rt.rqMatchLlm_(mk('teilweise', ['object', 'scope']), parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].verdict, 'verwandt', JSON.stringify(out[0]));
    assert.strictEqual(rt.rqOverall_(out.map((x) => ({ verdict: x.verdict, ref: { source: 'jira', id: 'ADFCR-1' } }))).state, 'neu');
    // R3: Widerspruch nur mit wörtlichem Beleg
    const w = rt.rqMatchLlm_({ llm: { generate: (prompt) => { const n = Number((/\[(\d+)\] Ticket ADFCR-1 /.exec(prompt) || [])[1]);
      return JSON.stringify({ items: [{ part: 1, verdict: 'widerspruechlich', source: n, quote: 'Steht so nirgends im Ticket.', same: ['object'] }], missing: [] }); } },
    retriever: mk('x', []).retriever }, parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.notStrictEqual(w[0].verdict, 'widerspruechlich', JSON.stringify(w[0]));
  });

  test('Umsetzungsstatus: Status „Rejected“ mit Lösung „Fertig“ ist abgelehnt, nicht umgesetzt', () => {
    const rt = rankWorld().rt;
    assert.strictEqual(rt.implStatus_({ source: 'jira', res: 'Fertig', status: 'Rejected' }).state, 'abgelehnt');
    assert.strictEqual(rt.implStatus_({ source: 'jira', res: 'Fertig', status: 'Done' }).state, 'umgesetzt');
    assert.strictEqual(rt.implStatus_({ source: 'jira', res: 'Duplicate', status: 'Rejected' }).state, 'duplikat');
    assert.strictEqual(rt.implStatus_({ source: 'jira', res: 'Storniert', status: 'Geschlossen' }).state, 'abgelehnt');
  });

  test('Zerlegen: Satzfetzen („Indem …“, „Und …“) bleiben beim Teil davor', () => {
    const rt = rankWorld().rt;
    const got = rt.rqSplitParse_(JSON.stringify({ items: [{ text: 'Projected Stock rollierend berechnen' }, { text: 'Indem offene Wareneingänge einbezogen werden' }, { text: 'Und Filialbestellungen abgezogen werden' }, { text: 'Artikel 80000 bis 84999 ausschließen' }] }));
    assert.strictEqual(got.length, 2);
    assert.ok(/berechnen, indem offene .*, und Filialbestellungen/.test(got[0].text), got[0].text);
  });
};
