/**
 * Chunking: Texte in Abschnitte zerlegen.
 *
 * Texte werden an Überschriften getrennt (Jira: h1. bis h6., Confluence: # aus dem HTML), kleine Abschnitte
 * zusammengelegt, große an Absätzen und Sätzen geteilt (mit Überlappung). Jeder Chunk trägt Titel und Überschrift
 * im Text, damit er auch allein verständlich ist. Größe: CHUNK_CHARS / CHUNK_OVERLAP (Skripteigenschaften); welche
 * Werte zu den eigenen Daten passen, sagt die Datenanalyse (Seite „Daten“, im Editor datenanalyse()).
 */

var CHUNK_VERSION_ = 'v1';       // ändert sich die Art zu trennen, wird alles neu zerlegt
var CHUNK_MAX_PER_DOC_ = 80;     // Obergrenze je Ticket/Seite
var RAG_TERMS_MAX_ = 400;        // so viele Wortstämme je Chunk für die Stichwortsuche
var RAG_PAGE_CHARS_ = 40000;     // so viel Text je Confluence-Seite wird gespeichert

// ---------- Text aus HTML, mit Struktur ----------

function decodeEntities_(text) {
  return String(text).replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(+n); }).replace(/&amp;/g, '&');
}

/**
 * HTML zu Text, aber mit Struktur: Überschriften werden zu „# Titel“ (Ebene = Anzahl #), Absätze und Listenpunkte
 * zu Zeilen. Text ohne HTML (z. B. schon vom Confluence-Knopf umgewandelt) behält seine Zeilen.
 */
