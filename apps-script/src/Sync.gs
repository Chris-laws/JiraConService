/**
 * Abgleich: holt Neues und Geändertes aus Jira und Confluence (nur lesend), zerlegt es (Chunking.gs), bettet es ein
 * (Embedding.gs) und legt es im Drive-Speicher ab (Store.gs). Läuft per Zeitauslöser alle 15 Minuten; einmal am Tag
 * ein Vollabgleich, der Gelöschtes entfernt.
 *
 * Im Editor:
 *   einrichten          erster Lauf: Ordner, feste Werte, Admin; zweiter Lauf: Abgleich starten
 *   abgleichEinrichten  Zeitauslöser anlegen und einmal komplett abgleichen
 *   abgleich            ein Teilabgleich (das ruft auch der Zeitauslöser)
 *   abgleichVoll        sofort alles neu abgleichen
 */

var EMBED_CHARS_ = 4500;      // so viel Text je Chunk geht höchstens ins Embedding (Modellgrenze 2.000 Token)

function syncContainer_() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('STORE_FOLDER_ID fehlt in den Skripteigenschaften. Im Editor einrichten ausführen.');
  return c;
}

/** Einmal im Editor ausführen: richtet den Zeitauslöser (Takt aus SYNC_MINUTES, Standard 15 Minuten) ein und gleicht einmal komplett ab. */
function abgleichEinrichten() { return storeEinrichten_(syncContainer_()); }

/** Zeitauslöser: Teilabgleich, einmal täglich Vollabgleich. */
function abgleich() { return storeAlert_(runStoreSync_(syncContainer_(), false)); }

/** Folgelauf beim Aufbau (einmaliger Zeitauslöser, siehe storeFollowUp_). */
function abgleichWeiter() { return abgleich(); }

/** Im Editor: sofort alles neu abgleichen. */
function abgleichVoll() { return storeAlert_(runStoreSync_(syncContainer_(), true)); }

/** Tickets für den Abgleich: Country Report und Stream-Boards/JQL, nach Schlüssel entdoppelt. */
function jiraSyncRows_(reader) {
  var byKey = {}, order = [];
  var put = function (i, flags) {
    if (!byKey[i.key]) { byKey[i.key] = cloneIssue_(i, { in_search: false, in_country: false }); order.push(i.key); }
    Object.keys(flags).forEach(function (k) { byKey[i.key][k] = flags[k]; });
  };
  reader.countryIssues().forEach(function (i) { put(i, { in_country: true }); });
  reader.searchIssues().forEach(function (i) { put(i, { in_search: true, stream: i.stream, board_scope: i.board_scope }); });
  return order.map(function (k) { return byKey[k]; });
}

/** Kurzer Fingerabdruck eines Textes: ändert er sich, wird neu eingebettet. */
function textHash_(text) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8)).slice(0, 22);
}

function syncSummary_(r) {
  if (r.skipped) return 'Ein Abgleich läuft gerade schon (Aufbau oder Zeitauslöser), dieser Aufruf entfällt. Den Stand zeigt betriebZeigen.';
  return 'Abgleich ' + (r.ok ? 'fertig' : 'mit Fehlern') + (r.seconds ? ' in ' + r.seconds + ' s' + syncTimes_(r) : '') +
    ': Jira ' + r.jira + ' Tickets, Confluence ' + r.confluence + ' Seiten (in diesem Lauf gelesen)' +
    ', neu eingebettet ' + r.embedded + ' Abschnitte' + (r.notes.length ? '. Hinweise: ' + r.notes.join(' | ') : '');
}
/** „(Einbetten 190 s, Speichern 40 s)“: wohin die Zeit eines Laufs ging. */
function syncTimes_(r) {
  var ms = r.ms || {}, parts = [];
  [['embed', 'Einbetten'], ['save', 'Speichern'], ['index', 'Index']].forEach(function (x) {
    if (ms[x[0]] >= 1000) parts.push(x[1] + ' ' + Math.round(ms[x[0]] / 1000) + ' s');
  });
  return parts.length ? ' (' + parts.join(', ') + ')' : '';
}

/** Echter Zeitpunkt als „2026-11-03 14:05“ in der Zeitzone des Skripts. */
function formatLocal_(date) {
  var tz = (typeof Session !== 'undefined' && Session.getScriptTimeZone) ? Session.getScriptTimeZone() : 'Europe/Berlin';
  return Utilities.formatDate(date, tz, "yyyy-MM-dd'T'HH:mm:ss").replace('T', ' ').slice(0, 16);
}

// ---------- Abgleich ----------

/** Fingerabdruck der Einstellungen, mit denen ein Abschnitt zerlegt und eingebettet wurde (Zerlegen plus Embedding-Version). */
function storeMarker_(s) { return chunkMarker_(s) + '|' + (s.embeddings === 'vertex' ? embeddingVersion_(s.vertexEmbeddingModel, s.embeddingDims) : 0); }

var STORE_EMBED_PARALLEL_ = 12; // gleichzeitige Vertex-Anfragen beim Abgleich (je bis zu 12 Texte)

