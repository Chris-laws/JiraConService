/**
 * Embedding: aus Text wird ein Vektor (eine Zahlenreihe für die Bedeutung).
 *
 * VertexEmbedder   Vertex AI (multilingual), für die Suche nach Bedeutung
 * HashingEmbedder  ohne Netz (Wortstämme und Zeichen-4-Gramme), für Testdaten und als Rückfall
 * FallbackEmbedder Vertex mit Rückfall auf den Offline-Embedder, wenn Vertex nicht erreichbar ist
 *
 * Aufgabentyp: Vertex bettet Suchanfragen (RETRIEVAL_QUERY) und Dokumente (RETRIEVAL_DOCUMENT) unterschiedlich ein.
 * Eine kurze Anfrage und ein langer Abschnitt sind keine gleichartigen Texte; ohne Aufgabentyp liegen die Ähnlichkeiten
 * eng beieinander (am echten Bestand 0,68 bis 0,91). Jeder Aufruf nennt deshalb seinen Aufgabentyp.
 *
 * Version: Modell, Länge und Aufgabentyp bilden zusammen die Embedding-Version (embeddingVersion_). Vektoren
 * verschiedener Versionen werden nie gemischt: der Index merkt sich seine Version, die Anfrage wird mit genau dieser
 * Version eingebettet (Index.gs).
 */

/**
 * Bekannte Modelle über Vertex AI. batch: Texte je Anfrage; dims: erlaubte Längen (Matryoshka, Vertex kürzt und
 * normiert); chars: so viel Text geht höchstens hinein (Modellgrenze 2.048 Token, deutsch etwa 3 Zeichen je Token,
 * mit Reserve). Unbekannte Modelle laufen mit vorsichtigen Werten.
 */
var EMB_MODELS_ = {
  'gemini-embedding-001': { batch: 1, dims: [768, 1536, 3072], chars: 6000, tasks: true },
  'text-multilingual-embedding-002': { batch: 50, dims: [256, 512, 768], chars: 6000, tasks: true },
  'text-embedding-005': { batch: 50, dims: [256, 512, 768], chars: 6000, tasks: true }
};
var EMB_DEFAULT_DIMS_ = 768;
var EMB_TASK_QUERY_ = 'RETRIEVAL_QUERY';
var EMB_TASK_DOC_ = 'RETRIEVAL_DOCUMENT';

function embProfile_(model) {
  if (EMB_MODELS_[model]) return EMB_MODELS_[model];
  // Unbekanntes Modell: Gemini-Embeddings nehmen einen Text je Anfrage, die text-…-Modelle bis zu 250
  return /^gemini-embedding/.test(String(model)) ? { batch: 1, dims: [], chars: 6000, tasks: true } : { batch: 50, dims: [], chars: 6000, tasks: true };
}

/** Erlaubte Länge für ein Modell: gewünscht, sonst die nächstkleinere erlaubte, sonst die Standardlänge des Modells. */
function embDims_(model, wanted) {
  var allowed = embProfile_(model).dims, w = Number(wanted) || EMB_DEFAULT_DIMS_;
  if (!allowed.length) return w;
  var fit = allowed.filter(function (d) { return d <= w; });
  return fit.length ? fit[fit.length - 1] : allowed[0];
}

/** Kennung der Embedding-Version: Modell, Länge, Aufgabentypen. Ändert sich eine davon, wird neu eingebettet. */
function embeddingVersion_(model, dims) { return String(model) + '@' + dims + '/qd1'; }

/**
 * Embeddings über Vertex AI (multilingual, passend für deutsche Tickets und englische Seiten). Damit nicht jede
 * Anfrage neu eingebettet wird, liegen die Vektoren 6 Stunden im Script-Cache. Der Cache hält höchstens 1.000
 * Einträge für alle Nutzer zusammen; deshalb steckt nicht jeder Vektor in einem eigenen Eintrag, sondern alle in
 * 128 Fächern (je Fach ein Eintrag), kompakt als 8-Bit-Werte.
 */
