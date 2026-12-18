/**
 * Seitensteuerung: nimmt eine Anfrage der Oberfläche (Methode, Pfad, Formularfelder) entgegen und liefert
 * die Daten für eine Seite. Die Oberfläche ruft nur apiRequest() über google.script.run auf.
 *
 * Antwort (als JSON-Text, damit Datumswerte sicher ankommen):
 *   {template, ctx}            Seite anzeigen
 *   {redirect}                 zu einem anderen Pfad wechseln
 *   {json, status}             Daten für ein Skript (Vorschau beim Tippen)
 */

/**
 * Einziger Einstieg für die Oberfläche. Zusätzlich zu den Formularfeldern versteht er:
 *   _etag   Kennung des Stands, den der Browser schon hat. Ist die Seite unverändert, kommt nur {same: true}.
 *   _perf   1 = Messwerte mitschicken (Dauer, Aufrufe an Jira & Co., Cache), für ?perf=1.
 * Jeder Aufruf schreibt „api <Methode> <Pfad> <ms> ms“ ins Ausführungsprotokoll.
 */
function apiRequest(method, path, params) {
  var started = Date.now();
  perfReset_();
  method = String(method || 'GET').toUpperCase();
  path = String(path || '/');
  params = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  var etag = last_(params, '_etag'), wantPerf = last_(params, '_perf') === '1';
  var clean = {};
  Object.keys(params).forEach(function (k) { if (k.charAt(0) !== '_') clean[k] = params[k]; });
  var response;
  try {
    response = route_(method, path, clean);
  } catch (exc) {
    console.error(exc && exc.stack ? exc.stack : exc);
    response = { fatal: exc && exc.message ? exc.message : String(exc) };
  }
  if (method === 'GET' && response.template) {
    response.etag = etagOf_(response);
    if (etag && etag === response.etag) response = { same: true, etag: etag };
  }
  var text = JSON.stringify(response);
  var ms = Date.now() - started;
  if (wantPerf) {
    response.perf = { ms: ms, bytes: text.length, fetches: PERF_.fetches, fetchMs: PERF_.fetchMs, cacheHits: PERF_.cacheHits, cacheMisses: PERF_.cacheMisses };
    text = JSON.stringify(response);
  }
  console.log('api ' + method + ' ' + path + ' ' + ms + ' ms' + (PERF_.fetches ? ' (' + PERF_.fetches + ' Abrufe)' : ''));
  return text;
}

/** Kennung einer Seite ohne die Uhrzeit, damit gleicher Inhalt gleich bleibt. */
function etagOf_(response) {
  var ctx = {};
  Object.keys(response.ctx || {}).forEach(function (k) { if (k !== 'now') ctx[k] = response.ctx[k]; });
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, response.template + '\n' + JSON.stringify(ctx), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(digest.slice(0, 12));
}

function last_(params, key, fallback) {
  var v = params[key];
  if (Array.isArray(v)) v = v.length ? v[v.length - 1] : undefined;
  return v === undefined || v === null ? (fallback === undefined ? '' : fallback) : String(v);
}

function all_(params, key) {
  var v = params[key];
  if (v === undefined || v === null) return [];
  return (Array.isArray(v) ? v : [v]).map(String);
}

function route_(method, path, p) {
  var c = buildContainer();
  var req = { method: method, path: path, params: p, c: c };
  // Zugang vor allem anderen: ohne Freigabe keine Suche, keine Seite, kein Abruf
  var who = viewer_(c);
  if (!mayUse(c.settings, who.email)) {
    return { fatal: 'Kein Zugang: Diese App ist nur für freigegebene Personen. Bitte an die verantwortliche Person wenden.', denied: true };
  }
  c.viewerEmail = who.email; // Bereiche dieser Person gelten für jede Suche (c.access)
  var acct = authCurrentUser_(c, who.email);
  if (acct && !acct.active) return { fatal: 'Dieses Konto ist deaktiviert. Bitte an die verantwortliche Person wenden.', denied: true };
  if (method === 'GET' && path === '/ich') return { json: { email: who.email, name: who.name, role: who.role, admin: !!(acct && acct.admin), konto: !!acct }, status: 200 };
  if (method === 'GET' && path === '/verlauf') return { json: { verlauf: authHistoryGet_(c, who.email), konto: !!acct }, status: 200 };
  if (method === 'POST' && path === '/verlauf') {
    try { return { json: { gespeichert: authHistorySet_(c, who.email, jsonList_(last_(req.params, 'verlauf').slice(0, 450000))) }, status: 200 }; }
    catch (exc) { if (exc.name !== 'ValueError') throw exc; return { json: { error: exc.message }, status: 200 }; }
  }
  if (method === 'GET' && path === '/abgleich') return matchPage_(req, null);
  if (method === 'POST' && path === '/abgleich') return matchRun_(req);
  if (method === 'POST' && path === '/abgleich/vorschau') return matchPreview_(req);
  if (method === 'POST' && path === '/abgleich/folge') return folgeRun_(req);
  if (method === 'POST' && path === '/test') return testRun_(req);
  if (method === 'POST' && path === '/anforderung/chat') return wsRun_(req, wsChat_);
  if (method === 'POST' && path === '/anforderung/kriterien') return wsRun_(req, wsCriteria_);
  if (method === 'GET' && path === '/daten') return mayViewData(c.settings, viewer_(c).role) ? dataPage_(req) : render_(req, 'notfound', {});
  return render_(req, 'notfound', {});
}