/** Nur Vertex (die Vektoren müssen zur Suche passen); ohne Vertex wird ohne Vektoren gespeichert. */
function storeSyncEmbedder_(c) {
  var s = c.settings;
  if (s.embeddings !== 'vertex') return null;
  var e = new VertexEmbedder(s.vertexProjectId, s.vertexLocation, s.vertexEmbeddingModel, s.embeddingDims);
  e.batch = Math.min(e.batch, 12); // lange Texte: so bleibt jedes Paket unter der Token-Grenze je Anfrage
  // Beim Aufbau ist fast jeder Text neu: mehr Anfragen gleichzeitig (bei HTTP 429 drosselt der Embedder von selbst)
  // und ohne Cache (der kostet dort nur Zeit; Fertiges sichert der Speicher paketweise).
  if (e.batch > 1) e.parallel = STORE_EMBED_PARALLEL_;
  e.useCache = false;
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
    known[d.k] = { t: d.title || '', u: d.url || '', st: d.status || null, rs: d.res || null, sr: d.stream || null, ep: d.epic || null,
      sp: d.space || null, up: d.updated ? new Date(d.updated).toISOString() : null, h: fresh ? h : null, m: fresh ? marker : null };
    // Zusatzangaben nur, wenn vorhanden (Verzeichnis klein halten): Duplikat-/andere Links, Seitenpfad, Labels, genannte Tickets
    [['dl', d.dups], ['rl', d.rel], ['pa', d.path], ['lb', d.labels], ['jk', d.jira_keys], ['an', d.anc]].forEach(function (x) {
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
    if (done[d.k]) { store.pendingDone(source, d.k); return; }
    pend.docs[source][d.k] = d;
    report.pending = true;
  });
  store.touchPending();
}

/**
 * Zerlegen, einbetten, ablegen. Liefert {k: true} für alles, was fertig ist. Eingebettet wird in Paketen
 * (STORE_EMBED_SLICE_), solange die Zeit des Laufs reicht: die Dauer des nächsten Pakets wird aus den bisherigen
 * geschätzt. Fällt Vertex bei einem Paket aus, bleibt alles Fertige erhalten.
 */
var STORE_EMBED_MS_GUESS_ = 120; // angenommene Zeit je Abschnitt, bis im Lauf gemessen ist
function storeChunks_(store, source, list, s, embedder, report) {
  var cfg = chunkConfig_(s), meta = store.meta(), marker = storeMarker_(s), done = {}, i = 0, stop = '';
  var ms = report.ms || (report.ms = { embed: 0, save: 0, index: 0 });
  while (i < list.length && !stop) {
    var taken = [], texts = [];
    for (; i < list.length; i++) {
      if (Date.now() > report.deadline) { stop = 'Zeit'; break; }
      var chunks = chunkDoc_({ source: source, title: list[i].title, body: list[i].body }, cfg);
      if (embedder && chunks.length > report.embedBudget) { stop = 'Budget'; break; }
      if (embedder && texts.length && texts.length + chunks.length > STORE_EMBED_SLICE_) break; // nächstes Paket
      if (embedder) report.embedBudget -= chunks.length;
      taken.push({ d: list[i], chunks: chunks });
      chunks.forEach(function (ch) { texts.push(ch.embed_text.slice(0, EMBED_CHARS_)); });
    }
    var vecs = null;
    if (embedder && texts.length) {
      // Passt das Paket noch in die Zeit? Geschätzt aus den Paketen dieses Laufs (mit Reserve).
      var per = report.embedded ? ms.embed / report.embedded : STORE_EMBED_MS_GUESS_;
      if (Date.now() + per * texts.length * 1.3 > report.deadline + (report.embedded ? 0 : 30000)) { stop = 'Zeit'; break; }
      var e0 = Date.now();
      try {
        vecs = embedder.embed(texts);
      } catch (exc) {
        if (!(exc instanceof LlmUnavailable)) throw exc;
        report.notes.push('Vektoren fehlen (' + exc.message + '), ' + (Object.keys(done).length ? 'das bis dahin Eingebettete ist gesichert, ' : '') +
          'der nächste Lauf versucht es wieder');
        report.embedFailed = true;
        break;
      } finally {
        ms.embed += Date.now() - e0;
      }
      report.embedded += texts.length;
    }
    var n = 0;
    taken.forEach(function (t) {
      store.putChunks(source, t.d.k, t.chunks.map(function (ch) {
        var v = vecs ? packVector_(vecs[n]) : '';
        n += 1;
        return ch.heads && ch.heads.length ? [ch.chunk_no, ch.heading || '', ch.text, v, ch.heads] : [ch.chunk_no, ch.heading || '', ch.text, v];
      }));
      if (meta.docs[source][t.d.k]) { meta.docs[source][t.d.k].h = t.d.h; meta.docs[source][t.d.k].m = marker; }
      done[t.d.k] = true;
    });
    store.touchMeta();
  }
  if (stop === 'Zeit' && report.notes.indexOf('Zeit knapp, Rest im nächsten Lauf') < 0) report.notes.push('Zeit knapp, Rest im nächsten Lauf');
  return done;
}

/**
 * Eingeschränkte Inhalte: aus dem Speicher (samt Karte) und auf die Sperrliste (Access.gs), damit auch ältere
 * Indexfassungen und der Cache sie nicht mehr zeigen. Wieder offene Inhalte (open) werden ausgetragen; von Hand
 * Gesperrtes bleibt. Läuft unter der Sperre des Abgleichs.
 */
function storeRestrict_(c, store, source, hidden, open) {
  var blocked = (c.settings.blocked || { keys: {} }).keys, pre = source + ':';
  var add = hidden.map(function (k) { return pre + k; }), back = open.map(function (k) { return pre + k; }).filter(function (k) { return blocked[k] === 's'; });
  if (add.length || back.length) {
    accessUpdateBlock_(add, back, 's');
    add.forEach(function (k) { blocked[k] = blocked[k] === 'm' ? 'm' : 's'; });
    back.forEach(function (k) { delete blocked[k]; });
  }
  var drop = hidden.filter(function (k) { return store.meta().docs[source][k]; });
  if (drop.length) store.drop(source, drop);
  if (source === 'jira' && hidden.length) {
    var cards = cardsRead_(store), n = 0;
    hidden.forEach(function (k) { if (cards.cards[k]) { delete cards.cards[k]; n += 1; } });
    if (n) store.write_(CARDS_FILE_, cards);
  }
}

