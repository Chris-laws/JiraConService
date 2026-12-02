/**
 * Retrieval: die Suche in den Abschnitten auf zwei Wegen, Stichwörter (BM25) und Bedeutung (Vektor), zusammengeführt
 * je Ticket/Seite mit gewichteter Reciprocal Rank Fusion. Gerechnet wird im Speicher des Skripts.
 *
 * MemoryRetriever  Abschnitte direkt aus den Quellen (Testdaten, ohne Drive-Speicher)
 * StoreRetriever   Abschnitte und Vektoren aus dem Drive-Speicher (Store.gs); pro Suche wird nur die Anfrage eingebettet
 */

var RAG_POOL_ = 60;              // Kandidaten (Tickets/Seiten) je Suchweg
var RAG_RERANK_ = 40;            // so viele Tickets/Seiten gehen an den Reranker (je bis zu zwei Abschnitte)
var RAG_RRF_K_ = 60;             // Konstante der Reciprocal Rank Fusion
var RAG_LEX_WEIGHT_ = 1;         // Gewicht der Stichwörter beim Zusammenführen
var RAG_VEC_WEIGHT_ = 2;         // Gewicht der Bedeutung: am echten Bestand findet sie deutlich mehr als die Stichwörter

/** Reciprocal Rank Fusion zweier Ränge (0 = nicht unter den Kandidaten dieses Suchwegs). */
function ragFuse_(lexRank, vecRank, wl, wv) {
  return (lexRank ? wl / (RAG_RRF_K_ + lexRank) : 0) + (vecRank ? wv / (RAG_RRF_K_ + vecRank) : 0);
}

// ---------- Suche im Speicher ----------

function MemoryRetriever(c) { this.c = c; this.built = null; }

MemoryRetriever.prototype.docs_ = function () {
  var c = this.c, docs = [];
  var load = function (name, fn) {
    try { fn(); } catch (exc) {
      if (!(exc instanceof SourceUnavailable)) throw exc;
      c.notices.push(name + ' ist gerade nicht erreichbar (' + exc.message + ').');
    }
  };
  load('Jira', function () {
    c.jira.dashboardIssues().forEach(function (i) {
      docs.push({ source: 'jira', id: i.key, title: i.summary, body: i.description, url: i.url, status: i.status,
        stream: i.stream || (i.board_scope && i.board_scope !== 'adfcr' ? i.board_scope : null), epic: i.epic, space: null, updated: i.updated });
    });
  });
  load('Confluence', function () {
    c.confluence.pages().forEach(function (p) {
      docs.push({ source: 'confluence', id: p.id, title: p.title, body: p.body, url: p.url, status: null, stream: null, epic: null,
        space: p.space, updated: null });
    });
  });
  return docs;
};

MemoryRetriever.prototype.build_ = function () {
  if (this.built) return this.built;
  var cfg = chunkConfig_(this.c.settings), chunks = [], docs = this.docs_();
  docs.forEach(function (d) {
    chunkDoc_(d, cfg).forEach(function (ch) {
      var terms = termsOf_(ch.embed_text);
      chunks.push({ chunk_id: d.source + ':' + d.id + '#' + ch.chunk_no, doc: d, chunk_no: ch.chunk_no, heading: ch.heading, text: ch.text,
        embed_text: ch.embed_text, terms: terms });
    });
  });
  var vecs = this.c.embedder.embed(chunks.map(function (ch) { return ch.embed_text; }));
  chunks.forEach(function (ch, n) { ch.vec = vecs[n]; });
  var total = chunks.reduce(function (a, ch) { return a + ch.terms.length; }, 0);
  this.built = { docs: docs, chunks: chunks, avgdl: chunks.length ? total / chunks.length || 1 : 1 };
  return this.built;
};

