/**
 * Aufbau des Suchindex (Index.gs) aus dem Speicher des Abgleichs (Store.gs). Läuft am Ende jedes Abgleichs, wenn
 * Zeit bleibt, und im Editor mit indexAktualisieren.
 *
 * Zwei Teile, wie bei Suchmaschinen üblich:
 *   Haupt-Index  alle Tickets/Seiten, in viele kleine Dateien geteilt. Neu gebaut nach einem Vollabgleich, einmal am
 *                Tag, bei neuer Embedding-Version oder wenn das Delta zu groß wird.
 *   Delta        was sich seit dem Haupt-Index geändert hat (höchstens IX_DELTA_MAX_ Tickets/Seiten), eine Datei.
 *                Es ersetzt die gleichnamigen Einträge des Haupt-Index; gone nennt, was es nicht mehr gibt.
 * So kostet ein Abgleich alle 15 Minuten nur eine Datei, und Änderungen sind trotzdem sofort auffindbar.
 *
 * Sicherheit der Daten: Ein Haupt-Index wird erst aktiv, wenn alle seine Dateien geschrieben sind (ein Schreibvorgang
 * auf den Zeiger). Läuft die Zeit ab, bleibt die alte Fassung aktiv und der nächste Lauf macht weiter (gleicher
 * Inhalt, gleiche Dateinamen). Eine neue Embedding-Version wird erst aktiv, wenn alles neu eingebettet ist.
 * Der Zeiger behält die vorige Fassung (indexZurueck); Dateien, auf die keine der beiden zeigt, kommen in den Papierkorb.
 *
 * Referenzstand (Rat 08.12., M20): referenzFestschreiben hält die aktive Fassung samt Stream-Profilen als Referenz fest.
 * Ihre Dateien bleiben erhalten, bis referenzLoeschen sie freigibt; referenzZurueck schaltet in einem Schritt auf sie
 * zurück. Gesperrtes bleibt dabei gesperrt (Sperrliste, Access.gs), Gelöschtes bleibt verdeckt.
 */

var IX_DELTA_MAX_ = 300;         // so viele geänderte Tickets/Seiten fasst das Delta, sonst neuer Haupt-Index
var IX_MAIN_HOURS_ = 24;         // spätestens so oft ein neuer Haupt-Index
var IX_BUILD_SECONDS_ = 300;     // Zeitrahmen im Editor (6-Minuten-Grenze von Apps Script)
var IX_CARD_EMBED_ = 1500;       // so viele Karten-Vektoren je Lauf höchstens
var IX_DELTA_BYTES_ = 3000000;   // so groß darf das Delta werden (es wird bei jeder Suche geladen)

/**
 * Tickets/Seiten aus dem Speicher, wie der Index sie braucht. Nur, was mit der aktuellen Einstellung zerlegt und
 * eingebettet ist; der Rest zählt als wartend. Karten-Vektoren werden mit Version geführt und fehlende nachgerechnet.
 * Ohne Vertex (emb „hashing@…“) rechnet der Offline-Embedder alle Vektoren beim Aufbau, nicht bei jeder Suche.
 */
