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

var RAG_POOL_ = 60;              // so weit zählt der Rang je Weg (100 auf QAS 08.12. abgelehnt: Stream-Zuordnung schlechter)
var RAG_RERANK_ = 60;            // so viele Tickets/Seiten gehen an den Reranker (100 auf QAS 08.12. abgelehnt)
var RAG_RRF_K_ = 60;             // Konstante der Reciprocal Rank Fusion
var RAG_LEX_WEIGHT_ = 1;         // Gewichte beim Auffüllen
var RAG_VEC_WEIGHT_ = 2;
var RAG_CARD_WEIGHT_ = 1.5;
var RAG_PROTECT_ = { vec: 30, card: 20, lex: 10, lexShort: 20 }; // sichere Plätze je Weg (kurze Stichwort-Anfragen: mehr für Stichwörter)
var RAG_SHORT_TERMS_ = 4;        // bis zu so vielen Wörtern gilt eine Anfrage als kurz
var RAG_TERM_SHARE_MAX_ = 0.4;   // Wörter in mehr als diesem Anteil aller Tickets/Seiten tragen nichts bei
var RAG_KEY_ = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;
var RAG_KEY_MENTIONS_ = 5;       // so viele Seiten/Tickets, die einen genannten Schlüssel nur erwähnen, kommen sicher in die Kandidaten
var RAG_RRF_MIN_ = 15;           // so viele Plätze nach RRF (von allen Wegen gestützt) gibt es immer, auch wenn die geschützten Plätze voll sind

/** Reciprocal Rank Fusion (0 = nicht unter den Kandidaten dieses Wegs). */
function ragFuse_(lexRank, vecRank, wl, wv, cardRank, wc) {
  var f = function (rank, w) { return rank ? w / (RAG_RRF_K_ + rank) : 0; };
  return f(lexRank, wl) + f(vecRank, wv) + f(cardRank || 0, wc || 0);
}

/**
 * Schwächster Wert, der unter den besten RAG_POOL_ eines Vektor-Wegs (Abschnitte, Karten) noch zählt. Solange ein
 * Weg weniger Kandidaten hat, -Infinity (weitersuchen). Karten zählen nur, wenn der Index welche hat.
 */
function ixPoolFloor_(list, seg) {
  var floor = Infinity, withCards = (seg.m.cards || 0) > 0;
  [['vec', true], ['card', withCards]].forEach(function (r) {
    if (!r[1]) return;
    var vals = [];
    for (var i = 0; i < list.length; i++) if (list[i][r[0]] !== null) vals.push(list[i][r[0]]);
    if (vals.length < RAG_POOL_) { floor = -Infinity; return; }
    vals.sort(function (a, b) { return b - a; });
    floor = Math.min(floor, vals[RAG_POOL_ - 1]);
  });
  return floor === Infinity ? -Infinity : floor;
}

/** Gültiger Bestand für BM25: Zahl, mittlere Länge (Haupt-Index ohne verdeckte Einträge, plus Delta). */
function ixLiveStats_(segs) {
  var N = 0, len = 0;
  segs.forEach(function (seg) {
    var meta = seg.view.meta();
    for (var i = 0; i < meta.key.length; i++) {
      if (seg.mask[meta.key[i]]) continue;
      N += 1; len += meta.len[i];
    }
  });
  return { N: N, avgdl: N ? len / N : 1 };
}

