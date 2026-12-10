/**
 * LLM: Gemini über Vertex AI mit OAuth-Token und Quota-Projekt, ohne API-Key.
 *
 * Bewährter Weg (wie in der Schwester-App mit Apps Script): Bearer-Token aus ScriptApp.getOAuthToken() mit Scope cloud-platform
 * plus Header x-goog-user-project = Projekt-ID. Die Projekt-ID steht in der Script Property VERTEX_PROJECT_ID
 * (die ID mit Bindestrichen, nicht die Projektnummer).
 */

function vertexModelUrl(project, location, model, method) {
  var host = location === 'global' ? 'aiplatform.googleapis.com' : location + '-aiplatform.googleapis.com';
  return 'https://' + host + '/v1/projects/' + project + '/locations/' + location + '/publishers/google/models/' + model + ':' + method;
}

function vertexHeaders(project) {
  var token;
  try {
    token = ScriptApp.getOAuthToken();
  } catch (e) {
    throw new LlmUnavailable('Kein Google-Token. Bitte die Web-App einmal neu autorisieren.');
  }
  return { Authorization: 'Bearer ' + token, 'x-goog-user-project': project, Accept: 'application/json' };
}

function generateBody(prompt, jsonMode, fast) {
  // JSON-Aufrufe (Zerlegen, Reranker, Urteil, Nachprüfung) mit Temperatur 0: derselbe Wunsch soll dasselbe Ergebnis geben
  var config = { temperature: jsonMode ? 0 : 0.2 };
  if (jsonMode) config.responseMimeType = 'application/json';
  // Schnell: ohne „Nachdenken“ des Modells (spart bei kurzen Bewertungsaufgaben wie dem Reranker den Großteil der Wartezeit).
  if (fast) config.thinkingConfig = { thinkingBudget: 0 };
  return { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: config };
}

function parseGeminiText(data, model) {
  var u = (data && data.usageMetadata) || {};
  var i = Number(u.promptTokenCount) || 0, o = Number(u.candidatesTokenCount) || 0, th = Number(u.thoughtsTokenCount) || 0;
  PERF_.vx.llm_calls += 1;
  PERF_.vx.llm_in += i;
  PERF_.vx.llm_out += o;
  PERF_.vx.llm_think += th;
  var m = PERF_.vm[model || '?'] || (PERF_.vm[model || '?'] = [0, 0, 0, 0]);
  m[0] += i; m[1] += o; m[2] += th; m[3] += 1;
  try {
    return data.candidates[0].content.parts[0].text;
  } catch (e) {
    throw new LlmUnavailable('Gemini-Antwort ohne Text');
  }
}

function VertexLlm(project, location, model, dailyLimit) {
  this.available = true;
  this.project = project;
  this.location = location;
  this.model = model;
  this.dailyLimit = dailyLimit === undefined ? 200 : dailyLimit;
}
/** opts.fast: ohne Nachdenken. Nimmt das Modell die Einstellung nicht an (HTTP 400), läuft der Aufruf normal und merkt sich das. */
VertexLlm.prototype.generate = function (prompt, jsonMode, opts) {
  llmBudget_(this.dailyLimit);
  var self = this, cache = CacheService.getScriptCache(), key = 'llm:nofast:' + String(this.model).replace(/[^\w.-]/g, '');
  var call = function (fast) {
    return parseGeminiText(requestJson('POST', vertexModelUrl(self.project, self.location, self.model, 'generateContent'), {
      headers: vertexHeaders(self.project), json: generateBody(prompt, !!jsonMode, fast), error: LlmUnavailable, quickRetry: true
    }), self.model);
  };
  if (!(opts && opts.fast) || cache.get(key)) return call(false);
  try {
    return call(true);
  } catch (exc) {
    if (!(exc instanceof LlmUnavailable) || !/HTTP 400/.test(exc.message)) throw exc;
    try { cache.put(key, '1', 21600); } catch (e) { /* egal */ }
    return call(false);
  }
};

/**
 * Mehrere Aufrufe gleichzeitig (z. B. Reranker in Paketen). Liefert je Prompt den Text oder ein LlmUnavailable.
 * Ohne Nachdenken nur, wenn das Modell es kann (wie generate); jeder Prompt zählt fürs Tageslimit.
 */
