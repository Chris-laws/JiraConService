#!/usr/bin/env node
// Prüfstand: die echte Pipeline der App (Suche, Zerlegen, Urteil, Nachprüfung, Duplikat-Prüfung) in Node gegen eine
// erfundene Jira-Welt, mit echtem Gemini über die Gemini API (Schlüssel GEMINI_API_KEY). Ein Lauf dauert Minuten statt
// einer Stunde: Fälle laufen in mehreren Prozessen gleichzeitig, jede Gemini-Antwort wird auf Platte gemerkt (Temperatur 0),
// ein zweiter Lauf ruft Gemini nur für Aufrufe, die sich geändert haben. Mehrere Schlüssel: GEMINI_API_KEYS=a,b,c.
//
//   node dev/pruefstand.js --welt <datei.json>[,<datei2.json>] [--jobs 6] [--nur L-01,F-03] [--aus <ordner>] [--ohne-cache]
//
// Welt: {tickets: [{key, summary, description, status, resolution, stream, labels, land, created, links}],
//        cases: [{id, art, wish, truth, gold, hide, note}]}. Die Welt gehört nicht ins Repo.
// Modelle: wie in der App (Script Properties); PRUEFSTAND_MODELLE='{"app-modell":"api-modell"}' ersetzt Namen,
// die die Gemini API nicht kennt; PRUEFSTAND_EMB = Einbettungsmodell der Gemini API (Standard gemini-embedding-001).
// Sprachmodell statt Gemini: CLAUDE_PRUEFSTAND_KEY → Claude (PRUEFSTAND_CLAUDE_MODELL, Standard claude-sonnet-4-6);
// sonst PRUEFSTAND_LLM_KEY/MISTRAL_API_KEY → OpenAI-kompatibel. Einbettungen bleiben Gemini (Index liegt im Zwischenspeicher).
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync, spawn } = require('child_process');
const { createRuntime } = require('./runtime');

const API = 'https://generativelanguage.googleapis.com/v1beta/models/';
const PORTAL = 'https://api.example.test/confluence/v1';
const FOLDER = 'pruefstand-ordner';

function args(argv) {
  const o = { jobs: 6 };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i], v = argv[i + 1];
    if (a === '--welt') { o.welt = v; i++; } else if (a === '--jobs') { o.jobs = +v; i++; } else if (a === '--nur') { o.nur = v.split(','); i++; }
    else if (a === '--aus') { o.aus = v; i++; } else if (a === '--ohne-cache') o.noCache = true; else if (a === '--teil') { o.teil = v; i++; }
    else if (a === '--ohne-ov') o.noOv = true;
  }
  if (!o.welt) throw new Error('--welt <datei.json> fehlt');
  o.aus = o.aus || path.join(path.dirname(o.welt.split(',')[0]), 'laeufe');
  o.cache = path.join(path.dirname(o.welt.split(',')[0]), 'cache');
  return o;
}

function loadWorld(spec) {
  const w = { tickets: [], cases: [] };
  spec.split(',').forEach((f) => { const d = JSON.parse(fs.readFileSync(f, 'utf8')); w.tickets.push(...d.tickets); w.cases.push(...d.cases); });
  return w;
}

// ---------- Gemini API, synchron (die App ist synchron) ----------

let HDR = null, KEY_NO = 0;
function headerFile() {
  if (HDR) return HDR;
  // mehrere Schlüssel (GEMINI_API_KEYS, mit Komma): jeder Teilprozess nimmt einen anderen (Kontingent je Schlüssel)
  const keys = String(process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY || '').split(',').map((k) => k.trim()).filter(Boolean);
  if (!keys.length) throw new Error('GEMINI_API_KEY (oder GEMINI_API_KEYS) ist nicht gesetzt (Umgebungsvariable der Cloud-Umgebung)');
  const key = keys[KEY_NO % keys.length];
  HDR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ps-')), 'h');
  fs.writeFileSync(HDR, 'x-goog-api-key: ' + key + '\nContent-Type: application/json\n', { mode: 0o600 });
  return HDR;
}
const STATS = { calls: 0, cached: 0, retries: 0, inTok: 0, outTok: 0 };
function post(url, body, cacheDir) {
  const id = crypto.createHash('sha256').update(url + '\n' + body).digest('hex'), file = cacheDir && path.join(cacheDir, id.slice(0, 2), id + '.json');
  if (file && fs.existsSync(file)) { STATS.cached += 1; return JSON.parse(fs.readFileSync(file, 'utf8')); }
  let r;
  for (let n = 0; n < 6; n++) {
    let out;
    try {
      out = execFileSync('curl', ['-sS', '--max-time', '180', '-H', '@' + headerFile(), '--data-binary', '@-', '-w', '\n%{http_code}', url], { input: body, maxBuffer: 64 << 20 }).toString();
    } catch (e) { out = '\n599'; }
    const cut = out.lastIndexOf('\n');
    r = { code: +out.slice(cut + 1) || 599, text: out.slice(0, cut) };
    if (r.code !== 429 && r.code < 500) break;
    if (r.code === 429 && /PerDay/.test(r.text)) break; // Tageskontingent: Warten hilft erst morgen
    STATS.retries += 1;
    execFileSync('sleep', [String(Math.min(60, 4 * Math.pow(2, n)))]);
  }
  STATS.calls += 1;
  if (r.code === 200 && file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(r)); }
  return r;
}

