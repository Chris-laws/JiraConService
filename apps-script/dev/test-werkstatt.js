// Tests der Ticket-Werkstatt (Seite „Anforderungen formulieren“):  node apps-script/dev/test-werkstatt.js
'use strict';

const assert = require('assert');
const { createRuntime } = require('./runtime');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (err) { failed += 1; console.log('FAIL ' + name + '\n     ' + (err.stack || err).toString().split('\n').slice(0, 8).join('\n     ')); }
}
const call = (rt, method, path, params) => JSON.parse(rt.apiRequest(method, path, params || {}));
const mock = () => createRuntime({ scriptProperties: { DATA_SOURCE: 'mock' } });
/** Laufzeit, deren Sprachmodell nur die Werkstatt-Aufrufe beantwortet (alles andere: KI nicht da). */
function withLlm(rt, answer, seen) {
  const inner = rt.buildContainer;
  rt.buildContainer = () => {
    const c = inner();
    c.llm = { available: true, generate: (prompt) => {
      if (!/Ticket-Werkstatt/.test(prompt)) throw new rt.LlmUnavailable('hier nicht gebraucht');
      if (seen) seen.push(prompt);
      const a = answer(prompt);
      if (a instanceof rt.LlmUnavailable || a instanceof Error) throw a;
      return typeof a === 'string' ? a : JSON.stringify(a);
    } };
    return c;
  };
  return rt;
}
const WISH = 'Im Wareneingang sollen Teillieferungen einer Palette erfasst werden können, damit offene Restmengen sichtbar bleiben.';
const T0 = { title: 'Teillieferungen erfassen', ziel: 'Als Disponent möchte ich Teillieferungen erfassen.', mehrwert: '', ausgang: '', soll: '', betroffen: '', nfr: '', links: '',
  priority: 'Medium', country: 'DE', stream: 'Logistik', epic: 'ADF-200' };
const REFS = [{ id: 'ADF-1021', url: 'https://jira.example/browse/ADF-1021', title: 'Wareneingang: Teillieferungen' }];
const chat = (rt, ticket, nachricht, extra) => call(rt, 'POST', '/anforderung/chat', Object.assign({ ticket: [JSON.stringify(ticket)], nachricht: [nachricht || ''] }, extra || {})).json;

test('Entwurf aus dem Abgleich bringt das Ticket als Felder und die erste Frage des Trichters', () => {
  const d = call(mock(), 'POST', '/abgleich', { text: [WISH], modus: ['wunsch'], country: ['AT'] }).ctx.result.draft;
  const tk = d.ticket;
  assert.ok(tk && tk.title && tk.ziel, JSON.stringify(tk));
  for (const k of ['mehrwert', 'ausgang', 'soll', 'betroffen', 'nfr', 'links', 'priority', 'country', 'stream', 'epic']) assert.ok(k in tk, 'Feld ' + k);
  assert.strictEqual(tk.country, 'AT');
  assert.ok(/offene Restmengen sichtbar/.test(tk.mehrwert), 'Mehrwert aus dem „damit“');
  assert.ok(d.ask && d.ask.field && d.ask.question, 'eine erste Frage');
  assert.ok(!/Akzeptanzkriterien/.test(d.ticket_markup || ''), 'Akzeptanzkriterien kommen erst bei Test');
});

test('Ohne Nachricht: nur Prüfung, nächste Frage und Jira-Text, kein KI-Aufruf', () => {
  const seen = [];
  const j = chat(withLlm(mock(), () => ({}), seen), T0, '');
  assert.strictEqual(seen.length, 0);
  assert.deepStrictEqual(j.ask.field, 'mehrwert', 'erstes leeres Feld in Reihenfolge der Vorlage');
  assert.ok(/^1\. Ziel der Anforderung\n/.test(j.markup) && /\n6\. Links\n/.test(j.markup), j.markup);
  assert.ok(!/h3\.|\*/.test(j.markup), 'kein Jira-Wiki-Text, der im Editor roh erscheint');
  assert.ok(!/Akzeptanzkriterien/.test(j.markup));
  for (const k of Object.keys(T0)) assert.strictEqual(j.ticket[k], T0[k], 'Feld ' + k + ' unverändert');
});

test('Unscharfe Stellen hängen am Feld, in dem sie stehen', () => {
  const j = chat(mock(), Object.assign({}, T0, { soll: 'Die Restmenge soll möglichst schnell angezeigt werden.' }), '');
  assert.ok(j.issues.soll && j.issues.soll.length >= 1, JSON.stringify(j.issues));
  assert.ok(!j.issues.ziel || !j.issues.ziel.length);
});

