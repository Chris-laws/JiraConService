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
var OV_WEIGHTS_ = [0, 0.5, 1, 2, 3];
var OV_KS_ = [10, 30, 60];
var OV_DEPTHS_ = [60, 150, 300];
var OV_POOLS_ = [60, 100, 200, 400, 0];
var OV_WRS_ = [1, 2, 4, 8];
var OV_COST_ = 0.003;   // Abzug je teurem Baustein (Wunsch-Karte, Zerlegung, Aufbau, alle reranken): bei Gleichstand gewinnt das Einfachere
var OV_NEAR_ = 0.005;   // so nah am Besten gilt als gleich gut (dann das Einfachere)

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

function ovCost_(cfg) {
  var n = ovNeeds_(cfg);
  return (n.W ? 1 : 0) + (n.P ? 1 : 0) + (n.B ? 1 : 0) + (n.all ? 1 : 0);
}

/** Kurzer, stabiler Name einer Einstellung (für Protokoll und Gleichstand). */
function ovCfgName_(cfg) {
  var w = OV_CHANNELS_.filter(function (ch) { return cfg.w[ch]; }).map(function (ch) { return ch + cfg.w[ch]; }).join('+');
  var g = cfg.fin !== 'g' ? '' : (cfg.rv === 2 ? '|v2' : '') + (cfg.rm ? '|' + cfg.rm : '') + (cfg.a ? '|a' + cfg.a : '') + (cfg.n ? '|n' + cfg.n : '') +
    (cfg.lm ? '|L' + cfg.lm + '/' + (cfg.ln || OVR_LN_) + '/' + (cfg.lb === undefined ? 1 : cfg.lb) : '') + (cfg.one ? '|one' : '');
  return w + '|k' + cfg.k + '|t' + cfg.depth + '|p' + cfg.pool + '|' + cfg.fin + (cfg.fin === 'm' ? cfg.wr : '') + g + (cfg.rq === 2 ? '|rq2' : '');
}

/** Feste Startpunkte: heutiger Weg, derselbe mit erschöpfendem Reranking, Paket 5 und größere Pools. */
function ovAnchors_(withBuild) {
  var base = { lex: 1, vec: 2, card: 1.5 };
  var p5 = { lex: 1, vec: 2, card: 1.5, lexW: 1, vecW: 1, cardW: 1, lexP: 0.5, vecP: 0.5, cardP: 0.5 };
  var out = [
    { w: base, k: 60, depth: 60, pool: 60, fin: 'r', wr: 1, name: 'heute' },
    { w: base, k: 60, depth: 300, pool: 0, fin: 'r', wr: 1, name: 'alle_reranken' },
    { w: base, k: 60, depth: 300, pool: 200, fin: 'r', wr: 1, name: 'pool200' },
    { w: p5, k: 60, depth: 150, pool: 100, fin: 'r', wr: 1, name: 'paket5' },
    { w: p5, k: 60, depth: 300, pool: 0, fin: 'r', wr: 1, name: 'paket5_alle' },
    { w: p5, k: 30, depth: 300, pool: 200, fin: 'm', wr: 4, name: 'paket5_mix' }
  ];
  if (withBuild) {
    var b = { lex: 1, vec: 2, card: 1.5, d2q: 2, d2qW: 1, intent: 1, card2: 1.5, card2W: 1 };
    out.push({ w: b, k: 60, depth: 300, pool: 200, fin: 'r', wr: 1, name: 'aufbau' });
    out.push({ w: b, k: 60, depth: 300, pool: 0, fin: 'r', wr: 1, name: 'aufbau_alle' });
  }
  return out.map(function (x) { var w = {}; Object.keys(x.w).forEach(function (k) { w[k] = x.w[k]; }); x.w = w; return x; });
}

/** Zufällige Einstellung (deterministisch über rnd). channels: die verfügbaren Wege. */
function ovRandomCfg_(rnd, channels) {
  var pick = function (list) { return list[Math.floor(rnd() * list.length)]; };
  var w = {}, any = false;
  channels.forEach(function (ch) {
    var v = rnd() < 0.45 ? 0 : pick(OV_WEIGHTS_.slice(1));
    if (v) { w[ch] = v; any = true; }
  });
  if (!any) w.vec = 1;
  var fin = pick(['r', 'r', 'm', 'f']);
  return { w: w, k: pick(OV_KS_), depth: pick(OV_DEPTHS_), pool: pick(OV_POOLS_), fin: fin, wr: pick(OV_WRS_) };
}

/**
 * Bewertung über den Zwischenspeicher. cases: [{k:'w'|'d', t: Ziel-Id, lists, all, r: Map(id→Wert), b: Rang heute}].
 * Liefert {n, wish10, wish1, dup10, cand200, score, per: [Rang je Fall]}.
 */
function ovEvaluate_(cfg, cases) {
  var sums = { w10: 0, w1: 0, nw: 0, d10: 0, nd: 0, c200: 0 }, per = [];
  cases.forEach(function (cs) {
    var res = ovOrder_(cfg, cs.lists, cs.all, function () { return cs.r; });
    var pos = res.order.indexOf(cs.t) + 1, cand = res.fused.indexOf(cs.t);
    per.push(pos);
    if (cs.k === 'w') { sums.nw += 1; if (pos && pos <= 10) sums.w10 += 1; if (pos === 1) sums.w1 += 1; if (cand >= 0 && cand < 200) sums.c200 += 1; }
    else { sums.nd += 1; if (pos && pos <= 10) sums.d10 += 1; }
  });
  var out = { n: cases.length, wish10: sums.nw ? sums.w10 / sums.nw : 0, wish1: sums.nw ? sums.w1 / sums.nw : 0,
    dup10: sums.nd ? sums.d10 / sums.nd : 0, cand200: sums.nw ? sums.c200 / sums.nw : 0, per: per };
  out.score = out.wish10 + 0.25 * out.wish1 + 0.25 * out.dup10 - OV_COST_ * ovCost_(cfg);
  return out;
}