/**
 * Vertex-Aufruf der App unverändert an den Prüfstand-Vermittler (dev/vermittler/PruefstandVermittler.gs) schicken.
 * Antwort des Vermittlers: {ok, code, text}; der Vertex-Code wird durchgereicht, damit die App ihre Fehlerwege wie in QAS nimmt.
 */
function viaVermittler(url, req, cacheDir) {
  const key = process.env.PRUEFSTAND_VERMITTLER_SCHLUESSEL;
  if (!key) throw new Error('PRUEFSTAND_VERMITTLER_SCHLUESSEL fehlt (Schlüssel aus pruefstandVermittlerEinrichten)');
  const body = JSON.stringify({ schluessel: key, url, body: req.payload });
  // Cache-Schlüssel ohne Geheimnis: Adresse + Anfrage der App
  const id = crypto.createHash('sha256').update('vm\n' + url + '\n' + req.payload).digest('hex'), file = cacheDir && path.join(cacheDir, id.slice(0, 2), id + '.json');
  if (file && fs.existsSync(file)) { STATS.cached += 1; return JSON.parse(fs.readFileSync(file, 'utf8')); }
  let r;
  for (let n = 0; n < 6; n++) {
    let out;
    try {
      // -L: Apps Script leitet die Antwort auf script.googleusercontent.com um (dann GET, so gewollt)
      out = execFileSync('curl', ['-sS', '-L', '--max-time', '240', '-H', 'Content-Type: application/json', '--data-binary', '@-', '-w', '\n%{http_code}', process.env.PRUEFSTAND_VERMITTLER],
        { input: body, maxBuffer: 64 << 20 }).toString();
    } catch (e) { out = '\n599'; }
    const cut = out.lastIndexOf('\n'), http = +out.slice(cut + 1) || 599;
    let v = null;
    try { v = JSON.parse(out.slice(0, cut)); } catch (e) { /* HTML-Fehlerseite o. ä. */ }
    r = v && typeof v.code === 'number' ? { code: v.code, text: String(v.text || '') } : { code: http === 200 ? 502 : http, text: out.slice(0, Math.min(cut, 300)) };
    if (r.code === 401 || (r.code === 400 && !(v && v.ok))) throw new Error('Vermittler lehnt ab: HTTP ' + r.code + ' ' + r.text.slice(0, 200));
    if (r.code !== 429 && r.code < 500) break;
    if (r.code === 429 && /PerDay/.test(r.text)) break; // Tageskontingent: Warten hilft erst morgen
    STATS.retries += 1;
    execFileSync('sleep', [String(Math.min(60, 4 * Math.pow(2, n)))]);
  }
  STATS.calls += 1;
  if (r.code === 200) {
    try { const u = JSON.parse(r.text).usageMetadata || {}; STATS.inTok += u.promptTokenCount || 0; STATS.outTok += u.candidatesTokenCount || 0; } catch (e) { /* egal */ }
    if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(r)); }
  }
  return r;
}

/**
 * Anderes Sprachmodell über eine OpenAI-kompatible Chat-Schnittstelle (Mistral, Groq, Cerebras, NVIDIA, OpenRouter).
 * Umgebung: MISTRAL_API_KEY (dann Mistral mit mistral-medium-latest) oder PRUEFSTAND_LLM_URL + PRUEFSTAND_LLM_KEY + PRUEFSTAND_LLM_MODELL.
 * Der Schlüssel darf auch in der Datei PRUEFSTAND_LLM_KEY_DATEI stehen (außerhalb des Repos).
 */
function llmAnbieter() {
  const env = process.env;
  let key = env.PRUEFSTAND_LLM_KEY || env.MISTRAL_API_KEY || '';
  if (!key && env.PRUEFSTAND_LLM_KEY_DATEI && fs.existsSync(env.PRUEFSTAND_LLM_KEY_DATEI)) key = fs.readFileSync(env.PRUEFSTAND_LLM_KEY_DATEI, 'utf8').trim();
  if (!key) return null;
  return { key, url: env.PRUEFSTAND_LLM_URL || 'https://api.mistral.ai/v1/chat/completions', model: env.PRUEFSTAND_LLM_MODELL || 'mistral-medium-latest' };
}

