/**
 * Messungen auf dem echten Bestand (QAS), im Editor auszuführen. Alle auf denselben Prüffällen (Fingerabdruck), damit
 * die Zahlen vergleichbar sind. Jeder Lauf bleibt unter der 6-Minuten-Grenze (Bewertung bricht nach EVAL_SECONDS_ ab).
 *
 *   messenNeu            Suche wie in der App: Gruppen (IVF) mit Schranke, geschützte Plätze, Karten, Reranker
 *   messenBaseline       Vergleichsbasis: Zusammenführung wie vor dem Index (nur RRF über Stichwörter und Abschnitte,
 *                        ohne Karten, ohne geschützte Plätze), gleicher Reranker
 *   messenExakt          genaue Suche über alle Vektoren statt Gruppen, ohne Reranker; daneben die Gruppen-Suche:
 *                        ANN-Recall (wie viele der besten 60 nach Bedeutung die Gruppen auch finden)
 *   messungVergleichen   Tabelle der letzten Läufe je Modus auf denselben Fällen
 *   indexLadezeitMessen  Laden des Index kalt (Cache geleert) und warm, Dateien aus Drive
 *   quantisierungPruefen 8-Bit-Verlust: Rangfolge mit gespeicherten 8-Bit-Vektoren gegen frisch geholte volle Genauigkeit
 *
 * Zahlen kommen nur aus diesen Läufen. Was nicht gelaufen ist, steht als „nicht gemessen“ da.
 */

var MEASURE_QUANT_CASES_ = 8;     // Anfragen für den 8-Bit-Vergleich
var MEASURE_QUANT_DOCS_ = 40;     // Abschnitte je Anfrage, die in voller Genauigkeit neu eingebettet werden

function messenNeu() { return measureRun_('neu', {}); }
function messenBaseline() { return measureRun_('baseline', {}); }
function messenExakt() { return measureRun_('exakt', { rerank: false }); }

function measureRun_(mode, extra) {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Messen braucht den Drive-Speicher (STORE_FOLDER_ID).');
  perfReset_();
  var opts = { mode: mode, label: 'Messung ' + mode };
  Object.keys(extra || {}).forEach(function (k) { opts[k] = extra[k]; });
  var run = evalRun_(c, opts);
  Logger.log(evalText_(run, evalHistory_(c.store)) + '\n' + measureCosts_(run));
  return run;
}

function measureCosts_(run) {
  var v = run.vertex || {}, n = Math.max(1, run.cases);
  return 'Modus ' + run.mode + ': Index laden ' + run.index_load_ms + ' ms (erste Anfrage), Drive-Dateien ' + run.drive_files +
    ', Vektoren je Anfrage ' + run.vectors_scanned_avg + (run.budget_hits ? ', Suchbudget erreicht in ' + run.budget_hits + ' Fällen' : '') +
    '. Vertex: ' + v.emb_calls + ' Embedding-Aufrufe (' + v.emb_tokens + ' Token), ' + v.llm_calls + ' Gemini-Aufrufe (' + v.llm_in + ' Token rein, ' +
    v.llm_out + ' raus, ' + v.llm_think + ' Nachdenken), ' + v.rank_calls + ' Ranking-Aufrufe; je Fall ' + Math.round((v.llm_in + v.llm_out + v.llm_think) / n) + ' Gemini-Token.';
}

/** Letzte Läufe je Modus mit demselben Fingerabdruck wie der jüngste Lauf, als Tabelle ins Protokoll. */
function messungVergleichen() {
  var c = buildContainer(), hist = evalHistory_(c.store).runs.filter(function (r) { return r.mode; });
  if (!hist.length) { Logger.log('Noch keine Messung. Erst messenBaseline, messenNeu und messenExakt ausführen.'); return null; }
  var fp = hist[hist.length - 1].case_fp, by = {};
  hist.forEach(function (r) { if (r.case_fp === fp) by[r.mode] = r; });
  var modes = ['baseline', 'neu', 'exakt'], lines = ['Vergleich auf denselben Fällen [' + fp + ']', ['Kennzahl'].concat(modes).join(' | ')];
  var cell = function (r, k) { var v = r ? r.metrics[k] : null; return v === null || v === undefined ? 'nicht gemessen' : String(v); };
  EVAL_KEYS_.concat(['ms_p50', 'ms_p95']).forEach(function (k) {
    lines.push((EVAL_NAMES_[k] || k) + ' | ' + modes.map(function (m) { return cell(by[m], k); }).join(' | '));
  });
  [['index_load_ms', 'Index laden (ms)'], ['drive_files', 'Drive-Dateien'], ['vectors_scanned_avg', 'Vektoren je Anfrage']].forEach(function (x) {
    lines.push(x[1] + ' | ' + modes.map(function (m) { return by[m] ? String(by[m][x[0]]) : 'nicht gemessen'; }).join(' | '));
  });
  lines.push('Gemini-Token je Fall | ' + modes.map(function (m) {
    var r = by[m]; if (!r || !r.vertex) return 'nicht gemessen';
    return String(Math.round((r.vertex.llm_in + r.vertex.llm_out + r.vertex.llm_think) / Math.max(1, r.cases)));
  }).join(' | '));
  var nb = by.neu, bb = by.baseline;
  if (nb && bb && nb.metrics.wish_cand !== null && bb.metrics.wish_cand !== null) {
    lines.push('Kandidaten-Recall Wünsche: ' + (nb.metrics.wish_cand >= bb.metrics.wish_cand + 0.1 ? 'deutlich besser' : nb.metrics.wish_cand > bb.metrics.wish_cand ? 'etwas besser' : 'nicht besser') +
      ' als die Baseline (' + bb.metrics.wish_cand + ' → ' + nb.metrics.wish_cand + ').');
  }
  Logger.log(lines.join('\n'));
  return { fp: fp, runs: by };
}

