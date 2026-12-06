/**
 * Abgleich: Duplikat- und Ähnlichkeitssuche über Jira und Confluence (Hybrid-RAG mit Reranker).
 *
 * Ablauf einer Anfrage:
 *   1. Suche in den Abschnitten (Chunks) auf zwei Wegen: Stichwörter (BM25) und Bedeutung (Vektor, Vertex).
 *   2. Beide Ranglisten werden zusammengeführt (Reciprocal Rank Fusion).
 *   3. Der Reranker (Vertex Ranking API, sonst Gemini, sonst ohne) ordnet die besten Abschnitte neu.
 *   4. Abschnitte werden je Ticket/Seite zusammengefasst und eingestuft: Duplikat, ähnlich, verwandt.
 *   5. Streams und Epics kommen aus den ähnlichsten vorhandenen Tickets (Abstimmung der Nachbarn).
 *   6. „Wunsch“: zusätzlich ein Ticket-Entwurf, formuliert nach dem Vorbild ähnlicher Tickets.
 *
 * Die Bausteine liegen in eigenen Dateien: Chunking.gs (Texte zerlegen), Embedding.gs (Vektoren), Retrieval.gs
 * (Suche), Reranker.gs (neu ordnen), Llm.gs (Gemini), Eda.gs (Datenanalyse), Store.gs und Sync.gs (Speicher und
 * Abgleich), Eval.gs (Bewertung). Diese Datei setzt sie zur Anfrage zusammen.
 */

var RAG_DOCS_ = 12;              // so viele Tickets/Seiten zeigt das Ergebnis höchstens
var RAG_SOURCES_ = ['jira', 'confluence'];

// ---------- Ergebnis: je Ticket/Seite, Einstufung, Streams ----------

var SNIPPET_CHARS_ = 420;

function ragLevel_(sim, cov, rerank, th, vector, terms) {
  if (vector && sim !== null) {
    if (sim >= th.duplicate) return 'duplicate';
    if (sim >= th.similar) return 'similar';
    if (sim >= th.similar * 0.8 || cov >= 0.5 || (rerank !== null && rerank >= 0.5)) return 'related';
    return null;
  }
  if (terms >= 3 && cov >= 0.8) return 'similar';
  if (cov >= 0.4 || (rerank !== null && rerank >= 0.5)) return 'related';
  return null;
}

/**
 * Abschnitte je Ticket/Seite zusammenfassen. Reihenfolge: mit Reranker genau dessen Rangfolge; ohne zuerst nach
 * Einstufung (Duplikat, ähnlich, verwandt), darin nach der Rangfolge der Suche.
 */
function groupHits_(rows, th, found, reranked) {
  var byDoc = {}, order = [];
  rows.forEach(function (r, pos) {
    var id = r.source + ':' + r.doc_id;
    if (!byDoc[id]) {
      byDoc[id] = { id: r.doc_id, source: r.source, title: r.title, url: r.url, status: r.status || null, stream: r.stream || null,
        epic: r.epic || null, space: r.space || null, updated: r.updated || null, pos: pos, sim: null, cov: 0, rerank: null, rrf: 0,
        by_keyword: false, by_meaning: false, by_key: false, passages: [] };
      order.push(id);
    }
    var d = byDoc[id];
    if (r.vec !== null && r.vec !== undefined) { d.sim = d.sim === null ? r.vec : Math.max(d.sim, r.vec); d.by_meaning = true; }
    if (r.lex !== null && r.lex !== undefined) d.by_keyword = true;
    if (r.by_key) d.by_key = true;
    d.cov = Math.max(d.cov, r.cov || 0);
    if (r.rerank !== null && r.rerank !== undefined) d.rerank = d.rerank === null ? r.rerank : Math.max(d.rerank, r.rerank);
    d.rrf = Math.max(d.rrf, r.rrf);
    var text = String(r.text || '').replace(/\s*\n\s*/g, ' · ').trim();
    d.passages.push({ heading: r.heading || '', text: text.length > SNIPPET_CHARS_ ? text.slice(0, SNIPPET_CHARS_) + '…' : text });
  });
  var hits = [];
  order.forEach(function (id) {
    var d = byDoc[id];
    d.level = ragLevel_(d.sim, d.cov, d.rerank, th, found.vector, found.terms);
    if (!d.level && d.by_key) d.level = 'related'; // ausdrücklich genannt: immer zeigen
    if (!d.level) return;
    d.n_passages = d.passages.length;
    d.passages = d.passages.slice(0, 2);
    // Anzeige: Bedeutung (Kosinus) wenn vorhanden, sonst Anteil der gefundenen Stichwörter.
    d.score = percent(d.sim !== null ? d.sim : d.cov);
    d.sim = d.sim === null ? null : pyRound(d.sim, 4);
    d.cov = pyRound(d.cov, 2);
    d.rerank = d.rerank === null ? null : pyRound(d.rerank, 3);
    delete d.rrf; delete d.pos;
    hits.push(d);
  });
  var weight = { duplicate: 0, similar: 1, related: 2 };
  // Ausdrücklich genannte Tickets (Schlüssel in der Anfrage) stehen vorn und fallen nie aus den ersten RAG_DOCS_
  return sortBy(hits.map(function (h, n) { h.n = n; return h; }), function (h) { return [h.by_key ? 0 : 1, reranked ? 0 : weight[h.level], h.n]; })
    .slice(0, RAG_DOCS_).map(function (h) { delete h.n; return h; });
}

