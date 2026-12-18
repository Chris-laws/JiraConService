/**
 * Datenanalyse (EDA) für die Seite „Daten“: Was steckt in Jira und Confluence, wie sind die Texte aufgebaut,
 * und welche Chunk-Größe passt dazu?
 */

// ---------- Datenanalyse (EDA): Was steckt in den Daten, wie sollte man trennen? ----------

var EDA_PS_ = [10, 25, 50, 75, 90, 99];

function quantiles_(values) {
  var v = values.slice().sort(function (a, b) { return a - b; });
  var out = { max: v.length ? v[v.length - 1] : 0 };
  EDA_PS_.forEach(function (p) { out['p' + p] = v.length ? v[Math.min(v.length - 1, Math.floor(p / 100 * v.length))] : 0; });
  return out;
}

/** Zählwerte über alle Dokumente. */
function edaCounts_(docs) {
  var titles = {}, dup = 0;
  docs.forEach(function (d) { var t = String(d.title || '').trim().toLowerCase(); if (titles[t]) dup += 1; titles[t] = true; });
  return { docs: docs.length, empty: docs.filter(function (d) { return !String(d.body || '').trim(); }).length, dup_titles: dup,
    len: quantiles_(docs.map(function (d) { return String(d.body || '').length; })) };
}

/** Aufbau der Texte aus einer Stichprobe: Überschriften, Abschnitts- und Absatzlängen. */
function edaStructure_(sample, source) {
  var perDoc = [], secLen = [], paraLen = [], withHead = 0;
  sample.forEach(function (d) {
    var secs = sections_(d.body, source);
    var named = secs.filter(function (s) { return s.name; }).length;
    if (named) withHead += 1;
    perDoc.push(named);
    secs.forEach(function (s) {
      if (s.text) secLen.push(s.text.length);
      s.text.split(/\n{2,}|\n/).forEach(function (p) { if (p.trim()) paraLen.push(p.trim().length); });
    });
  });
  return { sample: sample.length, with_headings: sample.length ? pyRound(100 * withHead / sample.length) : 0,
    sections_per_doc: quantiles_(perDoc).p50, section_len: quantiles_(secLen), para_len: quantiles_(paraLen) };
}

/**
 * Empfehlung für CHUNK_CHARS / CHUNK_OVERLAP aus den Messwerten, mit Begründung in Sätzen.
 * Leitgedanke: ein Chunk = ein zusammenhängender Gedanke. Bei Jira ist das meist das ganze Ticket (Ziel: 90 % der
 * Tickets bleiben ganz), bei Confluence ein Abschnitt unter einer Überschrift (Ziel: 75 % der Abschnitte bleiben ganz).
 * Obergrenze 1.600 Zeichen: der Reranker liest je Abschnitt rund 1.000 Token, das Embedding-Modell 2.000.
 * Ändert die Empfehlung an der Zerlegung der Stichprobe nichts, bleibt es bei der aktuellen Einstellung.
 */
function chunkAdvice_(sources, cfg, samples) {
  var want = 0;
  sources.forEach(function (s) {
    if (!s.docs || !s.structure.sample) return;
    want = Math.max(want, s.source === 'jira' ? s.len.p90 : s.structure.section_len.p75);
  });
  var chars = want ? Math.min(1600, Math.max(600, Math.ceil(want / 100) * 100)) : cfg.chars;
  var rec = { chars: chars, overlap: Math.round(chars * 0.12 / 10) * 10 };
  var count = function (conf) {
    var out = {};
    sources.forEach(function (s) {
      out[s.source] = (samples[s.source] || []).map(function (d) { return chunkDoc_({ source: s.source, title: d.title, body: d.body }, conf).length; });
    });
    return out;
  };
  var now = count(cfg), then = count(rec);
  var differs = JSON.stringify(now) !== JSON.stringify(then);
  if (!differs) { rec = cfg; then = now; }
  var lines = [], est = 0;
  sources.forEach(function (s) {
    if (!s.docs) return;
    var counts = then[s.source];
    var per = counts.length ? counts.reduce(function (a, b) { return a + b; }, 0) / counts.length : 1;
    s.est_chunks = Math.round(per * s.docs);
    s.single_chunk = counts.length ? pyRound(100 * counts.filter(function (x) { return x === 1; }).length / counts.length) : 100;
    est += s.est_chunks;
    var label = s.source === 'jira' ? 'Jira-Tickets' : 'Confluence-Seiten';
    lines.push(s.single_chunk + ' % der ' + label + ' passen komplett in einen Chunk, im Mittel ' + per.toFixed(1).replace('.', ',') + ' je ' +
      (s.source === 'jira' ? 'Ticket' : 'Seite') + '.');
    if (s.structure.with_headings >= 30) lines.push(s.structure.with_headings + ' % der ' + label + ' haben Überschriften: getrennt wird an den Überschriften.');
    else lines.push(s.structure.with_headings + ' % der ' + label + ' haben Überschriften: getrennt wird dort vor allem an Absätzen.');
    var emptyShare = pyRound(100 * s.empty / s.docs);
    if (emptyShare >= 5) lines.push(emptyShare + ' % der ' + label + ' haben keinen Text: dort zählt nur der Titel, die Treffer sind schwächer.');
    if (s.dup_titles) lines.push(s.dup_titles + ' ' + label + ' tragen einen Titel, den es schon gibt: Kandidaten für echte Duplikate.');
  });
  return { chars: rec.chars, overlap: rec.overlap, differs: differs, est_chunks: est,
    est_runs: Math.max(1, Math.ceil(est / STORE_EMBED_PER_RUN_)), lines: lines };
}