VertexLlm.prototype.generateAll = function (prompts, jsonMode, opts) {
  var self = this, fast = !!(opts && opts.fast) && !CacheService.getScriptCache().get('llm:nofast:' + String(this.model).replace(/[^\w.-]/g, ''));
  if (prompts.length === 1) {
    try { return [this.generate(prompts[0], jsonMode, opts)]; } catch (exc) { if (!(exc instanceof LlmUnavailable)) throw exc; return [exc]; }
  }
  try {
    prompts.forEach(function () { llmBudget_(self.dailyLimit); });
  } catch (exc) {
    if (!(exc instanceof LlmUnavailable)) throw exc;
    return prompts.map(function () { return exc; }); // Tageslimit: die Aufrufer rechnen ohne KI weiter
  }
  var url = vertexModelUrl(this.project, this.location, this.model, 'generateContent');
  var send = function (quick) {
    return requestJsonAll('POST', prompts.map(function (p) { return { url: url, json: generateBody(p, !!jsonMode, quick) }; }),
      { headers: vertexHeaders(self.project), error: LlmUnavailable, settle: true, quickRetry: true });
  };
  var out = send(fast);
  // Modell nimmt „ohne Nachdenken“ nicht an (HTTP 400 bei allen): merken und normal wiederholen, wie generate
  if (fast && out.every(function (d) { return d instanceof LlmUnavailable && /HTTP 400/.test(d.message); })) {
    try { CacheService.getScriptCache().put('llm:nofast:' + String(this.model).replace(/[^\w.-]/g, ''), '1', 21600); } catch (e) { /* egal */ }
    out = send(false);
  }
  return out.map(function (data) {
    if (data instanceof LlmUnavailable) return data;
    try { return parseGeminiText(data, self.model); } catch (exc) { return exc; }
  });
};

/**
 * Tageslimit je Person (Script Property LLM_DAILY_LIMIT, Standard 200, 0 = aus). Alle Nutzer teilen sich die
 * Kontingente des Projekts; damit eine Person sie nicht allein aufbraucht, zählt der Script-Cache die Aufrufe je
 * Tag und Person (ein Eintrag; der Schlüssel enthält das Datum, jeder Aufruf hält ihn 6 h, die Cache-Höchstdauer).
 * Ist das Limit erreicht, rechnen die Services mit ihrer Regel-Logik weiter und zeigen einen Hinweis.
 */
function llmBudget_(limit) {
  if (!limit) return;
  var who = '';
  try { who = String(Session.getActiveUser().getEmail() || ''); } catch (e) { who = ''; }
  if (!who) { try { who = Session.getTemporaryActiveUserKey(); } catch (e) { who = 'anon'; } }
  var day = Utilities.formatDate(new Date(), 'Etc/UTC', "yyyy-MM-dd'T'HH:mm:ss").slice(0, 10);
  var hash = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, who)).slice(0, 16);
  var key = 'llmday:' + day + ':' + hash;
  var cache = CacheService.getScriptCache();
  var used = parseInt(cache.get(key) || '0', 10) || 0;
  if (used >= limit) throw new LlmUnavailable('Tageslimit für KI-Aufrufe erreicht (' + limit + ' je Person). Ab morgen wieder mit KI.');
  cache.put(key, String(used + 1), 21600);
}

/** Ohne Projekt-ID: keine KI, die Services nutzen ihre regelbasierte Offline-Logik. */
function OfflineLlm() { this.available = false; }
OfflineLlm.prototype.generate = function () { throw new LlmUnavailable('Keine KI konfiguriert (VERTEX_PROJECT_ID fehlt)'); };
OfflineLlm.prototype.generateAll = function (prompts) { return prompts.map(function () { return new LlmUnavailable('Keine KI konfiguriert (VERTEX_PROJECT_ID fehlt)'); }); };

/** Zum Testen im Editor: prüft Token, Projekt und Modell mit einer kurzen Anfrage. */
function testVertex() {
  var s = loadSettings();
  if (!s.vertexProjectId) throw new Error('VERTEX_PROJECT_ID ist nicht gesetzt (Script Properties).');
  var llm = new VertexLlm(s.vertexProjectId, s.vertexLocation, s.geminiModel);
  Logger.log('Gemini: ' + llm.generate('Antworte nur mit: OK'));
  var emb = new VertexEmbedder(s.vertexProjectId, s.vertexLocation, s.vertexEmbeddingModel);
  Logger.log('Embedding-Länge: ' + emb.embed(['Verbindungstest'])[0].length);
  try {
    var scores = new VertexRanker(s.vertexProjectId, s.rankingModel).rank('Feiertage im Bestellvorschlag',
      [{ id: 'a', title: 'Bestellvorschlag', content: 'Feiertage je Land berücksichtigen' }, { id: 'b', title: 'Leergut', content: 'Rücknahme von Pfandflaschen' }]);
    Logger.log('Reranker: a = ' + scores.a + ', b = ' + scores.b);
  } catch (exc) {
    Logger.log('Reranker nicht erreichbar (' + exc.message + '). Die App nutzt dann Gemini bzw. die Reihenfolge ohne Reranker.');
  }
}

/** Fertigen Prompt (aus fill_ mit redact) an Gemini, schnelles Modell, JSON. Für Prompts, die auch gebündelt laufen. */
function llmJsonFast_(c, prompt) { return c.llm.generate(prompt, true, { fast: true }); }
