/**
 * Speicher im Google Drive (Skripteigenschaft STORE_FOLDER_ID): der Vektorspeicher, wenn kein BigQuery da ist.
 *
 * Warum: Pro Suche alles live aus Jira und Confluence zu holen und einzubetten dauert zu lange, und Confluence ist
 * von Google aus nur über das API-Portal erreichbar. Ein Abgleich (Zeitauslöser alle 15 Minuten) holt nur Neues und
 * Geändertes, zerlegt es in Abschnitte (Rag.gs), bettet sie mit Vertex ein und legt alles als JSON-Dateien in einen
 * EIGENEN Drive-Ordner. Die Suche lädt diese Dateien und rechnet Stichwörter (BM25) und Vektoren im Speicher, genau
 * wie MemoryRetriever; pro Suche wird nur die Anfrage eingebettet.
 *
 * Dateien im Ordner (nur diese Namen darf die App schreiben, siehe assertStoreFile_):
 *   reqalign-store.json                 Verzeichnis: je Ticket/Seite Titel, Link, Status, Fingerabdruck; Stand des Abgleichs
 *   reqalign-chunks-<quelle>-<n>.json   Abschnitte mit Vektor (8 Bit, Base64), nach Ticket/Seite auf Teile verteilt
 *   reqalign-pending-<quelle>-<n>.json  Texte, die noch eingebettet werden müssen (nächster Lauf), auf Teile verteilt
 *   reqalign-pending.json               ältere Fassung der Warteliste (wird beim nächsten Lauf geleert)
 *
 * Größe: Vektoren mit 256 statt 768 Werten (Vertex outputDimensionality) und 8 Bit je Wert. 10.000 Abschnitte
 * brauchen so rund 15 MB, verteilt auf 12 Dateien. Geschrieben werden je Lauf nur die Teile, die sich ändern.
 *
 * Sicherheit: Jira und Confluence bleiben nur lesend (assertReadOnly_). Geschrieben wird nur in die eigenen Dateien
 * im Ordner STORE_FOLDER_ID, nie in andere Dateien oder Ordner.
 */

var STORE_DIMS_ = 256;                           // Vektorlänge im Speicher (Vertex kürzt und normiert)
var STORE_SHARDS_ = { jira: 4, confluence: 8 };  // so viele Teildateien je Quelle
var STORE_EMBED_PER_RUN_ = 2500;                 // höchstens so viele neue Vektoren je Lauf (6-Minuten-Grenze)
var STORE_RUN_SECONDS_ = 270;                    // danach nichts Neues mehr anfangen, Rest im nächsten Lauf
var STORE_FULL_EVERY_HOURS_ = 20;                // spätestens so oft ein Vollabgleich (entfernt Gelöschtes)
var STORE_OVERLAP_MINUTES_ = 10;                 // Überlappung beim Teilabgleich von Jira
var STORE_FILE_MAX_ = 9500000;                   // Drive setContent schafft höchstens 10 MB je Datei
var STORE_PENDING_SHARDS_ = { jira: 4, confluence: 16 }; // Warteliste: beim ersten Lauf liegen hier alle Texte
var STORE_FILE_ = /^reqalign-(store|pending|eval|(chunks|pending)-(jira|confluence)-\d{1,2})\.json$/;
var STORE_META_ = 'reqalign-store.json';
var STORE_PENDING_ = 'reqalign-pending.json';

/** Wirft WriteDisabled bei jedem Dateinamen, der nicht zum eigenen Speicher gehört. */
function assertStoreFile_(name) {
  if (!STORE_FILE_.test(String(name))) throw new WriteDisabled('Speicher-Sperre: ' + name + ' gehört nicht zum Speicher der App');
}

function storeShardName_(source, n) { return 'reqalign-chunks-' + source + '-' + n + '.json'; }

/** Fester Teil je Ticket/Seite: dieselbe Kennung landet immer in derselben Datei. */
function storeShardOf_(source, id) { return storeHash_(id) % STORE_SHARDS_[source]; }
function storeHash_(id) {
  var h = 0, s = String(id);
  for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1000003;
  return h;
}

// ---------- Dateien ----------