var EDA_SAMPLE_ = { jira: 300, confluence: 60 };

/** Messwerte je Quelle + Empfehlung. */
function edaReport_(c) {
  var cfg = chunkConfig_(c.settings);
  var sources = [], samples = {}, groups = [], chunkState = [];
  var built = c.corpus.build_();
  RAG_SOURCES_.forEach(function (src) {
    var docs = built.docs.filter(function (d) { return d.source === src; });
    var counts = edaCounts_(docs);
    counts.source = src;
    sources.push(counts);
    samples[src] = docs.slice(0, EDA_SAMPLE_[src] * 4);
    var mine = built.chunks.filter(function (ch) { return ch.doc.source === src; });
    if (mine.length) chunkState.push({ source: src, chunks: mine.length, docs: docs.length, embedded: mine.filter(function (ch) { return ch.vec; }).length,
      len_p50: quantiles_(mine.map(function (ch) { return ch.text.length; })).p50 });
  });
  var tally = function (kind, list, key) {
    var m = {};
    list.forEach(function (d) { var k = d[key] || '(ohne)'; m[k] = (m[k] || 0) + 1; });
    Object.keys(m).forEach(function (k) { groups.push({ kind: kind, name: k, n: m[k] }); });
  };
  tally('stream', built.docs.filter(function (d) { return d.source === 'jira'; }), 'stream');
  tally('status', built.docs.filter(function (d) { return d.source === 'jira'; }), 'status');
  tally('space', built.docs.filter(function (d) { return d.source === 'confluence'; }), 'space');
  sources.forEach(function (s) { s.structure = edaStructure_(samples[s.source] || [], s.source); });
  var conf = c.store ? edaConfluenceLinks_(c.store.meta()) : null;
  if (conf) groups = groups.concat(conf.groups);
  var advice = chunkAdvice_(sources, cfg, samples);
  var by = function (kind) {
    return sortBy(groups.filter(function (g) { return g.kind === kind; }), function (g) { return [-g.n, g.name]; }).slice(0, 12)
      .map(function (g) { return { name: g.name, n: g.n }; });
  };
  return { mode: c.store ? 'drive' : 'memory', config: cfg, sources: sources, advice: advice, chunks: chunkState,
    groups: { stream: by('stream'), status: by('status'), space: by('space'), path: by('path'), label: by('label') }, links: conf ? conf.links : null,
    embeddings: c.settings.embeddings, reranker: c.settings.reranker || 'auto' };
}

/**
 * Wie hängt Confluence mit Jira zusammen? Seitenbaum (Ebene unter der Startseite), Labels und genannte Tickets.
 * Daraus entscheiden wir, woher eine Confluence-Seite ihren Stream bekommen kann (Seitenbaum, Label oder Tickets).
 */
