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
function abgleich() { return runStoreSync_(syncContainer_(), false); }

/** Folgelauf beim Aufbau (einmaliger Zeitauslöser, siehe storeFollowUp_). */
function abgleichWeiter() { return abgleich(); }

/** Im Editor: sofort alles neu abgleichen. */
function abgleichVoll() { return runStoreSync_(syncContainer_(), true); }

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
  return 'Abgleich ' + (r.ok ? 'fertig' : 'mit Fehlern') + ': Jira ' + r.jira + ' Tickets, Confluence ' + r.confluence + ' Seiten' +
    ', neu eingebettet ' + r.embedded + ' Abschnitte' + (r.notes.length ? '. Hinweise: ' + r.notes.join(' | ') : '');
}

/** Echter Zeitpunkt als „2026-11-03 14:05“ in der Zeitzone des Skripts. */
function formatLocal_(date) {
  var tz = (typeof Session !== 'undefined' && Session.getScriptTimeZone) ? Session.getScriptTimeZone() : 'Europe/Berlin';
  return Utilities.formatDate(date, tz, "yyyy-MM-dd'T'HH:mm:ss").replace('T', ' ').slice(0, 16);
}

// ---------- Abgleich ----------

/** Fingerabdruck der Einstellungen, mit denen ein Abschnitt zerlegt und eingebettet wurde (Zerlegen plus Embedding-Version). */
function storeMarker_(s) { return chunkMarker_(s) + '|' + (s.embeddings === 'vertex' ? embeddingVersion_(s.vertexEmbeddingModel, s.embeddingDims) : 0); }

/** Nur Vertex (die Vektoren müssen zur Suche passen); ohne Vertex wird ohne Vektoren gespeichert. */
function storeSyncEmbedder_(c) {
  var s = c.settings;
  if (s.embeddings !== 'vertex') return null;
  var e = new VertexEmbedder(s.vertexProjectId, s.vertexLocation, s.vertexEmbeddingModel, s.embeddingDims);
  e.batch = Math.min(e.batch, 12); // lange Texte: so bleibt jedes Paket unter der Token-Grenze je Anfrage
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
    chunks.forEach(function (ch) { texts.push(ch.embed_text.slice(0, EMBED_CHARS_)); });
  }
  var vecs = null;
  if (embedder && texts.length) {
    try {
      vecs = embedder.embed(texts);
      report.embedded += texts.length;
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable)) throw exc;
      report.notes.push('Vektoren fehlen (' + exc.message + '), nächster Lauf versucht es wieder');
      report.embedFailed = true;
      return {};
    }
  }
  var n = 0, done = {};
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
  var gone = full ? storePrune_(store, 'jira', rows.map(function (r) { return r.key; })) : 0;
  report.jira = rows.length;
  return { mark: runAt, last_run: runAt, last_full: full ? runAt : prev.last_full, ok: true,
    note: (full ? 'Vollabgleich' : 'Teilabgleich') + ': ' + rows.length + ' Tickets' + (gone ? ', ' + gone + ' entfernt' : '') + (hidden.length ? ', ' + hidden.length + ' mit Sicherheitsstufe ausgelassen' : ''),
    row_count: Object.keys(store.meta().docs.jira).length };
}

function storeSyncConfluence_(c, store, prev, full, runAt, report) {
  var s = c.settings, rest = new ConfluenceRest(s), calls0 = PERF_.fetches;
  // Teilabgleich: nur Seiten, die seit dem letzten Lauf geändert wurden (Tag davor mit, wegen der Zeitzone).
  var pages = full || !prev.mark ? rest.pages() : rest.changedSince(new Date(new Date(prev.mark).getTime() - 36 * 3600000));
  full = full || !prev.mark;
  var via = s.confluenceApiBase ? 'über das API-Portal' : 'direkt aus Confluence';
  if (s.confluenceApiBase) storeCountCalls_(store, PERF_.fetches - calls0, runAt);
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
  var gone = full ? storePrune_(store, 'confluence', pages.map(function (p) { return p.id; })) : 0;
  report.confluence = pages.length;
  return { mark: runAt, last_run: runAt, last_full: full ? runAt : prev.last_full, ok: true,
    note: (full ? 'Vollabgleich' : 'Teilabgleich') + ': ' + pages.length + ' Seiten ' + via + (gone ? ', ' + gone + ' entfernt' : '') +
      (hiddenP.length ? ', ' + hiddenP.length + ' mit Leserechten ausgelassen' : '') + (unknown ? ', ' + unknown + ' ohne lesbare Leserechte (gesperrt)' : ''),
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

/** Ein Abgleich in den Drive-Speicher. */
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
      store.save();
    });
    store.touchMeta();
    store.save();
    if (report.pending) report.notes.push('Noch nicht alles zerlegt und eingebettet, geht im nächsten Lauf weiter');
    // Suchindex (IndexBuild.gs) im selben Lauf, wenn Zeit bleibt. Ein Fehler hier lässt den alten Index aktiv.
    var started = report.deadline - STORE_RUN_SECONDS_ * 1000, ix = null;
    if (Date.now() < started + STORE_INDEX_START_SECONDS_ * 1000) {
      try {
        ix = indexBuild_(c, { full: full && !report.pending, deadline: started + STORE_INDEX_END_SECONDS_ * 1000 });
        report.index = ix.state;
        report.notes.push(indexSummary_(ix));
      } catch (exc) {
        if (exc instanceof WriteDisabled || exc instanceof ConfigError) throw exc;
        report.notes.push('Index nicht aktualisiert (' + safeFetchMessage_(exc) + '), der alte bleibt aktiv');
      }
    } else {
      report.notes.push('Index im nächsten Lauf (Zeit)');
    }
    var more = (report.pending && !report.embedFailed) || (ix && ix.state === 'teilweise');
    st.chain = more ? (st.chain || 0) + 1 : 0;
    store.touchMeta();
    store.save();
    storeFollowUp_(more && st.chain <= STORE_CHAIN_MAX_, report);
    if (full || report.jira) bumpCacheVersion_('jira');
    if (typeof report.confluence === 'number') bumpCacheVersion_('confluence');
  } finally {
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
function storeFollowUp_(again, report) {
  try {
    ScriptApp.getProjectTriggers().forEach(function (tr) {
      if (tr.getHandlerFunction() === 'abgleichWeiter') ScriptApp.deleteTrigger(tr);
    });
    if (again) ScriptApp.newTrigger('abgleichWeiter').timeBased().after(60 * 1000).create();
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