function DriveStore(folderId) {
  if (!/^[\w-]{10,}$/.test(String(folderId || ''))) throw new ConfigError('STORE_FOLDER_ID fehlt oder ist ungültig (ID aus der Ordner-Adresse in Drive)');
  this.folderId = folderId;
  this.files = {};
  this.data = {};
  this.dirty = {};
}
DriveStore.prototype.folder_ = function () {
  if (!this.folder) {
    try { this.folder = DriveApp.getFolderById(this.folderId); } catch (exc) {
      throw new SourceUnavailable('Speicher-Ordner nicht erreichbar (STORE_FOLDER_ID prüfen): ' + safeFetchMessage_(exc));
    }
  }
  return this.folder;
};
DriveStore.prototype.file_ = function (name) {
  if (!(name in this.files)) {
    var it = this.folder_().getFilesByName(name);
    this.files[name] = it.hasNext() ? it.next() : null;
  }
  return this.files[name];
};
DriveStore.prototype.read_ = function (name) {
  assertStoreFile_(name);
  if (!(name in this.data)) {
    var f = this.file_(name), value = null;
    if (f) {
      try { value = JSON.parse(f.getBlob().getDataAsString('UTF-8')); } catch (e) {
        throw new SourceUnavailable('Speicherdatei ' + name + ' ist nicht lesbar. Im Editor abgleichVoll ausführen.');
      }
    }
    this.data[name] = value;
  }
  return this.data[name];
};
DriveStore.prototype.write_ = function (name, value) {
  assertStoreFile_(name);
  this.data[name] = value;
  this.dirty[name] = true;
};
/** Schreibt alle geänderten Dateien. Erst die Abschnitte, zuletzt das Verzeichnis: bricht etwas ab, fehlt höchstens ein Fingerabdruck. */
DriveStore.prototype.save = function () {
  var self = this;
  this.flushPending_();
  var names = Object.keys(this.dirty).sort(function (a, b) { return (a === STORE_META_) - (b === STORE_META_); });
  names.forEach(function (name) {
    assertStoreFile_(name);
    var text = JSON.stringify(self.data[name]);
    if (text.length > STORE_FILE_MAX_) throw new SourceUnavailable('Speicherdatei ' + name + ' wird zu groß (' + Math.round(text.length / 1e6) + ' MB)');
    var f = self.file_(name);
    if (f) f.setContent(text);
    else self.files[name] = self.folder_().createFile(name, text, 'application/json');
    delete self.dirty[name];
  });
};

DriveStore.prototype.meta = function () {
  var m = this.read_(STORE_META_);
  if (!m || !m.docs) {
    m = { v: 1, state: {}, docs: { jira: {}, confluence: {} } };
    this.data[STORE_META_] = m;
  }
  RAG_SOURCES_.forEach(function (src) { if (!m.docs[src]) m.docs[src] = {}; });
  return m;
};
DriveStore.prototype.touchMeta = function () { this.write_(STORE_META_, this.meta()); };

function storePendingName_(source, n) { return 'reqalign-pending-' + source + '-' + n + '.json'; }

/**
 * Warteliste als eine Sicht {docs: {jira: {k: doc}, confluence: {…}}}. Liegt auf mehrere Dateien verteilt, weil beim
 * ersten Lauf alle Texte darin stehen und eine Datei höchstens 10 MB haben darf. Liest auch die alte Einzeldatei.
 */