function edaConfluenceLinks_(meta) {
  var pages = meta.docs.confluence || {}, jira = meta.docs.jira || {}, groups = [], tally = {};
  var links = { pages: 0, with_path: 0, with_labels: 0, with_keys: 0, with_stream: 0, dup_tickets: 0 };
  var count = function (kind, name) { var k = kind + '\u0000' + name; tally[k] = (tally[k] || 0) + 1; };
  Object.keys(pages).forEach(function (id) {
    var p = pages[id];
    links.pages += 1;
    if (p.pa && p.pa.length) { links.with_path += 1; count('path', p.pa[Math.min(1, p.pa.length - 1)]); }
    if (p.lb && p.lb.length) { links.with_labels += 1; p.lb.forEach(function (l) { count('label', l); }); }
    if (p.jk && p.jk.length) {
      links.with_keys += 1;
      if (p.jk.some(function (k) { return jira[k] && jira[k].sr; })) links.with_stream += 1;
    }
  });
  Object.keys(jira).forEach(function (k) { if (jira[k].dl && jira[k].dl.length) links.dup_tickets += 1; });
  Object.keys(tally).forEach(function (k) { var x = k.split('\u0000'); groups.push({ kind: x[0], name: x[1], n: tally[k] }); });
  return { links: links, groups: groups };
}

function edaText_(r) {
  var lines = ['Datenanalyse (' + (r.mode === 'drive' ? 'Drive-Speicher' : 'ohne Speicher, live') + ')'];
  r.sources.forEach(function (s) {
    lines.push((s.source === 'jira' ? 'Jira' : 'Confluence') + ': ' + s.docs + ' Einträge, ' + s.empty + ' ohne Text, ' + s.dup_titles + ' doppelte Titel. ' +
      'Länge in Zeichen: Median ' + s.len.p50 + ', 90 % bis ' + s.len.p90 + ', längster ' + s.len.max + '. ' +
      'Stichprobe ' + s.structure.sample + ': ' + s.structure.with_headings + ' % mit Überschriften, Abschnitt Median ' + s.structure.section_len.p50 +
      ' / 75 % bis ' + s.structure.section_len.p75 + ' Zeichen.');
  });
  lines.push('Empfehlung: CHUNK_CHARS = ' + r.advice.chars + ', CHUNK_OVERLAP = ' + r.advice.overlap + ' (aktuell ' + r.config.chars + ' / ' + r.config.overlap + '). ' +
    'Erwartet rund ' + r.advice.est_chunks + ' Chunks, etwa ' + r.advice.est_runs + ' Abgleich-Läufe zum Einbetten.');
  if (r.links) {
    lines.push('Confluence-Aufbau: ' + r.links.pages + ' Seiten, ' + r.links.with_path + ' mit Elternseite, ' + r.links.with_labels + ' mit Labels, ' +
      r.links.with_keys + ' nennen Jira-Tickets (' + r.links.with_stream + ' davon Tickets mit bekanntem Stream). Jira: ' + r.links.dup_tickets +
      ' Tickets mit Duplikat-Link (Prüfmaßstab der Bewertung).');
    if (r.groups.path.length) lines.push('Größte Bereiche im Seitenbaum: ' + r.groups.path.slice(0, 6).map(function (g) { return g.name + ' (' + g.n + ')'; }).join(', ') + '.');
    if (r.groups.label.length) lines.push('Häufigste Labels: ' + r.groups.label.slice(0, 6).map(function (g) { return g.name + ' (' + g.n + ')'; }).join(', ') + '.');
  }
  return lines.concat(r.advice.lines).join('\n');
}

/** Im Editor ausführen: schreibt die Datenanalyse mit der Chunking-Empfehlung ins Protokoll. */
function datenanalyse() {
  var text = edaText_(edaReport_(buildContainer()));
  Logger.log(text);
  return text;
}

// ---------- Größe messen, bevor der Speicher gebaut wird ----------

var MESS_LIMIT_ = 200;        // Seiten je Zähl-Anfrage (ohne Text, deshalb leicht)
var MESS_SAMPLE_ = 25;        // Seiten je Stichprobe mit Text
var MESS_CALLS_MAX_ = 60;     // höchstens so viele Anfragen an das Portal je Bereich