/** Was ein Vollabgleich entfernen würde: gespeicherte Einträge, die in keys (dem vollständigen Bestand) fehlen. */
function storeGone_(store, source, keys) {
  var keep = {};
  keys.forEach(function (k) { keep[k] = true; });
  var gone = Object.keys(store.meta().docs[source]).filter(function (k) { return !keep[k]; });
  for (var n = 0; n < STORE_SHARDS_[source]; n++) {
    Object.keys(store.shard(source, n).docs).forEach(function (k) { if (!keep[k] && gone.indexOf(k) < 0) gone.push(k); });
  }
  return gone;
}

/**
 * Löschschutz: Würde ein Vollabgleich mehr als PRUNE_MAX_SHARE_ des Bestands (mindestens PRUNE_MAX_MIN_) auf einmal
 * entfernen, deutet das eher auf eine unvollständige Antwort (Rechte, Filter, Portal) als auf echtes Löschen. Dann wird
 * nichts entfernt, der Lauf meldet es, und erst loeschenFreigeben() erlaubt es einmal (24 Stunden gültig).
 */
var PRUNE_MAX_SHARE_ = 0.2;
var PRUNE_MAX_MIN_ = 20;
var PRUNE_OK_PROP_ = 'REQALIGN_LOESCHEN_OK';
function storePruneGuarded_(store, source, keys, report) {
  var gone = storeGone_(store, source, keys), known = Object.keys(store.meta().docs[source]).length;
  var limit = Math.max(PRUNE_MAX_MIN_, Math.ceil(known * PRUNE_MAX_SHARE_));
  if (gone.length > limit && !pruneApproved_()) {
    report.prune_blocked = report.prune_blocked || {};
    report.prune_blocked[source] = gone.length;
    report.notes.push(source + ': Vollabgleich würde ' + gone.length + ' von ' + known + ' Einträgen entfernen; zur Sicherheit angehalten (prüfen, dann loeschenFreigeben)');
    return 0;
  }
  store.drop(source, gone);
  return gone.length;
}

function pruneApproved_() {
  var props = PropertiesService.getScriptProperties(), at = props.getProperty(PRUNE_OK_PROP_);
  if (!at) return false;
  props.deleteProperty(PRUNE_OK_PROP_); // gilt genau einmal
  return Date.now() - new Date(at).getTime() < 24 * 3600000;
}

/** Im Editor: erlaubt dem nächsten Vollabgleich einmal, auch viele Einträge zu entfernen (nach Prüfung). */
function loeschenFreigeben() {
  PropertiesService.getScriptProperties().setProperty(PRUNE_OK_PROP_, new Date().toISOString());
  Logger.log('Der nächste Vollabgleich (abgleichVoll) darf einmal auch viele Einträge entfernen. Gilt 24 Stunden.');
}

function storeSyncJira_(c, store, prev, full, runAt, report) {
  var reader = new JiraRestReader(c.settings);
  if (!full && prev.mark) reader.since = Math.ceil((runAt - new Date(prev.mark)) / 60000) + STORE_OVERLAP_MINUTES_;
  var all = jiraSyncRows_(reader);
  // Tickets mit Sicherheitsstufe kommen nicht in den Speicher (die App zeigt allen, was der PAT sieht); wird ein Ticket
  // nachträglich eingeschränkt, fliegt es sofort raus, nicht erst beim Vollabgleich.
  var rows = all.filter(function (i) { return !i.restricted; });
  var hidden = all.filter(function (i) { return i.restricted; }).map(function (i) { return i.key; });
  storeRestrict_(c, store, 'jira', hidden, rows.map(function (i) { return i.key; }));
  storeUpsert_(store, 'jira', rows.map(function (i) {
    return { k: i.key, title: i.summary, body: i.description, url: i.url, status: i.status, res: i.resolution,
      stream: i.stream || (i.board_scope && i.board_scope !== 'adfcr' ? i.board_scope : null), epic: i.epic, updated: i.updated,
      dups: i.dups, rel: i.rel };
  }), c.settings, storeSyncEmbedder_(c), report);
  var gone = full ? storePruneGuarded_(store, 'jira', rows.map(function (r) { return r.key; }), report) : 0;
  report.jira = rows.length;
  return { mark: runAt, last_run: runAt, last_full: full ? runAt : prev.last_full, ok: true,
    note: (full ? 'Vollabgleich' : 'Teilabgleich') + ': ' + rows.length + ' Tickets' + (gone ? ', ' + gone + ' entfernt' : '') + (hidden.length ? ', ' + hidden.length + ' mit Sicherheitsstufe ausgelassen' : ''),
    row_count: Object.keys(store.meta().docs.jira).length };
}

