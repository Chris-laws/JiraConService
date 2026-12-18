/**
 * Gemeinsame Bausteine: Fehlertypen, Zeitstempel, Textzerlegung, Offline-Embedder, Datenschutz.
 */

// ---------- Fehlertypen (die Oberfläche übersetzt sie in verständliche Meldungen) ----------

function makeError_(name) {
  var E = function (message) { this.name = name; this.message = message; };
  E.prototype = Object.create(Error.prototype);
  E.prototype.constructor = E;
  return E;
}
/** Eine Datenquelle (Jira, Confluence, ServiceNow) ist nicht erreichbar oder antwortet unbrauchbar. */
var SourceUnavailable = makeError_('SourceUnavailable');
/** Schreiben nach Jira ist im Prototyp abgeschaltet. */
var WriteDisabled = makeError_('WriteDisabled');
/** Kein LLM verfügbar oder Aufruf fehlgeschlagen; Services nutzen dann ihre Offline-Logik. */
var LlmUnavailable = makeError_('LlmUnavailable');

// ---------- Zeit ----------
// Alle Zeiten sind "Wanduhr"-Zeiten ohne Zeitzone (wie in Jira angezeigt). Intern als UTC-Date gespeichert,
// damit Rechnen und Anzeigen unabhängig von der Zeitzone des Servers gleich bleiben.

function parseTime(value) {
  if (!value) return null;
  var s = String(value).replace(' ', 'T').slice(0, 19);
  var m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (!m) return null;
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
}

/** Jetzt als Wanduhr-Zeit in der Zeitzone des Skripts. */
function nowLocal() {
  var tz = (typeof Session !== 'undefined' && Session.getScriptTimeZone) ? Session.getScriptTimeZone() : 'Europe/Berlin';
  return parseTime(Utilities.formatDate(new Date(), tz, "yyyy-MM-dd'T'HH:mm:ss"));
}

// ---------- Zahlen ----------

/** Rundet wie Python round(): bei genau .5 zur geraden Zahl. */
function pyRound(value, digits) {
  var f = Math.pow(10, digits || 0);
  var x = value * f;
  var r = Math.round(x);
  if (Math.abs(x % 1) === 0.5 && r % 2 !== 0) r -= 1;
  return r / f;
}

function percent(value) { return pyRound(Math.max(0, Math.min(1, value)) * 100); }

// ---------- Reguläre Ausdrücke mit Umlauten ----------
// JavaScript kennt \b nur für ASCII. wordRegex() ersetzt \b durch eine Wortgrenze, die auch ä, ö, ü, ß kennt.

var WB_ = '(?:(?<=[\\p{L}\\p{N}_])(?![\\p{L}\\p{N}_])|(?<![\\p{L}\\p{N}_])(?=[\\p{L}\\p{N}_]))';
function wordRegex(source, flags) {
  return new RegExp(source.replace(/\\b/g, WB_), (flags || '') + 'u');
}

// ---------- Textzerlegung ----------

var STOP_ = ['der', 'die', 'das', 'und', 'oder', 'ein', 'eine', 'einer', 'eines', 'einem', 'einen', 'ist', 'sind',
  'wird', 'werden', 'soll', 'sollen', 'muss', 'müssen', 'im', 'in', 'am', 'an', 'auf', 'aus', 'bei', 'mit', 'nach',
  'von', 'vor', 'zu', 'zum', 'zur', 'für', 'fur', 'ich', 'wir', 'sie', 'es', 'nicht', 'auch', 'als', 'wie', 'dass',
  'damit', 'um', 'den', 'dem', 'des', 'bitte', 'noch', 'nur', 'so', 'sehr', 'kann', 'können', 'mehr', 'dann', 'wenn',
  'aber',
  // Englisch (viele Inhalte in Jira und Confluence sind englisch)
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'is', 'are', 'was', 'were',
  'be', 'been', 'it', 'its', 'this', 'that', 'these', 'those', 'as', 'not', 'no', 'we', 'you', 'they', 'he', 'she',
  'will', 'would', 'should', 'can', 'could', 'must', 'shall', 'has', 'have', 'had', 'do', 'does', 'if', 'then', 'than',
  'but', 'so', 'also', 'only', 'please', 'into', 'about', 'which', 'who', 'what', 'when', 'where', 'how', 'all', 'any'];