/** Zählt die Seiten eines Bereichs ohne Text und holt drei kleine Stichproben mit Text (Anfang, Mitte, Ende). Nur GET. */
function messConfluence_(s, space) {
  var rest = new ConfluenceRest(s), auth = confluenceAuth_(s), calls = 0;
  var get = function (start, limit, body) {
    var q = { spaceKey: space, type: 'page', start: start, limit: limit };
    if (body) q.expand = 'body.storage';
    Object.keys(auth.params).forEach(function (k) { q[k] = auth.params[k]; });
    calls += 1;
    var data = requestJson('GET', rest.rest_() + '/content', { headers: auth.headers, params: q });
    if (!data || !Array.isArray(data.results)) throw new SourceUnavailable('Confluence-Antwort unerwartet');
    return data;
  };
  // Weiterblättern, solange Confluence eine nächste Seite anbietet; die Schrittweite ist, was wirklich kommt.
  var count = 0, open = false;
  for (;;) {
    if (calls >= MESS_CALLS_MAX_) { open = true; break; }
    var data = get(count, MESS_LIMIT_, false);
    count += data.results.length;
    if (!data.results.length || !(data._links && data._links.next)) break;
  }
  var sample = [], seen = {};
  [0, Math.max(0, Math.floor(count / 2) - 12), Math.max(0, count - MESS_SAMPLE_)].forEach(function (at) {
    if (seen[at]) return;
    seen[at] = true;
    get(at, MESS_SAMPLE_, true).results.forEach(function (r) {
      var text = r.body && r.body.storage ? htmlToText_(r.body.storage.value).slice(0, RAG_PAGE_CHARS_) : '';
      sample.push({ source: 'confluence', title: r.title, body: text });
    });
  });
  return { count: count, open: open, sample: sample, calls: calls };
}

/** Abschnitte und Speicherbedarf einer Liste von Texten. */
function messChunks_(docs, cfg) {
  var chunks = 0, bytes = 0, pending = 0;
  docs.forEach(function (d) {
    var list = chunkDoc_(d, cfg);
    chunks += list.length;
    list.forEach(function (ch) { bytes += utf8Len_(ch.text) + utf8Len_(ch.heading || '') + 380; }); // 380: Vektor (256 Werte als Base64) und Klammern
    pending += utf8Len_(String(d.body || '')) + utf8Len_(String(d.title || '')) + 80;
  });
  return { docs: docs.length, chunks: chunks, bytes: bytes, pending: pending };
}

/**
 * Im Editor ausführen, BEVOR der Speicher gebaut wird: misst, wie groß Jira und Confluence wirklich sind, und rechnet
 * hoch, ob der Speicher im Drive dafür reicht. Liest nur (GET), schreibt nichts, bettet nichts ein. Jira wird ganz
 * gelesen (das geht schnell), Confluence wird gezählt und über Stichproben hochgerechnet.
 */