// ---------- Angemeldete Person ----------

/** vorname.nachname@… → Vorname Nachname. */
function displayName(email) {
  if (!email) return '';
  var local = email.split('@')[0];
  return local.replace(/_/g, '.').split('.').filter(String).map(function (p) {
    return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
  }).join(' ');
}

/** Live: E-Mail aus der Google-Anmeldung. Mit Testdaten die erste Person aus den Rollen. */
function viewer_(c) {
  var mock = c.settings.dataSource === 'mock', email = '';
  if (mock) email = Object.keys(c.settings.userRoles)[0] || '';
  else { try { email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase(); } catch (e) { email = ''; } }
  email = email || null;
  return { email: email, name: displayName(email) || 'Unbekannt', role: roleFor(c.settings, email) };
}

// ---------- Rahmen ----------

function render_(req, template, ctx) {
  var c = req.c, streamNames = {}; // Stream-Namen kommen aus Jira (schon lesbar); die Oberfläche zeigt sie direkt
  var base = { path: req.path, me: viewer_(c), notices: c.notices, stream_names: streamNames, now: nowLocal() };
  Object.keys(ctx).forEach(function (k) { base[k] = ctx[k]; });
  return { template: template, ctx: base };
}

/** Lädt die Daten eines Blocks; ein Fehler bleibt im Block, statt die ganze Seite zu brechen. */
function block_(fn) {
  try {
    return [fn(), null];
  } catch (exc) {
    if (exc instanceof SourceUnavailable) return [null, exc.message];
    throw exc;
  }
}

// ---------- Seiten ----------

// Schlanke Fassung: Abgleich (Duplikate, ähnliche Tickets, Stream, Ticket-Entwurf) und Datenanalyse. Logik in Rag.gs und Eda.gs.

/** Beispiele, die die Startseite zum Anklicken anbietet. */
var EXAMPLES = [
  ['Mindestbestand für Aktionsartikel', 'Als Disponent möchte ich den Mindestbestand für Aktionsartikel vorübergehend überschreiben, damit die ' +
    'Filiale zum Aktionsstart genug Ware hat. Die Änderung muss nach Aktionsende automatisch zurückgesetzt werden.'],
  ['Gebindegröße nach Lieferantenwechsel', 'Bei Lieferantenwechsel soll die Gebindegröße im Artikelstamm aktualisiert werden. Der Bestellvorschlag ' +
    'soll die neue Gebindegröße bei der Bestellmenge nutzen, damit keine falschen Mengen bestellt werden.'],
  ['Teillieferungen im Wareneingang', 'Im Wareneingang sollen Teillieferungen einer Palette erfasst werden können, damit offene Restmengen ' +
    'sichtbar bleiben. Außerdem soll das Palettenetikett beim Wareneingang gescannt werden. Die offene Restmenge soll automatisch ' +
    'als Nachlieferung beim Lieferanten angefragt werden.']
];

var MATCH_MIN_CHARS_ = 12;

function matchPage_(req, extra) {
  var ctx = { examples: EXAMPLES.map(function (e) { return { label: e[0], text: e[1] }; }), countries: SETTINGS.countries, priorities: SETTINGS.priorities,
    form: { text: '', modus: 'pruefen', country: SETTINGS.countries[0], quellen: RAG_SOURCES_ }, result: null, error: null,
    store: req.c.store ? 'drive' : 'memory', board: countryBoardUrl_(req.c.settings), guideline: TEST_GUIDELINE_, mask: TEST_MASK_, sample: req.c.settings.dataSource === 'mock' };
  Object.keys(extra || {}).forEach(function (k) { ctx[k] = extra[k]; });
  return render_(req, 'abgleich', ctx);
}

var PREVIEW_MIN_CHARS_ = 20;

/** Treffer aus Jira öffnet man im Country-Board (dort sieht man das Ticket im Zusammenhang). Leer, wenn kein Board gesetzt ist. */
function countryBoardUrl_(s) {
  return s.jiraUrl && s.jiraAdfcrBoardId ? s.jiraUrl + '/secure/RapidBoard.jspa?rapidView=' + encodeURIComponent(s.jiraAdfcrBoardId) : '';
}
var PREVIEW_ROWS_ = 4;

