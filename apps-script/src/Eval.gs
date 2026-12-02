/**
 * Bewertung der Suche: misst, wie gut die App findet, was sie finden soll, und hält jeden Lauf fest.
 *
 * Prüfmaßstab (automatisch aus den eigenen Daten, ohne Handarbeit):
 *   - Duplikate: Tickets, die in Jira als Duplikat verlinkt sind. Anfrage = Titel und Text von Ticket A, gefunden
 *     werden muss Ticket B (Gewicht 2). Andere Links von A zählen als „passt auch“ (Gewicht 1).
 *   - Streams: Tickets mit bekanntem Stream. Anfrage = das Ticket, erwartet = sein eigener Stream.
 *   Das Ticket selbst wird bei seiner eigenen Suche ausgeblendet.
 *
 * Kennzahlen (Mittelwert über alle Fälle):
 *   Recall@5 / Recall@10   Anteil der erwarteten Treffer unter den ersten 5 bzw. 10
 *   MRR@10                 1 / Rang des ersten erwarteten Treffers (0, wenn nicht unter den ersten 10)
 *   nDCG@10                Reihenfolge-Güte mit Gewichten (1 = perfekt)
 *   Stream@1 / Stream@3    erwarteter Stream an erster Stelle bzw. unter den ersten drei Vorschlägen
 *   Laufzeit p50 / p95     je Anfrage (Suche, Reranker, Einstufung)
 *
 * Jeder Lauf landet mit seiner Einstellung (Chunk-Größe, Embedder, Reranker …) in reqalign-eval.json. Der erste Lauf
 * ist die Baseline; jeder weitere wird mit ihr und mit dem Lauf davor verglichen (Seite „Daten“ und Protokoll).
 * Die Bewertung liest nur aus dem eigenen Speicher und fragt weder Jira noch Confluence (keine Portal-Anfragen).
 */

var EVAL_FILE_ = 'reqalign-eval.json';
var EVAL_CASES_ = 60;          // so viele Fälle je Lauf höchstens (Vertex: je Fall eine Einbettung, ggf. ein Rerank)
var EVAL_SECONDS_ = 280;       // danach aufhören und mit den bisherigen Fällen auswerten
var EVAL_KEEP_ = 50;           // so viele Läufe bleiben im Verlauf
var EVAL_QUERY_CHARS_ = 1500;  // so viel Text des Tickets geht in die Anfrage
var EVAL_KEYS_ = ['recall5', 'recall10', 'mrr10', 'ndcg10', 'stream1', 'stream3'];

/** Im Editor ausführen: bewertet die Suche, speichert den Lauf und schreibt den Vergleich ins Protokoll. */
function bewerten() {
  var c = buildContainer(), run = evalRun_(c, {});
  Logger.log(evalText_(run, evalHistory_(c.store)));
  return run;
}

/**
 * Im Editor ausführen, wenn die Kennzahlen schlecht sind: zeigt für jeden Duplikat-Fall, WO das erwartete Ticket
 * verloren geht. Je Suchweg der Rang des erwarteten Tickets über alle Abschnitte: nur Stichwörter, nur Bedeutung,
 * beide zusammen (ohne Reranker). Kein Sprachmodell, nur je Fall eine Einbettung; liest nur aus dem Speicher.
 */
