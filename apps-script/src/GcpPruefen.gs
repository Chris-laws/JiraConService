/**
 * Was kann dieses GCP-Projekt? Nur lesend bzw. mit winzigen Testanfragen (je Modell eine Antwort von wenigen Wörtern,
 * zusammen deutlich unter einem Cent). Gibt keine Firmendaten aus, nur Dienst- und Modellnamen.
 * Ausführen: GcpPruefen.gs → gcpPruefen
 */
var GCP_MODELLE_ = [
  'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro',
  'gemini-3-flash-preview', 'gemini-3-pro-preview', 'gemini-3.1-flash-lite', 'gemini-3.1-pro-preview',
  'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.7-flash', 'gemini-3.8-flash',
  'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon'
];
var GCP_EMBEDDINGS_ = ['text-multilingual-embedding-002', 'text-embedding-005', 'gemini-embedding-001', 'gemini-embedding-2'];

function gcpPruefen() {
  var s = buildContainer().settings, p = s.vertexProjectId, out = [];
  if (!p) throw new ConfigError('VERTEX_PROJECT_ID fehlt.');
  var code = function (exc) { var m = /HTTP (\d{3})/.exec(String(exc && exc.message || exc)); return m ? m[1] : 'Fehler'; };

  // 1. Freigeschaltete Dienste (Service Usage, nur lesen)
  out.push('Freigeschaltete Dienste im Projekt:');
  try {
    var token = '', names = [];
    do {
      var data = requestJson('GET', 'https://serviceusage.googleapis.com/v1/projects/' + p + '/services', { headers: vertexHeaders(p),
        params: token ? { filter: 'state:ENABLED', pageSize: 200, pageToken: token } : { filter: 'state:ENABLED', pageSize: 200 } });
      (data.services || []).forEach(function (x) { names.push(x.config && x.config.title ? x.config.title + ' (' + x.config.name + ')' : x.name); });
      token = data.nextPageToken || '';
    } while (token);
    names.sort().forEach(function (n) { out.push('  ' + n); });
    if (!names.length) out.push('  keine gefunden');
  } catch (exc) { out.push('  nicht lesbar (HTTP ' + code(exc) + '), dann fehlt das Recht „Service Usage Viewer“'); }

  // 2. Gemini-Modelle: je eine winzige Anfrage
  out.push('', 'Gemini-Modelle (ja = antwortet in diesem Projekt):');
  GCP_MODELLE_.forEach(function (m) {
    var t0 = Date.now();
    try {
      requestJson('POST', 'https://aiplatform.googleapis.com/v1/projects/' + p + '/locations/global/publishers/google/models/' + m + ':generateContent', {
        headers: vertexHeaders(p), error: LlmUnavailable,
        json: { contents: [{ role: 'user', parts: [{ text: 'Antworte nur mit OK.' }] }], generationConfig: { maxOutputTokens: 20 } } });
      out.push('  ja    ' + m + ' (' + (Date.now() - t0) + ' ms)');
    } catch (exc) { out.push('  nein  ' + m + ' (HTTP ' + code(exc) + ')'); }
  });

  // 3. Einbettungsmodelle
  out.push('', 'Einbettungsmodelle:');
  GCP_EMBEDDINGS_.forEach(function (m) {
    try {
      requestJson('POST', vertexModelUrl(p, s.vertexLocation || 'global', m, 'predict'), {
        headers: vertexHeaders(p), error: LlmUnavailable, json: { instances: [{ content: 'Test' }] } });
      out.push('  ja    ' + m);
    } catch (exc) { out.push('  nein  ' + m + ' (HTTP ' + code(exc) + ')'); }
  });
  out.push('', 'Hinweis: Modellnamen der neuesten Reihen sind geraten; „nein“ mit HTTP 404 heißt oft nur anderer Name.');
  var text = out.join('\n');
  Logger.log(text);
  return text;
}