/** Gemini-Anfrage der App → Chat-Anfrage (reine Funktion, getestet). */
function geminiZuChat(payload, model) {
  const g = JSON.parse(payload), cfg = g.generationConfig || {}, text = (c) => (c.parts || []).map((p) => p.text || '').join('');
  const messages = [];
  if (g.systemInstruction) messages.push({ role: 'system', content: text(g.systemInstruction) });
  (g.contents || []).forEach((c) => messages.push({ role: c.role === 'model' ? 'assistant' : 'user', content: text(c) }));
  const out = { model, messages, temperature: typeof cfg.temperature === 'number' ? cfg.temperature : 0.2 };
  if (cfg.maxOutputTokens) out.max_tokens = cfg.maxOutputTokens;
  if (cfg.responseMimeType === 'application/json') out.response_format = { type: 'json_object' };
  return out;
}

/** Chat-Antwort → Gemini-Antwort, damit die App sie wie von Vertex liest (reine Funktion, getestet). */
function chatZuGemini(text) {
  const d = JSON.parse(text), ch = (d.choices || [])[0] || {}, u = d.usage || {};
  const fin = { stop: 'STOP', length: 'MAX_TOKENS', content_filter: 'SAFETY' }[ch.finish_reason] || 'STOP';
  return JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: String((ch.message && ch.message.content) || '') }] }, finishReason: fin }],
    usageMetadata: { promptTokenCount: u.prompt_tokens || 0, candidatesTokenCount: u.completion_tokens || 0 } });
}

let LLM_HDR = null;
function viaChat(req, cacheDir) {
  const a = llmAnbieter(), body = JSON.stringify(geminiZuChat(req.payload, a.model));
  const id = crypto.createHash('sha256').update(a.url + '\n' + body).digest('hex'), file = cacheDir && path.join(cacheDir, id.slice(0, 2), id + '.json');
  if (file && fs.existsSync(file)) { STATS.cached += 1; return JSON.parse(fs.readFileSync(file, 'utf8')); }
  if (!LLM_HDR) {
    LLM_HDR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ps-')), 'h');
    fs.writeFileSync(LLM_HDR, 'Authorization: Bearer ' + a.key + '\nContent-Type: application/json\n', { mode: 0o600 });
  }
  let r;
  for (let n = 0; n < 8; n++) {
    let out;
    try {
      out = execFileSync('curl', ['-sS', '--max-time', '240', '-H', '@' + LLM_HDR, '--data-binary', '@-', '-w', '\n%{http_code}', a.url], { input: body, maxBuffer: 64 << 20 }).toString();
    } catch (e) { out = '\n599'; }
    const cut = out.lastIndexOf('\n');
    r = { code: +out.slice(cut + 1) || 599, text: out.slice(0, cut) };
    if (r.code !== 429 && r.code < 500) break;
    STATS.retries += 1;
    execFileSync('sleep', [String(Math.min(60, 2 * Math.pow(2, n)) + Math.random() * 2)]);
  }
  STATS.calls += 1;
  if (r.code !== 200) {
    process.stderr.write('Sprachmodell HTTP ' + r.code + ': ' + r.text.slice(0, 200) + '\n');
    // Schlüssel ohne Zugang (401/402/403): jeder weitere Aufruf scheitert gleich, ein Lauf wäre nur „Urteil ohne KI“.
    if (r.code === 401 || r.code === 402 || r.code === 403) { process.stderr.write('Abbruch: Sprachmodell-Schlüssel hat keinen Zugang (HTTP ' + r.code + ').\n'); process.exit(3); }
    return r;
  }
  try { r = { code: 200, text: chatZuGemini(r.text) }; } catch (e) { return { code: 502, text: 'Antwort nicht lesbar' }; }
  try { const u = JSON.parse(r.text).usageMetadata; STATS.inTok += u.promptTokenCount; STATS.outTok += u.candidatesTokenCount; } catch (e) { /* egal */ }
  if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(r)); }
  return r;
}

/** Claude über die Messages API (Schlüssel CLAUDE_PRUEFSTAND_KEY; nicht ANTHROPIC_API_KEY, den würde Claude Code selbst nehmen).
 *  Modell PRUEFSTAND_CLAUDE_MODELL, Standard claude-sonnet-4-6 (ähnlich stark wie die Flash-Modelle der App). Ohne Denken, Temperatur wie die App. */
function claudeAnbieter() {
  const key = process.env.CLAUDE_PRUEFSTAND_KEY || '';
  return key ? { key, url: 'https://api.anthropic.com/v1/messages', model: process.env.PRUEFSTAND_CLAUDE_MODELL || 'claude-sonnet-4-6' } : null;
}

const JSON_HINWEIS = 'Antworte ausschließlich mit einem gültigen JSON-Objekt, ohne Markdown-Zaun und ohne Text davor oder danach.';

/** Gemini-Anfrage der App → Claude-Messages-Anfrage (reine Funktion, getestet). */
function geminiZuClaude(payload, model) {
  const g = JSON.parse(payload), cfg = g.generationConfig || {}, text = (c) => (c.parts || []).map((p) => p.text || '').join('');
  const messages = [];
  (g.contents || []).forEach((c) => {
    const t = text(c), role = c.role === 'model' ? 'assistant' : 'user';
    if (!t) return; // Claude lehnt leere Nachrichten ab
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content += '\n\n' + t; else messages.push({ role, content: t });
  });
  const sys = [g.systemInstruction ? text(g.systemInstruction) : '', cfg.responseMimeType === 'application/json' ? JSON_HINWEIS : ''].filter(Boolean).join('\n\n');
  const out = { model, max_tokens: cfg.maxOutputTokens || 8192, temperature: typeof cfg.temperature === 'number' ? cfg.temperature : 0.2, messages };
  if (sys) out.system = sys;
  return out;
}

