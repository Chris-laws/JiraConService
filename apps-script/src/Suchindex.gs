/**
 * Index: die Lesefassung für die Suche, getrennt vom Speicher des Abgleichs (Store.gs).
 *
 * Warum: Früher lud jede Anfrage den ganzen Speicher (rund 19 MB, etwa 6 Sekunden) und rechnete Stichwörter und
 * Vektoren für alle Abschnitte neu. Der Index wird stattdessen einmal nach dem Abgleich gebaut und in kleine,
 * unveränderliche Teile zerlegt. Eine Anfrage lädt nur, was sie braucht:
 *
 *   meta-<n>    Verzeichnis der Tickets/Seiten (Titel, Status, Stream, Karte, Länge für BM25), immer
 *   cent        Mittelpunkte der Vektor-Gruppen (IVF), immer
 *   part-<n>    Vektoren einer Gruppe (Abschnitte und Karten, 8 Bit), nur die Gruppen nahe der Anfrage
 *   lex-<n>     Stichwort-Index (BM25, je Wortstamm die Tickets/Seiten), nur die Teile der Wörter der Anfrage
 *   cont-<n>    Originaltexte der Abschnitte, nur für die Kandidaten
 *
 * Unveränderlich und versioniert: Jeder Teil liegt in einer Datei reqalign-ix-<fingerabdruck>.json. Gleicher Inhalt
 * ergibt denselben Namen, unveränderte Teile werden also wiederverwendet. Ein Manifest nennt alle Teile einer
 * Fassung; reqalign-ix-active.json zeigt auf das aktive Manifest. Umschalten ist ein einziger Schreibvorgang, eine
 * Suche sieht immer eine vollständige Fassung. Zurück: indexZurueck. Ein abgebrochener Aufbau hinterlässt nur
 * Dateien, auf die nichts zeigt; der nächste Lauf macht weiter (gleicher Inhalt, gleiche Namen).
 *
 * Gebaut wird nur aus einem vollständigen Speicher (nichts wartet aufs Einbetten, alle Abschnitte mit derselben
 * Embedding-Version). Bis dahin bleibt die alte Fassung aktiv: Vektoren verschiedener Modelle mischen sich nie.
 *
 * Vektoren: IVF-Flat. Die Vektoren sind in Gruppen geteilt (sphärisches k-Means); eine Anfrage vergleicht genau
 * innerhalb der Gruppen, deren Mittelpunkt ihr am nächsten liegt. Bei wenigen Vektoren gibt es nur eine Gruppe
 * (genaue Suche). Ob IVF hier schneller ist bei vernachlässigbarem Verlust, misst indexMessen.
 *
 * Laden: erst der Script-Cache (Inhalt unveränderlich, also nie veraltet), dann Drive. Ein Cache-Fehlgriff ist nur
 * langsamer, nie falsch.
 */

var IX_FORMAT_ = 2;              // 2: Gruppen mit Radius (Schranke für die Suche), Zahl der Karten
var IX_ACTIVE_ = 'reqalign-ix-active.json';
var IX_META_DOCS_ = 2000;        // so viele Tickets/Seiten je Verzeichnis-Teil
var IX_LEX_SHARDS_ = 128;        // Teile des Stichwort-Index
var IX_CONT_SHARDS_ = 128;       // Teile der Originaltexte
var IX_EXACT_BELOW_ = 3000;      // unter so vielen Vektoren: eine Gruppe, genaue Suche
var IX_NPROBE_ = 12;             // so viele Gruppen durchsucht eine Anfrage mindestens
var IX_MIN_SCAN_ = 0.12;         // und mindestens dieser Anteil aller Vektoren
var IX_MAX_SCAN_ = 0.5;          // Suchbudget: höchstens dieser Anteil aller Vektoren (dann meldet die Suche „Budget erreicht“)
var IX_BOUND_SLACK_ = 0.002;     // Rundungsreserve der Schranke
var IX_KMEANS_SAMPLE_ = 3000;    // Stichprobe für die Mittelpunkte (Rechenzeit im Abgleich)
var IX_KMEANS_ITER_ = 6;
var IX_RECLUSTER_DAYS_ = 7;      // Mittelpunkte spätestens so oft neu
var IX_RECLUSTER_GROWTH_ = 0.25; // oder wenn sich die Zahl der Vektoren so stark ändert
var IX_PIECE_ = 95000;           // Zeichen je Cache-Eintrag (Grenze 100 KB)
var IX_CACHE_SECONDS_ = 21600;
var IX_ACTIVE_SECONDS_ = 600;    // so lange gilt der Zeiger auf die aktive Fassung im Cache
var IX_KEEP_ = 2;                // so viele Fassungen bleiben erhalten (aktive und eine zum Zurückschalten)
var IX_CARD_NO_ = 1023;          // Platz der Karte in der Kennung eines Vektors (Abschnitte haben 0 bis 80)
var IX_TITLE_W_ = 3, IX_CARD_W_ = 2, IX_BODY_W_ = 1, IX_BODY_TERMS_ = 1500, IX_SPLIT_W_ = 0.5;
var IX_BM25_K1_ = 1.2, IX_BM25_B_ = 0.75;