function ixStoreDocs_(c, emb, deadline) {
  var store = c.store, s = c.settings, meta = store.meta(), marker = storeMarker_(s), cards = cardsRead_(store), offline = /^hashing@/.test(emb);
  var out = { list: [], waiting: 0, waitingKeys: {}, total: 0, cardsMade: 0, cardsOpen: 0 }, needCard = [];
  RAG_SOURCES_.forEach(function (src) {
    for (var n = 0; n < STORE_SHARDS_[src]; n++) {
      var sh = store.shard(src, n);
      Object.keys(sh.docs).forEach(function (id) {
        var m = meta.docs[src][id], key = src + ':' + id;
        if (!m) return; // Rest eines abgebrochenen Laufs
        out.total += 1;
        var rows = sh.docs[id], ok = m.m === marker;
        var chunks = rows.map(function (row) {
          if (!offline && !row[3]) ok = false;
          var ch = { no: row[0], heading: row[1] || '', text: row[2] || '', vec: !offline && row[3] ? ixB64Decode_(row[3]) : null, heads: row[4] || null };
          if (offline) { ch.vec = null; ch.embedText = (m.t + (ch.heading ? ' › ' + ch.heading : '') + '\n' + ch.text).trim(); }
          return ch;
        });
        if (!ok) { out.waiting += 1; out.waitingKeys[key] = true; return; }
        var card = src === 'jira' ? cards.cards[id] : null;
        if (card && !card.r) card = null;
        var d = { source: src, id: id, title: m.t || '', url: m.u || '', status: m.st || null, res: m.rs || null, stream: m.sr || null,
          epic: m.ep || null, space: m.sp || null, updated: m.up || null, dl: m.dl || null, jk: m.jk || null, h: m.h || '',
          card: card, cardVec: null, chunks: chunks };
        if (card && !offline) {
          if (card.vec && card.ev === emb) d.cardVec = ixB64Decode_(card.vec); else needCard.push(d);
        }
        out.list.push(d);
      });
    }
  });
  if (offline) {
    // Ohne Vertex: Vektoren mit dem Offline-Embedder (ohne Netz, schnell); die Suche nutzt dann denselben.
    var hashing = new HashingEmbedder(), texts = [], at = [];
    out.list.forEach(function (d) {
      d.chunks.forEach(function (ch) { texts.push(ch.embedText); at.push(ch); delete ch.embedText; });
      if (d.card) { texts.push(cardText_(d.title, d.card)); at.push(d); }
    });
    hashing.embed(texts).forEach(function (v, k) { if (at[k].chunks) at[k].cardVec = v; else at[k].vec = v; });
  }
  if (needCard.length) {
    var embedder = storeSyncEmbedder_(c), todo = needCard.slice(0, IX_CARD_EMBED_);
    for (var i = 0; embedder && i < todo.length; i += 50) {
      if (Date.now() > deadline - 60000) break;
      var part = todo.slice(i, i + 50);
      try {
        var vecs = embedder.embed(part.map(function (d) { return cardText_(d.title, d.card); }), EMB_TASK_DOC_);
        part.forEach(function (d, k) { d.card.vec = packVector_(vecs[k]); d.card.ev = emb; d.cardVec = ixB64Decode_(d.card.vec); out.cardsMade += 1; });
      } catch (exc) {
        if (!(exc instanceof LlmUnavailable)) throw exc;
        break; // ohne Karten-Vektor weiter; der nächste Lauf versucht es wieder
      }
    }
    if (out.cardsMade) store.write_(CARDS_FILE_, cards);
    out.cardsOpen = needCard.length - out.cardsMade;
  }
  out.list.forEach(function (d) { d.sg = ixDocSig_(d); });
  return out;
}