function topOf_(hits, level) {
  var h = hits.filter(function (x) { return x.level === level; })[0];
  return { id: h.id, title: h.title, url: h.url, source: h.source };
}

function streamName_(id) {
  var known = STREAMS.filter(function (s) { return s.id === id; })[0];
  if (known) return known.name;
  if (String(id) !== String(id).toLowerCase()) return String(id); // Name aus Jira, schon richtig geschrieben
  return String(id).replace(/(^|[\s_-])(\p{L})/gu, function (m, a, b) { return (a ? ' ' : '') + b.toUpperCase(); });
}

/** Abstimmung der ähnlichsten Tickets: Welchem Stream / Epic gehören sie? Gewicht = Ähnlichkeit. */
function neighbourVote_(hits, field) {
  var votes = {}, total = 0;
  hits.filter(function (h) { return h.source === 'jira' && h[field]; }).slice(0, 10).forEach(function (h) {
    var w = Math.max(0.05, (h.score || 0) / 100) * (h.level === 'related' ? 0.6 : 1);
    var v = votes[h[field]] = votes[h[field]] || { id: h[field], weight: 0, votes: 0, examples: [] };
    v.weight += w; v.votes += 1; total += w;
    if (v.examples.length < 3) v.examples.push(h.id);
  });
  return sortBy(Object.keys(votes).map(function (k) { return votes[k]; }), function (v) { return [-v.weight, v.id]; }).slice(0, 4)
    .map(function (v) { return { id: v.id, name: field === 'stream' ? streamName_(v.id) : v.id, share: pyRound(100 * v.weight / total), votes: v.votes, examples: v.examples }; });
}

/** Ohne passende Nachbarn: Einschätzung aus den Stream-Beschreibungen (Konfiguration). */
function profileStreams_(c, text) {
  try {
    return c.classifier.classify(text).suggestions.filter(function (x) { return x.confidence >= 0.15; }).slice(0, 3).map(function (x) {
      return { id: x.stream.id, name: x.stream.name, share: pyRound(100 * x.confidence), votes: 0, examples: [], keywords: x.matched_keywords };
    });
  } catch (exc) {
    if (!(exc instanceof LlmUnavailable)) throw exc;
    return [];
  }
}

