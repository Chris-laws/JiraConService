/**
 * Suche auf dem Index (Index.gs). Vier Wege, jeder findet Kandidaten (Tickets/Seiten):
 *
 *   Bedeutung    Vektor der Anfrage (Aufgabentyp RETRIEVAL_QUERY) gegen die Abschnitte, nur in den nächsten Gruppen (IVF)
 *   Karte        derselbe Vektor gegen die Karten (Kurzfassung des Anliegens je Ticket)
 *   Stichwörter  BM25 über Titel, Karte und Text je Ticket/Seite, deutsche Komposita auch in Teilen
 *   Schlüssel    Ticket-Schlüssel in der Anfrage (ABC-123): das Ticket selbst und Seiten, die es nennen
 *
 * Zusammenführen: Jeder Weg behält seine besten Kandidaten sicher (geschützte Plätze), der Rest wird nach
 * Reciprocal Rank Fusion aufgefüllt. So verdrängt ein starker Weg die Funde eines anderen nicht. Je Ticket/Seite
 * zählt ein Platz; mitgegeben werden der beste Abschnitt nach Bedeutung und der beste nach Stichwörtern.
 *
 * Der Vektor der Anfrage passt nur zu einem Index derselben Embedding-Version. Fällt Vertex aus oder passt die
 * Version nicht, sucht nur der Weg über die Stichwörter, mit Hinweis; falsche Vergleiche gibt es nicht.
 *
 * Ergebnis wie bisher: {rows: [{chunk_id, source, doc_id, chunk_no, heading, text, rrf, lead, lex, cov, vec, card,
 * card_sim, title, url, status, stream, epic, space, updated}], vector, lexical, terms, embedder, timing, trace}.
 */

var RAG_POOL_ = 60;              // so weit zählt der Rang je Weg
var RAG_RERANK_ = 60;            // so viele Tickets/Seiten gehen an den Reranker
var RAG_RRF_K_ = 60;             // Konstante der Reciprocal Rank Fusion
var RAG_LEX_WEIGHT_ = 1;         // Gewichte beim Auffüllen
var RAG_VEC_WEIGHT_ = 2;
var RAG_CARD_WEIGHT_ = 1.5;
var RAG_PROTECT_ = { vec: 30, card: 20, lex: 10, lexShort: 20 }; // sichere Plätze je Weg (kurze Stichwort-Anfragen: mehr für Stichwörter)
var RAG_SHORT_TERMS_ = 4;        // bis zu so vielen Wörtern gilt eine Anfrage als kurz
var RAG_TERM_SHARE_MAX_ = 0.4;   // Wörter in mehr als diesem Anteil aller Tickets/Seiten tragen nichts bei
var RAG_KEY_ = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;

/** Reciprocal Rank Fusion (0 = nicht unter den Kandidaten dieses Wegs). */
function ragFuse_(lexRank, vecRank, wl, wv, cardRank, wc) {
  var f = function (rank, w) { return rank ? w / (RAG_RRF_K_ + rank) : 0; };
  return f(lexRank, wl) + f(vecRank, wv) + f(cardRank || 0, wc || 0);
}

function IndexRetriever(c) { this.c = c; this.segs = null; }

/** Haupt-Index und Delta (Drive) oder ein Index im Speicher (Testdaten, Live ohne Drive-Speicher). */
IndexRetriever.prototype.segments_ = function () {
  if (this.segs) return this.segs;
  var c = this.c, t0 = Date.now(), segs = [];
  if (c.store) {
    var act = ixActive_(c.store);
    if (!act) throw new SourceUnavailable('Der Suchindex ist noch nicht gebaut. Er entsteht beim nächsten Abgleich, sofort im Editor mit indexAktualisieren.');
    segs.push({ m: act.main, view: new IxView(act.main, new IxDriveSource(act.main)), mask: {} });
    if (act.delta) segs.push({ m: act.delta.manifest, view: new IxView(act.delta.manifest, new IxMemorySource(act.delta.files)), mask: {} });
    var hide = {};
    act.gone.forEach(function (k) { hide[k] = true; });
    if (act.delta) segs[1].view.meta().key.forEach(function (k) { hide[k] = true; });
    segs[0].mask = hide; // im Haupt-Index verdeckt: geändert (steht im Delta) oder entfernt
  } else {
    var b = new MemoryRetriever(c).build_(), byKey = {}, docs = [];
    b.chunks.forEach(function (ch) {
      var key = ch.doc.source + ':' + ch.doc.id, d = byKey[key];
      if (!d) {
        d = byKey[key] = { source: ch.doc.source, id: ch.doc.id, title: ch.doc.title, url: ch.doc.url, status: ch.doc.status, stream: ch.doc.stream,
          epic: ch.doc.epic, space: ch.doc.space, updated: ch.doc.updated, chunks: [], terms: [] };
        docs.push(d);
      }
      d.chunks.push({ no: ch.chunk_no, heading: ch.heading, text: ch.text, vec: ch.vec });
      Array.prototype.push.apply(d.terms, ch.terms);
    });
    var a = ixAssemble_(docs, { ver: 'memory', emb: c.embedder.version(), lexShards: 8, contShards: 8, raw: true });
    segs.push({ m: a.manifest, view: new IxView(a.manifest, new IxMemorySource(a.files)), mask: {} });
  }
  this.loadMs = Date.now() - t0;
  this.segs = segs;
  return segs;
};