function bewertenDiagnose() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Die Diagnose braucht den Drive-Speicher (STORE_FOLDER_ID) mit abgeglichenen Daten.');
  var started = Date.now(), built = c.retriever.build_(), len = {};
  built.docs.forEach(function (d) { len[d.source + ':' + d.id] = (d.body || '').length; });
  var cases = evalCases_(c.store.meta(), built, 100000).filter(function (x) { return x.gold; });
  var agg = { n: 0, lex10: 0, vec10: 0, fused10: 0, lex50: 0, vec50: 0, pool: 0, empty: 0 }, lines = [], detail = [];
  for (var i = 0; i < cases.length; i++) {
    if (Date.now() - started > EVAL_SECONDS_ * 1000) break;
    var cs = cases[i], golds = Object.keys(cs.gold).filter(function (k) { return cs.gold[k] === 2; });
    var found = c.retriever.search(cs.text, { sources: RAG_SOURCES_, exclude: ['jira:' + cs.id], trace: true });
    var fused = [];
    found.rows.forEach(function (r) { var id = r.source + ':' + r.doc_id; if (fused.indexOf(id) < 0) fused.push(id); });
    var best = function (route) {
      var out = null;
      golds.forEach(function (g) { var x = found.trace[route][g]; if (x && (!out || x.rank < out.rank)) out = { rank: x.rank, score: x.score, id: g }; });
      return out;
    };
    var lex = best('lex'), vec = best('vec'), fr = 0, top = 0;
    golds.forEach(function (g) { var p = fused.indexOf(g) + 1; if (p && (!fr || p < fr)) fr = p; });
    Object.keys(found.trace.vec).forEach(function (id) { if (found.trace.vec[id].rank === 1) top = found.trace.vec[id].score; });
    var goldLen = Math.max.apply(null, golds.map(function (g) { return len[g] || 0; }));
    agg.n += 1;
    if (lex && lex.rank <= 10) agg.lex10 += 1;
    if (vec && vec.rank <= 10) agg.vec10 += 1;
    if (lex && lex.rank <= 50) agg.lex50 += 1;
    if (vec && vec.rank <= 50) agg.vec50 += 1;
    if (fr && fr <= 10) agg.fused10 += 1;
    if (fr) agg.pool += 1;
    if (goldLen < 80 || cs.text.length < 120) agg.empty += 1;
    if (detail.length < 25) {
      detail.push(cs.id + ' → ' + golds.map(function (g) { return g.replace('jira:', ''); }).join(', ') + ': Stichwörter Rang ' + (lex ? lex.rank : 'keiner') +
        ', Bedeutung Rang ' + (vec ? vec.rank + ' (Ähnlichkeit ' + vec.score.toFixed(2) + ', bestes anderes ' + top.toFixed(2) + ')' : 'keiner') +
        ', zusammen ' + (fr ? 'Rang ' + fr : 'nicht unter den Kandidaten') + '; Textlänge Anfrage ' + cs.text.length + ', erwartetes Ticket ' + goldLen);
    }
  }
  var pct = function (x) { return agg.n ? Math.round(100 * x / agg.n) + ' %' : '-'; };
  lines.push('Diagnose über ' + agg.n + ' von ' + cases.length + ' Duplikat-Fällen (ohne Reranker), ' + built.chunks.length + ' Abschnitte im Speicher, ' + Math.round((Date.now() - started) / 1000) + ' s.');
  lines.push('Erwartetes Ticket unter den ersten 10: nur Stichwörter ' + pct(agg.lex10) + ', nur Bedeutung ' + pct(agg.vec10) + ', beide zusammen ' + pct(agg.fused10));
  lines.push('Unter den ersten 50: nur Stichwörter ' + pct(agg.lex50) + ', nur Bedeutung ' + pct(agg.vec50) + '. Überhaupt unter den Kandidaten für den Reranker: ' + pct(agg.pool));
  lines.push('Fälle mit fast leerem Text (Anfrage unter 120 oder erwartetes Ticket unter 80 Zeichen): ' + agg.empty);
  lines = lines.concat(detail);
  Logger.log(lines.join('\n'));
  return { cases: agg.n, total: cases.length, agg: agg, lines: lines };
}

/** Im Editor ausführen: der nächste Lauf wird zur neuen Baseline (z. B. nachdem eine Verbesserung bestätigt ist). */
function bewertenNeueBaseline() {
  var c = buildContainer(), run = evalRun_(c, { baseline: true });
  Logger.log('Neue Baseline.\n' + evalText_(run, evalHistory_(c.store)));
  return run;
}

// ---------- Kennzahlen (reine Rechnung) ----------

/** ranked: Kennungen in Trefferreihenfolge; gold: {kennung: gewicht}. */
function evalRanking_(ranked, gold) {
  var ids = Object.keys(gold), rel = ids.filter(function (k) { return gold[k] > 0; });
  if (!rel.length) return null;
  var hitIn = function (k) { return ranked.slice(0, k).filter(function (id) { return gold[id] > 0; }).length / rel.length; };
  var rr = 0;
  for (var i = 0; i < Math.min(10, ranked.length); i++) if (gold[ranked[i]] > 0) { rr = 1 / (i + 1); break; }
  var gain = function (g) { return Math.pow(2, g) - 1; };
  var dcg = 0;
  ranked.slice(0, 10).forEach(function (id, i) { if (gold[id] > 0) dcg += gain(gold[id]) / (Math.log(i + 2) / Math.LN2); });
  var ideal = rel.map(function (k) { return gold[k]; }).sort(function (a, b) { return b - a; }).slice(0, 10);
  var idcg = ideal.reduce(function (a, g, i) { return a + gain(g) / (Math.log(i + 2) / Math.LN2); }, 0);
  return { recall5: Math.min(1, hitIn(5)), recall10: Math.min(1, hitIn(10)), mrr10: rr, ndcg10: idcg ? dcg / idcg : 0 };
}