/** Vorschau beim Tippen: nur die Suche (ohne Reranker und Sprachmodell), die ähnlichsten Tickets und Seiten. */
function matchPreview_(req) {
  var p = req.params, text = last_(p, 'text').trim().slice(0, 1000);
  if (text.length < PREVIEW_MIN_CHARS_) return { json: { items: [] }, status: 200 };
  var quellen = all_(p, 'quelle').filter(function (x) { return RAG_SOURCES_.indexOf(x) >= 0; });
  var r = block_(function () {
    var found = req.c.retriever.search(text, { sources: quellen.length ? quellen : RAG_SOURCES_ });
    return groupHits_(found.rows, thresholdsFor(found.vector ? found.embedder : 'default'), found, false);
  });
  if (r[1]) return { json: { items: [], error: r[1] }, status: 200 };
  var items = r[0].slice(0, PREVIEW_ROWS_).map(function (h) {
    return { id: h.id, title: h.title, source: h.source, url: h.url, level: h.level };
  });
  return { json: { items: items }, status: 200 };
}

function matchRun_(req) {
  var c = req.c, p = req.params;
  var quellen = all_(p, 'quelle').filter(function (x) { return RAG_SOURCES_.indexOf(x) >= 0; });
  var form = { text: last_(p, 'text').trim().slice(0, 6000), modus: last_(p, 'modus') === 'wunsch' ? 'wunsch' : 'pruefen',
    country: SETTINGS.countries.indexOf(last_(p, 'country')) >= 0 ? last_(p, 'country') : SETTINGS.countries[0],
    quellen: quellen.length ? quellen : RAG_SOURCES_ };
  if (form.text.length < MATCH_MIN_CHARS_) return matchPage_(req, { form: form, error: 'Bitte beschreibe das Anliegen in einem ganzen Satz.' });
  var busy = overloadCheck_(c.viewerEmail, c.settings.dataSource !== 'mock');
  if (busy) return matchPage_(req, { form: form, error: busy });
  var details = last_(p, 'ergaenzung').trim().slice(0, 2000);
  var r = block_(function () { return ragAnalyse_(c, form.text, form.modus, { sources: form.quellen, country: form.country, details: details }); });
  // Werkstatt: das Ticket als Felder, die erste Frage des Trichters und die Prüfung je Feld
  var res = r[0], tw = c.ticketWriter && c.ticketWriter.last;
  if (res && res.draft && tw) {
    var ws = wsState_(wsFromDraft_(tw, res, refsOf_(res.points)), {});
    res.draft.ticket = ws.ticket; res.draft.ask = ws.ask; res.draft.ticket_issues = ws.issues; res.draft.ticket_markup = ws.markup; res.draft.ticket_html = ws.html;
  }
  return matchPage_(req, { form: form, result: r[0], error: r[1] });
}

/** Liest eine Liste, die die Oberfläche als JSON-Text schickt; alles andere wird zur leeren Liste. */
function jsonList_(text) {
  try { var v = JSON.parse(String(text || '[]')); return Array.isArray(v) ? v : []; } catch (exc) { return []; }
}

/** Folgefrage zum gezeigten Ergebnis (Answer.gs → folgeFrage_): gleicher Zugang und Überlastschutz wie der Abgleich; es wird nichts gespeichert. */
function folgeRun_(req) {
  var c = req.c, p = req.params;
  var busy = overloadCheck_(c.viewerEmail, c.settings.dataSource !== 'mock');
  if (busy) return { json: { error: busy }, status: 200 };
  try {
    return { json: folgeFrage_(c, { frage: last_(p, 'frage'), wunsch: last_(p, 'wunsch').slice(0, 6000), tickets: jsonList_(last_(p, 'tickets').slice(0, 4000)),
      verlauf: jsonList_(last_(p, 'verlauf').slice(0, 20000)), direkt: last_(p, 'direkt') === '1' }), status: 200 };
  } catch (exc) {
    if (exc.name !== 'ValueError') throw exc;
    return { json: { error: exc.message }, status: 200 };
  }
}

/** Ticket-Werkstatt (Werkstatt.gs): gleicher Zugang und Überlastschutz; es wird nichts gespeichert. */
function wsRun_(req, fn) {
  var c = req.c, p = req.params;
  var busy = overloadCheck_(c.viewerEmail, c.settings.dataSource !== 'mock');
  if (busy) return { json: { error: busy }, status: 200 };
  try {
    return { json: fn(c, { ticket: last_(p, 'ticket').slice(0, 40000), nachricht: last_(p, 'nachricht'), verlauf: last_(p, 'verlauf').slice(0, 20000), frage: last_(p, 'frage') }), status: 200 };
  } catch (exc) {
    if (exc.name !== 'ValueError') throw exc;
    return { json: { error: exc.message }, status: 200 };
  }
}

