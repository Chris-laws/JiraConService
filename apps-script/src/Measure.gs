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
/** Verwirft den Stand und beginnt ganz von vorn (Karten und Prüffälle bleiben trotzdem erhalten, nur die Messung startet neu). */
function qualitaetNeuStarten() { return qualRun_(true); }
function qualitaetWeiter() { return qualRun_(false); }
/** Nur noch einmal messen (Karten, Index und Prüffälle stehen schon): beginnt direkt bei der Messung, läuft in Etappen weiter. */
function qualitaetNurMessen() { return qualRun_('messen'); }

/**
 * Im Editor (Measure.gs → qualitaetAB): misst die Versuchsschalter gepaart. Jeder Fall der Entwicklungshälfte
 * (Fallmenge 2, Eval.gs) läuft zweimal auf demselben Index: Arm A mit allen Schaltern aus, Arm B mit den Schaltern aus
 * der Skripteigenschaft AB_SCHALTER (leer: alle Schalter des Betriebs; „aa“: A/A-Lauf ohne Schalter, misst das Rauschen;
 * „ohne_karten“: Vergleichsarm ohne Kartenweg, nur hier). Läuft wie qualitaetPruefen in Etappen von selbst
 * weiter; Ergebnis mit qualitaetZeigen. Eingeschaltet wird nichts: das entscheidet die Person (RAG_SCHALTER).
 */
function qualitaetAB() { return qualRun_('ab'); }

/**
 * Im Editor (Measure.gs → qualitaetLockbox): die verschlossene Prüfmenge, nur zur Freigabe und möglichst nur einmal je
 * Schalterstand. Erzeugt vorher die fehlenden Wünsche 101 bis 200 (Gemini, wie goldErzeugen) und misst dann A gegen B
 * wie qualitaetAB. Das Ergebnis zeigt keine einzelnen Fälle, damit niemand an ihnen nachstellt.
 */
function qualitaetLockbox() { return qualRun_('lockbox'); }

/**
 * Im Editor (Measure.gs → qualitaetPaket4): die Messung nach dem Rat vom 08.12. in einem Lauf, der in Etappen von selbst
 * weiterläuft. Erst die neuen Prüfwünsche der Fallmenge 3 (Faelle.gs, einmalig, danach eingefroren), dann je Fall der
 * Entwicklungshälfte zwei Arme auf demselben Index: A = Stand 11:07 (Pool und Reranker 60), B = heutiger Stand. Mit
 * Trichter je Fall. Ergebnis: qualitaetZeigen (Measure.gs) und der teilbare Bericht diagnoseBericht (Diagnose.gs).
 */
function qualitaetPaket4() { return qualRun_('paket4'); }

/** Im Editor (Measure.gs → qualitaetPaket4Lockbox): dieselbe Messung auf der verschlossenen Hälfte. Nur einmal je Fallmenge. */
function qualitaetPaket4Lockbox() { return qualRun_('paket4lockbox'); }

/**
 * Im Editor (Measure.gs → qualitaetPaket5): erweiterte Kandidaten (Wunsch als Karte, Suche je Teilanforderung) gegen
 * den Stand ohne Erweiterung, gepaart auf der Entwicklungshälfte der Fallmenge 3. Ohne Urteil der App: das Urteil
 * ist in beiden Armen derselbe Code, seine Schutzkennzahlen hat Paket 4 schon gemessen (0 Fehler in beiden Armen).
 */
function qualitaetPaket5() { return qualRun_('paket5'); }

/** Im Editor (Measure.gs → qualitaetPaket5Lockbox): dieselbe Messung einmal auf der verschlossenen Hälfte, erst nach „angenommen“. */
function qualitaetPaket5Lockbox() { return qualRun_('paket5lockbox'); }

