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
 *   lasttestSeriell      echte Abgleiche nacheinander gegen den Drive-Index mit Vertex: Laufzeit gesamt und je Stufe,
 *                        Drive-Dateien, Vertex je Anfrage; lasttestSeriellWunsch dasselbe im Modus Wunsch (mit Entwurf)
 *   lasttestParallel     Wellen von 5, 10, 20 und 30 gleichzeitigen Abgleichen gegen die eigene Web-App (braucht LASTTEST_TOKEN)
 *
 * Zahlen kommen nur aus diesen Läufen. Was nicht gelaufen ist, steht als „nicht gemessen“ da.
 */

var MEASURE_QUANT_CASES_ = 8;     // Anfragen für den 8-Bit-Vergleich
var MEASURE_QUANT_DOCS_ = 40;     // Abschnitte je Anfrage, die in voller Genauigkeit neu eingebettet werden

function messenNeu() { return measureRun_('neu', {}); }
function messenBaseline() { return measureRun_('baseline', {}); }
function messenExakt() { return measureRun_('exakt', { rerank: false }); }

var MEASURE_CASES_ = 40; // Fälle je Messung (20 Wünsche, 20 übrige): so schaffen alle drei Modi alle Fälle in einem Lauf

/** Messungen im Editor zählen nicht gegen das KI-Tageslimit je Person (sonst liefe „neu“ ohne Reranker). */
function measureNoLimit_(c) { if (c.llm && c.llm.dailyLimit) c.llm.dailyLimit = 0; }