/** Testfälle aus bestätigten Kriterien. Gleicher Zugang und gleicher Überlastschutz wie der Abgleich; es wird nichts gespeichert. */
function testRun_(req) {
  var c = req.c, p = req.params;
  var busy = overloadCheck_(c.viewerEmail, c.settings.dataSource !== 'mock');
  if (busy) return { json: { error: busy }, status: 200 };
  try {
    return { json: testsDerive_(c, { text: last_(p, 'text'), criteria: jsonList_(last_(p, 'kriterien').slice(0, 20000)),
      parts: jsonList_(last_(p, 'teile').slice(0, 8000)), guideline: last_(p, 'leitlinie') }), status: 200 };
  } catch (exc) {
    if (exc.name !== 'ValueError') throw exc;
    return { json: { error: exc.message }, status: 200 };
  }
}

/**
 * Überlastschutz vor jeder Auswertung: je Person höchstens OVERLOAD_PER_PERSON_ in einer Minute, insgesamt höchstens
 * OVERLOAD_TOTAL_ (Apps Script schafft rund 30 gleichzeitige Ausführungen; lieber sofort eine klare Meldung als
 * Warteschlange und Abbruch nach 6 Minuten). Zähler im Script-Cache je Minute; sie sind nicht streng atomar, die
 * Grenze ist also ungefähr. Mit Testdaten (keine Kosten bei Vertex) gilt nur die Gesamtgrenze. Liefert eine Meldung oder ''.
 */
var OVERLOAD_PER_PERSON_ = 10;
var OVERLOAD_TOTAL_ = 300;
function overloadCheck_(email, perPerson) {
  var cache = CacheService.getScriptCache(), minute = Math.floor(Date.now() / 60000);
  var who = 'ol:' + minute + ':' + storeHash_(String(email || 'anon')), all = 'ol:' + minute + ':*';
  var got = {};
  try { got = cache.getAll([who, all]) || {}; } catch (e) { return ''; } // Cache weg: lieber bedienen als sperren
  var mine = +(got[who] || 0), total = +(got[all] || 0);
  if (perPerson && mine >= OVERLOAD_PER_PERSON_) return 'Du hast in der letzten Minute schon ' + mine + ' Abgleiche gestartet. Bitte warte einen Moment.';
  if (total >= OVERLOAD_TOTAL_) return 'Gerade sind sehr viele Abgleiche gleichzeitig unterwegs. Bitte versuche es in einer Minute noch einmal.';
  try { var put = {}; put[who] = String(mine + 1); put[all] = String(total + 1); cache.putAll(put, 120); } catch (e) { /* ohne Zähler weiter */ }
  return '';
}

/** Datenanalyse: teuer (mehrere Abfragen), deshalb 30 Minuten im Cache; ?neu=1 rechnet neu. */
function dataPage_(req) {
  var c = req.c;
  var cache = CacheService.getScriptCache();
  var key = 'eda:' + (c.store ? 'drive' : 'mem') + ':' + cacheVersion_(cache, 'jira') + ':' + cacheVersion_(cache, 'confluence') + ':' + chunkMarker_(c.settings).length + chunkConfig_(c.settings).chars +
    ':' + c.access.fingerprint(); // Sperrliste und Bereiche: nie einen Bericht mit inzwischen gesperrten Inhalten zeigen
  var report = null, error = null;
  if (last_(req.params, 'neu') !== '1') {
    try { report = JSON.parse(cache.get(key) || 'null'); } catch (e) { report = null; }
  }
  if (!report) {
    var r = block_(function () { return edaReport_(c); });
    report = r[0]; error = r[1];
    if (report) { report.at = nowLocal(); try { cache.put(key, JSON.stringify(report), 1800); } catch (e) { /* zu groß: ohne Cache */ } }
  }
  var sync = [];
  if (c.store) {
    var st = block_(function () { return storeSyncStatus_(c.store); });
    sync = (st[0] || []).map(function (x) { return { source: x.source, ok: x.ok, at: x.last_run ? formatLocal_(x.last_run) : '', note: x.note, rows: x.rows }; });
    if (st[1] && !error) error = st[1];
  }
  var usage = c.store ? block_(function () { return storeUsage_(c.store); })[0] : null;
  var evaluation = c.store ? block_(function () { return evalSummary_(c.store); })[0] : null;
  return render_(req, 'daten', { report: report, error: error, sync: sync, usage: usage, evaluation: evaluation, store: c.store ? 'drive' : 'memory' });
}