/** Embedder für die Anfrage, passend zur Embedding-Version des Index (auch während einer Umstellung). null: keiner. */
function ixQueryEmbedder_(c, emb) {
  if (c.embedder.version() === emb) return c.embedder;
  if (/^hashing@/.test(emb)) { var h = new HashingEmbedder(); return h.version() === emb ? h : null; }
  var m = /^(.+)@(\d+)\/qd1$/.exec(String(emb)), s = c.settings;
  if (!m || !s.vertexProjectId) return null;
  if (!c.queryEmbedders) c.queryEmbedders = {};
  return c.queryEmbedders[emb] || (c.queryEmbedders[emb] = new VertexEmbedder(s.vertexProjectId, s.vertexLocation, m[1], Number(m[2])));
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
  // Die Anfrage wird mit genau dem Modell eingebettet, mit dem der aktive Index gebaut ist. Während einer Umstellung
  // (neues Modell in den Einstellungen, Index wartet noch) ist das das alte Modell, danach das neue.
  var q = null, tq = Date.now(), qe = main.dims && main.emb ? ixQueryEmbedder_(c, main.emb) : null;
  if (qe) {
    try {
      var raw = qe.embed([String(text)], EMB_TASK_QUERY_)[0];
      if (qe.version() === main.emb && raw && raw.length === main.dims) q = ixNormalize_(raw);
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
  // Zugriffsschutz (Access.gs) vor allem anderen: gilt für jede Fassung, auch nach indexZurueck und aus dem Cache
  // Pro Segment und Anfrage genau eine Prüfung je Dokument. Keine nutzerübergreifenden Berechtigungsdaten.
  var access = c.access, permits = new Map(), currentSeg, flags, metaNow;
  var allowed = function (seg, i) {
    if (seg !== currentSeg) {
      currentSeg = seg; metaNow = seg.view.meta();
      flags = permits.get(seg);
      if (!flags) { flags = new Uint8Array(metaNow.key.length); permits.set(seg, flags); }
    }
    if (!flags[i]) {
      var key = metaNow.key[i];
      flags[i] = !seg.mask[key] && !skip[key] && sources.indexOf(metaNow.src[i]) >= 0 &&
        access.allows(metaNow.src[i], metaNow.id[i], metaNow.sp[i]) ? 1 : 2;
    }
    return flags[i] === 1;
  };
  // Stichwörter: BM25 je Ticket/Seite
  // Statistik (Zahl der Tickets/Seiten, Dokumentfrequenz, mittlere Länge) über den gültigen Bestand: Haupt-Index ohne
  // verdeckte Einträge plus Delta. So bewertet BM25 dasselbe Ticket gleich, ob es im Haupt-Index oder im Delta steht.
  var tl = Date.now(), stats = (this.liveStatsFor_ === segs && this.liveStats_) || (this.liveStatsFor_ = segs, this.liveStats_ = ixLiveStats_(segs)), N = stats.N, avgdl = stats.avgdl;
  var post = segs.map(function (seg) { return seg.view.lex(qTerms); }), df = {};
  qTerms.forEach(function (t) {
    df[t] = 0;
    post.forEach(function (p, si) {
      if (!p[t]) return;
      var keysHere = segs[si].view.meta().key, mask = segs[si].mask;
      p[t].split(' ').forEach(function (x) { if (!mask[keysHere[Number(x.slice(0, x.indexOf(':')))]]) df[t] += 1; });
    });
  });
  var useTerms = qTerms.filter(function (t) { return df[t] > 0 && df[t] <= Math.max(3, N * RAG_TERM_SHARE_MAX_); });
  segs.forEach(function (seg, si) {
    var meta = seg.view.meta(), hits = {};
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
  var td = Date.now(), scanned = 0, ivf = { groups: 0, probed: 0, pruned: 0, budget: false, exact: !!opts.exact };
  if (q) {
    segs.forEach(function (seg) {
      var m = seg.m;
      if (!m.items) return;
      var at = 0, seen = 0, docs = new Array(seg.view.meta().key.length);
      var scan = function (take) {
        seg.view.partitions(take).forEach(function (p) {
          for (var k = 0; k < p.ids.length; k++) {
            var id = p.ids[k], i = Math.floor(id / 1024), no = id % 1024;
            if (!allowed(seg, i)) continue;
            var sim = ixDot_(p.vecs, k * m.dims, q, 0, m.dims), d = docs[i] || (docs[i] = get(seg, i));
            if (no === IX_CARD_NO_) { if (d.card === null || sim > d.card) d.card = sim; }
            else if (d.vec === null || sim > d.vec || (sim === d.vec && no < d.vecNo)) { d.vec = sim; d.vecNo = no; }
          }
          seen += p.ids.length;
        });
      };
      var plan = ixProbePlan_(seg, q, opts.exact);
      ivf.groups += plan.order.length;
      // Erst die sicheren Gruppen, dann so lange weiter, wie eine Gruppe nach ihrer Schranke noch etwas unter die
      // besten RAG_POOL_ bringen könnte (Schwelle = schwächster Platz je Weg), bis zum Suchbudget.
      scan(plan.order.slice(0, plan.first));
      at = plan.first;
      while (at < plan.order.length) {
        var theta = ixPoolFloor_(list, seg);
        if (!opts.exact && plan.bound[at] < theta - IX_BOUND_SLACK_) { ivf.pruned += plan.order.length - at; break; }
        if (!opts.exact && seen >= m.items * IX_MAX_SCAN_) { ivf.budget = true; ivf.pruned += plan.order.length - at; break; }
        var step = plan.order.slice(at, at + 4);
        at += step.length;
        scan(step);
      }
      ivf.probed += at;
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
        // Das genannte Ticket selbst steht immer vorn. Was es nur erwähnt (Seiten, andere Tickets), bekommt höchstens
        // RAG_KEY_MENTIONS_ Plätze unter den Kandidaten und keinen Vorrang: sonst verdrängen lange Listen von Erwähnungen
        // das eigentliche Ergebnis (Duplikat-Anfragen enthalten oft Ticketnummern).
        if (meta.src[i] === 'jira' && keys.indexOf(meta.id[i]) >= 0) get(seg, i).meta = true;
        else if (meta.jk[i] && meta.jk[i].some(function (k) { return keys.indexOf(k) >= 0; })) get(seg, i).mention = true;
      }
    });
  }
  // Zusammenführen: Rang je Weg, geschützte Plätze, Rest nach RRF
  var tf0 = Date.now(), ranks = {};
  ['lex', 'vec', 'card'].forEach(function (route) {
    // Kein neues Schlüsselpaar und keine rekursive Sortierung je Vergleich.
    var r = list.filter(function (d) { return d[route] !== null; }).sort(function (a,b) {
      return b[route] - a[route] || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    });
    r.forEach(function (d, n) { d[route + 'Rank'] = n < RAG_POOL_ ? n + 1 : 0; });
    ranks[route] = r;
  });
  list.forEach(function (d) {
    d.rrf = ragFuse_(d.lexRank, d.vecRank, RAG_LEX_WEIGHT_, RAG_VEC_WEIGHT_, d.cardRank, RAG_CARD_WEIGHT_) + (d.meta ? 1 : 0);
  });
  var chosen = {}, pick = [];
  var take = function (d) { if (!chosen[d.key]) { chosen[d.key] = true; pick.push(d); } };
  if (opts.legacy) {
    // Vergleichsbasis (Messung): Zusammenführung wie vor dem Index, nur Stichwörter und Abschnitte nach RRF, ohne
    // Karten, ohne Schlüssel-Weg und ohne geschützte Plätze
    list.forEach(function (d) { d.rrf = ragFuse_(d.lexRank, d.vecRank, RAG_LEX_WEIGHT_, RAG_VEC_WEIGHT_); d.meta = false; });
  } else {
    list.filter(function (d) { return d.meta; }).forEach(take);
    sortBy(list.filter(function (d) { return d.mention && !d.meta; }), function (d) { return [-d.rrf, d.key]; }).slice(0, RAG_KEY_MENTIONS_).forEach(take);
    var lexProtect = qTerms.length <= RAG_SHORT_TERMS_ ? RAG_PROTECT_.lexShort : RAG_PROTECT_.lex;
    ranks.vec.slice(0, RAG_PROTECT_.vec).forEach(take);
    ranks.card.slice(0, RAG_PROTECT_.card).forEach(take);
    ranks.lex.slice(0, lexProtect).forEach(take);
  }
  // Auffüllen nach RRF bis RAG_RERANK_, mindestens aber RAG_RRF_MIN_ Plätze über die geschützten hinaus: ein Treffer, den
  // alle Wege stützen, aber keiner ganz vorn hat (z. B. Rang 35, 25 und 15), fiele sonst heraus. Treffer über
  // Ticket-Schlüssel und die geschützten Plätze zählen immer.
  var fillTo = opts.legacy ? RAG_RERANK_ : Math.max(RAG_RERANK_, pick.length + RAG_RRF_MIN_);
  sortBy(list.filter(function (d) { return d.rrf > 0; }), function (d) { return [-d.rrf, d.key]; }).forEach(function (d) { if (pick.length < fillTo) take(d); });
  pick = sortBy(pick, function (d) { return [d.meta ? 0 : 1, -d.rrf, d.key]; });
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
      card_sim: d.card, rrf: d.rrf, lex: d.lex, cov: d.cov, by_key: !!d.meta };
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
      ranks[route].forEach(function (d, n) { seen[d.key] = route === 'vec' ? { rank: n + 1, score: d[route], no: d.vecNo } : { rank: n + 1, score: d[route] }; });
      trace[route] = seen;
    });
  }
  var load = 0, files = 0, hitsC = 0, parse = 0;
  segs.forEach(function (seg) { load += seg.view.timing.load; files += seg.view.timing.files; hitsC += seg.view.timing.cache_hits; parse += seg.view.timing.parse; });
  var timing = { docs: N, vectors_scanned: scanned, ivf: ivf, index: this.loadMs || 0, build: (tSeg - t0) + load, embed: tEmbed, lexical: tLex, dense: tDense,
    fuse: tFuse, content: tContent, files: files, cache_hits: hitsC, parse: parse };
  timing.score = Math.max(0, Date.now() - t0 - timing.build - tEmbed);
  if (notes.length) notes.forEach(function (x) { if (c.notices.indexOf(x) < 0) c.notices.push(x); });
  return { rows: rows, vector: !!q, qvec: q, emb: main.emb || '', lexical: qTerms.length > 0, terms: qTerms.length, embedder: c.embedder.name, timing: timing, trace: trace,
    candidates: pick.map(function (d) { return d.key; }),
    dense: opts.trace ? ranks.vec.slice(0, RAG_POOL_).map(function (d) { return d.key; }) : null };
};