DriveStore.prototype.pending = function () {
  if (this.pendView) return this.pendView;
  var self = this, view = { v: 2, docs: {} };
  this.pendText = {};
  RAG_SOURCES_.forEach(function (src) {
    view.docs[src] = {};
    for (var n = 0; n < STORE_PENDING_SHARDS_[src]; n++) {
      var name = storePendingName_(src, n), part = self.read_(name);
      self.pendText[name] = part ? JSON.stringify(part) : null;
      if (part && part.docs) Object.keys(part.docs).forEach(function (k) { view.docs[src][k] = part.docs[k]; });
    }
  });
  var legacy = this.read_(STORE_PENDING_);
  if (legacy && legacy.docs) {
    RAG_SOURCES_.forEach(function (src) {
      Object.keys(legacy.docs[src] || {}).forEach(function (k) { if (!view.docs[src][k]) view.docs[src][k] = legacy.docs[src][k]; });
    });
    this.legacyPending = Object.keys(legacy.docs).some(function (src) { return Object.keys(legacy.docs[src] || {}).length; });
  }
  this.pendView = view;
  return view;
};
DriveStore.prototype.touchPending = function () { this.pending(); this.pendDirty = true; };
/** Verteilt die Warteliste auf ihre Dateien; geschrieben wird nur, was sich geändert hat. */
DriveStore.prototype.flushPending_ = function () {
  if (!this.pendDirty) return;
  var self = this, view = this.pending();
  RAG_SOURCES_.forEach(function (src) {
    var parts = [];
    for (var n = 0; n < STORE_PENDING_SHARDS_[src]; n++) parts.push({ v: 2, docs: {} });
    Object.keys(view.docs[src]).forEach(function (k) {
      parts[storeHash_(k) % STORE_PENDING_SHARDS_[src]].docs[k] = view.docs[src][k];
    });
    parts.forEach(function (part, n) {
      var name = storePendingName_(src, n), text = JSON.stringify(part), had = self.pendText[name];
      var empty = !Object.keys(part.docs).length;
      if (text === had || (empty && had === null)) return;
      self.write_(name, part);
      self.pendText[name] = text;
    });
  });
  if (this.legacyPending) { this.write_(STORE_PENDING_, { v: 1, docs: { jira: {}, confluence: {} } }); this.legacyPending = false; }
  this.pendDirty = false;
};

DriveStore.prototype.shard = function (source, n) {
  var name = storeShardName_(source, n);
  var s = this.read_(name);
  if (!s || !s.docs) { s = { v: 1, docs: {} }; this.data[name] = s; }
  return s;
};
/** Abschnitte eines Tickets/einer Seite ersetzen. rows: [[chunk_no, heading, text, vektor]] */
DriveStore.prototype.putChunks = function (source, id, rows) {
  var n = storeShardOf_(source, id);
  this.shard(source, n).docs[id] = rows;
  this.write_(storeShardName_(source, n), this.shard(source, n));
};
/** Tickets/Seiten ganz entfernen (gelöscht oder verschoben). */
DriveStore.prototype.drop = function (source, ids) {
  var self = this, meta = this.meta(), pend = this.pending();
  ids.forEach(function (id) {
    var n = storeShardOf_(source, id), sh = self.shard(source, n);
    if (sh.docs[id]) { delete sh.docs[id]; self.write_(storeShardName_(source, n), sh); }
    delete meta.docs[source][id];
    if (pend.docs[source][id]) { delete pend.docs[source][id]; self.touchPending(); }
  });
  if (ids.length) this.touchMeta();
};

// ---------- Suche ----------

/** Wie MemoryRetriever, nur kommen Abschnitte und Vektoren aus dem Drive-Speicher statt live aus Jira/Confluence. */
function StoreRetriever(c) { MemoryRetriever.call(this, c); }
StoreRetriever.prototype = Object.create(MemoryRetriever.prototype);
StoreRetriever.prototype.constructor = StoreRetriever;

StoreRetriever.prototype.build_ = function () {
  if (this.built) return this.built;
  var store = this.c.store, meta = store.meta(), docs = [], chunks = [];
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
          var mark = heading && heading !== lastHeading ? (src === 'jira' ? 'h2. ' : '# ') + heading + '\n' : '';
          lastHeading = heading;
          texts.push(mark + text);
          chunks.push({ chunk_id: src + ':' + id + '#' + row[0], doc: d, chunk_no: row[0], heading: heading, text: text,
            embed_text: embedText, terms: termsOf_(embedText), vec: row[3] ? unpackVector_(row[3]) : null });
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
  this.built = { docs: docs, chunks: chunks, avgdl: chunks.length ? total / chunks.length || 1 : 1 };
  return this.built;
};

/** Confluence-Seiten aus dem Speicher (für Seiten, die ganze Texte brauchen, z. B. die Datenanalyse). */
function StoreConfluence(store) { this.store = store; }
StoreConfluence.prototype.pages = function () {
  var store = this.store, meta = store.meta(), out = [];
  for (var n = 0; n < STORE_SHARDS_.confluence; n++) {
    var sh = store.shard('confluence', n);
    Object.keys(sh.docs).forEach(function (id) {
      var m = meta.docs.confluence[id];
      if (!m) return;
      out.push({ id: id, title: m.t || '', body: sh.docs[id].map(function (r) { return r[2] || ''; }).join('\n\n'), space: m.sp || '', url: m.u || '' });
    });
  }
  return sortBy(out, function (p) { return p.title; });
};

