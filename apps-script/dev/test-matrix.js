// Abdeckungsmatrix (Chris 16.12.2026): je Teilanforderung vorhanden / teilweise / offen mit Quellen, Fehlendes, nächster Schritt.
'use strict';
const assert = require('assert');
const { rankWorld } = require('./test-ov');

const ref = (id, quote, src) => ({ id, source: src || 'jira', title: 'Titel ' + id, url: 'https://x/' + id, heading: '', quote: quote || 'Beleg ' + id });
const item = (text, verdict, r, impl, why) => ({ text, verdict, ref: r || null, impl: impl || null, why: why || '' });
const IMPL = {
  done: { state: 'umgesetzt', label: 'umgesetzt (Done)', status: 'Done' },
  open: { state: 'geplant', label: 'Backlog (Open)', status: 'Open' },
  run: { state: 'in_umsetzung', label: 'in Umsetzung (In Progress)', status: 'In Progress' },
  rej: { state: 'abgelehnt', label: 'abgelehnt (Rejected)', status: 'Rejected' },
  stub: { state: 'geplant', label: 'Backlog', status: null },
};
const HITS = [{ id: 'ADFCR-1', source: 'jira', status: 'Done' }, { id: 'ADFCR-2', source: 'jira', status: 'In Progress' }, { id: 'ADFCR-7', source: 'jira' }];
const plain = (x) => JSON.parse(JSON.stringify(x));

