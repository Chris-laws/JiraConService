/**
 * Bestand laden: alle Tickets/Seiten mit ihren Abschnitten, für Arbeiten über den ganzen Bestand (Karten schreiben,
 * Datenanalyse, Bewertung) und als Grundlage des Index im Speicher. Die Suche selbst läuft auf dem Index (Search.gs).
 *
 * MemoryRetriever  Abschnitte direkt aus den Quellen (Testdaten, ohne Drive-Speicher), eingebettet als Dokumente
 * StoreRetriever   Abschnitte und Vektoren aus dem Drive-Speicher (Store.gs)
 */

// ---------- Bestand aus den Quellen ----------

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
      if (i.restricted) return; // Sicherheitsstufe: nie aufnehmen
      docs.push({ source: 'jira', id: i.key, title: i.summary, body: i.description, url: i.url, status: i.status,
        stream: i.stream || (i.board_scope && i.board_scope !== 'adfcr' ? i.board_scope : null), epic: i.epic, space: null, updated: i.updated });
    });
  });
  load('Confluence', function () {
    c.confluence.pages().forEach(function (p) {
      if (p.restricted) return; // Leserechte auf der Seite oder einer Elternseite: nie aufnehmen
      docs.push({ source: 'confluence', id: p.id, title: p.title, body: p.body, url: p.url, status: null, stream: null, epic: null,
        space: p.space, updated: null });
    });
  });
  return docs;
};

MemoryRetriever.prototype.build_ = function () {
  if (this.built) return this.built;
  var cfg = chunkConfig_(this.c.settings), chunks = [], docs = this.c.access.filter(this.docs_());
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
  var store = this.c.store, access = this.c.access, t0 = Date.now(), drive0 = PERF_.driveMs, meta = store.meta(), docs = [], chunks = [];
  var tTerms = 0, tVec = 0;
  RAG_SOURCES_.forEach(function (src) {
    for (var n = 0; n < STORE_SHARDS_[src]; n++) {
      var sh = store.shard(src, n);
      Object.keys(sh.docs).forEach(function (id) {
        var m = meta.docs[src][id];
        if (!m) return; // Rest eines abgebrochenen Laufs: ohne Eintrag im Verzeichnis nicht anzeigen
        if (!access.allows(src, id, m.sp)) return; // Zugriffsschutz (Access.gs)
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
