// Lädt den Apps-Script-Code (src/*.gs) in Node, mit Nachbildungen der Google-Dienste.
// Nur für lokale Tests und Vorschau; in Apps Script selbst wird diese Datei nicht gebraucht.
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const SRC = path.join(__dirname, '..', 'src');

function memoryProperties(initial) {
  const store = Object.assign({}, initial || {});
  return {
    getProperty: (k) => (k in store ? store[k] : null),
    setProperty: (k, v) => { store[k] = String(v); return this; },
    getProperties: () => Object.assign({}, store),
    deleteProperty: (k) => { delete store[k]; },
    // Wie Apps Script: Wert höchstens 9 KB, alle zusammen höchstens 500 KB
    setProperties: (values, deleteAllOthers) => {
      if (deleteAllOthers) Object.keys(store).forEach((k) => { delete store[k]; });
      Object.keys(values).forEach((k) => {
        const v = String(values[k]);
        if (Buffer.byteLength(v, 'utf8') > 9 * 1024) throw new Error('Argument too large: ' + k);
        store[k] = v;
      });
      const total = Object.keys(store).reduce((a, k) => a + Buffer.byteLength(k + store[k], 'utf8'), 0);
      if (total > 500 * 1024) throw new Error('You have exceeded the property storage quota');
    },
  };
}

// Grenzen wie in Apps Script: Schlüssel bis 250 Zeichen, Wert bis 100 KB (UTF-8-Bytes), höchstens 1.000 Einträge
// für alle Nutzer zusammen. Wird es mehr, behält der Cache die 900 Einträge, die am längsten gültig sind
// (Doku zu CacheService). Ablauf ohne Angabe: 600 s, höchstens 21.600 s.
const CACHE_KEY_MAX = 250;
const CACHE_VALUE_MAX = 100 * 1024;
const CACHE_ITEMS_MAX = 1000;
const CACHE_ITEMS_KEEP = 900;
function memoryCache(stats) {
  const store = new Map(); // key -> { value, expires }
  let clock = 0; // Sekunden seit Start; Tests können vorstellen
  const check = (k, v) => {
    if (String(k).length > CACHE_KEY_MAX) throw new Error('Cache-Schlüssel zu lang: ' + String(k).length);
    if (Buffer.byteLength(String(v), 'utf8') > CACHE_VALUE_MAX) throw new Error('Argument too large: value');
  };
  const live = (k) => { const e = store.get(k); if (e && e.expires <= clock) { store.delete(k); return null; } return e || null; };
  const set = (k, v, seconds) => {
    const ttl = Math.min(Math.max(seconds === undefined ? 600 : seconds, 1), 21600);
    store.delete(k);
    store.set(k, { value: String(v), expires: clock + ttl });
  };
  const trim = () => {
    if (store.size <= CACHE_ITEMS_MAX) return;
    if (stats) stats.evictions = (stats.evictions || 0) + store.size - CACHE_ITEMS_KEEP;
    const keep = [...store.entries()].sort((a, b) => b[1].expires - a[1].expires).slice(0, CACHE_ITEMS_KEEP);
    store.clear();
    keep.forEach(([k, e]) => store.set(k, e));
  };
  return {
    get: (k) => { if (stats) stats.gets++; const e = live(k); return e ? e.value : null; },
    getAll: (keys) => { if (stats) stats.gets++; const out = {}; keys.forEach((k) => { const e = live(k); if (e) out[k] = e.value; }); return out; },
    put: (k, v, seconds) => { check(k, v); if (stats) stats.puts++; set(k, v, seconds); trim(); },
    putAll: (obj, seconds) => { Object.keys(obj).forEach((k) => check(k, obj[k])); if (stats) stats.puts++; Object.keys(obj).forEach((k) => set(k, obj[k], seconds)); trim(); },
    remove: (k) => { store.delete(k); },
    removeAll: (keys) => { keys.forEach((k) => store.delete(k)); },
    size: () => store.size,
    keys: () => [...store.keys()],
    advance: (seconds) => { clock += seconds; },
  };
}

function fakeBlob(name, text) {
  return { getName: () => name, getDataAsString: () => text, setContentType: () => {} };
}

/**
 * Erzeugt eine frische Laufzeit. options.scriptProperties: Script Properties; options.email: angemeldete Person;
 * options.fetch(url, req) → {code, text}: Nachbildung von UrlFetchApp.fetch.
 */
