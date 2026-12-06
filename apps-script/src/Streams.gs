/**
 * Stream-Zuordnung aus den vorhandenen Tickets (ersetzt die frühere Platzhalter-Tabelle).
 *
 * Profile (beim Aufbau des Haupt-Index, Datei reqalign-streams.json): Für jeden Wert von „Functionally responsible“
 * (Stream) die Tickets mit diesem Wert, je Ticket ein Vektor (die Karte, sonst der Mittelwert seiner Abschnitte).
 * Daraus bis zu STREAM_PROTOS_ Prototypen je Stream (sphärisches k-Means), damit ein Stream mit mehreren Themen nicht
 * auf einen verwaschenen Mittelpunkt schrumpft. Je Prototyp die Tickets, die ihm am nächsten liegen (Beispiele).
 * Optional beschreibt STREAM_BESCHREIBUNG (Skripteigenschaft, JSON {"Stream": "Zuständig für …"}) die fachliche
 * Zuständigkeit; die Beschreibung wird ein weiterer Prototyp.
 *
 * Zuordnung eines Textes (je Teilanforderung):
 *   Nachbarn    die ähnlichsten Tickets aus der Suche, gewichtet nach Ähnlichkeit (weich, relativ zum besten)
 *   Prototypen  Ähnlichkeit zum nächsten Prototyp je Stream
 * Beides zusammen ergibt einen Anteil je Stream. Zugeordnet wird nur, was klar vorn liegt; mehrere Streams, wenn sie
 * nah beieinander liegen (Multi-Label). Liegt nichts klar vorn, bleibt die Zuordnung offen (keine erzwungene Wahl).
 * Jede Zuordnung nennt Beispieltickets als Begründung.
 */

var STREAMS_FILE_ = 'reqalign-streams.json';
var STREAM_PROTOS_ = 3;          // höchstens so viele Prototypen je Stream
var STREAM_PER_PROTO_ = 15;      // ein weiterer Prototyp erst ab so vielen Tickets je Prototyp
var STREAM_MIN_TICKETS_ = 3;     // Streams mit weniger Tickets bekommen kein Profil
var STREAM_NEIGHBOURS_ = 10;     // so viele ähnlichste Tickets stimmen ab
var STREAM_T_KNN_ = 0.05;        // Weichheit der Nachbar-Gewichte (Kosinus-Abstand zum besten Nachbarn)
var STREAM_T_PROTO_ = 0.03;      // Weichheit über die Prototypen
var STREAM_W_KNN_ = 0.6;         // Anteil der Nachbarn an der Gesamtwertung (Rest: Prototypen)
var STREAM_ASSIGN_ = 0.35;       // so viel Anteil braucht der erste Stream für eine Zuordnung
var STREAM_MULTI_ = 0.6;         // weitere Streams, wenn sie mindestens diesen Bruchteil des ersten erreichen
var STREAM_MULTI_MIN_ = 0.2;     // und mindestens diesen Anteil haben

/** Baut die Profile aus den Dokumenten des Index-Aufbaus (ixStoreDocs_). Liefert die Datei (ohne sie zu schreiben). */
function streamProfilesBuild_(docs, emb, descriptions, descVecs) {
  var by = {};
  docs.forEach(function (d) {
    if (d.source !== 'jira' || !d.stream) return;
    var v = d.cardVec ? Array.prototype.slice.call(d.cardVec) : null;
    if (!v) {
      var vs = d.chunks.filter(function (ch) { return ch.vec; }).map(function (ch) { return ch.vec; });
      if (!vs.length) return;
      v = new Array(vs[0].length).fill(0);
      vs.forEach(function (x) { var n = ixNormalize_(x); for (var i = 0; i < v.length; i++) v[i] += n[i]; });
    }
    (by[d.stream] = by[d.stream] || []).push({ key: d.id, v: ixNormalize_(v) });
  });
  var out = { v: 1, emb: emb, built: new Date().toISOString(), streams: {} };
  Object.keys(by).sort().forEach(function (name) {
    var list = by[name];
    if (list.length < STREAM_MIN_TICKETS_) return;
    var dims = list[0].v.length, flat = new Float32Array(list.length * dims);
    list.forEach(function (x, i) { flat.set(x.v, i * dims); });
    var k = Math.max(1, Math.min(STREAM_PROTOS_, Math.floor(list.length / STREAM_PER_PROTO_)));
    var cent = k > 1 ? ixKMeans_(flat, list.length, dims, k, 777 + list.length) : ixMeanCentroid_(flat, list.length, dims);
    var members = [];
    for (var g = 0; g < k; g++) members.push([]);
    list.forEach(function (x, i) {
      var best = ixNearest_(cent, k, dims, flat, i * dims);
      members[best].push([ixDot_(cent, best * dims, flat, i * dims, dims), x.key]);
    });
    var protos = [];
    members.forEach(function (m, g) {
      if (!m.length) return;
      m.sort(function (a, b) { return b[0] - a[0]; });
      var bytes = new Int8Array(dims);
      ixQuantize_(cent.subarray(g * dims, g * dims + dims), bytes, 0);
      protos.push({ v: ixB64Encode_(bytes), n: m.length, ex: m.slice(0, 3).map(function (x) { return x[1]; }) });
    });
    out.streams[name] = { n: list.length, protos: protos };
  });
  Object.keys(descriptions || {}).forEach(function (name, i) {
    if (!out.streams[name] || !descVecs || !descVecs[i]) return;
    var bytes = new Int8Array(descVecs[i].length);
    ixQuantize_(descVecs[i], bytes, 0);
    out.streams[name].desc = ixB64Encode_(bytes);
  });
  return out;
}

