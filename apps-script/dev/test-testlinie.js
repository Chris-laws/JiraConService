// Schnelle Testlinie (Chris 15.12.2026): Replay der KI-Antworten je Fall, Entwicklungssatz, Suchtest ohne Urteil.
'use strict';
const assert = require('assert');
const { rankWorld } = require('./test-ov');
const { fakeSheet, psWorld } = require('./test-pruefsatz');

const NONCE_A = 'Rabcdefghijklmnopabcdefgh'; // wie promptNonce_: Buchstabe + 24 Zeichen aus a–p
const NONCE_B = 'Rponmlkjihgfedcbaponmlkji';
const TICKET = /\b[A-Z]{2,}-\d+\b/;

/** Netz für Vertex: Antwort nennt die Frage (so ist die Reihenfolge prüfbar); „Frage 9“ scheitert mit HTTP 500. */
function vertexNet(rt) {
  const n = { gen: 0, emb: 0 };
  const answer = (url, req) => {
    if (/:predict$/.test(url)) { n.emb += 1; return { code: 200, text: JSON.stringify({ predictions: [] }) }; }
    n.gen += 1;
    const prompt = JSON.parse(req.payload).contents[0].parts[0].text, q = (/Frage (\d+)/.exec(prompt) || [])[1];
    if (q === '9') return { code: 500, text: '{}' };
    return { code: 200, text: JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ q: q }) }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10 } }) };
  };
  const wrap = (r) => ({ getResponseCode: () => r.code, getContentText: () => r.text, getHeaders: () => ({}) });
  rt.UrlFetchApp.fetch = (url, req) => wrap(answer(url, req));
  rt.UrlFetchApp.fetchAll = (reqs) => reqs.map((r) => wrap(answer(r.url, r)));
  return n;
}

/** Speicher mit einer eigenen Tabelle je Name (wie im Speicher-Ordner: Prüfsatz automatisch, Entwicklung, Suchtest). */
function bookWorld() {
  const w = rankWorld(), rt = w.rt, books = {};
  rt.DriveStore.prototype.sheet_ = function (name, create) {
    if (!books[name]) {
      if (!create) return null;
      const book = { sheets: [] }, sh = fakeSheet([], book);
      sh.name = name;
      books[name] = { getSheets: () => book.sheets, sh, book };
    }
    return books[name];
  };
  const chain = { requireValueInList: () => chain, setAllowInvalid: () => chain, build: () => ({}) };
  rt.SpreadsheetApp = { newDataValidation: () => chain, flush: () => {} };
  rt.PS_WORKERS_ = 1;
  const logs = [];
  rt.Logger.log = (x) => { logs.push(String(x)); };
  return { w, rt, books, logs };
}

/** Eine Zeile des Prüfsatzes. */
function row(rt, o) {
  const C = rt.PS_C_, r = rt.PS_COLS_.map(() => '');
  r[C.Fall] = o.fall; r[C.Art] = o.art; r[C.Wunsch] = o.wish || 'Wunsch ' + o.fall; r[C['Richtiges Urteil']] = o.truth || '';
  r[C['Richtiges Ticket']] = o.ticket === undefined ? 'ADFCR-1' : o.ticket; r[C['Wahrheit von']] = 'automatisch'; r[C.Notiz] = o.half || 'Train';
  r[C['App-Urteil']] = o.app || ''; r[C['App-Ticket 1']] = o.app ? 'ADFCR-1' : '';
  return r;
}
function fill(rt, books, name, rows) {
  const b = rt.DriveStore.prototype.sheet_(name, true);
  b.sh.cells.length = 0;
  b.sh.cells.push(rt.PS_COLS_.slice(), ...rows);
  return b;
}