/** Gepaarter Vergleich zweier Rang-Listen derselben Fälle (Treffer unter den ersten 10, nur Wünsche): Vorzeichentest. */
function ovPaired_(perA, perB, cases) {
  var better = 0, worse = 0;
  cases.forEach(function (cs, i) {
    if (cs.k !== 'w') return;
    var a = perA[i] && perA[i] <= 10 ? 1 : 0, b = perB[i] && perB[i] <= 10 ? 1 : 0;
    if (b > a) better += 1; else if (a > b) worse += 1;
  });
  return { better: better, worse: worse, p: qualSignP_(better, worse) };
}

/**
 * Aufeinanderfolgende Halbierung: viele Einstellungen auf der festen Auswahl, die besten auf allen Fällen, danach die
 * Finalisten gepaart gegen den heutigen Weg. state.opt hält den Fortschritt (fortsetzbar über Etappen).
 * Liefert true, wenn fertig.
 */
function ovOptimizeStep_(st, cases, screen, deadline, withBuild, seed) {
  var o = st.opt || (st.opt = { round: 0, cand: null, scores: [], at: 0 });
  // Nur Wege, die überhaupt etwas liefern (z. B. keine Karten im Index: Kartenweg leer, nicht zufällig gewichten)
  var channels = OV_CHANNELS_.filter(function (ch) {
    return (withBuild || OV_CH_B_.indexOf(ch) < 0) && cases.some(function (x) { return x.lists[ch] && x.lists[ch].length; });
  });
  // Ohne Ranking API: nur Einstellungen, die sie nicht brauchen (fin 'f')
  var fit = function (c) { return st.api && !st.api.rank && c.fin !== 'f' ? Object.assign({}, c, { fin: 'f' }) : c; };
  if (!o.cand) {
    var rnd = ixRandom_(seed), list = ovAnchors_(withBuild).map(fit);
    for (var i = 0; i < OV_SCREEN_N_; i++) list.push(fit(ovRandomCfg_(rnd, channels)));
    var seen = {};
    o.cand = list.filter(function (c) { var n = ovCfgName_(c); if (seen[n]) return false; seen[n] = true; return true; });
    o.scores = []; o.at = 0; o.round = 1;
  }
  var set = o.round === 1 ? screen : cases;
  while (o.at < o.cand.length) {
    if (Date.now() > deadline) return false;
    var e = ovEvaluate_(o.cand[o.at], set);
    o.scores.push({ i: o.at, score: e.score, wish10: e.wish10, wish1: e.wish1, dup10: e.dup10, cand200: e.cand200 });
    o.at += 1;
  }
  var ranked = o.scores.slice().sort(function (a, b) { return (b.score - a.score) || (a.i - b.i); });
  if (o.round === 1) {
    var keep = ranked.slice(0, OV_KEEP_).map(function (x) { return o.cand[x.i]; });
    // Die Startpunkte (heutiger Weg usw.) laufen immer mit: Vergleichsbasis auf allen Fällen
    ovAnchors_(withBuild).map(fit).forEach(function (a) { if (!keep.some(function (c) { return ovCfgName_(c) === ovCfgName_(a); })) keep.push(a); });
    o.screen = ranked.slice(0, 10).map(function (x) { return { name: ovCfgName_(o.cand[x.i]), score: x.score, wish10: x.wish10 }; });
    o.tested = o.cand.length;
    o.cand = keep; o.scores = []; o.at = 0; o.round = 2;
    return false;
  }
  // Runde 2 fertig: Bester; bei fast gleichem Wert der einfachere (weniger teure Bausteine, kleinerer Pool)
  var best = ranked[0];
  var near = ranked.filter(function (x) { return best.score - x.score <= OV_NEAR_; });
  near.sort(function (a, b) {
    var ca = o.cand[a.i], cb = o.cand[b.i];
    return (ovCost_(ca) - ovCost_(cb)) || ((ca.pool || 1e9) - (cb.pool || 1e9)) || (b.score - a.score) || (a.i - b.i);
  });
  var win = near[0], heute = null;
  o.cand.forEach(function (c, i) { if (c.name === 'heute') heute = i; });
  var perOf = function (i) { return ovEvaluate_(o.cand[i], cases).per; };
  st.best = { cfg: o.cand[win.i], metrics: { wish10: win.wish10, wish1: win.wish1, dup10: win.dup10, cand200: win.cand200 },
    name: ovCfgName_(o.cand[win.i]) };
  st.finalists = ranked.slice(0, OV_FINALISTS_).map(function (x) {
    var row = { name: ovCfgName_(o.cand[x.i]), wish10: x.wish10, wish1: x.wish1, dup10: x.dup10, cand200: x.cand200, cost: ovCost_(o.cand[x.i]) };
    if (heute !== null) { var p = ovPaired_(perOf(heute), perOf(x.i), cases); row.better = p.better; row.worse = p.worse; row.p = p.p; }
    return row;
  });
  if (heute !== null) {
    var h = o.scores.filter(function (x) { return x.i === heute; })[0];
    st.anchorToday = h ? { wish10: h.wish10, wish1: h.wish1, dup10: h.dup10, cand200: h.cand200 } : null;
  }
  o.done = true;
  return true;
}

var OV_SCREEN_N_ = 240;   // zufällige Einstellungen in Runde 1 (dazu die Startpunkte)
var OV_KEEP_ = 24;        // so viele gehen in Runde 2 (alle Fälle)
var OV_FINALISTS_ = 5;