// ---------- Zahlen ----------

/** Vektor als 8-Bit-Werte in ein Int8Array schreiben (normiert auf den größten Betrag). */
function ixQuantize_(vec, out, at) {
  var max = 0, n = vec.length;
  for (var i = 0; i < n; i++) { var a = vec[i] < 0 ? -vec[i] : vec[i]; if (a > max) max = a; }
  for (var j = 0; j < n; j++) out[at + j] = max ? Math.round(vec[j] / max * 127) : 0;
}
/** Int8Array → Base64 (eigene Umsetzung: kein Umweg über Utilities, gleich schnell in Node und Apps Script). */
var IX_B64_ = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function ixB64Encode_(bytes) {
  var out = [], n = bytes.length, i = 0, s = '';
  for (; i + 2 < n; i += 3) {
    var x = ((bytes[i] & 255) << 16) | ((bytes[i + 1] & 255) << 8) | (bytes[i + 2] & 255);
    s += IX_B64_.charAt(x >> 18) + IX_B64_.charAt((x >> 12) & 63) + IX_B64_.charAt((x >> 6) & 63) + IX_B64_.charAt(x & 63);
    if (s.length > 8000) { out.push(s); s = ''; }
  }
  if (i < n) {
    var y = (bytes[i] & 255) << 16 | (i + 1 < n ? (bytes[i + 1] & 255) << 8 : 0);
    s += IX_B64_.charAt(y >> 18) + IX_B64_.charAt((y >> 12) & 63) + (i + 1 < n ? IX_B64_.charAt((y >> 6) & 63) : '=') + '=';
  }
  out.push(s);
  return out.join('');
}
var IX_B64_DEC_ = null;
function ixB64Decode_(text) {
  if (!IX_B64_DEC_) { IX_B64_DEC_ = new Int16Array(128); for (var a = 0; a < 64; a++) IX_B64_DEC_[IX_B64_.charCodeAt(a)] = a; IX_B64_DEC_[45] = 62; IX_B64_DEC_[95] = 63; }
  var s = String(text), len = s.length;
  while (len > 0 && s.charCodeAt(len - 1) === 61) len--;
  var out = new Int8Array(Math.floor(len * 3 / 4)), buf = 0, bits = 0, k = 0;
  for (var i = 0; i < len; i++) {
    buf = ((buf << 6) | IX_B64_DEC_[s.charCodeAt(i) & 127]) & 0xffffff;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[k++] = (buf >> bits) & 0xff; }
  }
  return out;
}
/** Int8-Vektoren (hintereinander) → Float32Array, jeder Vektor auf Länge 1 normiert. */
function ixFloat_(bytes, dims) {
  var n = Math.floor(bytes.length / dims), out = new Float32Array(n * dims);
  for (var v = 0; v < n; v++) {
    var o = v * dims, sum = 0;
    for (var i = 0; i < dims; i++) sum += bytes[o + i] * bytes[o + i];
    var inv = sum ? 1 / Math.sqrt(sum) : 0;
    for (var j = 0; j < dims; j++) out[o + j] = bytes[o + j] * inv;
  }
  return out;
}
function ixNormalize_(vec) {
  var out = new Float32Array(vec.length), sum = 0;
  for (var i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
  var inv = sum ? 1 / Math.sqrt(sum) : 0;
  for (var j = 0; j < vec.length; j++) out[j] = vec[j] * inv;
  return out;
}
function ixDot_(a, ao, b, bo, dims) {
  var s = 0;
  for (var i = 0; i < dims; i++) s += a[ao + i] * b[bo + i];
  return s;
}
/**
 * Reihenfolge der Gruppen für eine Anfrage q (normiert) mit Obergrenze der Ähnlichkeit je Gruppe: Liegt die Anfrage im
 * Winkel α zum Mittelpunkt und jeder Vektor der Gruppe höchstens im Winkel ρ (Radius), ist kein Vektor der Gruppe
 * ähnlicher als cos(max(0, α − ρ)) (Dreiecksungleichung auf der Kugel). Liefert {order, bound, first}; first = so viele
 * Gruppen werden in jedem Fall durchsucht (IX_NPROBE_, IX_MIN_SCAN_), exact: alle.
 */
function ixProbePlan_(seg, q, exact) {
  var m = seg.m;
  if (!(m.groups > 1)) return { order: [0], bound: [1], first: 1 };
  var cent = seg.view.centroids(), gs = [], clamp = function (x) { return Math.max(-1, Math.min(1, x)); };
  for (var g = 0; g < m.groups; g++) {
    if (!((m.sizes || [])[g] > 0)) continue;
    var a = ixDot_(cent, g * m.dims, q, 0, m.dims), r = m.rad ? m.rad[g] : -1;
    var b = Math.cos(Math.max(0, Math.acos(clamp(a)) - Math.acos(clamp(r))));
    gs.push([b, a, g]);
  }
  gs.sort(function (x, y) { return y[0] - x[0] || y[1] - x[1]; });
  var order = gs.map(function (x) { return x[2]; }), bound = gs.map(function (x) { return x[0]; });
  if (exact) return { order: order, bound: bound, first: order.length };
  var first = 0, sum = 0;
  while (first < order.length && (first < IX_NPROBE_ || sum < m.items * IX_MIN_SCAN_)) { sum += m.sizes[order[first]]; first += 1; }
  return { order: order, bound: bound, first: Math.max(1, first) };
}

/** Kleiner Zufallsgenerator mit festem Startwert: derselbe Bestand ergibt dieselben Gruppen (Wiederverwendung der Dateien). */
function ixRandom_(seed) {
  var x = seed >>> 0 || 1;
  return function () { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
}

// ---------- Gruppen (sphärisches k-Means) ----------

/** Mittelpunkte für n Vektoren (Float32Array, normiert). Liefert Float32Array(k * dims), k = Zahl der Gruppen. */
function ixKMeans_(vecs, n, dims, k, seed) {
  if (k <= 1) return ixMeanCentroid_(vecs, n, dims);
  var rnd = ixRandom_(seed), sample = [], i;
  for (i = 0; i < n; i++) sample.push(i);
  for (i = sample.length - 1; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)), t = sample[i]; sample[i] = sample[j]; sample[j] = t; }
  sample = sample.slice(0, Math.min(n, IX_KMEANS_SAMPLE_));
  var cent = new Float32Array(k * dims);
  for (var c0 = 0; c0 < k; c0++) cent.set(vecs.subarray(sample[c0 % sample.length] * dims, sample[c0 % sample.length] * dims + dims), c0 * dims);
  var assign = new Int32Array(sample.length);
  for (var it = 0; it < IX_KMEANS_ITER_; it++) {
    var sums = new Float32Array(k * dims), counts = new Int32Array(k);
    for (var s = 0; s < sample.length; s++) {
      var best = ixNearest_(cent, k, dims, vecs, sample[s] * dims);
      assign[s] = best; counts[best] += 1;
      var o = sample[s] * dims, bo = best * dims;
      for (var d = 0; d < dims; d++) sums[bo + d] += vecs[o + d];
    }
    for (var c = 0; c < k; c++) {
      if (!counts[c]) { // leere Gruppe: neu mit einem zufälligen Vektor besetzen
        var r = sample[Math.floor(rnd() * sample.length)];
        cent.set(vecs.subarray(r * dims, r * dims + dims), c * dims);
        continue;
      }
      var norm = 0;
      for (var e = 0; e < dims; e++) norm += sums[c * dims + e] * sums[c * dims + e];
      var inv = norm ? 1 / Math.sqrt(norm) : 0;
      for (var f = 0; f < dims; f++) cent[c * dims + f] = sums[c * dims + f] * inv;
    }
  }
  return cent;
}
function ixMeanCentroid_(vecs, n, dims) {
  var sum = new Float32Array(dims);
  for (var v = 0; v < n; v++) for (var d = 0; d < dims; d++) sum[d] += vecs[v * dims + d];
  return ixNormalize_(sum);
}
function ixNearest_(cent, k, dims, vecs, o) {
  var best = 0, bestS = -Infinity;
  for (var c = 0; c < k; c++) {
    var s = ixDot_(cent, c * dims, vecs, o, dims);
    if (s > bestS) { bestS = s; best = c; }
  }
  return best;
}
function ixGroups_(n) { return n < IX_EXACT_BELOW_ ? 1 : Math.max(8, Math.min(256, Math.round(Math.sqrt(n)))); }