function storeSyncConfluence_(c, store, prev, full, runAt, report) {
  var s = c.settings, rest = new ConfluenceRest(s), calls0 = PERF_.fetches;
  var via = s.confluenceApiBase ? 'über das API-Portal' : 'direkt aus Confluence';
  var keep = function (note) {
    return { mark: prev.mark, last_run: runAt, last_full: prev.last_full, ok: true, note: note, row_count: Object.keys(store.meta().docs.confluence).length };
  };
  // Harte Grenze für das API-Portal: ab 80 % des Monatslimits keine Abrufe mehr, dazu eine Tagesgrenze.
  var budget = portalBudget_(store, s, runAt);
  if (budget.calls <= 0) { report.notes.push('confluence: ' + budget.reason); return keep(budget.reason); }
  // Vollabgleich in Etappen: der Stand (Position, gesehene Seiten) liegt in reqalign-sync.json. Läuft einer, geht er
  // weiter; entfernt wird erst, wenn alle Bereiche vollständig gelesen sind.
  var syncFile = store.read_(SYNC_FILE_) || {}, pass = syncFile.confluence || null;
  full = full || !prev.mark || !!pass;
  var pages, complete = true;
  try {
    if (full) {
      pass = pass || { started: runAt.toISOString(), cursor: null, seen: [] };
      // Lesen höchstens bis STORE_READ_RESERVE_ vor dem Ende des Laufs: der Rest bleibt fürs Einbetten und Speichern,
      // die nächste Etappe liest ab derselben Stelle weiter.
      var got = rest.pagesFrom(pass.cursor, budget.calls, report.deadline ? report.deadline - STORE_READ_RESERVE_ * 1000 : 0);
      pages = got.pages; pass.cursor = got.cursor; complete = got.cursor === null;
    } else {
      // Teilabgleich: nur Seiten, die seit dem letzten Lauf geändert wurden (Tag davor mit, wegen der Zeitzone).
      pages = rest.changedSince(new Date(new Date(prev.mark).getTime() - 36 * 3600000));
    }
  } finally {
    // Auch bei einem Abbruch mitten im Lesen zählen die Anfragen fürs Portal-Limit.
    if (s.confluenceApiBase) storeCountCalls_(store, PERF_.fetches - calls0, runAt);
  }
  // Seiten mit Leserechten (auf der Seite oder geerbt von einer Elternseite) kommen nicht in den Speicher. Geerbt:
  // eine Elternseite ist in diesem Lauf eingeschränkt oder steht schon auf der Sperrliste. Gespeicherte Unterseiten
  // einer neu eingeschränkten Seite fliegen mit raus, auch wenn sie selbst unverändert sind.
  var blockedNow = {};
  Object.keys(c.settings.blocked ? c.settings.blocked.keys : {}).forEach(function (k) { if (/^confluence:/.test(k)) blockedNow[k.slice(11)] = true; });
  pages.forEach(function (p) { if (p.restricted) blockedNow[p.id] = true; });
  var inherits = function (anc) { return (anc || []).some(function (a) { return blockedNow[a]; }); };
  var known = store.meta().docs.confluence, hiddenP = [], open = [];
  pages.forEach(function (p) { if (p.restricted || inherits(p.anc)) hiddenP.push(p.id); else open.push(p.id); });
  Object.keys(known).forEach(function (id) { if (hiddenP.indexOf(id) < 0 && inherits(known[id].an)) hiddenP.push(id); });
  var unknown = pages.filter(function (p) { return p.rights === false; }).length;
  if (pages.length && unknown === pages.length) {
    throw new SourceUnavailable('Confluence liefert keine Leserechte der Seiten; Abgleich angehalten, damit nichts Eingeschränktes aufgenommen wird');
  }
  storeRestrict_(c, store, 'confluence', hiddenP, open);
  pages = pages.filter(function (p) { return hiddenP.indexOf(p.id) < 0; });
  storeUpsert_(store, 'confluence', pages.map(function (p) {
    return { k: p.id, title: p.title, body: p.body, url: p.url, space: p.space, updated: p.updated || null,
      path: p.path, labels: p.labels, jira_keys: p.jira_keys, anc: p.anc };
  }), s, storeSyncEmbedder_(c), report);
  var gone = 0, step = '';
  if (full) {
    var seen = {};
    pass.seen.concat(pages.map(function (p) { return p.id; })).forEach(function (id) { seen[id] = true; });
    pass.seen = Object.keys(seen);
    if (complete) {
      gone = storePruneGuarded_(store, 'confluence', pass.seen, report);
      syncFile.confluence = null;
    } else {
      syncFile.confluence = pass;
      report.pending = true;
      step = ' (Etappe, ' + pass.seen.length + ' Seiten bisher, geht im nächsten Lauf weiter)';
    }
    store.write_(SYNC_FILE_, syncFile);
  }
  report.confluence = pages.length;
  // Erst nach vollständigem Durchgang gilt er als Vollabgleich; Änderungen seit seinem Beginn holt der nächste Teilabgleich.
  if (full && !complete) return { mark: prev.mark, last_run: runAt, last_full: prev.last_full, ok: true,
    note: 'Vollabgleich' + step + ': ' + pages.length + ' Seiten ' + via, row_count: Object.keys(store.meta().docs.confluence).length };
  return { mark: full ? new Date(pass.started) : runAt, last_run: runAt, last_full: full ? runAt : prev.last_full, ok: true,
    note: (full ? 'Vollabgleich' : 'Teilabgleich') + ': ' + pages.length + ' Seiten ' + via + (gone ? ', ' + gone + ' entfernt' : '') +
      (hiddenP.length ? ', ' + hiddenP.length + ' mit Leserechten ausgelassen' : '') + (unknown ? ', ' + unknown + ' ohne lesbare Leserechte (gesperrt)' : ''),
    row_count: Object.keys(store.meta().docs.confluence).length };
}

var STORE_READ_RESERVE_ = 120; // Sekunden vor Laufende, ab denen der Vollabgleich nicht weiterliest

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