function groesseMessen() {
  var s = loadSettings(), cfg = chunkConfig_(s), lines = [], total = { chunks: 0, bytes: 0 }, out = { sources: [] };
  var fmt = function (n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); };
  var mb = function (b) { return (b / 1e6).toFixed(1).replace('.', ',') + ' MB'; };
  try {
    var issues = jiraSyncRows_(new JiraRestReader(s));
    var j = messChunks_(issues.map(function (i) { return { source: 'jira', title: i.summary, body: i.description }; }), cfg);
    total.chunks += j.chunks; total.bytes += j.bytes;
    out.sources.push({ source: 'jira', docs: j.docs, chunks: j.chunks, bytes: j.bytes, exact: true });
    lines.push('Jira: ' + fmt(j.docs) + ' Tickets, ' + fmt(j.chunks) + ' Abschnitte, ' + mb(j.bytes) + ' im Speicher (genau gezählt)');
  } catch (exc) {
    lines.push('Jira: nicht messbar (' + safeFetchMessage_(exc) + ')');
  }
  var fullCalls = 0;
  if (s.confluenceApiBase || (s.confluenceUrl && s.confluencePat)) {
    s.confluenceSpaces.forEach(function (space) {
      try {
        var m = messConfluence_(s, space), c = messChunks_(m.sample, cfg);
        if (!c.docs) { lines.push('Confluence ' + space + ': ' + fmt(m.count) + ' Seiten, keine Stichprobe lesbar'); return; }
        var f = m.count / c.docs, chunks = c.chunks * f, bytes = c.bytes * f;
        total.chunks += chunks; total.bytes += bytes;
        fullCalls += Math.ceil(m.count / 50);
        out.sources.push({ source: 'confluence', space: space, docs: m.count, chunks: Math.round(chunks), bytes: Math.round(bytes), exact: false, open: m.open, calls: m.calls });
        lines.push('Confluence ' + space + ': ' + (m.open ? 'mehr als ' : '') + fmt(m.count) + ' Seiten, rund ' + fmt(chunks) + ' Abschnitte, rund ' + mb(bytes) +
          ' im Speicher (hochgerechnet aus ' + c.docs + ' Seiten, im Schnitt ' + (c.chunks / c.docs).toFixed(1).replace('.', ',') + ' Abschnitte je Seite; ' + m.calls + ' Anfragen ans Portal)');
      } catch (exc) {
        lines.push('Confluence ' + space + ': nicht messbar (' + safeFetchMessage_(exc) + ')');
      }
    });
  } else {
    lines.push('Confluence: kein Zugang eingerichtet, nicht gemessen');
  }
  var runs = Math.max(1, Math.ceil(total.chunks / STORE_EMBED_RUN_EXPECT_));
  out.chunks = Math.round(total.chunks); out.bytes = Math.round(total.bytes); out.runs = runs;
  out.verdict = total.chunks <= 30000 ? 'passt' : total.chunks <= 80000 ? 'knapp' : 'zu_gross';
  lines.push('Zusammen: rund ' + fmt(total.chunks) + ' Abschnitte, rund ' + mb(total.bytes) + ' in etwa ' + Math.max(1, Math.ceil(total.bytes / STORE_FILE_FILL_)) + ' Dateien');
  lines.push('Aufbau: höchstens etwa ' + runs + ' Läufe (je Lauf rund ' + fmt(STORE_EMBED_RUN_EXPECT_) + ' Abschnitte oder mehr), also grob ' + fmt(runs * 6) + ' Minuten, läuft von selbst weiter');
  var takt = syncMinutes_(s), perDay = takt ? Math.round(1440 / takt) : 0;
  if (fullCalls) lines.push('Portal: ein Vollabgleich kostet etwa ' + fmt(fullCalls) + ' Anfragen, im Monat mit ' + (takt ? 'täglichem Vollabgleich und ' + perDay + ' Teilabgleichen am Tag' : 'einem Vollabgleich am Tag von Hand') + ' etwa ' +
    fmt(fullCalls * 30 + perDay * s.confluenceSpaces.length * 30) + ' von ' + fmt(STORE_MONTH_LIMIT_));
  lines.push(out.verdict === 'passt' ? 'ERGEBNIS: Das passt gut in den Drive-Speicher.'
    : out.verdict === 'knapp' ? 'ERGEBNIS: Das geht noch, aber jede Suche muss viel laden und wird spürbar langsamer. Bereiche eingrenzen oder später eine Vektor-Datenbank.'
      : 'ERGEBNIS: Das ist zu groß für den Drive-Speicher. Bereiche eingrenzen oder eine Vektor-Datenbank nehmen.');
  lines.forEach(function (l) { Logger.log(l); });
  out.lines = lines;
  return out;
}

// ---------- Woran erkennt man den Stream? ----------

var STREAM_FELD_NAMEN_ = /epic link|functionally responsible/i;

/** Ein Feldwert als kurzer Text. Personen werden nicht beim Namen genannt (das Protokoll wird weitergegeben). */
function streamFeldWert_(v) {
  if (v === null || v === undefined || v === '') return [];
  if (Array.isArray(v)) return v.reduce(function (a, x) { return a.concat(streamFeldWert_(x)); }, []);
  if (typeof v !== 'object') return [String(v)];
  if (v.emailAddress !== undefined || v.accountId !== undefined || (v.displayName !== undefined && v.key !== undefined)) return ['\u0000person:' + (v.key || v.name || v.displayName)];
  return [String(v.value || v.name || v.key || v.id || '?')];
}

/**
 * Im Editor ausführen: zeigt, in welchem Jira-Feld der Stream eines Tickets steht. Zählt für Komponente, Labels, Epic
 * Link und „Functionally Responsible“, wie viele Tickets das Feld gefüllt haben und welche Werte am häufigsten sind.
 * Liest nur (GET), schreibt nichts, nennt keine Personen.
 */
