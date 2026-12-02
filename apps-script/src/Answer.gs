/**
 * Wissensfrage: beantwortet eine freie Frage („Wie funktioniert X heute?“) nur aus Confluence und Jira.
 *
 * Ablauf: Suche über die Abschnitte (Retrieval.gs), Reranker (Reranker.gs), dann schreibt Gemini die Antwort
 * ausschließlich aus den besten Fundstellen und nennt zu jeder Aussage die Nummer der Fundstelle. Steht die Antwort
 * nicht in den Fundstellen, sagt die App das; aus dem Allgemeinwissen wird nichts ergänzt.
 */

var ANSWER_ROWS_ = 8;            // so viele Fundstellen liest Gemini
var ANSWER_ROW_CHARS_ = 1400;    // Länge einer Fundstelle im Prompt
var ANSWER_MAX_CHARS_ = 1800;    // Länge der Antwort

var ANSWER_PROMPT_ = 'Beantworte die Frage ausschließlich mit dem, was in den nummerierten Fundstellen steht. Nutze kein anderes Wissen und ' +
  'vermute nichts. Schreibe kurz und sachlich in der Sprache der Frage. Setze hinter jede Aussage die Nummer der Fundstelle in eckigen ' +
  'Klammern, zum Beispiel [2]. Tickets beschreiben Wünsche und Änderungen, Seiten beschreiben den heutigen Stand: sage dazu, was davon gilt.\n' +
  'Steht die Antwort nicht in den Fundstellen, antworte mit "found": false und leerer Antwort.\n' +
  'Antworte nur mit JSON: {"found": true, "answer": "… [1]"}\n' +
  'Frage:\n"""{question}"""\nFundstellen:\n{list}';

/** Die Fundstellen für die Antwort: Reihenfolge des Rerankers, je Ticket/Seite höchstens zwei Abschnitte. */
function answerRows_(rows) {
  var per = {};
  return rows.filter(function (r) {
    var id = r.source + ':' + r.doc_id;
    per[id] = (per[id] || 0) + 1;
    return per[id] <= 2;
  }).slice(0, ANSWER_ROWS_);
}

function answerSource_(r, n) {
  return { n: n, id: r.doc_id, source: r.source, title: r.title || r.doc_id, url: r.url || '', heading: r.heading || '', status: r.status || null,
    space: r.space || null };
}

/**
 * Liefert {question, found, answer, sources: [{n, id, source, title, url, heading, status}], passages, method, note, ms}.
 * sources sind nur die Fundstellen, die die Antwort wirklich nennt; passages alle gelesenen (zum Nachschlagen).
 */
function answerQuestion_(c, question, opts) {
  var started = Date.now();
  opts = opts || {};
  question = String(question || '').trim().slice(0, 2000);
  var sources = (opts.sources || []).filter(function (x) { return RAG_SOURCES_.indexOf(x) >= 0; });
  if (!sources.length) sources = RAG_SOURCES_;
  var found = c.retriever.search(question, { sources: sources });
  var rr = rerank_(c, question, found.rows);
  var rows = answerRows_(rr.rows);
  var out = { question: question, found: false, answer: '', sources: [], passages: rows.map(function (r, i) { return answerSource_(r, i + 1); }),
    method: 'none', note: '', reranker: rr.used, ms: 0 };
  if (!rows.length) { out.note = 'Keine Fundstellen.'; out.ms = Date.now() - started; return out; }
  if (!c.llm.available) { out.note = 'Ohne KI gibt es nur die Fundstellen, keine ausformulierte Antwort.'; out.ms = Date.now() - started; return out; }
  var list = rows.map(function (r, i) {
    return '[' + (i + 1) + '] ' + (r.source === 'jira' ? 'Ticket ' + r.doc_id + (r.status ? ' (' + r.status + ')' : '') : 'Seite') + ' „' + r.title + '“' +
      (r.heading ? ' › ' + r.heading : '') + ':\n' + String(r.text || '').replace(/[ \t]+/g, ' ').slice(0, ANSWER_ROW_CHARS_);
  }).join('\n\n');
  try {
    var prompt = fill_(ANSWER_PROMPT_, { question: redact(question), list: redact(list) });
    var data = JSON.parse(c.llm.generate(prompt, true, { fast: true }));
    var text = String((data && data.answer) || '').trim().slice(0, ANSWER_MAX_CHARS_);
    // Nur Nummern, die es gibt. Eine Antwort ohne gültige Quelle zählt nicht als Antwort.
    var used = {};
    // Auch „[1, 3]“ zählt: jede gültige Nummer bekommt ihre eigene Klammer.
    text = text.replace(/\[(\d+(?:\s*[,;]\s*\d+)*)\]/g, function (m, list) {
      return list.split(/[,;]/).map(Number).filter(function (n) { return n >= 1 && n <= rows.length; })
        .map(function (n) { used[n] = true; return '[' + n + ']'; }).join('');
    }).replace(/[ \t]+([.,;:!?])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();
    var nums = Object.keys(used).map(Number).sort(function (a, b) { return a - b; });
    out.method = 'gemini';
    if (data && data.found !== false && text && nums.length) {
      out.found = true;
      out.answer = text;
      out.sources = nums.map(function (n) { return answerSource_(rows[n - 1], n); });
    } else {
      out.note = 'Dazu steht nichts in den gefundenen Tickets und Seiten.';
    }
  } catch (exc) {
    if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError)) throw exc;
    out.note = 'Antwort mit KI nicht möglich (' + exc.message + '); unten stehen die Fundstellen.';
  }
  out.ms = Date.now() - started;
  return out;
}

/**
 * Im Editor ausführen: stellt eine Wissensfrage und schreibt Antwort und Quellen ins Protokoll. Die Frage steht in
 * der Script Property TEST_FRAGE (leer = eine Beispielfrage).
 */
function frageTesten() {
  var c = buildContainer();
  var q = String(PropertiesService.getScriptProperties().getProperty('TEST_FRAGE') || '').trim() || 'How are public holidays handled in the order proposal?';
  var r = answerQuestion_(c, q, {});
  var lines = ['Frage: ' + r.question, r.found ? 'Antwort: ' + r.answer : 'Keine Antwort: ' + r.note];
  (r.found ? r.sources : r.passages).forEach(function (s) {
    lines.push('[' + s.n + '] ' + (s.source === 'jira' ? s.id + (s.status ? ' (' + s.status + ')' : '') + ' ' : 'Seite ') + s.title + (s.heading ? ' › ' + s.heading : ''));
  });
  lines.push(r.ms + ' ms, Reranker ' + r.reranker + (r.found && r.note ? ', ' + r.note : ''));
  c.notices.forEach(function (x) { lines.push('Hinweis: ' + x); });
  Logger.log(lines.join('\n'));
  return r;
}
