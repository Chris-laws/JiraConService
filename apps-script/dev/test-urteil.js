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

  test('Urteil v2: ganzes Ticket als Wunsch (lang, viele Teile) darf „gibt es schon“ heißen, wenn die KI nichts außerhalb der Teile sieht', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    let missing = [];
    const row = { source: 'jira', doc_id: 'ADFCR-9', title: 'T', heading: '', text: 'x' };
    rt.rqMatchLlm_ = (cc, parts) => { const out = parts.map(() => ({ verdict: 'identisch', row, quote: 'x', same: [] })); out.missing = missing; return out; };
    const parts = [1, 2, 3, 4, 5, 6].map((i) => ({ text: 'Teil ' + i, fields: {} }));
    const long = 'Ticket als Wunsch. '.repeat(200); // 3800 Zeichen: über der alten Grenze von 3000
    const run = (opts) => rt.requirementsAnalyse_(c, long, [], [], rt.RAG_SOURCES_, Object.assign({ parts }, opts));
    const ok = run({ rq: 2 });
    assert.strictEqual(ok.overall.state, 'abgedeckt', JSON.stringify(ok.overall));
    assert.deepStrictEqual(ok.cands.length, 6, 'Kandidaten je Teil für die Messung');
    missing = ['Freigabe durch die Bereichsleitung'];
    const rest = run({ rq: 2 });
    assert.strictEqual(rest.overall.state, 'teilweise');
    assert.strictEqual(rest.overall.capped, 'rest');
    assert.ok(/Bereichsleitung/.test(rest.overall.label), rest.overall.label);
    missing = null; // KI nannte nichts: wie bisher gekappt
    assert.strictEqual(run({ rq: 2 }).overall.capped, 'lang');
    missing = [];
    const v1 = run({}); // Urteil v1 unverändert: langer Text bleibt gekappt
    assert.strictEqual(v1.overall.state, 'teilweise');
    assert.strictEqual(v1.overall.capped, 'lang');
    const short = rt.requirementsAnalyse_(c, 'Kurzer Wunsch.', [], [], rt.RAG_SOURCES_, { parts: parts.slice(0, 2), rq: 2 });
    assert.strictEqual(short.overall.state, 'abgedeckt');
    missing = ['etwas anderes'];
    assert.strictEqual(rt.requirementsAnalyse_(c, 'Kurzer Wunsch.', [], [], rt.RAG_SOURCES_, { parts: parts.slice(0, 2), rq: 2 }).overall.state, 'teilweise',
      'auch kurz: sieht die KI eine weitere Anforderung, nie „gibt es schon“');
  });

  test('Duplikat-Prüfung: ganzer Wunsch gegen ganzes Ticket; Duplikat nur bei gleichem Ziel, nur Details als Unterschied und wörtlichem Beleg', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const row = { source: 'jira', doc_id: 'ADFCR-9', title: 'Sicherheitsbestand O+G', heading: '', text: 'x' };
    const full = { 'jira:ADFCR-9': 'Der Safety Stock wird je Store für O+G gepflegt. Die Pflege erfolgt im Dispo-System.' };
    let verdicts = ['teilweise', 'identisch'], missing = [], answer = null, calls = 0;
    rt.rqMatchLlm_ = (cc, parts) => {
      const out = parts.map((p, i) => ({ verdict: verdicts[i], row: verdicts[i] === 'kein_treffer' ? null : row, quote: 'Der Safety Stock wird je Store für O+G gepflegt.', same: ['object', 'action'] }));
      out.missing = missing; out.full = full; return out;
    };
    c.llm = { available: true, generate: (prompt) => { if (/Prüfe, ob ein vorhandenes Ticket/.test(prompt)) return '{}'; /* Ganzprüfung: hier nicht Thema */ calls += 1; assert.ok(/Ticket ADFCR-9/.test(prompt) && /Dispo-System/.test(prompt), 'ganzes Ticket im Prompt');
      assert.ok(/Offen \(im Ticket nicht ausdrücklich gefunden\):\n1\. Sicherheitsbestand/.test(prompt), 'teilweise-Teile als offene Punkte'); return JSON.stringify(answer); } };
    const parts = [{ text: 'Sicherheitsbestand je Filiale für Obst und Gemüse pflegen, wöchentlich', fields: {} }, { text: 'Pflege im Dispo-System', fields: {} }];
    const run = () => rt.requirementsAnalyse_(c, 'Wunsch: Sicherheitsbestand je Filiale für O+G pflegen, wöchentlich, im Dispo-System.', [], [], rt.RAG_SOURCES_, { parts, rq: 2 });
    answer = { same_goal: true, differences: [{ text: 'wöchentlich', kind: 'detail' }], quote: 'Der Safety Stock wird je Store für O+G gepflegt.' };
    assert.ok(!run().overall.dup, 'offener Punkt ohne eigene Stelle im Ticket: kein Duplikat');
    assert.ok(/nicht im Ticket belegt/.test(run().overall.dup_no.text));
    answer.covered = [{ point: 1, quote: 'Steht nicht im Ticket.' }];
    assert.ok(!run().overall.dup, 'Stelle zum offenen Punkt nicht wörtlich');
    answer = { same_goal: true, differences: [{ text: 'wöchentlich', kind: 'detail' }], quote: 'Der Safety Stock wird je Store für O+G gepflegt.', covered: [{ point: 1, quote: 'Die Pflege erfolgt im Dispo-System.' }] };
    answer = Object.assign({}, answer, { covered: [{ point: 1, quote: answer.quote }] });
    assert.ok(!run().overall.dup, 'Ziel-Beleg als Stelle für den offenen Punkt zählt nicht');
    answer = Object.assign({}, answer, { covered: [{ point: 1, quote: 'Dispo-System' }] });
    assert.ok(!run().overall.dup, 'zwei Wörter sind keine eigene Stelle');
    answer = Object.assign({}, answer, { covered: [{ point: 1, quote: 'Die Pflege erfolgt im Dispo-System.' }] });
    let r = run();
    assert.ok(r.overall.via && r.overall.via.dup && !r.overall.via.lift, 'Weg gemessen');
    assert.strictEqual(r.overall.state, 'abgedeckt', JSON.stringify(r.overall));
    assert.strictEqual(r.overall.dup.id, 'ADFCR-9');
    assert.strictEqual(JSON.stringify(r.overall.dup.details), '["Wöchentlich"]');
    assert.strictEqual(r.overall.covering[0].id, 'ADFCR-9');
    assert.ok(/Duplikat von ADFCR-9/.test(r.overall.label));
    // eine Zusatzanforderung, ein Gegensatz, unbekannte Art oder anderes Ziel: kein Duplikat
    [[{ text: 'nur an Feiertagen', kind: 'extra' }], [{ text: 'monatlich statt je Store', kind: 'conflict' }], [{ text: 'x', kind: 'vielleicht' }], ['wöchentlich']].forEach((d) => {
      answer = { same_goal: true, differences: d, quote: 'Der Safety Stock wird je Store für O+G gepflegt.', covered: [{ point: 1, quote: 'Die Pflege erfolgt im Dispo-System.' }] };
      assert.strictEqual(run().overall.state, 'teilweise', JSON.stringify(d));
    });
    answer = { same_goal: false, differences: [], quote: 'Der Safety Stock wird je Store für O+G gepflegt.' };
    assert.strictEqual(run().overall.state, 'teilweise', 'anderes Ziel');
    answer = { same_goal: true, differences: [{ text: 'wöchentlich', kind: 'detail' }], quote: 'Steht so nicht im Ticket.' };
    assert.strictEqual(run().overall.state, 'teilweise', 'Beleg nicht wörtlich');
    answer = { same_goal: true, differences: [{ text: 'wöchentlich', kind: 'detail' }], quote: 'Safety' };
    assert.strictEqual(run().overall.state, 'teilweise', 'ein Wort ist kein Beleg');
    answer = { same_goal: true, differences: [], quote: 'Der Safety Stock wird je Store für O+G gepflegt.' };
    assert.strictEqual(run().overall.state, 'teilweise', 'ein „teilweise“-Teil muss als Unterschied eingeordnet sein');
    // nur Teile mit Beleg der KI zählen; jeder eigene Teil muss in diesem Ticket stehen
    answer = { same_goal: true, differences: [{ text: 'wöchentlich', kind: 'detail' }], quote: 'Der Safety Stock wird je Store für O+G gepflegt.', covered: [{ point: 1, quote: 'Die Pflege erfolgt im Dispo-System.' }] };
    calls = 0; verdicts = ['identisch', 'kein_treffer'];
    assert.strictEqual(run().overall.state, 'teilweise'); assert.strictEqual(calls, 0, 'ein Teil fehlt im Ticket: keine Prüfung');
    verdicts = ['teilweise', 'identisch'];
    const real = rt.rqMatchLlm_;
    rt.rqMatchLlm_ = (cc, ps) => { const o = real(cc, ps); o[0].auto = true; return o; };
    assert.strictEqual(run().overall.state, 'teilweise'); assert.strictEqual(calls, 0, 'ersetzter Beleg zählt nicht');
    rt.rqMatchLlm_ = real;
    // abgelehntes Ticket: Duplikat bleibt erkannt, Status geht mit (Anzeige „schon gewünscht, abgelehnt“)
    row.status = 'Rejected';
    assert.strictEqual(run().overall.dup.impl, 'abgelehnt');
    delete row.status;
    answer = { same_goal: true, differences: [{ text: 'wöchentlich', kind: 'detail' }], quote: 'Safety' };
    assert.strictEqual(run().overall.state, 'teilweise', 'ein Wort ist kein Beleg');
    // nicht geprüft: Widerspruch, gefundene Zusatzanforderung, zu wenig abgedeckt
    answer = { same_goal: true, differences: [], quote: 'Der Safety Stock wird je Store für O+G gepflegt.' };
    answer = { same_goal: true, differences: [{ text: 'wöchentlich', kind: 'detail' }], quote: 'Der Safety Stock wird je Store für O+G gepflegt.' };
    calls = 0; verdicts = ['teilweise', 'widerspruechlich'];
    assert.strictEqual(run().overall.state, 'widerspruch'); assert.strictEqual(calls, 0);
    verdicts = ['teilweise', 'identisch']; missing = ['Freigabe durch die Bereichsleitung'];
    assert.notStrictEqual(run().overall.state, 'abgedeckt'); assert.strictEqual(calls, 0, 'rest: keine Duplikat-Prüfung');
    missing = []; verdicts = ['teilweise', 'kein_treffer'];
    const three = [parts[0], parts[1], { text: 'Bestand per App melden', fields: {} }];
    verdicts = ['teilweise', 'kein_treffer', 'kein_treffer'];
    rt.requirementsAnalyse_(c, 'Wunsch kurz.', [], [], rt.RAG_SOURCES_, { parts: three, rq: 2 });
    assert.strictEqual(calls, 0, 'weniger als die Hälfte der Teile abgedeckt: keine Prüfung');
    verdicts = ['teilweise', 'teilweise'];
    rt.requirementsAnalyse_(c, 'Wunsch kurz.', [], [], rt.RAG_SOURCES_, { parts, rq: 2 });
    assert.strictEqual(calls, 0, 'weniger als die Hälfte der Teile identisch: keine Prüfung');
    // Urteil v1: keine Duplikat-Prüfung
    verdicts = ['teilweise', 'identisch'];
    rt.requirementsAnalyse_(c, 'Wunsch kurz.', [], [], rt.RAG_SOURCES_, { parts });
    assert.strictEqual(calls, 0, 'v1 unverändert');
    // KI fällt aus: kein Duplikat, kein Fehler
    c.llm = { available: true, generate: () => { throw new rt.LlmUnavailable('HTTP 503'); } };
    assert.strictEqual(run().overall.state, 'teilweise');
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

  test('Nachprüfung: Teil mit mehreren Regeln wird mit einem Beleg aus mehreren Stellen identisch', () => {
    const rt = rankWorld().rt;
    const row = { source: 'jira', doc_id: 'ADFCR-1', title: 'Panel', heading: '', text: 'x' };
    const full = { 'jira:ADFCR-1': 'Panel: 1) maintenance per warehouse 2) item level instead of supplier level 9) Bulk operation - to allow mass maintenance.' };
    const parts = [{ text: 'Pflege je Lager', fields: {} }, { text: 'Pflege je Artikel mit Massenpflege', fields: {} }];
    const out = [{ verdict: 'identisch', row, quote: 'maintenance per warehouse', same: [] }, { verdict: 'teilweise', row, quote: 'to allow mass maintenance', same: ['action'] }];
    const c = { llm: { generate: () => JSON.stringify({ items: [{ point: 1, verdict: 'identisch', quote: 'item level instead of supplier level … to allow mass maintenance' }] }) } };
    rt.rqAnchorCheck_(c, parts, out, full, { wish: 'w' });
    assert.strictEqual(out[1].verdict, 'identisch', JSON.stringify(out[1]));
  });

  test('Nachprüfung: Teil ohne Treffer und fehlende Anforderung nur mit einer zusammenhängenden Stelle (keine verbundenen Stellen)', () => {
    const rt = rankWorld().rt;
    const row = { source: 'jira', doc_id: 'ADFCR-1', title: 'Panel', heading: '', text: 'x' };
    const full = { 'jira:ADFCR-1': 'Panel: 1) maintenance per warehouse 2) item level instead of supplier level 9) Bulk operation - to allow mass maintenance.' };
    const parts = [{ text: 'Pflege je Lager', fields: {} }, { text: 'Pflege auf item level statt supplier level', fields: {} }];
    const mk = (quote) => { const out = [{ verdict: 'identisch', row, quote: 'maintenance per warehouse', same: [] }, { verdict: 'kein_treffer', row: null, quote: '', same: [] }];
      out.missing = ['Pflege auf item level'];
      rt.rqAnchorCheck_({ llm: { generate: () => JSON.stringify({ items: [{ point: 1, verdict: 'identisch', quote }, { point: 2, verdict: 'identisch', quote }] }) } }, parts, out, full, { wish: 'w' });
      return out; };
    let out = mk('item level instead of supplier level … to allow mass maintenance');
    assert.strictEqual(out[1].verdict, 'kein_treffer', 'verbundene Stellen heben keinen Teil ohne Treffer');
    assert.strictEqual(out.missing.length, 1, 'und streichen keine fehlende Anforderung');
    out = mk('Bulk operation - to allow mass maintenance');
    assert.strictEqual(out[1].verdict, 'kein_treffer', 'Beleg ohne ein Fachwort des Teils hebt nicht (QAS 11.12.)');
    assert.strictEqual(out.missing.length, 1, 'und streicht nichts');
    out = mk('item level instead of supplier level');
    assert.strictEqual(out[1].verdict, 'identisch'); assert.ok(out[1].lifted);
    assert.strictEqual(out.missing.length, 0); assert.strictEqual(out.dropped, 1);
  });

  test('Prüfung 10.12.: Bezugsteil ohne Abdeckung ist offener Punkt der Duplikat-Prüfung; Zusatz im Satz eines Teils bleibt fehlend', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const row = { source: 'jira', doc_id: 'ADFCR-9', title: 'T', heading: '', text: 'x' };
    let prompt = '';
    const realMatch = rt.rqMatchLlm_;
    rt.rqMatchLlm_ = (cc, parts) => { const o = parts.map((p, i) => i ? { verdict: 'kein_treffer', row: null, quote: '', same: [] } : { verdict: 'identisch', row, quote: 'Der Safety Stock wird gepflegt.', same: ['action'] });
      o.missing = []; o.full = { 'jira:ADFCR-9': 'Der Safety Stock wird gepflegt.' }; return o; };
    c.llm = { available: true, generate: (p) => { if (/Prüfe, ob ein vorhandenes Ticket/.test(p)) return '{}'; prompt = p; return JSON.stringify({ same_goal: true, differences: [{ text: 'nur für Österreich', kind: 'detail' }], quote: 'Der Safety Stock wird gepflegt.', covered: [] }); } };
    const r = rt.requirementsAnalyse_(c, 'Wunsch.', [], [], rt.RAG_SOURCES_, { parts: [{ text: 'Safety Stock je Filiale pflegen', fields: {} }, { text: 'Dies soll nur für Österreich gelten', fields: {} }], rq: 2 });
    assert.ok(/Offen[^\n]*\n1\. Dies soll nur für Österreich gelten/.test(prompt), prompt.slice(0, 400));
    assert.ok(!r.overall.dup && r.overall.state !== 'abgedeckt', JSON.stringify(r.overall));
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

  test('Nachprüfung (Prüfung 11.12.): Beleg muss die eigenen Fachwörter des Punkts tragen, nicht nur Thema, Verhältniswörter oder Platzhalter', () => {
    const rt = rankWorld().rt, topic = {};
    rt.rqTerms_('Safety Stock je Lager pflegen').forEach((t) => { topic[t.length >= 5 ? t.slice(0, 5) : t] = true; });
    // nur Thema: Land fehlt im Beleg
    assert.strictEqual(rt.rqTermsHit_('Safety Stock is maintained per warehouse', 'Safety Stock pflegen nur für Österreich', topic), false);
    assert.strictEqual(rt.rqTermsHit_('Der Safety Stock wird in Österreich gepflegt', 'Safety Stock pflegen nur für Österreich', topic), true);
    // ein gemeinsames Verhältniswort reicht nicht
    assert.strictEqual(rt.rqTermsHit_('Die Liste wird durch den Nachtlauf aktualisiert', 'Freigabe durch die Bereichsleitung', {}), false);
    assert.strictEqual(rt.rqTermsHit_('Prices are shown per store', 'Versand per E-Mail', {}), false);
    // Schwärzungs-Platzhalter zählen nicht als Wort
    assert.strictEqual(rt.rqTermsHit_('Bei Fragen bitte an [E-Mail] wenden', 'Versand per E-Mail', {}), false);
    // lange Zusatzanforderung: mindestens die Hälfte der eigenen Fachwörter
    assert.strictEqual(rt.rqTermsHit_('Jede Änderung am Wert wird sofort übernommen', 'Jede Änderung mit Benutzer, Zeitpunkt und altem Wert protokollieren', {}), false);
    // gebeugte Formen zählen (gleicher Anfang aus fünf Buchstaben)
    assert.strictEqual(rt.rqTermsHit_('Der Nachtlauf bleibt wie bisher', 'Der Nachtlauf soll unverändert bleiben', {}), true);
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

  test('Prüfstand 11.12.: Gegenprobe am ganzen Ticket vor „gibt es schon“ (anderer Bereich, Beleg der Teile, technischer Fehler)', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const row = { source: 'jira', doc_id: 'ADFCR-9', title: '[M&P] Projected Stock', heading: '', text: 'x' };
    const MAIN = 'Open store deliveries are included in the projected stock.';
    rt.rqMatchLlm_ = (cc, parts) => { const o = parts.map(() => ({ verdict: 'identisch', row, quote: MAIN, same: ['action'] })); o.missing = []; o.full = { 'jira:ADFCR-9': MAIN + ' Scope: M&P only.' }; return o; };
    const parts = [{ text: 'Offene Filiallieferungen im Projected Stock berücksichtigen', fields: {} }];
    const run = () => rt.requirementsAnalyse_(c, '[Non-Food] Offene Filiallieferungen im Projected Stock berücksichtigen.', [], [], rt.RAG_SOURCES_, { parts, rq: 2 }).overall;
    let answer, prompts = [];
    c.llm = { available: true, generate: (p) => { prompts.push(p); if (answer === 'down') throw new rt.LlmUnavailable('Zeitüberschreitung'); return JSON.stringify(answer); } };
    // bestätigt: gleiches Ziel, keine Unterschiede
    answer = { same_goal: true, differences: [], quote: MAIN, covered: [] };
    let o = run();
    assert.strictEqual(o.state, 'abgedeckt', JSON.stringify(o));
    assert.strictEqual(o.confirmed.id, 'ADFCR-9');
    assert.ok(/\[Non-Food\]/.test(prompts[0]) && /Scope: M&P only/.test(prompts[0]), 'ganzer Wunsch und ganzes Ticket in der Gegenprobe');
    // anderer Zusammenhang (Chris 11.12.: Lieferanten- gegen Filialbestellung): nie „gibt es schon“, auch wenn die KI das Ziel gleich nennt
    answer = { wish_context: 'Disponent gibt Lieferantenbestellung frei', ticket_context: 'Filiale gibt Filialbestellung frei', same_context: false, same_goal: true, differences: [], quote: MAIN, covered: [] };
    o = run();
    assert.strictEqual(o.state, 'teilweise', JSON.stringify(o));
    assert.ok(/anderer Zusammenhang/.test(o.label), o.label);
    assert.ok(/"same_context"/.test(prompts[prompts.length - 1]) && /wish_context/.test(prompts[prompts.length - 1]));
    // anderer Geltungsbereich: Gegenprobe lehnt ab → teilweise mit Grund
    answer = { same_goal: true, differences: [{ text: 'Non-Food statt M&P', kind: 'extra' }], quote: MAIN, covered: [] };
    o = run();
    assert.strictEqual(o.state, 'teilweise');
    assert.strictEqual(o.unconfirmed, 'ADFCR-9');
    assert.ok(/zusätzlich zu bauen/.test(o.dup_no.text), JSON.stringify(o.dup_no));
    answer = { same_goal: false, differences: [], quote: '', covered: [] };
    assert.strictEqual(run().state, 'teilweise');
    // Ziel-Beleg nicht wörtlich: die Teile sind wörtlich belegt, das trägt die Gegenprobe
    answer = { same_goal: true, differences: [], quote: 'frei formuliert, steht so nicht im Ticket', covered: [] };
    o = run();
    assert.strictEqual(o.state, 'abgedeckt', JSON.stringify(o));
    // technischer Fehler: nicht bestätigt, also teilweise
    answer = 'down';
    o = run();
    assert.strictEqual(o.state, 'teilweise');
    assert.strictEqual(o.capped, 'gegenprobe', 'technischer Ausfall ist „nicht fertig geprüft“, kein fachliches Urteil');
    assert.ok(!o.dup_no && !o.unconfirmed, JSON.stringify(o));
    // ohne Gegenprobe (normale Duplikat-Prüfung) reicht der Beleg der Teile nicht: Ziel-Beleg muss wörtlich sein
    rt.rqMatchLlm_ = (cc, ps) => { const x = ps.map((p, i) => ({ verdict: i ? 'teilweise' : 'identisch', row, quote: MAIN, same: ['action'] })); x.missing = []; x.full = { 'jira:ADFCR-9': MAIN + ' Scope: M&P only.' }; return x; };
    answer = { same_goal: true, differences: [{ text: 'Filiale', kind: 'detail' }], quote: 'frei formuliert, steht so nicht im Ticket', covered: [{ point: 1, quote: 'Scope: M&P only.' }] };
    o = rt.requirementsAnalyse_(c, 'Wunsch.', [], [], rt.RAG_SOURCES_, { parts: [parts[0], { text: 'Offene Filiallieferungen im Projected Stock zeigen', fields: {} }], rq: 2 }).overall;
    assert.ok(!o.dup && o.state !== 'abgedeckt', JSON.stringify(o));
    assert.ok(/kein wörtlicher Beleg|nicht im Ticket belegt/.test(o.dup_no.text), JSON.stringify(o.dup_no));
  });

  test('Duplikat-Prüfung: geprüft und abgelehnt nennt den Grund (Anzeige „Kein Duplikat von …“)', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const row = { source: 'jira', doc_id: 'ADFCR-9', title: 'T', heading: '', text: 'x' };
    rt.rqMatchLlm_ = (cc, parts) => { const o = parts.map((p, i) => ({ verdict: i ? 'teilweise' : 'identisch', row, quote: 'Der Safety Stock wird gepflegt.', same: ['action'] })); o.missing = []; o.full = { 'jira:ADFCR-9': 'Der Safety Stock wird gepflegt.' }; return o; };
    c.llm = { available: true, generate: () => JSON.stringify({ same_goal: true, differences: [{ text: 'nur an Feiertagen', kind: 'extra' }], quote: 'Der Safety Stock wird gepflegt.' }) };
    const r = rt.requirementsAnalyse_(c, 'Wunsch.', [], [], rt.RAG_SOURCES_, { parts: [{ text: 'Safety Stock pflegen', fields: {} }, { text: 'Safety Stock an Feiertagen pflegen', fields: {} }], rq: 2 });
    assert.ok(!r.overall.dup);
    assert.strictEqual(r.overall.dup_no.id, 'ADFCR-9');
    assert.ok(/zusätzlich zu bauen: „Nur an Feiertagen“/.test(r.overall.dup_no.text), r.overall.dup_no.text);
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

  test('Urteil v2, Nachprüfung: ein Teil ohne Kandidat wird gegen das belegende Ticket geprüft; nur mit wörtlichem Beleg', () => {
    const rt = rankWorld().rt, seen = [];
    const content = { 'jira:ADFCR-1': [[0, 'Ziel', 'Der Safety Stock wird je Store für O+G gepflegt. Der Nachtlauf bleibt wie bisher.']] };
    const c = {
      llm: { generate: (prompt) => { seen.push(prompt);
        if (/Ein Ticket enthält schon Teile/.test(prompt)) return JSON.stringify({ items: [
          { point: 1, verdict: 'identisch', quote: 'Der Nachtlauf bleibt wie bisher.' },
          { point: 2, verdict: 'identisch', quote: 'Export als CSV' }] });
        const n = Number((/\[(\d+)\] Ticket ADFCR-1 /.exec(prompt) || [])[1]);
        return JSON.stringify({ items: [{ part: 1, verdict: 'identisch', source: n, quote: 'Der Safety Stock wird je Store für O+G gepflegt.' }, { part: 2, verdict: 'kein_treffer' }], missing: ['Der Nachtlauf soll unverändert bleiben.', 'Export als CSV'] }); } },
      retriever: { segments_: () => [{ mask: {}, view: { content: (keys) => { const o = {}; keys.forEach((k) => { o[k] = content[k] || []; }); return o; } } }] },
    };
    const parts = [{ text: 'Sicherheitsbestand je Filiale für Obst und Gemüse pflegen', fields: {} }, { text: 'Der Nachtlauf soll unverändert bleiben', fields: {} }];
    const out = rt.rqMatchLlm_(c, parts, [[ROW1], [ROW2]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(seen.length, 2, 'ein Aufruf mehr');
    assert.ok(/Der Nachtlauf bleibt wie bisher/.test(seen[1]) && /1\. Der Nachtlauf soll unverändert bleiben\n2\. Export als CSV/.test(seen[1]));
    assert.strictEqual(out[1].verdict, 'identisch', JSON.stringify(out[1]));
    assert.strictEqual(out[1].row.doc_id, 'ADFCR-1');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(out.missing)), ['Export als CSV'], 'erfundener Beleg: bleibt fehlend');
  });

  test('Urteil v2, Nachprüfung: „teilweise“ ohne identisches Ticket wird gegen das ganze Ticket geprüft; nur Aufstufung', () => {
    const rt = rankWorld().rt;
    const content = { 'jira:ADFCR-1': [[0, 'Ziel', 'Der Safety Stock wird je Store für O+G gepflegt. Gilt auch für Hot Convenience.']] };
    const mk = (anchorVerdict, quote) => ({
      llm: { generate: (prompt) => {
        if (/Ein Ticket enthält schon Teile/.test(prompt)) return JSON.stringify({ items: [{ point: 1, verdict: anchorVerdict, quote }] });
        const n = Number((/\[(\d+)\] Ticket ADFCR-1 /.exec(prompt) || [])[1]);
        return JSON.stringify({ items: [{ part: 1, verdict: 'teilweise', source: n, quote: 'Der Safety Stock wird je Store für O+G gepflegt.', same: ['object', 'action'] }], missing: [] }); } },
      retriever: { segments_: () => [{ mask: {}, view: { content: (keys) => { const o = {}; keys.forEach((k) => { o[k] = content[k] || []; }); return o; } } }] },
    });
    const parts = [{ text: 'Sicherheitsbestand je Filiale für Obst und Gemüse und Hot Convenience pflegen', fields: {} }];
    let out = rt.rqMatchLlm_(mk('identisch', 'Gilt auch für Hot Convenience.'), parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].verdict, 'identisch', JSON.stringify(out[0]));
    out = rt.rqMatchLlm_(mk('identisch', 'Gilt auch für Tiefkühlware.'), parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].verdict, 'teilweise', 'erfundener Beleg: bleibt teilweise');
    out = rt.rqMatchLlm_(mk('nein', ''), parts, [[ROW1]], { rq: 2, wish: 'Wunsch' });
    assert.strictEqual(out[0].verdict, 'teilweise', 'nie herabstufen');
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
    let whole = {}, strict, strictCalls = 0;
    c.llm = { available: true, generate: (prompt) => {
      if (!/Prüfe, ob ein vorhandenes Ticket/.test(prompt)) return '{}';
      assert.ok(/Hauptgegenstand des Wunsches: Sicherheitsbestand O\+G/.test(prompt), 'Hauptsache im Prompt');
      const id = /Ticket (ADFCR-\d+) „/.exec(prompt)[1], second = /^Zweite, strenge Prüfung/.test(prompt);
      if (second) { strictCalls += 1; if (strict !== undefined) return typeof strict === 'string' ? strict : JSON.stringify(strict); }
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
    assert.strictEqual(strictCalls, 1, 'vor „gibt es schon“ läuft genau eine zweite, strenge Prüfung');
    // 3a. die zweite Prüfung findet eine Zusatzanforderung: kein „gibt es schon“, Grund in der Kopfzeile
    strict = ok9({ part: 2, verdict: 'identisch', quote: Q9b }, ['gilt nur für Österreich'], false);
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise', JSON.stringify(r.overall));
    assert.ok(/zweite Prüfung bestätigt das Duplikat nicht \(zusätzlich: „Gilt nur für Österreich“\)/i.test(r.overall.label), r.overall.label);
    assert.strictEqual(r.overall.whole.denied, 'ADFCR-9');
    // 3b. die zweite Prüfung fällt aus (keine lesbare Antwort): nicht bestätigt
    strict = 'kein JSON';
    assert.strictEqual(run().overall.state, 'teilweise');
    // 3c. die zweite Prüfung sieht einen Teil nur teilweise: nicht bestätigt
    strict = ok9({ part: 2, verdict: 'teilweise', quote: Q9b }, [], true);
    assert.strictEqual(run().overall.state, 'teilweise');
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
    // 4b. „Keine zusätzlichen Anforderungen“ in extra ist kein Zusatz
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: Q9b }, ['Keine zusätzlichen Anforderungen.', '-'], true);
    assert.strictEqual(run().overall.state, 'abgedeckt');
    // 4c. Beleg mit Auslassung in eckigen Klammern über zwei Stellen zählt
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: 'Der Safety Stock wird je Store [...] Pflege erfolgt im Dispo-System.' }, [], true);
    assert.strictEqual(run().overall.state, 'abgedeckt');
    // 5. der Wunsch verlangt mehr als das Ticket: kein Duplikat, auch wenn das Modell duplicate meldet
    whole['ADFCR-9'] = ok9({ part: 2, verdict: 'identisch', quote: Q9b }, ['wöchentliche Pflege'], true);
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.ok(/verlangt mehr/.test(r.overall.label), r.overall.label);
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
      if (!/Prüfe, ob ein vorhandenes Ticket/.test(prompt)) return '{}';
      const id = /Ticket (ADFCR-\d+) „/.exec(prompt)[1]; asked.push(id);
      return JSON.stringify(id === 'ADFCR-7' ? { ticket_context: 'a', wish_context: 'a', same_context: true, parts: [{ part: 1, verdict: 'identisch', quote: Q7 }], extra: [], duplicate: true }
        : { ticket_context: 'b', wish_context: 'a', same_context: false, parts: [], extra: [], duplicate: false });
    } };
    const parts = [{ text: 'Sicherheitsbestand je Filiale für Obst und Gemüse pflegen', fields: {}, main: 'Sicherheitsbestand O+G' }];
    const hits = [{ source: 'jira', id: 'ADFCR-7', title: 'Sicherheitsbestand O+G' }, { source: 'confluence', id: 'C-1', title: 'Seite' }, { source: 'jira', id: 'ADFCR-9', title: 'Anderes' }, { source: 'jira', id: 'ADFCR-5', title: 'Drittes' }];
    const r = rt.requirementsAnalyse_(c, 'Wunsch: Sicherheitsbestand je Filiale für O+G pflegen.', [r9], hits, rt.RAG_SOURCES_, { parts, rq: 2 });
    assert.deepStrictEqual(asked.slice().sort(), ['ADFCR-7', 'ADFCR-7', 'ADFCR-9'], 'nur die ersten zwei Jira-Treffer, das Duplikat ein zweites Mal (strenge Prüfung)');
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