/** Wie schreiben ähnliche Tickets? Vorbilder mit ihren Abschnitten, häufige Abschnitte, Beispieltext für die KI. */
function writingGuide_(c, hits) {
  var top = hits.filter(function (h) { return h.source === 'jira'; }).slice(0, 3);
  if (!top.length) return { examples: [], sections: [], models: '' };
  var texts = {};
  try {
    c.retriever.issueTexts(top.map(function (h) { return h.id; })).forEach(function (d) { texts[d.id] = d; });
  } catch (exc) {
    if (!(exc instanceof SourceUnavailable)) throw exc;
  }
  var count = {}, order = [];
  var examples = top.map(function (h) {
    var body = texts[h.id] ? texts[h.id].body : '';
    var names = distinct_(sections_(body, 'jira').map(function (s) { return s.name; }).filter(String)).slice(0, 8);
    names.forEach(function (n) { if (!count[n]) { count[n] = 0; order.push(n); } count[n] += 1; });
    return { id: h.id, title: h.title, url: h.url, sections: names, chars: body.length };
  });
  var models = top.filter(function (h) { return texts[h.id] && texts[h.id].body; }).slice(0, 2).map(function (h) {
    return 'Titel: ' + h.title + '\n' + texts[h.id].body.slice(0, 900);
  }).join('\n---\n');
  return { examples: examples, models: models,
    sections: sortBy(order.map(function (n) { return { name: n, n: count[n] }; }), function (x) { return -x.n; }).filter(function (x) { return x.n >= 2; }) };
}

/**
 * Der ganze Abgleich. modus: 'pruefen' (gibt es das schon?) oder 'wunsch' (zusätzlich Stream und Ticket-Entwurf).
 */
function ragAnalyse_(c, text, modus, opts) {
  var started = Date.now();
  opts = opts || {};
  text = String(text || '').trim().slice(0, 6000);
  var sources = (opts.sources || []).filter(function (x) { return RAG_SOURCES_.indexOf(x) >= 0; });
  if (!sources.length) sources = RAG_SOURCES_;
  var found = c.retriever.search(text, { sources: sources });
  found.rows = c.access.filter(found.rows); // zweite Sicherung: die Suche prüft schon, hier noch einmal vor jeder Ausgabe
  var tRank = Date.now();
  var rr = rerank_(c, text, found.rows);
  var timing = found.timing || {};
  timing.rerank = Date.now() - tRank;
  var th = thresholdsFor(found.vector ? found.embedder : 'default');
  var hits = groupHits_(rr.rows, th, found, rr.used !== 'none');
  var n = function (level) { return hits.filter(function (h) { return h.level === level; }).length; };
  var level = n('duplicate') ? 'duplicate' : n('similar') ? 'similar' : 'new';
  var streams = neighbourVote_(hits, 'stream'), basis = 'tickets';
  if (!streams.length) { streams = profileStreams_(c, text); basis = streams.length ? 'profile' : 'none'; }
  var out = {
    query: text, modus: modus, sources: sources,
    search: { lexical: found.lexical, vector: found.vector, reranker: rr.used, note: rr.note, passages: found.rows.length, ms: 0,
      scale: found.vector ? { similar: percent(th.similar), duplicate: percent(th.duplicate) } : null },
    verdict: { level: level, duplicates: n('duplicate'), similar: n('similar'), related: n('related'),
      top: level !== 'new' ? topOf_(hits, level) : null },
    hits: hits, streams: streams, stream_basis: basis, epics: neighbourVote_(hits, 'epic'), draft: null, guide: null,
    points: wishPoints_(c, text, rr.rows, hits)
  };
  if (modus === 'wunsch') {
    var guide = writingGuide_(c, hits);
    var country = SETTINGS.countries.indexOf(opts.country) >= 0 ? opts.country : SETTINGS.countries[0];
    // Der Entwurf beschreibt nur, was es noch nicht (ganz) gibt. Gibt es alles schon, bleibt der ganze Wunsch die Grundlage.
    var fresh = out.points.items.filter(function (it) { return it.status !== 'exists'; });
    var onlyNew = fresh.length > 0 && fresh.length < out.points.items.length;
    // Antworten auf die Rückfragen ergänzen den Text des Entwurfs; Suche und Punkte bleiben beim ursprünglichen Anliegen.
    var base = onlyNew ? fresh.map(function (it) { return it.text.replace(/[.!?]*$/, '.'); }).join(' ') : text;
    var extra = String(opts.details || '').trim().slice(0, 2000);
    var draft = c.ticketWriter.draft(extra ? base.replace(/[.!?]*$/, '.') + ' ' + extra : base, country, guide.models);
    out.guide = { examples: guide.examples, sections: guide.sections };
    out.draft = { title: draft.title, source: draft.source, notice: draft.notice || '', open_questions: draft.open_questions, country: country,
      scope: { only_new: onlyNew, fresh: fresh.length, known: out.points.items.length - fresh.length },
      markup: toJiraMarkup(draft, streams.length ? streams[0].name : '', out.epics.length ? out.epics[0].id : '') + scopeMarkup_(out.points) };
  }
  out.search.ms = Date.now() - started;
  timing.rest = Math.max(0, out.search.ms - (timing.build || 0) - (timing.embed || 0) - (timing.score || 0) - timing.rerank);
  out.search.timing = timing;
  return out;
}