/** Lädt den aktiven Index einmal kalt (seine Teile aus dem Cache entfernt) und einmal warm. */
function indexLadezeitMessen() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Braucht den Drive-Speicher (STORE_FOLDER_ID).');
  var act = ixActive_(c.store);
  if (!act) throw new ConfigError('Noch kein Index. Erst indexAktualisieren.');
  var keys = [];
  Object.keys(act.main.files || {}).forEach(function (n) { var f = act.main.files[n]; for (var p = 0; p < (f.pieces || 1); p++) keys.push('ix:' + f.hash + ':' + p); });
  var cache = CacheService.getScriptCache();
  for (var i = 0; i < keys.length; i += 100) cache.removeAll(keys.slice(i, i + 100));
  var probe = function () {
    perfReset_();
    var c2 = buildContainer(), t0 = Date.now(), f = c2.retriever.search('Bestellvorschlag Feiertage', { sources: RAG_SOURCES_ });
    return { ms: Date.now() - t0, load: f.timing.build, files: f.timing.files, cache_hits: f.timing.cache_hits, parse: f.timing.parse, scanned: f.timing.vectors_scanned };
  };
  var cold = probe(), warm = probe();
  Logger.log('Index laden kalt: ' + cold.load + ' ms (' + cold.files + ' Dateien aus Drive, ' + cold.cache_hits + ' aus dem Cache), Suche gesamt ' + cold.ms + ' ms.\n' +
    'Index laden warm: ' + warm.load + ' ms (' + warm.files + ' Dateien aus Drive, ' + warm.cache_hits + ' aus dem Cache), Suche gesamt ' + warm.ms + ' ms. ' +
    'Ohne Anfrage-Einbettung; Vektoren durchsucht: ' + warm.scanned + '.');
  return { cold: cold, warm: warm };
}

/**
 * 8-Bit-Verlust: Für einige Prüffälle die besten MEASURE_QUANT_DOCS_ Abschnitte der genauen Suche (8 Bit) nehmen,
 * Anfrage und Abschnitte in voller Genauigkeit neu einbetten und die Rangfolge vergleichen (Überlappung der
 * besten 10, größte Abweichung des Kosinus). Kostet etwa MEASURE_QUANT_CASES_ × (1 + MEASURE_QUANT_DOCS_) Einbettungen.
 */
function quantisierungPruefen() {
  var c = buildContainer();
  if (!c.store || c.settings.embeddings !== 'vertex') throw new ConfigError('Braucht Drive-Speicher und Vertex.');
  var s = c.settings, emb = new VertexEmbedder(s.vertexProjectId, s.vertexLocation, s.vertexEmbeddingModel, s.embeddingDims);
  var built = c.corpus.build_(), cases = evalCaseSet_(c, built, MEASURE_QUANT_CASES_ * 2).cases.slice(0, MEASURE_QUANT_CASES_);
  var byId = {};
  built.chunks.forEach(function (ch) { byId[ch.chunk_id] = ch; });
  var overlap = [], maxDiff = 0, t0 = Date.now(), done = 0;
  cases.forEach(function (cs) {
    if (Date.now() - t0 > 240000) return;
    var f = c.retriever.search(cs.text, { sources: RAG_SOURCES_, exact: true });
    var rows = f.rows.filter(function (r) { return r.vec !== null && byId[r.chunk_id]; }).sort(function (a, b) { return b.vec - a.vec; }).slice(0, MEASURE_QUANT_DOCS_);
    if (rows.length < 10) return;
    var vecs = emb.embedFloat(rows.map(function (r) { return byId[r.chunk_id].embed_text.slice(0, EMBED_CHARS_); }), EMB_TASK_DOC_);
    var qv = emb.embedFloat([cs.text], EMB_TASK_QUERY_)[0];
    var exact = rows.map(function (r, k) { var sim = dot(qv, vecs[k]); maxDiff = Math.max(maxDiff, Math.abs(sim - r.vec)); return [sim, r.chunk_id]; });
    var top8 = rows.slice(0, 10).map(function (r) { return r.chunk_id; });
    var topF = exact.sort(function (a, b) { return b[0] - a[0]; }).slice(0, 10).map(function (x) { return x[1]; });
    overlap.push(top8.filter(function (k) { return topF.indexOf(k) >= 0; }).length / 10);
    done += 1;
  });
  var mean = overlap.length ? overlap.reduce(function (a, b) { return a + b; }, 0) / overlap.length : null;
  Logger.log('8-Bit gegen volle Genauigkeit: ' + done + ' Anfragen, Überlappung der besten 10: ' + (mean === null ? 'nicht gemessen' : Math.round(mean * 1000) / 1000) +
    ', größte Abweichung des Kosinus ' + Math.round(maxDiff * 1000) / 1000 + '. Gemessen nur unter den besten ' + MEASURE_QUANT_DOCS_ + ' Abschnitten je Anfrage.');
  return { cases: done, overlap10: mean, max_diff: maxDiff };
}
