// Prüfstand-Vermittler (dev/vermittler/PruefstandVermittler.gs): nur erlaubte Vertex-Aufrufe, eigenes Projekt, Schlüssel, Tageslimit.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function load(props, fetchImpl) {
  const store = Object.assign({}, props), calls = [];
  const ctx = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k in store ? store[k] : null), setProperty: (k, v) => { store[k] = String(v); } }) },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    Utilities: { formatDate: () => '2026-12-11', getUuid: () => 'aaaa-bbbb' },
    Session: { getScriptTimeZone: () => 'Europe/Berlin' },
    ScriptApp: { getOAuthToken: () => 'tok' },
    UrlFetchApp: { fetch: (url, opt) => { calls.push({ url, opt }); return fetchImpl ? fetchImpl(url, opt) : { getResponseCode: () => 200, getContentText: () => '{"candidates":[]}' }; } },
    ContentService: {}, Logger: { log: () => {} }, JSON,
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'vermittler', 'PruefstandVermittler.gs'), 'utf8'), ctx);
  return { ctx, store, calls };
}
const URL_OK = 'https://aiplatform.googleapis.com/v1/projects/pruefstand/locations/global/publishers/google/models/gemini-2.5-flash:generateContent';
const req = (o) => JSON.stringify(Object.assign({ schluessel: 'geheim', url: URL_OK, body: '{"contents":[]}' }, o));

module.exports = function (test) {
  test('Vermittler: reicht erlaubten Aufruf mit eigenem Projekt und Token weiter, Vertex-Code kommt durch', () => {
    const v = load({ PRUEFSTAND_SCHLUESSEL: 'geheim', VERTEX_PROJECT_ID: 'mein-projekt' }, () => ({ getResponseCode: () => 429, getContentText: () => 'voll' }));
    const r = v.ctx.pvBearbeiten_(req({}));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(r)), { ok: true, code: 429, text: 'voll' });
    assert.strictEqual(v.calls.length, 1);
    assert.ok(v.calls[0].url.includes('/projects/mein-projekt/locations/global/'), v.calls[0].url);
    assert.strictEqual(v.calls[0].opt.headers.Authorization, 'Bearer tok');
    assert.strictEqual(v.calls[0].opt.payload, '{"contents":[]}');
  });
  test('Vermittler: falscher Schlüssel, fremde Adresse, fremdes Modell, kaputtes JSON → abgelehnt ohne Abruf', () => {
    const v = load({ PRUEFSTAND_SCHLUESSEL: 'geheim', VERTEX_PROJECT_ID: 'p' });
    assert.strictEqual(v.ctx.pvBearbeiten_(req({ schluessel: 'falsch!' })).code, 401);
    assert.strictEqual(v.ctx.pvBearbeiten_(req({ url: 'https://evil.example/v1/projects/x/locations/global/publishers/google/models/gemini-2.5-flash:generateContent' })).code, 400);
    assert.strictEqual(v.ctx.pvBearbeiten_(req({ url: URL_OK.replace(':generateContent', ':streamGenerateContent') })).code, 400);
    assert.strictEqual(v.ctx.pvBearbeiten_(req({ url: URL_OK.replace('gemini-2.5-flash', 'gemini-3.1-pro-preview') })).code, 400);
    assert.strictEqual(v.ctx.pvBearbeiten_('kein json').code, 400);
    assert.strictEqual(v.ctx.pvBearbeiten_(req({ body: { contents: [] } })).code, 400);
    assert.strictEqual(v.calls.length, 0);
  });
  test('Vermittler: ohne Einrichtung 500, Tageslimit 429, Einbettung (predict, Region) erlaubt', () => {
    assert.strictEqual(load({}).ctx.pvBearbeiten_(req({})).code, 500);
    const v = load({ PRUEFSTAND_SCHLUESSEL: 'geheim', VERTEX_PROJECT_ID: 'p', PRUEFSTAND_ZAEHLER: '2026-12-11|12000' });
    assert.strictEqual(v.ctx.pvBearbeiten_(req({})).code, 429);
    v.store.PRUEFSTAND_ZAEHLER = '2026-12-10|12000'; // neuer Tag
    const emb = 'https://europe-west3-aiplatform.googleapis.com/v1/projects/x/locations/europe-west3/publishers/google/models/gemini-embedding-001:predict';
    assert.strictEqual(v.ctx.pvBearbeiten_(req({ url: emb })).code, 200);
    assert.strictEqual(v.store.PRUEFSTAND_ZAEHLER, '2026-12-11|1');
    assert.ok(v.calls[0].url.startsWith('https://europe-west3-aiplatform.googleapis.com/v1/projects/p/locations/europe-west3/'));
  });
};

// Prüfstand mit anderem Sprachmodell (OpenAI-kompatibel): Übersetzung hin und zurück
module.exports.chat = function (test) {
  const { geminiZuChat, chatZuGemini } = require('./pruefstand');
  test('Prüfstand: Gemini-Anfrage → Chat (Rollen, System, JSON-Modus, Temperatur) und Chat-Antwort → Gemini', () => {
    const g = JSON.stringify({ systemInstruction: { parts: [{ text: 'S' }] }, contents: [{ role: 'user', parts: [{ text: 'a' }, { text: 'b' }] }, { role: 'model', parts: [{ text: 'c' }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 0 }, maxOutputTokens: 900 } });
    assert.deepStrictEqual(geminiZuChat(g, 'm'), { model: 'm', messages: [{ role: 'system', content: 'S' }, { role: 'user', content: 'ab' }, { role: 'assistant', content: 'c' }],
      temperature: 0, max_tokens: 900, response_format: { type: 'json_object' } });
    assert.strictEqual(geminiZuChat(JSON.stringify({ contents: [] }), 'm').response_format, undefined);
    const back = JSON.parse(chatZuGemini(JSON.stringify({ choices: [{ message: { content: '{"x":1}' }, finish_reason: 'length' }], usage: { prompt_tokens: 5, completion_tokens: 2 } })));
    assert.strictEqual(back.candidates[0].content.parts[0].text, '{"x":1}');
    assert.strictEqual(back.candidates[0].finishReason, 'MAX_TOKENS');
    assert.deepStrictEqual(back.usageMetadata, { promptTokenCount: 5, candidatesTokenCount: 2 });
    assert.throws(() => chatZuGemini('kaputt'));
  });
};