function streamFelderMessen() {
  var s = loadSettings(), base = requireUrl_(s.jiraUrl, 'JIRA_URL'), auth = { headers: bearer_(s.jiraPat) }, lines = [], out = { fields: [] };
  var all = requestJson('GET', base + '/rest/api/2/field', auth);
  var cands = [{ id: 'components', name: 'Komponente' }, { id: 'labels', name: 'Labels' }];
  (Array.isArray(all) ? all : []).forEach(function (f) { if (f && f.id && STREAM_FELD_NAMEN_.test(String(f.name))) cands.push({ id: String(f.id), name: String(f.name) }); });
  if (cands.length === 2) lines.push('Hinweis: Jira kennt kein Feld mit „Epic Link“ oder „Functionally Responsible“ im Namen.');
  var stats = cands.map(function (c) { return { id: c.id, name: c.name, filled: 0, values: {}, people: {} }; });
  var total = 0, seen = 0, params = { jql: s.jiraJql, maxResults: 500, fields: cands.map(function (c) { return c.id; }).join(',') };
  for (var start = 0; start < 5000;) {
    params.startAt = start;
    var data = requestJson('GET', base + '/rest/api/2/search', { headers: auth.headers, params: params });
    var rows = (data && data.issues) || [];
    total = parseInt(data && data.total, 10) || 0;
    rows.forEach(function (r) {
      seen += 1;
      stats.forEach(function (st) {
        var vals = streamFeldWert_((r.fields || {})[st.id]);
        if (!vals.length) return;
        st.filled += 1;
        vals.forEach(function (v) { if (v.charAt(0) === '\u0000') st.people[v] = (st.people[v] || 0) + 1; else st.values[v] = (st.values[v] || 0) + 1; });
      });
    });
    if (!rows.length || seen >= total) break;
    start += rows.length; // begrenzt Jira die Seitengröße, geht es dort weiter, wo die Antwort aufhörte
  }
  // Epics beim Namen nennen: der Schlüssel allein sagt nichts über den Stream.
  var epicNames = {};
  stats.forEach(function (st) {
    if (!/epic link/i.test(st.name)) return;
    var keys = sortBy(Object.keys(st.values), function (k) { return [-st.values[k], k]; }).slice(0, 25).filter(function (k) { return /^[A-Z][A-Z0-9_]*-\d+$/.test(k); });
    if (!keys.length) return;
    var d = requestJson('GET', base + '/rest/api/2/search', { headers: auth.headers, params: { jql: 'key in (' + keys.join(',') + ')', maxResults: 50, fields: 'summary' } });
    ((d && d.issues) || []).forEach(function (r) { epicNames[r.key] = String((r.fields || {}).summary || ''); });
  });
  lines.unshift('Stream-Felder: ' + seen + ' von ' + total + ' Tickets gelesen (' + s.jiraJql + ').');
  stats.forEach(function (st) {
    var keys = sortBy(Object.keys(st.values), function (k) { return [-st.values[k], k]; }), people = Object.keys(st.people).length;
    var top = keys.slice(0, 25).map(function (k) { return (epicNames[k] ? k + ' „' + epicNames[k].slice(0, 60) + '“' : k.slice(0, 60)) + ' ' + st.values[k]; });
    out.fields.push({ id: st.id, name: st.name, filled: st.filled, distinct: keys.length + people, people: people });
    lines.push(st.name + ' (' + st.id + '): gefüllt bei ' + st.filled + ' von ' + seen + ' Tickets (' + (seen ? Math.round(100 * st.filled / seen) : 0) + ' %), ' +
      (keys.length + people) + ' verschiedene Werte' + (people ? ', davon ' + people + ' Personen (nicht genannt)' : '') + (top.length ? '\n  ' + top.join('\n  ') : ''));
  });
  Logger.log(lines.join('\n'));
  out.lines = lines; out.seen = seen; out.total = total;
  return out;
}

// ---------- aus dem früheren Mess-Code übernommen (Betrieb braucht sie) ----------

var EVAL_FILE_ = 'reqalign-eval.json';
function evalHistory_(store) {
  var h = store.read_(EVAL_FILE_);
  return h && Array.isArray(h.runs) ? h : { v: 1, runs: [] };
}

/** Baseline: der zuletzt als Baseline markierte Lauf, sonst der erste. */
function evalBaseline_(hist) {
  var marked = hist.runs.filter(function (r) { return r.baseline; });
  return marked.length ? marked[marked.length - 1] : hist.runs[0] || null;
}

/** Für die Seite „Daten“: Baseline, letzter und vorletzter Lauf. */
function evalSummary_(store) {
  var hist = evalHistory_(store);
  if (!hist.runs.length) return null;
  var last = hist.runs[hist.runs.length - 1], prev = hist.runs.length > 1 ? hist.runs[hist.runs.length - 2] : null;
  return { baseline: evalBaseline_(hist), last: last, prev: prev, runs: hist.runs.length };
}