var SYNC_FILE_ = 'reqalign-sync.json';
var PORTAL_RUN_CALLS_ = 120;     // höchstens so viele Portal-Abrufe je Lauf
var PORTAL_STOP_SHARE_ = 0.8;    // ab diesem Anteil des Monatslimits keine Portal-Abrufe mehr
var DIRECT_RUN_CALLS_ = 400;     // ohne Portal (direkt an Confluence): Sicherheitsgrenze je Lauf

/** Wie viele Abrufe dieser Lauf noch darf: Lauf-, Tages- und Monatsgrenze. Liefert {calls, reason}. */
function portalBudget_(store, s, runAt) {
  if (!s.confluenceApiBase) return { calls: DIRECT_RUN_CALLS_, reason: '' };
  var u = storeUsage_(store, runAt) || { today: 0, month: 0, limit: STORE_MONTH_LIMIT_ };
  var stop = Math.floor(STORE_MONTH_LIMIT_ * PORTAL_STOP_SHARE_);
  if (u.month >= stop) {
    return { calls: 0, reason: 'API-Portal: ' + u.month + ' von ' + STORE_MONTH_LIMIT_ + ' Anfragen im Monat verbraucht; Confluence-Abgleich pausiert bis zum Monatswechsel' };
  }
  var d = new Date(runAt), days = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  var perDay = Math.ceil(stop / days) * 2;
  if (u.today >= perDay) return { calls: 0, reason: 'API-Portal: Tagesgrenze von ' + perDay + ' Anfragen erreicht; morgen geht es weiter' };
  return { calls: Math.min(PORTAL_RUN_CALLS_, stop - u.month, perDay - u.today), reason: '' };
}

// ---------- Betrieb: Zustand und Warnungen ----------

var HEALTH_FILE_ = 'reqalign-health.json';
var HEALTH_FAILS_ = 3;          // so viele Läufe in Folge mit Fehler lösen eine Warnung aus
var HEALTH_INDEX_HOURS_ = 30;   // ein älterer Suchindex löst eine Warnung aus

/**
 * Schreibt den Zustand nach jedem Lauf in reqalign-health.json (ohne Inhalte, ohne Geheimnisse: nur Zahlen, Zeiten und
 * die schon bereinigten Hinweise) und bestimmt die Warnungen. Neu ist eine Warnung, wenn sie sich vom letzten Lauf
 * unterscheidet; dann bricht abgleich() am Ende mit einer Meldung ab, und Google schickt der Person, der der
 * Zeitauslöser gehört, die übliche Fehler-Mail. Ohne Schreibrecht für Mail und ohne Fremddienst.
 */
function storeHealth_(store, report, runAt) {
  var prev = null;
  try { prev = store.read_(HEALTH_FILE_); } catch (exc) { if (!(exc instanceof SourceUnavailable)) throw exc; }
  prev = prev || {};
  var fails = report.ok ? 0 : (prev.failures || 0) + 1, alerts = [];
  if (fails >= HEALTH_FAILS_) alerts.push(fails + ' Abgleiche in Folge mit Fehler: ' + report.notes.slice(0, 3).join(' · '));
  Object.keys(report.prune_blocked || {}).forEach(function (src) {
    alerts.push(src + ': Vollabgleich würde ' + report.prune_blocked[src] + ' Einträge entfernen, zur Sicherheit angehalten (prüfen, dann loeschenFreigeben)');
  });
  var usage = storeUsage_(store, runAt);
  if (usage && usage.month >= Math.floor(usage.limit * PORTAL_STOP_SHARE_)) alerts.push('API-Portal: ' + usage.month + ' von ' + usage.limit + ' Anfragen im Monat, Confluence-Abgleich pausiert');
  var built = null;
  try { var act = ixActive_(store); built = act ? act.main.built : null; } catch (exc2) { if (!(exc2 instanceof SourceUnavailable)) throw exc2; }
  if (built && runAt - new Date(built) > HEALTH_INDEX_HOURS_ * 3600000) alerts.push('Suchindex ist älter als ' + HEALTH_INDEX_HOURS_ + ' Stunden (gebaut ' + built + ')');
  var key = alerts.length ? String(storeHash_(alerts.map(function (a) { return a.replace(/\d+/g, '#'); }).join('|'))) : '';
  var docs = store.meta().docs, stock = {};
  RAG_SOURCES_.forEach(function (src) {
    var all = Object.keys(docs[src] || {}), ready = all.filter(function (k) { return docs[src][k].h; }).length;
    stock[src] = { total: all.length, ready: ready };
  });
  var h = { v: 1, at: new Date(runAt).toISOString(), ok: report.ok, failures: fails, index: report.index || null, index_built: built,
    seconds: report.seconds || null, ms: report.ms || null, chain: report.chain || 0, killed: !!report.killed, embedded: report.embedded || 0, stock: stock,
    portal: usage, pending: !!report.pending, notes: report.notes.slice(0, 12).map(function (n) { return String(n).slice(0, 300); }),
    alerts: alerts, alert_key: key, alert_new: !!key && key !== prev.alert_key, last_ok: report.ok ? new Date(runAt).toISOString() : prev.last_ok || null };
  store.write_(HEALTH_FILE_, h);
  return h;
}

function storeAlert_(report) {
  if (report && report.health && report.health.alert_new) {
    throw new Error('Abgleich braucht Aufmerksamkeit: ' + report.health.alerts.join(' | '));
  }
  return report;
}

/**
 * Im Editor: ganzer Stand in einem Blick. Wie weit der Speicher eingebettet ist (je Quelle), ob der Aufbau noch läuft
 * und wann der nächste Lauf kommt, was der letzte Lauf getan hat, welcher Index aktiv ist, Portal und Warnungen.
 */