/** Wie der JSON-Modus von Gemini: nur das JSON-Objekt. Claude setzt manchmal einen Markdown-Zaun oder Text davor/danach.
 *  Unverändert, wenn kein gültiges Objekt zu finden ist (reine Funktion, getestet). */
function jsonKern(t) {
  t = String(t || '').trim();
  const ok = (x) => { try { JSON.parse(x); return true; } catch (e) { return false; } };
  if (ok(t)) return t;
  const zaun = /```[a-zA-Z]*\s*\n([\s\S]*?)\n?```/.exec(t);
  if (zaun && ok(zaun[1].trim())) return zaun[1].trim();
  // erstes vollständiges Objekt ab der ersten „{“ (Klammern außerhalb von Zeichenketten zählen)
  const a = t.indexOf('{');
  if (a >= 0) {
    let d = 0, str = false, esc = false;
    for (let i = a; i < t.length; i++) {
      const ch = t[i];
      if (str) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') str = false; continue; }
      if (ch === '"') str = true; else if (ch === '{') d += 1; else if (ch === '}' && --d === 0) { const x = t.slice(a, i + 1); if (ok(x)) return x; break; }
    }
  }
  return t;
}

/** Gespeicherte Antwort (vor dem JSON-Kern gemerkt) wie eine neue aufbereiten. */
function kernGemerkt(r) {
  try { const g = JSON.parse(r.text), p = g.candidates[0].content.parts[0]; const k = jsonKern(p.text); if (k !== p.text) { p.text = k; return { code: r.code, text: JSON.stringify(g) }; } } catch (e) { /* unverändert */ }
  return r;
}

/** Claude-Antwort → Gemini-Antwort, damit die App sie wie von Vertex liest (reine Funktion, getestet). */
function claudeZuGemini(text) {
  const d = JSON.parse(text), u = d.usage || {};
  let t = (d.content || []).filter((b) => b.type === 'text').map((b) => b.text || '').join('').trim();
  t = jsonKern(t);
  const fin = { end_turn: 'STOP', stop_sequence: 'STOP', max_tokens: 'MAX_TOKENS', refusal: 'SAFETY' }[d.stop_reason] || 'STOP';
  return JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: t }] }, finishReason: fin }],
    usageMetadata: { promptTokenCount: u.input_tokens || 0, candidatesTokenCount: u.output_tokens || 0 } });
}

let CLAUDE_HDR = null;
function viaClaude(req, cacheDir) {
  const a = claudeAnbieter(), body = JSON.stringify(geminiZuClaude(req.payload, a.model));
  const id = crypto.createHash('sha256').update(a.url + '\n' + body).digest('hex'), file = cacheDir && path.join(cacheDir, id.slice(0, 2), id + '.json');
  if (file && fs.existsSync(file)) { STATS.cached += 1; return kernGemerkt(JSON.parse(fs.readFileSync(file, 'utf8'))); }
  if (!CLAUDE_HDR) {
    CLAUDE_HDR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ps-')), 'h');
    fs.writeFileSync(CLAUDE_HDR, 'x-api-key: ' + a.key + '\nanthropic-version: 2023-06-01\nContent-Type: application/json\n', { mode: 0o600 });
  }
  let r;
  for (let n = 0; n < 8; n++) {
    let out;
    try {
      out = execFileSync('curl', ['-sS', '--max-time', '300', '-H', '@' + CLAUDE_HDR, '--data-binary', '@-', '-w', '\n%{http_code}', a.url], { input: body, maxBuffer: 64 << 20 }).toString();
    } catch (e) { out = '\n599'; }
    const cut = out.lastIndexOf('\n');
    r = { code: +out.slice(cut + 1) || 599, text: out.slice(0, cut) };
    if (r.code !== 429 && r.code !== 529 && r.code < 500) break;
    STATS.retries += 1;
    execFileSync('sleep', [String(Math.min(60, 2 * Math.pow(2, n)) + Math.random() * 2)]);
  }
  STATS.calls += 1;
  if (r.code !== 200) {
    process.stderr.write('Claude HTTP ' + r.code + ': ' + r.text.slice(0, 300) + '\n');
    // Schlüssel ungültig, ohne Guthaben oder ohne Rechte: jeder weitere Aufruf scheitert gleich.
    if (r.code === 401 || r.code === 402 || r.code === 403 || (r.code === 400 && /credit balance/i.test(r.text))) { process.stderr.write('Abbruch: Claude-Schlüssel ohne Zugang oder Guthaben (HTTP ' + r.code + ').\n'); process.exit(3); }
    return r;
  }
  try { r = { code: 200, text: claudeZuGemini(r.text) }; } catch (e) { return { code: 502, text: 'Antwort nicht lesbar' }; }
  try { const u = JSON.parse(r.text).usageMetadata; STATS.inTok += u.promptTokenCount; STATS.outTok += u.candidatesTokenCount; } catch (e) { /* egal */ }
  if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(r)); }
  return r;
}