test('Mit KI: nur die genannten Felder ändern sich, unbekannte Felder und Fremdtext werden verworfen', () => {
  const seen = [];
  const rt = withLlm(mock(), () => ({ set: { mehrwert: 'Restmengen sind für die Filiale sichtbar.', hacker: 'x', ziel: '' }, reply: 'Mehrwert eingetragen.', ask_field: 'ausgang', question: 'Wie ist es heute?', new_topic: false }), seen);
  const j = chat(rt, T0, 'Mehrwert: die Filiale sieht die Restmengen', { verlauf: [JSON.stringify([{ role: 'ai', text: 'Welchen Nutzen bringt das?' }])], frage: ['mehrwert'] });
  assert.strictEqual(seen.length, 1);
  assert.ok(/Ticket-Werkstatt/.test(seen[0]) && /Welchen Nutzen bringt das\?/.test(seen[0]) && /erfinde/i.test(seen[0]), 'Verlauf und Regel „nichts erfinden“ im Auftrag');
  assert.strictEqual(j.ticket.mehrwert, 'Restmengen sind für die Filiale sichtbar.');
  assert.strictEqual(j.ticket.ziel, T0.ziel, 'leerer Wert löscht kein Feld');
  assert.ok(!('hacker' in j.ticket));
  assert.deepStrictEqual(j.changed, ['mehrwert']);
  assert.strictEqual(j.reply, 'Mehrwert eingetragen.');
  assert.deepStrictEqual(j.ask, { field: 'ausgang', question: 'Wie ist es heute?' });
  assert.strictEqual(j.new_topic, false);
});

test('Mit KI: Priorität nur aus der erlaubten Liste, neuer Gegenstand wird gemeldet', () => {
  const rt = withLlm(mock(), () => ({ set: { priority: 'Superdringend', soll: 'Zusätzlich soll die Kassenmaske Pfand zeigen.' }, reply: 'Ok.', ask_field: '', question: '', new_topic: true }));
  const j = chat(rt, T0, 'Die Kassenmaske soll auch Pfand zeigen');
  assert.strictEqual(j.ticket.priority, 'Medium');
  assert.strictEqual(j.new_topic, true);
  assert.deepStrictEqual(j.changed, ['soll']);
});

test('KI fällt aus oder liefert Unsinn: die Antwort landet im gefragten Feld, der Trichter fragt weiter', () => {
  for (const make of [(rt) => new rt.LlmUnavailable('HTTP 503'), () => 'kein json', () => '[]']) {
    const rt0 = mock(), bad = make(rt0), rt = withLlm(rt0, () => bad);
    let j;
    try { j = chat(rt, T0, 'Heute wird erst bei vollständiger Lieferung gebucht.', { frage: ['ausgang'] }); } catch (e) { throw new Error(String(bad) + ': ' + e.message); }
    assert.strictEqual(j.ticket.ausgang, 'Heute wird erst bei vollständiger Lieferung gebucht.', String(bad));
    assert.deepStrictEqual(j.changed, ['ausgang']);
    assert.strictEqual(j.ask.field, 'mehrwert');
  }
});

test('Ohne KI und ohne gefragtes Feld: Nachricht geht ins erste offene Feld', () => {
  const j = chat(mock(), T0, 'Die Filiale sieht offene Restmengen.');
  assert.deepStrictEqual(j.changed, ['mehrwert']);
});

test('Ticket ist vollständig: keine Frage mehr; nicht-funktional „keine“ gilt als beantwortet', () => {
  const full = Object.assign({}, T0, { mehrwert: 'a', ausgang: 'b', soll: 'c', betroffen: 'Maske Wareneingang', nfr: 'Keine besonderen.' });
  const j = chat(mock(), full, '');
  assert.strictEqual(j.ask, null);
});

test('Kaputte Eingaben: kein Ticket, falscher JSON-Text, überlange Felder', () => {
  const a = call(mock(), 'POST', '/anforderung/chat', { ticket: ['{kaputt'], nachricht: ['hallo'] }).json;
  assert.ok(a.error, 'Fehlermeldung statt Absturz');
  const long = Object.assign({}, T0, { soll: 'x'.repeat(9000) });
  const b = chat(mock(), long, '');
  assert.ok(b.ticket.soll.length <= 3000);
});

test('Kriterien entstehen erst für Test und stehen dann im Jira-Text unter Soll-Zustand', () => {
  const full = Object.assign({}, T0, { mehrwert: 'a', ausgang: 'b', soll: 'Die Maske soll ein Feld Restmenge zeigen. Die Restmenge muss nach dem Scan stimmen.', betroffen: 'Maske Wareneingang', nfr: 'Antwort unter 2 Sekunden.' });
  const j = call(mock(), 'POST', '/anforderung/kriterien', { ticket: [JSON.stringify(full)] }).json;
  assert.ok(j.criteria.length >= 2 && j.criteria[0].id === 'K1', JSON.stringify(j.criteria));
  assert.ok(/\n4\. Soll-Zustand\n[\s\S]*Akzeptanzkriterien\n• [\s\S]*\n5\. /.test(j.markup), j.markup);
  assert.ok(/Nicht-funktionale Anforderungen\nAntwort unter 2 Sekunden\./.test(j.markup));
  assert.ok(/<h3>4\. Soll-Zustand<\/h3>[\s\S]*<ul><li>/.test(j.html), j.html);
  assert.strictEqual(j.story, full.ziel);
});