function betriebZeigen() {
  var c = buildContainer(), store = c.store, h = store ? store.read_(HEALTH_FILE_) : null;
  if (!h) { Logger.log('Noch kein Zustand. Er entsteht mit dem nächsten Abgleich.'); return null; }
  var lines = [], fmt = function (n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); };
  // Speicher je Quelle, frisch aus dem Verzeichnis (nicht aus dem letzten Lauf)
  var docs = store.meta().docs, waitingAll = 0;
  lines.push('Speicher: ' + RAG_SOURCES_.map(function (src) {
    var all = Object.keys(docs[src] || {}), ready = all.filter(function (k) { return docs[src][k].h; }).length;
    waitingAll += all.length - ready;
    return (src === 'jira' ? 'Jira ' : 'Confluence ') + fmt(ready) + ' von ' + fmt(all.length) + ' eingebettet';
  }).join(', ') + (waitingAll ? ', ' + fmt(waitingAll) + ' warten noch' : ', nichts wartet'));
  var next = [];
  try {
    ScriptApp.getProjectTriggers().forEach(function (tr) { next.push(tr.getHandlerFunction()); });
  } catch (e) { /* ohne Berechtigung: nur der Rest */ }
  var weiter = next.indexOf('abgleichWeiter') >= 0;
  lines.push('Aufbau: ' + (h.chain ? 'läuft, ' + h.chain + '. Lauf in Folge (höchstens ' + STORE_CHAIN_MAX_ + ')' : 'kein Aufbau aktiv') +
    (weiter ? ', nächster Lauf ist geplant' : '') + (next.indexOf('abgleich') >= 0 ? ', Zeitauslöser aktiv' : ', kein Zeitauslöser (abgleichEinrichten ausführen)'));
  if (PropertiesService.getScriptProperties().getProperty(STORE_RUN_MARK_)) lines.push('Gerade läuft ein Abgleich (oder der letzte wurde abgebrochen).');
  lines.push('Letzter Lauf ' + h.at + (h.seconds ? ', ' + h.seconds + ' s' + syncTimes_(h) : '') + (h.ok ? ', ohne Fehler' : ', mit Fehler') +
    ', neu eingebettet ' + fmt(h.embedded || 0) + ' Abschnitte' + (h.killed ? ', der Lauf davor wurde abgebrochen' : '') +
    ', zuletzt fehlerfrei ' + (h.last_ok || 'nie') + ', Fehler in Folge ' + (h.failures || 0));
  if (h.notes && h.notes.length) lines.push('Hinweise des letzten Laufs:\n- ' + h.notes.join('\n- '));
  var act = null;
  try { act = ixActive_(store); } catch (exc) { if (!(exc instanceof SourceUnavailable)) throw exc; }
  lines.push(act ? 'Suchindex aktiv: gebaut ' + act.main.built + ', ' + fmt(act.main.docs || 0) + ' Tickets/Seiten' +
      (act.main.waiting ? ' (' + fmt(act.main.waiting) + ' fehlten beim Bau noch)' : '') + (act.delta ? ', mit Änderungen seit dem Bau' : '') +
      (h.index ? '. Letzter Lauf: ' + h.index : '')
    : 'Suchindex: noch keiner aktiv' + (waitingAll ? ', er wird gebaut, sobald nichts mehr wartet' : ', im Editor indexAktualisieren ausführen'));
  lines.push('API-Portal: ' + (h.portal ? h.portal.today + ' heute, ' + h.portal.month + ' im Monat von ' + h.portal.limit : 'nicht genutzt'));
  lines.push(h.alerts && h.alerts.length ? 'Warnungen:\n- ' + h.alerts.join('\n- ') : 'Keine Warnungen.');
  Logger.log(lines.join('\n'));
  return h;
}

/**
 * Merkt den Start eines Laufs in den Skripteigenschaften. Steht beim nächsten Start noch einer da, kam der vorige
 * Lauf nicht bis zum Ende (Google bricht nach 6 Minuten ab): dann liefert die Funktion true.
 */
var STORE_RUN_MARK_ = 'REQALIGN_LAUF';
function storeRunMarkStart_(t0) {
  var props = PropertiesService.getScriptProperties(), prev = props.getProperty(STORE_RUN_MARK_);
  props.setProperty(STORE_RUN_MARK_, String(t0));
  return !!prev;
}
function storeRunMarkEnd_() {
  try { PropertiesService.getScriptProperties().deleteProperty(STORE_RUN_MARK_); } catch (e) { /* nächster Lauf meldet dann einen Abbruch zu viel */ }
}

var STORE_GUARD_MINUTES_ = 7;  // Ersatz-Folgelauf beim Aufbau, falls Google diesen Lauf nach 6 Minuten abbricht
var STORE_RETRY_MINUTES_ = 3;  // nach einem Vertex-Ausfall beim Aufbau: nächster Versuch
var STORE_VX_TRIES_ = 3;       // so viele Vertex-Ausfälle in Folge, dann übernimmt wieder der normale Zeitauslöser