module.exports = function (test) {
  test('Replay: dieselbe Anfrage (anderer Begrenzer) kommt aus dem Speicher; neue, andere Einstellungen und Fehler gehen an Vertex', () => {
    const w = rankWorld(), rt = w.rt, net = vertexNet(rt);
    const llm = new rt.VertexLlm('mein-projekt-123', 'europe-west3', 'gemini-2.5-flash', 0);
    const p = (nonce, q) => 'Frage ' + q + '\n<<' + nonce + '>>\nDaten\n<<' + nonce + '>>';
    // außerhalb des Prüfsatzes: kein Speicher, jede Anfrage geht raus
    llm.generate(p(NONCE_A, 1), true); llm.generate(p(NONCE_A, 1), true);
    assert.strictEqual(net.gen, 2);
    rt.REPLAY_ = { map: {}, hits: 0, miss: 0, dirty: false };
    const a = llm.generate(p(NONCE_A, 1), true);
    assert.strictEqual(net.gen, 3);
    assert.strictEqual(llm.generate(p(NONCE_B, 1), true), a, 'anderer Begrenzer, gleiche Antwort');
    assert.strictEqual(net.gen, 3, 'aus dem Speicher');
    llm.generate(p(NONCE_A, 1), false); // ohne JSON-Modus: andere Einstellungen, eigene Antwort
    llm.generate(p(NONCE_A, 1), true, { fast: true }); // ohne Nachdenken: eigene Antwort
    assert.strictEqual(net.gen, 5);
    // gebündelt: nur die neuen Fragen gehen raus, Reihenfolge bleibt
    const all = llm.generateAll([p(NONCE_B, 1), p(NONCE_B, 3), p(NONCE_A, 2), p(NONCE_B, 4)], true);
    assert.strictEqual(net.gen, 8, 'nur 3, 2 und 4 neu');
    assert.deepStrictEqual(all.map((t) => JSON.parse(t).q), ['1', '3', '2', '4']);
    assert.strictEqual(llm.generateAll([p(NONCE_A, 4), p(NONCE_B, 3)], true).map((t) => JSON.parse(t).q).join(), '4,3');
    assert.strictEqual(net.gen, 8, 'gebündelt, alles aus dem Speicher');
    // Fehler werden nie gespeichert
    assert.throws(() => llm.generate(p(NONCE_A, 9), true), rt.LlmUnavailable);
    const failed = net.gen;
    assert.throws(() => llm.generate(p(NONCE_A, 9), true), rt.LlmUnavailable);
    assert.ok(net.gen > failed, 'nach einem Fehler wird wieder gefragt');
    // Einbettungen nie aus dem Speicher
    const emb = rt.vertexModelUrl('mein-projekt-123', 'europe-west3', 'text-multilingual-embedding-002', 'predict');
    rt.requestJson('POST', emb, { json: { instances: [{ content: 'x' }] } }); rt.requestJson('POST', emb, { json: { instances: [{ content: 'x' }] } });
    assert.strictEqual(net.emb, 2);
    // gespeichert ist nur der Antworttext (ohne Token-Zähler: eine Antwort aus dem Speicher kostet nichts)
    Object.keys(rt.REPLAY_.map).forEach((k) => assert.deepStrictEqual(Object.keys(rt.REPLAY_.map[k]), ['candidates']));
    assert.ok(rt.REPLAY_.hits >= 4 && rt.REPLAY_.miss === 6 && rt.REPLAY_.dirty, JSON.stringify([rt.REPLAY_.hits, rt.REPLAY_.miss]));
    rt.REPLAY_ = null;
  });

  test('Replay: ein Speicher je Fall im Ordner „Prüfsatz-Replay“; kaputter Speicher zählt als leer, Schreibfehler hält nichts an', () => {
    const w = rankWorld(), rt = w.rt, net = vertexNet(rt), c = rt.buildContainer();
    const llm = new rt.VertexLlm('mein-projekt-123', 'europe-west3', 'gemini-2.5-flash', 0);
    const logs = []; rt.Logger.log = (x) => { logs.push(String(x)); };
    const rf = rt.psReplayFolder_(c);
    const dir = () => w.drive['ov-ordner-0001/Prüfsatz-Replay'];
    assert.ok(Array.isArray(dir()) && !w.files().some((f) => /^replay-/.test(f.name)), 'eigener Unterordner, nicht zwischen den Indexdateien');
    rt.psReplayOpen_(rf, 'R1-001');
    llm.generate('Frage 1', true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(rt.psReplayClose_())), { hits: 0, miss: 1 });
    assert.strictEqual(rt.REPLAY_, null);
    assert.deepStrictEqual(dir().map((f) => f.name), ['replay-R1-001.json']);
    rt.psReplayOpen_(rf, 'R1-001');
    llm.generate('Frage 1', true);
    assert.strictEqual(net.gen, 1, 'zweiter Lauf desselben Falls fragt nicht');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(rt.psReplayClose_())), { hits: 1, miss: 0 });
    assert.strictEqual(dir()[0].writes, 1, 'nichts Neues: Datei nicht neu geschrieben');
    // anderer Fall: eigener Speicher (auch über einen neu geöffneten Ordner); Name ohne Sonderzeichen
    rt.psReplayOpen_(rt.psReplayFolder_(rt.buildContainer()), 'R1/002 ä');
    llm.generate('Frage 1', true);
    rt.psReplayClose_();
    assert.strictEqual(net.gen, 2);
    assert.ok(dir().some((f) => f.name === 'replay-R1_002__.json'), dir().map((f) => f.name).join());
    // kaputter Speicher: leer, wird beim Schließen ersetzt
    dir().push({ name: 'replay-R1-003.json', text: '{kaputt', updated: new Date() });
    rt.psReplayOpen_(rf, 'R1-003');
    llm.generate('Frage 2', true);
    rt.psReplayClose_();
    assert.ok(JSON.parse(dir().find((f) => f.name === 'replay-R1-003.json').text));
    // Schreibfehler: nur ein Hinweis im Protokoll
    const bad = { read: () => null, write: () => { throw new Error('Kontingent erschöpft'); } };
    rt.psReplayOpen_(bad, 'R1-004');
    llm.generate('Frage 3', true);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(rt.psReplayClose_())), { hits: 0, miss: 1 });
    assert.ok(logs.some((l) => /KI-Antworten von replay-R1-004\.json nicht gespeichert \(Kontingent erschöpft\)/.test(l)), logs.join('\n'));
    assert.strictEqual(rt.psReplayClose_(), null, 'ohne offenen Speicher');
  });

  test('Replay im Prüfsatz: Neulauf derselben Fälle fragt die KI nicht mehr, gleiche Urteile; geänderter Prompt kostet nur seine Aufrufe', () => {
    const { w, rt, sh } = psWorld();
    const C = rt.PS_C_, logs = [];
    rt.Logger.log = (x) => { logs.push(String(x)); };
    rt.buildContainer().store.sheet_(rt.psName_(), true);
    sh.cells.push(rt.PS_COLS_.slice());
    w.data.tickets.slice(0, 3).forEach((t, i) => sh.cells.push(row(rt, { fall: 'T-00' + (i + 1), art: rt.PS_ART_.vdup, wish: t.summary + '. ' + t.description, truth: 'gibt es schon', ticket: t.key })));
    const before = w.log.llm;
    const r1 = rt.pruefsatzPruefen();
    assert.strictEqual(r1.open, 0, JSON.stringify(r1));
    const first = w.log.llm - before, verdicts = sh.cells.slice(1).map((x) => [x[C['App-Urteil']], x[C['App-Ticket 1']], x[C['App-Tickets 2–5']]].join('|'));
    assert.ok(first > 3, 'erster Lauf fragt die KI: ' + first);
    const m1 = logs.map((l) => /KI-Antworten aus dem Speicher (\d+), neu gefragt (\d+)\./.exec(l)).filter(Boolean)[0];
    assert.ok(m1 && Number(m1[2]) > 3, logs.filter((l) => /KI-Antworten/.test(l)).join('\n'));
    assert.deepStrictEqual(w.drive['ov-ordner-0001/Prüfsatz-Replay'].map((f) => f.name).sort(), ['replay-T-001.json', 'replay-T-002.json', 'replay-T-003.json']);
    sh.cells.slice(1).forEach((x) => assert.ok(/^k=\d+ p=\d+ n=\d+ m=\d+$/.test(x[C['Such-Stufen']]), 'Such-Stufen: ' + x[C['Such-Stufen']]));
    assert.ok(sh.cells.slice(1).some((x) => !/^k=0 /.test(x[C['Such-Stufen']])), 'richtiges Ticket unter den Kandidaten');
    // Neulauf nach einer Regeländerung im Code: dieselben Fälle, kein einziger KI-Aufruf
    logs.length = 0;
    const llm1 = w.log.llm;
    rt.anforderungsBenchmarkStart();
    assert.strictEqual(w.log.llm, llm1, 'Neulauf ohne KI-Aufruf');
    assert.deepStrictEqual(sh.cells.slice(1).map((x) => [x[C['App-Urteil']], x[C['App-Ticket 1']], x[C['App-Tickets 2–5']]].join('|')), verdicts, 'gleiche Urteile');
    assert.ok(logs.some((l) => /KI-Antworten aus dem Speicher [1-9]\d*, neu gefragt 0\./.test(l)), logs.filter((l) => /KI-Antworten/.test(l)).join('\n'));
    assert.ok(/KI-Antworten aus dem Speicher \d+, neu gefragt 0/.test(rt.pruefsatzStatus()), 'Status zeigt es');
    // geänderter Prompt: nur seine Aufrufe gehen raus
    rt.RQ_SPLIT_PROMPT_ = rt.RQ_SPLIT_PROMPT_.replace('. ', '.  ');
    const llm2 = w.log.llm;
    rt.anforderungsBenchmarkStart();
    const changed = w.log.llm - llm2;
    assert.ok(changed > 0 && changed < first, 'nur das Zerlegen neu: ' + changed + ' von ' + first);
    assert.deepStrictEqual(sh.cells.slice(1).map((x) => [x[C['App-Urteil']], x[C['App-Ticket 1']], x[C['App-Tickets 2–5']]].join('|')), verdicts);
    assert.strictEqual(rt.REPLAY_, null, 'nach dem Lauf kein Speicher offen');
    // Ordner nicht erreichbar: der Lauf geht ohne Speicher weiter (fragt die KI), mit Hinweis
    rt.DriveStore.prototype.subFiles = () => { throw new rt.SourceUnavailable('Speicher-Ordner nicht erreichbar'); };
    logs.length = 0;
    const llm3 = w.log.llm, r3 = rt.anforderungsBenchmarkStart();
    assert.strictEqual(r3.open, 0, JSON.stringify(r3));
    assert.ok(w.log.llm > llm3, 'ohne Speicher wird gefragt');
    assert.ok(logs.some((l) => /Ordner für gespeicherte KI-Antworten nicht erreichbar, die KI wird neu gefragt/.test(l)), logs.join('\n').slice(0, 600));
  });

  test('Nur Suche: ragAnalyse_ ohne Urteil, gleiche Treffer wie mit Urteil, Stufen der Suche; Messwerte nie an der Oberfläche', () => {
    const w = rankWorld(), rt = w.rt;
    let verdicts = 0;
    const real = rt.requirementsAnalyse_;
    rt.requirementsAnalyse_ = function () { verdicts += 1; return real.apply(this, arguments); };
    const wish = 'Bitte den Lieferschein in Polen anpassen';
    let n = w.log.llm;
    const full = rt.ragAnalyse_(rt.buildContainer(), wish, 'pruefen', {});
    const fullLlm = w.log.llm - n;
    assert.strictEqual(verdicts, 1);
    assert.ok(!('diag' in full), 'ohne diag keine Messwerte im Ergebnis');
    n = w.log.llm;
    const only = rt.ragAnalyse_(rt.buildContainer(), wish, 'pruefen', { searchOnly: true });
    assert.strictEqual(verdicts, 1, 'kein Urteil');
    assert.ok(w.log.llm - n < fullLlm, 'weniger KI-Aufrufe: ' + (w.log.llm - n) + ' statt ' + fullLlm);
    assert.strictEqual(only.verdict.state, '');
    assert.deepStrictEqual(only.hits.map((h) => h.id), full.hits.map((h) => h.id), 'dieselbe Suche');
    assert.ok(only.diag.pass.length > 0 && only.diag.cand.length >= only.diag.pass.length, JSON.stringify([only.diag.cand.length, only.diag.pass.length]));
    // Reranker-Eingang der App: OV_APP_TOP_ (100) statt der 60 der Ranking-Läufe (Suchtest 16.12.2026)
    assert.ok(only.diag.cand.length > 100, 'genug Kandidaten für den Test: ' + only.diag.cand.length);
    assert.strictEqual(only.diag.pass.length, rt.OV_APP_TOP_);
    assert.strictEqual(only.search.ov, rt.ovCfgName_(rt.ovActiveCfg_(rt.buildContainer()).cfg), 'Name der aktiven Einstellung wie aktiviert (Rauchtest)');
    const k0 = only.hits[0].source + ':' + only.hits[0].id;
    assert.ok(only.diag.cand.indexOf(k0) >= 0 && only.diag.pass.indexOf(k0) >= 0, 'erster Treffer kam durch Kandidaten und Reranker-Eingang');
    assert.strictEqual(new Set(only.diag.cand).size, only.diag.cand.length, 'ohne Doppelte');
    // mit Urteil und diag; ausgeblendete Tickets auch nicht in den Stufen
    const d = rt.ragAnalyse_(rt.buildContainer(), wish, 'pruefen', { diag: true, exclude: [k0] });
    assert.strictEqual(verdicts, 2);
    assert.ok(d.verdict.state && d.diag && d.diag.cand.length > 0);
    assert.ok(d.diag.cand.indexOf(k0) < 0 && d.diag.pass.indexOf(k0) < 0, 'ausgeblendet');
  });

  test('Such-Stufen: Rang unter allen Kandidaten und im Reranker-Eingang, mehrere richtige Tickets, leer ohne Ticket', () => {
    const rt = rankWorld().rt;
    const diag = { cand: ['jira:ADFCR-1', 'jira:ADFCR-2', 'confluence:77', 'jira:ADFCR-3'], pass: ['jira:ADFCR-3', 'jira:ADFCR-1'] };
    assert.strictEqual(rt.psStages_(diag, 'ADFCR-3'), 'k=4 p=1 n=4 m=2');
    assert.strictEqual(rt.psStages_(diag, 'ADFCR-9, adfcr-2'), 'k=2 p=0 n=4 m=2');
    assert.strictEqual(rt.psStages_(diag, 'ADFCR-9'), 'k=0 p=0 n=4 m=2');
    assert.strictEqual(rt.psStages_(diag, ''), '');
    assert.strictEqual(rt.psStages_(null, 'ADFCR-1'), '');
  });

  test('Entwicklungssatz: alle Jira-Paare, falsche Urteile reihum je Fehlerart, richtige reihum je Art; feste Auswahl; alte Tabelle als Sicherung', () => {
    const { rt, books, logs } = bookWorld();
    const A = rt.PS_ART_, C = rt.PS_C_;
    assert.throws(() => rt.pruefsatzEntwicklung(), /pruefsatzGross/);
    const rows = [
      row(rt, { fall: 'P1', art: A.pair, truth: 'gibt es schon', app: 'neu' }), row(rt, { fall: 'P2', art: A.pair, truth: 'gibt es schon', app: 'gibt es schon' }),
      row(rt, { fall: 'P3', art: A.pair, truth: 'gibt es schon' }), // noch ohne Urteil: echte Paare kommen immer mit
    ];
    for (let i = 1; i <= 5; i++) rows.push(row(rt, { fall: 'D' + i, art: A.vdup, truth: 'gibt es schon', app: 'teilweise' }));
    for (let i = 1; i <= 5; i++) rows.push(row(rt, { fall: 'F' + i, art: A.vfar, truth: 'neu', app: 'teilweise' }));
    rows.push(row(rt, { fall: 'V1', art: A.vrel, truth: 'neu', app: 'gibt es schon' }));
    for (let i = 2; i <= 4; i++) rows.push(row(rt, { fall: 'V' + i, art: A.vrel, truth: 'neu', app: 'teilweise' })); // verwandt: teilweise ist richtig
    for (let i = 1; i <= 3; i++) rows.push(row(rt, { fall: 'X' + i, art: A.vplus, truth: 'teilweise', app: 'teilweise' }));
    for (let i = 1; i <= 3; i++) rows.push(row(rt, { fall: 'E' + i, art: A.eigen, truth: 'gibt es schon', app: 'gibt es schon' }));
    rows.push(row(rt, { fall: 'U1', art: A.vdup, truth: 'gibt es schon' }), row(rt, { fall: 'U2', art: A.vdup, truth: 'gibt es schon' }));
    fill(rt, books, rt.PS_AUTO_NAME_, rows.map((r) => { const x = r.slice(); x[C['App-Urteil']] = ''; return x; }));
    assert.throws(() => rt.pruefsatzEntwicklung(), /pruefsatzStatus/, 'großer Satz noch ohne Urteile');
    fill(rt, books, rt.PS_AUTO_NAME_, rows);
    const seen = [];
    rt.ragAnalyse_ = (c, text, modus, opts) => { seen.push(opts); return { verdict: { state: 'neu', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: [] } }; };
    rt.PS_DEV_WRONG_ = 6; rt.PS_DEV_RIGHT_ = 4;
    const r = rt.pruefsatzEntwicklung();
    assert.strictEqual(rt.psName_(), rt.PS_DEV_NAME_);
    assert.strictEqual(r.open, 0, JSON.stringify(r));
    const dev = books[rt.PS_DEV_NAME_].sh, got = dev.cells.slice(1), falls = got.map((x) => x[C.Fall]);
    assert.strictEqual(got.length, 13, falls.join());
    ['P1', 'P2', 'P3'].forEach((f) => assert.ok(falls.includes(f), 'Paar ' + f));
    const of = (p) => falls.filter((f) => p.test(f)).length;
    assert.ok(falls.includes('V1'), 'seltene Fehlerart kommt vor (verwandt fälschlich „gibt es schon“)');
    assert.ok(of(/^D/) >= 2 && of(/^F/) >= 2 && of(/^D/) + of(/^F/) === 5, 'reihum: ' + falls.join());
    assert.ok(of(/^V[2-4]/) >= 1 && of(/^X/) >= 1 && of(/^E/) >= 1 && of(/^V[2-4]/) + of(/^X/) + of(/^E/) === 4, 'richtige reihum je Art: ' + falls.join());
    assert.strictEqual(of(/^U/), 0, 'ohne Urteil nur echte Paare');
    // Wahrheit unverändert übernommen, alle Fälle neu geprüft, ohne Suchtest-Modus
    got.forEach((x) => { const src = rows.find((y) => y[C.Fall] === x[C.Fall]); assert.strictEqual(x[C['Richtiges Urteil']], src[C['Richtiges Urteil']]); assert.strictEqual(x[C['App-Urteil']], 'neu'); });
    assert.strictEqual(seen.length, 13);
    seen.forEach((o) => assert.ok(o.diag === true && !o.searchOnly));
    assert.ok(logs.some((l) => /Entwicklungssatz „Prüfsatz Entwicklung“: 13 Fälle \(3 echte Jira-Paare, 6 weitere falsch beurteilte, 4 richtig beurteilte\)/.test(l)), logs.join('\n').slice(0, 800));
    assert.ok(logs.some((l) => /Anforderungs-Benchmark/.test(l)), 'wertet am Ende selbst aus');
    // zweiter Aufruf: dieselben Fälle neu (auch wenn sich der große Satz inzwischen geändert hat); die alte Tabelle bleibt als Sicherung
    books[rt.PS_AUTO_NAME_].sh.cells.splice(1, 1); // P1 fehlt jetzt im großen Satz
    rt.psUse_(rt.PS_AUTO_NAME_);
    seen.length = 0;
    rt.pruefsatzEntwicklung();
    assert.strictEqual(rt.psName_(), rt.PS_DEV_NAME_);
    assert.strictEqual(seen.length, 13, 'alle Fälle neu geprüft');
    assert.deepStrictEqual(books[rt.PS_DEV_NAME_].sh.cells.slice(1).map((x) => x[C.Fall]), falls);
    assert.ok(books[rt.PS_DEV_NAME_].book.sheets.some((s) => /^Sicherung \d{4}-\d\d-\d\d \d\d:\d\d$/.test(s.getName())), 'Sicherung');
  });

  test('Abschlussmessung: feste Zufallsauswahl aus dem großen Satz (alle Jira-Paare, Rest reihum je Art, unabhängig von früheren Urteilen); Neulauf misst dieselben Fälle', () => {
    const { rt, books, logs } = bookWorld();
    const A = rt.PS_ART_, C = rt.PS_C_;
    assert.throws(() => rt.pruefsatzRealistisch(), /pruefsatzGross/);
    const rows = [row(rt, { fall: 'P1', art: A.pair, truth: 'gibt es schon', app: 'neu' }), row(rt, { fall: 'P2', art: A.pair, truth: 'gibt es schon' })];
    for (let i = 1; i <= 6; i++) rows.push(row(rt, { fall: 'D' + i, art: A.vdup, truth: 'gibt es schon', app: i < 3 ? 'teilweise' : 'gibt es schon' }));
    for (let i = 1; i <= 6; i++) rows.push(row(rt, { fall: 'F' + i, art: A.vfar, truth: 'neu', app: 'neu' }));
    for (let i = 1; i <= 2; i++) rows.push(row(rt, { fall: 'X' + i, art: A.vplus, truth: 'teilweise' }));
    rows.push(row(rt, { fall: 'O1', art: A.vrel, truth: '' })); // ohne Wahrheit: nicht messbar, nicht in der Auswahl
    fill(rt, books, rt.PS_AUTO_NAME_, rows);
    rt.psUse_(rt.PS_DEV_NAME_);
    const seen = [];
    rt.ragAnalyse_ = (c, text, modus, opts) => { seen.push(opts); return { verdict: { state: 'abgedeckt', label: 'L' }, search: { ov: 'aktiv' }, hits: [{ id: 'ADFCR-1' }], points: { method: 'gemini', items: [] } }; };
    rt.PS_FINAL_SIZE_ = 8;
    const r = rt.pruefsatzRealistisch();
    assert.strictEqual(rt.psName_(), rt.PS_FINAL_NAME_);
    assert.strictEqual(r.open, 0, JSON.stringify(r));
    const got = books[rt.PS_FINAL_NAME_].sh.cells.slice(1), falls = got.map((x) => x[C.Fall]);
    const of = (p) => falls.filter((f) => p.test(f)).length;
    assert.strictEqual(got.length, 8, falls.join());
    assert.ok(falls.includes('P1') && falls.includes('P2'), 'alle Jira-Paare');
    assert.ok(of(/^X/) === 2 && of(/^D/) === 2 && of(/^F/) === 2, 'reihum je Art, kleine Art ganz: ' + falls.join());
    assert.ok(!falls.includes('O1'), 'ohne Wahrheit nicht');
    assert.strictEqual(seen.length, 8, 'alle neu geprüft');
    got.forEach((x) => { const src = rows.find((y) => y[C.Fall] === x[C.Fall]); assert.strictEqual(x[C['Richtiges Urteil']], src[C['Richtiges Urteil']]); assert.strictEqual(x[C['App-Urteil']], 'gibt es schon'); });
    assert.ok(logs.some((l) => /Abschluss-Satz „Prüfsatz Abschluss“: 8 Fälle, feste Zufallsauswahl \(.*2 Jira-Duplikat/.test(l)), logs.join('\n').slice(0, 900));
    assert.ok(logs.some((l) => /Anforderungs-Benchmark/.test(l)) && logs.some((l) => /Prüfsatz-Auswertung „Prüfsatz Abschluss“/.test(l)), 'wertet am Ende selbst aus: ' + logs.filter((l) => /Benchmark|Auswertung/.test(l)).map((l) => l.slice(0, 80)).join(' | '));
    // Auswahl hängt nicht an früheren Urteilen: andere App-Urteile im großen Satz, gleiche Auswahl in einer frischen Welt
    const w2 = bookWorld(), rows2 = rows.map((x) => { const y = x.slice(); y[C['App-Urteil']] = 'neu'; return y; });
    fill(w2.rt, w2.books, w2.rt.PS_AUTO_NAME_, rows2);
    w2.rt.ragAnalyse_ = rt.ragAnalyse_; w2.rt.PS_FINAL_SIZE_ = 8;
    w2.rt.pruefsatzRealistisch();
    assert.deepStrictEqual(w2.books[w2.rt.PS_FINAL_NAME_].sh.cells.slice(1).map((x) => x[C.Fall]), falls);
    // zweiter Aufruf: dieselben Fälle neu, alte Ergebnisse als Sicherung
    seen.length = 0;
    rt.pruefsatzRealistisch();
    assert.strictEqual(seen.length, 8);
    assert.deepStrictEqual(books[rt.PS_FINAL_NAME_].sh.cells.slice(1).map((x) => x[C.Fall]), falls);
    assert.ok(books[rt.PS_FINAL_NAME_].book.sheets.some((s) => /^Sicherung \d{4}-\d\d-\d\d \d\d:\d\d$/.test(s.getName())), 'Sicherung');
  });

  test('Suchtest: nur Fälle mit richtigem Ticket (ohne neu, verwandt, irreführend), ohne Urteil; zählt, wo das Ticket verloren geht; Neulauf vergleicht', () => {
    const { rt, books, logs } = bookWorld();
    const A = rt.PS_ART_, C = rt.PS_C_;
    const rows = [
      row(rt, { fall: 'S1', art: A.pair, truth: 'gibt es schon', ticket: 'ADFCR-11', app: 'neu' }),
      row(rt, { fall: 'S2', art: A.vdup, truth: 'gibt es schon', ticket: 'ADFCR-12' }),
      row(rt, { fall: 'S3', art: A.vplus, truth: 'teilweise', ticket: 'ADFCR-13', half: 'Test' }),
      row(rt, { fall: 'S4', art: A.eigen, truth: 'gibt es schon', ticket: 'ADFCR-14' }),
      row(rt, { fall: 'S5', art: A.zusatz, truth: 'teilweise', ticket: 'ADFCR-15', half: 'Test' }),
      row(rt, { fall: 'N1', art: A.neu, truth: 'neu', ticket: 'ADFCR-16' }), row(rt, { fall: 'R1', art: A.vrel, truth: 'neu', ticket: 'ADFCR-17' }),
      row(rt, { fall: 'F1', art: A.vfar, truth: 'neu', ticket: 'ADFCR-18' }), row(rt, { fall: 'Z1', art: A.vdup, truth: 'gibt es schon', ticket: '' }),
    ];
    fill(rt, books, rt.PS_AUTO_NAME_, rows);
    rt.psUse_(rt.PS_AUTO_NAME_);
    const fill10 = (n) => Array.from({ length: n }, (_, i) => 'ADFCR-9' + String(i).padStart(2, '0'));
    const at = (list, i, k) => { const x = list.slice(); x.splice(i, 0, k); return x; };
    let found4 = false;
    const plan = (fall) => {
      const t = 'ADFCR-1' + fall.slice(1), f = fill10(50);
      if (fall === 'S1') return { top: at(f, 0, t), cand: at(f, 0, t), pass: [t] };
      if (fall === 'S2') return { top: at(f, 6, t), cand: at(f, 6, t), pass: at(f.slice(0, 20), 6, t) };
      if (fall === 'S3') return { top: f, cand: at(f, 39, t), pass: f.slice(0, 20) };
      if (fall === 'S4') return found4 ? { top: at(f, 0, t), cand: at(f, 0, t), pass: [t] } : { top: f, cand: f, pass: f.slice(0, 20) };
      return { top: f, cand: at(f, 5, t), pass: at(f.slice(0, 20), 2, t) }; // S5: beim Reranker verloren
    };
    const seen = [];
    rt.ragAnalyse_ = (c, text, modus, opts) => {
      seen.push(opts);
      const p = plan(text.replace('Wunsch ', '')), key = (k) => 'jira:' + k;
      return { verdict: { state: '', label: '' }, search: { ov: 'aktiv' }, hits: p.top.slice(0, 10).map((id) => ({ id, source: 'jira' })),
        points: { method: 'gemini', items: [], overall: {} }, diag: { cand: p.cand.map(key), pass: p.pass.map(key) } };
    };
    rt.sucheMessen();
    assert.strictEqual(rt.psName_(), rt.PS_SEARCH_NAME_);
    const got = () => books[rt.PS_SEARCH_NAME_].sh.cells.slice(1);
    assert.deepStrictEqual(got().map((x) => x[C.Fall]), ['S1', 'S2', 'S3', 'S4', 'S5']);
    seen.forEach((o) => assert.ok(o.searchOnly === true && o.diag === true));
    got().forEach((x) => { assert.strictEqual(x[C['App-Urteil']], 'nur Suche'); assert.strictEqual(x[C['App-Teile']], ''); });
    assert.strictEqual(got()[0][C['Such-Stufen']], 'k=1 p=1 n=51 m=1');
    assert.strictEqual(got()[2][C['Such-Stufen']], 'k=40 p=0 n=51 m=20');
    const rep = logs.find((l) => /^Suchtest „Suchtest“/.test(l)) || '';
    assert.ok(/Alle \(n=5\): Hit@1 1\/5 \(20 %\) • Hit@5 1\/5 \(20 %\) • Hit@10 2\/5 \(40 %\)/.test(rep), rep);
    assert.ok(/Unter allen Kandidaten 4\/5 \(80 %\) \(mittlerer Rang 7\) • im Eingang des Rerankers 3\/5 \(60 %\)/.test(rep), rep);
    assert.ok(/Verloren: schon bei den Kandidaten 1 • vor dem Reranker 1 • beim Reranker\/der Liste \(nicht unter den ersten 10\) 1 • unter den ersten 10, aber nicht unter 5: 1/.test(rep), rep);
    assert.ok(/Jira-Duplikat \(n=1\): Hit@1 1\/1/.test(rep) && /Test \(n=2\): Hit@1 0\/2/.test(rep), rep);
    assert.ok(/Alle \(n=5\)[\s\S]*?Ränge unter allen Kandidaten, nicht im Reranker-Eingang: 40 \(Reranker-Eingang meist 20 Kandidaten\)/.test(rep), rep);
    assert.ok(!TICKET.test(rep), 'Bericht ohne Ticketnummern');
    assert.ok(!/Gegenüber/.test(rep), 'erster Lauf: nichts zum Vergleichen');
    assert.strictEqual(logs.filter((l) => /^Suchtest „Suchtest“/.test(l)).length, 1, 'Bericht nur einmal im Protokoll');
    assert.ok(rt.sucheAuswerten() === rep, 'erneut auswertbar');
    // Neulauf nach einer Änderung an der Suche: dieselben Fälle, Vergleich mit der Sicherung
    found4 = true; logs.length = 0;
    rt.sucheMessen();
    assert.deepStrictEqual(got().map((x) => x[C.Fall]), ['S1', 'S2', 'S3', 'S4', 'S5'], 'dieselben Fälle');
    const rep2 = logs.find((l) => /^Suchtest „Suchtest“/.test(l)) || '';
    assert.ok(/Alle \(n=5\): Hit@1 2\/5/.test(rep2) && /Gegenüber „Sicherung [^“]+“ \(n=5\): unter den ersten 5 gewonnen 1 • verloren 0/.test(rep2), rep2);
  });

  test('Sprachtest: dieselben Wünsche deutsch und englisch, nur Suche; gepaarter Vergleich ohne Texte; Übersetzung fehlt → Fall fällt raus', () => {
    const { rt, books, logs } = bookWorld();
    const A = rt.PS_ART_, C = rt.PS_C_;
    const rows = [
      row(rt, { fall: 'P1', art: A.pair, truth: 'gibt es schon', ticket: 'ADFCR-11' }),
      row(rt, { fall: 'D1', art: A.vdup, truth: 'gibt es schon', ticket: 'ADFCR-12' }),
      row(rt, { fall: 'D2', art: A.vdup, truth: 'gibt es schon', ticket: 'ADFCR-13' }),
      row(rt, { fall: 'X1', art: A.vplus, truth: 'teilweise', ticket: 'ADFCR-14' }),
      row(rt, { fall: 'R1', art: A.vrel, truth: 'neu', ticket: 'ADFCR-15' }), row(rt, { fall: 'N1', art: A.vfar, truth: 'neu', ticket: '' }),
    ];
    fill(rt, books, rt.PS_FINAL_NAME_, rows);
    const prompts = [];
    const orig = rt.buildContainer;
    rt.buildContainer = () => { const c = orig(); c.llm = { available: true, generateAll: (ps, json) => { assert.strictEqual(json, false); ps.forEach((x) => prompts.push(x));
      return ps.map((x) => /Wunsch X1/.test(x) ? new rt.LlmUnavailable('HTTP 429') : 'Request ' + /Wunsch (\w+)/.exec(x.split('<<<')[1])[1]); } }; return c; };
    // englisch findet D1 auf Platz 1 (deutsch Platz 7), deutsch findet D2 (englisch gar nicht), P1 beide Platz 1
    const place = { 'Wunsch P1': 1, 'Request P1': 1, 'Wunsch D1': 7, 'Request D1': 1, 'Wunsch D2': 2, 'Request D2': 0 };
    const seen = [];
    rt.ragAnalyse_ = (c, text, modus, opts) => {
      seen.push([text, opts]);
      const id = 'ADFCR-1' + { P1: 1, D1: 2, D2: 3 }[text.split(' ')[1]], f = Array.from({ length: 10 }, (_, i) => 'ADFCR-9' + i);
      if (place[text]) f.splice(place[text] - 1, 0, id);
      return { verdict: { state: '', label: '' }, search: { ov: 'aktiv' }, hits: f.slice(0, 10).map((x) => ({ id: x, source: 'jira' })),
        points: { method: 'gemini', items: [], overall: {} }, diag: { cand: f.map((x) => 'jira:' + x), pass: f.map((x) => 'jira:' + x) } };
    };
    rt.spracheMessen();
    assert.strictEqual(rt.psName_(), rt.PS_LANG_NAME_);
    assert.strictEqual(prompts.length, 4, 'nur Fälle mit richtigem Ticket aus Jira-Paar, Duplikat, plus');
    assert.ok(prompts.every((x) => /ins Englische/.test(x)));
    const got = books[rt.PS_LANG_NAME_].sh.cells.slice(1);
    assert.deepStrictEqual(got.map((x) => x[C.Fall]).sort(), ['D1-de', 'D1-en', 'D2-de', 'D2-en', 'P1-de', 'P1-en']);
    assert.ok(got.every((x) => x[C['App-Urteil']] === 'nur Suche'));
    assert.strictEqual(got.find((x) => x[C.Fall] === 'D1-en')[C.Wunsch], 'Request D1');
    assert.strictEqual(got.find((x) => x[C.Fall] === 'P1-en')[C.Ausgeblendet], got.find((x) => x[C.Fall] === 'P1-de')[C.Ausgeblendet]);
    seen.forEach(([, o]) => assert.ok(o.searchOnly === true));
    assert.ok(logs.some((l) => /1 nicht übersetzt: HTTP 429/.test(l)), logs.join('\n'));
    const rep = logs.find((l) => /^Suchtest „Sprachtest“/.test(l)) || '';
    assert.ok(/Deutsch \(n=3\): Hit@1 1\/3 \(33 %\) • Hit@5 2\/3 \(67 %\) • Hit@10 3\/3/.test(rep), rep);
    assert.ok(/Englisch \(n=3\): Hit@1 2\/3 \(67 %\) • Hit@5 2\/3 \(67 %\) • Hit@10 2\/3/.test(rep), rep);
    assert.ok(/Englisch gegenüber Deutsch[\s\S]*Alle \(n=3\): unter den ersten 5 nur englisch 1 • nur deutsch 1 • Platz 1 nur englisch 1 • nur deutsch 0 • englisch weiter vorn 1 • deutsch weiter vorn 1/.test(rep), rep);
    assert.ok(!TICKET.test(rep) && !/Request|Wunsch P1/.test(rep), 'Bericht ohne Ticketnummern und Texte');
    // erneut: dieselben Fälle, keine neue Übersetzung
    prompts.length = 0; seen.length = 0;
    rt.spracheMessen();
    assert.strictEqual(prompts.length, 0); assert.strictEqual(seen.length, 6);
  });

  test('Protokoll: langer Bericht in Stücken unter der Grenze, nichts geht verloren; kurzer Bericht bleibt ein Eintrag', () => {
    const rt = rankWorld().rt, logs = [];
    rt.Logger.log = (x) => { logs.push(String(x)); };
    rt.psLog_('kurz\n\nzweiter Block');
    assert.deepStrictEqual(logs, ['kurz\n\nzweiter Block']);
    logs.length = 0;
    const line = (b, i) => 'Block ' + b + ' Zeile ' + i + ' ' + 'x'.repeat(80);
    const blocks = [0, 1, 2].map((b) => Array.from({ length: 30 }, (_, i) => line(b, i)).join('\n'));
    blocks.push(Array.from({ length: 150 }, (_, i) => line(3, i)).join('\n')); // ein Absatz über der Grenze
    blocks.push('Falsche Urteile nach Art, Urteil und Grund\n  am Ende');
    rt.psLog_(blocks.join('\n\n'));
    assert.ok(logs.length >= 4, logs.length);
    logs.forEach((l) => assert.ok(l.length <= rt.PS_LOG_CHARS_ + 40, l.length));
    assert.ok(/^\(Fortsetzung 2\/\d+\)\n/.test(logs[1]));
    const all = logs.map((l) => l.replace(/^\(Fortsetzung \d+\/\d+\)\n/, '')).join('\n');
    [0, 1, 2, 3].forEach((b) => assert.ok(all.indexOf(line(b, b === 3 ? 149 : 29)) >= 0, 'Block ' + b));
    assert.ok(/Falsche Urteile nach Art, Urteil und Grund\n  am Ende$/.test(logs[logs.length - 1]), 'Schluss vollständig');
  });
};