/** Profile lesen (einmal je Ausführung). null ohne Datei oder bei anderer Embedding-Version. */
function streamProfiles_(c, emb) {
  if (c.streamProfiles !== undefined) return c.streamProfiles;
  var file = c.store ? c.store.read_(STREAMS_FILE_) : null;
  if (!file || !file.streams || (emb && file.emb !== emb)) { c.streamProfiles = null; return null; }
  c.streamProfiles = streamProfilesParse_(file);
  return c.streamProfiles;
}

/** Datei → Prototypen als Gleitkomma-Vektoren. */
function streamProfilesParse_(file) {
  var dims = 0, out = {};
  var vec = function (b64) { var b = ixB64Decode_(b64); return ixFloat_(b, b.length); };
  Object.keys(file.streams).forEach(function (name) {
    var s = file.streams[name];
    out[name] = { n: s.n, protos: s.protos.map(function (p) { var f = vec(p.v); dims = f.length; return { f: f, n: p.n, ex: p.ex }; }),
      desc: s.desc ? vec(s.desc) : null };
  });
  return { streams: out, dims: dims, emb: file.emb };
}

function streamSoftmax_(pairs, t) { // [[name, value]] → {name: anteil}
  if (!pairs.length) return {};
  var max = Math.max.apply(null, pairs.map(function (p) { return p[1]; })), sum = 0, out = {};
  pairs.forEach(function (p) { var e = Math.exp((p[1] - max) / t); out[p[0]] = e; sum += e; });
  Object.keys(out).forEach(function (k) { out[k] /= sum; });
  return out;
}

/**
 * Ordnet einen Text Streams zu. qvec: normierter Vektor der Anfrage (oder null), rows: Treffer der Suche (Abschnitte
 * mit source, doc_id, stream, vec, rerank), opts.exclude: Ticket-Schlüssel, die nicht mitstimmen (Bewertung).
 * Liefert {assigned: [{id, name, share, votes, examples, basis}], candidates: [...], open: bool, reason}.
 */
