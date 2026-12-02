/**
 * Embedding: aus Text wird ein Vektor (eine Zahlenreihe für die Bedeutung).
 *
 * VertexEmbedder   Vertex AI (multilingual), für die Suche nach Bedeutung
 * HashingEmbedder  ohne Netz (Wortstämme und Zeichen-4-Gramme), für Testdaten und als Rückfall
 * FallbackEmbedder Vertex mit Rückfall auf den Offline-Embedder, wenn Vertex nicht erreichbar ist
 */

/**
 * Embeddings über Vertex AI (multilingual, passend für deutsche Tickets). Damit nicht jede Seite alle Tickets neu
 * einbettet, liegen die Vektoren 6 Stunden im Script-Cache. Der Cache hält höchstens 1.000 Einträge für alle
 * Nutzer zusammen; deshalb steckt nicht jeder Vektor in einem eigenen Eintrag, sondern alle in 128 Fächern
 * (je Fach ein Eintrag), kompakt als 8-Bit-Werte. 5.000 Texte brauchen so etwa 40 KB je Fach.
 */
var EMB_SHARDS_ = 128;
var EMB_SHARD_MAX_ = 98000; // Zeichen je Fach (Base64, also Bytes), unter der Grenze von 100 KB je Cache-Eintrag
var EMB_SECONDS_ = 21600;

function VertexEmbedder(project, location, model, dims) {
  this.name = 'vertex';
  this.project = project;
  this.location = location;
  this.model = model;
  this.dims = dims || null; // kürzere Vektoren (outputDimensionality), z. B. für den Drive-Speicher
  this.batch = 50;
  this.parallel = 6;
}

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

VertexEmbedder.prototype.embed = function (texts) {
  var cache = CacheService.getScriptCache();
  var self = this;
  var prefix = 'embs:' + this.model.replace(/[^\w.-]/g, '') + (this.dims ? '@' + this.dims : '') + ':';
  var ids = texts.map(function (t) {
    var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, self.model + (self.dims ? '@' + self.dims : '') + '\n' + (t || ' '), Utilities.Charset.UTF_8);
    return { shard: prefix + (((digest[0] % EMB_SHARDS_) + EMB_SHARDS_) % EMB_SHARDS_), hash: Utilities.base64EncodeWebSafe(digest.slice(1, 13)) };
  });
  var shardKeys = ids.map(function (x) { return x.shard; }).filter(function (k, i, all) { return all.indexOf(k) === i; });
  var shards = {};
  var raw = cache.getAll(shardKeys);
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
      payload: JSON.stringify(self.dims
        ? { instances: chunk.map(function (i) { return { content: texts[i] || ' ' }; }), parameters: { outputDimensionality: self.dims } }
        : { instances: chunk.map(function (i) { return { content: texts[i] || ' ' }; }) }) };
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
    for (var g = 0; g < chunks.length; g += this.parallel) {
      var group = chunks.slice(g, g + this.parallel);
      var responses = send(group);
      // Zu viele Anfragen (429): kurz warten und die betroffenen Pakete einmal wiederholen.
      var limited = group.filter(function (chunk, n) { return responses[n].getResponseCode() === 429; });
      if (limited.length) {
        Utilities.sleep(1500);
        var again = send(limited);
        limited.forEach(function (chunk, n) { responses[group.indexOf(chunk)] = again[n]; });
      }
      // Erst alle Antworten der Gruppe verarbeiten, dann einen Fehler melden: fertige Vektoren gehen nicht verloren.
      var failure = null;
      group.forEach(function (chunk, n) {
        var code = responses[n].getResponseCode();
        var data = null;
        if (code < 200 || code >= 300) failure = failure || 'antwortete mit HTTP ' + code;
        else {
          try { data = JSON.parse(responses[n].getContentText()); } catch (e) { failure = failure || 'lieferte kein JSON'; }
        }
        if (!data) return;
        if (!Array.isArray(data.predictions) || data.predictions.length !== chunk.length) {
          failure = failure || 'lieferte eine unerwartete Embedding-Antwort';
          return;
        }
        chunk.forEach(function (i, k) {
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
    try { if (Object.keys(out).length) cache.putAll(out, EMB_SECONDS_); } catch (e) { /* Cache voll: egal */ }
  }
  return vectors;
};

/** Wortstämme plus Zeichen-4-Gramme (fängt Komposita wie Bestellvorschlag/Bestellvorschläge). Ohne Netz. */
function HashingEmbedder(dim, ngram, ngramWeight) {
  this.name = 'hashing';
  this.dim = dim || 2048;
  this.ngram = ngram || 4;
  this.ngramWeight = ngramWeight === undefined ? 0.35 : ngramWeight;
}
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
    this.primary.embed(['Verbindungstest']);
  } catch (exc) {
    if (!(exc instanceof LlmUnavailable)) throw exc;
    this.useFallback_(exc);
  }
};
FallbackEmbedder.prototype.useFallback_ = function (exc) {
  this.failed = true;
  this.notices.push('Vertex Embeddings nicht erreichbar (' + exc.message + '). Ähnlichkeiten werden offline berechnet.');
};
FallbackEmbedder.prototype.embed = function (texts) {
  this.check_();
  return (this.failed ? this.fallback : this.primary).embed(texts);
};