// ---------- Stichwörter ----------

/** Wortstämme eines Textes mit Gewicht (Titel und Karte zählen mehr als der Fließtext). */
function ixAddTerms_(tf, text, weight, limit) {
  var t = tokens(text);
  if (limit) t = t.slice(0, limit);
  for (var i = 0; i < t.length; i++) tf[t[i]] = (tf[t[i]] || 0) + weight;
  return t.length * weight;
}
/**
 * Zerlegt ein langes Wort in zwei bekannte Teile (deutsche Komposita: „Bestellvorschlag“ → „bestell“, „vorschlag“),
 * auch mit Fugen-s. known(term) sagt, ob ein Teil im Bestand vorkommt. Liefert [] oder [links, rechts].
 */
function ixSplit_(term, known) {
  if (term.length < 9 || /\d/.test(term)) return [];
  for (var i = term.length - 4; i >= 4; i--) {
    var right = term.slice(i), left = term.slice(0, i);
    if (!known(right)) continue;
    if (known(left)) return [left, right];
    if (left.charAt(left.length - 1) === 's' && known(left.slice(0, -1)) && left.length > 4) return [left.slice(0, -1), right];
  }
  return [];
}
function ixLexShard_(term, n) { return storeHash_(term) % (n || IX_LEX_SHARDS_); }
function ixContShard_(key, n) { return storeHash_(key) % (n || IX_CONT_SHARDS_); }
/** Fingerabdruck dessen, was der Index von einem Ticket/einer Seite hält: ändert er sich, gehört es ins Delta. */
function ixDocSig_(d) {
  return storeHash_(JSON.stringify([d.title, d.url, d.status, d.res, d.stream, d.epic, d.space, d.updated, d.h || '', d.card ? cardSummary_(d.card) : '', !!d.cardVec, d.dl, d.jk])) + ':' + (d.chunks || []).length;
}