/** Aktualisiert den Index. opts: {full: Haupt-Index erzwingen, deadline: Zeitpunkt in ms}. Liefert einen Bericht. */
function indexBuild_(c, opts) {
  opts = opts || {};
  var store = c.store, s = c.settings, t0 = Date.now(), deadline = opts.deadline || t0 + IX_BUILD_SECONDS_ * 1000;
  var ver = storeMarker_(s), emb = s.embeddings === 'vertex' ? embeddingVersion_(s.vertexEmbeddingModel, s.embeddingDims) : new HashingEmbedder().version();
  var ptr = store.read_(IX_ACTIVE_), cur = null, now = new Date().toISOString();
  if (ptr && ptr.main) {
    try { cur = ixLoadPointer_(ptr); } catch (exc) { if (!(exc instanceof SourceUnavailable)) throw exc; cur = null; }
  }
  var docs = ixStoreDocs_(c, emb, deadline);
  var res = { state: '', docs: docs.list.length, waiting: docs.waiting, cards: docs.cardsMade, cards_open: docs.cardsOpen, written: 0, trashed: 0, ms: 0 };
  var done = function (state, note) { res.state = state; res.note = note || ''; res.ms = Date.now() - t0; res.written = store.ixWritten || 0; res.repaired = store.ixRepaired || 0; if (docs.cardsMade || res.streams !== undefined) store.save(); return res; }; // auch neue Stream-Profile speichern
  if (cur && cur.main.ver !== ver && docs.waiting > 0) {
    return done('wartet', 'Neue Einstellung: ' + docs.waiting + ' von ' + docs.total + ' Tickets/Seiten werden noch eingebettet, bis dahin bleibt der alte Index aktiv');
  }
  if (!docs.list.length) return done('leer', 'Im Speicher ist noch nichts fertig eingebettet');
  var age = cur ? Date.now() - new Date(cur.main.built).getTime() : Infinity;
  var needMain = opts.full || !cur || cur.main.ver !== ver || cur.main.format !== IX_FORMAT_ || age > IX_MAIN_HOURS_ * 3600000;
  if (!needMain) {
    var mm = new IxView(cur.main, new IxDriveSource(cur.main)).meta(), present = {}, changed = [];
    docs.list.forEach(function (d) {
      var key = d.source + ':' + d.id, i = mm.pos[key];
      present[key] = true;
      if (i === undefined || mm.sg[i] !== d.sg) changed.push(d);
    });
    // Was es im Speicher nicht mehr gibt (Vollabgleich hat es entfernt). Wartendes bleibt mit dem alten Stand sichtbar.
    var gone = mm.key.filter(function (k) { return !present[k] && !docs.waitingKeys[k]; });
    var deltaRef = null;
    if (changed.length > IX_DELTA_MAX_) changed = null;
    else if (changed.length) {
      var d = ixAssemble_(changed, { ver: ver, emb: emb, lexShards: 1, contShards: 1, metaDocs: 1e9, groups: 1, now: now });
      var deltaText = JSON.stringify({ manifest: d.manifest, files: d.files });
      // Das Delta wird bei jeder Suche ganz geladen: wird es zu groß, lieber einen neuen Haupt-Index
      if (utf8Len_(deltaText) <= Math.min(IX_DELTA_BYTES_, STORE_FILE_FILL_)) deltaRef = store.putIndexFile_(deltaText); else changed = null;
    }
    if (changed) {
      var same = (deltaRef ? deltaRef.hash + deltaRef.id : '') === (ptr.delta ? ptr.delta.hash + ptr.delta.id : '') && JSON.stringify(gone) === JSON.stringify(ptr.gone || []);
      if (same) return done('aktuell', 'Keine Änderung seit dem letzten Lauf');
      ixSwitch_(store, { main: ptr.main, delta: deltaRef, gone: gone }, ptr);
      return done('delta', changed.length + ' geändert, ' + gone.length + ' entfernt seit dem Haupt-Index');
    }
  }
  var prevCent = null;
  if (cur && cur.main.ver === ver && cur.main.items) {
    try { prevCent = new IxView(cur.main, new IxDriveSource(cur.main)).centroids(); } catch (exc2) { if (!(exc2 instanceof SourceUnavailable)) throw exc2; }
  }
  var a = ixAssemble_(docs.list, { prev: cur ? cur.main : null, prevCent: prevCent, ver: ver, emb: emb, now: now });
  a.manifest.waiting = docs.waiting; // erster Aufbau: was noch eingebettet wird, fehlt (die Suche sagt das)
  a.manifest.total = docs.total;
  var names = Object.keys(a.files), refs = {};
  for (var i = 0; i < names.length; i++) {
    if (Date.now() > deadline) {
      return done('teilweise', (i) + ' von ' + names.length + ' Dateien geschrieben; der nächste Lauf macht weiter, bis dahin bleibt der alte Index aktiv');
    }
    refs[names[i]] = store.putIndexFile_(JSON.stringify(a.files[names[i]]));
  }
  a.manifest.files = refs;
  var mainRef = store.putIndexFile_(JSON.stringify(a.manifest));
  var next = ixSwitch_(store, { main: mainRef, delta: null, gone: [] }, ptr);
  // Stream-Profile aus demselben Bestand (gleiche Vektoren); scheitert das, bleibt der neue Index trotzdem aktiv.
  try { res.streams = streamProfilesSave_(c, docs.list, emb); } catch (exc3) {
    if (!(exc3 instanceof SourceUnavailable || exc3 instanceof LlmUnavailable)) throw exc3;
    res.streams_note = 'Stream-Profile nicht gebaut: ' + exc3.message;
  }
  res.trashed = ixGc_(store, next, deadline);
  return done('neu', 'Haupt-Index mit ' + a.manifest.docs + ' Tickets/Seiten, ' + a.manifest.items + ' Vektoren in ' + a.manifest.groups + ' Gruppen');
}