function createRuntime(options) {
  options = options || {};
  const scriptProps = memoryProperties(options.scriptProperties || {});
  const userProps = memoryProperties({});
  const cache = options.cache || memoryCache(options.cacheStats);
  const logs = [];
  const triggers = [];
  // Drive: Datei über ihre ID finden (alle Ordner), und die Drive-API zum Lesen (GET …/files/<id>?alt=media) nachbilden.
  // options.driveApi === false: die API ist im Projekt nicht freigeschaltet (403), es bleibt DriveApp.
  const findFile = (fid) => {
    for (const folder of Object.keys(options.drive || {})) {
      const f = options.drive[folder].find((x) => 'id-' + x.name === fid);
      if (f) return f;
    }
    return null;
  };
  const driveApi = (url, req, peek) => {
    const m = /^https:\/\/www\.googleapis\.com\/drive\/v3\/files\/([^?]+)\?alt=media$/.exec(String(url));
    if (!m) return null;
    if (peek) return true;
    options.driveApiCalls = (options.driveApiCalls || 0) + 1;
    if ((req.method || 'get').toLowerCase() !== 'get') throw new Error('Drive-API nur lesend');
    if (options.driveApi === false) return { code: 403, text: '{"error":"accessNotConfigured"}' };
    const f = findFile(decodeURIComponent(m[1]));
    return f ? { code: 200, text: f.text || '' } : { code: 404, text: '' };
  };
  const sandbox = {
    console: { log: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')), warn: () => {} },
    Logger: { log: (m) => logs.push(String(m)) },
    PropertiesService: { getScriptProperties: () => scriptProps, getUserProperties: () => userProps },
    CacheService: { getScriptCache: () => cache },
    Session: {
      getActiveUser: () => ({ getEmail: () => options.email || '' }),
      getScriptTimeZone: () => 'Europe/Berlin',
    },
    ScriptApp: {
      getOAuthToken: () => options.oauthToken || 'test-token',
      getService: () => ({ getUrl: () => options.serviceUrl || null }),
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => { const i = triggers.indexOf(t); if (i >= 0) triggers.splice(i, 1); },
      newTrigger: (fn) => {
        const t = { fn, minutes: null, getHandlerFunction: () => fn };
        const b = { timeBased: () => b, everyMinutes: (m) => { t.minutes = m; return b; }, everyHours: (h) => { t.minutes = h * 60; return b; }, everyDays: (d) => { t.minutes = d * 1440; return b; }, after: (ms) => { t.after = ms; return b; }, create: () => { triggers.push(t); return t; } };
        return b;
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (text) => { const o = { text, mime: null, getContent: () => text, setMimeType: (m) => { o.mime = m; return o; } }; return o; },
    },
    LockService: { getScriptLock: () => ({ tryLock: () => !options.lockBusy, releaseLock: () => {} }) },
    UrlFetchApp: {
      fetch: (url, req) => {
        const d = driveApi(url, req);
        if (d) return { getResponseCode: () => d.code, getContentText: () => d.text, getHeaders: () => ({}) };
        if (!options.fetch) throw new Error('Kein Netz in der lokalen Laufzeit: ' + url.split('?')[0]);
        const r = options.fetch(url, req);
        return { getResponseCode: () => r.code, getContentText: () => r.text, getHeaders: () => r.headers || {} };
      },
      // Parallel wie in Apps Script; options.fetch erfährt über das dritte Argument, welche Aufrufe zusammen laufen.
      fetchAll: (requests) => {
        if (!options.fetch && !requests.every((r) => driveApi(r.url, r, true))) throw new Error('Kein Netz in der lokalen Laufzeit');
        const batch = { parallel: requests.length, id: Symbol('fetchAll') };
        return requests.map((req) => {
          const r = driveApi(req.url, req) || options.fetch(req.url, req, batch);
          return { getResponseCode: () => r.code, getContentText: () => r.text };
        });
      },
    },
    Utilities: {
      formatDate: (date, tz, fmt) => {
        if (fmt !== "yyyy-MM-dd'T'HH:mm:ss") throw new Error('Format nicht nachgebildet: ' + fmt);
        if (options.now) return options.now;
        const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
        const g = (t) => parts.find((p) => p.type === t).value;
        return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}:${g('second')}`;
      },
      computeDigest: (alg, text) => Array.from(crypto.createHash('sha256').update(text, 'utf8').digest()).map((b) => (b > 127 ? b - 256 : b)),
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => (b + 256) % 256)).toString('base64url'),
      base64Encode: (bytes) => Buffer.from(bytes.map((b) => (b + 256) % 256)).toString('base64'),
      base64Decode: (text) => Array.from(Buffer.from(text, 'base64')).map((b) => (b > 127 ? b - 256 : b)),
      sleep: () => {},
      getUuid: () => crypto.randomUUID(),
      // Nachbildung: ein „ZIP“ ist hier ein Blob mit entries [{name, text}].
      unzip: (blob) => (blob._entries || []).map((e) => fakeBlob(e.name, e.text)),
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { UTF_8: 'UTF_8' },
    },
    HtmlService: {},
    DriveApp: {
      getFileById: (fid) => {
        const hit = findFile(fid);
        if (!hit) throw new Error('Datei nicht gefunden');
        return { getId: () => fid, getName: () => hit.name, getBlob: () => fakeBlob(hit.name, hit.text || '') };
      },
      createFolder: (name) => {
        options.drive = options.drive || {};
        const id = 'neuer-ordner-' + (Object.keys(options.drive).length + 1);
        options.drive[id] = [];
        return { getId: () => id, getName: () => name };
      },
      // options.drive = { ordnerId: [{name, updated, text} | {name, updated, entries}] }
      getFolderById: (id) => {
        if (!options.drive || !options.drive[id]) throw new Error('Drive ist lokal nicht verfügbar');
        const mkFile = (f) => {
          const blobOf = () => { const b = fakeBlob(f.name, f.text || ''); b._entries = f.entries; return b; };
          return { getName: () => f.name, isTrashed: () => !!f.trashed, getSize: () => Buffer.byteLength(f.text || '', 'utf8'), getLastUpdated: () => f.updated || new Date(0), getBlob: blobOf,
            getId: () => 'id-' + f.name, setTrashed: (on) => { if (on) { const i = options.drive[id].indexOf(f); if (i >= 0) options.drive[id].splice(i, 1); options.trashed = (options.trashed || 0) + 1; } }, setContent: (text) => { if (Buffer.byteLength(text, 'utf8') > 10 * 1024 * 1024) throw new Error('zu groß'); f.text = text; f.updated = new Date(); f.writes = (f.writes || 0) + 1; } };
        };
        return { getId: () => id, getFoldersByName: (name) => {
          // Unterordner: eigener Eintrag „ordnerId/Name“ in options.drive (Dateien dort zählen nicht zum Ordner selbst)
          const list = options.drive[id + '/' + name] ? [id + '/' + name] : [];
          return { hasNext: () => list.length > 0, next: () => sandbox.DriveApp.getFolderById(list.shift()) };
        }, createFolder: (name) => {
          options.drive[id + '/' + name] = options.drive[id + '/' + name] || [];
          return sandbox.DriveApp.getFolderById(id + '/' + name);
        }, getFilesByName: (name) => {
          const list = options.drive[id].filter((f) => f.name === name).map(mkFile);
          return { hasNext: () => list.length > 0, next: () => list.shift() };
        }, createFile: (name, text, mime) => {
          if (Buffer.byteLength(text, 'utf8') > 10 * 1024 * 1024) throw new Error('zu groß');
          const f = { name, text, mime, updated: new Date(), writes: 1 };
          options.drive[id].push(f);
          return mkFile(f);
        }, searchFiles: (q) => {
          // wie Drive: Dateien im Papierkorb (trashed: true) nur ohne Filter
          const list = options.drive[id].filter((f) => !(q === 'trashed = false' && f.trashed));
          return { hasNext: () => list.length > 0, next: () => mkFile(list.shift()) };
        }, getFiles: () => {
          const list = options.drive[id].slice();
          return { hasNext: () => list.length > 0, next: () => {
            const f = list.shift();
            const blob = fakeBlob(f.name, f.text || '');
            blob._entries = f.entries;
            return Object.assign(mkFile(f), { getBlob: () => blob });
          } };
        } };
      },
    },
  };
  vm.createContext(sandbox);
  const files = options.codeFiles || fs.readdirSync(SRC).filter((f) => f.endsWith('.gs')).sort().map((f) => path.join(SRC, f));
  for (const f of files) vm.runInContext(fs.readFileSync(f, 'utf8'), sandbox, { filename: path.basename(f) });
  sandbox.__logs = logs;
  sandbox.__triggers = triggers;
  sandbox.__cache = cache;
  sandbox.__userProps = userProps;
  return sandbox;
}

/** Index.html mit ihren Scriptlets zusammensetzen (<?!= include('X') ?>, <?= name ?>, <?!= ausdruck ?>). */
function renderIndex(vars, template) {
  const read = (name) => fs.readFileSync(path.join(SRC, name + '.html'), 'utf8');
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const scope = Object.assign({ include: read, JSON }, vars);
  const evalExpr = (expr) => Function(...Object.keys(scope), 'return (' + expr + ');')(...Object.values(scope));
  return (template || read('Index')).replace(/<\?(!?)=\s*([\s\S]*?)\s*\?>/g, (m, raw, expr) => (raw ? String(evalExpr(expr)) : esc(evalExpr(expr))));
}

module.exports = { createRuntime, renderIndex, memoryCache, SRC };