var EMB_SHARDS_ = 128;
var EMB_SHARD_MAX_ = 98000; // Zeichen je Fach (Base64, also Bytes), unter der Grenze von 100 KB je Cache-Eintrag
var EMB_SECONDS_ = 21600;
var EMB_RETRY_WAIT_MS_ = [2000, 6000]; // Wartezeiten bei HTTP 429, bevor ein Paket erneut geschickt wird

function VertexEmbedder(project, location, model, dims) {
  var prof = embProfile_(model);
  this.name = 'vertex';
  this.project = project;
  this.location = location;
  this.model = model;
  this.dims = dims ? embDims_(model, dims) : null; // null = Standardlänge des Modells
  this.batch = prof.batch;
  this.chars = prof.chars;
  this.tasks = prof.tasks;
  this.parallel = prof.batch === 1 ? 20 : 6; // Modelle mit einem Text je Anfrage: mehr Anfragen gleichzeitig
  this.useCache = true; // Der Abgleich schaltet ihn ab: beim Aufbau ist fast jeder Text neu, der Cache kostet dort nur Zeit
}
VertexEmbedder.prototype.version = function () { return embeddingVersion_(this.model, this.dims || 0); };

/**
 * Nur für die Diagnose (quantisierungPruefen): Vektoren in voller Genauigkeit (Float, normiert), ohne Cache und ohne
 * 8-Bit-Speicherung. Die Suche nutzt das nie.
 */
VertexEmbedder.prototype.embedFloat = function (texts, task) {
  var self = this, url = vertexModelUrl(this.project, this.location, this.model, 'predict'), out = [];
  for (var i = 0; i < texts.length; i += this.batch) {
    var part = texts.slice(i, i + this.batch);
    assertReadOnly_('POST', url);
    var res, data = null;
    try {
      res = UrlFetchApp.fetch(url, { method: 'post', headers: vertexHeaders(self.project), contentType: 'application/json', muteHttpExceptions: true,
        payload: JSON.stringify(embBody_(part, self.tasks ? (task === EMB_TASK_QUERY_ ? EMB_TASK_QUERY_ : EMB_TASK_DOC_) : null, self.dims)) });
    } catch (exc) {
      throw new LlmUnavailable('POST ' + url + ' fehlgeschlagen: ' + safeFetchMessage_(exc));
    }
    if (res.getResponseCode() !== 200) throw new LlmUnavailable('POST ' + url + ' antwortete mit HTTP ' + res.getResponseCode());
    try { data = JSON.parse(res.getContentText()); } catch (e) { data = null; }
    if (!data || !Array.isArray(data.predictions) || data.predictions.length !== part.length) throw new LlmUnavailable('Embedding-Antwort unerwartet');
    PERF_.vx.emb_calls += 1;
    data.predictions.forEach(function (p) { PERF_.vx.emb_texts += 1; out.push(l2_(p.embeddings.values.slice())); });
  }
  return out;
};

/** Vektor als 8-Bit-Werte (Base64). Beim Lesen wird wieder normiert, die Skalierung fällt dabei heraus. */
function packVector_(vec) {
  var max = 0;
  for (var i = 0; i < vec.length; i++) max = Math.max(max, Math.abs(vec[i]));
  var bytes = vec.map(function (v) { return max ? Math.round(v / max * 127) : 0; });
  return Utilities.base64Encode(bytes);
}
var B64_ = null;
/**
 * Liest einen gepackten Vektor: Base64 direkt im Skript entschlüsseln (ein Aufruf von Utilities je Abschnitt wäre bei
 * tausenden Abschnitten der langsamste Teil der Suche), als 8-Bit-Werte mit Vorzeichen lesen und normieren.
 */