// ---------- Aufbau ----------

/**
 * Baut den Index aus Dokumenten: [{source, id, title, url, status, stream, epic, space, updated, res, card, cardVec,
 * dl, jk, chunks: [{no, heading, text, vec}]}]. Vektoren als Zahlenlisten (normiert oder nicht). prev: altes Manifest
 * (Mittelpunkte werden wiederverwendet, solange der Bestand ähnlich bleibt). Liefert {files: {name: inhalt}, manifest}.
 */
function ixAssemble_(docs, opts) {
  opts = opts || {};
  var lexN = opts.lexShards || IX_LEX_SHARDS_, contN = opts.contShards || IX_CONT_SHARDS_, metaN = opts.metaDocs || IX_META_DOCS_;
  var dims = 0, items = [], vecList = [];
  docs.forEach(function (d) { (d.chunks || []).forEach(function (ch) { if (ch.vec && !dims) dims = ch.vec.length; }); if (d.cardVec && !dims) dims = d.cardVec.length; });
  // Verzeichnis
  var meta = { key: [], src: [], id: [], title: [], url: [], st: [], res: [], sr: [], ep: [], sp: [], up: [], card: [], len: [], dl: [], jk: [], nch: [], sg: [] };
  var tfs = [], vocab = Object.create(null); // ohne Prototyp: Wörter wie „constructor“ sind normale Schlüssel
  docs.forEach(function (d, i) {
    meta.key.push(d.source + ':' + d.id); meta.src.push(d.source); meta.id.push(String(d.id)); meta.title.push(d.title || '');
    meta.url.push(d.url || ''); meta.st.push(d.status || null); meta.res.push(d.res || null); meta.sr.push(d.stream || null);
    meta.ep.push(d.epic || null); meta.sp.push(d.space || null); meta.up.push(d.updated ? new Date(d.updated).toISOString() : null);
    meta.card.push(d.card ? cardSummary_(d.card) : ''); meta.dl.push(d.dl && d.dl.length ? d.dl : null); meta.jk.push(d.jk && d.jk.length ? d.jk : null);
    meta.nch.push((d.chunks || []).length); meta.sg.push(d.sg || ixDocSig_(d));
    var tf = Object.create(null), len = 0;
    len += ixAddTerms_(tf, d.title || '', IX_TITLE_W_);
    if (d.card) len += ixAddTerms_(tf, cardText_('', d.card), IX_CARD_W_);
    if (d.terms) { // schon zerlegt (Index im Speicher): nicht noch einmal
      var bt = d.terms.length > IX_BODY_TERMS_ ? d.terms.slice(0, IX_BODY_TERMS_) : d.terms;
      for (var bi = 0; bi < bt.length; bi++) tf[bt[bi]] = (tf[bt[bi]] || 0) + IX_BODY_W_;
      len += bt.length * IX_BODY_W_;
    } else len += ixAddTerms_(tf, (d.chunks || []).map(function (ch) { return (ch.heading ? ch.heading + '\n' : '') + ch.text; }).join('\n'), IX_BODY_W_, IX_BODY_TERMS_);
    meta.len.push(Math.round(len));
    tfs.push(tf);
    Object.keys(tf).forEach(function (t) { vocab[t] = (vocab[t] || 0) + 1; });
    (d.chunks || []).forEach(function (ch) { if (ch.vec) { items.push(i * 1024 + ch.no); vecList.push(ch.vec); } });
    if (d.cardVec) { items.push(i * 1024 + IX_CARD_NO_); vecList.push(d.cardVec); }
  });
  // Komposita: Teile zusätzlich (schwächer) aufnehmen, wenn beide Teile im Bestand vorkommen
  var known = function (t) { return (vocab[t] || 0) >= 2; };
  tfs.forEach(function (tf) {
    Object.keys(tf).forEach(function (t) {
      ixSplit_(t, known).forEach(function (part) { tf[part] = (tf[part] || 0) + tf[t] * IX_SPLIT_W_; });
    });
  });
  var lex = [];
  for (var s = 0; s < lexN; s++) lex.push(Object.create(null));
  tfs.forEach(function (tf, i) {
    Object.keys(tf).forEach(function (t) {
      var sh = lex[ixLexShard_(t, lexN)];
      sh[t] = (sh[t] ? sh[t] + ' ' : '') + i + ':' + (Math.round(tf[t] * 10) / 10);
    });
  });
  var totalLen = meta.len.reduce(function (a, b) { return a + b; }, 0);
  // Vektoren: normiert, 8 Bit, in Gruppen
  var n = items.length, flat = new Float32Array(n * dims);
  vecList.forEach(function (v, k) { var nv = ixNormalize_(v); flat.set(nv, k * dims); });
  var prev = opts.prev || null, groups = opts.groups || ixGroups_(n), cent = null, clustered = opts.now || new Date().toISOString();
  var reuse = prev && prev.dims === dims && prev.ver === opts.ver && prev.groups === groups && prev.cent_n &&
    Math.abs(n - prev.cent_n) <= prev.cent_n * IX_RECLUSTER_GROWTH_ && prev.clustered &&
    (new Date(opts.now || Date.now()) - new Date(prev.clustered)) < IX_RECLUSTER_DAYS_ * 86400000 && opts.prevCent;
  if (reuse) { cent = opts.prevCent; clustered = prev.clustered; } else if (n) cent = ixKMeans_(flat, n, dims, groups, 12345 + n);
  var parts = [];
  for (var g = 0; g < groups; g++) parts.push([]);
  for (var it = 0; it < n; it++) parts[groups > 1 ? ixNearest_(cent, groups, dims, flat, it * dims) : 0].push(it);
  var files = {}, add = function (name, value) { files[name] = value; };
  // Eine Gruppe kann auf mehrere Dateien verteilt sein (ungleich große Gruppen, lange Vektoren): part-<g>, part-<g>-1 …
  var per = Math.max(50, Math.floor(STORE_FILE_FILL_ / 2 / ((dims || 1) * 4 / 3 + 12))), pieces = [];
  parts.forEach(function (list, g) {
    var count = Math.max(1, Math.ceil(list.length / per));
    pieces.push(count);
    for (var pc = 0; pc < count; pc++) {
      var slice = list.slice(pc * per, (pc + 1) * per), ids = [];
      if (opts.raw) { // Index im Speicher: normierte Vektoren direkt, ohne 8 Bit und Base64
        var fl = new Float32Array(slice.length * dims);
        slice.forEach(function (it, k) { fl.set(flat.subarray(it * dims, it * dims + dims), k * dims); ids.push(items[it]); });
        add('part-' + g + (pc ? '-' + pc : ''), { ids: ids, f: fl });
        continue;
      }
      var bytes = new Int8Array(slice.length * dims);
      slice.forEach(function (it, k) { ixQuantize_(vecList[it], bytes, k * dims); ids.push(items[it]); });
      add('part-' + g + (pc ? '-' + pc : ''), { ids: ids, v: ixB64Encode_(bytes) });
    }
  });
  // Radius je Gruppe: kleinster Kosinus eines Vektors zu seinem Mittelpunkt, gerechnet mit genau den Werten, die die
  // Suche sieht (8 Bit, wieder normiert). Daraus folgt eine feste Obergrenze der Ähnlichkeit jeder Gruppe zur Anfrage.
  var rad = parts.map(function () { return 1; }), cards = 0;
  if (n) {
    var cb = new Int8Array(groups * dims);
    for (var c = 0; c < groups; c++) ixQuantize_(cent.subarray(c * dims, c * dims + dims), cb, c * dims);
    add('cent', { v: ixB64Encode_(cb) });
    var centF = ixFloat_(cb, dims), one = new Int8Array(dims);
    parts.forEach(function (list, g) {
      list.forEach(function (it) {
        var v;
        if (opts.raw) v = flat.subarray(it * dims, it * dims + dims);
        else { ixQuantize_(vecList[it], one, 0); v = ixFloat_(one, dims); }
        var cs = groups > 1 ? ixDot_(centF, g * dims, v, 0, dims) : -1;
        if (cs < rad[g]) rad[g] = cs;
      });
    });
    items.forEach(function (id) { if (id % 1024 === IX_CARD_NO_) cards += 1; });
  }
  lex.forEach(function (sh, k) { add('lex-' + k, sh); });
  // Originaltexte
  var cont = [];
  for (var q = 0; q < contN; q++) cont.push({});
  docs.forEach(function (d) {
    cont[ixContShard_(d.source + ':' + d.id, contN)][d.source + ':' + d.id] = (d.chunks || []).map(function (ch) {
      return ch.heads && ch.heads.length ? [ch.no, ch.heading || '', ch.text || '', ch.heads] : [ch.no, ch.heading || '', ch.text || ''];
    });
  });
  cont.forEach(function (sh, k) { add('cont-' + k, sh); });
  var metaParts = Math.max(1, Math.ceil(docs.length / metaN));
  for (var m = 0; m < metaParts; m++) {
    var piece = {};
    Object.keys(meta).forEach(function (f) { piece[f] = meta[f].slice(m * metaN, (m + 1) * metaN); });
    add('meta-' + m, piece);
  }
  var manifest = { format: IX_FORMAT_, ver: opts.ver || '', emb: opts.emb || '', dims: dims, lex_shards: lexN, cont_shards: contN, groups: groups, items: n, docs: docs.length,
    meta_parts: metaParts, avgdl: docs.length ? totalLen / docs.length : 1, clustered: clustered, cent_n: reuse ? prev.cent_n : n,
    sizes: parts.map(function (l) { return l.length; }), pieces: pieces, rad: rad.map(function (r) { return Math.round(r * 1e4) / 1e4 - 1e-4; }), cards: cards, store_fp: opts.storeFp || '', built: opts.now || new Date().toISOString() };
  return { files: files, manifest: manifest };
}