MemoryRetriever.prototype.search = function (text, opts) {
  var tAll = Date.now(), b = this.build_(), tBuilt = Date.now();
  var sources = (opts && opts.sources) || RAG_SOURCES_;
  var skip = {};
  ((opts && opts.exclude) || []).forEach(function (k) { skip[k] = true; }); // z. B. 'jira:ABC-1' (Bewertung: sich selbst nicht finden)
  var pool = b.chunks.filter(function (ch) { return sources.indexOf(ch.doc.source) >= 0 && !skip[ch.doc.source + ':' + ch.doc.id]; });
  var qTerms = distinct_(tokens(text)).slice(0, 64);
  var tq = Date.now();
  var q = pool.length ? this.c.embedder.embed([text])[0] : null;
  var tEmbed = Date.now() - tq;
  var qSet = Object.create(null);
  qTerms.forEach(function (t) { qSet[t] = true; });
  var tfs = pool.map(function (ch) {
    var tf = Object.create(null), terms = ch.terms;
    for (var i = 0; i < terms.length; i++) { var t = terms[i]; if (qSet[t]) tf[t] = (tf[t] || 0) + 1; }
    return tf;
  });
  var df = Object.create(null);
  tfs.forEach(function (tf) { Object.keys(tf).forEach(function (t) { df[t] = (df[t] || 0) + 1; }); });
  var n = pool.length, avgdl = b.avgdl;
  var scored = pool.map(function (ch, i) {
    var tf = tfs[i], lex = 0, matched = Object.keys(tf);
    matched.forEach(function (t) {
      lex += Math.log(1 + (n - df[t] + 0.5) / (df[t] + 0.5)) * tf[t] * 2.2 / (tf[t] + 1.2 * (0.25 + 0.75 * ch.terms.length / avgdl));
    });
    return { ch: ch, lex: matched.length ? lex : null, cov: qTerms.length ? matched.length / qTerms.length : 0, vec: q && ch.vec ? dot(q, ch.vec) : null };
  });
  // Je Ticket/Seite zählt der beste Abschnitt je Suchweg. Zusammengeführt wird auf dieser Ebene (nicht je Abschnitt):
  // so belegt ein langes Ticket mit vielen Abschnitten nur einen Platz unter den Kandidaten.
  var byDoc = {}, docs = [];
  scored.forEach(function (r) {
    var id = r.ch.doc.source + ':' + r.ch.doc.id, d = byDoc[id];
    if (!d) { d = byDoc[id] = { id: id, lex: null, vec: null, lexRank: 0, vecRank: 0 }; docs.push(d); }
    if (r.lex !== null && (!d.lex || r.lex > d.lex.lex || (r.lex === d.lex.lex && r.ch.chunk_id < d.lex.ch.chunk_id))) d.lex = r;
    if (r.vec !== null && (!d.vec || r.vec > d.vec.vec || (r.vec === d.vec.vec && r.ch.chunk_id < d.vec.ch.chunk_id))) d.vec = r;
  });
  ['lex', 'vec'].forEach(function (key) {
    sortBy(docs.filter(function (d) { return d[key]; }), function (d) { return [-d[key][key], d.id]; }).slice(0, RAG_POOL_)
      .forEach(function (d, i) { d[key + 'Rank'] = i + 1; });
  });
  var top = sortBy(docs.filter(function (d) { return d.lexRank || d.vecRank; }).map(function (d) {
    d.rrf = ragFuse_(d.lexRank, d.vecRank, RAG_LEX_WEIGHT_, RAG_VEC_WEIGHT_);
    return d;
  }), function (d) { return [-d.rrf, d.id]; }).slice(0, RAG_RERANK_);
  var rows = [];
  top.forEach(function (d) {
    // Bis zu zwei Abschnitte je Ticket/Seite: der nach Bedeutung beste und, wenn es ein anderer ist, der nach Stichwörtern beste.
    var first = d.vecRank ? d.vec : d.lex, second = d.vecRank && d.lexRank && d.lex !== d.vec ? d.lex : null;
    [first, second].forEach(function (r, n) {
      if (!r) return;
      var doc = r.ch.doc;
      rows.push({ chunk_id: r.ch.chunk_id, source: doc.source, doc_id: doc.id, chunk_no: r.ch.chunk_no, heading: r.ch.heading, text: r.ch.text,
        rrf: d.rrf, lead: n === 0, lex: d.lexRank ? r.lex : null, cov: d.lexRank ? r.cov : 0, vec: r.vec,
        title: doc.title, url: doc.url, status: doc.status, stream: doc.stream, epic: doc.epic, space: doc.space, updated: doc.updated });
    });
  });
  // Für die Diagnose der Bewertung: Rang jedes Tickets/jeder Seite je Suchweg über ALLE Abschnitte, nicht nur die besten 60.
  var trace = null;
  if (opts && opts.trace) {
    trace = {};
    ['lex', 'vec'].forEach(function (key) {
      var seen = {}, n = 0;
      scored.filter(function (r) { return r[key] !== null; }).sort(function (a, b) { return b[key] - a[key]; }).forEach(function (r) {
        var id = r.ch.doc.source + ':' + r.ch.doc.id;
        if (!seen[id]) { n += 1; seen[id] = { rank: n, score: r[key] }; }
      });
      trace[key] = seen;
    });
  }
  var timing = { chunks: b.chunks.length, build: tBuilt - tAll, embed: tEmbed, score: Date.now() - tBuilt - tEmbed };
  Object.keys(b.timing || {}).forEach(function (k) { if (k !== 'build') timing[k] = b.timing[k]; });
  return { rows: rows, vector: !!q, lexical: qTerms.length > 0, terms: qTerms.length, embedder: this.c.embedder.name, timing: timing, trace: trace };
};