function measureRun_(mode, extra) {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Messen braucht den Drive-Speicher (STORE_FOLDER_ID).');
  measureNoLimit_(c);
  perfReset_();
  var opts = { mode: mode, label: 'Messung ' + mode, max: MEASURE_CASES_ };
  Object.keys(extra || {}).forEach(function (k) { opts[k] = extra[k]; });
  var run = evalRun_(c, opts);
  // Ohne Vergleich mit älteren Läufen: verglichen wird nur in messungVergleichen (dieselben Fälle, alle Modi).
  Logger.log(evalText_(run, { runs: [] }) + '\n' + measureCosts_(run));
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
  var modes = ['baseline', 'neu', 'exakt'], lines = ['Vergleich auf denselben Fällen [' + fp + ']. baseline = alte Mischung der Kandidaten auf demselben Index; exakt = ohne Reranker, nur ANN-Recall und Kandidaten-Zeile zählen', ['Kennzahl'].concat(modes).join(' | ')];
  var counted = modes.filter(function (m) { return by[m]; }).map(function (m) { return by[m].cases; });
  if (counted.some(function (n) { return n !== counted[0]; })) lines.unshift('Achtung: unterschiedlich viele Fälle je Modus, die Spalten sind nicht vergleichbar. Den Modus mit weniger Fällen noch einmal messen.');
  if (modes.some(function (m) { return m !== 'exakt' && by[m] && by[m].unranked; })) lines.unshift('Achtung: Fälle ohne Reranker in baseline oder neu (Tageslimit oder Ausfall), die Zeilen ab „Wunsch gefunden@1“ sind nicht vergleichbar.');
  lines.push('Fälle (davon ohne Reranker) | ' + modes.map(function (m) { return by[m] ? by[m].cases + ' (' + (by[m].unranked || 0) + ')' : 'nicht gemessen'; }).join(' | '));
  var cell = function (r, k) { var v = r ? r.metrics[k] : null; return v === null || v === undefined ? 'nicht gemessen' : String(v); };
  EVAL_KEYS_.concat(['ms_p50', 'ms_p95']).forEach(function (k) {
    lines.push((EVAL_NAMES_[k] || k) + ' | ' + modes.map(function (m) { return cell(by[m], k); }).join(' | '));
  });
  [['index_load_ms', 'Index laden (ms, hängt von der Reihenfolge ab)'], ['drive_files', 'Drive-Dateien (hängt von der Reihenfolge ab)'], ['vectors_scanned_avg', 'Vektoren je Anfrage']].forEach(function (x) {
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
  emb.batch = Math.min(emb.batch, 12); // lange Abschnitte: unter der Token-Grenze je Anfrage bleiben (wie beim Abgleich)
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

// ---------- Lasttest mit echtem Speicher und Vertex ----------

var LASTTEST_SECONDS_ = 270;     // unter der 6-Minuten-Grenze bleiben
var LASTTEST_QUERY_CHARS_ = 600; // Anfragetext in der Adresse
var LASTTEST_WAVES_ = [5, 10, 20, 30];

function lasttestQueries_(c, n) {
  var built = c.corpus.build_();
  return evalCaseSet_(c, built, n * 2).cases.map(function (x) { return String(x.text || '').slice(0, LASTTEST_QUERY_CHARS_); }).filter(function (t) { return t.length >= MATCH_MIN_CHARS_; }).slice(0, n);
}

function lasttestStats_(ms) {
  var v = ms.slice().sort(function (a, b) { return a - b; });
  var q = function (p) { return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null; };
  return { n: v.length, p50: q(0.5), p95: q(0.95), max: v.length ? v[v.length - 1] : null };
}

/**
 * Echte Abgleiche nacheinander, jeder mit frischem Container (wie ein eigener Aufruf der Web-App): Laufzeit gesamt und
 * je Stufe (p50/p95), Drive-Dateien, Vertex-Aufrufe und Token je Anfrage. lasttestSeriell: Modus „pruefen“ (Suche,
 * Reranker, Teilanforderungen); lasttestSeriellWunsch: Modus „wunsch“ (zusätzlich Stream-Aufteilung und Entwurf).
 */
function lasttestSeriell() { return lasttestSeriellRun_('pruefen'); }
function lasttestSeriellWunsch() { return lasttestSeriellRun_('wunsch'); }

var LASTTEST_STAGES_ = ['build', 'embed', 'lexical', 'dense', 'rerank', 'verdict_split', 'verdict_cands', 'verdict_match', 'verdict_streams', 'stream', 'draft'];
function lasttestSeriellRun_(modus) {
  var c0 = buildContainer();
  if (!c0.store) throw new ConfigError('Braucht den Drive-Speicher (STORE_FOLDER_ID).');
  var queries = lasttestQueries_(c0, 20), t0 = Date.now(), ms = [], drive = 0, vx = perfNew_().vx, failed = 0, done = 0, stages = {};
  queries.forEach(function (q) {
    if (Date.now() - t0 > LASTTEST_SECONDS_ * 1000) return;
    perfReset_();
    var c = buildContainer(), t = Date.now();
    try {
      var res = ragAnalyse_(c, q, modus, {});
      ms.push(Date.now() - t);
      var tm = (res.search && res.search.timing) || {};
      LASTTEST_STAGES_.forEach(function (k) { if (typeof tm[k] === 'number') (stages[k] = stages[k] || []).push(tm[k]); });
    } catch (exc) { failed += 1; Logger.log('Fehler: ' + (exc && exc.name)); }
    drive += PERF_.driveFiles;
    Object.keys(vx).forEach(function (k) { vx[k] += PERF_.vx[k] || 0; });
    done += 1;
  });
  var st = lasttestStats_(ms), n = Math.max(1, done), per = {};
  Object.keys(stages).forEach(function (k) { per[k] = lasttestStats_(stages[k]); });
  Logger.log('Lasttest nacheinander (' + modus + '): ' + done + ' Abgleiche, ' + failed + ' gescheitert. Laufzeit p50 ' + st.p50 + ' ms, p95 ' + st.p95 + ' ms, max ' + st.max + ' ms. ' +
    'Je Anfrage: Drive-Dateien ' + Math.round(10 * drive / n) / 10 + ', Gemini-Aufrufe ' + Math.round(10 * vx.llm_calls / n) / 10 + ', Embedding-Aufrufe ' +
    Math.round(10 * vx.emb_calls / n) / 10 + ', Ranking-Aufrufe ' + Math.round(10 * vx.rank_calls / n) / 10 + ', Gemini-Token ' + Math.round((vx.llm_in + vx.llm_out + vx.llm_think) / n) +
    ', kurze Wiederholungen nach Überlast ' + vx.retries + ' (' + vx.retry_ok + ' erfolgreich).\nJe Stufe p50/p95 ms: ' +
    LASTTEST_STAGES_.filter(function (k) { return per[k]; }).map(function (k) { return k + ' ' + per[k].p50 + '/' + per[k].p95; }).join(', '));
  return { modus: modus, done: done, failed: failed, ms: st, stages: per, drive_per_request: drive / n, vertex: vx };
}

/**
 * Gleichzeitige Abgleiche gegen die bereitgestellte Web-App (dieselbe Bereitstellung wie für alle): Wellen mit
 * LASTTEST_WAVES_ parallelen Aufrufen (fetchAllGet_ in Adapters.gs). Braucht die Script Property LASTTEST_TOKEN (mindestens 32
 * zufällige Zeichen); danach wieder löschen. Die Antworten enthalten nur Zeiten, nie Inhalte.
 */
function lasttestParallel() {
  var token = String(PropertiesService.getScriptProperties().getProperty('LASTTEST_TOKEN') || '');
  if (token.length < 32) throw new ConfigError('Erst die Script Property LASTTEST_TOKEN setzen (mindestens 32 zufällige Zeichen), nach dem Test wieder löschen.');
  var base = ScriptApp.getService().getUrl();
  if (!base) throw new ConfigError('Die App ist noch nicht als Web-App bereitgestellt.');
  var c = buildContainer(), queries = lasttestQueries_(c, 30), t0 = Date.now(), out = [];
  if (!queries.length) throw new ConfigError('Keine Prüffälle im Speicher.');
  var headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  LASTTEST_WAVES_.forEach(function (n) {
    if (Date.now() - t0 > LASTTEST_SECONDS_ * 1000) { out.push({ n: n, skipped: true }); return; }
    var urls = [];
    for (var i = 0; i < n; i++) urls.push(base + '?lasttest=1&token=' + encodeURIComponent(token) + '&q=' + encodeURIComponent(queries[i % queries.length]));
    var tw = Date.now(), res = fetchAllGet_(urls, headers), wall = Date.now() - tw, ms = [], failed = 0, reasons = {};
    res.forEach(function (r) {
      var j = null;
      try { j = JSON.parse(r.text); } catch (e) { j = null; }
      if (r.code === 200 && j && j.ok) ms.push(j.ms);
      else { failed += 1; var why = r.code !== 200 ? 'HTTP ' + r.code : j && j.error ? j.error : 'keine Antwort'; reasons[why] = (reasons[why] || 0) + 1; }
    });
    out.push({ n: n, ok: ms.length, failed: failed, reasons: reasons, wall_ms: wall, ms: lasttestStats_(ms) });
  });
  Logger.log(['Lasttest gleichzeitig gegen ' + base.replace(/\/macros\/s\/[^/]+/, '/macros/s/…') + ':'].concat(out.map(function (w) {
    if (w.skipped) return w.n + ' gleichzeitig: nicht gelaufen (Zeit)';
    return w.n + ' gleichzeitig: ' + w.ok + ' ok, ' + w.failed + ' gescheitert' + (w.failed ? ' (' + Object.keys(w.reasons).map(function (k) { return k + ' ×' + w.reasons[k]; }).join(', ') + ')' : '') +
      ', Server p50 ' + w.ms.p50 + ' ms, p95 ' + w.ms.p95 + ' ms, Welle gesamt ' + w.wall_ms + ' ms';
  })).join('\n'));
  return out;
}

/** Gegenstück in der Web-App: ein Abgleich, Antwort nur mit Zeiten. Ohne gültiges Token passiert nichts. */
function lasttestGet_(e) {
  var json = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  var token = String(PropertiesService.getScriptProperties().getProperty('LASTTEST_TOKEN') || ''), given = String(e.parameter.token || '');
  if (token.length < 32 || !lasttestSame_(token, given)) return json({ ok: false, error: 'aus' });
  var c = buildContainer(), who = viewer_(c);
  if (!mayUse(c.settings, who.email)) return json({ ok: false, error: 'kein Zugang' });
  c.viewerEmail = who.email;
  var q = String(e.parameter.q || '').slice(0, LASTTEST_QUERY_CHARS_);
  if (q.length < MATCH_MIN_CHARS_) return json({ ok: false, error: 'zu kurz' });
  perfReset_();
  var t0 = Date.now();
  try {
    ragAnalyse_(c, q, 'pruefen', {});
  } catch (exc) {
    return json({ ok: false, error: String((exc && exc.name) || 'Fehler'), ms: Date.now() - t0 });
  }
  return json({ ok: true, ms: Date.now() - t0, drive_files: PERF_.driveFiles, llm_calls: PERF_.vx.llm_calls, emb_calls: PERF_.vx.emb_calls, rank_calls: PERF_.vx.rank_calls });
}

/** Vergleich in fester Zeit (kein Rückschluss auf das Token über die Antwortzeit). */
function lasttestSame_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ---------- Große Qualitätsprüfung in Etappen ----------

/**
 * Im Editor einmal ausführen (Measure.gs): Karten erzeugen, Index neu bauen, Prüffälle auf QUAL_WISHES_ Wünsche
 * auffüllen und die App auf allen Fällen messen. Läuft in Etappen von selbst weiter (Zeitauslöser qualitaetWeiter),
 * jede Etappe unter der 6-Minuten-Grenze. Stand und Ergebnis: qualitaetZeigen.
 * Schreibt nur die eigenen Dateien (Karten, Index, Prüffälle, Messverlauf); Jira und Confluence werden nicht gefragt.
 */
var QUAL_WISHES_ = 100;          // so viele Wunsch-Prüffälle
var QUAL_CASES_ = 200;           // Fälle insgesamt (Wünsche plus Duplikat- und Stream-Fälle)
var QUAL_RUN_SECONDS_ = 270;     // Arbeitszeit je Etappe
var QUAL_REPAIRS_MAX_ = 2;       // so oft baut die Messung den Index nach einer beschädigten Datei neu
var QUAL_STALL_MAX_ = 6;         // so viele Etappen in Folge ohne Fortschritt, dann hält die Kette an
var QUAL_RUNS_MAX_ = 300;        // äußerste Sicherheitsgrenze für die Kette
var QUAL_STEPS_ = ['karten', 'index', 'faelle', 'messen'];

/** Startet die Prüfung; ist eine angehalten oder unfertig, macht sie dort weiter (Karten, Prüffälle und Messstand bleiben). */
function qualitaetPruefen() { return qualRun_('weiter'); }
function qualitaetWeiter() { return qualRun_(false); }

function qualState_(store) { var h = evalHistory_(store); return h.qual || null; }
function qualSave_(store, state) {
  var h = evalHistory_(store);
  h.qual = state;
  store.write_(EVAL_FILE_, h);
  store.save();
}
var QUAL_GUARD_MS_ = 7 * 60 * 1000; // Ersatz-Folgelauf: erst nach der 6-Minuten-Grenze, nie neben der laufenden Etappe
var QUAL_DEADLINE_ = 0;               // Ende der laufenden Etappe; Karten und Prüffälle halten sich daran (Cards.gs, Eval.gs)
function qualNext_(again, delayMs) {
  ScriptApp.getProjectTriggers().forEach(function (tr) { if (tr.getHandlerFunction() === 'qualitaetWeiter') ScriptApp.deleteTrigger(tr); });
  if (again) ScriptApp.newTrigger('qualitaetWeiter').timeBased().after(delayMs || 60 * 1000).create();
}
/** Nur auf eine beschädigte oder fehlende Indexdatei reagiert die Messung mit einem Neubau (nicht auf andere Lesefehler). */
function qualIndexBroken_(exc) { return /^(Indexdatei .* ist beschädigt|Suchindex nicht lesbar)/.test(String(exc && exc.message)); }

function qualRun_(fresh) {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Die Qualitätsprüfung braucht den Drive-Speicher (STORE_FOLDER_ID).');
  measureNoLimit_(c);
  var t0 = Date.now(), lock = LockService.getScriptLock();
  // Erst die Sperre, dann den Stand lesen: so arbeitet nie ein zweiter Lauf mit einem veralteten Stand.
  // Nicht gleichzeitig mit dem Abgleich: beide schreiben in den Speicher.
  if (!lock.tryLock(30000)) {
    if (fresh === false) { // Folgelauf der Kette: in einer Minute wieder versuchen
      qualNext_(true);
      Logger.log('Qualitätsprüfung: Abgleich oder eine andere Etappe läuft gerade, nächster Versuch in einer Minute, von selbst.');
    } else { // von Hand gestartet: nichts geht still verloren, die Person startet einfach noch einmal
      Logger.log('Qualitätsprüfung nicht gestartet: Abgleich oder eine andere Etappe läuft gerade. Bitte in fünf Minuten noch einmal ausführen.');
    }
    return qualState_(c.store);
  }
  var state, note = '', moveOn = false;
  try {
    state = qualState_(c.store);
    if (state && state.ab) state = null; // Stand einer früheren A/B-Messung: gepaart misst jetzt der Nachtlauf (Ov.gs)
    if (fresh === 'weiter') {
      // Von Hand gestartet: eine angehaltene oder unfertige Prüfung fortsetzen, eine fertige neu beginnen.
      if (state && state.step === 'fertig' && state.result && !state.error) state = null;
      if (state) {
        if (state.step === 'fertig') state.step = state.stoppedAt || (state.carry ? 'messen' : 'karten'); // ältere Stände ohne stoppedAt: fertige Karten werden übersprungen
        state.error = ''; state.stall = 0; state.runs = 0; state.repairs = 0; delete state.stoppedAt;
        state.log = (state.log || []).concat([new Date().toISOString().slice(11, 16) + ' fortgesetzt bei „' + state.step + '“']).slice(-30);
      }
    } else if (fresh === false && (!state || state.step === 'fertig')) { qualNext_(false); Logger.log('Keine Qualitätsprüfung offen.'); return state; }
    state = state || { started: new Date().toISOString(), step: 'karten', runs: 0, log: [] };
    state.runs += 1;
    if (state.runs > QUAL_RUNS_MAX_ || (state.stall || 0) >= QUAL_STALL_MAX_) {
      state.stoppedAt = state.step;
      state.error = (state.stall || 0) >= QUAL_STALL_MAX_ ? QUAL_STALL_MAX_ + ' Etappen ohne Fortschritt bei „' + state.step + '“' : 'nach ' + QUAL_RUNS_MAX_ + ' Etappen angehalten';
      state.step = 'fertig';
      qualSave_(c.store, state); qualNext_(false); Logger.log('Qualitätsprüfung angehalten: ' + state.error + '. Weiter mit qualitaetPruefen (Measure.gs).'); return state;
    }
    qualNext_(true, QUAL_GUARD_MS_); // Ersatz, falls Google diese Etappe abbricht; wird am Ende ersetzt
    QUAL_DEADLINE_ = t0 + QUAL_RUN_SECONDS_ * 1000;
    try {
      if (state.step === 'karten') {
        var k = kartenErzeugen();
        note = 'Karten: ' + k.total + ' von ' + k.tickets + ' Tickets' + (k.stopped ? ' (' + k.stopped + ')' : '');
        // Gemini nicht erreichbar oder Tageslimit: warten statt mit fehlenden Karten weiterzumachen (zählt als Stillstand)
        moveOn = k.done || (!k.made && k.failed && !k.stopped);
      } else if (state.step === 'index') {
        var r = indexBuild_(c, { full: true, deadline: QUAL_DEADLINE_ });
        note = indexSummary_(r);
        // „wartet“ (es wird noch eingebettet) oder „leer“: nicht gegen einen alten oder fehlenden Index messen
        moveOn = r.state === 'neu' || r.state === 'delta' || r.state === 'aktuell';
      } else if (state.step === 'faelle') {
        var g = goldErzeugen();
        var wishes = goldRead_(c.store).cases.length;
        note = 'Prüffälle: ' + wishes + ' Wünsche' + (wishes < QUAL_WISHES_ && !g.made && !g.unavailable ? ' (mehr geeignete Tickets gibt es nicht, Ziel ' + QUAL_WISHES_ + ')' : '');
        if (g.unavailable) note += ' (Gemini nicht erreichbar, nächste Etappe versucht es wieder)';
        moveOn = wishes >= QUAL_WISHES_ || (!g.made && !g.unavailable);
      } else if (state.step === 'messen') {
        var run = evalRun_(c, { mode: 'neu', max: QUAL_CASES_, from: state.from || 0, carry: state.carry || null, fp: state.fp || null, save: false,
          label: 'Qualitätsprüfung', deadline: QUAL_DEADLINE_ });
        state.fp = run.case_fp;
        note = 'Messung: ' + run.cases + ' von ' + run.planned + ' Fällen' + (run.restarted ? ' (Fälle hatten sich geändert, von vorn)' : '');
        if (run.stopped) {
          // Tageslimit oder Vertex nicht erreichbar: Zwischenstand behalten, anhalten, später mit qualitaetPruefen weiter.
          state.from = run.next === null ? run.cases : run.next; state.carry = run.carry;
          state.error = run.stopped; state.stoppedAt = 'messen'; state.step = 'fertig';
          note += ', angehalten: ' + run.stopped;
        } else if (run.next === null) {
          delete run.carry; delete run.next;
          var hist = evalHistory_(c.store);
          hist.runs.push(run);
          state.result = run;
          state.carry = null; state.from = 0;
          hist.qual = state;
          c.store.write_(EVAL_FILE_, hist);
          moveOn = true;
        } else {
          state.from = run.next; state.carry = run.carry;
        }
      }
    } catch (exc) {
      if (exc instanceof ConfigError || exc instanceof WriteDisabled) {
        state.error = safeFetchMessage_(exc); state.stoppedAt = state.step; state.step = 'fertig';
        state.log = (state.log || []).concat([new Date().toISOString().slice(11, 16) + ' angehalten: ' + state.error]).slice(-30);
        qualSave_(c.store, state); qualNext_(false); throw exc;
      }
      note = state.step + ': ' + safeFetchMessage_(exc) + ' (nächste Etappe versucht es wieder)';
      // Beschädigte Indexdatei: nicht weiter gegen denselben Index messen, sondern den Index neu bauen (ersetzt sie).
      if (state.step === 'messen' && qualIndexBroken_(exc)) {
        state.repairs = (state.repairs || 0) + 1;
        if (state.repairs > QUAL_REPAIRS_MAX_) {
          // Der Neubau hat es nicht behoben: nicht stundenlang im Kreis laufen, sondern mit klarer Meldung anhalten.
          state.stall = QUAL_STALL_MAX_;
          note += ', auch nach ' + QUAL_REPAIRS_MAX_ + ' Index-Neubauten; bitte indexPruefen (IndexBuild.gs) ausführen und das Protokoll schicken';
        } else {
          state.step = 'index'; state.from = 0; state.carry = null; // neu messen: nichts gegen zwei Indexstände mischen
          note += ', Index wird neu gebaut, Messung beginnt danach von vorn';
        }
      }
    }
    // Fortschritt: nächster Schritt oder andere Zahlen als in der vorigen Etappe. Sonst zählt die Etappe als Stillstand.
    if ((state.stall || 0) < QUAL_STALL_MAX_) state.stall = moveOn || note !== state.lastNote ? 0 : (state.stall || 0) + 1;
    state.lastNote = note;
    if (moveOn) state.step = QUAL_STEPS_[QUAL_STEPS_.indexOf(state.step) + 1] || 'fertig';
    state.log = (state.log || []).concat([new Date().toISOString().slice(11, 16) + ' ' + note]).slice(-30);
    state.at = new Date().toISOString();
    qualSave_(c.store, state); // noch unter der Sperre
  } finally { QUAL_DEADLINE_ = 0; lock.releaseLock(); }
  qualNext_(state.step !== 'fertig');
  var text = 'Qualitätsprüfung, Etappe ' + state.runs + ': ' + note + '. ' + (state.step === 'fertig' ? (state.error ? 'Angehalten (' + state.error + '). Weiter mit qualitaetPruefen (Measure.gs).' : 'Fertig, Ergebnis mit qualitaetZeigen (Measure.gs).') : 'Weiter mit „' + state.step + '“ in einer Minute, von selbst.');
  Logger.log(text);
  if (state.step === 'fertig' && state.result && !state.error) Logger.log(qualText_(state.result, evalHistory_(c.store)));
  return state;
}

/**
 * Eine Etappe der gepaarten Messung des Nachtlaufs (Ov.gs): A = heutiger Weg, B = Einstellung state.ov, auf Fallmenge 3
 * mit Trichter. Arm B holt Arm A ein, Arm A rückt mit der halben Restzeit vor, Arm B holt wieder auf. So stehen beide
 * Arme fast immer beim selben Fall, auf demselben Index und mit denselben Fällen (Fingerabdruck).
 */
function qualAbStage_(c, state) {
  var A = state.armA || (state.armA = { from: 0, carry: null, run: null }), B = state.armB || (state.armB = { from: 0, carry: null, run: null });
  var stopped = '', planned = null;
  var step = function (arm, other, isB, to, deadline) {
    var run = evalRun_(c, { mode: 'neu', max: QUAL_CASES_, limit: state.limit || 0, pick: state.pick || null, probeAll: !!state.probeAll, split: state.split, from: arm.from, carry: arm.carry, fp: state.fp || null, probe: state.probe !== false,
      set: 3, funnel: true, to: to, save: false, deadline: deadline, ov: isB ? state.ov : state.ovA, strict: true, label: 'Nachtlauf ' + (isB ? 'B neu' : state.ovA ? 'A aktiv' : 'A heute') });
    if (run.restarted || (state.fp && run.case_fp !== state.fp)) { other.from = 0; other.carry = null; other.run = null; }
    state.fp = run.case_fp; planned = run.planned;
    arm.from = run.stopped ? run.resume : run.next === null ? run.planned : run.next; arm.carry = run.carry; arm.run = qualLean_(run, []); // Zwischenstand nur einmal
    if (run.stopped) stopped = run.stopped;
  };
  if (B.from < A.from) step(B, A, true, A.from, QUAL_DEADLINE_);
  if (!stopped && B.from >= A.from && (planned === null || A.from < planned)) step(A, B, false, null, (Math.min(+QUAL_DEADLINE_, Date.now() + Math.max(0, QUAL_DEADLINE_ - Date.now()) / 2 + 2 * EVAL_VERDICT_RESERVE_MS_) || 1) /* 0 = Kostengrenze: sofort halten */);
  if (!stopped && B.from < A.from) step(B, A, true, A.from, QUAL_DEADLINE_);
  planned = planned === null ? (A.run ? A.run.planned : 0) : planned;
  var done = !stopped && planned > 0 && A.from >= planned && B.from >= planned;
  return { note: 'Nachtlauf-Messung (' + state.split + ', B: ' + ovCfgName_(state.ov) + '): A ' + A.from + ', B ' + B.from + ' von ' + planned + ' Fällen', done: done, stopped: stopped };
}

/** Lauf ohne Zwischenstand (carry, next) und ohne die genannten Felder: hält die Datei der Messung klein. */
function qualLean_(run, drop) {
  var o = {};
  Object.keys(run || {}).forEach(function (k) { if (k !== 'carry' && k !== 'next' && drop.indexOf(k) < 0) o[k] = run[k]; });
  return o;
}

/** Vorzeichentest, zweiseitig: Wahrscheinlichkeit für ein mindestens so ungleiches Verhältnis bei Zufall. */
function qualSignP_(better, worse) {
  var n = better + worse, k = Math.min(better, worse);
  if (!n) return 1;
  var p = 0, c = 1;
  for (var i = 0; i <= k; i++) { p += c; c = c * (n - i) / (i + 1); }
  return Math.min(1, 2 * p / Math.pow(2, n));
}

/** Fehlfall-Diagnose: Platz des erwarteten Tickets vor dem Reranker (Suche) und danach, je verfehltem Fall. */
function qualDiag_(perCase, max) {
  var out = [];
  Object.keys(perCase || {}).forEach(function (id) {
    var r = perCase[id], miss = r._k === 'w' ? r.wish10 === 0 : r._k === 'd' ? r.dup_recall10 < 1 : false;
    if (!miss || !r._r) return;
    var why = !r._r[2] ? 'fehlt unter den Kandidaten' : r._r[1] && r._r[1] <= 10 ? 'unter den ersten 10, aber von der Anzeige-Schwelle ausgeblendet' :
      r._r[0] && r._r[0] <= 10 ? 'vor dem Reranker unter den ersten 10, der Reranker schiebt es heraus' : 'Kandidat, aber schon vor dem Reranker weit hinten';
    out.push((r._k === 'w' ? 'Wunsch ' : 'Duplikat ') + id + ': vor dem Reranker Platz ' + (r._r[0] || '–') + ', danach ' + (r._r[1] || '–') + ', Anfrage ' + r._n + ' Zeichen: ' + why);
  });
  return out.slice(0, max || 40);
}

/** Wilson-Bereich (95 %) für einen Anteil p aus n Fällen: [unten, oben]. */
function qualWilson_(p, n) {
  if (!n) return null;
  var z = 1.96, d = 1 + z * z / n, mid = (p + z * z / (2 * n)) / d, w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, mid - w), Math.min(1, mid + w)];
}

/** Voriger Lauf der Qualitätsprüfung auf denselben Fällen (die Baseline, gegen die dieser Lauf antritt), oder null. */
function qualPrev_(hist, run) {
  var prev = null;
  ((hist && hist.runs) || []).forEach(function (r) {
    if (r !== run && r.label === 'Qualitätsprüfung' && !r.split && r.case_fp === run.case_fp && String(r.at) < String(run.at)) prev = r;
  });
  return prev;
}

function qualText_(run, hist) {
  if (run && run.ab) return 'Ergebnis einer früheren A/B-Messung. Gepaart misst jetzt der Nachtlauf: overnightReport (Ov.gs).';
  var prev = qualPrev_(hist, run);
  var f = function (x) { return x.toFixed(2).replace('.', ','); }, m = run.metrics, lines = [evalText_(run, { runs: prev ? [prev] : [] })];
  if (prev) lines.push('Baseline: Lauf vom ' + prev.at + ' auf denselben ' + (prev.cases || '') + ' Fällen (Werte in Klammern).');
  lines.push('Unsicherheit (95 %-Bereich):');
  // Fallzahl je Kennzahl aus dem Lauf (run.n); ältere Läufe ohne run.n wie bisher genähert
  var nn = run.n || {}, stream = m.wish_stream_open === null || m.wish_stream_open === undefined ? 0 : Math.round((1 - m.wish_stream_open) * (run.wish_cases || 0));
  var nOf = function (k, old) { return typeof nn[k] === 'number' ? nn[k] : old; };
  [['wish10', nOf('wish10', run.wish_cases)], ['wish1', nOf('wish1', run.wish_cases)], ['wish_cand', nOf('wish_cand', run.wish_cases)], ['wish_false_dup_app', nOf('wish_false_dup_app', run.verdict_cases)],
    ['wish_stream_top', nOf('wish_stream_top', run.wish_cases)], ['wish_stream_major', nOf('wish_stream_major', run.wish_cases)], ['wish_stream_prec', nOf('wish_stream_prec', stream)],
    ['wish_stream_wrong', nOf('wish_stream_wrong', 0)], ['stream_top', nOf('stream_top', 0)], ['stream_major_t', nOf('stream_major_t', 0)],
    ['wish_own_cited', nOf('wish_own_cited', 0)], ['wish_mut_all', nOf('wish_mut_all', 0)], ['dup_app_link', nOf('dup_app_link', 0)],
    ['dup_recall10', nOf('dup_recall10', run.dup_link_cases)], ['dup_found10', nOf('dup_found10', run.dup_link_cases)], ['dup_cand', nOf('dup_cand', run.dup_link_cases)]].forEach(function (x) {
    var v = m[x[0]], b = v === null || v === undefined ? null : qualWilson_(v, x[1] || 0);
    if (b) lines.push('- ' + (EVAL_NAMES_[x[0]] || x[0]) + ': ' + f(v) + ' (' + f(b[0]) + ' bis ' + f(b[1]) + ', ' + x[1] + ' Fälle)');
  });
  var diag = qualDiag_(run.per_case, 30);
  if (diag.length) { lines.push('Fehlfall-Diagnose (Platz vor und nach dem Reranker):'); Array.prototype.push.apply(lines, diag); }
  return lines.join('\n');
}

/** Im Editor (Measure.gs): Stand der Qualitätsprüfung und, wenn fertig, das Ergebnis. */
function qualitaetZeigen() {
  var c = buildContainer(), state = c.store ? qualState_(c.store) : null;
  if (!state) { Logger.log('Noch keine Qualitätsprüfung. Starten mit qualitaetPruefen (Measure.gs).'); return null; }
  var planned = ScriptApp.getProjectTriggers().some(function (tr) { return tr.getHandlerFunction() === 'qualitaetWeiter'; });
  var age = state.at ? Math.round((Date.now() - new Date(state.at).getTime()) / 60000) : null;
  var lines = ['Qualitätsprüfung gestartet ' + state.started + ', ' + state.runs + ' Etappen, Schritt: ' + state.step + (state.error ? ' (' + state.error + ')' : ''),
    'Letzte Etappe vor ' + (age === null ? '?' : age) + ' Minuten, nächste Etappe ' + (planned ? 'geplant' : 'nicht geplant') +
    (state.step !== 'fertig' && (!planned || age > 15) ? '. ACHTUNG: die Kette scheint zu stehen, bitte qualitaetPruefen (Measure.gs) ausführen' : ''),
    'Protokoll (Uhrzeit UTC):'].concat(state.log || []);
  if (state.error && state.stoppedAt) lines.push('', 'Weitermachen: qualitaetPruefen (Measure.gs) ausführen, es geht bei „' + state.stoppedAt + '“ weiter.');
  if (state.result) lines.push('', qualText_(state.result, evalHistory_(c.store)));
  Logger.log(lines.join('\n'));
  return state;
}

// ---------- Annahmeregel Paket 4 (Rat 08.12., vor dem Lauf festgelegt) ----------
// Hauptkennzahl: Wunsch unter den ersten 10 angezeigten Treffern (wish10) auf den neuen Wünschen der Fallmenge 3, gepaart,
// exakter Vorzeichentest (McNemar) zweiseitig p < 0,05. Kandidaten-Kennzahlen zählen nie als Gewinn.
// Schutz: Wunsch@1 und Ticket-Stream „zugeordnet und falsch“ nicht schlechter (p < 0,1); falsches „gibt es schon“ auf
// Neu-Fällen und mit erfundener Teilanforderung höchstens 5 % und nicht schlechter (p < 0,1) statt „nie in einem Fall“
// (Messmethodik: die alte Regel verwirft bei Urteilsrauschen fast jeden echten Gewinn); Duplikat-Paare netto höchstens 2
// schlechter; Laufzeit p95 höchstens 20 % länger. Gegenprobe: der Gewinn hält im untersten Drittel der Überlappung
// Wunsch/Ticket und, wenn mindestens 10 vorhanden, bei Wünschen von Menschen. Fälle, in denen die Arme verschiedene
// Reranker hatten (stiller Rückfall), zählen nicht.
var QUAL_P4_RATE_MAX_ = 0.05;

function qualP4Count_(pa, pb, kind, key, lower, keep) {
  var b = 0, w = 0, n = 0, sa = 0, sb = 0;
  Object.keys(pa || {}).forEach(function (id) {
    var x = pa[id], y = (pb || {})[id];
    if (!y || (Array.isArray(kind) ? kind.indexOf(x._k) < 0 : x._k !== kind) || typeof x[key] !== 'number' || typeof y[key] !== 'number' || x._u !== y._u) return;
    if (keep && !keep(id, x)) return;
    n += 1; sa += x[key]; sb += y[key];
    var d = lower ? x[key] - y[key] : y[key] - x[key];
    if (d > 1e-9) b += 1; else if (d < -1e-9) w += 1;
  });
  return { key: key, kind: kind, n: n, a: n ? sa / n : null, b: n ? sb / n : null, better: b, worse: w, p: qualSignP_(b, w) };
}

function qualPaired3_(ra, rb, mainKey) { // mainKey: Haupt-Kennzahl der Wünsche (ohne: wish10; Urteilstest: wish_own_all)
  var pa = (ra && ra.per_case) || {}, pb = (rb && rb.per_case) || {}, skipped = 0;
  Object.keys(pa).forEach(function (id) { if (pb[id] && pa[id]._u !== pb[id]._u) skipped += 1; });
  // Urteilstest: Wünsche und ganze Tickets als Wunsch (l) zusammen; gibt es keine l-Fälle, ist es dasselbe wie nur 'w'
  var main = qualP4Count_(pa, pb, mainKey === 'wish_own_all' ? ['w', 'l'] : 'w', mainKey || 'wish10', false);
  var worse = function (r) { return r.n > 0 && r.worse > r.better && r.p < 0.1; };
  var guards = [];
  var g = function (name, r, bad) { guards.push({ name: name, row: r, bad: !!bad }); };
  var w1 = qualP4Count_(pa, pb, 'w', 'wish1', false); g('wish1', w1, worse(w1));
  var sw = qualP4Count_(pa, pb, 's', 'stream_wrong', true); g('stream_wrong', sw, worse(sw));
  var nf = qualP4Count_(pa, pb, 'n', 'new_false_all', true); g('new_false_all', nf, worse(nf) || (nf.n && nf.b > QUAL_P4_RATE_MAX_));
  var lf = qualP4Count_(pa, pb, 'l', 'live_false_all', true); if (lf.n) g('live_false_all', lf, worse(lf) || lf.b > QUAL_P4_RATE_MAX_); // Ticket als Wunsch ohne eigenes Ticket
  var mu = qualP4Count_(pa, pb, ['w', 'l'], 'wish_mut_all', true); g('wish_mut_all', mu, worse(mu) || (mu.n && mu.b > QUAL_P4_RATE_MAX_));
  var dr = qualP4Count_(pa, pb, 'd', 'dup_recall10', false); g('dup_recall10', dr, dr.worse - dr.better > 2);
  var nv = qualP4Count_(pa, pb, 'n', 'new_vec_dup', true); g('new_vec_dup', nv, worse(nv)); // Neu-Fall: erster Treffer als Duplikat eingestuft
  // Ranking-Lauf (OvRank.gs): Stream der Wünsche, Erkennung vorhandener Teilanforderungen (Urteil zitiert das eigene Ticket)
  var ws = qualP4Count_(pa, pb, 'w', 'wish_stream_wrong', true); g('wish_stream_wrong', ws, worse(ws));
  var oc = qualP4Count_(pa, pb, 'w', 'wish_own_cited', false); g('wish_own_cited', oc, worse(oc));
  // Urteilstest: App-Urteil ohne das eigene Ticket („gibt es schon“ mit einem Nachbarticket), nur wenn gemessen
  var fd = qualP4Count_(pa, pb, 'w', 'wish_false_dup_app', true); if (fd.n) g('wish_false_dup_app', fd, worse(fd));
  var pA = ra && ra.metrics ? ra.metrics.ms_p95 : null, pB = rb && rb.metrics ? rb.metrics.ms_p95 : null;
  guards.push({ name: 'ms_p95', a: pA, b: pB, bad: typeof pA === 'number' && typeof pB === 'number' && pB > pA * 1.2 + 500 });
  var fA = ra && ra.metrics ? ra.metrics.ms_full_p95 : null, fB = rb && rb.metrics ? rb.metrics.ms_full_p95 : null;
  guards.push({ name: 'ms_full_p95', a: fA, b: fB, bad: typeof fA === 'number' && typeof fB === 'number' && fB > fA * 1.2 + 500 });
  // Gegenprobe: unterstes Drittel der Überlappung und Wünsche von Menschen
  var ovs = Object.keys(pa).filter(function (id) { return pa[id]._k === 'w' && typeof pa[id]._o === 'number'; }).map(function (id) { return pa[id]._o; }).sort(function (x, y) { return x - y; });
  var cut = ovs.length >= 9 ? ovs[Math.floor(ovs.length / 3) - 1] : null;
  var low = cut === null ? null : qualP4Count_(pa, pb, 'w', mainKey || 'wish10', false, function (id, x) { return typeof x._o === 'number' && x._o <= cut; });
  var hum = qualP4Count_(pa, pb, 'w', mainKey || 'wish10', false, function (id, x) { return !!x._h; });
  var consistent = (!low || low.better >= low.worse) && (hum.n < 10 || hum.better >= hum.worse);
  var gain = main.better > main.worse && main.p < 0.05, guardBad = guards.some(function (x) { return x.bad; });
  var verdict = gain && !guardBad && consistent ? 'angenommen' : guardBad ? 'abgelehnt: Schutzkennzahl schlechter' :
    gain ? 'abgelehnt: Gewinn hält in der Gegenprobe nicht (Echo des Generators)' :
    main.better + main.worse < 8 ? 'nicht entscheidbar: zu wenige Fälle mit Unterschied' : 'kein gesicherter Gewinn';
  var rows = [main, w1, sw, nf, mu, dr, nv, ws, oc].concat(low ? [low] : []);
  // Ticket als Wunsch (Urteilstest): nur Anzeige, die Schutzwirkung steckt in main und wish_mut_all
  var lo = qualP4Count_(pa, pb, 'l', 'live_own_all', false), lm = qualP4Count_(pa, pb, 'l', 'live_mut_all', true);
  if (lo.n) rows.push(lo, lm);
  return { rows: rows, main: main, guards: guards, low: low, human: hum, cut: cut, skipped: skipped, accept: verdict === 'angenommen', guardBad: guardBad, verdict: verdict };
}