module.exports = function (test) {
  const rt = rankWorld().rt;
  const overall = (state, extra) => Object.assign({ state, label: 'Kopfzeile ' + state, covering: [] }, extra || {});

  test('Matrix: Duplikat eines umgesetzten Tickets heißt vorhanden, nichts offen, Empfehlung nutzen mit Platzhalter {id}', () => {
    const items = [item('Bestand je Filiale pflegen', 'identisch', ref('ADFCR-1'), IMPL.done), item('Im Dispo-System', 'identisch', ref('ADFCR-1'), IMPL.done)];
    const m = plain(rt.rqMatrix_(items, overall('abgedeckt', { confirmed: { id: 'ADFCR-1' }, covering: [{ id: 'ADFCR-1', source: 'jira' }] }), { hits: HITS }));
    assert.strictEqual(m.verdict, 'vorhanden');
    assert.strictEqual(m.label, 'Kopfzeile abgedeckt');
    assert.deepStrictEqual(m.rows.map((r) => r.cover), ['vorhanden', 'vorhanden']);
    assert.strictEqual(m.rows[0].part, 'Bestand je Filiale pflegen');
    const s = m.rows[0].sources[0];
    assert.strictEqual(s.id, 'ADFCR-1'); assert.strictEqual(s.hit, 0); assert.strictEqual(s.quote, 'Beleg ADFCR-1');
    assert.strictEqual(s.url, 'https://x/ADFCR-1'); assert.strictEqual(s.impl.state, 'umgesetzt'); assert.ok(!s.related);
    assert.deepStrictEqual(m.open, []);
    assert.strictEqual(m.recommendation.kind, 'nutzen');
    assert.strictEqual(m.recommendation.ticket.id, 'ADFCR-1');
    assert.strictEqual(m.recommendation.ticket.impl.state, 'umgesetzt');
    assert.ok(/\{id\}/.test(m.recommendation.text) && !/ADFCR/.test(m.recommendation.text), m.recommendation.text);
  });

  test('Matrix: vorhanden, aber abgelehnt oder noch in Umsetzung: klären bzw. dort anschließen', () => {
    const run = (impl) => plain(rt.rqMatrix_([item('A', 'identisch', ref('ADFCR-2'), impl)], overall('abgedeckt', { confirmed: { id: 'ADFCR-2' }, covering: [{ id: 'ADFCR-2', source: 'jira' }] }), { hits: HITS })).recommendation;
    assert.strictEqual(run(IMPL.rej).kind, 'klaeren');
    assert.ok(/abgelehnt/.test(run(IMPL.rej).text));
    assert.strictEqual(run(IMPL.run).kind, 'nutzen');
    assert.ok(/anschließen/.test(run(IMPL.run).text), run(IMPL.run).text);
  });

  test('Matrix: teilweise mit offenem Teil: offenes Ticket ergänzen, umgesetztes Ticket: neues Ticket nur für das Fehlende mit Verweis', () => {
    const items = (impl) => [item('Bestand pflegen', 'identisch', ref('ADFCR-1'), impl), item('Mail an die Filiale schicken', 'kein_treffer', null, null, 'im Ticket nicht enthalten')];
    const ov = overall('teilweise', { covering: [{ id: 'ADFCR-1', source: 'jira' }] });
    let m = plain(rt.rqMatrix_(items(IMPL.open), ov, { hits: HITS }));
    assert.strictEqual(m.verdict, 'teilweise');
    assert.deepStrictEqual(m.rows.map((r) => r.cover), ['vorhanden', 'offen']);
    assert.deepStrictEqual(m.rows[1].sources, [], 'offener Teil ohne verwandte Quelle hat keine Quelle');
    assert.deepStrictEqual(m.open, ['Mail an die Filiale schicken']);
    assert.strictEqual(m.recommendation.kind, 'erweitern');
    assert.strictEqual(m.recommendation.ticket.id, 'ADFCR-1');
    m = plain(rt.rqMatrix_(items(IMPL.done), ov, { hits: HITS }));
    assert.strictEqual(m.recommendation.kind, 'neu');
    assert.strictEqual(m.recommendation.ticket.id, 'ADFCR-1', 'Verweis auf das umgesetzte Ticket');
    assert.ok(/Fehlende/.test(m.recommendation.text) && /\{id\}/.test(m.recommendation.text), m.recommendation.text);
  });

  test('Matrix: offener Teil behält die nächste verwandte Quelle (related), ein Ticket aus anderem Zusammenhang taucht nie auf', () => {
    const items = [item('A', 'identisch', ref('ADFCR-1'), IMPL.done), item('B', 'verwandt', ref('ADFCR-7'), IMPL.stub, 'am ganzen Ticket nicht geprüft'), item('C', 'kein_treffer', null, null, 'anderer Zusammenhang')];
    const m = plain(rt.rqMatrix_(items, overall('teilweise', { covering: [{ id: 'ADFCR-1', source: 'jira' }] }), { hits: HITS }));
    assert.deepStrictEqual(m.rows.map((r) => r.cover), ['vorhanden', 'offen', 'offen']);
    assert.strictEqual(m.rows[1].sources.length, 1);
    assert.strictEqual(m.rows[1].sources[0].id, 'ADFCR-7');
    assert.strictEqual(m.rows[1].sources[0].related, true);
    assert.strictEqual(m.rows[1].sources[0].hit, 2);
    assert.strictEqual(m.rows[1].sources[0].impl, null, 'Status unbekannt: kein geratener Stand');
    assert.deepStrictEqual(m.rows[2].sources, []);
    assert.deepStrictEqual(m.open, ['B', 'C']);
  });

  test('Matrix: weitere Tickets, die denselben Teil belegen (Ganzprüfung), stehen als zusätzliche Quellen; höchstens drei je Teil', () => {
    const items = [item('Bestand pflegen', 'identisch', ref('ADFCR-1'), IMPL.done), item('Im Dispo-System', 'teilweise', ref('ADFCR-1'), IMPL.done)];
    const g = (id, v1, v2, extra) => ({ row: { source: 'jira', doc_id: id, title: 'Titel ' + id, status: 'Open' }, parts: [{ v: v1, quote: 'Stelle ' + id }, { v: v2, quote: '' }], extra: extra || [] });
    const good = [g('ADFCR-1', 'identisch', 'teilweise'), g('ADFCR-2', 'teilweise', 'fehlt'), g('ADFCR-3', 'identisch', 'fehlt'), g('ADFCR-4', 'identisch', 'fehlt')];
    const m = plain(rt.rqMatrix_(items, overall('teilweise', { covering: [{ id: 'ADFCR-1', source: 'jira' }] }), { hits: HITS, good }));
    assert.deepStrictEqual(m.rows[0].sources.map((s) => s.id), ['ADFCR-1', 'ADFCR-2', 'ADFCR-3']);
    assert.deepStrictEqual(m.rows[0].sources.map((s) => s.cover), ['vorhanden', 'teilweise', 'vorhanden']);
    assert.strictEqual(m.rows[0].sources[1].quote, 'Stelle ADFCR-2');
    assert.strictEqual(m.rows[0].sources[1].impl.state, 'geplant');
    assert.strictEqual(m.rows[0].sources[1].hit, 1);
    assert.deepStrictEqual(m.rows[1].sources.map((s) => s.id), ['ADFCR-1']);
  });

  test('Matrix: Fehlendes außerhalb der Teile und Zusätze des Wunsches stehen unter offen, ohne Dubletten zu den Teilen', () => {
    const items = [item('Bestand je Filiale pflegen', 'identisch', ref('ADFCR-1'), IMPL.open), item('Mail an die Filiale schicken', 'kein_treffer')];
    const m = plain(rt.rqMatrix_(items, overall('teilweise', { covering: [{ id: 'ADFCR-1', source: 'jira' }] }),
      { hits: HITS, missing: ['Gilt nur für Österreich'], gaps: ['Mail an die Filiale schicken', 'Bestand je Filiale pflegen', 'Freigabe durch den Bezirksleiter'] }));
    assert.deepStrictEqual(m.open, ['Mail an die Filiale schicken', 'Gilt nur für Österreich', 'Freigabe durch den Bezirksleiter']);
  });

  test('Matrix: alles verteilt auf mehrere Tickets, nichts offen: klären statt neu anlegen', () => {
    const items = [item('A', 'identisch', ref('ADFCR-1'), IMPL.done), item('B', 'identisch', ref('ADFCR-2'), IMPL.run)];
    const m = plain(rt.rqMatrix_(items, overall('teilweise', { spread: ['ADFCR-1', 'ADFCR-2'], covering: [{ id: 'ADFCR-1', source: 'jira' }, { id: 'ADFCR-2', source: 'jira' }] }), { hits: HITS }));
    assert.deepStrictEqual(m.open, []);
    assert.strictEqual(m.recommendation.kind, 'klaeren');
    assert.strictEqual(m.recommendation.ticket.id, 'ADFCR-1');
    assert.ok(/verteilt/.test(m.recommendation.text), m.recommendation.text);
  });

  test('Matrix: neu ohne Ticket, Widerspruch klären mit dem widersprechenden Ticket, unklar klären ohne Ticket', () => {
    let m = plain(rt.rqMatrix_([item('A', 'kein_treffer'), item('B', 'kein_treffer')], overall('neu'), { hits: HITS }));
    assert.strictEqual(m.verdict, 'neu');
    assert.deepStrictEqual(m.open, ['A', 'B']);
    assert.strictEqual(m.recommendation.kind, 'neu');
    // Chris 17.12.: „neu“ nennt das nächste Ticket der Suche mit seinem Stand aus den Jira-Daten, statt blind ein neues Ticket zu empfehlen
    assert.strictEqual(m.recommendation.ticket.id, 'ADFCR-1');
    assert.ok(/\{id\}/.test(m.recommendation.text) && /umgesetzt \(Done\)/.test(m.recommendation.text) && /neues Ticket/.test(m.recommendation.text));
    m = plain(rt.rqMatrix_([item('A', 'kein_treffer')], overall('neu'), { hits: [] }));
    assert.strictEqual(m.recommendation.ticket, null, 'ohne Treffer bleibt es bei „neu anlegen“');
    assert.ok(!/\{id\}/.test(m.recommendation.text));
    m = plain(rt.rqMatrix_([item('A', 'identisch', ref('ADFCR-1'), IMPL.done), item('B', 'widerspruechlich', ref('ADFCR-2'), IMPL.run)], overall('widerspruch', { covering: [{ id: 'ADFCR-1', source: 'jira' }] }), { hits: HITS }));
    assert.strictEqual(m.verdict, 'widerspruch');
    assert.deepStrictEqual(m.rows.map((r) => r.cover), ['vorhanden', 'widerspruch']);
    assert.strictEqual(m.recommendation.kind, 'klaeren');
    assert.strictEqual(m.recommendation.ticket.id, 'ADFCR-2');
    m = plain(rt.rqMatrix_([item('A', 'unklar', null, null, 'zu kurz für ein Urteil')], overall('unklar'), { hits: HITS }));
    assert.strictEqual(m.verdict, 'neu');
    assert.strictEqual(m.recommendation.kind, 'klaeren');
    assert.strictEqual(m.recommendation.ticket, null);
  });

  test('UrteilGruende.gs: gibt je Teil Urteil, Grund und KI-Angabe sowie die obersten Treffer aus, ohne Tickettexte; ohne Wunsch eine klare Meldung', () => {
    const w = rankWorld(), c = w.rt.buildContainer();
    const lines = w.rt.urteilGruende_(c, 'Bitte den Lieferschein in Polen anpassen');
    const t = lines.join('\n');
    assert.ok(/^Urteil: /.test(lines[0]) && /Teil 1: /.test(t) && /Was die KI selbst sagte: /.test(t) && /Oberste Treffer der Suche:/.test(t) && /Prüfung am ganzen Ticket: /.test(t), t);
    assert.ok(!/„[^“]*Lieferschein[^“]*“[^|]*\|[^|]*Beleg: .*Zitat/.test(t));
    assert.throws(() => w.rt.urteilGruende_(c, '  '), /DIAG_WUNSCH/);
  });

  test('Sprache: Spracherkennung ohne KI; deutscher Wunsch wird übersetzt und zusätzlich mit dem Original gesucht, englischer läuft rein englisch', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    for (const de of ['Rabatt-Abverkäufe nur am Stichtag statt ganze Woche rausgerechnet', 'Bitte den Lieferschein in Polen anpassen und nicht mehr drucken', 'Die Maske soll nur für Filialen gelten']) assert.ok(rt.ragLooksGerman_(de), de);
    for (const en of ['Discounted sales only on the cut off day instead of the whole week', 'Please adjust the delivery note in Poland', 'ADFCR-1557', '']) assert.ok(!rt.ragLooksGerman_(en), en);
    assert.ok(!rt.ragLooksGerman_('Bitte ' + 'der und nicht '.repeat(400)), 'sehr langer Text (ganzes Ticket) wird nicht übersetzt');
    // English.gs (ab 18.12.): Englisch ist die Hauptsprache; kurze deutsche Fachsätze werden übersetzt, englische Sätze mit Ortsnamen oder Kürzeln nicht
    for (const de of ['Rabatt-Abverkäufe nur am Stichtag statt ganze Woche rausgerechnet', 'Zeige die Bestellhistorie der letzten 8 Tage', 'Die Maske soll nur für Filialen gelten']) assert.ok(rt.enTranslate_(de), de);
    for (const en of ['Show the order history for the last 8 days', 'Please adjust the delivery note for the München store', 'Discounted sales only on the cut off day instead of the whole week', 'ADFCR-1557', '']) assert.ok(!rt.enTranslate_(en), en);
    assert.ok(!rt.enTranslate_('Bitte ' + 'der und nicht '.repeat(400)), 'sehr langer Text (ganzes Ticket) wird nicht übersetzt');
    const orig = c.llm.generate, seen = [];
    let mode = 'ok';
    c.llm.generate = function (prompt) {
      if (/^Übersetze den Wunsch ins Englische/.test(prompt)) {
        seen.push(prompt);
        if (mode === 'down') throw new rt.LlmUnavailable('aus');
        return JSON.stringify({ english: 'Please adjust the delivery note in Poland and stop printing it' });
      }
      return orig.apply(this, arguments);
    };
    const wish = 'Bitte den Lieferschein in Polen anpassen und nicht mehr drucken', queries = [], origSearch = c.retriever.search;
    c.retriever.search = function (q) { queries.push(q); return origSearch.apply(this, arguments); };
    let out = rt.ragAnalyse_(c, wish, 'pruefen', {});
    assert.strictEqual(queries[0], 'Please adjust the delivery note in Poland and stop printing it', 'die Suche läuft auf Englisch: ' + JSON.stringify(queries));
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(out.search.translated, 'Please adjust the delivery note in Poland and stop printing it');
    assert.strictEqual(out.query, wish, 'die Anzeige behält die Eingabe des Nutzers');
    seen.length = 0; queries.length = 0;
    out = rt.ragAnalyse_(c, 'Please adjust the delivery note in Poland and stop printing it', 'pruefen', {});
    assert.strictEqual(seen.length, 0, 'Englisch: keine Übersetzung, kein zweiter Weg');
    assert.strictEqual(out.search.translated, '');
    assert.strictEqual(queries[0], 'Please adjust the delivery note in Poland and stop printing it');
    out = rt.ragAnalyse_(c, wish, 'pruefen', { translate: false });
    assert.strictEqual(seen.length, 0, 'translate:false schaltet sie ab (Messung)');
    mode = 'down'; queries.length = 0;
    out = rt.ragAnalyse_(c, wish, 'pruefen', {});
    assert.strictEqual(queries[0], wish, 'Ausfall: die Suche nimmt den deutschen Text');
    assert.strictEqual(out.search.translated, '');
    assert.ok(/Übersetzung nicht möglich/.test(out.search.note), out.search.note);
    assert.ok(out.hits.length >= 0 && out.query === wish, 'Ausfall der Übersetzung: die Suche läuft mit dem deutschen Text weiter');
  });

  test('Sprache: Konsolidierung führt die Ranglisten von englischer Übersetzung und deutschem Original zusammen (bester Rang je Ticket)', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer(), so = { sources: ['jira', 'confluence'], exclude: [] };
    const en = rt.ovChannels_(c, 'delivery note Poland adjust', so, { W: false, P: false, B: false });
    const de = rt.ovChannels_(c, 'Lieferschein Polen anpassen', so, { W: false, P: false, B: false });
    const both = rt.ovChannels_(c, 'delivery note Poland adjust', Object.assign({ alt: 'Lieferschein Polen anpassen' }, so), { W: false, P: false, B: false });
    for (const route of ['lex', 'vec', 'card']) {
      const union = new Set(en.lists[route].concat(de.lists[route]));
      assert.ok(both.lists[route].length >= en.lists[route].length, route);
      assert.ok(both.lists[route].every((k) => union.has(k)), route + ': nur Treffer einer der beiden Suchen');
      assert.ok(en.lists[route].every((k) => both.lists[route].indexOf(k) >= 0 || both.lists[route].length >= 200), route + ': nichts aus der englischen Liste geht verloren');
    }
    assert.ok(both.ms.alt >= 0, 'zweiter Suchweg gelaufen');
  });

  test('Zerlege-Prompt: Gegensatz („nur X statt Y“) bleibt im Teil, der Wunschtext steht unverändert im Prompt', () => {
    const p = rt.rqSplitPrompt_('rabatt-abverkäufe nur am stichtag statt ganze woche rausgerechnet');
    assert.ok(/Gegensatz/.test(p) && /„statt“ oder „sondern“/.test(p));
    assert.ok(p.indexOf('nur am stichtag statt ganze woche rausgerechnet') > 0);
  });

  test('Matrix: Stand eines Tickets ohne Status in der Zeile kommt aus der Trefferliste', () => {
    const m = plain(rt.rqMatrix_([item('A', 'identisch', ref('ADFCR-2'), IMPL.stub)], overall('abgedeckt', { confirmed: { id: 'ADFCR-2' }, covering: [{ id: 'ADFCR-2', source: 'jira' }] }), { hits: HITS }));
    assert.strictEqual(m.rows[0].sources[0].impl.state, 'in_umsetzung');
    assert.strictEqual(m.recommendation.kind, 'nutzen');
  });

  test('Abgleich liefert die Matrix: bestätigtes Duplikat vorhanden; von der zweiten Prüfung abgelehnt: deren Lücke steht unter offen', () => {
    const w = rankWorld(), rt2 = w.rt, c = rt2.buildContainer();
    const Q9 = 'Der Safety Stock wird je Store für O+G gepflegt.', Q9b = 'Die Pflege erfolgt im Dispo-System.';
    const r9 = { source: 'jira', doc_id: 'ADFCR-9', title: 'Sicherheitsbestand O+G', heading: '', text: 'x', status: 'Open' };
    rt2.rqMatchLlm_ = () => {
      const out = [{ verdict: 'identisch', row: r9, quote: Q9, same: ['object', 'action'] }, { verdict: 'identisch', row: r9, quote: Q9b, same: ['object', 'action'] }];
      out.missing = []; out.full = { 'jira:ADFCR-9': Q9 + ' ' + Q9b }; return out;
    };
    let strict = { same_context: true, same_function: true, counterexample: '', uncovered_requirements: [], contradictions: [], fully_covered: true };
    c.llm = { available: true, generate: (prompt) => {
      if (/^Prüfe unabhängig, ob ein vorhandenes Ticket/.test(prompt)) return JSON.stringify(strict);
      if (!/Prüfe, ob ein vorhandenes Ticket/.test(prompt)) return '{}';
      return JSON.stringify({ ticket_context: 'a', wish_context: 'a', same_context: true, parts: [{ part: 1, verdict: 'identisch', quote: Q9 }, { part: 2, verdict: 'identisch', quote: Q9b }], extra: [], duplicate: true });
    } };
    const parts = [{ text: 'Sicherheitsbestand je Filiale für Obst und Gemüse pflegen', fields: {}, main: 'Sicherheitsbestand O+G' }, { text: 'Pflege im Dispo-System', fields: {}, main: 'Sicherheitsbestand O+G' }];
    const hits = [{ id: 'ADFCR-9', source: 'jira', title: 'Sicherheitsbestand O+G', status: 'Open' }];
    const run = () => plain(rt2.requirementsAnalyse_(c, 'Wunsch: Sicherheitsbestand je Filiale für O+G pflegen, im Dispo-System.', [], hits, rt2.RAG_SOURCES_, { parts, rq: 2 }));
    let r = run();
    assert.strictEqual(r.overall.state, 'abgedeckt', JSON.stringify(r.overall));
    assert.strictEqual(r.matrix.verdict, 'vorhanden');
    assert.deepStrictEqual(r.matrix.rows.map((x) => x.cover), ['vorhanden', 'vorhanden']);
    assert.strictEqual(r.matrix.rows[0].sources[0].hit, 0);
    assert.strictEqual(r.matrix.recommendation.kind, 'nutzen');
    assert.strictEqual(r.matrix.recommendation.ticket.id, 'ADFCR-9');
    strict = Object.assign({}, strict, { uncovered_requirements: ['gilt nur für Österreich'], fully_covered: false });
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.strictEqual(r.matrix.verdict, 'teilweise');
    assert.deepStrictEqual(r.matrix.open, ['Gilt nur für Österreich']);
    assert.strictEqual(r.matrix.recommendation.kind, 'erweitern', JSON.stringify(r.matrix.recommendation));
    assert.strictEqual(r.matrix.recommendation.ticket.id, 'ADFCR-9');
  });
  // ---------- Prüfsatz: Matrix je Fall, Bewertung der ganzen Antwort, Kennzahlen ----------
  const MX = {
    verdict: 'teilweise', label: 'L', open: ['Mail an die Filiale schicken'],
    rows: [{ part: 'Bestand pflegen', cover: 'vorhanden', sources: [{ id: 'ADFCR-1', source: 'jira', title: 'T1', url: '', quote: 'Bestand wird je Filiale gepflegt.', hit: 0, impl: { state: 'umgesetzt', label: 'umgesetzt (Done)' }, cover: 'vorhanden' },
      { id: 'ADFCR-2', source: 'jira', title: 'T2', url: '', quote: 'Pflege', hit: 1, impl: null, cover: 'teilweise' }] },
    { part: 'Mail an die Filiale schicken', cover: 'offen', sources: [{ id: 'ADFCR-7', source: 'jira', title: 'T7', url: '', quote: 'Mail', hit: 2, impl: null, related: true }] }],
    recommendation: { kind: 'neu', ticket: { id: 'ADFCR-1', source: 'jira', title: 'T1', url: '', impl: { state: 'umgesetzt', label: 'umgesetzt' } }, text: 'Ein Teil gibt es schon in {id}. Ein neues Ticket nur für das Fehlende anlegen und auf {id} verweisen.' },
  };

  test('Prüfsatz: Matrix je Fall als kurze Zelle (nur Kürzel und Ticketnummern, keine Texte), lesbar zurück', () => {
    const cell = rt.psMatrixCell_(MX);
    assert.ok(!/Bestand|Mail|Filiale/.test(cell), cell);
    const m = plain(rt.psMatrixRead_(cell));
    assert.deepStrictEqual(m, { v: 'teilweise', k: 'neu', t: 'ADFCR-1', r: [['v', 'ADFCR-1', 'ADFCR-2'], ['o', '~ADFCR-7']], o: 1 });
    assert.strictEqual(rt.psMatrixCell_(null), '');
    assert.strictEqual(rt.psMatrixRead_(''), null);
    assert.strictEqual(rt.psMatrixRead_('kaputt{'), null);
  });

  test('Prüfsatz: Antwort der App als Text für die Bewertung (Teile, Quellen mit Beleg und Stand, offen, nächster Schritt mit Ticket)', () => {
    const t = rt.psAnswerText_(MX);
    assert.ok(/Gesamturteil: L/.test(t));
    assert.ok(/1\. „Bestand pflegen“: vorhanden in ADFCR-1 \(umgesetzt \(Done\)\), Beleg „Bestand wird je Filiale gepflegt\.“; auch teilweise in ADFCR-2/.test(t), t);
    assert.ok(/2\. „Mail an die Filiale schicken“: offen \(nur verwandt: ADFCR-7\)/.test(t), t);
    assert.ok(/Noch offen: Mail an die Filiale schicken/.test(t));
    assert.ok(/Nächster Schritt: Ein Teil gibt es schon in ADFCR-1\. .*auf ADFCR-1 verweisen\./.test(t), t);
  });

  test('Prüfsatz: Gemini bewertet die ganze Antwort gegen Referenz und Referenzticket; Ergebnis als Kürzel, ganze Antwort nur wenn alle drei stimmen', () => {
    const seen = [];
    let answer = { existing: true, missing: false, next_step: true, reason: 'Zusatz nicht erkannt' };
    const c = {
      llm: { generate: (prompt) => { seen.push(prompt); return typeof answer === 'string' ? answer : JSON.stringify(answer); } },
      retriever: { segments_: () => [{ mask: {}, view: { content: (keys) => { const o = {}; keys.forEach((k) => { o[k] = k === 'jira:ADFCR-1' ? [[0, 'Soll', 'Bestand wird je Filiale gepflegt.']] : []; }); return o; } } }] },
    };
    const info = { art: rt.PS_ART_.vplus, truth: 'teilweise', ticket: 'ADFCR-1', wish: 'Bestand je Filiale pflegen und eine Mail an die Filiale schicken.' };
    assert.strictEqual(rt.psJudge_(c, info, MX), 'e=1 m=0 n=1 g=0');
    const p = seen[0];
    assert.ok(/zusätzlich genau eine neue Funktion/.test(p), 'Referenz der Art');
    assert.ok(/Referenzticket ADFCR-1:\nSoll: Bestand wird je Filiale gepflegt\./.test(p), 'Ticket im Wortlaut');
    assert.ok(/Wunsch:\nBestand je Filiale pflegen und eine Mail/.test(p));
    assert.ok(/Nächster Schritt: Ein Teil gibt es schon in ADFCR-1/.test(p), 'Antwort der App');
    assert.ok(/"existing"/.test(p) && /"missing"/.test(p) && /"next_step"/.test(p));
    answer = { existing: true, missing: true, next_step: true, reason: 'ok' };
    assert.strictEqual(rt.psJudge_(c, info, MX), 'e=1 m=1 n=1 g=1');
    answer = 'kein JSON';
    assert.strictEqual(rt.psJudge_(c, info, MX), '', 'unlesbar: keine Bewertung');
    answer = { existing: 'ja' };
    assert.strictEqual(rt.psJudge_(c, info, MX), '', 'unvollständig: keine Bewertung');
    c.llm.generate = () => { throw new rt.LlmUnavailable('HTTP 429'); };
    assert.strictEqual(rt.psJudge_(c, info, MX), '', 'KI nicht erreichbar: keine Bewertung, der Fall zählt trotzdem');
    assert.strictEqual(rt.psJudge_(c, info, null), '', 'ohne Matrix keine Bewertung');
    // irreführender Wunsch: Referenz sagt „nichts existiert“
    c.llm.generate = (prompt) => { seen.push(prompt); return JSON.stringify(answer); };
    answer = { existing: false, missing: true, next_step: false, reason: 'x' };
    rt.psJudge_(c, Object.assign({}, info, { art: rt.PS_ART_.vfar, truth: 'neu' }), MX);
    assert.ok(/anderen Fachgebiet/.test(seen[seen.length - 1]));
  });

  test('Prüfsatz: Kennzahlen der Gesamtantwort je Art (regelbasiert und Gemini), Jira-Paare nur Quelle', () => {
    const cell = (v, k, t, rows, o) => rt.psMatrixRead_(JSON.stringify({ v, k, t, r: rows, o }));
    const rows = [
      { art: rt.PS_ART_.vdup, ticket: 'ADFCR-1', m: cell('vorhanden', 'nutzen', 'ADFCR-1', [['v', 'ADFCR-1']], 0), j: rt.psPartsRead_('e=1 m=1 n=1 g=1') },
      { art: rt.PS_ART_.vdup, ticket: 'ADFCR-2', m: cell('teilweise', 'erweitern', 'ADFCR-2', [['v', 'ADFCR-2'], ['o']], 1), j: rt.psPartsRead_('e=1 m=0 n=0 g=0') },
      { art: rt.PS_ART_.vplus, ticket: 'ADFCR-3', m: cell('teilweise', 'neu', 'ADFCR-3', [['v', 'ADFCR-3'], ['o', '~ADFCR-8']], 1), j: rt.psPartsRead_('e=1 m=1 n=1 g=1') },
      { art: rt.PS_ART_.vplus, ticket: 'ADFCR-4', m: cell('teilweise', 'klaeren', 'ADFCR-5', [['t', 'ADFCR-5']], 0), j: null },
      { art: rt.PS_ART_.vfar, ticket: 'ADFCR-6', m: cell('neu', 'neu', '', [['o', '~ADFCR-6']], 1), j: rt.psPartsRead_('e=1 m=1 n=1 g=1') },
      { art: rt.PS_ART_.vrel, ticket: 'ADFCR-9', m: cell('teilweise', 'nutzen', 'ADFCR-9', [['v', 'ADFCR-9']], 0), j: rt.psPartsRead_('e=0 m=0 n=0 g=0') },
      { art: rt.PS_ART_.pair, ticket: 'ADFCR-10, ADFCR-11', m: cell('teilweise', 'neu', 'ADFCR-11', [['t', 'ADFCR-11']], 0), j: rt.psPartsRead_('e=1 m=1 n=1 g=1') },
      { art: rt.PS_ART_.vdup, ticket: 'ADFCR-12', m: null, j: null },
    ];
    const s = plain(rt.psAnswerStats_(rows));
    assert.deepStrictEqual(s.n, 7);
    assert.deepStrictEqual(s.src, [4, 5], 'richtiges Ticket als Quelle (nicht nur verwandt): dup 2, plus 1 von 2, Paar 1');
    assert.deepStrictEqual(s.gap, [3, 5], 'Fehlendes: dup nichts offen 1/2, plus etwas offen 1/2, irreführend Ursprungsticket nie als Quelle 1/1');
    assert.deepStrictEqual(s.step, [3, 6], 'Schritt: dup nutzen mit Ticket 1/2, plus neu mit Ticket 1/2, irreführend neu 1/1, verwandt nie nutzen 0/1; Paar ohne Schritt');
    assert.deepStrictEqual(s.judged, 6);
    assert.deepStrictEqual([s.e, s.m, s.nx, s.g], [5, 4, 4, 4]);
    assert.deepStrictEqual(s.kind, { nutzen: 2, erweitern: 1, neu: 3, klaeren: 1 });
    const L = rt.psAnswerLines_(rows).join('\n');
    assert.ok(/Ganze Antwort fachlich richtig \(Gemini\): 4 von 6/.test(L), L);
    assert.ok(/ohne Jira-Paare/.test(L) && /Variante Duplikat/.test(L));
    assert.ok(!/ADFCR/.test(L), 'Bericht ohne Ticketnummern');
  });

  test('Prüfsatz: jede geprüfte Zeile bekommt Matrix-Zelle und Bewertung; ohne Matrix bleiben beide leer', () => {
    const { psWorld } = require('./test-pruefsatz');
    const { rt: rt3, sh } = psWorld();
    rt3.pruefsatzAnlegen();
    const C = rt3.PS_C_;
    assert.ok(C['App-Abdeckung'] > C['Such-Stufen'] && C.Gesamtantwort > C['App-Abdeckung'], 'neue Spalten hinten');
    let judged = 0;
    rt3.psJudge_ = (c, info, m) => { judged += 1; assert.ok(info.wish && m); return 'e=1 m=1 n=1 g=1'; };
    let withM = true;
    rt3.ragAnalyse_ = () => ({ verdict: { state: 'teilweise', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: [], matrix: withM ? MX : undefined } });
    rt3.pruefsatzPruefen();
    const done = sh.cells.slice(1).filter((r) => r[C['App-Urteil']]);
    assert.ok(done.length > 0);
    assert.ok(done.every((r) => r[C['App-Abdeckung']] === rt3.psMatrixCell_(MX) && r[C.Gesamtantwort] === 'e=1 m=1 n=1 g=1'));
    assert.strictEqual(judged, done.length);
    const rep = rt3.anforderungsBenchmark();
    assert.ok(/Gesamtantwort \(Abdeckungsmatrix\)/.test(rep) && /Ganze Antwort fachlich richtig \(Gemini\): \d+ von \d+/.test(rep), rep);
    sh.cells.slice(1).forEach((r) => { r[C['App-Urteil']] = ''; });
    withM = false; judged = 0;
    rt3.pruefsatzPruefen();
    assert.ok(sh.cells.slice(1).filter((r) => r[C['App-Urteil']]).every((r) => r[C['App-Abdeckung']] === '' && r[C.Gesamtantwort] === ''));
    assert.strictEqual(judged, 0);
  });
  test('Mehrere Tickets decken zusammen den ganzen Wunsch: bestätigtes Zusammenspiel ist nur ein Hinweis, das Urteil bleibt teilweise (Rat 16.12.); Lücke im Zusammenspiel steht unter offen', () => {
    const w = rankWorld(), rt2 = w.rt, c = rt2.buildContainer();
    const Q1 = 'Der Safety Stock wird je Store für O+G gepflegt.', Q2 = 'Der Bezirksleiter gibt den Safety Stock frei.';
    const r1 = { source: 'jira', doc_id: 'ADFCR-21', title: 'Sicherheitsbestand O+G', heading: '', text: 'x', status: 'Done' };
    const r2 = { source: 'jira', doc_id: 'ADFCR-22', title: 'Freigabe Sicherheitsbestand', heading: '', text: 'x', status: 'In Progress' };
    let parts2 = 'identisch';
    rt2.rqMatchLlm_ = () => {
      const out = [{ verdict: 'identisch', row: r1, quote: Q1, same: ['object', 'action'] }, { verdict: parts2, row: r2, quote: Q2, same: ['object', 'action'] }];
      out.missing = []; out.full = { 'jira:ADFCR-21': Q1, 'jira:ADFCR-22': Q2 }; return out;
    };
    let play = { same_context: true, together_cover: true, glue: [], uncovered: [], conflicts: [], why: 'ok' }, playPrompts = [];
    c.llm = { available: true, generate: (prompt) => {
      if (/^Prüfe, ob mehrere vorhandene Tickets zusammen/.test(prompt)) { playPrompts.push(prompt); return typeof play === 'string' ? play : JSON.stringify(play); }
      if (/^Prüfe unabhängig/.test(prompt)) return '{}';
      if (!/Prüfe, ob ein vorhandenes Ticket/.test(prompt)) return '{}';
      const id = /Ticket (ADFCR-\d+) „/.exec(prompt)[1];
      const p = id === 'ADFCR-21' ? [{ part: 1, verdict: 'identisch', quote: Q1 }] : [{ part: 2, verdict: parts2, quote: Q2 }];
      return JSON.stringify({ ticket_context: 'a', wish_context: 'a', same_context: true, parts: p, extra: [], duplicate: false });
    } };
    const parts = [{ text: 'Sicherheitsbestand je Filiale für Obst und Gemüse pflegen', fields: {}, main: 'Sicherheitsbestand O+G' }, { text: 'Freigabe durch den Bezirksleiter', fields: {}, main: 'Sicherheitsbestand O+G' }];
    const hits = [{ id: 'ADFCR-21', source: 'jira', status: 'Done' }, { id: 'ADFCR-22', source: 'jira', status: 'In Progress' }];
    const run = () => plain(rt2.requirementsAnalyse_(c, 'Wunsch: Sicherheitsbestand je Filiale für O+G pflegen, Freigabe durch den Bezirksleiter.', [], hits, rt2.RAG_SOURCES_, { parts, rq: 2 }));
    let r = run();
    assert.strictEqual(playPrompts.length, 1, 'genau eine Prüfung des Zusammenspiels');
    const p = playPrompts[0];
    assert.ok(/1\. Sicherheitsbestand je Filiale .*→ ADFCR-21: „Der Safety Stock wird je Store/.test(p) && /2\. Freigabe durch den Bezirksleiter → ADFCR-22: „Der Bezirksleiter gibt/.test(p), p);
    assert.ok(/\[ADFCR-22\] „Freigabe Sicherheitsbestand“:\nDer Bezirksleiter gibt den Safety Stock frei\./.test(p), "ganzes Ticket im Prompt: " + p);
    assert.strictEqual(r.overall.state, 'teilweise', 'nie „gibt es schon“ über mehrere Tickets: ' + JSON.stringify(r.overall));
    assert.deepStrictEqual(r.overall.multi, ['ADFCR-21', 'ADFCR-22']);
    assert.ok(/verteilt auf ADFCR-21, ADFCR-22/.test(r.overall.label) && /zusammen/.test(r.overall.label) && /gegenlesen/.test(r.overall.label), r.overall.label);
    assert.strictEqual(r.overall.whole.play, 'bestaetigt');
    assert.strictEqual(r.matrix.verdict, 'teilweise');
    assert.deepStrictEqual(r.matrix.rows.map((x) => x.sources[0].id), ['ADFCR-21', 'ADFCR-22']);
    assert.deepStrictEqual(r.matrix.rows.map((x) => x.cover), ['vorhanden', 'vorhanden']);
    assert.strictEqual(r.matrix.recommendation.kind, 'klaeren');
    assert.ok(/verteilt/.test(r.matrix.recommendation.text) && /anschließen/.test(r.matrix.recommendation.text) && /gegenlesen/.test(r.matrix.recommendation.text), 'ein Ticket noch in Entwicklung: gegenlesen, dort anschließen; ' + r.matrix.recommendation.text);
    // Fehler im Aufruf (nicht nur KI-Ausfall) bricht das Urteil nicht ab
    const gen = c.llm.generate;
    c.llm.generate = (prompt) => { if (/^Prüfe, ob mehrere vorhandene Tickets zusammen/.test(prompt)) throw new Error('kaputt'); return gen(prompt); };
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise'); assert.strictEqual(r.overall.whole.play, 'ausfall');
    c.llm.generate = gen;
    // Zusammenspiel fehlt (Übergabe steht in keinem Ticket): teilweise, Lücke unter offen
    play = Object.assign({}, play, { together_cover: false, glue: ['Freigabe muss vor der Pflege erfolgen'] });
    r = run();
    assert.strictEqual(r.overall.state, 'teilweise');
    assert.strictEqual(r.overall.whole.play, 'zusammenspiel');
    assert.ok(/verteilt auf 2 Tickets/.test(r.overall.label), r.overall.label);
    assert.deepStrictEqual(r.matrix.open, ['Freigabe muss vor der Pflege erfolgen']);
    // anderer Zusammenhang, Widerspruch, Ausfall: nie „gibt es schon“
    for (const bad of [Object.assign({}, play, { glue: [], together_cover: true, same_context: false }), Object.assign({}, play, { glue: [], together_cover: true, conflicts: ['x widerspricht y'] }), 'kein JSON']) {
      play = bad; r = run();
      assert.strictEqual(r.overall.state, 'teilweise', JSON.stringify(bad));
      assert.ok(['anderer_zusammenhang', 'widerspruch', 'ausfall'].includes(r.overall.whole.play), r.overall.whole.play);
    }
    // ein Teil nur teilweise belegt: keine Prüfung des Zusammenspiels
    playPrompts = []; parts2 = 'teilweise';
    r = run();
    assert.strictEqual(playPrompts.length, 0);
    assert.strictEqual(r.overall.state, 'teilweise');
  });

  test('Stand in Chris’ Worten: umgesetzt, in Entwicklung, Backlog', () => {
    assert.strictEqual(rt.implStatus_({ source: 'jira', status: 'In Progress' }).label, 'in Entwicklung (In Progress)');
    assert.strictEqual(rt.implStatus_({ source: 'jira', status: 'Open' }).label, 'Backlog (Open)');
    assert.strictEqual(rt.implStatus_({ source: 'jira', status: 'Done', res: 'Fixed' }).label, 'umgesetzt (Done)');
    // Stände aus dem echten Bestand (17.12.2026): „Finished“ und „Fertig“ ohne Lösung sind umgesetzt, „Development Backlog“ ist Backlog
    assert.strictEqual(rt.implStatus_({ source: 'jira', status: 'Finished' }).state, 'umgesetzt');
    assert.strictEqual(rt.implStatus_({ source: 'jira', status: 'Fertig' }).state, 'umgesetzt');
    assert.strictEqual(rt.implStatus_({ source: 'jira', status: 'Development Backlog' }).state, 'geplant');
    assert.strictEqual(rt.implStatus_({ source: 'jira', status: 'Validation INT' }).state, 'in_umsetzung');
    assert.strictEqual(rt.implStatus_({ source: 'jira', status: 'Rejected' }).state, 'abgelehnt');
  });
  test('Antwort: englischer Wunsch bekommt Empfehlung und Stand auf Englisch, deutscher bleibt deutsch', () => {
    const items = [item('Show stock per store', 'identisch', ref('ADFCR-1'), IMPL.done)];
    const m = plain(rt.rqMatrix_(items, overall('abgedeckt', { confirmed: { id: 'ADFCR-1' }, covering: [{ id: 'ADFCR-1', source: 'jira' }] }), { hits: HITS }));
    assert.ok(/Kein neues Ticket nötig/.test(m.recommendation.text), 'ohne Umstellung deutsch');
    const o = overall('abgedeckt', { label: 'Duplikat von ADFCR-1: das Ticket deckt den ganzen Wunsch' });
    rt.rqEnMatrix_(m, o);
    assert.strictEqual(m.recommendation.text, 'Already exists in {id}. No new ticket needed.');
    assert.strictEqual(o.label, 'Duplicate of ADFCR-1: the ticket covers the whole request');
    assert.ok(!/[äöüß]|Ticket nötig|Vor einem neuen/.test(m.recommendation.text + o.label));
    assert.strictEqual(rt.rqEn_('Ein Teil gibt es schon in {id}. Ein neues Ticket nur für das Fehlende anlegen und auf {id} verweisen.'), 'One part already exists in {id}. Create a new ticket only for what is missing and link to {id}.');
  });
};
