/**
 * Adapter für alle externen Systeme. Die Services kennen nur diese Schnittstellen:
 *
 *   Jira:        searchIssues(), dashboardIssues(), countryIssues()
 *   Confluence:  pages(), changedSince(date)
 *
 * Für jedes System gibt es eine Live-Variante (REST über UrlFetchApp, PAT als Bearer) und eine Mock-Variante
 * (MockData.gs). Welche genutzt wird, entscheidet allein buildContainer() anhand von DATA_SOURCE.
 *
 * Datenobjekte:
 *   Issue    {key, summary, description, status, reporter, updated, url, stream, epic, issue_type, created, resolved, board_scope}
 *   Page     {id, title, body, space, url}
 * Zeiten sind Date-Objekte (siehe parseTime in Util.gs).
 */

// ---------- HTTP ----------

/**
 * Nur-Lesen-Sperre, fest im Code (keine Skripteigenschaft kann sie lockern): Jira, Confluence und jede
 * andere Adresse bekommen ausschließlich GET. Ausnahmen: Vertex AI (Gemini und Embeddings), das Anfragen technisch
 * per POST erwartet, und der Reranker von Vertex (Ranking API, genau eine Adresse).
 * Jeder HTTP-Aufruf der App läuft hier durch (requestJson und das parallele Einbetten in Embedding.gs).
 */
var READ_ONLY_POST_HOST_ = /^https:\/\/([a-z0-9-]+-)?aiplatform\.googleapis\.com\//;
// Reranker (Vertex AI Ranking API): nur die Methode „rank“. Sie bewertet Texte und ändert nichts.
var RANKING_URL_ = /^https:\/\/discoveryengine\.googleapis\.com\/v1\/projects\/[a-z0-9.:-]+\/locations\/global\/rankingConfigs\/default_ranking_config:rank$/;
function assertReadOnly_(method, url) {
  var m = String(method || '').toUpperCase();
  if (m === 'GET') return;
  if (m === 'POST' && READ_ONLY_POST_HOST_.test(String(url))) return;
  if (m === 'POST' && RANKING_URL_.test(String(url))) return;
  throw new WriteDisabled('Nur-Lesen-Sperre: ' + m + ' an ' + String(url).split('?')[0].replace(/^(https?:\/\/[^/]+).*$/, '$1') + ' ist verboten.');
}

/** Mehrere GET-Abrufe gleichzeitig (nur für den Lasttest gegen die eigene Web-App). Liefert [{code, text}]. */
function fetchAllGet_(urls, headers) {
  urls.forEach(function (url) { assertReadOnly_('GET', url); });
  return UrlFetchApp.fetchAll(urls.map(function (url) { return { url: url, method: 'get', headers: headers || {}, muteHttpExceptions: true, followRedirects: true }; }))
    .map(function (r) { return { code: r.getResponseCode(), text: r.getContentText() }; });
}

/** Gemeinsamer HTTP-Aufruf. Fehler werden zu errorType (Standard: SourceUnavailable). */
/*
 * Replay für Messläufe (Pruefstand.gs: eine kleine Änderung soll nicht alle KI-Aufrufe neu auslösen): Während ein Fall des Prüfsatzes
 * geprüft wird, steht in REPLAY_ ein Speicher mit den Gemini-Antworten dieses Falls aus früheren Läufen. Dieselbe Anfrage (gleiches
 * Modell, gleicher Prompt, gleiche Einstellungen; der zufällige Prompt-Begrenzer zählt nicht) wird daraus beantwortet und kostet
 * nichts. Ändert sich eine Regel im Code, kommen alle Antworten aus dem Speicher; ändert sich ein Prompt, wird nur dieser neu gefragt.
 * Gespeichert wird nur eine Antwort mit Text, nie ein Fehler. Außerhalb des Prüfsatzes ist REPLAY_ immer null.
 */