/** Schaltet auf die neue Fassung um (ein Schreibvorgang) und merkt sich die vorige. */
function ixSwitch_(store, next, ptr) {
  next.v = 1;
  next.at = new Date().toISOString();
  next.prev = ptr && ptr.main ? { main: ptr.main, delta: ptr.delta || null, gone: ptr.gone || [], at: ptr.at || null } : null;
  if (next.ref === undefined) next.ref = ptr && ptr.ref ? ptr.ref : null; // der Referenzstand bleibt über jeden Wechsel
  store.write_(IX_ACTIVE_, next);
  store.save();
  try { CacheService.getScriptCache().remove('ix:active'); } catch (e) { /* der Zeiger im Cache läuft nach zehn Minuten ab */ }
  return next;
}

/** Dateien, auf die weder die aktive noch die vorige Fassung zeigt, in den Papierkorb. Liefert die Anzahl. */
function ixGc_(store, ptr, deadline) {
  var keep = {}, unreadable = false;
  [ptr, ptr.prev, ptr.ref].forEach(function (p) {
    if (!p || !p.main || unreadable) return;
    keep[p.main.hash] = true;
    if (p.delta) keep[p.delta.hash] = true;
    var m;
    try { m = ixLoadPointer_(p).main; } catch (exc) {
      if (!(exc instanceof SourceUnavailable)) throw exc;
      m = null; // vorige Fassung unlesbar: diesmal nichts aufräumen, der neue Index ist trotzdem aktiv
    }
    if (!m) { unreadable = true; return; }
    Object.keys(m.files || {}).forEach(function (n) { keep[m.files[n].hash] = true; });
  });
  var n = 0;
  if (unreadable) return 0;
  store.indexFileNames_().forEach(function (name) {
    var hash = name.slice('reqalign-ix-'.length, -'.json'.length);
    if (keep[hash] || Date.now() > deadline) return;
    store.trashIndexFile_(name);
    n += 1;
  });
  return n;
}

function indexSummary_(r) {
  return 'Index ' + r.state + (r.note ? ': ' + r.note : '') + '. ' + r.docs + ' Tickets/Seiten' + (r.waiting ? ', ' + r.waiting + ' warten aufs Einbetten' : '') +
    (r.cards ? ', ' + r.cards + ' Karten-Vektoren neu' : '') + (r.cards_open ? ', ' + r.cards_open + ' Karten-Vektoren offen' : '') +
    ', ' + r.written + ' Dateien geschrieben' + (r.repaired ? ', ' + r.repaired + ' unvollständige ersetzt' : '') + (r.trashed ? ', ' + r.trashed + ' alte entfernt' : '') + ', ' + Math.round(r.ms / 100) / 10 + ' s.';
}

/**
 * Im Editor ausführen (IndexBuild.gs): liest jede Datei des aktiven Index einmal und vergleicht sie mit ihrer
 * Prüfsumme. Defekte Dateien kommen auf die Merkliste; das nächste indexAktualisieren schreibt sie neu. Nur lesend.
 */