function unpackVector_(text) {
  if (!B64_) {
    B64_ = {};
    var abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    for (var a = 0; a < abc.length; a++) B64_[abc.charCodeAt(a)] = a;
    B64_[45] = 62; B64_[95] = 63; // websichere Schreibweise
  }
  var s = String(text), len = s.length;
  while (len > 0 && s.charCodeAt(len - 1) === 61) len--;
  var n = Math.floor(len * 3 / 4), out = new Array(n), buf = 0, bits = 0, k = 0, sum = 0;
  for (var i = 0; i < len; i++) {
    buf = ((buf << 6) | (B64_[s.charCodeAt(i)] || 0)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      var b = (buf >> bits) & 0xff;
      if (b > 127) b -= 256;
      out[k++] = b;
      sum += b * b;
    }
  }
  var norm = Math.sqrt(sum) || 1;
  for (var j = 0; j < n; j++) out[j] = out[j] / norm;
  return out;
}

/**
 * Bettet Texte ein. task: RETRIEVAL_QUERY für Suchanfragen, RETRIEVAL_DOCUMENT (Standard) für alles, was im Index liegt.
 * Zu lange Texte werden an einer Wortgrenze gekürzt, bevor Vertex sie still abschneidet.
 */
// Nur für Queries, nur auf dieser Instanz. Ein Gruppenaufruf versorgt auch
// die Einzelsuchen. Kopien schützen vor Normalisierung durch den Aufrufer.
VertexEmbedder.prototype.embed = function (texts, task) {
  if (!this.useCache || task !== EMB_TASK_QUERY_ || texts.length > 32) return this.embedBatch_(texts, task);
  var memo = this.queryMemo_ || (this.queryMemo_ = new Map()), need = [], seen = new Map(), self = this;
  var keys = texts.map(function (t) { return embClip_(t, self.chars); });
  keys.forEach(function (k) { if (!memo.has(k) && !seen.has(k)) { seen.set(k, need.length); need.push(k); } });
  var got = need.length ? this.embedBatch_(need, task) : [];
  var out = keys.map(function (k) { return (memo.has(k) ? memo.get(k) : got[seen.get(k)]).slice(); });
  need.forEach(function (k,i) {
    if (memo.size >= 32) memo.delete(memo.keys().next().value);
    memo.set(k, got[i]);
  });
  return out;
};
VertexEmbedder.prototype.embedBatch_ = function (texts, task) {
  var cache = CacheService.getScriptCache();
  var self = this;
  task = task === EMB_TASK_QUERY_ ? EMB_TASK_QUERY_ : EMB_TASK_DOC_;
  texts = texts.map(function (t) { return embClip_(t, self.chars); });
  var tag = this.model.replace(/[^\w.-]/g, '') + (this.dims ? '@' + this.dims : '') + (this.tasks ? '/' + task.charAt(10) : '');
  var prefix = 'embs:' + tag + ':';
  var ids = texts.map(function (t) {
    var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, tag + '\n' + (t || ' '), Utilities.Charset.UTF_8);
    return { shard: prefix + (((digest[0] % EMB_SHARDS_) + EMB_SHARDS_) % EMB_SHARDS_), hash: Utilities.base64EncodeWebSafe(digest.slice(1, 13)) };
  });
  var shardKeys = ids.map(function (x) { return x.shard; }).filter(function (k, i, all) { return all.indexOf(k) === i; });
  var shards = {};
  var raw = this.useCache ? cache.getAll(shardKeys) : {};
  shardKeys.forEach(function (k) {
    try { shards[k] = raw[k] ? JSON.parse(raw[k]) : {}; } catch (e) { shards[k] = {}; }
  });

  var vectors = new Array(texts.length);
  var missing = [];
  ids.forEach(function (id, i) {
    var packed = shards[id.shard][id.hash];
    if (packed) vectors[i] = unpackVector_(packed);
    else missing.push(i);
  });
  if (!missing.length) return vectors;

  var touched = {};
  var url = vertexModelUrl(this.project, this.location, this.model, 'predict');
  var chunks = [];
  for (var start = 0; start < missing.length; start += this.batch) chunks.push(missing.slice(start, start + this.batch));
  var request = function (chunk) {
    assertReadOnly_('POST', url);
    return { url: url, method: 'post', headers: vertexHeaders(self.project), contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify(embBody_(chunk.map(function (i) { return texts[i]; }), self.tasks ? task : null, self.dims)) };
  };
  var send = function (group) {
    try {
      return group.length === 1 ? [UrlFetchApp.fetch(url, request(group[0]))] : UrlFetchApp.fetchAll(group.map(request));
    } catch (exc) {
      throw new LlmUnavailable('POST ' + url + ' fehlgeschlagen: ' + safeFetchMessage_(exc));
    }
  };
  try {
    // Mehrere Pakete gleichzeitig (UrlFetchApp.fetchAll): 2.000 neue Texte dauern so Sekunden statt einer Minute.
    for (var g = 0, group; g < chunks.length; g += group.length) {
      group = chunks.slice(g, g + this.parallel);
      var responses = send(group);
      // Zu viele Anfragen (429): warten, die betroffenen Pakete wiederholen (bis zu zweimal) und mit diesem Embedder
      // danach weniger gleichzeitig schicken. Gebremst wird also nur, wenn Vertex es verlangt.
      for (var retry = 0; retry < EMB_RETRY_WAIT_MS_.length; retry++) {
        var limited = group.filter(function (chunk, n) { return responses[n].getResponseCode() === 429; });
        if (!limited.length) break;
        this.parallel = Math.max(2, Math.ceil(this.parallel / 2));
        Utilities.sleep(EMB_RETRY_WAIT_MS_[retry]);
        var again = send(limited);
        limited.forEach(function (chunk, n) { responses[group.indexOf(chunk)] = again[n]; });
      }
      // Erst alle Antworten der Gruppe verarbeiten, dann einen Fehler melden: fertige Vektoren gehen nicht verloren.
      var failure = null;
      group.forEach(function (chunk, n) {
        var code = responses[n].getResponseCode();
        var data = null;
        if (code < 200 || code >= 300) failure = failure || 'antwortete mit HTTP ' + code + errorDetail_(responses[n]);
        else {
          try { data = JSON.parse(responses[n].getContentText()); } catch (e) { failure = failure || 'lieferte kein JSON'; }
        }
        if (!data) return;
        if (!Array.isArray(data.predictions) || data.predictions.length !== chunk.length) {
          failure = failure || 'lieferte eine unerwartete Embedding-Antwort';
          return;
        }
        PERF_.vx.emb_calls += 1;
        chunk.forEach(function (i, k) {
          var st = data.predictions[k].embeddings.statistics || {};
          PERF_.vx.emb_texts += 1;
          PERF_.vx.emb_tokens += Number(st.token_count) || 0;
          var packed = packVector_(l2_(data.predictions[k].embeddings.values.slice()));
          vectors[i] = unpackVector_(packed); // gleiche Genauigkeit wie aus dem Cache
          shards[ids[i].shard][ids[i].hash] = packed;
          touched[ids[i].shard] = true;
        });
      });
      if (failure) throw new LlmUnavailable('POST ' + url + ' ' + failure);
    }
  } finally {
    // Auch bei einem Fehler mittendrin: was schon berechnet ist, bleibt im Cache.
    var out = {};
    Object.keys(touched).forEach(function (k) {
      var map = shards[k], names = Object.keys(map), text = JSON.stringify(map);
      while (text.length > EMB_SHARD_MAX_ && names.length) { delete map[names.shift()]; text = JSON.stringify(map); }
      out[k] = text;
    });
    try { if (self.useCache && Object.keys(out).length) cache.putAll(out, EMB_SECONDS_); } catch (e) { /* Cache voll: egal */ }
  }
  return vectors;
};