var REPLAY_ = null;
var REPLAY_NONCE_ = /[A-Z][a-p]{24}/g; // promptNonce_ (Util.gs): Buchstabe + 24 Zeichen aus a–p
function replayKey_(url, json) {
  var u = String(url || '').split('?')[0];
  if (!REPLAY_ || !/:generateContent$/.test(u)) return '';
  return textHash_(u.replace(/^.*\/models\//, '') + '|' + JSON.stringify(json === undefined ? null : json).replace(REPLAY_NONCE_, 'N'));
}
function replayGet_(k) {
  if (!k || !REPLAY_ || !Object.prototype.hasOwnProperty.call(REPLAY_.map, k)) return null;
  REPLAY_.hits += 1;
  return JSON.parse(JSON.stringify(REPLAY_.map[k]));
}
function replayPut_(k, data) {
  if (!k || !REPLAY_) return;
  var text;
  try { text = data.candidates[0].content.parts[0].text; } catch (e) { return; }
  if (typeof text !== 'string') return;
  if (!Object.prototype.hasOwnProperty.call(REPLAY_.map, k)) REPLAY_.miss += 1;
  REPLAY_.map[k] = { candidates: [{ content: { parts: [{ text: text }] } }] }; // ohne Token-Zähler: eine Antwort aus dem Speicher kostet nichts
  REPLAY_.dirty = true;
}

function requestJson(method, url, options) {
  options = options || {};
  assertReadOnly_(method, url);
  var rk = method === 'POST' ? replayKey_(url, options.json) : '';
  if (rk) { var kept = replayGet_(rk); if (kept) return kept; }
  var ErrorType = options.error || SourceUnavailable;
  var host = url.split('?')[0]; // nie Query-Parameter melden (könnten Tokens enthalten)
  if (options.params) {
    var q = Object.keys(options.params).map(function (k) {
      return encodeURIComponent(k) + '=' + encodeURIComponent(options.params[k]);
    }).join('&');
    url += (url.indexOf('?') >= 0 ? '&' : '?') + q;
  }
  var req = { method: method.toLowerCase(), headers: options.headers || {}, muteHttpExceptions: true, followRedirects: true };
  if (options.json !== undefined) {
    req.contentType = 'application/json';
    req.payload = JSON.stringify(options.json);
  }
  // Lesen wird bei vorübergehenden Fehlern (429, 502–504, Netz) bis zu zweimal wiederholt,
  // mit wachsender, zufälliger Wartezeit. Schreiben nie, damit nichts doppelt angelegt wird.
  var retries = options.retries !== undefined ? options.retries : (method === 'GET' ? 2 : 0);
  // Vertex (Gemini, Ranking): eine Anfrage, die nur liest, darf nach Überlast (429/503) einmal kurz wiederholt werden,
  // solange die Frist reicht (quickRetry). Sonst fiele die App still auf einen schwächeren Weg zurück.
  var quick = !!options.quickRetry, retried = false;
  var resp, code;
  for (var attempt = 0; ; attempt++) {
    var t0 = Date.now();
    PERF_.fetches++;
    try {
      resp = UrlFetchApp.fetch(url, req);
      code = resp.getResponseCode();
    } catch (exc) {
      PERF_.fetchMs += Date.now() - t0;
      if (attempt < retries) { backoff_(attempt); continue; }
      throw new ErrorType(method + ' ' + host + ' fehlgeschlagen: ' + safeFetchMessage_(exc));
    }
    PERF_.fetchMs += Date.now() - t0;
    if (attempt < retries && TRANSIENT_CODES_.indexOf(code) >= 0) { backoff_(attempt); continue; }
    if (quick && QUICK_RETRY_CODES_.indexOf(code) >= 0 && quickRetryAllowed_()) {
      quick = false; retried = true; PERF_.vx.retries += 1;
      Utilities.sleep(QUICK_RETRY_MS_[0] + Math.round(Math.random() * (QUICK_RETRY_MS_[1] - QUICK_RETRY_MS_[0])));
      continue;
    }
    break;
  }
  if (retried && code >= 200 && code < 300) PERF_.vx.retry_ok += 1;
  if (code < 200 || code >= 300) {
    throw new ErrorType(method + ' ' + host + ' antwortete mit HTTP ' + code + errorDetail_(resp));
  }
  var data;
  try {
    data = JSON.parse(resp.getContentText());
  } catch (e) {
    throw new ErrorType(method + ' ' + host + ' lieferte kein JSON' + notJsonDetail_(method, url, req, resp));
  }
  if (rk) replayPut_(rk, data);
  return data;
}

/**
 * Warum kam kein JSON? Meist eine Anmeldeseite (SSO), weil der PAT nicht angenommen wird, oder eine Weiterleitung
 * auf einen anderen Pfad (z. B. /confluence). Nennt den Seitentitel und, nur bei GET, das Weiterleitungsziel
 * (ein zweiter Abruf ohne Weiterleitung, ohne Query-Teil gemeldet).
 */
function notJsonDetail_(method, url, req, resp) {
  var parts = [];
  try {
    var m = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(String(resp.getContentText() || ''));
    if (m) parts.push('Seite „' + m[1].replace(/\s+/g, ' ').trim() + '“');
  } catch (e) { /* egal */ }
  if (method === 'GET') {
    try {
      assertReadOnly_('GET', url);
      var probe = UrlFetchApp.fetch(url, { method: 'get', headers: req.headers, muteHttpExceptions: true, followRedirects: false });
      var code = probe.getResponseCode();
      var headers = probe.getHeaders ? probe.getHeaders() : {};
      var loc = headers.Location || headers.location || '';
      if (code >= 300 && code < 400 && loc) parts.push('leitet weiter nach ' + String(loc).split(/[?#]/)[0]);
      else parts.push('HTTP ' + code + ' ohne Weiterleitung');
    } catch (e) { /* egal */ }
  }
  return parts.length ? ' (' + safeFetchMessage_({ message: parts.join(', ') }) + ')' : '';
}

/**
 * Mehrere Abrufe gleichzeitig (UrlFetchApp.fetchAll), gleiche Sperre wie requestJson: nur GET (bzw. POST an Vertex).
 * items: [{url, params, json}]. Liefert die JSON-Antworten in derselben Reihenfolge. Fehlt eine, wird sie einzeln
 * wiederholt. options.settle: ein Fehler kommt als Eintrag zurück (Fehlerobjekt), statt alles abzubrechen.
 */
function requestJsonAll(method, items, options) {
  options = options || {};
  var ErrorType = options.error || SourceUnavailable;
  // Replay: was im Speicher steht, kommt von dort; nur der Rest geht an Vertex (siehe REPLAY_)
  if (REPLAY_ && method === 'POST') {
    var kept = items.map(function (it) { return replayGet_(replayKey_(it.url, it.json)); }), miss = [];
    kept.forEach(function (x, n) { if (!x) miss.push(n); });
    if (miss.length < items.length) {
      var got = miss.length ? requestJsonAll(method, miss.map(function (n) { return items[n]; }), options) : [];
      miss.forEach(function (n, j) { kept[n] = got[j]; });
      return kept;
    }
  }
  var reqs = items.map(function (it) {
    var url = it.url;
    if (it.params) {
      url += (url.indexOf('?') >= 0 ? '&' : '?') + Object.keys(it.params).map(function (k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(it.params[k]);
      }).join('&');
    }
    assertReadOnly_(method, url);
    var req = { url: url, method: method.toLowerCase(), headers: options.headers || {}, muteHttpExceptions: true, followRedirects: true };
    if (it.json !== undefined) { req.contentType = 'application/json'; req.payload = JSON.stringify(it.json); }
    return req;
  });
  var one = function (it) { return requestJson(method, it.url, { headers: options.headers, params: it.params, json: it.json, error: ErrorType, quickRetry: options.quickRetry }); };
  if (options.settle) { // Fehler je Eintrag zurückgeben statt werfen
    var safe = one;
    one = function (it) { try { return safe(it); } catch (exc) { if (!(exc instanceof ErrorType)) throw exc; return exc; } };
  }
  if (reqs.length === 1) return [one(items[0])];
  var t0 = Date.now(), resps;
  PERF_.fetches += reqs.length;
  try { resps = UrlFetchApp.fetchAll(reqs); } catch (exc) { resps = []; }
  PERF_.fetchMs += Date.now() - t0;
  return items.map(function (it, n) {
    var r = resps[n], code = r ? r.getResponseCode() : 0;
    if (code >= 200 && code < 300) {
      try { var d = JSON.parse(r.getContentText()); if (REPLAY_ && method === 'POST') replayPut_(replayKey_(it.url, it.json), d); return d; } catch (e) { /* unten einzeln */ }
    }
    return one(it); // einzeln mit Wiederholung
  });
}

/** Erste Zeile der Fehlermeldung, ohne Query-Teile von Adressen (dort könnten Tokens stehen). */
/**
 * Begründung aus der Fehlerantwort, damit man sieht, WARUM (z. B. Jira: „Das Projekt ADF existiert nicht“).
 * Jira: errorMessages/errors, Confluence: message. Gekürzt und ohne Tokens.
 */
function errorDetail_(resp) {
  var text = '';
  try { text = String(resp.getContentText() || ''); } catch (e) { return ''; }
  var parts = [];
  try {
    var d = JSON.parse(text);
    if (d && Array.isArray(d.errorMessages)) parts = parts.concat(d.errorMessages);
    if (d && d.errors && typeof d.errors === 'object') Object.keys(d.errors).forEach(function (k) { parts.push(k + ': ' + d.errors[k]); });
    if (d && typeof d.message === 'string') parts.push(d.message);
    if (d && d.error && typeof d.error.message === 'string') parts.push(d.error.message);
  } catch (e) {
    if (/<html|<!doctype/i.test(text)) parts.push('Antwort ist eine HTML-Seite (Anmeldeseite oder Proxy statt Jira-API?)');
  }
  var msg = parts.map(String).join(' | ').replace(/\s+/g, ' ').trim();
  return msg ? ': ' + safeFetchMessage_({ message: msg }).slice(0, 240) : '';
}

function safeFetchMessage_(exc) {
  var msg = exc && exc.message ? String(exc.message).split('\n')[0] : 'Netzwerkfehler';
  return msg
    .replace(/(\/\/)[^\/@\s"']+@/g, '$1') // Zugangsdaten in Adressen (https://nutzer:passwort@host)
    .replace(/(https?:\/\/[^\s?#"']+)[?#][^\s"']*/g, '$1') // Query-Teil
    .replace(/\b((?:access_)?token|key|api_?key|pat|password|secret|sig)=[^&\s"']*/gi, '$1=…')
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/=-]+/gi, 'Bearer …')
    .slice(0, 300);
}

var TRANSIENT_CODES_ = [429, 502, 503, 504];
var QUICK_RETRY_CODES_ = [429, 503];
var QUICK_RETRY_MS_ = [300, 800];   // Wartezeit vor der einen kurzen Wiederholung (zufällig in diesem Bereich)
var QUICK_RETRY_MAX_ = 4;           // höchstens so viele kurze Wiederholungen je Ausführung (Dauerüberlast: nicht weiter warten)

/** Kurze Wiederholung erlaubt? Nicht über die Grenze je Ausführung und nicht, wenn die Etappe einer Messung gleich endet. */
function quickRetryAllowed_() {
  if (PERF_.vx.retries >= QUICK_RETRY_MAX_) return false;
  var end = typeof QUAL_DEADLINE_ !== 'undefined' && QUAL_DEADLINE_ ? +QUAL_DEADLINE_ : 0; // Zahl oder Frist-Objekt (Ranking-Lauf)
  return !end || Date.now() + 2 * QUICK_RETRY_MS_[1] < end;
}

/** Wartezeit vor einer Wiederholung: 0,4 s, 1,2 s … mit ±50 % Zufall gegen gleichzeitige Wiederholungen. */
function backoff_(attempt) {
  var base = 400 * Math.pow(3, attempt);
  Utilities.sleep(Math.round(base * (0.5 + Math.random())));
}

function bearer_(token, extra) {
  var h = { Accept: 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
  return h;
}

function requireUrl_(url, name) {
  if (!url) throw new SourceUnavailable(name + ' ist nicht konfiguriert (Script Property ' + name + ' fehlt oder ist ein Platzhalter)');
  return url.replace(/\/+$/, '');
}

function cloneIssue_(issue, changes) {
  var copy = {};
  Object.keys(issue).forEach(function (k) { copy[k] = issue[k]; });
  Object.keys(changes).forEach(function (k) { copy[k] = changes[k]; });
  return copy;
}

// ---------- Jira (Server/Data Center, PAT als Bearer). Lesen aktiv, Schreiben per Schalter ----------

var JIRA_FIELDS_ = 'summary,description,status,reporter,updated,created,resolutiondate,resolution,security,components,issuetype,issuelinks';

function JiraRestReader(s) {
  this.s = s;
  this.ids = null; // Kennungen der Felder für Epic und Stream, siehe fieldIds_
  this.max = 500;
  this.since = null; // Minuten: nur Tickets, die sich seitdem geändert haben (Teilabgleich)
}
JiraRestReader.prototype.base_ = function () { return requireUrl_(this.s.jiraUrl, 'JIRA_URL'); };
/**
 * Epic und Stream stehen in Feldern, deren Kennung (customfield_…) je Jira-Instanz eine andere ist. Die Feldliste
 * von Jira sagt, welche es sind: „Epic Link“ und das Feld aus JIRA_STREAM_FIELD (Name oder Kennung). Das Ergebnis
 * wird 6 Stunden gemerkt. Ist die Feldliste nicht lesbar, gilt die Vorgabe für das Epic und die Komponente als Stream.
 */
JiraRestReader.prototype.fieldIds_ = function () {
  if (this.ids) return this.ids;
  // Mehrere Felder möglich (Komma), z. B. wenn ein weiteres Board den Stream in einem anderen Feld führt: das erste
  // gefüllte Feld gilt.
  var base = this.base_(), wants = String(this.s.jiraStreamField || '').split(',').map(function (x) { return x.trim(); }).filter(String);
  var cache = CacheService.getScriptCache(), key = 'jira:felder2:' + textHash_(base + '|' + wants.join(','));
  var ids = null;
  try { ids = JSON.parse(cache.get(key) || 'null'); } catch (e) { ids = null; }
  if (!ids || !ids.epic || !Array.isArray(ids.streams)) {
    var found = {};
    wants.forEach(function (w) { if (/^customfield_\d+$/.test(w)) found[w.toLowerCase()] = w; });
    ids = { epic: SETTINGS.jira.epic_link_field, streams: [] };
    try {
      var all = requestJson('GET', base + '/rest/api/2/field', { headers: bearer_(this.s.jiraPat) });
      (Array.isArray(all) ? all : []).forEach(function (f) {
        var name = String((f && f.name) || '').trim().toLowerCase();
        if (name === 'epic link') ids.epic = String(f.id);
        if (wants.some(function (w) { return w.toLowerCase() === name; }) && !found[name]) found[name] = String(f.id);
      });
      ids.streams = wants.map(function (w) { return found[w.toLowerCase()]; }).filter(Boolean);
      try { cache.put(key, JSON.stringify(ids), 21600); } catch (e) { /* egal */ }
    } catch (exc) {
      ids.streams = wants.map(function (w) { return found[w.toLowerCase()]; }).filter(Boolean);
      if (!(exc instanceof SourceUnavailable)) throw exc;
      try { cache.put(key, JSON.stringify(ids), 600); } catch (e) { /* egal */ } // nicht bei jeder Anfrage neu versuchen
    }
  }
  this.ids = ids;
  return ids;
};

/** Stream aus dem Feld: Auswahlwert oder Text. Personen sind kein Stream. */
function jiraStreamValue_(v) {
  if (Array.isArray(v)) v = v[0];
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') {
    if (v.emailAddress !== undefined || v.accountId !== undefined || v.displayName !== undefined) return null;
    v = v.value || v.name;
  }
  v = String(v || '').replace(/\s+/g, ' ').trim();
  return v ? v.slice(0, 80) : null;
}

JiraRestReader.prototype.paged_ = function (path, params) {
  var base = this.base_(), self = this, ids = this.fieldIds_();
  var fields = JIRA_FIELDS_ + ',' + ids.epic + (ids.streams.length ? ',' + ids.streams.join(',') : '');
  var query = function (start) {
    var p = { startAt: start, maxResults: self.max, fields: fields };
    Object.keys(params).forEach(function (k) { p[k] = params[k]; });
    return p;
  };
  var check = function (data) {
    var rows = data && data.issues;
    var total = data ? parseInt(data.total, 10) : NaN;
    if (!Array.isArray(rows) || !(total >= 0)) throw new SourceUnavailable('Jira-Antwort unerwartet: issues/total ungültig');
    return { rows: rows, total: total };
  };
  var first = check(requestJson('GET', base + path, { headers: bearer_(this.s.jiraPat), params: query(0) }));
  var pages = [first.rows];
  // Die Gesamtzahl steht in der ersten Antwort: die übrigen Seiten gleichzeitig holen (je 6), statt nacheinander.
  // Schrittweite ist, was Jira wirklich geliefert hat: begrenzt der Server die Seitengröße, fehlt sonst jedes Ticket dazwischen.
  var starts = [];
  for (var s = first.rows.length; first.rows.length && s < first.total; s += first.rows.length) starts.push(s);
  for (var g = 0; g < starts.length; g += 6) {
    var group = starts.slice(g, g + 6);
    requestJsonAll('GET', group.map(function (st) { return { url: base + path, params: query(st) }; }), { headers: bearer_(this.s.jiraPat) })
      .forEach(function (data) { pages.push(check(data).rows); });
  }
  var result = [];
  pages.forEach(function (rows) { rows.forEach(function (r) { result.push(self.toIssue_(r, base)); }); });
  if (result.length < first.total && pages.some(function (rows) { return !rows.length; })) {
    throw new SourceUnavailable('Jira-Antwort enthält eine leere Seite vor dem Ende');
  }
  return result;
};
JiraRestReader.prototype.search_ = function (jql) { return this.paged_('/rest/api/2/search', { jql: sinceJql_(jql, this.since) }); };
JiraRestReader.prototype.board_ = function (id) {
  return this.paged_('/rest/agile/1.0/board/' + id + '/issue', this.since ? { jql: 'updated >= -' + this.since + 'm' } : {});
};
JiraRestReader.prototype.toIssue_ = function (raw, base) {
  var f = raw.fields || {}, ids = this.fieldIds_();
  var components = f.components || [];
  var updated = parseTime(f.updated);
  if (!updated) throw new SourceUnavailable('Jira-Antwort ohne Aktualisierungszeitpunkt');
  return {
    key: raw.key,
    summary: f.summary || '',
    description: f.description || '',
    status: (f.status || {}).name || '',
    reporter: (f.reporter || {}).emailAddress || '',
    updated: updated,
    url: base + '/browse/' + raw.key,
    stream: ids.streams.map(function (id) { return jiraStreamValue_(f[id]); }).filter(Boolean)[0] || (components.length ? String(components[0].name).toLowerCase() : null),
    epic: f[ids.epic] || null,
    issue_type: (f.issuetype || {}).name || 'Story',
    created: parseTime(f.created),
    resolved: parseTime(f.resolutiondate),
    resolution: (f.resolution && f.resolution.name) || null,
    restricted: !!(f.security && (f.security.id || f.security.name)), // Sicherheitsstufe: nur für einen Teil der Personen sichtbar
    board_scope: null,
    dups: jiraLinks_(f.issuelinks, true),
    rel: jiraLinks_(f.issuelinks, false)
  };
};

/**
 * Verknüpfte Tickets: als Duplikat verlinkte (dup = true) oder alle übrigen. Daraus baut die Bewertung (Pruefstand.gs)
 * ihren Prüfmaßstab: wer ein Ticket als Duplikat markiert hat, sagt uns, was die Suche finden muss.
 */
function jiraLinks_(links, dup) {
  var out = [];
  (Array.isArray(links) ? links : []).forEach(function (l) {
    var other = l && (l.outwardIssue || l.inwardIssue), t = (l && l.type) || {};
    if (!other || !other.key) return;
    var isDup = /duplic/i.test([t.name, t.inward, t.outward].join(' '));
    if (isDup === dup && out.indexOf(other.key) < 0) out.push(String(other.key));
  });
  return out.slice(0, 10);
}
JiraRestReader.prototype.searchIssues = function () {
  var boards = this.s.jiraBoardIds;
  if (Object.keys(boards).length) {
    var byKey = {}, order = [];
    var self = this;
    Object.keys(boards).forEach(function (scope) {
      self.board_(boards[scope]).forEach(function (issue) {
        // Country Report ist ein eigener fünfter Bereich und darf nicht in die Streams/RAG laufen.
        if (upper(issue.key).indexOf('ADFCR-') === 0) return;
        if (!byKey[issue.key]) { byKey[issue.key] = cloneIssue_(issue, { stream: scope, board_scope: scope }); order.push(issue.key); }
      });
    });
    return order.map(function (k) { return byKey[k]; });
  }
  return this.search_(this.s.jiraJql);
};
/**
 * Weitere Quellen neben JIRA_JQL: JIRA_BOARD_ADFCR (ein Board) und JIRA_BOARDS (beliebig viele Board-IDs, Komma);
 * ohne Board JIRA_ADFCR_JQL.
 * Alles nach Schlüssel entdoppelt. Ohne Einstellung nichts: welche Projekte einfließen, steht nur in den Eigenschaften.
 */
JiraRestReader.prototype.countryIssues = function () {
  var self = this, byKey = {}, out = [];
  var add = function (list) { list.forEach(function (i) { if (!byKey[i.key]) { byKey[i.key] = true; out.push(i); } }); };
  var boards = (this.s.jiraAdfcrBoardId !== null ? [this.s.jiraAdfcrBoardId] : []).concat(this.s.jiraBoards || []);
  distinct_(boards.map(String)).forEach(function (id) { add(self.board_(id)); });
  if (!boards.length && this.s.jiraAdfcrJql) add(this.search_(this.s.jiraAdfcrJql)); // wie bisher: JQL nur ohne Board
  return out;
};
/** Vier Stream-Boards plus Country Report, nach Jira-Key entdoppelt. */
JiraRestReader.prototype.dashboardIssues = function () {
  var country = this.countryIssues();
  var byKey = {}, order = [];
  country.forEach(function (i) {
    if (!byKey[i.key]) order.push(i.key);
    byKey[i.key] = cloneIssue_(i, { stream: null, board_scope: 'adfcr' });
  });
  this.searchIssues().forEach(function (i) {
    if (!byKey[i.key]) { byKey[i.key] = cloneIssue_(i, { board_scope: i.board_scope || i.stream }); order.push(i.key); }
  });
  return order.map(function (k) { return byKey[k]; });
};
/** JQL um „nur seit N Minuten geändert“ ergänzen; ORDER BY bleibt am Ende. */
function sinceJql_(jql, minutes) {
  if (!minutes) return jql;
  var m = /^([\s\S]*?)(\s+ORDER\s+BY\s[\s\S]*)?$/i.exec(String(jql));
  return '(' + m[1].trim() + ') AND updated >= -' + Math.max(1, Math.ceil(minutes)) + 'm' + (m[2] || '');
}

// ---------- Confluence (Server/Data Center, PAT als Bearer) ----------

function ConfluenceRest(s) { this.s = s; this.limit = 50; }
/** REST-Wurzel: das API-Portal (CONFLUENCE_API_BASE), sonst Confluence selbst. Links für Menschen zeigen immer auf Confluence. */
ConfluenceRest.prototype.rest_ = function () {
  return this.s.confluenceApiBase || requireUrl_(this.s.confluenceUrl, 'CONFLUENCE_URL') + '/rest/api';
};
ConfluenceRest.prototype.page_ = function (r, space) {
  var ui = this.s.confluenceUrl || '';
  return { id: String(r.id), title: r.title, body: htmlToText_(r.body.storage.value).slice(0, RAG_PAGE_CHARS_), space: space,
    url: ui && r._links && r._links.webui ? ui + r._links.webui : '', updated: r.version && r.version.when ? parseTime(r.version.when) : null,
    path: (r.ancestors || []).map(function (a) { return String(a.title || ''); }).filter(String).slice(-4),
    labels: ((((r.metadata || {}).labels || {}).results) || []).map(function (l) { return String(l.name || ''); }).filter(String).slice(0, 10),
    jira_keys: jiraKeysIn_(r.body.storage.value),
    anc: (r.ancestors || []).map(function (a) { return String(a.id || ''); }).filter(String),
    rights: confluenceRights_(r) !== null, restricted: confluenceRights_(r) !== false };
};
/**
 * Leserechte einer Seite (nur die Seite selbst; geerbte prüft der Abgleich über die Elternseiten). true = eingeschränkt,
 * false = offen, null = nicht lesbar (zählt als eingeschränkt: lieber zu viel ausgelassen als zu viel gezeigt).
 */
function confluenceRights_(r) {
  var read = r && r.restrictions && r.restrictions.read && r.restrictions.read.restrictions;
  if (!read || !read.user || !read.group) return null;
  var n = function (x) { return (x.results || []).length || Number(x.size) || 0; };
  return n(read.user) + n(read.group) > 0;
}
/** Blättert durch eine Liste (nur GET). Weiter nur, solange Confluence eine nächste Seite anbietet (_links.next). */
/** Jira-Schlüssel, die eine Confluence-Seite nennt oder verlinkt (z. B. ABC-123), höchstens 20. */
function jiraKeysIn_(html) {
  var seen = {}, out = [];
  (String(html || '').match(/\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g) || []).forEach(function (k) { if (!seen[k] && out.length < 20) { seen[k] = true; out.push(k); } });
  return out;
}
/**
 * Blättert durch eine Liste. budget (optional): {calls: höchstens so viele Abrufe, start: Startposition, until:
 * Zeitpunkt in ms, ab dem nach mindestens einem Abruf aufgehört wird}. Liefert
 * {next: Startposition für den nächsten Lauf oder null, wenn vollständig, calls}. Eine Liste, die an die feste
 * Obergrenze stößt, gilt nie als vollständig (sonst würde ein Vollabgleich den Rest als gelöscht ansehen).
 */
ConfluenceRest.prototype.paged_ = function (path, params, space, into, budget) {
  var self = this, auth = confluenceAuth_(this.s), calls = 0, max = budget && budget.calls >= 0 ? budget.calls : Infinity;
  var start = budget && budget.start ? budget.start : 0;
  for (var n = 0; n < CONFLUENCE_MAX_PAGES_CALLS_; n++, start += self.limit) {
    if (calls >= max || (calls && budget && budget.until && Date.now() > budget.until)) return { next: start, calls: calls };
    var q = { start: start, limit: self.limit, expand: 'body.storage,version,ancestors,metadata.labels,restrictions.read.restrictions.user,restrictions.read.restrictions.group' };
    Object.keys(params).forEach(function (k) { q[k] = params[k]; });
    Object.keys(auth.params).forEach(function (k) { q[k] = auth.params[k]; });
    var data = requestJson('GET', this.rest_() + path, { headers: auth.headers, params: q });
    calls += 1;
    var rows;
    try {
      rows = data.results;
      rows.forEach(function (r) { into.push(self.page_(r, space)); });
    } catch (exc) {
      throw new SourceUnavailable('Confluence-Antwort unerwartet: ' + exc.message);
    }
    if (rows.length < self.limit || !(data._links && data._links.next)) return { next: null, calls: calls };
  }
  return { next: start, calls: calls };
};
var CONFLUENCE_MAX_PAGES_CALLS_ = 400; // je Bereich und Lauf höchstens so viele Seitenabrufe (Sicherheitsgrenze)

ConfluenceRest.prototype.pages = function () {
  var self = this, result = [];
  this.s.confluenceSpaces.forEach(function (space) {
    if (self.paged_('/content', { spaceKey: space, type: 'page' }, space, result).next !== null) {
      throw new SourceUnavailable('Bereich ' + space + ' hat mehr Seiten als ein Lauf lesen darf; der Vollabgleich läuft in Etappen (pagesFrom)');
    }
  });
  return result;
};

/**
 * Vollabgleich in Etappen: ab cursor {space: Nummer des Bereichs, start} höchstens maxCalls Abrufe, bis until (ms).
 * Liefert {pages, cursor: nächster Stand oder null, wenn alle Bereiche vollständig gelesen sind, calls}.
 */
ConfluenceRest.prototype.pagesFrom = function (cursor, maxCalls, until) {
  var spaces = this.s.confluenceSpaces, pages = [], calls = 0, at = cursor ? cursor.space : 0, start = cursor ? cursor.start : 0;
  while (at < spaces.length) {
    var left = maxCalls - calls;
    if (left <= 0 || (calls && until && Date.now() > until)) return { pages: pages, cursor: { space: at, start: start }, calls: calls };
    var r = this.paged_('/content', { spaceKey: spaces[at], type: 'page' }, spaces[at], pages, { calls: left, start: start, until: until || 0 });
    calls += r.calls;
    if (r.next !== null) return { pages: pages, cursor: { space: at, start: r.next }, calls: calls };
    at += 1; start = 0;
  }
  return { pages: pages, cursor: null, calls: calls };
};
/** Nur Seiten, die seit „since“ geändert wurden (CQL, Tagesgenauigkeit). */
ConfluenceRest.prototype.changedSince = function (since) {
  var self = this, result = [], day = new Date(since).toISOString().slice(0, 10).replace(/-/g, '/');
  this.s.confluenceSpaces.forEach(function (space) {
    if (!/^[\w-]{1,64}$/.test(space)) throw new ConfigError('CONFLUENCE_SPACES enthält einen ungültigen Bereich: ' + space);
    if (self.paged_('/content/search', { cql: 'space = "' + space + '" and type = page and lastmodified >= "' + day + '"' }, space, result).next !== null) {
      throw new SourceUnavailable('Zu viele geänderte Seiten in ' + space + ' für einen Teilabgleich; bitte abgleichVoll ausführen');
    }
  });
  return result;
};

/** Anmeldung an Confluence: PAT als Bearer (der Weg über das API-Portal setzt zusätzlich seinen Schlüssel). */
function confluenceHeaders_(s) { return bearer_(s.confluencePat); }

/**
 * Anmeldung samt Schlüssel des API-Portals. CONFLUENCE_API_KEY_HEADER ist ein Header-Name (z. B. apikey) oder die
 * Variable aus der Fehlermeldung des Portals (request.header.apikey bzw. request.queryparam.apikey).
 * Liefert {headers, params}.
 */
function confluenceAuth_(s) {
  var out = { headers: confluenceHeaders_(s), params: {} };
  var name = String(s.confluenceApiKeyHeader || '').trim();
  if (!s.confluenceApiBase || !name || !s.confluenceApiKey) return out;
  var q = /^(?:request\.)?queryparams?\.(.+)$/i.exec(name), h = /^(?:request\.)?headers?\.(.+)$/i.exec(name);
  if (q) out.params[q[1]] = s.confluenceApiKey;
  else out.headers[h ? h[1] : name] = s.confluenceApiKey;
  return out;
}

/**
 * Im Editor ausführen, bevor der Abgleich läuft: genau ein Lesezugriff (GET, eine Seite) an das API-Portal mit
 * Schlüssel und PAT. Schreibt nichts, auch nicht in Drive. Fehlt am Ende der Adresse „/rest/api“, wird das mit einem
 * zweiten Lesezugriff erkannt. Im Protokoll stehen nur Status, Seitentitel und Namen, nie Schlüssel oder PAT.
 */
function portalTesten() {
  var s = loadSettings(), lines = [];
  if (!s.confluenceApiBase) throw new ConfigError('CONFLUENCE_API_BASE fehlt oder beginnt nicht mit https://');
  if (!s.confluenceApiKey || !s.confluenceApiKeyHeader) throw new ConfigError('CONFLUENCE_API_KEY oder CONFLUENCE_API_KEY_HEADER fehlt');
  var space = s.confluenceSpaces[0] || 'ADINT', auth = confluenceAuth_(s);
  var bases = [s.confluenceApiBase];
  if (!/\/rest\/api$/.test(s.confluenceApiBase)) bases.push(s.confluenceApiBase + '/rest/api');
  var ok = null;
  for (var i = 0; i < bases.length && !ok; i++) {
    var q = { spaceKey: space, type: 'page', limit: 1 };
    Object.keys(auth.params).forEach(function (k) { q[k] = auth.params[k]; });
    var url = bases[i] + '/content?' + Object.keys(q).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(q[k]); }).join('&');
    assertReadOnly_('GET', url);
    var line = 'Lesezugriff ' + (i + 1) + ' an ' + bases[i] + '/content: ';
    try {
      PERF_.fetches++;
      var r = UrlFetchApp.fetch(url, { method: 'get', headers: auth.headers, muteHttpExceptions: true, followRedirects: false });
      var code = r.getResponseCode(), data = null;
      try { data = JSON.parse(String(r.getContentText() || '')); } catch (e) { data = null; }
      line += 'HTTP ' + code;
      if (code === 200 && data && data.results) {
        ok = bases[i];
        line += ', ' + (data.results.length ? 'erste Seite in ' + space + ': „' + String(data.results[0].title).slice(0, 80) + '“' : 'Bereich ' + space + ' ist leer');
      } else if (code === 401) line += ' (Schlüssel oder PAT werden nicht angenommen)';
      else if (code === 403) line += ' (keine Berechtigung: Abo noch nicht freigegeben oder kein Zugriff auf ' + space + ')';
      else if (code === 404) line += ' (Adresse nicht gefunden)';
    } catch (exc) {
      line += 'Fehler ' + safeFetchMessage_(exc);
    }
    lines.push(safeFetchMessage_({ message: line }));
    if (!ok && !/HTTP 404/.test(line)) break;
  }
  lines.push(ok ? 'ERGEBNIS: Der Zugang geht.' + (ok !== s.confluenceApiBase ? ' Bitte CONFLUENCE_API_BASE auf ' + ok + ' ändern.' : '') +
    ' Als Nächstes einrichten ausführen.' : 'ERGEBNIS: Der Zugang geht noch nicht. Es wurde nichts verändert.');
  lines.forEach(function (l) { Logger.log(l); });
  return { ok: !!ok, base: ok, lines: lines };
}

// ---------- Zwischenspeicher für Live-Abfragen ----------
// Jede Seite lädt die Jira-Daten neu; für ein paar Minuten reicht der Stand aus dem Cache.

var CACHE_SECONDS_ = 1800; // Standard 30 Minuten; Skripteigenschaft CACHE_MINUTES (1 bis 360) ändert das
function cacheSeconds_() {
  var m = 0;
  try {
    m = parseInt(PropertiesService.getScriptProperties().getProperty('CACHE_MINUTES') || '', 10);
  } catch (e) { m = 0; }
  return m >= 1 ? Math.min(m, 360) * 60 : CACHE_SECONDS_;
}

/** Versions-Token je Datenquelle: ein Schreibvorgang setzt ein neues, alte Cache-Stände gelten dann nicht mehr. */
function cacheVersion_(cache, group) { return cache.get('ver:' + group) || '0'; }
function bumpCacheVersion_(group) {
  try { CacheService.getScriptCache().put('ver:' + group, String(Date.now()), 21600); } catch (e) { /* egal */ }
}

function cachedList_(cacheKey, loader, dateFields) {
  var cache = CacheService.getScriptCache();
  cacheKey = cacheKey + '@' + cacheVersion_(cache, cacheKey.split(':')[0]);
  var raw = readChunked_(cache, cacheKey);
  if (raw) PERF_.cacheHits++; else PERF_.cacheMisses++;
  if (raw) {
    try {
      return JSON.parse(raw).map(function (row) {
        dateFields.forEach(function (f) { if (row[f]) row[f] = new Date(row[f]); });
        return row;
      });
    } catch (e) { /* defekter Cache: neu laden */ }
  }
  var list = loader();
  writeChunked_(cache, cacheKey, JSON.stringify(list), cacheSeconds_());
  return list;
}

function readChunked_(cache, key) {
  var head = cache.get(key + ':n');
  if (!head) return null;
  var n = parseInt(head, 10), keys = [];
  for (var i = 0; i < n; i++) keys.push(key + ':' + i);
  var parts = cache.getAll(keys);
  var out = '';
  for (var j = 0; j < n; j++) {
    if (parts[keys[j]] === undefined || parts[keys[j]] === null) return null;
    out += parts[keys[j]];
  }
  return out;
}

function writeChunked_(cache, key, text, seconds) {
  // 32.000 Zeichen sind höchstens 96 KB, auch wenn jedes Zeichen 3 Bytes braucht (Grenze: 100 KB je Wert).
  var size = 32000, values = {}, n = 0;
  for (var i = 0; i < text.length; i += size) values[key + ':' + (n++)] = text.slice(i, i + size);
  if (n > 200) return; // zu groß für den Cache, dann eben ohne
  try {
    cache.putAll(values, seconds);
    cache.put(key + ':n', String(n), seconds);
  } catch (e) { /* Cache voll: ohne Cache weiter */ }
}

function CachedJira(inner) { this.inner = inner; }
var ISSUE_DATES_ = ['updated', 'created', 'resolved'];
CachedJira.prototype.searchIssues = function () {
  var inner = this.inner;
  return cachedList_('jira:search', function () { return inner.searchIssues(); }, ISSUE_DATES_);
};
CachedJira.prototype.dashboardIssues = function () {
  var inner = this.inner;
  return cachedList_('jira:dashboard', function () { return inner.dashboardIssues(); }, ISSUE_DATES_);
};

function CachedConfluence(inner) { this.inner = inner; }
CachedConfluence.prototype.pages = function () {
  var inner = this.inner;
  return cachedList_('confluence:pages', function () { return inner.pages(); }, []);
};

// ---------- Drive (nur lesen) ----------

/**
 * Liest Dateien aus Drive. Erst gleichzeitig über die Drive-API (UrlFetchApp.fetchAll, GET mit dem Token des
 * Skripts); ist sie im Projekt nicht freigeschaltet, merkt sich das der Cache 6 Stunden und es geht einzeln über DriveApp.
 */
function driveReadFiles_(ids) {
  var cache = CacheService.getScriptCache(), out = ids.map(function () { return null; }), t0 = Date.now();
  var api = !cache.get('ix:noapi');
  if (api) {
    try {
      var token = ScriptApp.getOAuthToken();
      var reqs = ids.map(function (id) {
        var url = 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?alt=media';
        assertReadOnly_('GET', url);
        return { url: url, method: 'get', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true };
      });
      for (var i = 0; i < reqs.length; i += 40) {
        UrlFetchApp.fetchAll(reqs.slice(i, i + 40)).forEach(function (r, k) {
          if (r.getResponseCode() === 200) out[i + k] = r.getContentText('UTF-8');
          else if (r.getResponseCode() === 403 || r.getResponseCode() === 401) api = false;
        });
        if (!api) break;
      }
    } catch (exc) { api = false; }
    if (!api) { try { cache.put('ix:noapi', '1', 21600); } catch (e) { /* egal */ } }
  }
  ids.forEach(function (id, k) {
    if (out[k] !== null) return;
    try { out[k] = DriveApp.getFileById(id).getBlob().getDataAsString('UTF-8'); } catch (exc) { out[k] = null; }
  });
  PERF_.driveMs += Date.now() - t0;
  PERF_.driveFiles += ids.length;
  return out;
}