function streamClassify_(c, qvec, rows, opts) {
  opts = opts || {};
  var skip = {};
  (opts.exclude || []).forEach(function (k) { skip[k] = true; });
  // Nachbarn: je Ticket die beste Ähnlichkeit (Bedeutung; ohne Vektor der Rerank-Wert)
  var best = {};
  rows.forEach(function (r) {
    if (r.source !== 'jira' || !r.stream || skip[r.doc_id]) return;
    var sim = r.vec !== null && r.vec !== undefined ? r.vec : r.card_sim !== null && r.card_sim !== undefined ? r.card_sim : r.rerank !== null && r.rerank !== undefined ? r.rerank : null;
    if (sim === null) return;
    if (!best[r.doc_id] || sim > best[r.doc_id].sim) best[r.doc_id] = { id: r.doc_id, stream: r.stream, sim: sim };
  });
  var nb = Object.keys(best).map(function (k) { return best[k]; }).sort(function (a, b) { return b.sim - a.sim || (a.id < b.id ? -1 : 1); }).slice(0, STREAM_NEIGHBOURS_);
  var knn = {}, votes = {}, examples = {}, total = 0;
  if (nb.length) {
    var top = nb[0].sim;
    nb.forEach(function (n) {
      var w = Math.exp((n.sim - top) / STREAM_T_KNN_);
      knn[n.stream] = (knn[n.stream] || 0) + w; total += w;
      votes[n.stream] = (votes[n.stream] || 0) + 1;
      (examples[n.stream] = examples[n.stream] || []).push(n.id);
    });
    Object.keys(knn).forEach(function (k) { knn[k] /= total; });
  }
  // Prototypen
  var prof = qvec ? streamProfiles_(c, opts.emb) : null, proto = {}, protoEx = {};
  if (prof && qvec.length === prof.dims) {
    var pairs = Object.keys(prof.streams).map(function (name) {
      var s = prof.streams[name], bestP = -Infinity, ex = [];
      s.protos.forEach(function (p) { var v = ixDot_(p.f, 0, qvec, 0, prof.dims); if (v > bestP) { bestP = v; ex = p.ex; } });
      if (s.desc) bestP = Math.max(bestP, ixDot_(s.desc, 0, qvec, 0, prof.dims));
      protoEx[name] = ex;
      return [name, bestP];
    });
    proto = streamSoftmax_(pairs, STREAM_T_PROTO_);
  }
  var names = distinct_(Object.keys(knn).concat(Object.keys(proto)));
  var hasK = nb.length > 0, hasP = Object.keys(proto).length > 0;
  if (!names.length) return { assigned: [], candidates: [], open: true, reason: 'Keine Tickets mit Stream in der Nähe und keine Stream-Profile.' };
  var wk = hasK && hasP ? STREAM_W_KNN_ : hasK ? 1 : 0;
  var scored = names.map(function (name) {
    var share = wk * (knn[name] || 0) + (1 - wk) * (proto[name] || 0);
    var ex = distinct_((examples[name] || []).concat(protoEx[name] || [])).slice(0, 3);
    return { id: name, name: streamName_(name), share: pyRound(100 * share), votes: votes[name] || 0, examples: ex,
      basis: (knn[name] ? 'Nachbarn' : '') + (knn[name] && proto[name] ? ' und ' : '') + (proto[name] ? 'Profil' : '') };
  }).sort(function (a, b) { return b.share - a.share || (a.id < b.id ? -1 : 1); });
  var first = scored[0], assigned = [];
  if (first.share >= STREAM_ASSIGN_ * 100) {
    assigned = scored.filter(function (s, i) { return i === 0 || (s.share >= STREAM_MULTI_ * first.share && s.share >= STREAM_MULTI_MIN_ * 100); }).slice(0, 3);
  }
  return { assigned: assigned, candidates: scored.slice(0, 4), open: !assigned.length,
    reason: assigned.length ? '' : 'Kein Stream liegt klar vorn (bester ' + first.name + ' mit ' + first.share + ' %).' };
}

/** Anzeigename eines Streams: Werte aus Jira sind schon richtig geschrieben; kleingeschriebene Kennungen werden lesbar. */
function streamName_(id) {
  if (String(id) !== String(id).toLowerCase()) return String(id);
  return String(id).replace(/(^|[\s_-])(\p{L})/gu, function (m, a, b) { return (a ? ' ' : '') + b.toUpperCase(); });
}

/** Optional: fachliche Zuständigkeit je Stream aus STREAM_BESCHREIBUNG ({"Stream": "Text"}). */
function streamDescriptions_(s) {
  try {
    var raw = JSON.parse(s.streamDescriptions || '{}'), out = {};
    Object.keys(raw || {}).forEach(function (k) { if (typeof raw[k] === 'string' && raw[k].trim()) out[k] = raw[k].trim().slice(0, 1000); });
    return out;
  } catch (e) { return {}; }
}

/** Profile neu bauen und speichern (nach einem neuen Haupt-Index). */
function streamProfilesSave_(c, docs, emb) {
  var desc = streamDescriptions_(c.settings), names = Object.keys(desc), vecs = null;
  if (names.length && !/^hashing@/.test(emb)) {
    try { vecs = storeSyncEmbedder_(c).embed(names.map(function (n) { return n + ': ' + desc[n]; }), EMB_TASK_DOC_); } catch (exc) { if (!(exc instanceof LlmUnavailable)) throw exc; }
  } else if (names.length) {
    vecs = new HashingEmbedder().embed(names.map(function (n) { return n + ': ' + desc[n]; }));
  }
  var file = streamProfilesBuild_(docs, emb, desc, vecs);
  c.store.write_(STREAMS_FILE_, file);
  return Object.keys(file.streams).length;
}

/** Im Editor: Stream-Profile ansehen (Zahl der Tickets, Prototypen, Beispiele). */
function streamsZeigen() {
  var c = buildContainer(), file = c.store ? c.store.read_(STREAMS_FILE_) : null;
  if (!file) { Logger.log('Noch keine Stream-Profile. Sie entstehen mit dem nächsten Haupt-Index (indexAktualisieren).'); return null; }
  var lines = ['Stream-Profile vom ' + file.built + ' (' + Object.keys(file.streams).length + ' Streams):'];
  Object.keys(file.streams).forEach(function (k) {
    var s = file.streams[k];
    lines.push(k + ': ' + s.n + ' Tickets, ' + s.protos.length + ' Prototypen (' + s.protos.map(function (p) { return p.n + ', z. B. ' + p.ex.join(' '); }).join(' | ') + ')' + (s.desc ? ', mit Beschreibung' : ''));
  });
  Logger.log(lines.join('\n'));
  return file;
}
