/**
 * Nachtlauf, Teil 3: Rangfolge aus mehreren Suchwegen und die Auswahl der besten Einstellung ohne weitere Aufrufe.
 *
 * Eine Einstellung (cfg) beschreibt den ganzen Weg von den Suchwegen bis zur angezeigten Reihenfolge:
 *   w     Gewicht je Suchweg (OV_CHANNELS_), 0 = Weg aus
 *   k     Konstante der Rangfusion (RRF)
 *   depth so viele Plätze je Weg zählen
 *   pool  so viele Tickets/Seiten nach der Fusion bekommt der Reranker; 0 = alle (erschöpfendes Reranking)
 *   fin   'f' nur Fusion (kein Reranker), 'r' Reihenfolge des Rerankers im Pool, 'm' Reranker-Rang und Fusion gemischt
 *   wr    Gewicht des Reranker-Rangs bei 'm'
 *
 * ovOrder_ ist die einzige Stelle, die daraus die Reihenfolge macht: die App (ovRetrieve_) und die Optimierung über
 * den Zwischenspeicher rufen dieselbe Funktion, mit Schlüsseln ('jira:ABC-1') oder mit Nummern aus der Dokumenttabelle
 * (nach Schlüssel sortiert, damit Gleichstände gleich aufgelöst werden). Die Optimierung sieht nie Wunschtexte,
 * nur Ränge; sie wählt auf der Entwicklungshälfte, die Lockbox prüft danach einmal.
 */

var OV_CHANNELS_ = ['lex', 'vec', 'card', 'lexW', 'vecW', 'cardW', 'lexP', 'vecP', 'cardP', 'd2q', 'd2qW', 'intent', 'card2', 'card2W'];
var OV_CH_W_ = ['lexW', 'vecW', 'cardW'];               // brauchen die Wunsch-Karte (ein Gemini-Aufruf)
var OV_CH_P_ = ['lexP', 'vecP', 'cardP'];               // brauchen die Zerlegung (ein Gemini-Aufruf, eine Suche je Teil)
var OV_CH_B_ = ['d2q', 'd2qW', 'intent', 'card2', 'card2W']; // brauchen den Aufbau (Doc2Query, Absicht, volle Karte)
/** Schlüsselvergleich, gleich für Texte und Nummern. */
function ovCmp_(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/** Fusion der Ränge: {id: Wert}. lists: {Weg: [id in Rangfolge]}. */
function ovFuse_(cfg, lists) {
  var f = new Map(), k = cfg.k, depth = cfg.depth;
  OV_CHANNELS_.forEach(function (ch) {
    var w = (cfg.w && cfg.w[ch]) || 0, list = lists[ch];
    if (!w || !list) return;
    var n = Math.min(depth, list.length);
    for (var i = 0; i < n; i++) f.set(list[i], (f.get(list[i]) || 0) + w / (k + i + 1));
  });
  return f;
}

/** Ids nach Fusion, absteigend (nur Wert > 0). */
function ovByFusion_(f) {
  var ids = [];
  f.forEach(function (v, id) { if (v > 0) ids.push(id); });
  ids.sort(function (a, b) { return (f.get(b) - f.get(a)) || ovCmp_(a, b); });
  return ids;
}

/**
 * Reihenfolge für eine Einstellung. all: alle zulässigen Ids (für pool 0). rank(ids) → Map oder Objekt {id: Wert des
 * Rerankers}; wird nur für den Pool gerufen (bei 'f' nie). Liefert {order, fused (Rangfolge der Fusion), pool}.
 */
function ovOrder_(cfg, lists, all, rank) {
  var f = ovFuse_(cfg, lists), fused = ovByFusion_(f);
  var pool = cfg.pool ? fused.slice(0, cfg.pool) : all.slice();
  if (cfg.fin === 'f' || cfg.fin === 'g' || !rank) return { order: cfg.pool ? pool : fused, fused: fused, pool: pool, f: f };
  var got = rank(pool), fv = function (id) { return f.get(id) || 0; }, byR;
  if (got && got.order) {
    // Zwischenspeicher: Reihenfolge des Rerankers liegt schon sortiert vor (Wert absteigend, Id aufsteigend); Ids ohne
    // Wert (unterhalb der gespeicherten Plätze) folgen nach Fusion. Für die ersten Plätze gleich wie unten.
    var inPool = cfg.pool ? new Set(pool) : null, scored = new Set();
    byR = got.order.filter(function (id) { if (inPool && !inPool.has(id)) return false; scored.add(id); return true; });
    byR = byR.concat(pool.filter(function (id) { return !scored.has(id); }).sort(function (a, b) { return (fv(b) - fv(a)) || ovCmp_(a, b); }));
  } else {
    var r = got instanceof Map ? got : new Map(Object.keys(got || {}).map(function (k) { return [k, got[k]]; }));
    var rv = function (id) { var v = r.get(id); return typeof v === 'number' ? v : -1; };
    byR = pool.slice().sort(function (a, b) { return (rv(b) - rv(a)) || (fv(b) - fv(a)) || ovCmp_(a, b); });
  }
  if (cfg.fin === 'r') return { order: byR, fused: fused, pool: pool, f: f };
  var mix = new Map();
  byR.forEach(function (id, i) { mix.set(id, cfg.wr / (cfg.k + i + 1) + fv(id)); });
  var order = byR.slice().sort(function (a, b) { return (mix.get(b) - mix.get(a)) || ovCmp_(a, b); });
  return { order: order, fused: fused, pool: pool, f: f };
}

/** Welche teuren Bausteine eine Einstellung braucht. */
function ovNeeds_(cfg) {
  var on = function (list) { return list.some(function (ch) { return (cfg.w[ch] || 0) > 0; }); };
  var R = cfg.fin === 'r' || cfg.fin === 'm'; // 'g' ordnet mit Gemini, braucht die Ranking API nicht
  return { W: on(OV_CH_W_), P: on(OV_CH_P_), B: on(OV_CH_B_), R: R, all: R && !cfg.pool };
}

/** Kurzer, stabiler Name einer Einstellung (für Protokoll und Gleichstand). */
function ovCfgName_(cfg) {
  var w = OV_CHANNELS_.filter(function (ch) { return cfg.w[ch]; }).map(function (ch) { return ch + cfg.w[ch]; }).join('+');
  var g = cfg.fin !== 'g' ? '' : (cfg.rv === 2 ? '|v2' : '') + (cfg.rm ? '|' + cfg.rm : '') + (cfg.a ? '|a' + cfg.a : '') + (cfg.n ? '|n' + cfg.n : '') +
    (cfg.lm ? '|L' + cfg.lm + '/' + (cfg.ln || OVR_LN_) + '/' + (cfg.lb === undefined ? 1 : cfg.lb) : '') + (cfg.one ? '|one' : '');
  return w + '|k' + cfg.k + '|t' + cfg.depth + '|p' + cfg.pool + '|' + cfg.fin + (cfg.fin === 'm' ? cfg.wr : '') + g + (cfg.rq === 2 ? '|rq2' : '');
}