function htmlToText_(value) {
  var t = String(value === null || value === undefined ? '' : value);
  if (/<[a-z\/!][^>]*>/i.test(t)) {
    t = t.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/\s+/g, ' ');
    t = t.replace(/<h([1-6])[^>]*>/gi, function (m, n) { return '\n\n' + '######'.slice(0, +n) + ' '; }).replace(/<\/h[1-6]>/gi, '\n\n');
    t = t.replace(/<li[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|blockquote|pre|table|ul|ol)>/gi, '\n\n')
      .replace(/<\/(div|tr|section)>/gi, '\n').replace(/<\/t[dh]>/gi, ' | ');
    t = t.replace(/<[^>]+>/g, ' ');
  }
  var lines = decodeEntities_(t).split(/\r?\n/).map(function (l) { return l.replace(/[ \t ]+/g, ' ').replace(/( \|)+\s*$/, '').trim(); })
    .filter(function (l) { return !/^#{1,6}$/.test(l) && l !== '-'; });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------- Chunking ----------

function chunkConfig_(s) {
  var chars = Math.min(4000, Math.max(300, parseInt(s.chunkChars, 10) || 1200));
  var overlap = Math.min(Math.floor(chars / 3), Math.max(0, parseInt(s.chunkOverlap, 10) >= 0 ? parseInt(s.chunkOverlap, 10) : 150));
  return { chars: chars, overlap: overlap };
}

/** Kennung des Standes: Modell + Art zu trennen. Passt sie nicht mehr, wird neu zerlegt und eingebettet. */
function chunkMarker_(s) {
  var cfg = chunkConfig_(s);
  return (s.embeddings === 'vertex' ? s.vertexEmbeddingModel : 'ohne') + '|' + CHUNK_VERSION_ + '|' + cfg.chars + '|' + cfg.overlap;
}

var JIRA_HEADING_ = /^\s*h([1-6])\.\s+(.+?)\s*$/;
var MD_HEADING_ = /^\s*(#{1,6})\s+(.+?)\s*$/;

/**
 * Text in Abschnitte nach Überschriften. Jira kennt nur „h1.“ bis „h6.“ („# “ ist dort eine nummerierte Liste),
 * Confluence-Text trägt „#“ aus htmlToText_. Liefert [{path: 'A › B', name: 'B', text}].
 */
function sections_(text, source) {
  var out = [], stack = [], cur = { path: '', name: '', lines: [] };
  var push = function () {
    var body = cur.lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (body || cur.name) out.push({ path: cur.path, name: cur.name, text: body });
  };
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var m = JIRA_HEADING_.exec(line), level = 0, name = '';
    if (m) { level = +m[1]; name = m[2]; }
    else if (source !== 'jira' && (m = MD_HEADING_.exec(line))) { level = m[1].length; name = m[2]; }
    if (!level) { cur.lines.push(line); return; }
    push();
    name = name.replace(/[*_{}]+/g, '').trim();
    stack = stack.filter(function (h) { return h.level < level; });
    stack.push({ level: level, name: name });
    cur = { path: stack.map(function (h) { return h.name; }).join(' › '), name: name, lines: [] };
  });
  push();
  return out.filter(function (s) { return s.text || s.name; });
}

/** Zerlegt einen zu langen Text in Stücke bis max Zeichen: erst an Absätzen, dann an Sätzen, zur Not an Wörtern. */
function splitLong_(text, max) {
  var pieces = [];
  var cut = function (t, seps) {
    if (t.length <= max) { if (t.trim()) pieces.push(t.trim()); return; }
    if (!seps.length) {
      for (var i = 0; i < t.length;) {
        var end = Math.min(t.length, i + max);
        if (end < t.length) { var sp = t.lastIndexOf(' ', end); if (sp > i + max / 2) end = sp; }
        if (t.slice(i, end).trim()) pieces.push(t.slice(i, end).trim());
        i = end;
      }
      return;
    }
    var buf = '';
    t.split(seps[0]).forEach(function (part) {
      if (!part) return;
      if (buf && (buf + part).length > max) { cut(buf, seps.slice(1)); buf = ''; }
      buf += part;
    });
    if (buf) cut(buf, seps.slice(1));
  };
  cut(text, [/(\n{2,})/, /(\n)/, /((?<=[.!?])\s+)/]);
  return pieces;
}

/**
 * Chunks eines Tickets oder einer Seite: [{chunk_no, heading, text, embed_text}].
 * embed_text = Titel › Überschrift + Text; das geht ins Embedding, in die Stichwortsuche und an den Reranker.
 */
function chunkDoc_(doc, cfg) {
  var title = String(doc.title || '').trim();
  var units = [];
  sections_(doc.body, doc.source).forEach(function (sec) {
    var head = sec.name ? sec.name + '\n' : '';
    var room = Math.max(200, cfg.chars - head.length);
    var parts = sec.text ? splitLong_(sec.text, room) : [''];
    parts.forEach(function (p, n) { units.push({ path: sec.path, text: (n === 0 ? head : '') + p, cont: n > 0, name: n === 0 ? sec.name : '' }); });
  });
  var chunks = [], cur = null;
  var close = function () { if (cur && cur.text.trim()) chunks.push(cur); cur = null; };
  units.forEach(function (u) {
    if (cur && (cur.text.length + 2 + u.text.length > cfg.chars)) {
      var prev = cur.text;
      close();
      if (u.cont && cfg.overlap) {
        // Fortsetzung desselben Abschnitts: das Ende des vorigen Stücks kommt noch einmal mit (Überlappung).
        var tail = prev.slice(-cfg.overlap);
        var sp = tail.indexOf(' ');
        cur = { heading: u.path, text: '… ' + (sp >= 0 ? tail.slice(sp + 1) : tail), heads: [] };
      }
    }
    if (!cur) cur = { heading: u.path, text: '', heads: [] };
    cur.text += (cur.text ? '\n\n' : '') + u.text;
    if (u.name) cur.heads.push(u.name); // Überschriften, die in diesem Stück als eigene Zeile stehen
  });
  close();
  if (!chunks.length) chunks.push({ heading: '', text: '', heads: [] }); // nur Titel (leere Beschreibung)
  return chunks.slice(0, CHUNK_MAX_PER_DOC_).map(function (ch, n) {
    var prefix = title + (ch.heading ? ' › ' + ch.heading : '');
    return { chunk_no: n, heading: ch.heading, heads: ch.heads, text: ch.text, embed_text: (prefix + '\n' + ch.text).trim() };
  });
}

function termsOf_(text) { return tokens(text).slice(0, RAG_TERMS_MAX_); }

function distinct_(list) {
  var seen = {}, out = [];
  list.forEach(function (x) { if (!seen[x]) { seen[x] = true; out.push(x); } });
  return out;
}