function evalStream_(suggested, expected) {
  var ids = suggested.map(function (s) { return String(s.id); });
  return { stream1: ids[0] === expected ? 1 : 0, stream3: ids.slice(0, 3).indexOf(expected) >= 0 ? 1 : 0 };
}

function evalQuantile_(values, p) {
  if (!values.length) return 0;
  var v = values.slice().sort(function (a, b) { return a - b; });
  return v[Math.min(v.length - 1, Math.floor(p * v.length))];
}

// ---------- Prüfmaßstab ----------

/**
 * Fälle aus dem Verzeichnis des Speichers. Duplikat-Fälle zuerst (die wertvollsten), dann Stream-Fälle; die Auswahl
 * ist fest (nach Kennung gestreut), damit zwei Läufe dieselben Fälle prüfen.
 */
function evalCases_(meta, built, max) {
  var jira = meta.docs.jira || {}, have = {};
  built.docs.forEach(function (d) { if (d.source === 'jira') have[d.id] = d; });
  var order = Object.keys(have).sort(function (a, b) { return storeHash_(a) - storeHash_(b) || (a < b ? -1 : 1); });
  var cases = [], used = {};
  order.forEach(function (k) {
    var m = jira[k] || {};
    var gold = {};
    (m.dl || []).forEach(function (x) { if (have[x]) gold['jira:' + x] = 2; });
    if (!Object.keys(gold).length) return;
    (m.rl || []).forEach(function (x) { if (have[x] && !gold['jira:' + x]) gold['jira:' + x] = 1; });
    cases.push({ id: k, gold: gold, stream: m.sr || null });
    used[k] = true;
  });
  var dupCases = cases.length;
  order.forEach(function (k) {
    var m = jira[k] || {};
    if (!used[k] && m.sr) cases.push({ id: k, gold: null, stream: m.sr });
  });
  // Mindestens ein Drittel Stream-Fälle, auch wenn es viele Duplikate gibt.
  var dups = cases.slice(0, dupCases), streams = cases.slice(dupCases);
  var nStreams = Math.min(streams.length, Math.max(max - dups.length, Math.ceil(max / 3)));
  var picked = dups.slice(0, max - nStreams).concat(streams.slice(0, nStreams));
  return picked.map(function (c) { var d = have[c.id]; c.text = (d.title + '\n' + d.body).slice(0, EVAL_QUERY_CHARS_); return c; });
}

// ---------- Lauf ----------

function evalConfig_(c, found, rerankUsed) {
  var cfg = chunkConfig_(c.settings);
  return { chunk_chars: cfg.chars, chunk_overlap: cfg.overlap, chunk_version: CHUNK_VERSION_, embedder: found ? found.embedder : c.embedder.name,
    dims: STORE_DIMS_, reranker: rerankUsed || 'none', pool: RAG_POOL_, rerank_k: RAG_RERANK_, rrf_k: RAG_RRF_K_ };
}

/**
 * Ein Bewertungslauf. opts.max: Fälle; opts.baseline: dieser Lauf wird Baseline; opts.save === false: nicht speichern.
 */