/** Vertex-Aufrufe der App in Aufrufe der Gemini API übersetzen. */
function vertex(url, req, cacheDir) {
  if (process.env.PRUEFSTAND_ATTRAPPE) return attrappe(url, req); // nur zum Prüfen des Prüfstands ohne Schlüssel
  if (process.env.PRUEFSTAND_VERMITTLER) return viaVermittler(url, req, cacheDir); // Vertex wie in QAS, über die Apps-Script-Web-App
  const map = JSON.parse(process.env.PRUEFSTAND_MODELLE || '{}');
  let m = /models\/([^:/]+):generateContent$/.exec(url);
  if (m && claudeAnbieter()) return viaClaude(req, cacheDir); // Claude (Messages API), Einbettungen bleiben Gemini
  if (m && llmAnbieter()) return viaChat(req, cacheDir); // anderes Sprachmodell (OpenAI-kompatibel), Einbettungen bleiben Gemini
  if (m) {
    const model = map[m[1]] || m[1];
    const r = post(API + model + ':generateContent', req.payload, cacheDir);
    if (r.code === 200) { try { const u = JSON.parse(r.text).usageMetadata || {}; STATS.inTok += u.promptTokenCount || 0; STATS.outTok += u.candidatesTokenCount || 0; } catch (e) { /* egal */ } }
    return r;
  }
  m = /models\/([^:/]+):predict$/.exec(url);
  if (m) {
    const body = JSON.parse(req.payload), model = process.env.PRUEFSTAND_EMB || 'gemini-embedding-001';
    const dims = body.parameters && body.parameters.outputDimensionality;
    if (model === 'lokal') return embLokal(body, dims, cacheDir); // ohne Google-Tageskontingent (dev/emb_lokal.py)
    const task = { RETRIEVAL_QUERY: 'RETRIEVAL_QUERY', RETRIEVAL_DOCUMENT: 'RETRIEVAL_DOCUMENT' };
    const out = [];
    for (let i = 0; i < body.instances.length; i += 100) {
      const reqs = body.instances.slice(i, i + 100).map((x) => Object.assign({ model: 'models/' + model, content: { parts: [{ text: x.content }] } },
        task[x.task_type] ? { taskType: x.task_type } : {}, dims ? { outputDimensionality: dims } : {}));
      const r = post(API + model + ':batchEmbedContents', JSON.stringify({ requests: reqs }), cacheDir);
      if (r.code !== 200) return r;
      JSON.parse(r.text).embeddings.forEach((e) => out.push({ embeddings: { values: e.values } }));
    }
    return { code: 200, text: JSON.stringify({ predictions: out }) };
  }
  if (url.startsWith('https://discoveryengine.googleapis.com/')) return { code: 403, text: '{"error":{"status":"PERMISSION_DENIED"}}' }; // wie im Projekt
  return { code: 404, text: '{"error":{"message":"im Prüfstand nicht nachgebildet"}}' };
}

/** Einbettungen über den lokalen Dienst dev/emb_lokal.py (PRUEFSTAND_EMB=lokal, Port PRUEFSTAND_EMB_PORT, Standard 8765).
 *  Gruppiert nach Aufgabentyp, gemerkt wie die übrigen Antworten. */
function embLokal(body, dims, cacheDir) {
  const port = process.env.PRUEFSTAND_EMB_PORT || '8765', out = new Array(body.instances.length);
  const groups = {};
  body.instances.forEach((x, i) => { (groups[x.task_type || ''] = groups[x.task_type || ''] || []).push(i); });
  for (const task of Object.keys(groups)) {
    const idx = groups[task], payload = JSON.stringify({ texts: idx.map((i) => body.instances[i].content), task, dims: dims || 0 });
    const id = crypto.createHash('sha256').update('lokal-e5\n' + payload).digest('hex'), file = cacheDir && path.join(cacheDir, id.slice(0, 2), id + '.json');
    let vecs;
    if (file && fs.existsSync(file)) { STATS.cached += 1; vecs = JSON.parse(fs.readFileSync(file, 'utf8')); } else {
      let txt;
      try { txt = execFileSync('curl', ['-sS', '--max-time', '600', '-H', 'Content-Type: application/json', '--data-binary', '@-', 'http://127.0.0.1:' + port + '/'], { input: payload, maxBuffer: 256 << 20 }).toString(); } catch (e) {
        return { code: 503, text: '{"error":{"message":"lokaler Einbettungsdienst nicht erreichbar (python3 -I dev/emb_lokal.py)"}}' };
      }
      vecs = JSON.parse(txt).vectors;
      if (file) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(vecs)); }
    }
    idx.forEach((i, k) => { out[i] = { embeddings: { values: vecs[k] } }; });
  }
  return { code: 200, text: JSON.stringify({ predictions: out }) };
}

