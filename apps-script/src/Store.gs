/**
 * Speicher im Google Drive (Skripteigenschaft STORE_FOLDER_ID): der eigene Vektorspeicher der App.
 *
 * Warum: Pro Suche alles live aus Jira und Confluence zu holen und einzubetten dauert zu lange, und Confluence ist
 * von Google aus nur über das API-Portal erreichbar. Ein Abgleich (Zeitauslöser alle 15 Minuten) holt nur Neues und
 * Geändertes, zerlegt es in Abschnitte (Chunking.gs), bettet sie mit Vertex ein (Embedding.gs) und legt alles als JSON-Dateien in einen
 * EIGENEN Drive-Ordner. Die Suche lädt diese Dateien und rechnet Stichwörter (BM25) und Vektoren im Speicher, genau
 * (StoreRetriever in Retrieval.gs); pro Suche wird nur die Anfrage eingebettet.
 *
 * Dateien im Ordner (nur diese Namen darf die App schreiben, siehe assertStoreFile_):
 *   reqalign-store.json                 Stand des Abgleichs und Zähler der Portal-Anfragen
 *   reqalign-docs-<quelle>.json         Verzeichnis: je Ticket/Seite Titel, Link, Status, Fingerabdruck
 *   reqalign-chunks-<quelle>-<n>.json   Abschnitte mit Vektor (8 Bit, Base64), nach Ticket/Seite auf Teile verteilt
 *   reqalign-pending-<quelle>-<n>.json  Texte, die noch eingebettet werden müssen (nächster Lauf), auf Teile verteilt
 *   reqalign-pending.json               ältere Fassung der Warteliste (wird beim nächsten Lauf geleert)
 *   reqalign-ix-<fingerabdruck>.json    Teile des Suchindex (Index.gs, IndexBuild.gs), unveränderlich
 *   reqalign-ix-active.json             Zeiger auf die aktive Fassung des Suchindex
 *   reqalign-users.json, reqalign-user-<Kennung>.json   Konten und eigener Verlauf je Person (Auth.gs)
 * Wird ein Teil zu groß für eine Datei, kommen Folgedateien dazu (…-1.json, …-2.json), siehe flushBucket_.
 *
 * Größe: Vektoren mit EMBEDDING_DIMS Werten (Standard 768) und 8 Bit je Wert. Dieser Speicher ist die Arbeitsfassung
 * des Abgleichs; die Suche liest ihn nicht, sondern den kompakten Index (Index.gs), der daraus gebaut wird.
 *
 * Sicherheit: Jira und Confluence bleiben nur lesend (assertReadOnly_). Geschrieben wird nur in die eigenen Dateien
 * im Ordner STORE_FOLDER_ID, nie in andere Dateien oder Ordner.
 */

var STORE_SHARDS_ = { jira: 4, confluence: 8 };  // so viele Teildateien je Quelle
var STORE_EMBED_PER_RUN_ = 12000;                // Sicherheitsnetz: höchstens so viele neue Vektoren je Lauf; sonst entscheidet die Zeit
var STORE_EMBED_SLICE_ = 800;                    // so viele Abschnitte je Paket; ein Vertex-Ausfall kostet höchstens ein Paket
var STORE_EMBED_RUN_EXPECT_ = 2500;              // Schätzung für die Vorabmessung (QAS 07.12.2026: rund 2.500 je Lauf, damals mit Index im selben Lauf)
var STORE_RUN_SECONDS_ = 270;                    // danach nichts Neues mehr anfangen, Rest im nächsten Lauf
var STORE_RUN_SECONDS_KILLED_ = 180;             // nach einem abgebrochenen Lauf nimmt sich der nächste weniger vor
var STORE_FULL_EVERY_HOURS_ = 20;                // spätestens so oft ein Vollabgleich (entfernt Gelöschtes)
var STORE_OVERLAP_MINUTES_ = 10;                 // Überlappung beim Teilabgleich von Jira
var STORE_FILE_MAX_ = 9500000;                   // Drive setContent schafft höchstens 10 MB je Datei (Bytes in UTF-8)
var STORE_FILE_FILL_ = 8000000;                  // so voll wird eine Teildatei gepackt; was nicht passt, kommt in eine Folgedatei
var STORE_PENDING_SHARDS_ = { jira: 4, confluence: 16 }; // Warteliste: beim ersten Lauf liegen hier alle Texte
var STORE_FILE_ = /^reqalign-(store|pending|eval|gold|gold3|cards|streams|ref-streams|health|sync|docs-(jira|confluence)(-\d{1,3})?|(chunks|pending)-(jira|confluence)-\d{1,2}(-\d{1,3})?|ix-([A-Za-z0-9_-]{22}|active)|ov-(state|active|report|cache-\d{1,3}|d2q-[a-z0-9]{6}-\d{1,2})|ovr-cache-\d{1,3}|users|user-[0-9a-f]{16})\.json$/;
var STORE_IX_FILE_ = /^reqalign-ix-[A-Za-z0-9_-]{22}\.json$/;
var STORE_META_ = 'reqalign-store.json';
var STORE_PENDING_ = 'reqalign-pending.json';