/** Volle Texte einzelner Tickets (Vorbilder für die Formulierung). */
MemoryRetriever.prototype.issueTexts = function (keys) {
  return this.build_().docs.filter(function (d) { return d.source === 'jira' && keys.indexOf(d.id) >= 0; })
    .map(function (d) { return { id: d.id, title: d.title, body: d.body || '' }; });
};

// ---------- Suche ----------

/** Setzt vor die Überschriften-Zeilen eines Stücks wieder die Markierung der Quelle (Jira „h3. “, Confluence „## “). */
function storeMarkHeadings_(text, heads, source) {
  var lines = String(text).split('\n'), at = 0, mark = source === 'jira' ? 'h3. ' : '## ';
  heads.forEach(function (name) {
    for (var i = at; i < lines.length; i++) {
      if (lines[i] === name) { lines[i] = mark + name; at = i + 1; break; }
    }
  });
  return lines.join('\n');
}

/** Wie MemoryRetriever, nur kommen Abschnitte und Vektoren aus dem Drive-Speicher statt live aus Jira/Confluence. */
function StoreRetriever(c) { MemoryRetriever.call(this, c); }
StoreRetriever.prototype = Object.create(MemoryRetriever.prototype);
StoreRetriever.prototype.constructor = StoreRetriever;

StoreRetriever.prototype.build_ = function () {
  if (this.built) return this.built;
  var store = this.c.store, t0 = Date.now(), drive0 = PERF_.driveMs, meta = store.meta(), docs = [], chunks = [];
  var tTerms = 0, tVec = 0;
  RAG_SOURCES_.forEach(function (src) {
    for (var n = 0; n < STORE_SHARDS_[src]; n++) {
      var sh = store.shard(src, n);
      Object.keys(sh.docs).forEach(function (id) {
        var m = meta.docs[src][id];
        if (!m) return; // Rest eines abgebrochenen Laufs: ohne Eintrag im Verzeichnis nicht anzeigen
        var d = { source: src, id: id, title: m.t || '', body: '', url: m.u || '', status: m.st || null, stream: m.sr || null,
          epic: m.ep || null, space: m.sp || null, updated: m.up ? new Date(m.up) : null };
        var texts = [], lastHeading = '';
        sh.docs[id].forEach(function (row) {
          var heading = row[1] || '', text = row[2] || '';
          var embedText = (d.title + (heading ? ' › ' + heading : '') + '\n' + text).trim();
          // Text mit Überschrift wie im Original (für Datenanalyse, Vorbilder und Bewertung), Überschrift nur einmal je Abschnitt
          if (row[4] && row[4].length) {
            texts.push(storeMarkHeadings_(text, row[4], src));
          } else {
            var mark = heading && heading !== lastHeading ? (src === 'jira' ? 'h3. ' : '## ') + heading + '\n' : '';
            texts.push(mark + text);
          }
          lastHeading = heading;
          var t1 = Date.now(), terms = termsOf_(embedText), t2 = Date.now(), vec = row[3] ? unpackVector_(row[3]) : null;
          tTerms += t2 - t1; tVec += Date.now() - t2;
          chunks.push({ chunk_id: src + ':' + id + '#' + row[0], doc: d, chunk_no: row[0], heading: heading, text: text,
            embed_text: embedText, terms: terms, vec: vec });
        });
        d.body = texts.join('\n\n');
        docs.push(d);
      });
    }
  });
  // Ohne Vertex (oder wenn Vertex gerade ausfällt) passen die gespeicherten Vektoren nicht zur Anfrage: dann rechnet
  // der Offline-Embedder alle Vektoren neu (schnell, ohne Netz).
  if (chunks.length && this.c.embedder.name !== 'vertex') {
    var vecs = this.c.embedder.embed(chunks.map(function (ch) { return ch.embed_text; }));
    chunks.forEach(function (ch, i) { ch.vec = vecs[i]; });
  }
  var total = chunks.reduce(function (a, ch) { return a + ch.terms.length; }, 0);
  this.built = { docs: docs, chunks: chunks, avgdl: chunks.length ? total / chunks.length || 1 : 1,
    timing: { drive: PERF_.driveMs - drive0, files: PERF_.driveFiles, mb: Math.round(PERF_.driveBytes / 1e5) / 10, terms: tTerms, vectors: tVec, build: Date.now() - t0 } };
  return this.built;
};