function indexPruefen() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Der Index braucht den Drive-Speicher (STORE_FOLDER_ID).');
  var ptr = c.store.read_(IX_ACTIVE_);
  if (!ptr || !ptr.main) { Logger.log('Noch kein Index. Erst indexAktualisieren (IndexBuild.gs) ausführen.'); return { ok: 0, bad: [] }; }
  var refs = { main: ptr.main }, bad = [], ok = 0;
  if (ptr.delta) refs.delta = ptr.delta;
  var check = function (names, files) {
    var texts = driveReadFiles_(names.map(function (n) { return files[n].id; }));
    names.forEach(function (n, k) {
      var t = texts[k], f = files[n];
      if (t !== null && textHash_(t) === f.hash) { ok += 1; return; }
      bad.push(n + (t === null ? ' (fehlt)' : ' (' + utf8Len_(t) + ' Bytes, Prüfsumme falsch)'));
      ixMarkBad_(f.hash);
    });
  };
  check(Object.keys(refs), refs);
  if (!bad.length) {
    var mainText = driveReadFiles_([ptr.main.id])[0], main = mainText ? JSON.parse(mainText) : {};
    var names = Object.keys(main.files || {});
    for (var i = 0; i < names.length; i += 40) check(names.slice(i, i + 40), main.files);
  }
  Logger.log('Index geprüft: ' + ok + ' Dateien in Ordnung' + (bad.length ? ', defekt: ' + bad.join(', ') + '. Jetzt indexAktualisieren (IndexBuild.gs) ausführen, es schreibt sie neu.' : '.'));
  return { ok: ok, bad: bad };
}

/** Im Editor ausführen: baut den Haupt-Index neu (läuft auch automatisch nach dem Abgleich). */
function indexAktualisieren() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Der Suchindex braucht den Drive-Speicher (STORE_FOLDER_ID).');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('Abgleich oder Aufbau läuft gerade, bitte in ein paar Minuten noch einmal.'); return { skipped: true }; }
  try {
    var r = indexBuild_(c, { full: true });
    Logger.log(indexSummary_(r) + (r.state === 'teilweise' ? ' Bitte indexAktualisieren noch einmal ausführen.' : ''));
    return r;
  } finally {
    lock.releaseLock();
  }
}

var IX_REF_STREAMS_ = 'reqalign-ref-streams.json';

/**
 * Im Editor ausführen (IndexBuild.gs): hält die aktive Fassung des Index und die Stream-Profile als Referenzstand fest.
 * Schreibt nur eigene Dateien (Zeiger und eine Kopie der Stream-Profile). Ein zweiter Aufruf ersetzt die Referenz.
 */
function referenzFestschreiben() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Der Suchindex braucht den Drive-Speicher (STORE_FOLDER_ID).');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('Abgleich oder Aufbau läuft gerade, bitte in ein paar Minuten noch einmal.'); return { saved: false }; }
  try {
    var ptr = c.store.read_(IX_ACTIVE_);
    if (!ptr || !ptr.main) { Logger.log('Noch kein Index. Erst indexAktualisieren (IndexBuild.gs) ausführen.'); return { saved: false }; }
    var streams = c.store.read_(STREAMS_FILE_);
    if (streams) c.store.write_(IX_REF_STREAMS_, streams);
    ptr.ref = { main: ptr.main, delta: ptr.delta || null, gone: ptr.gone || [], at: new Date().toISOString(), built: ptr.at || null, streams: !!streams };
    c.store.write_(IX_ACTIVE_, ptr);
    c.store.save();
    try { CacheService.getScriptCache().remove('ix:active'); } catch (e) { /* der Zeiger im Cache läuft nach zehn Minuten ab */ }
    Logger.log('Referenzstand festgehalten: Index vom ' + (ptr.at || 'unbekannt') + (streams ? ' mit Stream-Profilen' : ' (ohne Stream-Profile)') +
      '. Zurück in einem Schritt mit referenzZurueck (IndexBuild.gs).');
    return { saved: true, ref: ptr.ref };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Im Editor ausführen (IndexBuild.gs): schaltet in einem Schritt auf den Referenzstand zurück (Index und Stream-Profile).
 * Die bisher aktive Fassung wird zur vorigen (indexZurueck geht wieder vor). Was es im Speicher nicht mehr gibt, bleibt
 * verdeckt; die Sperrliste gilt unabhängig von der Fassung.
 */
function referenzZurueck() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Der Suchindex braucht den Drive-Speicher (STORE_FOLDER_ID).');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('Abgleich oder Aufbau läuft gerade, bitte in ein paar Minuten noch einmal.'); return { switched: false }; }
  try {
    var ptr = c.store.read_(IX_ACTIVE_);
    if (!ptr || !ptr.ref) { Logger.log('Es gibt keinen Referenzstand. Erst referenzFestschreiben (IndexBuild.gs) ausführen.'); return { switched: false }; }
    var ref = ptr.ref, loaded = ixLoadPointer_(ref);
    if (loaded.main.format !== IX_FORMAT_) { Logger.log('Der Referenzstand hat ein älteres Index-Format und passt nicht mehr zur App. Nicht umgeschaltet.'); return { switched: false }; }
    // Verdeckt bleibt: was aktuell oder in der Referenz als entfernt gilt, und was es im Speicher nicht mehr gibt.
    var meta = c.store.meta(), present = function (k) { var i = k.indexOf(':'); return !!(meta.docs[k.slice(0, i)] || {})[k.slice(i + 1)]; };
    var keys = new IxView(loaded.main, new IxDriveSource(loaded.main)).meta().key;
    if (loaded.delta) keys = keys.concat(new IxView(loaded.delta.manifest, new IxMemorySource(loaded.delta.files)).meta().key);
    var gone = distinct_((ref.gone || []).concat(ptr.gone || []).concat(keys.filter(function (k) { return !present(k); })));
    var streams = ref.streams ? c.store.read_(IX_REF_STREAMS_) : null;
    ixSwitch_(c.store, { main: ref.main, delta: ref.delta || null, gone: gone, ref: ref }, ptr);
    if (streams) { c.store.write_(STREAMS_FILE_, streams); c.store.save(); }
    Logger.log('Auf den Referenzstand vom ' + ref.at + ' zurückgeschaltet' + (streams ? ' (mit Stream-Profilen)' : '') + ', ' + gone.length + ' Einträge verdeckt. ' +
      'Wieder vor mit indexZurueck (IndexBuild.gs); die Stream-Profile erneuert dann der nächste indexAktualisieren.');
    return { switched: true, at: ref.at, hidden: gone.length };
  } finally {
    lock.releaseLock();
  }
}