// ---------- Abgleich ----------

function storeMarker_(s) { return chunkMarker_(s) + '|' + (s.embeddings === 'vertex' ? STORE_DIMS_ : 0); }

/** Nur Vertex (die Vektoren müssen zur Suche passen); ohne Vertex wird ohne Vektoren gespeichert. */
function storeSyncEmbedder_(c) {
  var s = c.settings;
  if (s.embeddings !== 'vertex') return null;
  var e = new VertexEmbedder(s.vertexProjectId, s.vertexLocation, s.vertexEmbeddingModel, STORE_DIMS_);
  e.batch = 12; // lange Texte: so bleibt jedes Paket unter der Token-Grenze je Anfrage
  return e;
}

/**
 * Nimmt Tickets/Seiten auf: Verzeichnis immer aktualisieren (Status, Titel …), neu zerlegen und einbetten nur, was
 * neu oder geändert ist (Fingerabdruck) oder mit einer anderen Einstellung zerlegt wurde. Was in diesem Lauf nicht
 * mehr drankommt, wartet in reqalign-pending.json auf den nächsten Lauf.
 * docs: [{k, title, body, url, status, stream, epic, space, updated}]
 */
function storeUpsert_(store, source, docs, s, embedder, report) {
  var meta = store.meta(), pend = store.pending(), marker = storeMarker_(s), known = meta.docs[source], todo = [], seen = {};
  docs.forEach(function (d) {
    var h = textHash_(d.title + '. ' + d.body), e = known[d.k] || {};
    var fresh = e.h === h && e.m === marker;
    known[d.k] = { t: d.title || '', u: d.url || '', st: d.status || null, sr: d.stream || null, ep: d.epic || null,
      sp: d.space || null, up: d.updated ? new Date(d.updated).toISOString() : null, h: fresh ? h : null, m: fresh ? marker : null };
    // Zusatzangaben nur, wenn vorhanden (Verzeichnis klein halten): Duplikat-/andere Links, Seitenpfad, Labels, genannte Tickets
    [['dl', d.dups], ['rl', d.rel], ['pa', d.path], ['lb', d.labels], ['jk', d.jira_keys]].forEach(function (x) {
      if (x[1] && x[1].length) known[d.k][x[0]] = x[1];
    });
    if (!fresh) { todo.push({ k: d.k, title: d.title || '', body: d.body || '', h: h }); seen[d.k] = true; }
    else if (pend.docs[source][d.k]) { delete pend.docs[source][d.k]; store.touchPending(); }
  });
  // Reste aus früheren Läufen
  Object.keys(pend.docs[source]).forEach(function (k) {
    if (seen[k]) return;
    if (known[k] && !known[k].h) todo.push(pend.docs[source][k]);
    else { delete pend.docs[source][k]; store.touchPending(); } // erledigt oder nicht mehr vorhanden
  });
  store.touchMeta();
  if (!todo.length) return;
  var done = storeChunks_(store, source, todo, s, embedder, report);
  todo.forEach(function (d) {
    if (done[d.k]) { delete pend.docs[source][d.k]; return; }
    pend.docs[source][d.k] = d;
    report.pending = true;
  });
  store.touchPending();
}