/**
 * Ursprünglicher Zusammenhang einer Fundstelle: der Abschnitt mit seinen Nachbarn (span davor und danach) aus
 * demselben Ticket oder derselben Seite. Liefert {chunk_id: text}; gesperrte oder verschwundene Dokumente fehlen.
 */
IndexRetriever.prototype.context = function (rows, span) {
  var self = this, segs = this.segments_(), out = {}, byKey = {};
  span = span === undefined ? 1 : span;
  rows.forEach(function (r) { (byKey[r.source + ':' + r.doc_id] = byKey[r.source + ':' + r.doc_id] || []).push(r); });
  Object.keys(byKey).forEach(function (key) {
    for (var s = segs.length - 1; s >= 0; s--) {
      var meta = segs[s].view.meta(), i = meta.pos[key];
      if (i === undefined) continue;
      if (segs[s].mask[key] || !self.c.access.allows(meta.src[i], meta.id[i], meta.sp[i])) break;
      var chunks = segs[s].view.content([key])[key] || [];
      byKey[key].forEach(function (r) {
        var last = '', parts = chunks.filter(function (ch) { return Math.abs(ch[0] - r.chunk_no) <= span; }).map(function (ch) {
          var t = (ch[1] && ch[1] !== last ? ch[1] + ':\n' : '') + ch[2];
          last = ch[1];
          return t;
        });
        if (parts.length) out[r.chunk_id] = parts.join('\n');
      });
      break;
    }
  });
  return out;
};

/** Volle Texte einzelner Tickets (Vorbilder für die Formulierung), aus den Abschnitten im Index. */
IndexRetriever.prototype.issueTexts = function (keys) {
  var self = this, segs = this.segments_(), out = [], want = keys.map(function (k) { return 'jira:' + k; });
  want.forEach(function (key) {
    for (var s = segs.length - 1; s >= 0; s--) {
      var meta = segs[s].view.meta(), i = meta.pos[key];
      if (i === undefined || segs[s].mask[key]) continue;
      if (!self.c.access.allows(meta.src[i], meta.id[i], meta.sp[i])) break;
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