function evalRun_(c, opts) {
  opts = opts || {};
  if (!c.store) throw new ConfigError('Die Bewertung braucht den Drive-Speicher (STORE_FOLDER_ID) mit abgeglichenen Daten.');
  var started = Date.now(), deadline = started + EVAL_SECONDS_ * 1000;
  var built = c.retriever.build_();
  var cases = evalCases_(c.store.meta(), built, opts.max || EVAL_CASES_);
  if (!cases.length) throw new ConfigError('Noch keine Tickets mit Stream oder Duplikat-Link im Speicher. Erst abgleichen.');
  var sums = {}, counts = {}, times = [], rerankUsed = null, lastFound = null, done = 0, misses = [];
  EVAL_KEYS_.forEach(function (k) { sums[k] = 0; counts[k] = 0; });
  var add = function (m) { Object.keys(m || {}).forEach(function (k) { sums[k] += m[k]; counts[k] += 1; }); };
  for (var i = 0; i < cases.length; i++) {
    if (Date.now() > deadline) break;
    var cs = cases[i], t0 = Date.now();
    var found = c.retriever.search(cs.text, { sources: RAG_SOURCES_, exclude: ['jira:' + cs.id] });
    var rr = rerank_(c, cs.text, found.rows);
    var th = thresholdsFor(found.vector ? found.embedder : 'default');
    var hits = groupHits_(rr.rows, th, found, rr.used !== 'none');
    times.push(Date.now() - t0);
    lastFound = found;
    if (!rerankUsed || rr.used !== 'none') rerankUsed = rr.used;
    if (cs.gold) {
      var m = evalRanking_(hits.map(function (h) { return h.source + ':' + h.id; }), cs.gold);
      add(m);
      if (m && m.mrr10 === 0 && misses.length < 10) misses.push(cs.id);
    }
    if (cs.stream) add(evalStream_(neighbourVote_(hits, 'stream'), cs.stream));
    done += 1;
  }
  var metrics = {};
  EVAL_KEYS_.forEach(function (k) { metrics[k] = counts[k] ? Math.round(1000 * sums[k] / counts[k]) / 1000 : null; });
  metrics.ms_p50 = evalQuantile_(times, 0.5);
  metrics.ms_p95 = evalQuantile_(times, 0.95);
  var run = { at: new Date().toISOString(), cases: done, planned: cases.length, dup_cases: counts.recall5, stream_cases: counts.stream1,
    config: evalConfig_(c, lastFound, rerankUsed), metrics: metrics, misses: misses, baseline: !!opts.baseline,
    label: opts.label ? String(opts.label).slice(0, 80) : '' };
  if (opts.save !== false) {
    var hist = evalHistory_(c.store);
    hist.runs.push(run);
    if (hist.runs.length > EVAL_KEEP_) {
      var base = evalBaseline_(hist);
      hist.runs = hist.runs.slice(-EVAL_KEEP_);
      if (base && hist.runs.indexOf(base) < 0) hist.runs.unshift(base);
    }
    c.store.write_(EVAL_FILE_, hist);
    c.store.save();
  }
  return run;
}

function evalHistory_(store) {
  var h = store.read_(EVAL_FILE_);
  return h && Array.isArray(h.runs) ? h : { v: 1, runs: [] };
}

/** Baseline: der zuletzt als Baseline markierte Lauf, sonst der erste. */
function evalBaseline_(hist) {
  var marked = hist.runs.filter(function (r) { return r.baseline; });
  return marked.length ? marked[marked.length - 1] : hist.runs[0] || null;
}

/** Für die Seite „Daten“: Baseline, letzter und vorletzter Lauf. */
function evalSummary_(store) {
  var hist = evalHistory_(store);
  if (!hist.runs.length) return null;
  var last = hist.runs[hist.runs.length - 1], prev = hist.runs.length > 1 ? hist.runs[hist.runs.length - 2] : null;
  return { baseline: evalBaseline_(hist), last: last, prev: prev, runs: hist.runs.length };
}

function evalText_(run, hist) {
  var base = evalBaseline_(hist);
  var name = { recall5: 'Recall@5', recall10: 'Recall@10', mrr10: 'MRR@10', ndcg10: 'nDCG@10', stream1: 'Stream@1', stream3: 'Stream@3' };
  var lines = ['Bewertung: ' + run.cases + ' Fälle (' + (run.dup_cases || 0) + ' mit Duplikat-Link, ' + (run.stream_cases || 0) + ' mit Stream), ' +
    'Laufzeit je Anfrage p50 ' + run.metrics.ms_p50 + ' ms, p95 ' + run.metrics.ms_p95 + ' ms.'];
  EVAL_KEYS_.forEach(function (k) {
    var v = run.metrics[k];
    if (v === null) return;
    var b = base && base !== run ? base.metrics[k] : null;
    lines.push(name[k] + ': ' + v.toFixed(3) + (b !== null && b !== undefined ? ' (Baseline ' + b.toFixed(3) + ', ' + (v - b >= 0 ? '+' : '') + (v - b).toFixed(3) + ')' : ''));
  });
  if (!run.dup_cases) lines.push('Hinweis: Keine Tickets mit Duplikat-Link gefunden. Recall, MRR und nDCG brauchen in Jira verlinkte Duplikate.');
  if (run.misses.length) lines.push('Nicht gefunden (Duplikat fehlte unter den ersten 10): ' + run.misses.join(', '));
  return lines.join('\n');
}