/** Zerlegen, einbetten, ablegen. Liefert {k: true} für alles, was fertig ist. */
function storeChunks_(store, source, list, s, embedder, report) {
  var cfg = chunkConfig_(s), meta = store.meta(), marker = storeMarker_(s), taken = [], texts = [];
  for (var i = 0; i < list.length; i++) {
    if (Date.now() > report.deadline) { report.notes.push('Zeit knapp, Rest im nächsten Lauf'); break; }
    var chunks = chunkDoc_({ source: source, title: list[i].title, body: list[i].body }, cfg);
    if (embedder && chunks.length > report.embedBudget) break;
    if (embedder) report.embedBudget -= chunks.length;
    taken.push({ d: list[i], chunks: chunks });
    chunks.forEach(function (ch) { texts.push(ch.embed_text.slice(0, BQ_EMBED_CHARS_)); });
  }
  var vecs = null;
  if (embedder && texts.length) {
    try {
      vecs = embedder.embed(texts);
      report.embedded += texts.length;
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable)) throw exc;
      report.notes.push('Vektoren fehlen (' + exc.message + '), nächster Lauf versucht es wieder');
      return {};
    }
  }
  var n = 0, done = {};
  taken.forEach(function (t) {
    store.putChunks(source, t.d.k, t.chunks.map(function (ch) {
      var v = vecs ? packVector_(vecs[n]) : '';
      n += 1;
      return [ch.chunk_no, ch.heading || '', ch.text, v];
    }));
    if (meta.docs[source][t.d.k]) { meta.docs[source][t.d.k].h = t.d.h; meta.docs[source][t.d.k].m = marker; }
    done[t.d.k] = true;
  });
  store.touchMeta();
  return done;
}

/** Was die Quelle nicht mehr liefert (gelöscht, verschoben), fliegt raus. Nur beim Vollabgleich. */
function storePrune_(store, source, keys) {
  var keep = {};
  keys.forEach(function (k) { keep[k] = true; });
  var gone = Object.keys(store.meta().docs[source]).filter(function (k) { return !keep[k]; });
  for (var n = 0; n < STORE_SHARDS_[source]; n++) {
    Object.keys(store.shard(source, n).docs).forEach(function (k) { if (!keep[k] && gone.indexOf(k) < 0) gone.push(k); });
  }
  store.drop(source, gone);
  return gone.length;
}

function storeSyncJira_(c, store, prev, full, runAt, report) {
  var reader = new JiraRestReader(c.settings);
  if (!full && prev.mark) reader.since = Math.ceil((runAt - new Date(prev.mark)) / 60000) + STORE_OVERLAP_MINUTES_;
  var rows = jiraSyncRows_(reader);
  storeUpsert_(store, 'jira', rows.map(function (i) {
    return { k: i.key, title: i.summary, body: i.description, url: i.url, status: i.status,
      stream: i.stream || (i.board_scope && i.board_scope !== 'adfcr' ? i.board_scope : null), epic: i.epic, updated: i.updated,
      dups: i.dups, rel: i.rel };
  }), c.settings, storeSyncEmbedder_(c), report);
  var gone = full ? storePrune_(store, 'jira', rows.map(function (r) { return r.key; })) : 0;
  report.jira = rows.length;
  return { mark: runAt, last_run: runAt, last_full: full ? runAt : prev.last_full, ok: true,
    note: (full ? 'Vollabgleich' : 'Teilabgleich') + ': ' + rows.length + ' Tickets' + (gone ? ', ' + gone + ' entfernt' : ''),
    row_count: Object.keys(store.meta().docs.jira).length };
}

function storeSyncConfluence_(c, store, prev, full, runAt, report) {
  var s = c.settings, pages, via;
  if (s.confluenceExportFolderId) {
    var exp = readConfluenceExport_(s.confluenceExportFolderId, s.confluenceUrl);
    if (!full && prev.mark && exp.updated && exp.updated <= new Date(prev.mark) && prev.ok) { report.confluence = 'unverändert'; return null; }
    pages = exp.pages; full = true; via = 'aus dem Export';
  } else {
    var rest = new ConfluenceRest(s), calls0 = PERF_.fetches;
    // Teilabgleich: nur Seiten, die seit dem letzten Lauf geändert wurden (Tag davor mit, wegen der Zeitzone).
    pages = full || !prev.mark ? rest.pages() : rest.changedSince(new Date(new Date(prev.mark).getTime() - 36 * 3600000));
    full = full || !prev.mark;
    via = s.confluenceApiBase ? 'über das API-Portal' : 'direkt aus Confluence';
    if (s.confluenceApiBase) storeCountCalls_(store, PERF_.fetches - calls0, runAt);
  }
  storeUpsert_(store, 'confluence', pages.map(function (p) {
    return { k: p.id, title: p.title, body: p.body, url: p.url, space: p.space, updated: p.updated || null,
      path: p.path, labels: p.labels, jira_keys: p.jira_keys };
  }), s, storeSyncEmbedder_(c), report);
  var gone = full ? storePrune_(store, 'confluence', pages.map(function (p) { return p.id; })) : 0;
  report.confluence = pages.length;
  return { mark: runAt, last_run: runAt, last_full: full ? runAt : prev.last_full, ok: true,
    note: (full ? 'Vollabgleich' : 'Teilabgleich') + ': ' + pages.length + ' Seiten ' + via + (gone ? ', ' + gone + ' entfernt' : ''),
    row_count: Object.keys(store.meta().docs.confluence).length };
}