/** Ein Abgleich in den Drive-Speicher. */
function runStoreSync_(c, forceFull) {
  // Nachtlauf (Pruefstand.gs): Bestand und Index bleiben bis zum Ende stehen, damit alle Messungen denselben Stand sehen.
  // Gilt nur für die Zeitauslöser; abgleichVoll im Editor läuft trotzdem. Die Pause endet spätestens nach OV_PAUSE_HOURS_.
  if (!forceFull && ovSyncPaused_()) return { skipped: true, paused: true, ok: true, jira: 0, confluence: '-', embedded: 0, notes: ['Nachtlauf: Abgleich pausiert'] };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    Logger.log('Abgleich läuft schon, dieser Lauf entfällt.');
    return { skipped: true, ok: true, jira: 0, confluence: '-', embedded: 0, notes: [] };
  }
  var t0 = Date.now();
  var report = { jira: 0, confluence: '-', embedded: 0, notes: [], ok: true, pending: false, started: t0,
    embedBudget: STORE_EMBED_PER_RUN_, deadline: t0 + STORE_RUN_SECONDS_ * 1000, ms: { embed: 0, save: 0, index: 0 } };
  var saveTimed = function (store) { var s0 = Date.now(); store.save(); report.ms.save += Date.now() - s0; };
  try {
    if (storeRunMarkStart_(t0)) {
      report.killed = true;
      report.deadline = t0 + STORE_RUN_SECONDS_KILLED_ * 1000;
      report.notes.push('Der vorige Lauf wurde abgebrochen (6-Minuten-Grenze), dieser nimmt sich weniger vor');
    }
    var store = c.store, meta = store.meta(), runAt = new Date();
    var st = meta.state || (meta.state = {});
    // Beim Aufbau: Ersatz-Folgelauf schon jetzt planen. Bricht Google diesen Lauf ab, geht es trotzdem weiter;
    // kommt der Lauf zu Ende, ersetzt storeFollowUp_ ihn.
    if (st.chain > 0) storeFollowUp_(true, report, STORE_GUARD_MINUTES_ * 60000);
    var jiraPrev = st.jira || {};
    var full = forceFull || !jiraPrev.last_full || (runAt - new Date(jiraPrev.last_full)) > STORE_FULL_EVERY_HOURS_ * 3600000;
    var s = c.settings;
    var sources = [['jira', storeSyncJira_]];
    if (s.confluenceApiBase || (s.confluenceUrl && s.confluencePat)) sources.push(['confluence', storeSyncConfluence_]);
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
      // Zwischenstand sichern: scheitert die nächste Quelle oder läuft die Zeit ab, ist diese Arbeit nicht verloren.
      store.touchMeta();
      saveTimed(store);
    });
    store.touchMeta();
    saveTimed(store);
    if (report.pending) report.notes.push('Noch nicht alles zerlegt und eingebettet, geht im nächsten Lauf weiter');
    // Suchindex (IndexBuild.gs) erst, wenn nichts mehr aufs Einbetten wartet: solange sich der Bestand von Lauf zu
    // Lauf ändert, wäre jeder Teil-Index im nächsten Lauf wieder veraltet. Fällt Vertex aus, wird mit dem Vorhandenen
    // gebaut. Ein Fehler hier lässt den alten Index aktiv.
    var building = report.pending && !report.embedFailed, late = false, ix = null;
    if (building) {
      report.notes.push('Index folgt, sobald alles eingebettet ist');
    } else if (Date.now() < t0 + STORE_INDEX_START_SECONDS_ * 1000) {
      var i0 = Date.now();
      try {
        ix = indexBuild_(c, { full: full && !report.pending, deadline: t0 + STORE_INDEX_END_SECONDS_ * 1000 });
        report.index = ix.state;
        report.notes.push(indexSummary_(ix));
      } catch (exc) {
        if (exc instanceof WriteDisabled || exc instanceof ConfigError) throw exc;
        report.notes.push('Index nicht aktualisiert (' + safeFetchMessage_(exc) + '), der alte bleibt aktiv');
      } finally {
        report.ms.index += Date.now() - i0;
      }
    } else {
      late = true;
      report.notes.push('Index im nächsten Lauf (Zeit)');
    }
    // Weiter in einer Minute, solange der Aufbau läuft oder der Index noch fehlt. Nach einem Vertex-Ausfall nach
    // STORE_RETRY_MINUTES_, höchstens STORE_VX_TRIES_ Mal in Folge (dann der normale Zeitauslöser).
    var more = building || (ix && ix.state === 'teilweise') || late, delay = 60000;
    if (report.embedFailed) {
      report.ok = false;
      st.vx_fails = (st.vx_fails || 0) + 1;
      if (report.pending && st.vx_fails < STORE_VX_TRIES_) { more = true; delay = STORE_RETRY_MINUTES_ * 60000; }
    } else if (st.vx_fails) {
      delete st.vx_fails;
    }
    st.chain = more ? (st.chain || 0) + 1 : 0;
    if (more && st.chain > STORE_CHAIN_MAX_) report.notes.push('Aufbau nach ' + STORE_CHAIN_MAX_ + ' Läufen in Folge angehalten, der normale Zeitauslöser macht weiter');
    report.chain = st.chain;
    store.touchMeta();
    report.seconds = Math.round((Date.now() - t0) / 1000);
    report.health = storeHealth_(store, report, runAt);
    saveTimed(store);
    storeFollowUp_(more && st.chain <= STORE_CHAIN_MAX_, report, delay);
    if (full || report.jira) bumpCacheVersion_('jira');
    if (typeof report.confluence === 'number') bumpCacheVersion_('confluence');
  } finally {
    storeRunMarkEnd_();
    lock.releaseLock();
  }
  Logger.log(syncSummary_(report));
  return report;
}

/**
 * Aufbau in Etappen: Wartet nach einem Lauf noch Text aufs Einbetten, startet eine Minute später der nächste Lauf
 * (einmaliger Zeitauslöser abgleichWeiter), statt bis zu 15 Minuten zu warten. Höchstens STORE_CHAIN_MAX_ Läufe
 * hintereinander; fällt Vertex aus, wird nicht nachgelegt (der normale Auslöser versucht es wieder).
 */