/** Anfrage an Vertex :predict. Aufgabentyp je Text, Länge als Parameter (Vertex kürzt und normiert). */
function embBody_(texts, task, dims) {
  var body = { instances: texts.map(function (t) { var x = { content: t || ' ' }; if (task) x.task_type = task; return x; }) };
  if (dims) body.parameters = { outputDimensionality: dims };
  return body;
}

/** Kürzt an einer Wortgrenze auf höchstens max Zeichen. */
function embClip_(text, max) {
  var t = String(text || '');
  if (t.length <= max) return t;
  var cut = t.lastIndexOf(' ', max);
  return t.slice(0, cut > max * 0.8 ? cut : max);
}

/** Wortstämme plus Zeichen-4-Gramme (fängt Komposita wie Bestellvorschlag/Bestellvorschläge). Ohne Netz. */
function HashingEmbedder(dim, ngram, ngramWeight) {
  this.name = 'hashing';
  this.dim = dim || 2048;
  this.ngram = ngram || 4;
  this.ngramWeight = ngramWeight === undefined ? 0.35 : ngramWeight;
}
HashingEmbedder.prototype.version = function () { return 'hashing@' + this.dim; };
HashingEmbedder.prototype.embed = function (texts) {
  var self = this;
  return texts.map(function (text) {
    var vec = new Array(self.dim);
    for (var i = 0; i < self.dim; i++) vec[i] = 0;
    tokens(text).forEach(function (tok) {
      var feats = [['w:' + tok, 1.0]];
      var padded = '_' + tok + '_';
      for (var j = 0; j < Math.max(padded.length - self.ngram + 1, 0); j++) {
        feats.push(['g:' + padded.slice(j, j + self.ngram), self.ngramWeight]);
      }
      feats.forEach(function (f) {
        var h = crc32(f[0]);
        var sign = (h >>> 31) & 1 ? 1.0 : -1.0;
        vec[h % self.dim] += sign * f[1];
      });
    });
    return l2_(vec);
  });
};