/** Kurze Zeile aus der Karte für Verzeichnis und Reranker. */
function cardSummary_(card) {
  return [card.r, card.o ? 'Objekt: ' + card.o : '', card.p ? 'Prozess: ' + card.p : '', card.ch ? 'Änderung: ' + card.ch : '',
    card.ts ? 'Soll: ' + card.ts : '', card.sc ? 'Gilt für: ' + card.sc : '']
    .filter(String).join(' · ').slice(0, 400);
}

// ---------- Lesen ----------

/**
 * Lesesicht auf eine Fassung. source liefert die Teile: memory (alles schon da) oder drive (Manifest mit Datei-IDs,
 * Laden über Cache und Drive). Merkt sich innerhalb einer Ausführung alles, was schon geladen ist.
 */
function IxView(manifest, source) {
  this.m = manifest;
  this.src = source;
  this.memo = {};
  this.parts = {};
  this.timing = { load: 0, parse: 0, files: 0, cache_hits: 0 };
}
IxView.prototype.get_ = function (names) {
  var self = this, want = names.filter(function (n) { return !(n in self.memo); });
  if (want.length) {
    var t0 = Date.now(), got = this.src.load(want, this.timing);
    want.forEach(function (n) { self.memo[n] = got[n] === undefined ? null : got[n]; });
    this.timing.load += Date.now() - t0;
  }
  var out = {};
  names.forEach(function (n) { out[n] = self.memo[n]; });
  return out;
};
/** Verzeichnis aller Tickets/Seiten (zusammengesetzt aus seinen Teilen). */
IxView.prototype.meta = function () {
  if (this.metaAll) return this.metaAll;
  var names = [];
  for (var m = 0; m < (this.m.meta_parts || 1); m++) names.push('meta-' + m);
  var got = this.get_(names), all = null;
  names.forEach(function (n) {
    var p = got[n];
    if (!p) throw new SourceUnavailable('Index unvollständig (' + n + ' fehlt). Im Editor indexAktualisieren ausführen.');
    if (!all) { all = {}; Object.keys(p).forEach(function (f) { all[f] = []; }); }
    Object.keys(p).forEach(function (f) { Array.prototype.push.apply(all[f], p[f]); });
  });
  all.pos = {};
  all.key.forEach(function (k, i) { all.pos[k] = i; });
  this.metaAll = all;
  return all;
};
IxView.prototype.centroids = function () {
  if (this.cent !== undefined) return this.cent;
  var c = this.get_(['cent']).cent;
  this.cent = c ? ixFloat_(ixB64Decode_(c.v), this.m.dims) : null;
  return this.cent;
};
/** Vektoren einer Gruppe: {ids, vecs: Float32Array}. */
IxView.prototype.partitions = function (list) {
  var self = this, want = list.filter(function (g) { return !self.parts[g]; }), names = [];
  want.forEach(function (g) {
    for (var pc = 0; pc < ((self.m.pieces || [])[g] || 1); pc++) names.push('part-' + g + (pc ? '-' + pc : ''));
  });
  if (names.length) {
    var got = this.get_(names), t0 = Date.now();
    want.forEach(function (g) {
      var ids = [], chunks = [], total = 0;
      for (var pc = 0; pc < ((self.m.pieces || [])[g] || 1); pc++) {
        var p = got['part-' + g + (pc ? '-' + pc : '')];
        if (!p) continue;
        Array.prototype.push.apply(ids, p.ids);
        var v = p.f || ixFloat_(ixB64Decode_(p.v), self.m.dims);
        chunks.push(v); total += v.length;
      }
      var vecs = chunks.length === 1 ? chunks[0] : new Float32Array(total), at = 0;
      if (chunks.length > 1) chunks.forEach(function (v) { vecs.set(v, at); at += v.length; });
      self.parts[g] = { ids: ids, vecs: chunks.length ? vecs : new Float32Array(0) };
    });
    this.timing.parse += Date.now() - t0;
  }
  return list.map(function (g) { return self.parts[g]; });
};
IxView.prototype.lex = function (terms) {
  var shards = {}, names = [];
  var n = this.m.lex_shards;
  terms.forEach(function (t) { var s = ixLexShard_(t, n); if (!shards[s]) { shards[s] = true; names.push('lex-' + s); } });
  var got = this.get_(names), out = {};
  terms.forEach(function (t) { var sh = got['lex-' + ixLexShard_(t, n)]; out[t] = sh && Object.prototype.hasOwnProperty.call(sh, t) ? sh[t] : ''; });
  return out;
};
/** Abschnitte von Tickets/Seiten: {key: [[no, überschrift, text, überschriften?]]}. */
IxView.prototype.content = function (keys) {
  var names = [], seen = {}, cn = this.m.cont_shards;
  keys.forEach(function (k) { var n = 'cont-' + ixContShard_(k, cn); if (!seen[n]) { seen[n] = true; names.push(n); } });
  var got = this.get_(names), out = {};
  keys.forEach(function (k) { var sh = got['cont-' + ixContShard_(k, cn)]; out[k] = (sh && sh[k]) || []; });
  return out;
};