var SUFFIXES_ = ['ungen', 'ung', 'en', 'er', 'es', 'e', 'n', 's'];

function normalizeText(text) {
  text = String(text).toLowerCase().replace(/ß/g, 'ss');
  text = text.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');
  // Fast alle Texte sind nach den Umlauten reines ASCII: dann ist nichts mehr zu tun (spart die teure Zerlegung).
  return /[^\x00-\x7f]/.test(text) ? text.normalize('NFKD').replace(/[^\x00-\x7f]/g, '') : text;
}

var STOP_SET_ = null;
function stopSet_() {
  if (!STOP_SET_) {
    STOP_SET_ = {};
    STOP_.forEach(function (w) { STOP_SET_[normalizeText(w)] = true; });
  }
  return STOP_SET_;
}

function stem_(word) {
  for (var i = 0; i < SUFFIXES_.length; i++) {
    var s = SUFFIXES_[i];
    if (word.length > s.length + 4 && word.slice(-s.length) === s) return word.slice(0, -s.length);
  }
  return word;
}

/** Wortstämme eines Textes ohne Füllwörter (für Offline-Embedder, Schlüsselwort-Abgleich, Antwortauswahl). */
var TOKEN_MEMO_ = {}, TOKEN_MEMO_N_ = 0;
function tokens(text) {
  var stop = stopSet_();
  var words = normalizeText(text).match(/[a-z0-9]+/g) || [], out = [];
  // Wörter wiederholen sich über tausende Abschnitte: jeden Wortstamm nur einmal ausrechnen ('' = Füllwort oder zu kurz).
  for (var i = 0; i < words.length; i++) {
    var w = words[i], t = TOKEN_MEMO_[w];
    if (t === undefined || typeof t !== 'string') {
      t = !stop[w] && w.length > 1 ? stem_(w) : '';
      if (TOKEN_MEMO_N_ > 300000) { TOKEN_MEMO_ = {}; TOKEN_MEMO_N_ = 0; }
      TOKEN_MEMO_[w] = t; TOKEN_MEMO_N_ += 1;
    }
    if (t) out.push(t);
  }
  return out;
}

function tokenSet(text) {
  var set = {};
  tokens(text).forEach(function (t) { set[t] = true; });
  return set;
}

function countIntersection(a, b) {
  var n = 0;
  for (var k in a) if (b[k]) n++;
  return n;
}

// ---------- Offline-Embedder ----------