// ---------- Was ist wirklich neu? Wunsch in Punkte zerlegen und jeden Punkt einzeln prüfen ----------

var POINTS_MAX_ = 6;            // so viele Punkte je Wunsch höchstens
var POINTS_LLM_ROWS_ = 15;      // so viele Abschnitte sieht Gemini beim Prüfen
var POINT_QUOTE_CHARS_ = 220;   // Länge des belegenden Satzes
var POINT_CUT_ = /(?:[.!?;]+(?=\s|$)\s*|\n+|:\s+|,?\s+(?:außerdem|zusätzlich|sowie|ferner|darüber hinaus)\s+)/i;
var POINT_TAIL_ = /^(?:damit|weil|denn|sodass|so dass|um)\b/i;
var POINT_STATUS_ = { vorhanden: 'exists', teilweise: 'partial', neu: 'new' };

var POINTS_PROMPT_ = 'Zerlege den Wunsch in seine einzelnen fachlichen Punkte (höchstens ' + POINTS_MAX_ + '). Jeder Punkt ist ein kurzer Satz ' +
  'in den Worten des Wunsches. Eine Begründung („damit …“) gehört zum Punkt davor und ist kein eigener Punkt.\n' +
  'Prüfe dann für jeden Punkt, ob einer der nummerierten Abschnitte ihn schon beschreibt: "vorhanden" = ein Abschnitt beschreibt genau das, ' +
  '"teilweise" = ein Abschnitt deckt nur einen Teil ab, "neu" = kein Abschnitt passt. Erfinde nichts.\n' +
  'Bei "vorhanden" und "teilweise": Nummer des Abschnitts in "source" und den passenden Satz wörtlich aus dem Abschnitt in "quote" (höchstens 200 Zeichen).\n' +
  'Antworte nur mit JSON: {"points": [{"text": "…", "status": "neu", "source": null, "quote": ""}]}\n' +
  'Wunsch:\n"""{text}"""\nAbschnitte:\n{list}';