/**
 * Vertex-Embeddings mit Rückfall: Ist Vertex nicht erreichbar (z. B. Rolle fehlt), rechnet der Offline-Embedder
 * und oben auf der Seite steht ein Hinweis. Innerhalb eines Aufrufs bleibt es bei einem Embedder, damit
 * die Vektoren zueinander passen.
 */
function FallbackEmbedder(primary, notices) {
  this.primary = primary;
  this.fallback = new HashingEmbedder();
  this.notices = notices;
  this.failed = false;
  this.checked = false;
  // Der Name entscheidet über die Schwellwerte; wer ihn liest, löst den Verbindungstest aus.
  Object.defineProperty(this, 'name', { get: function () { this.check_(); return this.failed ? this.fallback.name : this.primary.name; } });
}
/** Verbindungstest erst beim ersten Einbetten, damit Seiten ohne Ähnlichkeitssuche keinen Vertex-Aufruf kosten. */
FallbackEmbedder.prototype.check_ = function () {
  if (this.checked) return;
  this.checked = true;
  try {
    this.primary.embed(['Verbindungstest'], EMB_TASK_QUERY_);
  } catch (exc) {
    if (!(exc instanceof LlmUnavailable)) throw exc;
    this.useFallback_(exc);
  }
};
FallbackEmbedder.prototype.useFallback_ = function (exc) {
  this.failed = true;
  this.notices.push('Vertex Embeddings nicht erreichbar (' + exc.message + '). Ähnlichkeiten werden offline berechnet.');
};
FallbackEmbedder.prototype.embed = function (texts, task) {
  this.check_();
  return (this.failed ? this.fallback : this.primary).embed(texts, task);
};
FallbackEmbedder.prototype.version = function () { this.check_(); return (this.failed ? this.fallback : this.primary).version(); };