/** Wirft WriteDisabled bei jedem Dateinamen, der nicht zum eigenen Speicher gehört. */
function assertStoreFile_(name) {
  if (!STORE_FILE_.test(String(name))) throw new WriteDisabled('Speicher-Sperre: ' + name + ' gehört nicht zum Speicher der App');
}

function storeShardStem_(source, n) { return 'reqalign-chunks-' + source + '-' + n; }
function storePendingStem_(source, n) { return 'reqalign-pending-' + source + '-' + n; }
function storeDocsStem_(source) { return 'reqalign-docs-' + source; }
/** Ein Teil liegt in <stamm>.json und, wenn er zu groß wird, zusätzlich in <stamm>-1.json, <stamm>-2.json … */
function storeBucketFile_(stem, i) { return stem + (i ? '-' + i : '') + '.json'; }

/** Fester Teil je Ticket/Seite: dieselbe Kennung landet immer im selben Teil. */
function storeShardOf_(source, id) { return storeHash_(id) % STORE_SHARDS_[source]; }
function storeHash_(id) {
  var h = 0, s = String(id);
  for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 1000003;
  return h;
}

/** Größe eines Textes in Bytes (UTF-8). Umlaute zählen 2, kyrillische und griechische Buchstaben 2, vieles andere 3. */
function utf8Len_(text) {
  var n = text.length;
  for (var i = 0; i < text.length; i++) {
    var c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      var d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) { n += 2; i += 1; continue; } // Paar (z. B. Emoji): 4 Bytes für 2 Einheiten
    }
    if (c > 0x7f) n += c > 0x7ff ? 2 : 1;
  }
  return n;
}

// ---------- Dateien ----------

function DriveStore(folderId) {
  if (!/^[\w-]{10,}$/.test(String(folderId || ''))) throw new ConfigError('STORE_FOLDER_ID fehlt oder ist ungültig (ID aus der Ordner-Adresse in Drive)');
  this.folderId = folderId;
  this.files = {};
  this.data = {};
  this.dirty = {};
  this.buckets = {};
}
DriveStore.prototype.folder_ = function () {
  if (!this.folder) {
    try { this.folder = DriveApp.getFolderById(this.folderId); } catch (exc) {
      throw new SourceUnavailable('Speicher-Ordner nicht erreichbar (STORE_FOLDER_ID prüfen): ' + safeFetchMessage_(exc));
    }
  }
  return this.folder;
};
/**
 * Google-Tabelle mit diesem Namen im Speicher-Ordner (Prüfsatz, Pruefstand.gs) oder null; create legt sie dort an.
 * Nur Tabellen in diesem Ordner, nie anderswo.
 */