function cleanPoint_(s) {
  s = String(s || '').replace(/^\s*(?:[-*•–]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim().replace(/[,;:]+$/, '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

/** Ohne KI: an Satzenden, Zeilen, Doppelpunkten und Wörtern wie „außerdem“ trennen; Begründungen und Bruchstücke anhängen. */
var POINT_ABBR_ = /\b(?:[a-z]\.\s?[a-z]\.|(?:bzw|ca|ggf|inkl|evtl|usw|etc|nr|vgl|max|min|bspw|zzgl)\.)/gi;

function splitPoints_(text) {
  var out = [];
  // Abkürzungen (z. B., bzw., ca.) sind kein Satzende: Punkte vorübergehend ersetzen.
  var masked = String(text || '').replace(POINT_ABBR_, function (m) { return m.replace(/\./g, '\u2024'); });
  masked.split(POINT_CUT_).map(function (s) { return cleanPoint_(s.replace(/\u2024/g, '.')); }).filter(String).forEach(function (part) {
    var short = distinct_(tokens(part)).length < 2;
    if (out.length && (short || POINT_TAIL_.test(part))) out[out.length - 1] += (POINT_TAIL_.test(part) ? ', ' + part.charAt(0).toLowerCase() + part.slice(1) : ' ' + part);
    else out.push(part);
  });
  // Ein zu kurzer erster Teil (z. B. eine Überschrift vor dem Doppelpunkt) bleibt nur stehen, wenn er allein steht.
  if (out.length > 1 && distinct_(tokens(out[0])).length < 2) out.splice(0, 2, out[0] + ': ' + out[1]);
  return out.slice(0, POINTS_MAX_).map(function (p) { return p.length > 300 ? p.slice(0, 299) + '…' : p; });
}

function rowText_(r) { return [r.title, r.heading, r.text].filter(Boolean).join(' · '); }

/** Der Satz eines Abschnitts, der am meisten Wörter des Punkts enthält (Beleg). */
function quoteFor_(point, row) {
  var want = tokenSet(point), best = '', bestN = 0;
  String(row.text || '').split(/(?<=[.!?])\s+|\s*\n\s*/).forEach(function (s) {
    var n = countIntersection(want, tokenSet(s));
    if (n > bestN) { best = s.trim(); bestN = n; }
  });
  if (!best) return '';
  return best.length > POINT_QUOTE_CHARS_ ? best.slice(0, POINT_QUOTE_CHARS_ - 1) + '…' : best;
}

function pointRef_(row, quote) {
  return { id: row.doc_id, source: row.source, title: row.title || row.doc_id, url: row.url || '', heading: row.heading || '', quote: quote || '' };
}

/** Ohne KI: je Punkt der beste Abschnitt nach Bedeutung (Embedder) und Anteil der gefundenen Wörter. */
function matchPointsOffline_(c, points, rows) {
  var pool = rows.slice(0, RAG_RERANK_);
  var vecs = null, th = thresholdsFor('default');
  if (pool.length) {
    try {
      vecs = c.embedder.embed(points.concat(pool.map(rowText_)));
      th = thresholdsFor(c.embedder.name);
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable)) throw exc;
      vecs = null;
    }
  }
  var sets = pool.map(function (r) { return tokenSet(rowText_(r)); });
  return points.map(function (p, i) {
    var want = distinct_(tokens(p)), best = null;
    pool.forEach(function (r, k) {
      var cov = want.length ? want.filter(function (t) { return sets[k][t]; }).length / want.length : 0;
      var sim = vecs ? dot(vecs[i], vecs[points.length + k]) : null;
      var score = (sim === null ? 0 : sim / th.similar) + cov;
      if (!best || score > best.score) best = { row: r, cov: cov, sim: sim, score: score };
    });
    // Streng: lieber „neu“ als ein schwacher Beleg. Bedeutung allein reicht nicht, es müssen auch Wörter des Punkts vorkommen.
    var status = 'new';
    if (best) {
      var sim = best.sim === null ? -1 : best.sim, cov = best.cov, mid = (th.similar + th.duplicate) / 2;
      if ((sim >= th.duplicate && cov >= 0.4) || (sim >= mid && cov >= 0.5) || (want.length >= 3 && cov >= 0.75)) status = 'exists';
      else if ((sim >= mid && cov >= 0.3) || (sim >= th.similar && cov >= 0.5) || cov >= 0.5) status = 'partial';
    }
    return { text: p, status: status, ref: status === 'new' ? null : pointRef_(best.row, quoteFor_(p, best.row)) };
  });
}

/** Mit KI: Gemini zerlegt und prüft in einem Aufruf. Zitate, die nicht wörtlich im Abschnitt stehen, fallen weg. */
function matchPointsLlm_(c, text, rows) {
  var top = rows.slice(0, POINTS_LLM_ROWS_);
  var list = top.map(function (r, n) {
    return '[' + (n + 1) + '] ' + r.title + (r.heading ? ' › ' + r.heading : '') + ': ' + String(r.text || '').replace(/\s+/g, ' ').slice(0, 500);
  }).join('\n');
  var prompt = fill_(POINTS_PROMPT_, { text: redact(text).slice(0, 3000), list: redact(list || '(keine)') });
  var data = JSON.parse(c.llm.generate(prompt, true, { fast: true })); // ohne Nachdenken: sonst wartet jede Anfrage rund 14 Sekunden darauf
  if (!data || !Array.isArray(data.points)) throw new TypeError('KI-Antwort ohne Punkte');
  var flat = function (s) { return String(s || '').replace(/\s+/g, ' ').trim(); };
  var items = data.points.slice(0, POINTS_MAX_).map(function (p) {
    var pt = cleanPoint_(p && p.text).slice(0, 300);
    if (!pt) return null;
    var status = POINT_STATUS_[String(p.status || '').toLowerCase()] || 'new';
    var row = top[Number(p.source) - 1];
    if (status !== 'new' && !row) status = 'new';
    if (status === 'new') return { text: pt, status: 'new', ref: null };
    var quote = flat(p.quote).slice(0, POINT_QUOTE_CHARS_);
    if (!quote || flat(row.text).indexOf(quote.replace(/…$/, '')) < 0) quote = quoteFor_(pt, row);
    return { text: pt, status: status, ref: pointRef_(row, quote) };
  }).filter(Boolean);
  if (!items.length) throw new TypeError('KI-Antwort ohne Punkte');
  return items;
}

/**
 * Was ist wirklich neu? Liefert {method, items: [{text, status: exists|partial|new, ref, hit}], counts, note}.
 * ref.hit ist die Nummer in hits (für den Sprung zur Quelle) oder -1.
 */
function wishPoints_(c, text, rows, hits) {
  var method = 'offline', note = '', items = null;
  if (c.llm.available && rows.length) {
    try {
      items = matchPointsLlm_(c, text, rows);
      method = 'gemini';
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError)) throw exc;
      note = 'Zerlegen mit KI nicht möglich (' + exc.message + '); die Punkte wurden ohne KI bestimmt.';
    }
  }
  if (!items) items = matchPointsOffline_(c, splitPoints_(text), rows);
  var counts = { exists: 0, partial: 0, 'new': 0 };
  items.forEach(function (it) {
    counts[it.status] += 1;
    if (it.ref) {
      it.ref.hit = -1;
      hits.forEach(function (h, i) { if (it.ref.hit < 0 && h.id === it.ref.id && h.source === it.ref.source) it.ref.hit = i; });
    }
  });
  return { method: method, items: items, counts: counts, note: note };
}