/** Quelle für einen Index, der schon ganz im Speicher liegt (Testdaten, Live ohne Drive-Speicher). */
function IxMemorySource(files) { this.files = files; }
IxMemorySource.prototype.load = function (names) {
  var self = this, out = {};
  names.forEach(function (n) { out[n] = self.files[n] === undefined ? null : self.files[n]; });
  return out;
};

/**
 * Quelle für den Index im Drive: Teile über Cache (unveränderlicher Inhalt, Schlüssel = Fingerabdruck), sonst aus
 * Drive, mehrere Dateien gleichzeitig über die Drive-API (nur lesend, GET), ersatzweise einzeln über DriveApp.
 */
function IxDriveSource(manifest) { this.m = manifest; }
IxDriveSource.prototype.load = function (names, timing) {
  var self = this, cache = CacheService.getScriptCache(), refs = {}, keys = [];
  names.forEach(function (n) {
    var f = self.m.files[n];
    if (!f) return;
    refs[n] = f;
    for (var p = 0; p < (f.pieces || 1); p++) keys.push('ix:' + f.hash + ':' + p);
  });
  var hit = {};
  for (var i = 0; i < keys.length; i += 100) {
    try { var part = cache.getAll(keys.slice(i, i + 100)); Object.keys(part).forEach(function (k) { hit[k] = part[k]; }); } catch (e) { /* Cache nicht verfügbar: Drive */ }
  }
  var out = {}, missing = [];
  Object.keys(refs).forEach(function (n) {
    var f = refs[n], text = '';
    for (var p = 0; p < (f.pieces || 1); p++) {
      var piece = hit['ix:' + f.hash + ':' + p];
      if (piece === undefined || piece === null) { text = null; break; }
      text += piece;
    }
    if (text === null) missing.push(n); else { out[n] = text; timing.cache_hits += 1; }
  });
  if (missing.length) {
    var texts = driveReadFiles_(missing.map(function (n) { return refs[n].id; }));
    var put = {}, bad = [];
    missing.forEach(function (n, k) {
      var text = texts[k], f = refs[n];
      if (text === null) { bad.push(n); return; } // gelöscht oder nicht erreichbar: nie still mit leerem Teil weitersuchen
      if (textHash_(text) !== f.hash) { ixMarkBad_(f.hash); bad.push(n); return; } // alle prüfen, dann melden: der Neubau ersetzt alle auf einmal
      out[n] = text;
      for (var p = 0; p * IX_PIECE_ < text.length || p === 0; p++) put['ix:' + f.hash + ':' + p] = text.slice(p * IX_PIECE_, (p + 1) * IX_PIECE_);
    });
    if (bad.length) throw new SourceUnavailable('Indexdatei ' + bad.join(', ') + ' ist beschädigt oder fehlt. Im Editor indexAktualisieren (IndexBuild.gs) ausführen.');
    timing.files += missing.length;
    try { ixCachePut_(cache, put); } catch (e) { /* Cache voll: nur langsamer */ }
  }
  var parsed = {};
  Object.keys(out).forEach(function (n) { parsed[n] = JSON.parse(out[n]); });
  return parsed;
};
/** Merkt sich Indexdateien, deren Inhalt nicht zur Prüfsumme passt: der nächste Aufbau schreibt sie neu (Store.gs). */
var IX_BAD_PROP_ = 'REQALIGN_IX_DEFEKT';
function ixMarkBad_(hash) {
  try {
    var props = PropertiesService.getScriptProperties(), list = JSON.parse(props.getProperty(IX_BAD_PROP_) || '[]');
    if (list.indexOf(hash) < 0) { list.push(hash); props.setProperty(IX_BAD_PROP_, JSON.stringify(list.slice(-50))); }
  } catch (e) { /* nur ein Hinweis: die Größenprüfung beim Aufbau greift trotzdem */ }
}
function ixBadList_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(IX_BAD_PROP_) || '[]'); } catch (e) { return []; }
}
function ixClearBad_(hash) {
  try {
    var props = PropertiesService.getScriptProperties(), list = ixBadList_().filter(function (h) { return h !== hash; });
    if (list.length) props.setProperty(IX_BAD_PROP_, JSON.stringify(list)); else props.deleteProperty(IX_BAD_PROP_);
  } catch (e) { /* egal */ }
}
function ixCachePut_(cache, put) {
  var keys = Object.keys(put), batch = {}, size = 0;
  keys.forEach(function (k) {
    batch[k] = put[k]; size += put[k].length;
    if (size > 900000) { cache.putAll(batch, IX_CACHE_SECONDS_); batch = {}; size = 0; }
  });
  if (Object.keys(batch).length) cache.putAll(batch, IX_CACHE_SECONDS_);
}


