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

/** Aus APPROX_QUANTILES(x, 100): 101 Werte, Index = Perzentil. */
function quantilesFromArray_(q) {
  var out = { max: q.length ? q[q.length - 1] : 0 };
  EDA_PS_.forEach(function (p) { out['p' + p] = q.length > p ? q[p] : 0; });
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
  var built = c.retriever.build_();
  RAG_SOURCES_.forEach(function (src) {
    var docs = built.docs.filter(function (d) { return d.source === src; });
    var counts = edaCounts_(docs);
    counts.source = src;
    sources.push(counts);
    samples[src] = docs.slice(0, EDA_SAMPLE_[src] * 4);
    var mine = built.chunks.filter(function (ch) { return ch.doc.source === src; });
    if (mine.length) chunkState.push({ source: src, chunks: mine.length, docs: docs.length, embedded: mine.length,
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