test('Kriterien mit KI: Muster Gegeben/Wenn/Dann, Auftrag nennt das Ticket', () => {
  const seen = [];
  const rt = withLlm(mock(), () => ({ acceptance_criteria: ['Gegeben eine Teillieferung, wenn sie gescannt wird, dann zeigt die Maske die Restmenge.'] }), seen);
  const j = call(rt, 'POST', '/anforderung/kriterien', { ticket: [JSON.stringify(Object.assign({}, T0, { soll: 'Restmenge anzeigen.' }))] }).json;
  assert.ok(/Restmenge anzeigen/.test(seen[0]));
  assert.deepStrictEqual([j.criteria[0].given, j.criteria[0].when], ['eine Teillieferung', 'sie gescannt wird']);
});

test('Beschreibung zum Kopieren: ohne Titel, ohne verwandte Tickets, eigene Links bleiben; HTML mit Überschriften und escaped', () => {
  const tk = Object.assign({}, T0, { soll: 'Restmenge <b>anzeigen</b>.', links: 'https://wiki.example/seite', refs: REFS });
  const j = chat(mock(), tk, '');
  assert.ok(!/ADF-1021/.test(j.markup) && !/ADF-1021/.test(j.html), 'verwandte Tickets gehören nicht ins Ticket');
  assert.ok(!/Teillieferungen erfassen/.test(j.markup.split('\n')[0]), 'Titel wird getrennt kopiert');
  assert.ok(/https:\/\/wiki\.example\/seite/.test(j.markup));
  assert.ok(/<a href="https:\/\/wiki\.example\/seite">/.test(j.html), j.html);
  assert.ok(/<h3>1\. Ziel der Anforderung<\/h3>/.test(j.html));
  assert.ok(/Restmenge &lt;b&gt;anzeigen&lt;\/b&gt;\./.test(j.html), 'Eingaben werden escaped');
  assert.ok(!/href="javascript/i.test(chat(mock(), Object.assign({}, T0, { links: 'javascript:alert(1)' }), '').html), 'nur http(s) als Link');
});

test('Detailfelder wie in Jira: werden übernommen, begrenzt und Vorgangstyp geprüft', () => {
  const tk = Object.assign({}, T0, { type: 'Story', labels: 'Calculation, NL_Blocker  SafetyStock', components: 'Dispo', versions: '', effort: 'XS | 2 PD', package: '2027Q1',
    app: 'AD Fusion Filiale', responsible: 'AD Fusion Filiale' });
  const j = chat(mock(), tk, '');
  for (const k of ['type', 'components', 'effort', 'package', 'app', 'responsible']) assert.strictEqual(j.ticket[k], tk[k], k);
  assert.strictEqual(j.ticket.labels, 'Calculation NL_Blocker SafetyStock', 'Stichwörter ohne Leerzeichen, durch Leerzeichen getrennt');
  assert.strictEqual(chat(mock(), Object.assign({}, T0, { type: '<script>' }), '').ticket.type, 'Story');
  const fresh = call(mock(), 'POST', '/abgleich', { text: [WISH], modus: ['wunsch'], country: ['AT'] }).ctx.result.draft.ticket;
  assert.strictEqual(fresh.type, 'Story');
  for (const k of ['labels', 'components', 'versions', 'effort', 'package', 'app', 'responsible']) assert.ok(k in fresh, 'Feld ' + k);
});

test('Gespräch darf Stichwörter und Komponenten setzen, aber keinen erfundenen Vorgangstyp', () => {
  const rt = withLlm(mock(), () => ({ set: { labels: 'Wareneingang Restmenge', components: 'Wareneingang', type: 'Quatsch' }, reply: 'Stichwörter ergänzt.' }));
  const j = chat(rt, T0, 'Stichwörter bitte Wareneingang und Restmenge');
  assert.strictEqual(j.ticket.labels, 'Wareneingang Restmenge');
  assert.strictEqual(j.ticket.components, 'Wareneingang');
  assert.strictEqual(j.ticket.type, 'Story');
  assert.ok(j.changed.indexOf('labels') >= 0);
});

test('Verlauf ohne Konto: Fehlermeldung statt Absturz, Lesen liefert eine leere Liste', () => {
  const rt = mock();
  rt.buildContainer = ((inner) => () => { const c = inner(); c.store = null; return c; })(rt.buildContainer);
  const set = JSON.parse(rt.apiRequest('POST', '/verlauf', { verlauf: [JSON.stringify([{ text: 'a', at: 1 }])] }));
  assert.ok(!set.fatal && set.json && /Kein Konto/.test(set.json.error), JSON.stringify(set));
  const get = JSON.parse(rt.apiRequest('GET', '/verlauf', {}));
  assert.deepStrictEqual(get.json.verlauf, []);
});

Promise.resolve().then(() => {
  console.log(failed ? failed + ' Test(s) fehlgeschlagen' : 'Alle Werkstatt-Tests bestanden');
  process.exitCode = failed ? 1 : 0;
});