/** Nachbildung aus der Testwelt (dev/ovworld.js): prüft nur, dass der Prüfstand läuft, nicht die Qualität. */
function attrappe(url, req) {
  const ow = require('./ovworld');
  if (/:predict$/.test(url)) return { code: 200, text: JSON.stringify({ predictions: JSON.parse(req.payload).instances.map((x) => ({ embeddings: { values: ow.embed(x.content) } })) }) };
  if (/:generateContent$/.test(url)) {
    const r = ow.gemini(JSON.parse(req.payload).contents[0].parts[0].text, '');
    STATS.calls += 1;
    return { code: 200, text: JSON.stringify({ candidates: [{ content: { parts: [{ text: typeof r === 'string' ? r : JSON.stringify(r) }] } }], usageMetadata: {} }) };
  }
  return { code: 403, text: '{}' };
}

// ---------- Welt als Jira ----------

function issue(t) {
  return { key: t.key, fields: {
    summary: t.summary, description: t.description, status: { name: t.status || 'New Requirement' }, resolution: t.resolution ? { name: t.resolution } : null,
    reporter: { emailAddress: 'a@example.test' }, updated: t.created || '2025-06-01T10:00:00.000+0100', created: t.created || '2025-06-01T10:00:00.000+0100',
    resolutiondate: null, labels: t.labels || [], components: t.stream ? [{ name: t.stream }] : [], issuetype: { name: 'Story' },
    issuelinks: (t.links || []).map((l) => ({ type: l.type === 'Duplicate' ? { name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' } : { name: 'Relates', inward: 'relates to', outward: 'relates to' },
      [l.in ? 'inwardIssue' : 'outwardIssue']: { key: l.key } })) } };
}

function runtime(world, o) {
  const cacheDir = o.noCache ? null : o.cache;
  const fetch = (url, req) => {
    if (/jira\.example\.test|api\.example\.test/.test(url) && String((req && req.method) || 'get').toLowerCase() !== 'get') throw new Error('Prüfstand: nur lesend');
    if (url.indexOf('/rest/api/2/search') >= 0) {
      const start = +((/startAt=(\d+)/.exec(url) || [])[1] || 0);
      return { code: 200, text: JSON.stringify({ total: world.tickets.length, issues: start ? [] : world.tickets.map(issue) }) };
    }
    if (url.startsWith(PORTAL + '/content')) return { code: 200, text: JSON.stringify({ results: [], _links: {} }) };
    if (/googleapis\.com\//.test(url)) return vertex(url, req, cacheDir);
    return { code: 404, text: '{}' };
  };
  const drive = { [FOLDER]: [] };
  const props = {
    DATA_SOURCE: 'live', JIRA_URL: 'https://jira.example.test', JIRA_PAT: 'pat-j', JIRA_JQL: 'project = ADF ORDER BY updated DESC', JIRA_ADFCR_JQL: '',
    CONFLUENCE_URL: 'https://wiki.example.test', CONFLUENCE_PAT: 'pat-c', CONFLUENCE_SPACES: 'KB', CONFLUENCE_API_BASE: PORTAL,
    CONFLUENCE_API_KEY_HEADER: 'x-apikey', CONFLUENCE_API_KEY: 'k', STORE_FOLDER_ID: FOLDER, USER_ROLES: '{"a@example.test": "Admin"}',
    VERTEX_PROJECT_ID: 'pruefstand', VERTEX_LOCATION: 'global',
  };
  const rt = createRuntime({ scriptProperties: props, fetch, email: 'a@example.test', drive });
  rt.abgleichEinrichten();
  const c = rt.buildContainer();
  rt.measureNoLimit_(c);
  if (!o.noOv) {
    // Suchweg wie in QAS: Fusion mit Gemini-Reranker und Listenstufe (Kurztest 09.12.2026)
    const q = rt.OVR_QUICK_, cfg = { w: { lex: 1, vec: 1, card: 0.5, lexW: 2, vecW: 2, vecP: 0.5 }, k: 10, depth: 60, pool: 0, fin: 'g', wr: 1, lm: q.lm, ln: q.ln, lb: q.lb };
    c.store.write_('reqalign-ov-active.json', { v: 1, cfg, name: rt.ovCfgName_(cfg), at: '2026-12-09T15:00:00Z', run: 'pruefstand', prev: null });
    c.store.save();
    rt.CacheService.getScriptCache().remove('ov:active');
  }
  return { rt, c: rt.buildContainer() };
}

// ---------- ein Fall ----------

function runCase(env, cs) {
  const { rt } = env, c = env.c, t0 = Date.now();
  rt.measureNoLimit_(c);
  // Gleiche Prompt-Nonces je Fall und Lauf: sonst ändert sich jede Anfrage und der Zwischenspeicher greift nie
  let uu = 0;
  rt.Utilities.getUuid = () => { const h = crypto.createHash('sha256').update(cs.id + '#' + (uu++)).digest('hex'); return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20, 32); };
  let out;
  try { out = rt.ragAnalyse_(c, cs.wish, 'pruefen', { exclude: (cs.hide || []).map((k) => 'jira:' + k) }); } catch (e) {
    return { id: cs.id, art: cs.art, truth: cs.truth, error: String(e && e.message || e).slice(0, 300) };
  }
  const p = out.points || {}, ov = p.overall || {}, via = ov.via || {};
  // ganze Antwort (Abdeckungsmatrix) bewerten wie Pruefstand.gs → psJudge_ auf QAS
  const ART = { 'v-dup': rt.PS_ART_.vdup, 'v-plus': rt.PS_ART_.vplus, 'v-verwandt': rt.PS_ART_.vrel, 'v-irre': rt.PS_ART_.vfar };
  const m = p.matrix || null, keep = {};
  const judge = m && p.method === 'gemini' ? rt.psJudge_(c, { art: ART[cs.art] || cs.art, truth: cs.truth, ticket: (cs.gold || []).join(','), wish: cs.wish }, m, keep) : '';
  return {
    cell: rt.psMatrixCell_(m), judge, reason: keep.reason || '', answer: m ? rt.psAnswerText_(m) : '', play: (ov.whole && ov.whole.play) || '',
    id: cs.id, art: cs.art, truth: cs.truth, gold: cs.gold || [], app: rt.psAppTruth_(out.verdict.state), label: out.verdict.label || '',
    method: p.method, ov: !!(out.search && out.search.ov), top: (out.hits || []).slice(0, 5).map((h) => h.id),
    dup: ov.dup ? ov.dup.id : '', dupNo: ov.dup_no ? String(ov.dup_no.text || '').slice(0, 200) : '',
    whole: ov.whole || null, lift: !!via.lift, stitch: !!via.stitch, multi: !!via.multi,
    parts: (p.items || []).map((it) => ({ text: String(it.text || '').slice(0, 160), state: it.verdict || '', ref: it.ref ? it.ref.id : '', quote: it.ref && it.ref.quote ? String(it.ref.quote).slice(0, 200) : '' })),
    missing: p.missing || [], note: p.note || '', ms: Date.now() - t0,
  };
}

// ---------- Bericht ----------

function report(world, results, rt) {
  const ok = results.filter((r) => !r.error && r.method === 'gemini');
  const L = [], pct = (k, n) => (n ? k + '/' + n + ' (' + Math.round(100 * k / n) + ' %)' : '–');
  const block = (name, rs) => {
    if (!rs.length) return;
    const s = rt.psStats_(rs.map((r) => ({ art: r.art, truth: r.truth, ticket: r.gold.join(','), app: r.app, top1: r.top[0] || '', top5: r.top.slice(1).join(',') })));
    L.push(name + ': ' + rs.length + ' Fälle | richtig ' + pct(rs.filter((r) => r.app === r.truth).length, rs.length) +
      ' | falsch „gibt es schon“ ' + pct(s.false_dup[0], s.false_dup[1]) + ' | Duplikat erkannt ' + pct(s.dup_found[0], s.dup_found[1]) +
      ' | Ticket Platz 1 ' + pct(s.top1[0], s.top1[1]) + ', Top 5 ' + pct(s.top5[0], s.top5[1]));
  };
  block('Alle', ok);
  [...new Set(ok.map((r) => r.art))].sort().forEach((a) => block('  ' + a, ok.filter((r) => r.art === a)));
  // je Welt (Präfix der Fall-Id, z. B. S- = schlecht ausgefüllte Tickets)
  const pre = (r) => r.id.split('-')[0];
  [...new Set(ok.map(pre))].sort().forEach((w) => block('Welt ' + w, ok.filter((r) => pre(r) === w)));
  const s = rt.psStats_(ok.map((r) => ({ truth: r.truth, ticket: r.gold.join(','), app: r.app, top1: r.top[0] || '', top5: '' })));
  L.push('Wahrheit → App (gibt es schon / teilweise / neu): ' + rt.PS_TRUTH_.map((t) => t + ' ' + rt.PS_TRUTH_.map((a) => s.matrix[t][a]).join('/')).join('; '));
  const fd = ok.filter((r) => r.app === 'gibt es schon' && r.truth !== 'gibt es schon');
  L.push('Falsche „gibt es schon“ nach Weg: Nachprüfung ' + fd.filter((r) => r.lift).length + ', verbundene Stellen ' + fd.filter((r) => r.stitch).length +
    ', mehrere Tickets ' + fd.filter((r) => r.multi).length + ', Duplikat-Prüfung ' + fd.filter((r) => r.dup).length);
  const ARTN = { 'v-dup': rt.PS_ART_.vdup, 'v-plus': rt.PS_ART_.vplus, 'v-verwandt': rt.PS_ART_.vrel, 'v-irre': rt.PS_ART_.vfar };
  rt.psAnswerLines_(ok.map((r) => ({ art: ARTN[r.art] || r.art, ticket: r.gold.join(','), m: rt.psMatrixRead_(r.cell), j: rt.psPartsRead_(r.judge) }))).forEach((x) => L.push(x));
  const bad = results.filter((r) => r.error || r.method !== 'gemini');
  if (bad.length) L.push('Nicht auswertbar: ' + bad.length + ' (' + bad.slice(0, 5).map((r) => r.id + ': ' + (r.error || r.note || 'Urteil ohne KI')).join('; ') + ')');
  L.push('', 'Falsche Urteile:');
  results.filter((r) => !r.error && r.app !== r.truth).forEach((r) => {
    const cs = world.cases.find((x) => x.id === r.id);
    L.push('- ' + r.id + ' [' + r.art + '] Wahrheit ' + r.truth + ' (' + (r.gold.join(', ') || '–') + '), App ' + r.app + ' (' + (r.top[0] || '–') + ')' +
      (r.lift ? ', Nachprüfung' : '') + (r.stitch ? ', verbunden' : '') + (r.multi ? ', mehrere Tickets' : '') + (r.dup ? ', Duplikat ' + r.dup : '') + (r.dupNo ? ', kein Duplikat: ' + r.dupNo : ''));
    L.push('    Wunsch: ' + String(cs.wish).replace(/\s+/g, ' ').slice(0, 220));
    if (cs.note) L.push('    Warum: ' + cs.note);
    r.parts.forEach((p, i) => L.push('    Teil ' + (i + 1) + ': ' + p.state + (p.ref ? ' ' + p.ref : '') + ' – ' + p.text + (p.quote ? ' | Beleg: ' + p.quote : '')));
    if (r.missing && r.missing.length) L.push('    Fehlt: ' + r.missing.join(' | '));
  });
  return L.join('\n');
}

// ---------- Ablauf ----------

function main() {
  const o = args(process.argv), world = loadWorld(o.welt);
  if (o.teil) { // Kindprozess: Fälle i, i+n, … und Ergebnisse als JSON auf stdout
    const [i, n] = o.teil.split('/').map(Number);
    KEY_NO = i;
    const env = runtime(world, o), res = [];
    world.cases.filter((cs, k) => k % n === i && (!o.nur || o.nur.includes(cs.id))).forEach((cs) => { res.push(runCase(env, cs)); process.stderr.write('.'); });
    process.stdout.write(JSON.stringify({ res, stats: STATS }));
    return;
  }
  const t0 = Date.now();
  // Index einmal bauen (Einbettungen landen im Zwischenspeicher), dann Fälle in Teilprozessen
  const env = runtime(world, o);
  console.error('Index gebaut: ' + world.tickets.length + ' Tickets, ' + world.cases.length + ' Fälle, ' + STATS.calls + ' Aufrufe, ' + ((Date.now() - t0) / 1000).toFixed(0) + ' s');
  const n = Math.max(1, o.jobs), todo = [];
  for (let i = 0; i < n; i++) {
    todo.push(new Promise((resolve) => {
      const a = [__filename, '--welt', o.welt, '--teil', i + '/' + n].concat(o.nur ? ['--nur', o.nur.join(',')] : [], o.noCache ? ['--ohne-cache'] : [], o.noOv ? ['--ohne-ov'] : []);
      const ch = spawn(process.execPath, a, { stdio: ['ignore', 'pipe', 'inherit'] });
      let buf = '';
      ch.stdout.on('data', (d) => { buf += d; });
      ch.on('close', (code) => { if (code === 3) process.exit(3); try { resolve(JSON.parse(buf)); } catch (e) { console.error('\nTeil ' + i + ' ohne Ergebnis (Code ' + code + ')'); resolve({ res: [], stats: {} }); } });
    }));
  }
  Promise.all(todo).then((parts) => {
    const results = parts.flatMap((p) => p.res).sort((a, b) => a.id.localeCompare(b.id));
    const st = parts.reduce((a, p) => { Object.keys(p.stats || {}).forEach((k) => { a[k] = (a[k] || 0) + p.stats[k]; }); return a; }, Object.assign({}, STATS));
    const text = report(world, results, env.rt) + '\n\nDauer ' + ((Date.now() - t0) / 60000).toFixed(1) + ' min; Gemini-Aufrufe ' + st.calls + ' (gemerkt ' + st.cached + ', Wiederholungen ' + st.retries + '), Tokens ein ' + st.inTok + ', aus ' + st.outTok;
    fs.mkdirSync(o.aus, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    fs.writeFileSync(path.join(o.aus, stamp + '.json'), JSON.stringify(results, null, 1));
    fs.writeFileSync(path.join(o.aus, stamp + '.txt'), text);
    console.log('\n' + text + '\n\nGespeichert: ' + path.join(o.aus, stamp + '.txt'));
  });
}

if (require.main === module) main();
module.exports = { jsonKern, vertex, issue, runtime, runCase, report, loadWorld, geminiZuChat, chatZuGemini, geminiZuClaude, claudeZuGemini };