var CRC_TABLE_ = null;
function crc32(str) {
  if (!CRC_TABLE_) {
    CRC_TABLE_ = [];
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE_[n] = c >>> 0;
    }
  }
  var crc = 0xFFFFFFFF;
  for (var i = 0; i < str.length; i++) crc = CRC_TABLE_[(crc ^ str.charCodeAt(i)) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function l2_(vec) {
  var sum = 0;
  for (var i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  var norm = Math.sqrt(sum) || 1;
  for (var j = 0; j < vec.length; j++) vec[j] = vec[j] / norm;
  return vec;
}

function dot(a, b) {
  var s = 0;
  for (var i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// ---------- Datenschutz ----------

var EMAIL_RX_ = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
var PHONE_RX_ = /(?<![\w.])\+?\d[\d \t\/()-]{5,}\d(?![\w.])/g;

// Jira-Erwähnungen ([~name], [~accountid:…]) und Profil-Links nennen Personen: vor der KI immer weg
var MENTION_RX_ = /\[~(?:accountid:)?[^\]\s]{1,80}\]|\/secure\/ViewProfile\.jspa\?name=[^\s|\]]+/g;

/** Maskiert Erwähnungen von Personen, E-Mail-Adressen und Telefonnummern, bevor Text an ein LLM geht. */
function redact(text) {
  return String(text).replace(MENTION_RX_, '[Person]').replace(EMAIL_RX_, '[E-Mail]').replace(PHONE_RX_, function (m) {
    var digits = (m.match(/\d/g) || []).length;
    return digits >= 7 ? '[Telefon]' : m;
  });
}

/** Setzt Werte in eine Vorlage ein ({name}). Der Text wird wörtlich eingesetzt: „$&“ oder „{list}“ darin bleiben, was sie sind. */
function fill_(template, values) {
  // Inhalte (Tickets, Seiten, Wünsche) können die Begrenzer der Prompts nicht nachbauen: <<< und >>> werden entschärft.
  return String(template).replace(/\{([a-z_]+)\}/g, function (m, k) {
    return Object.prototype.hasOwnProperty.call(values, k) ? String(values[k]).replace(/<{3,}/g, '‹‹‹').replace(/>{3,}/g, '›››') : m;
  });
}

/**
 * Begrenzer für einen Prompt: zufällig je Aufruf (UUID, 96 Bit), nur aus Buchstaben (die Schwärzung lässt ihn unverändert).
 * Nicht aus dem Inhalt ableitbar; wer Text in ein Ticket schreibt, kann ihn nicht erraten.
 */
function promptNonce_(prefix) {
  var hex = String(Utilities.getUuid()).replace(/[^0-9a-f]/gi, '').toLowerCase();
  return String(prefix || 'N') + hex.replace(/[0-9]/g, function (d) { return 'ghijklmnop'.charAt(Number(d)); }).slice(0, 24);
}

// ---------- Sonstiges ----------

function compareKeys_(ka, kb) {
  if (Array.isArray(ka)) {
    for (var i = 0; i < ka.length; i++) {
      var c = compareKeys_(ka[i], kb[i]);
      if (c) return c;
    }
    return 0;
  }
  if (ka instanceof Date) { ka = ka.getTime(); kb = kb.getTime(); }
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

/** Stabile Sortierung wie Python sorted(key=..., reverse=...); Schlüssel dürfen Listen sein (Tupel). */
function sortBy(list, keyFn, reverse) {
  var copy = list.slice();
  copy.sort(function (a, b) {
    var c = compareKeys_(keyFn(a), keyFn(b));
    return reverse ? -c : c;
  });
  return copy;
}

function upper(s) { return String(s || '').toUpperCase(); }

// ---------- Messwerte je Aufruf (für ?perf=1 und das Ausführungsprotokoll) ----------

// Zähler einer Ausführung. vx: Vertex-Aufrufe und Tokens (Gemini laut usageMetadata, Embedding laut statistics).
function perfNew_() {
  return { fetches: 0, fetchMs: 0, cacheHits: 0, cacheMisses: 0, driveMs: 0, driveFiles: 0, driveBytes: 0,
    vx: { llm_calls: 0, llm_in: 0, llm_out: 0, llm_think: 0, emb_calls: 0, emb_texts: 0, emb_tokens: 0, rank_calls: 0, rank_records: 0, rank_q: 0, retries: 0, retry_ok: 0 },
    vm: {} }; // vm: Token je Gemini-Modell {Modell: [ein, aus, Nachdenken, Aufrufe]} für die Kostenschätzung
}
var PERF_ = perfNew_();
function perfReset_() { PERF_ = perfNew_(); }

// ---------- aus dem früheren Mess-Code übernommen (Betrieb braucht sie) ----------

/** Messungen im Editor zählen nicht gegen das KI-Tageslimit je Person (sonst liefe „neu“ ohne Reranker). */
function measureNoLimit_(c) { if (c.llm && c.llm.dailyLimit) c.llm.dailyLimit = 0; }

var QUAL_DEADLINE_ = 0;               // Ende der laufenden Etappe; Karten und Prüffälle halten sich daran (Cards.gs, Pruefstand.gs)