DriveStore.prototype.sheet_ = function (name, create) {
  var it = this.folder_().searchFiles("title = '" + String(name).replace(/'/g, "\\'") + "' and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false");
  if (it.hasNext()) return SpreadsheetApp.openById(it.next().getId());
  if (!create) return null;
  var ss = SpreadsheetApp.create(name);
  DriveApp.getFileById(ss.getId()).moveTo(this.folder_());
  return ss;
};
/**
 * Unterordner dir im Speicher-Ordner mit eigenen Dateien (Prüfsatz: gespeicherte KI-Antworten, eine Datei je Fall; Pruefstand.gs → Replay).
 * Ohne Speicher-Sperre: jeden Fall prüft genau ein Strang, keine Datei wird von zwei Läufen zugleich geschrieben, und der Index des
 * Speichers (die Dateien im Speicher-Ordner selbst) bleibt unberührt. read liefert den Text oder null, write ersetzt oder legt an.
 */
DriveStore.prototype.subFiles = function (dir) {
  var root = this.folder_(), it = root.getFoldersByName(dir), folder = it.hasNext() ? it.next() : root.createFolder(dir);
  var find = function (name) { var f = folder.getFilesByName(name); return f.hasNext() ? f.next() : null; };
  return {
    read: function (name) { var f = find(name); return f ? f.getBlob().getDataAsString('UTF-8') : null; },
    write: function (name, text) { var f = find(name); if (f) f.setContent(text); else folder.createFile(name, text, 'application/json'); }
  };
};
/** Die Datei mit diesem Namen oder null. Der Ordner wird dafür ein einziges Mal aufgelistet (nur eigene Dateinamen zählen). */
DriveStore.prototype.file_ = function (name) {
  if (!this.listed) {
    var it;
    // getFiles liefert auch Dateien im Papierkorb: die dürfen nie gelesen oder wiederverwendet werden.
    try { it = this.folder_().searchFiles('trashed = false'); } catch (exc) {
      if (exc instanceof SourceUnavailable) throw exc;
      throw new SourceUnavailable('Speicher-Ordner nicht lesbar: ' + safeFetchMessage_(exc));
    }
    while (it.hasNext()) {
      var f = it.next(), n = f.getName();
      if (!STORE_FILE_.test(n)) continue;
      // Zwei Dateien mit gleichem Namen (gleichzeitige Läufe): die zuletzt geänderte gilt.
      if (n in this.files && this.files[n].getLastUpdated() >= f.getLastUpdated()) continue;
      this.files[n] = f;
    }
    this.listed = true;
  }
  return this.files[name] || null;
};
DriveStore.prototype.read_ = function (name) {
  assertStoreFile_(name);
  if (!(name in this.data)) {
    var t0 = Date.now(), f = this.file_(name), value = null;
    if (f) {
      var raw;
      try {
        raw = f.getBlob().getDataAsString('UTF-8');
        PERF_.driveFiles += 1; PERF_.driveBytes += raw.length;
        value = JSON.parse(raw);
      } catch (e) {
        throw new SourceUnavailable('Speicherdatei ' + name + ' ist nicht lesbar (' + (raw === undefined ? 'Drive liefert sie nicht: ' + safeFetchMessage_(e) : raw.length ? 'Inhalt beschädigt, ' + raw.length + ' Zeichen' : 'Datei ist leer') + '). Im Editor abgleichVoll ausführen.');
      }
    }
    PERF_.driveMs += Date.now() - t0;
    this.data[name] = value;
  }
  return this.data[name];
};
DriveStore.prototype.write_ = function (name, value) {
  assertStoreFile_(name);
  this.data[name] = value;
  this.dirty[name] = true;
};
/**
 * Schreibt alle geänderten Dateien. Erst Abschnitte und Warteliste, dann das Verzeichnis, zuletzt den Stand. Was in
 * diesem Lauf fertig wurde (pendingDone), verlässt die Warteliste erst danach in einem zweiten Durchgang: bricht
 * etwas ab, steht es noch in der Warteliste und der nächste Lauf holt es nach, statt es zu verlieren.
 */
DriveStore.prototype.save = function () {
  this.save_();
  if (this.pendingDrop && this.pendingDrop.length) {
    var pend = this.pending();
    this.pendingDrop.forEach(function (x) { delete pend.docs[x[0]][x[1]]; });
    this.pendingDrop = [];
    this.touchPending();
    this.save_();
  }
};
/** Fertig eingebettet: aus der Warteliste, sobald das Verzeichnis mit dem Fingerabdruck geschrieben ist (save). */
DriveStore.prototype.pendingDone = function (source, k) {
  if (this.pending().docs[source][k]) (this.pendingDrop || (this.pendingDrop = [])).push([source, k]);
};
DriveStore.prototype.save_ = function () {
  var self = this;
  this.flushPending_();
  Object.keys(this.buckets).forEach(function (stem) { if (self.buckets[stem].dirty) self.flushBucket_(self.buckets[stem]); });
  if (this.metaDirty) {
    var view = this.meta(), head = {};
    RAG_SOURCES_.forEach(function (src) {
      var b = self.bucket_(storeDocsStem_(src));
      b.docs = view.docs[src];
      self.flushBucket_(b);
    });
    Object.keys(view).forEach(function (k) { if (k !== 'docs') head[k] = view[k]; });
    this.write_(STORE_META_, head);
    this.metaDirty = false;
  }
  var rank = function (name) { return name === STORE_META_ ? 2 : /^reqalign-docs-/.test(name) ? 1 : 0; };
  var names = Object.keys(this.dirty).sort(function (a, b) { return rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0); });
  names.forEach(function (name) {
    assertStoreFile_(name);
    var text = JSON.stringify(self.data[name]), bytes = utf8Len_(text);
    if (bytes > STORE_FILE_MAX_) throw new SourceUnavailable('Speicherdatei ' + name + ' wird zu groß (' + Math.round(bytes / 1e6) + ' MB)');
    var f = self.file_(name);
    if (f) f.setContent(text);
    else self.files[name] = self.folder_().createFile(name, text, 'application/json');
    delete self.dirty[name];
  });
};

/**
 * Ein Teil des Speichers als eine Sicht {docs: {kennung: inhalt}}, egal auf wie viele Dateien er verteilt ist.
 * snapshot: Stand beim Laden merken, damit später nur geänderte Dateien geschrieben werden (Warteliste).
 */
DriveStore.prototype.bucket_ = function (stem, snapshot) {
  var b = this.buckets[stem];
  if (b) return b;
  b = { stem: stem, docs: {}, at: {}, files: 1, dirty: false, snap: snapshot ? {} : null };
  for (var i = 0; i < 1000; i++) {
    var name = storeBucketFile_(stem, i);
    if (i > 0 && !this.file_(name)) break;
    var part = this.read_(name);
    if (b.snap) b.snap[name] = part ? JSON.stringify(part) : null;
    if (part && part.docs) {
      for (var k in part.docs) {
        if (Object.prototype.hasOwnProperty.call(part.docs, k) && !(k in b.docs)) { b.docs[k] = part.docs[k]; b.at[k] = i; }
      }
    }
    b.files = i + 1;
  }
  this.buckets[stem] = b;
  return b;
};
/**
 * Verteilt einen Teil auf seine Dateien. Jeder Eintrag bleibt in seiner Datei, solange sie unter STORE_FILE_FILL_
 * bleibt; was nicht mehr passt oder neu ist, kommt in die erste Datei mit Platz, sonst in eine neue Folgedatei.
 * So wird keine Datei je größer als die 10 MB von Drive, egal wie groß der Bestand wird.
 */
DriveStore.prototype.flushBucket_ = function (b) {
  var self = this, parts = [], sizes = [], loose = [], at = {};
  for (var i = 0; i < b.files; i++) { parts.push({}); sizes.push(64); }
  Object.keys(b.docs).forEach(function (k) {
    var size = utf8Len_(JSON.stringify(k)) + utf8Len_(JSON.stringify(b.docs[k])) + 2, n = b.at[k];
    if (n === undefined || sizes[n] + size > STORE_FILE_FILL_) { loose.push([k, size]); return; }
    parts[n][k] = b.docs[k]; sizes[n] += size; at[k] = n;
  });
  loose.forEach(function (x) {
    var n = 0;
    while (n < parts.length && sizes[n] + x[1] > STORE_FILE_FILL_) n++;
    if (n === parts.length) { parts.push({}); sizes.push(64); }
    parts[n][x[0]] = b.docs[x[0]]; sizes[n] += x[1]; at[x[0]] = n;
  });
  b.at = at;
  b.files = parts.length;
  parts.forEach(function (docs, n) {
    var name = storeBucketFile_(b.stem, n), part = { v: 2, docs: docs };
    if (b.snap) {
      var text = JSON.stringify(part), had = b.snap[name];
      if (text === had || (!Object.keys(docs).length && !had)) return;
      b.snap[name] = text;
    }
    self.write_(name, part);
  });
  b.dirty = false;
};

/**
 * Stand des Abgleichs und Verzeichnis {state, usage, docs: {jira: {k: eintrag}, confluence: {…}}} als eine Sicht.
 * Das Verzeichnis liegt in eigenen Dateien (reqalign-docs-<quelle>…), weil es mit dem Bestand wächst; eine ältere
 * Fassung, die es noch in reqalign-store.json hält, wird übernommen.
 */
DriveStore.prototype.meta = function () {
  if (this.metaView) return this.metaView;
  var self = this, m = this.read_(STORE_META_) || {}, view = { v: 2, state: {}, docs: {} };
  Object.keys(m).forEach(function (k) { if (k !== 'docs' && k !== 'v') view[k] = m[k]; });
  RAG_SOURCES_.forEach(function (src) {
    var b = self.bucket_(storeDocsStem_(src)), old = (m.docs && m.docs[src]) || {};
    Object.keys(old).forEach(function (k) { if (!(k in b.docs)) b.docs[k] = old[k]; });
    view.docs[src] = b.docs;
  });
  this.metaView = view;
  return view;
};
DriveStore.prototype.touchMeta = function () { this.meta(); this.metaDirty = true; };

/**
 * Warteliste als eine Sicht {docs: {jira: {k: doc}, confluence: {…}}}. Liegt auf mehrere Dateien verteilt, weil beim
 * ersten Lauf alle Texte darin stehen und eine Datei höchstens 10 MB haben darf. Liest auch die alte Einzeldatei.
 */
DriveStore.prototype.pending = function () {
  if (this.pendView) return this.pendView;
  var self = this, view = { v: 2, docs: {} };
  RAG_SOURCES_.forEach(function (src) {
    view.docs[src] = {};
    for (var n = 0; n < STORE_PENDING_SHARDS_[src]; n++) {
      var docs = self.bucket_(storePendingStem_(src, n), true).docs;
      Object.keys(docs).forEach(function (k) { view.docs[src][k] = docs[k]; });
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
    for (var n = 0; n < STORE_PENDING_SHARDS_[src]; n++) parts.push({});
    Object.keys(view.docs[src]).forEach(function (k) {
      parts[storeHash_(k) % STORE_PENDING_SHARDS_[src]][k] = view.docs[src][k];
    });
    parts.forEach(function (docs, n) {
      var b = self.bucket_(storePendingStem_(src, n), true);
      b.docs = docs;
      self.flushBucket_(b);
    });
  });
  if (this.legacyPending) { this.write_(STORE_PENDING_, { v: 1, docs: { jira: {}, confluence: {} } }); this.legacyPending = false; }
  this.pendDirty = false;
};

/** Ein Teil der Abschnitte: {docs: {kennung: [[chunk_no, überschrift, text, vektor, überschriften im text]]}}. */
DriveStore.prototype.shard = function (source, n) { return this.bucket_(storeShardStem_(source, n)); };
/** Abschnitte eines Tickets/einer Seite ersetzen. */
DriveStore.prototype.putChunks = function (source, id, rows) {
  var sh = this.shard(source, storeShardOf_(source, id));
  sh.docs[id] = rows;
  sh.dirty = true;
};
/** Tickets/Seiten ganz entfernen (gelöscht oder verschoben). */
DriveStore.prototype.drop = function (source, ids) {
  var self = this, meta = this.meta(), pend = this.pending();
  ids.forEach(function (id) {
    var sh = self.shard(source, storeShardOf_(source, id));
    if (sh.docs[id]) { delete sh.docs[id]; sh.dirty = true; }
    delete meta.docs[source][id];
    if (pend.docs[source][id]) { delete pend.docs[source][id]; self.touchPending(); }
  });
  if (ids.length) this.touchMeta();
};

/**
 * Unveränderliche Indexdatei: der Name kommt aus dem Fingerabdruck des Inhalts. Gibt es sie schon in voller Größe, wird
 * nichts geschrieben (ein abgebrochener Aufbau macht so beim nächsten Lauf weiter). Liefert {id, hash, pieces}.
 * Bricht Google einen Lauf mitten im Anlegen ab, kann eine Datei mit richtigem Namen, aber unvollständigem Inhalt
 * liegen bleiben: die Größe passt dann nicht, die Datei kommt in den Papierkorb und wird neu geschrieben.
 */
DriveStore.prototype.putIndexFile_ = function (text) {
  var hash = textHash_(text), name = 'reqalign-ix-' + hash + '.json', bytes = utf8Len_(text);
  assertStoreFile_(name);
  if (bytes > STORE_FILE_MAX_) throw new SourceUnavailable('Indexdatei wird zu groß (' + Math.round(bytes / 1e6) + ' MB)');
  var f = this.file_(name);
  if (f && (f.getSize() !== bytes || ixBadList_().indexOf(hash) >= 0)) {
    // Erst die neue Datei vollständig anlegen, dann die kaputte in den Papierkorb und aus der Merkliste.
    var fresh = this.folder_().createFile(name, text, 'application/json');
    if (fresh.getSize() !== bytes) { fresh.setTrashed(true); throw new SourceUnavailable('Indexdatei ' + name + ' ließ sich nicht vollständig schreiben (' + fresh.getSize() + ' von ' + bytes + ' Bytes)'); }
    f.setTrashed(true);
    ixClearBad_(hash);
    this.files[name] = fresh; this.ixWritten = (this.ixWritten || 0) + 1;
    this.ixRepaired = (this.ixRepaired || 0) + 1;
    return { id: fresh.getId(), hash: hash, pieces: Math.max(1, Math.ceil(text.length / IX_PIECE_)) };
  }
  if (!f) { f = this.folder_().createFile(name, text, 'application/json'); this.files[name] = f; this.ixWritten = (this.ixWritten || 0) + 1; }
  return { id: f.getId(), hash: hash, pieces: Math.max(1, Math.ceil(text.length / IX_PIECE_)) };
};
/** Namen aller Indexdateien im Ordner (ohne den Zeiger). */
DriveStore.prototype.indexFileNames_ = function () {
  this.file_(STORE_META_);
  return Object.keys(this.files).filter(function (n) { return STORE_IX_FILE_.test(n); });
};
/** Legt eine nicht mehr benutzte Indexdatei in den Papierkorb (nur Indexdateien, nie anderes). */
DriveStore.prototype.trashIndexFile_ = function (name) {
  if (!STORE_IX_FILE_.test(String(name))) throw new WriteDisabled('Speicher-Sperre: ' + name + ' ist keine Indexdatei');
  var f = this.file_(name);
  if (f) f.setTrashed(true);
  delete this.files[name];
};

/** Legt einen neuen Ordner im Drive der ausführenden Person an (für den Speicher) und liefert seine ID. */
function storeCreateFolder_(name) { return DriveApp.createFolder(String(name)).getId(); }
