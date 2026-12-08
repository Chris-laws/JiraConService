/**
 * Einstellungen.
 *
 * - Fachliche Regeln (früher config/settings.yaml) und Streams (früher config/streams.yaml) stehen hier als
 *   JavaScript-Objekte. Streams kommen aus den Tickets selbst (Streams.gs), nicht aus einer Tabelle.
 * - Alles Geheime (PATs, Token) und alles, was je Umgebung anders ist, steht in den Script Properties
 *   (Projekteinstellungen → Skripteigenschaften). Nie im Code.
 */

var SETTINGS = {
  priorities: ['Blocker', 'High', 'Medium', 'Low'],
  default_priority: 'Medium',

  // Rollen: INT (zentrale Koordination), Land und Admin (Entwicklung). Die Seite „Daten“ (Datenanalyse, Abschnitte, Abgleich) ist Entwicklersicht und nur für
  // data_roles sichtbar; mit Testdaten für alle.
  default_role: 'Land',
  data_roles: ['Admin'],
  // Zuordnung E-Mail → Rolle. Live kommt die E-Mail aus der Google-Anmeldung. Ergänzbar über die
  // Script Property USER_ROLES (JSON, z. B. {"vorname.nachname@firma.de": "INT"}).
  user_roles: {
    'anna.berger@example.com': 'INT',
    'marco.rossi@example.com': 'Land'
  },

  // Ziel beim Anlegen in Jira. Das Epic-Link-Feld ist je Jira-Instanz ein anderes customfield.
  jira: { project: 'ADF', epic_link_field: 'customfield_10008' },

  // Schwellwerte je Embedder (Kosinus-Ähnlichkeit). Vertex-Embeddings liegen höher als der Offline-Embedder.
  thresholds: {
    'default': { duplicate: 0.85, similar: 0.70, multi_stream_ratio: 0.85, multi_stream_min: 0.60, stream_temperature: 0.05 },
    hashing: { duplicate: 0.55, similar: 0.25, multi_stream_ratio: 0.80, multi_stream_min: 0.12, stream_temperature: 0.03 }
  },

  countries: ['DE', 'AT', 'BE', 'BG', 'CH', 'CY', 'CZ', 'DK', 'EE', 'ES', 'FI', 'FR', 'GB', 'GR', 'HR', 'HU', 'IE',
    'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'RS', 'SE', 'SI', 'SK']
};

/**
 * Alle Script Properties mit Bedeutung und ihrem Standardwert.
 * Werte, die mit PLATZHALTER beginnen, gelten als nicht gesetzt.
 */
var PROPERTY_DEFAULTS = {
  APP_NAME: 'ReqAlign',
  APP_LOGO: '',                        // eigenes Logo oben links: data:image/png;base64,… (höchstens 9 KB) oder https-Adresse; leer = Standardzeichen
  DATA_SOURCE: 'live',                 // live = echte Daten aus Jira und Confluence (nur lesend)
  VERTEX_PROJECT_ID: 'PLATZHALTER-gcp-projekt-id',
  VERTEX_LOCATION: 'global',
  GEMINI_MODEL: 'gemini-2.5-flash',
  VERTEX_EMBEDDING_MODEL: 'text-multilingual-embedding-002', // embeddingWaehlen prüft gemini-embedding-001 und stellt um, wenn es verfügbar ist
  EMBEDDING_DIMS: '768',               // Vektorlänge im Index (768 empfohlen; 256 nur, wenn Messungen es rechtfertigen)
  EMBEDDINGS: 'auto',                  // auto = Vertex, wenn eine Projekt-ID gesetzt ist, sonst offline
  JIRA_URL: 'PLATZHALTER-https://jira.example.com',
  JIRA_PAT: 'PLATZHALTER-jira-pat',
  JIRA_JQL: 'project = ADF ORDER BY updated DESC',
  JIRA_BOARD_DISPOSITION: '',
  JIRA_BOARD_LOGISTIK: '',
  JIRA_BOARD_STAMMDATEN: '',
  JIRA_BOARD_REPORTING: '',
  JIRA_BOARD_ADFCR: '',
  JIRA_ADFCR_JQL: '',                  // optional: weitere JQL-Abfrage zusätzlich zu JIRA_JQL
  JIRA_BOARDS: '',                     // optional: weitere Boards (IDs, Komma), z. B. wenn neue Boards einfließen sollen
  CONFLUENCE_URL: 'PLATZHALTER-https://confluence.example.com',
  CONFLUENCE_PAT: 'PLATZHALTER-confluence-pat',
  CONFLUENCE_SPACES: 'ADF',

  USER_ROLES: '',                      // optional: JSON {"mail@firma.de": "INT"} oder {"mail@firma.de": {"rolle": "INT", "bereiche": ["jira:ADFCR"]}}
  STREAM_BESCHREIBUNG: '',             // optional: JSON {"Stream": "Zuständig für …"}, fachliche Zuständigkeit als zusätzlicher Prototyp
  CACHE_MINUTES: '',                   // leer = 30 Minuten; sonst 1 bis 360

  CONFLUENCE_API_BASE: '',             // optional: Confluence über das API-Portal, komplette REST-Wurzel (z. B. https://api…/confluence/v1/rest/api)
  CONFLUENCE_API_KEY_HEADER: '',       // Name des Schlüssels im Portal (z. B. apikey oder request.queryparam.apikey)
  CONFLUENCE_API_KEY: '',              // der Schlüssel aus dem Portal (geheim, nur hier eintragen)
  STORE_FOLDER_ID: '',                 // eigener Drive-Ordner als Vektorspeicher; schaltet den Abgleich ein (im Editor: einrichten)
  JIRA_STREAM_FIELD: '',               // Jira-Feld(er), in dem der Stream steht (Name oder customfield_…, mehrere mit Komma: das erste gefüllte gilt); leer = „Functionally responsible“, sonst die Komponente
  TEST_FRAGE: '',                      // Frage für frageTesten im Editor; leer = eine Beispielfrage
  SYNC_MINUTES: '',                    // Takt des Abgleichs: leer = 15; 30, 60, 120, 240, 360, 720, 1440 (täglich) oder 0 = aus
  CHUNK_CHARS: '1200',                 // Größe eines Abschnitts (Chunk) in Zeichen; Empfehlung liefert die Seite „Daten“
  CHUNK_OVERLAP: '150',                // Überlappung, wenn ein langer Abschnitt geteilt wird
  RERANKER: 'auto',                    // auto = Vertex Ranking API, sonst Gemini, sonst ohne; ranking | gemini | none
  RANKING_MODEL: 'semantic-ranker-default-005' // feste Version: @latest wechselt ohne Ankündigung (01.09.2026: 004 → 005), Messungen wären nicht vergleichbar
};

function ConfigError(message) { this.name = 'ConfigError'; this.message = message; }
ConfigError.prototype = Object.create(Error.prototype);

var RANKING_MODEL_FEST_ = 'semantic-ranker-default-005';
/** Reranker-Modell: eine feste Version. Ein Alias wie „@latest“ (auch aus einer älteren Skripteigenschaft) wird auf die feste Version gesetzt. */
function rankingModel_(raw) {
  var v = String(raw || '').trim();
  return /^[\w.-]{3,80}$/.test(v) ? v : RANKING_MODEL_FEST_;
}

/**
 * Grundadresse aus dem, was man im Browser kopiert: „https://jira.firma/secure/RapidBoard.jspa?rapidView=1“ wird
 * zu „https://jira.firma“, „https://wiki.firma/spaces/ABC/overview“ zu „https://wiki.firma“. Ein Kontextpfad
 * (z. B. /jira oder /wiki) bleibt erhalten.
 */
function baseUrl_(raw) {
  if (!raw) return raw;
  var url = String(raw).trim().replace(/[?#].*$/, '');
  var cut = url.search(/\/(secure|browse|projects|issues|spaces|display|pages|plugins|dashboard\.action|rest)(\/|$|\.)/i);
  if (cut > url.indexOf('//') + 1) url = url.slice(0, cut);
  return url.replace(/\/+$/, '');
}

function prop_(props, key) {
  var value = String(props[key] === undefined ? '' : props[key]).trim();
  if (!value || /^PLATZHALTER/i.test(value)) return null;
  return value;
}

function boardId_(props, key) {
  var raw = prop_(props, key);
  if (!raw) return null;
  var value = parseInt(raw, 10);
  if (!(value >= 1) || String(value) !== raw) {
    throw new ConfigError(key + ' braucht eine positive numerische Jira-Board-ID');
  }
  return value;
}

/** Liest die Einstellungen. props ist für Tests überschreibbar. */
function loadSettings(props) {
  props = props || PropertiesService.getScriptProperties().getProperties();
  var dataSource = String(props.DATA_SOURCE || 'live').trim().toLowerCase();
  if (dataSource !== 'mock' && dataSource !== 'live') throw new ConfigError('DATA_SOURCE muss live sein');
  if (dataSource === 'mock' && typeof MOCK_DATA === 'undefined') {
    throw new ConfigError('Testdaten sind in dieser Fassung nicht enthalten. DATA_SOURCE auf live setzen oder löschen.');
  }

  var streamBoards = {};
  ['disposition', 'logistik', 'stammdaten', 'reporting'].forEach(function (s) {
    var id = boardId_(props, 'JIRA_BOARD_' + s.toUpperCase());
    if (id !== null) streamBoards[s] = id;
  });
  var nBoards = Object.keys(streamBoards).length;
  if (nBoards && nBoards !== 4) {
    throw new ConfigError('Für eine präzise Board-Abfrage müssen alle vier JIRA_BOARD_<STREAM>-IDs gesetzt sein');
  }
  var project = prop_(props, 'VERTEX_PROJECT_ID');
  var embeddings = String(props.EMBEDDINGS || 'auto').trim().toLowerCase();
  if (embeddings === 'auto') embeddings = project ? 'vertex' : 'hashing';
  if (embeddings === 'vertex' && !project) throw new ConfigError('EMBEDDINGS=vertex braucht VERTEX_PROJECT_ID');

  var userRoles = {};
  Object.keys(SETTINGS.user_roles).forEach(function (k) { userRoles[k.toLowerCase()] = SETTINGS.user_roles[k]; });
  var extra = prop_(props, 'USER_ROLES');
  if (extra) {
    try {
      var parsed = JSON.parse(extra);
      Object.keys(parsed).forEach(function (k) { userRoles[k.toLowerCase()] = roleName_(parsed[k]); });
    } catch (e) {
      throw new ConfigError('USER_ROLES ist kein gültiges JSON');
    }
  }

  return {
    appName: prop_(props, 'APP_NAME') || 'ReqAlign',
    appLogo: prop_(props, 'APP_LOGO') || PROPERTY_DEFAULTS.APP_LOGO || '',
    dataSource: dataSource,
    vertexProjectId: project,
    vertexLocation: prop_(props, 'VERTEX_LOCATION') || 'global',
    geminiModel: prop_(props, 'GEMINI_MODEL') || 'gemini-2.5-flash',
    llmDailyLimit: Math.max(0, parseInt(prop_(props, 'LLM_DAILY_LIMIT') || '200', 10) || 0),
    vertexEmbeddingModel: prop_(props, 'VERTEX_EMBEDDING_MODEL') || 'text-multilingual-embedding-002',
    embeddingDims: embDims_(prop_(props, 'VERTEX_EMBEDDING_MODEL') || 'text-multilingual-embedding-002', parseInt(prop_(props, 'EMBEDDING_DIMS') || '768', 10)),
    embeddings: embeddings,
    jiraUrl: baseUrl_(prop_(props, 'JIRA_URL')),
    jiraPat: prop_(props, 'JIRA_PAT'),
    jiraJql: prop_(props, 'JIRA_JQL') || 'project = ADF ORDER BY updated DESC',
    jiraStreamField: prop_(props, 'JIRA_STREAM_FIELD') || 'Functionally responsible',
    jiraBoardIds: streamBoards,
    jiraAdfcrBoardId: boardId_(props, 'JIRA_BOARD_ADFCR'),
    jiraAdfcrJql: prop_(props, 'JIRA_ADFCR_JQL') || '',
    jiraBoards: (prop_(props, 'JIRA_BOARDS') || '').split(',').map(function (x) { return x.trim(); }).filter(function (x) { return /^\d{1,9}$/.test(x); }),
    confluenceUrl: baseUrl_(prop_(props, 'CONFLUENCE_URL')),
    confluencePat: prop_(props, 'CONFLUENCE_PAT'),
    // Wer die App nutzen darf: liste = nur Personen aus USER_ROLES (Pilot im kleinen Kreis), domain = alle mit Zugriff auf die Web-App
    accessMode: String(prop_(props, 'ACCESS_MODE') || '').toLowerCase() === 'domain' ? 'domain' : 'liste',
    explicitRoles: explicitRoles_(props),
    userScopes: userScopes_(props),
    blocked: accessReadBlock_(props), // Sperrliste (Access.gs), bei jeder Ausführung frisch
    confluenceSpaces: (prop_(props, 'CONFLUENCE_SPACES') || '').split(',').map(function (s) { return s.trim(); }).filter(String),
    confluenceApiBase: /^https:\/\/[^\s?#]+$/.test(prop_(props, 'CONFLUENCE_API_BASE') || '') ? prop_(props, 'CONFLUENCE_API_BASE').replace(/\/+$/, '') : null,
    confluenceApiKeyHeader: prop_(props, 'CONFLUENCE_API_KEY_HEADER'),
    confluenceApiKey: prop_(props, 'CONFLUENCE_API_KEY'),
    storeFolderId: prop_(props, 'STORE_FOLDER_ID'),
    syncMinutes: prop_(props, 'SYNC_MINUTES'),
    chunkChars: prop_(props, 'CHUNK_CHARS') || '1200',
    chunkOverlap: prop_(props, 'CHUNK_OVERLAP') || '150',
    reranker: ['auto', 'ranking', 'gemini', 'none'].indexOf(String(prop_(props, 'RERANKER') || 'auto').toLowerCase()) >= 0
      ? String(prop_(props, 'RERANKER') || 'auto').toLowerCase() : 'auto',
    rankingModel: rankingModel_(prop_(props, 'RANKING_MODEL')),
    streamDescriptions: prop_(props, 'STREAM_BESCHREIBUNG') || '',
    flags: ragFlagsParse_(prop_(props, 'RAG_SCHALTER')), // Versuchsschalter der Suche (Search.gs), Standard: alle aus
    userRoles: userRoles
  };
}

/** Rolle einer Person laut Konfiguration, sonst die Standardrolle. */
/** Nur die Rollen aus der Skripteigenschaft USER_ROLES (nicht die Beispiele im Code): sie entscheiden über den Zugang. */
function explicitRoles_(props) {
  var out = {};
  try {
    var raw = JSON.parse(prop_(props, 'USER_ROLES') || '{}');
    Object.keys(raw || {}).forEach(function (k) { out[String(k).trim().toLowerCase()] = roleName_(raw[k]); });
  } catch (e) { /* ungültiges JSON: niemand ausdrücklich freigegeben */ }
  return out;
}
/** Eintrag in USER_ROLES: "INT" oder {"rolle": "INT", "bereiche": [...]}. */
function roleName_(v) { return v && typeof v === 'object' ? String(v.rolle || v.role || SETTINGS.default_role) : String(v); }
function userScopes_(props) {
  try { return accessUserScopes_(JSON.parse(prop_(props, 'USER_ROLES') || '{}')); } catch (e) { return {}; }
}

/**
 * Zugang, geprüft auf dem Server vor jeder Suche. Mit Testdaten offen. Live mit ACCESS_MODE liste (Standard) nur für
 * Personen aus USER_ROLES: die App liest mit dem Zugang der bereitstellenden Person und zeigt sonst allen, was diese sieht.
 */
function mayUse(settings, email) {
  if (settings.dataSource === 'mock' || settings.accessMode === 'domain') return true;
  return !!email && Object.prototype.hasOwnProperty.call(settings.explicitRoles || {}, String(email).toLowerCase());
}

function roleFor(settings, email) {
  return settings.userRoles[String(email || '').toLowerCase()] || SETTINGS.default_role;
}

/** Entwicklersicht (Seite „Daten“): nur Rollen aus data_roles, mit Testdaten alle. */
function mayViewData(settings, role) { return settings.dataSource === 'mock' || SETTINGS.data_roles.indexOf(role) >= 0; }

function thresholdsFor(embedderName) {
  return SETTINGS.thresholds[embedderName] || SETTINGS.thresholds['default'];
}




/**
 * Versuchsschalter der Suche (Skripteigenschaft RAG_SCHALTER, Namen durch Komma getrennt, z. B. „rerank_kurz,gnade“).
 * rerank_kurz: lange Anfragen verdichtet an den Reranker; gnade: RRF-Spitzen auf Platz 8 bis 10; schwaerzen: Personendaten auch vor dem Einbetten der Anfrage schwärzen.
 * Jeder Schalter ist eine einzelne, umkehrbare Änderung der Rangfolge; ohne Eigenschaft läuft alles wie bisher.
 * Eingeschaltet wird erst nach einer gepaarten Messung (qualitaetAB in Measure.gs). Unbekannte Namen zählen nicht.
 */
// leitplanken ist seit Paket 4 (Rat 08.12.) fest eingebaut: „gibt es schon“ nur nach vollständigem Urteil mit KI.
var RAG_FLAG_NAMES_ = ['rerank_kurz', 'gnade', 'schwaerzen'];
// stand_alt: Vergleichsarm der Paket-4-Messung (Stand 11:07: Pool und Reranker 60). Nur evalRun_ setzt ihn, nie RAG_SCHALTER.
var RAG_EVAL_FLAGS_ = ['ohne_karten', 'stand_alt', 'erweitert']; // nur in der Messung (AB_SCHALTER), nie im Betrieb: Vergleichsarm ohne Kartenweg
var RAG_FLAGS_OVERRIDE_ = null; // nur die Messung (Arm A/B) setzt das, nie die App
function ragFlagsParse_(raw, names) {
  var out = {};
  names = names || RAG_FLAG_NAMES_;
  String(raw || '').split(',').forEach(function (x) { x = x.trim().toLowerCase(); if (names.indexOf(x) >= 0) out[x] = true; });
  return out;
}
function ragFlag_(c, name) {
  var f = RAG_FLAGS_OVERRIDE_ || (c && c.settings && c.settings.flags) || {};
  return !!f[name];
}
function ragFlagsText_(flags) { var k = Object.keys(flags || {}).filter(function (x) { return flags[x]; }).sort(); return k.length ? k.join(',') : 'aus'; }