/** Im Editor ausführen (IndexBuild.gs): gibt den Referenzstand frei; seine Dateien räumt der nächste Index-Aufbau weg. */
function referenzLoeschen() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Der Suchindex braucht den Drive-Speicher (STORE_FOLDER_ID).');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('Abgleich oder Aufbau läuft gerade, bitte in ein paar Minuten noch einmal.'); return { removed: false }; }
  try {
    var ptr = c.store.read_(IX_ACTIVE_);
    if (!ptr || !ptr.ref) { Logger.log('Es gibt keinen Referenzstand.'); return { removed: false }; }
    ptr.ref = null;
    c.store.write_(IX_ACTIVE_, ptr);
    c.store.save();
    try { CacheService.getScriptCache().remove('ix:active'); } catch (e) { /* der Zeiger im Cache läuft nach zehn Minuten ab */ }
    Logger.log('Referenzstand freigegeben.');
    return { removed: true };
  } finally {
    lock.releaseLock();
  }
}

/** Im Editor ausführen: schaltet auf die vorige Fassung des Index zurück (und mit einem zweiten Aufruf wieder vor). */
function indexZurueck() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Der Suchindex braucht den Drive-Speicher (STORE_FOLDER_ID).');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('Abgleich oder Aufbau läuft gerade, bitte in ein paar Minuten noch einmal.'); return { skipped: true }; }
  try {
    var ptr = c.store.read_(IX_ACTIVE_);
    if (!ptr || !ptr.prev) { Logger.log('Es gibt keine vorige Fassung.'); return { switched: false }; }
    // Was in der aktuellen Fassung entfernt ist, bleibt auch in der vorigen verdeckt (Löschungen nicht rückgängig machen).
    // Eingeschränktes hält zusätzlich die Sperrliste (Access.gs) fern, unabhängig von der Fassung.
    var gone = distinct_((ptr.prev.gone || []).concat(ptr.gone || []));
    ixSwitch_(c.store, { main: ptr.prev.main, delta: ptr.prev.delta, gone: gone }, ptr);
    Logger.log('Zurückgeschaltet auf die Fassung vom ' + (ptr.prev.at || 'unbekannt') + '.');
    return { switched: true, at: ptr.prev.at };
  } finally {
    lock.releaseLock();
  }
}