/** Anfragen an das API-Portal je Tag (das Portal hat ein Monatslimit). Hält die letzten 62 Tage. */
var STORE_MONTH_LIMIT_ = 10000;
function storeCountCalls_(store, n, when) {
  if (!(n > 0)) return;
  var m = store.meta(), u = m.usage || (m.usage = {});
  var day = new Date(when).toISOString().slice(0, 10);
  u[day] = (u[day] || 0) + n;
  Object.keys(u).sort().slice(0, -62).forEach(function (d) { delete u[d]; });
}

/** Verbrauch für die Seite „Daten“: heute, laufender Monat, Limit. null ohne Portal. */
function storeUsage_(store, now) {
  var u = store.meta().usage;
  if (!u) return null;
  var iso = new Date(now || Date.now()).toISOString(), day = iso.slice(0, 10), month = iso.slice(0, 7);
  var sum = 0;
  Object.keys(u).forEach(function (d) { if (d.slice(0, 7) === month) sum += u[d]; });
  return { today: u[day] || 0, month: sum, limit: STORE_MONTH_LIMIT_ };
}

/** Ein Abgleich in den Drive-Speicher. Gleicher Bericht wie runSync_ (BigQuery.gs). */
function runStoreSync_(c, forceFull) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) { Logger.log('Abgleich läuft schon, dieser Lauf entfällt.'); return { skipped: true }; }
  var report = { jira: 0, confluence: '-', embedded: 0, notes: [], ok: true, pending: false,
    embedBudget: STORE_EMBED_PER_RUN_, deadline: Date.now() + STORE_RUN_SECONDS_ * 1000 };
  try {
    var store = c.store, meta = store.meta(), runAt = new Date();
    var st = meta.state || (meta.state = {});
    var jiraPrev = st.jira || {};
    var full = forceFull || !jiraPrev.last_full || (runAt - new Date(jiraPrev.last_full)) > STORE_FULL_EVERY_HOURS_ * 3600000;
    var s = c.settings;
    var sources = [['jira', storeSyncJira_]];
    if (s.confluenceExportFolderId || s.confluenceApiBase || (s.confluenceUrl && s.confluencePat)) sources.push(['confluence', storeSyncConfluence_]);
    sources.forEach(function (src) {
      var prev = st[src[0]] || {}, res;
      var before = report.notes.length;
      try {
        res = src[1](c, store, prev, full, runAt, report);
      } catch (exc) {
        if (exc instanceof WriteDisabled || exc instanceof ConfigError) throw exc;
        report.ok = false;
        report.notes.push(src[0] + ': ' + safeFetchMessage_(exc));
        res = { mark: prev.mark, last_run: runAt, last_full: prev.last_full, ok: false, note: safeFetchMessage_(exc), row_count: prev.row_count };
      }
      if (res) {
        if (report.notes.length > before && res.ok) res.note += ' · ' + report.notes.slice(before).join(' · ');
        ['mark', 'last_run', 'last_full'].forEach(function (k) { res[k] = res[k] ? new Date(res[k]).toISOString() : null; });
        st[src[0]] = res;
      }
    });
    store.touchMeta();
    store.save();
    if (report.pending) report.notes.push('Noch nicht alles zerlegt und eingebettet, geht im nächsten Lauf weiter');
    if (full || report.jira) bumpCacheVersion_('jira');
    if (typeof report.confluence === 'number') bumpCacheVersion_('confluence');
  } finally {
    lock.releaseLock();
  }
  Logger.log(syncSummary_(report));
  return report;
}