/**
 * Die aktive Fassung: {main: manifest, delta: {manifest, files} oder null, gone: [schlüssel]} oder null, wenn noch
 * kein Index gebaut ist. Der Zeiger liegt eine Minute im Cache; Manifest und Delta sind unveränderlich (Fingerabdruck).
 */
function ixActive_(store) {
  var cache = CacheService.getScriptCache(), raw = null;
  try { raw = cache.get('ix:active'); } catch (e) { raw = null; }
  var ptr = raw ? JSON.parse(raw) : store.read_(IX_ACTIVE_);
  if (!ptr || !ptr.main) return null;
  if (!raw) { try { cache.put('ix:active', JSON.stringify(ptr), IX_ACTIVE_SECONDS_); } catch (e) { /* egal */ } }
  return ixLoadPointer_(ptr);
}
/** Manifest und Delta zu einem Zeiger {main, delta, gone} laden. */
function ixLoadPointer_(ptr) {
  var files = { main: ptr.main };
  if (ptr.delta) files.delta = ptr.delta;
  var got = new IxDriveSource({ files: files }).load(Object.keys(files), { cache_hits: 0, files: 0 });
  if (!got.main) throw new SourceUnavailable('Suchindex nicht lesbar. Im Editor indexAktualisieren ausführen.');
  return { main: got.main, delta: got.delta || null, gone: ptr.gone || [], at: ptr.at || null };
}