/** Schalter für Arm B: Skripteigenschaft AB_SCHALTER, sonst alle bekannten. */
function qualAbFlags_() {
  var raw = PropertiesService.getScriptProperties().getProperty('AB_SCHALTER');
  if (String(raw || '').trim().toLowerCase() === 'aa') return {}; // A/A: beide Arme ohne Schalter, misst das Rauschen
  var f = ragFlagsParse_(raw, RAG_FLAG_NAMES_.concat(RAG_EVAL_FLAGS_));
  if (!Object.keys(f).length) RAG_FLAG_NAMES_.forEach(function (k) { f[k] = true; });
  return f;
}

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
    state = fresh === true || fresh === 'messen' || fresh === 'ab' || fresh === 'lockbox' || fresh === 'paket4' || fresh === 'paket4lockbox' || fresh === 'paket5' || fresh === 'paket5lockbox' ? null : qualState_(c.store);
    if (fresh === 'weiter') {
      // Von Hand gestartet: eine angehaltene oder unfertige Prüfung fortsetzen, eine fertige neu beginnen.
      if (state && state.step === 'fertig' && state.result && !state.error) state = null;
      if (state) {
        if (state.step === 'fertig') state.step = state.stoppedAt || (state.carry ? 'messen' : 'karten'); // ältere Stände ohne stoppedAt: fertige Karten werden übersprungen
        state.error = ''; state.stall = 0; state.runs = 0; state.repairs = 0; delete state.stoppedAt;
        state.log = (state.log || []).concat([new Date().toISOString().slice(11, 16) + ' fortgesetzt bei „' + state.step + '“']).slice(-30);
      }
    } else if (fresh === false && (!state || state.step === 'fertig')) { qualNext_(false); Logger.log('Keine Qualitätsprüfung offen.'); return state; }
    state = state || { started: new Date().toISOString(), step: fresh === 'messen' || fresh === 'ab' ? 'messen' : fresh === 'lockbox' ? 'faelle' : 'karten', runs: 0, log: [] };
    if (fresh === 'ab' || fresh === 'lockbox') { state.ab = qualAbFlags_(); state.split = fresh === 'ab' ? 'dev' : 'lockbox'; if (fresh === 'lockbox') state.wishTarget = GOLD_MAX_; }
    if (fresh === 'paket4' || fresh === 'paket4lockbox' || fresh === 'paket5' || fresh === 'paket5lockbox') {
      state.step = 'faelle3'; state.paket4 = true; state.set = 3; state.ab = {}; state.armAFlags = { stand_alt: true };
      state.split = fresh === 'paket4' || fresh === 'paket5' ? 'dev' : 'lockbox';
      if (fresh === 'paket5' || fresh === 'paket5lockbox') { state.paket5 = true; state.ab = { erweitert: true }; }
      if (state.split === 'lockbox' && (evalHistory_(c.store).lockbox || []).some(function (x) { return x.paket4; })) {
        throw new ConfigError('Die verschlossene Hälfte der Fallmenge 3 wurde schon einmal geprüft. Ein zweiter Blick würde sie zur Entwicklungshälfte machen.');
      }
    }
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
      } else if (state.step === 'faelle3') {
        var g3 = pruefwuenscheErzeugen();
        note = 'Prüfwünsche Fallmenge 3: ' + g3.total + ' von ' + GOLD3_MAX_ + (g3.unavailable ? ' (Gemini nicht erreichbar, nächste Etappe versucht es wieder)' : '');
        moveOn = g3.done || (!g3.made && !g3.unavailable);
      } else if (state.step === 'faelle') {
        var g = goldErzeugen();
        var wishes = goldRead_(c.store).cases.length;
        note = 'Prüffälle: ' + wishes + ' Wünsche' + (wishes < (state.wishTarget || QUAL_WISHES_) && !g.made && !g.unavailable ? ' (mehr geeignete Tickets gibt es nicht, Ziel ' + (state.wishTarget || QUAL_WISHES_) + ')' : '');
        if (g.unavailable) note += ' (Gemini nicht erreichbar, nächste Etappe versucht es wieder)';
        moveOn = wishes >= (state.wishTarget || QUAL_WISHES_) || (!g.made && !g.unavailable);
      } else if (state.step === 'messen' && state.ab) {
        var ab = qualAbStage_(c, state);
        note = ab.note;
        if (ab.stopped) { state.error = ab.stopped; state.stoppedAt = 'messen'; state.step = 'fertig'; }
        else if (ab.done) {
          var hist2 = evalHistory_(c.store);
          hist2.runs.push(qualLean_(state.armA.run, ['per_case'])); hist2.runs.push(qualLean_(state.armB.run, ['per_case']));
          state.result = { ab: true, split: state.split, flags: ragFlagsText_(state.ab), a: state.armA.run, b: state.armB.run,
            cmp: state.paket4 ? qualPaired3_(state.armA.run, state.armB.run) : qualPaired_(state.armA.run.per_case, state.armB.run.per_case) };
          if (state.paket4) { state.result.paket4 = true; state.result.paket5 = !!state.paket5; state.result.flags = state.paket5 ? 'A ohne, B mit erweiterten Kandidaten' : 'A Stand 11:07, B heute'; }
          if (state.split === 'lockbox') hist2.lockbox = (hist2.lockbox || []).concat([{ at: new Date().toISOString(), flags: state.result.flags, paket4: !!state.paket4, fp: state.fp }]).slice(-20);
          if (state.paket4 && state.split === 'lockbox') { // Einzelfälle der verschlossenen Hälfte nicht aufheben
            delete state.result.a.per_case; delete state.result.b.per_case;
          }
          state.armA = { from: 0, carry: null, run: null }; state.armB = { from: 0, carry: null, run: null };
          hist2.qual = state;
          c.store.write_(EVAL_FILE_, hist2);
          moveOn = true;
        }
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
    if (moveOn) state.step = state.step === 'faelle3' ? 'messen' : QUAL_STEPS_[QUAL_STEPS_.indexOf(state.step) + 1] || 'fertig';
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
 * Eine Etappe der gepaarten Messung: Arm B holt Arm A ein, Arm A rückt mit der halben Restzeit vor, Arm B holt wieder auf.
 * So stehen beide Arme fast immer beim selben Fall, auf demselben Index und mit denselben Fällen (Fingerabdruck).
 */
function qualAbStage_(c, state) {
  var A = state.armA || (state.armA = { from: 0, carry: null, run: null }), B = state.armB || (state.armB = { from: 0, carry: null, run: null });
  var stopped = '', planned = null;
  var step = function (arm, other, flags, to, deadline) {
    var run = evalRun_(c, { mode: 'neu', max: QUAL_CASES_, split: state.split, flags: flags, from: arm.from, carry: arm.carry, fp: state.fp || null, probe: state.probe !== false,
      set: state.set || 2, funnel: !!state.paket4, to: to, save: false, deadline: deadline, verdict: state.paket5 ? false : undefined,
      ov: flags === state.ab && state.ov ? state.ov : undefined,
      label: state.ov ? 'Nachtlauf ' + (flags === state.ab ? 'B neu' : 'A heute') : state.paket5 ? 'Paket 5 ' + (flags === state.ab ? 'B erweitert' : 'A ohne') : state.paket4 ? 'Paket 4 ' + (flags === state.ab ? 'B heute' : 'A Stand 11:07') : 'A/B ' + (flags === state.ab ? 'B ' + ragFlagsText_(flags) : 'A aus') });
    if (run.restarted || (state.fp && run.case_fp !== state.fp)) { other.from = 0; other.carry = null; other.run = null; }
    state.fp = run.case_fp; planned = run.planned;
    arm.from = run.next === null ? run.planned : run.next; arm.carry = run.carry; arm.run = qualLean_(run, []); // Zwischenstand nur einmal
    if (run.stopped) stopped = run.stopped;
  };
  if (B.from < A.from) step(B, A, state.ab, A.from, QUAL_DEADLINE_);
  if (!stopped && B.from >= A.from && (planned === null || A.from < planned)) step(A, B, state.armAFlags || {}, null, Date.now() + Math.max(0, QUAL_DEADLINE_ - Date.now()) / 2);
  if (!stopped && B.from < A.from) step(B, A, state.ab, A.from, QUAL_DEADLINE_);
  planned = planned === null ? (A.run ? A.run.planned : 0) : planned;
  var done = !stopped && planned > 0 && A.from >= planned && B.from >= planned;
  return { note: (state.ov ? 'Nachtlauf-Messung (' + state.split + ', B: ' + ovCfgName_(state.ov) : 'A/B-Messung (' + state.split + ', B: ' + ragFlagsText_(state.ab)) + '): A ' + A.from + ', B ' + B.from + ' von ' + planned + ' Fällen', done: done, stopped: stopped };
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

// „Weniger offen“ ist nicht von sich aus besser (Ursachenanalyse kennzahlen-8): bei den Streams zählen „zugeordnet und
// richtig“ (höher besser) und „zugeordnet und falsch“ (niedriger besser, Schutzkennzahl). Offen bleibt nur Anzeige.
var QUAL_PAIRED_KEYS_ = ['wish1', 'wish5', 'wish10', 'wish_mrr', 'wish_cand', 'wish_false_dup_app', 'wish_mut_all', 'wish_own_cited', 'dup_app_link',
  'wish_stream_top', 'wish_stream1', 'wish_stream_wrong', 'dup_recall5', 'dup_recall10', 'dup_mrr10', 'dup_cand', 'stream_top', 'stream1', 'stream_wrong', 'stream3'];
var QUAL_LOWER_BETTER_ = { wish_false_dup_app: true, wish_mut_all: true, wish_stream_wrong: true, stream_wrong: true };
var QUAL_GUARD_KEYS_ = ['wish1', 'wish10', 'wish_false_dup_app', 'wish_mut_all', 'wish_own_cited', 'dup_app_link', 'dup_recall10', 'wish_stream_top', 'wish_stream_wrong', 'stream_wrong'];
var QUAL_NEVER_MORE_ = ['wish_false_dup_app', 'wish_mut_all']; // falsches „gibt es schon“: nie in einem Fall mehr als in A

/**
 * Gepaarter Vergleich zweier Arme je Fall. Annahmeregel (vorher festgelegt, 08.12.): B gilt nur als besser, wenn
 * mindestens eine Kennzahl im Vorzeichentest mit p < 0,05 besser ist und keine Schutzkennzahl (Wunsch@1, Wunsch@10,
 * falsches „gibt es schon“ mit und ohne erfundene Teilanforderung, vorhandenes Ticket erkannt, Duplikat-Paar erkannt,
 * Duplikat-Recall@10, Stream erster Vorschlag, Stream zugeordnet und falsch) mit p < 0,2 schlechter wird und falsches
 * „gibt es schon“ in keinem Fall häufiger vorkommt. Präzisiert 08.12. nachmittags (Ursachenanalyse), vor jedem A/B-Lauf.
 */
function qualPaired_(pa, pb) {
  var rows = [], better = false, guardBad = false;
  QUAL_PAIRED_KEYS_.forEach(function (k) {
    var b = 0, w = 0, n = 0, sa = 0, sb = 0;
    Object.keys(pa || {}).forEach(function (id) {
      var x = pa[id], y = (pb || {})[id];
      if (!y || typeof x[k] !== 'number' || typeof y[k] !== 'number') return;
      n += 1; sa += x[k]; sb += y[k];
      var d = QUAL_LOWER_BETTER_[k] ? x[k] - y[k] : y[k] - x[k];
      if (d > 1e-9) b += 1; else if (d < -1e-9) w += 1;
    });
    if (!n) return;
    var p = qualSignP_(b, w);
    rows.push({ key: k, n: n, a: sa / n, b: sb / n, better: b, worse: w, p: p });
    if (b > w && p < 0.05) better = true;
    if (QUAL_GUARD_KEYS_.indexOf(k) >= 0 && w > b && p < 0.2) guardBad = true;
    if (QUAL_NEVER_MORE_.indexOf(k) >= 0 && w > 0) guardBad = true;
  });
  return { rows: rows, accept: better && !guardBad, guardBad: guardBad };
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

function qualAbText_(res) {
  var f = function (x) { return (Math.round(x * 1000) / 1000).toFixed(3).replace('.', ','); };
  var lines = ['A/B-Messung, ' + (res.split === 'lockbox' ? 'verschlossene Prüfmenge' : 'Entwicklungshälfte') + ', A: alle Schalter aus, B: ' + res.flags,
    'Fälle: ' + res.a.cases + ' (' + (res.a.wish_cases || 0) + ' Wünsche, ' + (res.a.dup_link_cases || 0) + ' Duplikat-Paare, ' + (res.a.stream_cases || 0) + ' mit Stream), Fingerabdruck ' + res.a.case_fp,
    'Laufzeit Suche p50/p95: A ' + res.a.metrics.ms_p50 + '/' + res.a.metrics.ms_p95 + ' ms, B ' + res.b.metrics.ms_p50 + '/' + res.b.metrics.ms_p95 + ' ms' +
      (res.a.metrics.ms_full_p50 ? '; mit Urteil A ' + res.a.metrics.ms_full_p50 + '/' + res.a.metrics.ms_full_p95 + ' ms, B ' + res.b.metrics.ms_full_p50 + '/' + res.b.metrics.ms_full_p95 + ' ms' : ''),
    'Je Kennzahl (A → B, besser/schlechter je Fall, p im Vorzeichentest):'];
  var sa = res.a.stamp || {}, sb = res.b.stamp || {};
  if (sa.index && sb.index && sa.index !== sb.index) lines.splice(2, 0, 'Achtung: A und B endeten auf verschiedenen Fassungen des Index (gepaart nur gültig, weil beide Arme je Etappe dieselben Fälle rechnen).');
  if (res.a.probe) lines.splice(2, 0, 'Gegenprobe des Urteils: ' + res.a.probe.wish + ' Wünsche, ' + res.a.probe.dup + ' Duplikat-Paare (feste Teilmenge).');
  res.cmp.rows.forEach(function (r) {
    lines.push('- ' + (EVAL_NAMES_[r.key] || r.key) + ': ' + f(r.a) + ' → ' + f(r.b) + ' (' + r.better + ' besser, ' + r.worse + ' schlechter, n ' + r.n + ', p ' + f(r.p) + ')');
  });
  lines.push('Annahmeregel: ' + (res.cmp.accept ? 'erfüllt. B ist gepaart besser, ohne Verlust bei den Schutzkennzahlen.' : res.cmp.guardBad ? 'NICHT erfüllt: eine Schutzkennzahl wird schlechter. Schalter aus lassen.' : 'nicht erfüllt: kein gesicherter Gewinn. Schalter aus lassen.'));
  var stageLine = function (name, run) {
    var sm = run.stage_ms || {}, keys = Object.keys(sm);
    return keys.length ? 'Zeit je Stufe ' + name + ' p50/p95 ms: ' + keys.map(function (k) { return k + ' ' + sm[k][0] + '/' + sm[k][1]; }).join(', ') : '';
  };
  [stageLine('A', res.a), stageLine('B', res.b)].forEach(function (l) { if (l) lines.push(l); });
  ['a', 'b'].forEach(function (arm) {
    var r = res[arm], vx = r.vertex || {}, vm = r.verdict_methods || {}, off = (vm.offline || 0) + (vm['gemini+offline'] || 0);
    var kinds = Object.keys(r.rerank_kinds || {}).map(function (k) { return k + ' ' + r.rerank_kinds[k]; }).join(', ');
    lines.push('Wege ' + arm.toUpperCase() + ': Reranker ' + (kinds || '–') + '; Urteil ohne KI ' + off + ' von ' + Object.keys(vm).reduce(function (a, k) { return a + vm[k]; }, 0) +
      '; kurze Wiederholungen nach Überlast ' + (vx.retries || 0) + ' (' + (vx.retry_ok || 0) + ' erfolgreich).');
  });
  if (res.split !== 'lockbox') {
    var da = qualDiag_(res.a.per_case, 20), db = qualDiag_(res.b.per_case, 20);
    if (da.length) lines.push('Verfehlt in A (Diagnose):').concat ? Array.prototype.push.apply(lines, da) : null;
    if (db.length) { lines.push('Verfehlt in B (Diagnose):'); Array.prototype.push.apply(lines, db); }
  }
  return lines.join('\n');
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
  if (run && run.paket4) return qualP4Text_(run);
  if (run && run.ab) return qualAbText_(run);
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
    if (!y || x._k !== kind || typeof x[key] !== 'number' || typeof y[key] !== 'number' || x._u !== y._u) return;
    if (keep && !keep(id, x)) return;
    n += 1; sa += x[key]; sb += y[key];
    var d = lower ? x[key] - y[key] : y[key] - x[key];
    if (d > 1e-9) b += 1; else if (d < -1e-9) w += 1;
  });
  return { key: key, kind: kind, n: n, a: n ? sa / n : null, b: n ? sb / n : null, better: b, worse: w, p: qualSignP_(b, w) };
}

function qualPaired3_(ra, rb) {
  var pa = (ra && ra.per_case) || {}, pb = (rb && rb.per_case) || {}, skipped = 0;
  Object.keys(pa).forEach(function (id) { if (pb[id] && pa[id]._u !== pb[id]._u) skipped += 1; });
  var main = qualP4Count_(pa, pb, 'w', 'wish10', false);
  var worse = function (r) { return r.n > 0 && r.worse > r.better && r.p < 0.1; };
  var guards = [];
  var g = function (name, r, bad) { guards.push({ name: name, row: r, bad: !!bad }); };
  var w1 = qualP4Count_(pa, pb, 'w', 'wish1', false); g('wish1', w1, worse(w1));
  var sw = qualP4Count_(pa, pb, 's', 'stream_wrong', true); g('stream_wrong', sw, worse(sw));
  var nf = qualP4Count_(pa, pb, 'n', 'new_false_all', true); g('new_false_all', nf, worse(nf) || (nf.n && nf.b > QUAL_P4_RATE_MAX_));
  var mu = qualP4Count_(pa, pb, 'w', 'wish_mut_all', true); g('wish_mut_all', mu, worse(mu) || (mu.n && mu.b > QUAL_P4_RATE_MAX_));
  var dr = qualP4Count_(pa, pb, 'd', 'dup_recall10', false); g('dup_recall10', dr, dr.worse - dr.better > 2);
  var nv = qualP4Count_(pa, pb, 'n', 'new_vec_dup', true); g('new_vec_dup', nv, worse(nv)); // Neu-Fall: erster Treffer als Duplikat eingestuft
  var pA = ra && ra.metrics ? ra.metrics.ms_p95 : null, pB = rb && rb.metrics ? rb.metrics.ms_p95 : null;
  guards.push({ name: 'ms_p95', a: pA, b: pB, bad: typeof pA === 'number' && typeof pB === 'number' && pB > pA * 1.2 + 500 });
  // Gegenprobe: unterstes Drittel der Überlappung und Wünsche von Menschen
  var ovs = Object.keys(pa).filter(function (id) { return pa[id]._k === 'w' && typeof pa[id]._o === 'number'; }).map(function (id) { return pa[id]._o; }).sort(function (x, y) { return x - y; });
  var cut = ovs.length >= 9 ? ovs[Math.floor(ovs.length / 3) - 1] : null;
  var low = cut === null ? null : qualP4Count_(pa, pb, 'w', 'wish10', false, function (id, x) { return typeof x._o === 'number' && x._o <= cut; });
  var hum = qualP4Count_(pa, pb, 'w', 'wish10', false, function (id, x) { return !!x._h; });
  var consistent = (!low || low.better >= low.worse) && (hum.n < 10 || hum.better >= hum.worse);
  var gain = main.better > main.worse && main.p < 0.05, guardBad = guards.some(function (x) { return x.bad; });
  var verdict = gain && !guardBad && consistent ? 'angenommen' : guardBad ? 'abgelehnt: Schutzkennzahl schlechter' :
    gain ? 'abgelehnt: Gewinn hält in der Gegenprobe nicht (Echo des Generators)' :
    main.better + main.worse < 8 ? 'nicht entscheidbar: zu wenige Fälle mit Unterschied' : 'kein gesicherter Gewinn';
  var rows = [main, w1, sw, nf, mu, dr, nv].concat(low ? [low] : []);
  return { rows: rows, main: main, guards: guards, low: low, human: hum, cut: cut, skipped: skipped, accept: verdict === 'angenommen', guardBad: guardBad, verdict: verdict };
}

function qualP4Text_(res) {
  var f = function (x) { return typeof x === 'number' ? (Math.round(x * 1000) / 1000).toFixed(3).replace('.', ',') : '–'; };
  var cmp = res.cmp, m = cmp.main, row = function (r, name) {
    return name + ': A ' + f(r.a) + ' → B ' + f(r.b) + ' (' + r.better + ' besser, ' + r.worse + ' schlechter, n ' + r.n + ', p ' + f(r.p) + ')';
  };
  var L = [(res.paket5 ? 'Paket-5-Messung, ' : 'Paket-4-Messung, ') + (res.split === 'lockbox' ? 'verschlossene Hälfte' : 'Entwicklungshälfte') + ' der Fallmenge 3. ' +
    (res.paket5 ? 'A = ohne, B = mit erweiterten Kandidaten (Wunsch als Karte, Suche je Teilanforderung).' : 'A = Stand 11:07 (Pool und Reranker 60), B = heute.'),
    'Fälle: ' + res.a.cases + ', Fingerabdruck ' + res.a.case_fp + (cmp.skipped ? ', ' + cmp.skipped + ' Fälle ohne Wertung (Arme mit verschiedenem Reranker)' : ''),
    'Hauptkennzahl ' + row(m, 'Wunsch@10'), 'Schutzkennzahlen:'];
  cmp.guards.forEach(function (g) {
    if (g.name === 'ms_p95') L.push('- Laufzeit p95: A ' + g.a + ' ms, B ' + g.b + ' ms' + (g.bad ? '  ← schlechter' : ''));
    else if (g.row.n) L.push('- ' + row(g.row, EVAL_NAMES_[g.name] || g.name) + (g.bad ? '  ← schlechter' : ''));
  });
  if (cmp.low) L.push('Gegenprobe unterstes Drittel Überlappung (bis ' + f(cmp.cut) + '): ' + row(cmp.low, 'Wunsch@10'));
  if (cmp.human.n) L.push('Gegenprobe Wünsche von Menschen: ' + row(cmp.human, 'Wunsch@10'));
  L.push('Ergebnis nach der vorab festgelegten Regel: ' + cmp.verdict + '.');
  L.push('Wo das richtige Ticket verloren geht: diagnoseBericht (Diagnose.gs), teilbar ohne Firmendaten.');
  return L.join('\n');
}