IndexRetriever.prototype.search = function (text, opts) {
  opts = opts || {};
  var c = this.c, t0 = Date.now(), segs = this.segments_(), tSeg = Date.now();
  var sources = opts.sources || RAG_SOURCES_, skip = {};
  (opts.exclude || []).forEach(function (k) { skip[k] = true; }); // z. B. 'jira:ABC-1' (Bewertung: sich selbst nicht finden)
  var qTerms = distinct_(tokens(text)).slice(0, 64);
  var main = segs[0].m, notes = [];
  // Vektor der Anfrage, nur wenn er zum Index passt
  var q = null, tq = Date.now();
  if (main.dims && main.emb && main.emb === c.embedder.version()) {
    try {
      var raw = c.embedder.embed([String(text)], EMB_TASK_QUERY_)[0];
      if (c.embedder.version() === main.emb && raw && raw.length === main.dims) q = ixNormalize_(raw);
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable)) throw exc;
    }
  }
  if (main.dims && !q) notes.push('Suche nach Bedeutung gerade nicht möglich, nur nach Stichwörtern.');
  if (main.waiting) notes.push('Der Suchindex wird gerade aufgebaut: ' + (main.total - main.waiting) + ' von ' + main.total + ' Tickets/Seiten sind schon durchsuchbar.');
  var tEmbed = Date.now() - tq;
  var cand = {}, list = [];
  var get = function (seg, i) {
    var meta = seg.view.meta(), key = meta.key[i], d = cand[key];
    if (!d) { d = cand[key] = { key: key, seg: seg, i: i, lex: null, cov: 0, vec: null, vecNo: null, card: null, meta: false }; list.push(d); }
    return d;
  };
  var allowed = function (seg, i) {
    var meta = seg.view.meta(), key = meta.key[i];
    return sources.indexOf(meta.src[i]) >= 0 && !skip[key] && !seg.mask[key];
  };
  // Stichwörter: BM25 je Ticket/Seite
  var tl = Date.now(), N = 0;
  segs.forEach(function (seg) { N += seg.m.docs; });
  var post = segs.map(function (seg) { return seg.view.lex(qTerms); }), df = {};
  qTerms.forEach(function (t) {
    df[t] = 0;
    post.forEach(function (p) { if (p[t]) df[t] += p[t].split(' ').length; });
  });
  var useTerms = qTerms.filter(function (t) { return df[t] > 0 && df[t] <= Math.max(3, N * RAG_TERM_SHARE_MAX_); });
  segs.forEach(function (seg, si) {
    var meta = seg.view.meta(), avgdl = main.avgdl || 1, hits = {};
    useTerms.forEach(function (t) {
      if (!post[si][t]) return;
      var idf = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5));
      post[si][t].split(' ').forEach(function (p) {
        var c2 = p.indexOf(':'), i = Number(p.slice(0, c2)), tf = Number(p.slice(c2 + 1));
        if (!allowed(seg, i)) return;
        var h = hits[i] || (hits[i] = { s: 0, n: 0 });
        h.s += idf * tf * (IX_BM25_K1_ + 1) / (tf + IX_BM25_K1_ * (1 - IX_BM25_B_ + IX_BM25_B_ * meta.len[i] / avgdl));
        h.n += 1;
      });
    });
    Object.keys(hits).forEach(function (i) {
      var d = get(seg, Number(i));
      d.lex = hits[i].s;
      d.cov = qTerms.length ? hits[i].n / qTerms.length : 0;
    });
  });
  var tLex = Date.now() - tl;
  // Bedeutung: Abschnitte und Karten in den Gruppen nahe der Anfrage
  var td = Date.now(), scanned = 0;
  if (q) {
    segs.forEach(function (seg) {
      var m = seg.m;
      if (!m.items) return;
      var order = [0];
      if (m.groups > 1) {
        var cent = seg.view.centroids(), gs = [];
        for (var g = 0; g < m.groups; g++) gs.push([ixDot_(cent, g * m.dims, q, 0, m.dims), g]);
        gs.sort(function (a, b) { return b[0] - a[0]; });
        order = gs.map(function (x) { return x[1]; });
      }
      var at = 0, seen = 0, docsHit = {}, nDocs = 0;
      var scan = function (count) {
        var take = order.slice(at, at + count);
        at += take.length;
        seg.view.partitions(take).forEach(function (p) {
          for (var k = 0; k < p.ids.length; k++) {
            var id = p.ids[k], i = Math.floor(id / 1024), no = id % 1024;
            if (!allowed(seg, i)) continue;
            var sim = ixDot_(p.vecs, k * m.dims, q, 0, m.dims), d = get(seg, i);
            if (no === IX_CARD_NO_) { if (d.card === null || sim > d.card) d.card = sim; }
            else if (d.vec === null || sim > d.vec || (sim === d.vec && no < d.vecNo)) { d.vec = sim; d.vecNo = no; }
            if (!docsHit[i]) { docsHit[i] = true; nDocs += 1; }
          }
          seen += p.ids.length;
        });
      };
      // mindestens IX_NPROBE_ Gruppen und IX_MIN_SCAN_ aller Vektoren; reicht es nicht für genug Kandidaten, weitere Gruppen
      var first = 0, sum = 0;
      while (first < order.length && (first < IX_NPROBE_ || sum < m.items * IX_MIN_SCAN_)) { sum += (m.sizes || [])[order[first]] || 0; first += 1; }
      scan(Math.max(1, first));
      while (at < order.length && nDocs < RAG_POOL_ * 2) scan(4);
      scanned += seen;
    });
  }
  var tDense = Date.now() - td;
  // Ticket-Schlüssel in der Anfrage
  var keys = distinct_(String(text).match(RAG_KEY_) || []);
  if (keys.length) {
    segs.forEach(function (seg) {
      var meta = seg.view.meta();
      for (var i = 0; i < meta.key.length; i++) {
        if (!allowed(seg, i)) continue;
        if ((meta.src[i] === 'jira' && keys.indexOf(meta.id[i]) >= 0) || (meta.jk[i] && meta.jk[i].some(function (k) { return keys.indexOf(k) >= 0; }))) get(seg, i).meta = true;
      }
    });
  }
  // Zusammenführen: Rang je Weg, geschützte Plätze, Rest nach RRF
  var tf0 = Date.now(), ranks = {};
  ['lex', 'vec', 'card'].forEach(function (route) {
    var r = sortBy(list.filter(function (d) { return d[route] !== null; }), function (d) { return [-d[route], d.key]; });
    r.forEach(function (d, n) { d[route + 'Rank'] = n < RAG_POOL_ ? n + 1 : 0; });
    ranks[route] = r;
  });
  list.forEach(function (d) {
    d.rrf = ragFuse_(d.lexRank, d.vecRank, RAG_LEX_WEIGHT_, RAG_VEC_WEIGHT_, d.cardRank, RAG_CARD_WEIGHT_) + (d.meta ? 1 : 0);
  });
  var chosen = {}, pick = [];
  var take = function (d) { if (!chosen[d.key]) { chosen[d.key] = true; pick.push(d); } };
  list.filter(function (d) { return d.meta; }).forEach(take);
  var lexProtect = qTerms.length <= RAG_SHORT_TERMS_ ? RAG_PROTECT_.lexShort : RAG_PROTECT_.lex;
  ranks.vec.slice(0, RAG_PROTECT_.vec).forEach(take);
  ranks.card.slice(0, RAG_PROTECT_.card).forEach(take);
  ranks.lex.slice(0, lexProtect).forEach(take);
  sortBy(list.filter(function (d) { return d.rrf > 0; }), function (d) { return [-d.rrf, d.key]; }).forEach(function (d) { if (pick.length < RAG_RERANK_) take(d); });
  pick = sortBy(pick, function (d) { return [-d.rrf, d.key]; });
  var tFuse = Date.now() - tf0;
  // Abschnitte der Kandidaten laden: der beste nach Bedeutung und der beste nach Stichwörtern
  var tc = Date.now(), qSet = {}, rows = [];
  qTerms.forEach(function (t) { qSet[t] = true; });
  var bySeg = segs.map(function () { return []; });
  pick.forEach(function (d) { bySeg[segs.indexOf(d.seg)].push(d.key); });
  var content = {};
  segs.forEach(function (seg, si) { if (bySeg[si].length) { var got = seg.view.content(bySeg[si]); Object.keys(got).forEach(function (k) { content[k] = got[k]; }); } });
  pick.forEach(function (d) {
    var meta = d.seg.view.meta(), i = d.i, chunks = content[d.key] || [];
    var byNo = function (no) { for (var k = 0; k < chunks.length; k++) if (chunks[k][0] === no) return chunks[k]; return null; };
    var lexBest = null, lexBestN = 0;
    chunks.forEach(function (ch) {
      var n = 0, seenT = {};
      termsOf_((ch[1] ? ch[1] + '\n' : '') + ch[2]).forEach(function (t) { if (qSet[t] && !seenT[t]) { seenT[t] = true; n += 1; } });
      if (n > lexBestN) { lexBestN = n; lexBest = ch; }
    });
    var lead = d.vecNo !== null ? byNo(d.vecNo) : null;
    if (!lead) lead = lexBest || chunks[0] || null;
    var second = lexBest && lead && lexBest[0] !== lead[0] ? lexBest : null;
    var base = { source: meta.src[i], doc_id: meta.id[i], title: meta.title[i], url: meta.url[i], status: meta.st[i], res: meta.res[i],
      stream: meta.sr[i], epic: meta.ep[i], space: meta.sp[i], updated: meta.up[i] ? new Date(meta.up[i]) : null, card: meta.card[i] || '',
      card_sim: d.card, rrf: d.rrf, lex: d.lex, cov: d.cov };
    [lead, second].forEach(function (ch, n) {
      if (!ch && n > 0) return;
      var row = {};
      Object.keys(base).forEach(function (k) { row[k] = base[k]; });
      row.chunk_id = d.key + '#' + (ch ? ch[0] : 0);
      row.chunk_no = ch ? ch[0] : 0;
      row.heading = ch ? ch[1] : '';
      row.text = ch ? ch[2] : (meta.card[i] || meta.title[i]);
      row.lead = n === 0;
      row.vec = ch && d.vecNo !== null && ch[0] === d.vecNo ? d.vec : null;
      rows.push(row);
    });
  });
  var tContent = Date.now() - tc;
  // Für die Diagnose: Rang jedes Kandidaten je Weg (über alles Durchsuchte, nicht nur die ersten 60)
  var trace = null;
  if (opts.trace) {
    trace = {};
    ['lex', 'vec', 'card'].forEach(function (route) {
      var seen = {};
      ranks[route].forEach(function (d, n) { seen[d.key] = { rank: n + 1, score: d[route] }; });
      trace[route] = seen;
    });
  }
  var load = 0, files = 0, hitsC = 0, parse = 0;
  segs.forEach(function (seg) { load += seg.view.timing.load; files += seg.view.timing.files; hitsC += seg.view.timing.cache_hits; parse += seg.view.timing.parse; });
  var timing = { docs: N, vectors_scanned: scanned, index: this.loadMs || 0, build: (tSeg - t0) + load, embed: tEmbed, lexical: tLex, dense: tDense,
    fuse: tFuse, content: tContent, files: files, cache_hits: hitsC, parse: parse };
  timing.score = Math.max(0, Date.now() - t0 - timing.build - tEmbed);
  if (notes.length) notes.forEach(function (x) { if (c.notices.indexOf(x) < 0) c.notices.push(x); });
  return { rows: rows, vector: !!q, lexical: qTerms.length > 0, terms: qTerms.length, embedder: c.embedder.name, timing: timing, trace: trace,
    candidates: pick.map(function (d) { return d.key; }) };
};

/** Volle Texte einzelner Tickets (Vorbilder für die Formulierung), aus den Abschnitten im Index. */
IndexRetriever.prototype.issueTexts = function (keys) {
  var segs = this.segments_(), out = [], want = keys.map(function (k) { return 'jira:' + k; });
  want.forEach(function (key) {
    for (var s = segs.length - 1; s >= 0; s--) {
      var meta = segs[s].view.meta(), i = meta.pos[key];
      if (i === undefined || segs[s].mask[key]) continue;
      var chunks = segs[s].view.content([key])[key] || [], last = '';
      var body = chunks.map(function (ch) {
        var t = ch[3] && ch[3].length ? storeMarkHeadings_(ch[2], ch[3], 'jira') : (ch[1] && ch[1] !== last ? 'h3. ' + ch[1] + '\n' : '') + ch[2];
        last = ch[1];
        return t;
      }).join('\n\n');
      out.push({ id: meta.id[i], title: meta.title[i], body: body });
      break;
    }
  });
  return out;
};