/** Abgrenzung für den Ticket-Entwurf: was es schon gibt, mit Verweis. */
function scopeMarkup_(points) {
  var known = points.items.filter(function (it) { return it.ref; });
  if (!known.length) return '';
  return '\n\nh3. Abgrenzung (gibt es schon)\n' + known.map(function (it) {
    var link = it.ref.url ? '[' + it.ref.id + '|' + it.ref.url + ']' : it.ref.id;
    return '* ' + it.text + ': ' + (it.status === 'exists' ? 'vorhanden in ' : 'teilweise in ') + link + ' (' + it.ref.title + ')';
  }).join('\n');
}

/** Im Editor ausführen: eine Probesuche; zeigt, ob Stichwörter, Vektoren und Reranker arbeiten. */
function sucheTesten() {
  var c = buildContainer();
  var r = ragAnalyse_(c, 'Bestellvorschlag soll Feiertage je Land berücksichtigen', 'pruefen', {});
  var lines = ['Suche: Stichwörter ' + (r.search.lexical ? 'ja' : 'nein') + ', Vektoren ' + (r.search.vector ? 'ja' : 'nein') +
    ', Reranker ' + r.search.reranker + (r.search.note ? ' (' + r.search.note + ')' : '') + ', ' + r.search.passages + ' Abschnitte, ' + r.search.ms + ' ms'];
  var t = r.search.timing || {};
  if (t.chunks !== undefined) {
    lines.push('Zeiten in ms: Speicher laden ' + (t.drive || 0) + ' (' + (t.files || 0) + ' Dateien, ' + (t.mb || 0) + ' MB), Stichwörter vorbereiten ' + (t.terms || 0) +
      ', Vektoren lesen ' + (t.vectors || 0) + ', Anfrage einbetten ' + (t.embed || 0) + ', vergleichen ' + (t.score || 0) + ', Reranker ' + (t.rerank || 0) +
      ', Rest ' + (t.rest || 0) + '; ' + t.chunks + ' Abschnitte im Speicher');
  }
  r.hits.forEach(function (h) { lines.push(h.level + ' ' + h.score + ' %  ' + h.id + '  ' + h.title); });
  c.notices.forEach(function (x) { lines.push('Hinweis: ' + x); });
  Logger.log(lines.join('\n'));
  return lines;
}