var STORE_CHAIN_MAX_ = 40;
var STORE_INDEX_START_SECONDS_ = 240; // Index nur anfangen, wenn der Abgleich bis hier fertig ist
var STORE_INDEX_END_SECONDS_ = 320;   // und spätestens hier aufhören (6-Minuten-Grenze)
function storeFollowUp_(again, report, delayMs) {
  try {
    ScriptApp.getProjectTriggers().forEach(function (tr) {
      if (tr.getHandlerFunction() === 'abgleichWeiter') ScriptApp.deleteTrigger(tr);
    });
    if (again) ScriptApp.newTrigger('abgleichWeiter').timeBased().after(delayMs || 60 * 1000).create();
  } catch (exc) {
    if (report) report.notes.push('Folgelauf nicht geplant (' + safeFetchMessage_(exc) + '), der normale Zeitauslöser macht weiter');
  }
}

var SYNC_TAKTE_ = [15, 30, 60, 120, 240, 360, 720, 1440];

/** Takt aus SYNC_MINUTES: 0 = kein Auslöser, leer oder ungültig = 15 Minuten, sonst der nächste erlaubte Wert. */
function syncMinutes_(s) {
  var raw = String(s.syncMinutes === undefined || s.syncMinutes === null ? '' : s.syncMinutes).trim();
  if (raw === '0') return 0;
  var n = parseInt(raw, 10);
  if (!(n > 0)) return 15;
  for (var i = 0; i < SYNC_TAKTE_.length; i++) if (n <= SYNC_TAKTE_[i]) return SYNC_TAKTE_[i];
  return 1440;
}
function syncTaktText_(m) {
  return m === 0 ? 'Kein Zeitauslöser (SYNC_MINUTES = 0), Abgleich nur von Hand mit abgleich oder abgleichVoll'
    : 'Zeitauslöser ' + (m < 60 ? 'alle ' + m + ' Minuten' : m === 1440 ? 'einmal täglich' : m === 60 ? 'jede Stunde' : 'alle ' + (m / 60) + ' Stunden');
}
/** Setzt den Zeitauslöser für abgleich neu (alte Auslöser weg, neuer nach SYNC_MINUTES). Liefert die Minuten. */
function storeTrigger_(s) {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'abgleich') ScriptApp.deleteTrigger(tr);
  });
  var m = syncMinutes_(s);
  if (m === 0) return 0;
  var t = ScriptApp.newTrigger('abgleich').timeBased();
  if (m < 60) t.everyMinutes(m); else if (m === 1440) t.everyDays(1); else t.everyHours(m / 60);
  t.create();
  return m;
}

/** Im Editor ausführen, nachdem SYNC_MINUTES geändert wurde: stellt nur den Takt um, gleicht nichts ab. */
function taktSetzen() {
  var text = syncTaktText_(storeTrigger_(loadSettings())) + '.';
  Logger.log(text);
  return text;
}

/** Zeitauslöser (Takt aus SYNC_MINUTES) und ein erster Vollabgleich. */
function storeEinrichten_(c) {
  var m = storeTrigger_(c.settings);
  var report = runStoreSync_(c, true);
  Logger.log('Eingerichtet (Speicher im Drive-Ordner). ' + syncTaktText_(m) + '. ' + syncSummary_(report));
  return report;
}

/** Stand des Abgleichs für die Seite „Daten“. */
function storeSyncStatus_(store) {
  var st = store.meta().state || {};
  return ['jira', 'confluence'].filter(function (k) { return st[k]; }).map(function (k) {
    var r = st[k];
    var docs = store.meta().docs[k] || {}, total = 0, waiting = 0;
    Object.keys(docs).forEach(function (id) { total += 1; if (!docs[id].h) waiting += 1; });
    var note = r.note || '';
    if (waiting) note += (note ? ' · ' : '') + 'Aufbau läuft: ' + (total - waiting) + ' von ' + total + ' fertig, der Rest folgt in den nächsten Läufen';
    return { source: k, ok: r.ok, last_run: r.last_run ? new Date(r.last_run) : null, note: note, rows: r.row_count || 0, waiting: waiting };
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
  // Reste früherer Fassungen: beides würde dem Drive-Speicher bzw. dem API-Portal vorgehen.
  ['BQ_DATASET', 'CONFLUENCE_EXPORT_FOLDER_ID'].forEach(function (k) {
    if (String(cur[k] || '').trim()) { props.deleteProperty(k); done.push(k + ' entfernt'); }
  });
  // Eigenschaften entfernter Funktionen: nur aufräumen, wenn nichts Echtes darin steht.
  ['SERVICENOW_URL', 'SERVICENOW_TOKEN', 'DOCS_FOLDER_ID'].forEach(function (k) {
    if (k in cur && (!String(cur[k]).trim() || /^PLATZHALTER/i.test(String(cur[k]).trim()))) { props.deleteProperty(k); done.push(k + ' entfernt'); }
  });
  if (leer('STORE_FOLDER_ID')) {
    var name = (props.getProperty('APP_NAME') || PROPERTY_DEFAULTS.APP_NAME) + ' Speicher';
    props.setProperty('STORE_FOLDER_ID', storeCreateFolder_(name));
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

// ---------- aus dem früheren Mess-Code übernommen (Betrieb braucht sie) ----------

/** Pausiert der Nachtlauf gerade den Abgleich? (Sync.gs) */
function ovSyncPaused_() {
  var v = Number(PropertiesService.getScriptProperties().getProperty('OV_PAUSE_BIS') || 0);
  return v > Date.now();
}

// ---------- Ablauf ----------
