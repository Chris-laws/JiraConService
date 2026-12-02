/**
 * Reranker: ordnet die besten Abschnitte der Suche neu. Erst die Vertex Ranking API, fällt sie aus Gemini,
 * sonst bleibt die Reihenfolge der Suche.
 */

// ---------- Reranker ----------

var RERANK_GEMINI_ROWS_ = 30;    // so viele Abschnitte bewertet Gemini in einem Aufruf

var RERANK_PROMPT_ = 'Bewerte, wie gut jeder Abschnitt inhaltlich zur Anfrage passt (0 = gar nicht, 100 = dasselbe Anliegen).\n' +
  'Antworte nur mit JSON: {"scores": {"1": 80, "2": 10}}.\nAnfrage:\n"""{question}"""\nAbschnitte:\n{text}';

/**
 * Ordnet die Abschnitte neu. RERANKER: auto (Ranking API, sonst Gemini, sonst ohne), ranking, gemini, none.
 * Liefert {rows, used, note}; rows tragen rerank (0 bis 1) oder null.
 */
function rerank_(c, query, rows) {
  var s = c.settings, mode = s.reranker || 'auto';
  var out = { rows: rows, used: 'none', note: '' };
  rows.forEach(function (r) { r.rerank = null; });
  if (!rows.length || mode === 'none' || !s.vertexProjectId) return out;
  var cache = CacheService.getScriptCache();
  var apply = function (scores, used) {
    rows.forEach(function (r) { if (typeof scores[r.chunk_id] === 'number') r.rerank = Math.max(0, Math.min(1, scores[r.chunk_id])); });
    out.rows = sortBy(rows, function (r) { return [r.rerank === null ? 1 : 0, -(r.rerank || 0), -r.rrf]; });
    out.used = used;
  };
  if (mode !== 'gemini' && !cache.get('rerank:aus')) {
    try {
      var records = rows.map(function (r) {
        return { id: r.chunk_id, title: String(r.title || '').slice(0, 200), content: ((r.heading ? r.heading + '\n' : '') + r.text).slice(0, 3000) || r.title };
      });
      apply(new VertexRanker(s.vertexProjectId, s.rankingModel).rank(redact(query), records), 'ranking');
      return out;
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable)) throw exc;
      // Nicht bei jeder Anfrage erneut gegen eine abgeschaltete API laufen: 10 Minuten merken.
      try { cache.put('rerank:aus', '1', 600); } catch (e) { /* egal */ }
      out.note = 'Reranker (Vertex Ranking API) nicht erreichbar: ' + exc.message;
      if (mode === 'ranking') return out;
    }
  } else if (mode !== 'gemini') {
    out.note = 'Reranker (Vertex Ranking API) war zuletzt nicht erreichbar, nächster Versuch in wenigen Minuten.';
  }
  if (!c.llm.available) return out;
  try {
    var top = rows.filter(function (r) { return r.lead !== false; }).slice(0, RERANK_GEMINI_ROWS_); // je Ticket/Seite der führende Abschnitt
    var list = top.map(function (r, n) { return '[' + (n + 1) + '] ' + r.title + (r.heading ? ' › ' + r.heading : '') + ': ' + r.text.replace(/\s+/g, ' ').slice(0, 400); }).join('\n');
    var prompt = RERANK_PROMPT_.replace('{question}', redact(query).slice(0, 2000)).replace('{text}', redact(list));
    var data = JSON.parse(c.llm.generate(prompt, true, { fast: true }));
    var scores = {};
    top.forEach(function (r, n) { var v = data && data.scores ? Number(data.scores[String(n + 1)]) : NaN; if (v >= 0) scores[r.chunk_id] = v / 100; });
    if (Object.keys(scores).length) apply(scores, 'gemini');
  } catch (exc) {
    if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError)) throw exc;
    out.note = (out.note ? out.note + ' ' : '') + 'Gemini als Reranker nicht nutzbar (' + exc.message + ').';
  }
  return out;
}

/**
 * Reranker: Vertex AI Ranking API (Discovery Engine API im selben Projekt). Bekommt die Anfrage und die gefundenen
 * Abschnitte und liefert je Abschnitt eine Relevanz von 0 bis 1. Nur diese eine Adresse ist dafür freigegeben
 * (siehe assertReadOnly_). Im Cloud-Projekt nötig: Discovery Engine API aktiviert, Rolle „Discovery Engine Viewer“.
 */
function vertexRankUrl(project) {
  return 'https://discoveryengine.googleapis.com/v1/projects/' + project + '/locations/global/rankingConfigs/default_ranking_config:rank';
}
function VertexRanker(project, model) { this.project = project; this.model = model || 'semantic-ranker-default@latest'; }
/** records: [{id, title, content}] → {id: score}. */
VertexRanker.prototype.rank = function (query, records) {
  var data = requestJson('POST', vertexRankUrl(this.project), { headers: vertexHeaders(this.project), error: LlmUnavailable,
    json: { model: this.model, query: String(query).slice(0, 2000), records: records, topN: records.length, ignoreRecordDetailsInResponse: true } });
  if (!data || !Array.isArray(data.records)) throw new LlmUnavailable('Ranking-Antwort ohne Ergebnisliste');
  var scores = {};
  data.records.forEach(function (r) { if (r && r.id !== undefined && typeof r.score === 'number') scores[r.id] = r.score; });
  return scores;
};