/** Von abgleichEinrichten (BigQuery.gs) aufgerufen: Zeitauslöser alle 15 Minuten und ein erster Vollabgleich. */
function storeEinrichten_(c) {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'abgleich') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('abgleich').timeBased().everyMinutes(15).create();
  var report = runStoreSync_(c, true);
  Logger.log('Eingerichtet (Speicher im Drive-Ordner). Zeitauslöser alle 15 Minuten. ' + syncSummary_(report));
  return report;
}

/** Stand des Abgleichs für die Seite „Daten“. */
function storeSyncStatus_(store) {
  var st = store.meta().state || {};
  return ['jira', 'confluence'].filter(function (k) { return st[k]; }).map(function (k) {
    var r = st[k];
    return { source: k, ok: r.ok, last_run: r.last_run ? new Date(r.last_run) : null, note: r.note || '', rows: r.row_count || 0 };
  });
}

// ---------- Einrichten auf einen Klick ----------

/**
 * Feste Werte für das Einrichten (Adressen, Bereich, Board). Im Repo leer; das ausgelieferte Paket trägt sie ein.
 * Geheimes (PATs, Schlüssel) steht nie hier.
 */
var EINRICHTEN_WERTE_ = {};
var EINRICHTEN_SELBST_ = ['VERTEX_PROJECT_ID', 'JIRA_PAT', 'CONFLUENCE_PAT', 'CONFLUENCE_API_BASE', 'CONFLUENCE_API_KEY_HEADER', 'CONFLUENCE_API_KEY'];
var EINRICHTEN_HINWEIS_ = 'PLATZHALTER-hier-eintragen';

/**
 * Im Editor ausführen. Erster Lauf: legt den Speicher-Ordner in Drive an, trägt alle festen Werte und dich als Admin
 * ein und legt leere Felder für das an, was nur du kennst. Zweiter Lauf (wenn die Felder gefüllt sind): richtet den
 * Abgleich ein. Vorhandene, schon gefüllte Werte bleiben unverändert.
 */
function einrichten() {
  var props = PropertiesService.getScriptProperties(), cur = props.getProperties(), done = [];
  var leer = function (k) {
    var v = String(cur[k] === undefined ? '' : cur[k]).trim();
    return !v || /^PLATZHALTER/i.test(v) || v === PROPERTY_DEFAULTS[k];
  };
  Object.keys(EINRICHTEN_WERTE_).forEach(function (k) {
    if (leer(k) && cur[k] !== EINRICHTEN_WERTE_[k]) { props.setProperty(k, EINRICHTEN_WERTE_[k]); done.push(k); }
  });
  if (leer('USER_ROLES')) {
    var me = Session.getActiveUser().getEmail();
    if (me) { var roles = {}; roles[me] = 'Admin'; props.setProperty('USER_ROLES', JSON.stringify(roles)); done.push('USER_ROLES (du als Admin)'); }
  }
  ['BQ_DATASET', 'CONFLUENCE_EXPORT_FOLDER_ID'].forEach(function (k) {
    if (String(cur[k] || '').trim()) { props.deleteProperty(k); done.push(k + ' entfernt'); }
  });
  if (leer('STORE_FOLDER_ID')) {
    var name = (props.getProperty('APP_NAME') || PROPERTY_DEFAULTS.APP_NAME) + ' Speicher';
    props.setProperty('STORE_FOLDER_ID', DriveApp.createFolder(name).getId());
    done.push('STORE_FOLDER_ID (Ordner „' + name + '“ in deinem Drive)');
  }
  var offen = EINRICHTEN_SELBST_.filter(function (k) {
    var v = props.getProperty(k);
    if (v === null || v === '' || v === PROPERTY_DEFAULTS[k]) props.setProperty(k, EINRICHTEN_HINWEIS_);
    return !String(props.getProperty(k)).trim() || /^PLATZHALTER/i.test(props.getProperty(k));
  });
  if (done.length) Logger.log('Eingetragen: ' + done.join(', '));
  if (offen.length) {
    Logger.log('Bitte in den Skripteigenschaften ausfüllen (steht dort „' + EINRICHTEN_HINWEIS_ + '“): ' + offen.join(', ') +
      '. Danach einrichten noch einmal ausführen.');
    return { done: done, offen: offen };
  }
  var report = abgleichEinrichten();
  return { done: done, offen: [], report: report };
}
