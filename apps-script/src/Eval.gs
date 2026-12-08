/**
 * Bewertung der Suche: misst, wie gut die App findet, was sie finden soll, und hält jeden Lauf fest.
 *
 * Prüfmaßstab (automatisch aus den eigenen Daten, ohne Handarbeit):
 *   - Duplikate: Tickets, die in Jira als Duplikat verlinkt sind. Anfrage = Titel und Text von Ticket A, gefunden
 *     werden muss Ticket B (Gewicht 2). Andere Links von A zählen als „passt auch“ (Gewicht 1).
 *   - Streams: Tickets mit bekanntem Stream. Anfrage = das Ticket, erwartet = sein eigener Stream.
 *   Das Ticket selbst wird bei seiner eigenen Suche ausgeblendet.
 *   - Wünsche (reqalign-gold.json, erzeugt mit goldErzeugen oder von Hand ergänzt): ein kurzer Wunsch in anderen Worten,
 *     gefunden werden muss das Ticket, aus dem er stammt. Das prüft den Abgleich nach Bedeutung, so wie ein Land fragt.
 *     Der Stream wird dabei aus den ANDEREN Treffern abgeleitet (das Ticket selbst stimmt nicht mit ab).
 *
 * Kennzahlen (Mittelwert über alle Fälle):
 *   Wunsch@1 / @5 / @10    Anteil der Wünsche, deren Ticket an erster Stelle bzw. unter den ersten 5 / 10 der ANGEZEIGTEN Treffer steht
 *   Wunsch gefunden@10     dasselbe vor der Anzeige-Schwelle: liegt es weit über Wunsch@10, findet die Suche, aber die Schwelle blendet aus
 *   Duplikat-Recall@5/@10  Duplikate: Anteil der in Jira als Duplikat verlinkten Tickets unter den ersten 5 bzw. 10
 *   Recall@5 / Recall@10   dasselbe über alle Links (auch „relates“, „blocks“); schwerer, nicht mit den Kandidaten vergleichbar
 *   Falsches „gibt es schon“  Wunsch ohne Duplikat, eigenes Ticket herausgenommen: Urteil der App über die Teilanforderungen
 *   MRR@10                 1 / Rang des ersten erwarteten Treffers (0, wenn nicht unter den ersten 10)
 *   nDCG@10                Reihenfolge-Güte mit Gewichten (1 = perfekt)
 *   Stream@1 / Stream@3    erwarteter Stream an erster Stelle bzw. unter den ersten drei Vorschlägen (offen gelassen zählt als falsch;
 *                          deshalb zusätzlich: erster Vorschlag, Anteil offen, Trefferquote wo zugeordnet, Vergleichswert nur Wünsche)
 *   Laufzeit p50 / p95     je Anfrage (Suche, Reranker, Einstufung)
 *
 * Jeder Lauf landet mit seiner Einstellung (Chunk-Größe, Embedder, Reranker …) in reqalign-eval.json. Der erste Lauf
 * ist die Baseline; jeder weitere wird mit ihr und mit dem Lauf davor verglichen (Seite „Daten“ und Protokoll).
 * Die Bewertung liest nur aus dem eigenen Speicher und fragt weder Jira noch Confluence (keine Portal-Anfragen).
 */

var EVAL_FILE_ = 'reqalign-eval.json';
var EVAL_CASES_ = 60;          // so viele Fälle je Lauf höchstens (Vertex: je Fall eine Einbettung, ggf. ein Rerank)
var EVAL_MISSES_ = 40;          // so viele verfehlte Fälle je Lauf werden genannt
var EVAL_VERDICT_RESERVE_MS_ = 40000; // so viel Zeit vor dem Ende beginnt kein Fall mehr, wenn das Urteil mitläuft
var EVAL_SECONDS_ = 280;       // danach aufhören und mit den bisherigen Fällen auswerten
var EVAL_KEEP_ = 50;           // so viele Läufe bleiben im Verlauf
var EVAL_QUERY_CHARS_ = 1500;  // so viel Text des Tickets geht in die Anfrage
var EVAL_KEYS_ = ['ann_recall', 'wish_cand', 'wish1', 'wish5', 'wish10', 'wish_mrr', 'wish_found10', 'wish_false_dup', 'wish_false_dup_app', 'wish_holdout_new', 'wish_stream1', 'wish_stream_top', 'wish_stream_open', 'wish_stream_prec', 'wish_stream3', 'wish_stream_major', 'dup_cand', 'dup_found10', 'dup_recall5', 'dup_recall10', 'dup_mrr10', 'recall5', 'recall10', 'mrr10', 'ndcg10', 'stream1', 'stream3', 'stream_major', 'none_new'];
var EVAL_NAMES_ = { ann_recall: 'ANN-Recall: beste 60 nach Bedeutung, Gruppen gegen genaue Suche', wish_cand: 'Wunsch unter den Kandidaten (vor dem Reranker)', dup_cand: 'Duplikat unter den Kandidaten (vor dem Reranker)', stream_major: 'Stream-Vergleichswert (immer der häufigste)', none_new: 'Ohne Treffer richtig als neu erkannt', wish1: 'Wunsch@1', wish5: 'Wunsch@5', wish10: 'Wunsch@10', wish_mrr: 'Wunsch-MRR', wish_found10: 'Wunsch gefunden@10 (vor der Anzeige-Schwelle)', wish_stream1: 'Wunsch-Stream@1 (zugeordnet und richtig)', wish_stream_top: 'Wunsch-Stream: erster Vorschlag richtig (auch ohne Zuordnung)', wish_stream_open: 'Wunsch-Stream offen gelassen (kein Stream klar vorn)', wish_stream3: 'Wunsch-Stream@3', wish_false_dup: 'Vektor-Stufe „Duplikat“ beim ersten Treffer (eigenes Ticket herausgenommen; nicht das Urteil der App)', wish_false_dup_app: 'Fälschlich „Alle Teilanforderungen gibt es schon“ (Urteil der App, eigenes Ticket herausgenommen)', wish_stream_prec: 'Wunsch-Stream: richtig, wo zugeordnet', wish_stream_major: 'Wunsch-Stream-Vergleichswert (immer der häufigste, nur Wünsche)', dup_found10: 'Duplikat unter den ersten 10 nach dem Reranker (vor der Anzeige-Schwelle)', dup_recall5: 'Duplikat-Recall@5 (nur Duplikat-Links)', dup_recall10: 'Duplikat-Recall@10 (nur Duplikat-Links)', dup_mrr10: 'Duplikat-MRR@10 (nur Duplikat-Links)', wish_holdout_new: 'Richtig als neu (eigenes Ticket herausgenommen: kein Duplikat und nichts Ähnliches)', recall5: 'Recall@5 (alle Links)', recall10: 'Recall@10 (alle Links)',
  mrr10: 'MRR@10', ndcg10: 'nDCG@10', stream1: 'Stream@1', stream3: 'Stream@3' };
var GOLD_FILE_ = 'reqalign-gold.json';
var GOLD_PER_RUN_ = 40;        // so viele neue Prüffälle erzeugt ein Lauf von goldErzeugen höchstens
var GOLD_MAX_ = 200;           // so viele Prüffälle insgesamt
var GOLD_MIN_CHARS_ = 250;     // Tickets mit weniger Text taugen nicht als Vorlage
var GOLD_PROMPT_ = 'Unten steht ein vorhandenes Ticket. Schreibe den Wunsch dahinter so, wie ihn eine Fachperson aus einem Land in zwei bis drei ' +
  'Sätzen an die Zentrale schreiben würde, die das Ticket NICHT kennt. Benutze andere Worte als das Ticket, keine Überschriften, keine ' +
  'Ticketnummern, keine Namen. Schreibe in der Sprache des Tickets. Antworte als JSON: {"wunsch": "..."}\n\nTicket:\n{text}';

/** Im Editor ausführen: bewertet die Suche, speichert den Lauf und schreibt den Vergleich ins Protokoll. */
function bewerten() {
  var c = buildContainer(), run = evalRun_(c, {});
  Logger.log(evalText_(run, evalHistory_(c.store)));
  return run;
}

var DIAG_VARIANTS_ = [['nur Stichwörter', 1, 0], ['nur Bedeutung', 0, 1], ['1 zu 1', 1, 1], ['1 zu 2', 1, 2], ['1 zu 4', 1, 4]];

/** Rang des besten erwarteten Tickets, wenn beide Suchwege je Ticket mit den Gewichten wl und wv zusammengeführt werden. */
function diagFusedRank_(trace, golds, wl, wv) {
  var score = {}, pool = function (x) { return x && x.rank <= RAG_POOL_ ? x.rank : 0; };
  Object.keys(trace.lex).forEach(function (id) { score[id] = 0; });
  Object.keys(trace.vec).forEach(function (id) { score[id] = 0; });
  Object.keys(score).forEach(function (id) { score[id] = ragFuse_(pool(trace.lex[id]), pool(trace.vec[id]), wl, wv); });
  var best = 0;
  golds.forEach(function (g) { if (score[g] > best) best = score[g]; });
  if (!best) return 0;
  var rank = 1;
  Object.keys(score).forEach(function (id) { if (score[id] > best) rank += 1; });
  return rank;
}

/**
 * Im Editor ausführen, wenn die Kennzahlen schlecht sind: zeigt für Wünsche und Duplikat-Fälle, WO das erwartete
 * Ticket verloren geht. Je Suchweg der Rang des erwarteten Tickets (nur Stichwörter, nur Bedeutung), dazu, wie oft
 * es bei verschiedenen Gewichten der beiden Wege unter den ersten 10 und unter den Kandidaten für den Reranker
 * läge, und wo es die Suche jetzt einordnet. Kein Sprachmodell, nur je Fall eine Einbettung; liest nur aus dem Speicher.
 */
function bewertenDiagnose() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Die Diagnose braucht den Drive-Speicher (STORE_FOLDER_ID) mit abgeglichenen Daten.');
  var started = Date.now(), built = c.corpus.build_(), len = {}, meta = c.store.meta();
  built.docs.forEach(function (d) { len[d.source + ':' + d.id] = (d.body || '').length; });
  var set = evalCaseSet_(c, built, EVAL_CASES_); // dieselben Fälle wie bewerten
  var groups = [
    { name: 'Wünsche', cases: set.cases.filter(function (x) { return x.wish && x.from; }) },
    { name: 'Duplikat-Fälle', cases: set.cases.filter(function (x) { return !x.wish && x.gold; }) }
  ];
  var lines = [], out = { groups: [] }, stop = false;
  groups.forEach(function (grp) {
    var agg = { n: 0, lex50: 0, vec50: 0, now10: 0, now: 0, empty: 0, top10: [], pool: [] }, detail = [];
    DIAG_VARIANTS_.forEach(function () { agg.top10.push(0); agg.pool.push(0); });
    for (var i = 0; i < grp.cases.length && !stop; i++) {
      if (Date.now() - started > EVAL_SECONDS_ * 1000) { stop = true; break; }
      var cs = grp.cases[i], golds = Object.keys(cs.gold).filter(function (k) { return cs.gold[k] === 2; });
      var found = c.retriever.search(cs.text, { sources: RAG_SOURCES_, exclude: cs.wish ? [] : ['jira:' + cs.id], trace: true });
      var order = [];
      found.rows.forEach(function (r) { var id = r.source + ':' + r.doc_id; if (order.indexOf(id) < 0) order.push(id); });
      var best = function (route) {
        var o = null;
        golds.forEach(function (g) { var x = found.trace[route][g]; if (x && (!o || x.rank < o.rank)) o = { rank: x.rank, score: x.score }; });
        return o;
      };
      var lex = best('lex'), vec = best('vec'), now = 0, top = 0;
      golds.forEach(function (g) { var p = order.indexOf(g) + 1; if (p && (!now || p < now)) now = p; });
      Object.keys(found.trace.vec).forEach(function (id) { if (found.trace.vec[id].rank === 1) top = found.trace.vec[id].score; });
      var goldLen = Math.max.apply(null, golds.map(function (g) { return len[g] || 0; }));
      agg.n += 1;
      if (lex && lex.rank <= 50) agg.lex50 += 1;
      if (vec && vec.rank <= 50) agg.vec50 += 1;
      if (now && now <= 10) agg.now10 += 1;
      if (now) agg.now += 1;
      if (goldLen < 80 || cs.text.length < (cs.wish ? 40 : 120)) agg.empty += 1;
      DIAG_VARIANTS_.forEach(function (v, n) {
        var r = diagFusedRank_(found.trace, golds, v[1], v[2]);
        if (r && r <= 10) agg.top10[n] += 1;
        if (r && r <= RAG_RERANK_) agg.pool[n] += 1;
      });
      if (detail.length < 12) {
        detail.push((cs.wish ? cs.from : cs.id + ' → ' + golds.map(function (g) { return g.replace('jira:', ''); }).join(', ')) + ': Stichwörter Rang ' + (lex ? lex.rank : 'keiner') +
          ', Bedeutung Rang ' + (vec ? vec.rank + ' (Ähnlichkeit ' + vec.score.toFixed(2) + ', bestes ' + (cs.wish ? '' : 'anderes ') + top.toFixed(2) + ')' : 'keiner') +
          ', jetzt ' + (now ? 'Rang ' + now : 'nicht unter den Kandidaten') + '; Textlänge Anfrage ' + cs.text.length + ', erwartetes Ticket ' + goldLen);
      }
    }
    var pct = function (x) { return agg.n ? Math.round(100 * x / agg.n) + ' %' : '-'; };
    lines.push(grp.name + ': ' + agg.n + ' von ' + grp.cases.length + ' Fällen (ohne Reranker).' + (grp.cases.length ? '' : (grp.name === 'Wünsche' ? ' goldErzeugen legt sie an.' : '')));
    if (agg.n) {
      lines.push('  So rechnet die Suche jetzt (Stichwörter zu Bedeutung ' + RAG_LEX_WEIGHT_ + ' zu ' + RAG_VEC_WEIGHT_ + '): unter den ersten 10 ' + pct(agg.now10) + ', unter den Kandidaten für den Reranker ' + pct(agg.now));
      lines.push('  Zum Vergleich, erste 10 / Kandidaten: ' + DIAG_VARIANTS_.map(function (v, n) { return v[0] + ' ' + pct(agg.top10[n]) + ' / ' + pct(agg.pool[n]); }).join(', '));
      lines.push('  Unter den ersten 50 je Suchweg: Stichwörter ' + pct(agg.lex50) + ', Bedeutung ' + pct(agg.vec50) + '. Fälle mit fast leerem Text: ' + agg.empty);
      detail.forEach(function (d) { lines.push('  ' + d); });
    }
    out.groups.push({ name: grp.name, cases: agg.n, total: grp.cases.length, agg: agg });
  });
  lines.unshift('Diagnose: ' + built.chunks.length + ' Abschnitte im Speicher, ' + Math.round((Date.now() - started) / 1000) + ' s.');
  Logger.log(lines.join('\n'));
  out.lines = lines;
  return out;
}

var WEGE_CATALOG_CASES_ = 20;   // so viele Fälle liest Gemini den ganzen Katalog (jeder Aufruf ist groß)
var WEGE_CATALOG_SECONDS_ = 200; // danach beginnt kein Katalog-Aufruf mehr
var WEGE_ZIEL_ = 0.65;          // ab diesem Anteil unter den ersten 10 gilt ein Weg als tragfähig
var WEGE_VORSPRUNG_ = 0.20;     // und so viel muss er besser sein als die Suche heute

/**
 * Im Editor ausführen: misst auf den Wunsch-Prüffällen, welcher Weg das erwartete Ticket am besten findet. Verglichen
 * werden die Suche heute (Abschnitte, ohne Reranker), die Vektorsuche über die Karten, beides zusammen und der
 * Katalog, den Gemini liest. Gezählt wird nur das Finden der Kandidaten, noch ohne Prüfung im Volltext. Schreibt nichts.
 */
function wegeVergleichen() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Der Vergleich braucht den Drive-Speicher (STORE_FOLDER_ID) mit abgeglichenen Daten.');
  var started = Date.now(), built = c.corpus.build_(), cases = goldCases_(c.store, c.store.meta(), built), idx = cardsIndex_(c);
  if (!cases.length) throw new ConfigError('Noch keine Wunsch-Prüffälle. Erst goldErzeugen ausführen.');
  if (!idx.rows.length) throw new ConfigError('Noch keine Karten. Erst kartenErzeugen ausführen.');
  var hasCard = {};
  idx.rows.forEach(function (r) { hasCard[r.id] = true; });
  var arms = [{ name: 'Suche heute' }, { name: 'Karten (Vektor)' }, { name: 'Karten + Suche heute' }, { name: 'Katalog (Gemini liest)' }];
  arms.forEach(function (a) { a.n = 0; a.h1 = 0; a.h10 = 0; a.h40 = 0; a.ms = 0; });
  var score = function (arm, keys, want, ms) {
    var pos = keys.indexOf(want) + 1;
    arm.n += 1; arm.ms += ms;
    if (pos === 1) arm.h1 += 1;
    if (pos && pos <= 10) arm.h10 += 1;
    if (pos && pos <= RAG_RERANK_) arm.h40 += 1;
  };
  var done = 0, withCard = 0, catalogFailed = 0, catalogChars = 0, catalogNote = '', catalogBase10 = 0;
  for (var i = 0; i < cases.length; i++) {
    if (Date.now() - started > EVAL_SECONDS_ * 1000) break;
    var cs = cases[i], t0 = Date.now();
    var today = [];
    c.retriever.search(cs.text, { sources: ['jira'] }).rows.forEach(function (r) { if (today.indexOf(r.doc_id) < 0) today.push(r.doc_id); });
    var t1 = Date.now();
    var cards = cardSearch_(c, cs.text, { limit: RAG_POOL_ });
    var t2 = Date.now();
    var both = {};
    today.forEach(function (k, n) { both[k] = (both[k] || 0) + 1 / (RAG_RRF_K_ + n + 1); });
    cards.forEach(function (k, n) { both[k] = (both[k] || 0) + 1 / (RAG_RRF_K_ + n + 1); });
    var fused = sortBy(Object.keys(both), function (k) { return [-both[k], k]; });
    score(arms[0], today, cs.from, t1 - t0);
    score(arms[1], cards, cs.from, t2 - t1);
    score(arms[2], fused, cs.from, t2 - t0);
    // Der Katalog-Aufruf ist groß und langsam: spät im Lauf nicht mehr anfangen, sonst bricht Apps Script ohne Protokoll ab.
    if (c.llm.available && !catalogNote && arms[3].n + catalogFailed < WEGE_CATALOG_CASES_ && Date.now() - started < WEGE_CATALOG_SECONDS_ * 1000) {
      var t3 = Date.now();
      try {
        var cat = catalogSearch_(c, cs.text, {});
        catalogChars = cat.chars;
        score(arms[3], cat.keys, cs.from, Date.now() - t3);
        var p0 = today.indexOf(cs.from) + 1;
        if (p0 && p0 <= 10) catalogBase10 += 1; // die Suche heute auf genau den Fällen, die auch der Katalog bekam
      } catch (exc) {
        if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError)) throw exc;
        catalogFailed += 1;
        if (catalogFailed >= 3 && !arms[3].n) catalogNote = exc.message; // der Katalog geht so nicht durch: nicht weiter probieren
      }
    }
    if (hasCard[cs.from]) withCard += 1;
    done += 1;
  }
  var pct = function (x, n) { return n ? Math.round(100 * x / n) + ' %' : '-'; };
  var lines = ['Vergleich der Suchwege: ' + done + ' von ' + cases.length + ' Wunsch-Fällen, ' + idx.rows.length + ' von ' + idx.jira + ' Tickets haben eine Karte' +
    (withCard < done ? ' (bei ' + (done - withCard) + ' Fällen fehlt die Karte des erwarteten Tickets: erst kartenErzeugen zu Ende laufen lassen)' : '') + '.'];
  arms.forEach(function (a) {
    if (!a.n) { lines.push(a.name + ': nicht gemessen' + (a === arms[3] ? ' (' + (catalogNote || (c.llm.available ? 'keine brauchbare Antwort' : 'ohne KI')) + ')' : '')); return; }
    lines.push(a.name + ': Platz 1 ' + pct(a.h1, a.n) + ', erste 10 ' + pct(a.h10, a.n) + (a === arms[3] ? '' : ', erste ' + RAG_RERANK_ + ' ' + pct(a.h40, a.n)) + ' (' + a.n + ' Fälle, im Schnitt ' + Math.round(a.ms / a.n) + ' ms)' +
      (a === arms[3] ? '; Katalog ' + Math.round(catalogChars / 1000) + ' Tsd. Zeichen je Anfrage' + (catalogFailed ? ', ' + catalogFailed + ' Aufrufe ohne Antwort' : '') : ''));
  });
  var best = null;
  arms.slice(1).forEach(function (a) { if (a.n && (!best || a.h10 / a.n > best.h10 / best.n)) best = a; });
  if (best) {
    // Verglichen wird auf denselben Fällen: der Katalog lief nur auf einem Teil, also zählt dort die Suche heute auch nur auf diesem Teil.
    var baseHits = best === arms[3] ? catalogBase10 : arms[0].h10, baseN = best === arms[3] ? arms[3].n : arms[0].n, base = baseN ? baseHits / baseN : 0;
    var v = best.h10 / best.n, ok = v >= WEGE_ZIEL_ && v - base >= WEGE_VORSPRUNG_;
    lines.push('ERGEBNIS: Bester neuer Weg ist „' + best.name + '“ mit ' + pct(best.h10, best.n) + ' unter den ersten 10 (Suche heute auf denselben ' + baseN + ' Fällen ' + pct(baseHits, baseN) + '). ' +
      (ok ? 'Das erfüllt die Schwelle (mindestens ' + Math.round(100 * WEGE_ZIEL_) + ' % und ' + Math.round(100 * WEGE_VORSPRUNG_) + ' Punkte Vorsprung).'
        : 'Das erfüllt die Schwelle noch nicht (mindestens ' + Math.round(100 * WEGE_ZIEL_) + ' % und ' + Math.round(100 * WEGE_VORSPRUNG_) + ' Punkte Vorsprung).') +
      (best.n < 60 ? ' Bei so wenigen Fällen ist jede Zahl um etwa ' + Math.round(100 / Math.sqrt(Math.max(1, best.n))) + ' Punkte unsicher.' : ''));
  }
  Logger.log(lines.join('\n'));
  return { cases: done, cards: idx.rows.length, arms: arms.map(function (a) { return { name: a.name, n: a.n, h1: a.h1, h10: a.h10, h40: a.h40 }; }), lines: lines };
}

/** Im Editor ausführen: der nächste Lauf wird zur neuen Baseline (z. B. nachdem eine Verbesserung bestätigt ist). */
function bewertenNeueBaseline() {
  var c = buildContainer(), run = evalRun_(c, { baseline: true });
  Logger.log('Neue Baseline.\n' + evalText_(run, evalHistory_(c.store)));
  return run;
}

// ---------- Kennzahlen (reine Rechnung) ----------

/** ranked: Kennungen in Trefferreihenfolge; gold: {kennung: gewicht}. */
function evalRanking_(ranked, gold) {
  var ids = Object.keys(gold), rel = ids.filter(function (k) { return gold[k] > 0; });
  if (!rel.length) return null;
  var hitIn = function (k) { return ranked.slice(0, k).filter(function (id) { return gold[id] > 0; }).length / rel.length; };
  var rr = 0;
  for (var i = 0; i < Math.min(10, ranked.length); i++) if (gold[ranked[i]] > 0) { rr = 1 / (i + 1); break; }
  var gain = function (g) { return Math.pow(2, g) - 1; };
  var dcg = 0;
  ranked.slice(0, 10).forEach(function (id, i) { if (gold[id] > 0) dcg += gain(gold[id]) / (Math.log(i + 2) / Math.LN2); });
  var ideal = rel.map(function (k) { return gold[k]; }).sort(function (a, b) { return b - a; }).slice(0, 10);
  var idcg = ideal.reduce(function (a, g, i) { return a + gain(g) / (Math.log(i + 2) / Math.LN2); }, 0);
  return { recall5: Math.min(1, hitIn(5)), recall10: Math.min(1, hitIn(10)), mrr10: rr, ndcg10: idcg ? dcg / idcg : 0 };
}

/** Stream-Treffer: stream1 nur, wenn die Zuordnung (nicht nur ein Kandidat) stimmt; Enthaltung zählt als Fehlgriff. */
function evalStream_(sc, expected) {
  var first = sc.assigned.length ? String(sc.assigned[0].id) : null;
  var ids = sc.candidates.map(function (s) { return String(s.id); });
  return { stream1: first === expected ? 1 : 0, stream3: ids.slice(0, 3).indexOf(expected) >= 0 ? 1 : 0 };
}

function evalQuantile_(values, p) {
  if (!values.length) return 0;
  var v = values.slice().sort(function (a, b) { return a - b; });
  return v[Math.min(v.length - 1, Math.floor(p * v.length))];
}

// ---------- Prüfmaßstab ----------

/**
 * Fälle aus dem Verzeichnis des Speichers. Duplikat-Fälle zuerst (die wertvollsten), dann Stream-Fälle; die Auswahl
 * ist fest (nach Kennung gestreut), damit zwei Läufe dieselben Fälle prüfen.
 */
function evalCases_(meta, built, max) {
  var jira = meta.docs.jira || {}, have = {};
  built.docs.forEach(function (d) { if (d.source === 'jira') have[d.id] = d; });
  var order = Object.keys(have).sort(function (a, b) { return storeHash_(a) - storeHash_(b) || (a < b ? -1 : 1); });
  var cases = [], used = {};
  order.forEach(function (k) {
    var m = jira[k] || {};
    var gold = {};
    (m.dl || []).forEach(function (x) { if (have[x]) gold['jira:' + x] = 2; });
    if (!Object.keys(gold).length) return;
    (m.rl || []).forEach(function (x) { if (have[x] && !gold['jira:' + x]) gold['jira:' + x] = 1; });
    cases.push({ id: k, gold: gold, stream: m.sr || null });
    used[k] = true;
  });
  var dupCases = cases.length;
  order.forEach(function (k) {
    var m = jira[k] || {};
    if (!used[k] && m.sr) cases.push({ id: k, gold: null, stream: m.sr });
  });
  // Mindestens ein Drittel Stream-Fälle, auch wenn es viele Duplikate gibt.
  var dups = cases.slice(0, dupCases), streams = cases.slice(dupCases);
  var nStreams = Math.min(streams.length, Math.max(max - dups.length, Math.ceil(max / 3)));
  var picked = dups.slice(0, max - nStreams).concat(streams.slice(0, nStreams));
  return picked.map(function (c) { var d = have[c.id]; c.text = (d.title + '\n' + d.body).slice(0, EVAL_QUERY_CHARS_); return c; });
}

// ---------- Prüffälle „Wunsch“ ----------

function goldRead_(store) {
  var g = store.read_(GOLD_FILE_);
  return g && Array.isArray(g.cases) ? g : { v: 1, cases: [] };
}

/** Prüffälle, deren Ticket (noch) im Speicher liegt, in der Form der übrigen Fälle. */
function goldCases_(store, meta, built) {
  var have = {};
  built.docs.forEach(function (d) { if (d.source === 'jira') have[d.id] = true; });
  var jira = meta.docs.jira || {};
  // from: null ist ein Wunsch, zu dem es bewusst kein Ticket gibt (richtig ist dann „neu“)
  return goldRead_(store).cases.filter(function (g) { return g && g.query && (g.from === null || have[g.from]); }).map(function (g) {
    if (g.from === null) return { id: g.id, wish: true, from: null, text: String(g.query).slice(0, EVAL_QUERY_CHARS_), gold: {}, stream: g.stream || null };
    var m = jira[g.from] || {}, gold = {};
    gold['jira:' + g.from] = 2;
    (m.dl || []).forEach(function (x) { if (have[x]) gold['jira:' + x] = 1; }); // das verlinkte Duplikat zählt als „passt auch“
    return { id: g.id, wish: true, from: g.from, text: String(g.query).slice(0, EVAL_QUERY_CHARS_), gold: gold, stream: m.sr || g.stream || null, dups: Object.keys(gold).length > 1 };
  });
}

/**
 * Im Editor ausführen: erzeugt Prüffälle für den Abgleich nach Bedeutung. Gemini schreibt zu einer festen Stichprobe
 * vorhandener Tickets je einen kurzen Wunsch in anderen Worten; erwartet wird dann genau dieses Ticket. Die Fälle
 * liegen in reqalign-gold.json im Speicher-Ordner (ansehen, korrigieren, eigene ergänzen). Mehrmals ausführen ergänzt
 * weitere Fälle. Jira und Confluence werden nicht gefragt.
 */
function goldErzeugen() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Die Prüffälle brauchen den Drive-Speicher (STORE_FOLDER_ID) mit abgeglichenen Daten.');
  measureNoLimit_(c);
  if (!c.llm.available) throw new ConfigError('Die Prüffälle schreibt Gemini (VERTEX_PROJECT_ID fehlt).');
  var started = Date.now(), built = c.corpus.build_(), meta = c.store.meta(), file = goldRead_(c.store), used = {}, made = 0, failed = 0, unavailable = false;
  file.cases.forEach(function (g) { used[g.from] = true; });
  var docs = built.docs.filter(function (d) { return d.source === 'jira' && !used[d.id] && (d.body || '').length >= GOLD_MIN_CHARS_; });
  // Quer durch den Bestand: storeHash_ läge für benachbarte Ticketnummern nah beieinander, der Fingerabdruck streut.
  var mix = {};
  docs.forEach(function (d) { mix[d.id] = textHash_('gold:' + d.id); });
  docs = docs.sort(function (a, b) { return mix[a.id] < mix[b.id] ? -1 : mix[a.id] > mix[b.id] ? 1 : (a.id < b.id ? -1 : 1); });
  var until = QUAL_DEADLINE_ ? QUAL_DEADLINE_ - 30000 : started + EVAL_SECONDS_ * 1000; // Platz für den letzten Aufruf und das Speichern
  try {
  for (var i = 0; i < docs.length && made < GOLD_PER_RUN_ && file.cases.length < GOLD_MAX_; i++) {
    if (Date.now() > until) break;
    var d = docs[i];
    try {
      var data = JSON.parse(c.llm.generate(fill_(GOLD_PROMPT_, { text: redact(d.title + '\n' + d.body).slice(0, 3000) }), true, { fast: true }));
      var wish = String((data && data.wunsch) || '').replace(/\s+/g, ' ').trim();
      if (wish.length < 40 || wish.indexOf(d.id) >= 0) { failed += 1; continue; }
      file.cases.push({ id: 'W-' + d.id, from: d.id, query: wish.slice(0, 800), stream: (meta.docs.jira[d.id] || {}).sr || null, made: 'gemini', at: new Date().toISOString() });
      made += 1;
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError)) throw exc;
      failed += 1;
      if (failed >= 5 && !made) { unavailable = true; break; } // Gemini nicht erreichbar oder Tageslimit: nicht weiter probieren
    }
  }
  } finally {
    if (made) { c.store.write_(GOLD_FILE_, file); c.store.save(); } // auch bei Abbruch: schon geschriebene Fälle bleiben
  }
  var text = 'Prüffälle: ' + made + ' neu, ' + file.cases.length + ' insgesamt in ' + GOLD_FILE_ + (failed ? ' (' + failed + ' ohne brauchbare Antwort)' : '') +
    '. Als Nächstes messenBaseline, messenNeu und messenExakt ausführen.' + (made ? '\nBeispiel: ' + file.cases[file.cases.length - 1].from + ' → „' + file.cases[file.cases.length - 1].query.slice(0, 200) + '“' : '');
  Logger.log(text);
  return { made: made, total: file.cases.length, failed: failed, unavailable: unavailable };
}

// ---------- Lauf ----------

function evalConfig_(c, found, rerankUsed) {
  var cfg = chunkConfig_(c.settings);
  return { chunk_chars: cfg.chars, chunk_overlap: cfg.overlap, chunk_version: CHUNK_VERSION_, embedder: found ? found.embedder : c.embedder.name,
    dims: c.settings.embeddingDims, index: found && found.timing ? found.timing.docs : null, reranker: rerankUsed || 'none', pool: RAG_POOL_, rerank_k: RAG_RERANK_, rrf_k: RAG_RRF_K_ };
}

/**
 * Ein Bewertungslauf. opts.max: Fälle; opts.baseline: dieser Lauf wird Baseline; opts.save === false: nicht speichern.
 */
/**
 * Die feste Fallmenge: dieselben Fälle für bewerten und bewertenDiagnose (sonst sind die Zahlen nicht vergleichbar).
 * Abwechselnd Wünsche und die übrigen Fälle: bricht ein Lauf an der Zeitgrenze ab, ist von beidem etwas gemessen.
 * fp: Fingerabdruck der Fälle; Läufe mit verschiedenem Fingerabdruck sind nicht vergleichbar.
 */
function evalCaseSet_(c, built, max) {
  var wishes = goldCases_(c.store, c.store.meta(), built).slice(0, Math.ceil(max / 2)), rest = evalCases_(c.store.meta(), built, max - wishes.length);
  var cases = [];
  for (var n = 0; n < Math.max(wishes.length, rest.length); n++) {
    if (n < wishes.length) cases.push(wishes[n]);
    if (n < rest.length) cases.push(rest[n]);
  }
  var fp = storeHash_(cases.map(function (x) { return x.id + '|' + x.text.length + '|' + Object.keys(x.gold || {}).sort().join(','); }).join('\n')).toString(36);
  return { cases: cases, fp: fp };
}

var EVAL_V2_WISHES_ = 100;  // Wünsche 1 bis 100 (seit dem 02.12. gesehen) bilden die Entwicklungshälfte, ab 101 die verschlossene Prüfmenge
var EVAL_V2_PAIRS_ = 30;    // Duplikat-Paare je Hälfte (je Paar eine Richtung)
var EVAL_V2_STREAMS_ = 40;  // Stream-Fälle je Hälfte

/** Hälfte eines Tickets: gestreut über einen Fingerabdruck, fest für alle Läufe. */
function evalHalf_(id) { return textHash_('teil:' + id).charCodeAt(0) % 2 ? 'lockbox' : 'dev'; }

/**
 * Fallmenge 2 (Messung mit Schaltern, qualitaetAB und qualitaetLockbox in Measure.gs). Anders als evalCaseSet_:
 *   - Duplikat- und Stream-Fälle quer durch den Bestand (Fingerabdruck), nicht die ältesten Ticketnummern zuerst;
 *   - jedes Duplikat-Paar nur einmal (eine Richtung) und alle Fälle eines Paares in derselben Hälfte;
 *   - Ticketnummern in der Anfrage werden zu [Ticket] (sonst holt die Nummer des Partners ihn auf Platz 1);
 *   - zwei Hälften: „dev“ (darauf wird verglichen und entschieden) und „lockbox“ (nur zur Freigabe, einmal).
 * Die alte Fallmenge (evalCaseSet_) bleibt unverändert, damit die Werte vom 08.12. vergleichbar bleiben.
 */
function evalCaseSetV2_(c, built, split) {
  var meta = c.store.meta(), jira = meta.docs.jira || {}, have = {}, no = {};
  built.docs.forEach(function (d) { if (d.source === 'jira') have[d.id] = d; });
  goldRead_(c.store).cases.forEach(function (g, n) { if (g && g.id) no[g.id] = n; });
  var wishes = goldCases_(c.store, meta, built).filter(function (w) { return (no[w.id] < EVAL_V2_WISHES_) === (split !== 'lockbox'); });
  var mix = {};
  Object.keys(have).forEach(function (k) { mix[k] = textHash_('fall:' + k); });
  var order = Object.keys(have).sort(function (a, b) { return mix[a] < mix[b] ? -1 : mix[a] > mix[b] ? 1 : (a < b ? -1 : 1); });
  var pairs = [], streams = [], seen = {}, used = {};
  order.forEach(function (k) {
    var m = jira[k] || {}, open = (m.dl || []).filter(function (x) { return have[x] && !seen[[k, x].sort().join('|')]; });
    if (!open.length) return;
    open.forEach(function (x) { seen[[k, x].sort().join('|')] = true; used[x] = true; });
    used[k] = true;
    if (evalHalf_([k].concat(open).sort()[0]) !== split) return;
    var gold = {};
    open.forEach(function (x) { gold['jira:' + x] = 2; });
    (m.rl || []).forEach(function (x) { if (have[x] && !gold['jira:' + x]) gold['jira:' + x] = 1; });
    pairs.push({ id: k, gold: gold, stream: m.sr || null });
  });
  order.forEach(function (k) {
    var m = jira[k] || {};
    if (!used[k] && m.sr && evalHalf_(k) === split) streams.push({ id: k, gold: null, stream: m.sr });
  });
  var rest = pairs.slice(0, EVAL_V2_PAIRS_).concat(streams.slice(0, EVAL_V2_STREAMS_)).map(function (x) {
    var d = have[x.id];
    x.text = (d.title + '\n' + d.body).replace(RAG_KEY_, '[Ticket]').slice(0, EVAL_QUERY_CHARS_);
    return x;
  });
  var cases = [];
  for (var n = 0; n < Math.max(wishes.length, rest.length); n++) {
    if (n < wishes.length) cases.push(wishes[n]);
    if (n < rest.length) cases.push(rest[n]);
  }
  var fp = 'v2' + split.charAt(0) + storeHash_(cases.map(function (x) { return x.id + '|' + x.text.length + '|' + Object.keys(x.gold || {}).sort().join(','); }).join('\n')).toString(36);
  return { cases: cases, fp: fp };
}

/**
 * Ein Bewertungslauf. opts.flags: Versuchsschalter für diesen Lauf (Arm einer A/B-Messung; {} = alle aus);
 * opts.split: Fallmenge 2 mit Hälfte „dev“ oder „lockbox“; opts.to: nur bis zu diesem Fall (Arm holt den anderen ein).
 */
function evalRun_(c, opts) {
  var before = RAG_FLAGS_OVERRIDE_;
  if (opts && opts.flags) RAG_FLAGS_OVERRIDE_ = opts.flags;
  try { return evalRunInner_(c, opts); } finally { RAG_FLAGS_OVERRIDE_ = before; }
}

function evalRunInner_(c, opts) {
  opts = opts || {};
  if (!c.store) throw new ConfigError('Die Bewertung braucht den Drive-Speicher (STORE_FOLDER_ID) mit abgeglichenen Daten.');
  var started = Date.now(), deadline = opts.deadline || started + EVAL_SECONDS_ * 1000;
  var built = opts.built || c.corpus.build_();
  var set = opts.split ? evalCaseSetV2_(c, built, opts.split) : evalCaseSet_(c, built, opts.max || EVAL_CASES_), cases = set.cases, streamsSeen = {};
  if (!cases.length) throw new ConfigError('Noch keine Tickets mit Stream oder Duplikat-Link im Speicher. Erst abgleichen.');
  var sums = {}, counts = {}, times = [], rerankUsed = null, lastFound = null, done = 0, misses = [], wishMisses = [], plain = 0, stopped = '';
  var streamsWish = {}, rerankKinds = {}, fullTimes = [];
  // Modus (Messung, Measure.gs): neu = Suche wie in der App; baseline = Zusammenführung wie früher; exakt = genaue Suche
  // statt Gruppen (plus Vergleich mit den Gruppen: ANN-Recall). Alle Modi auf denselben Fällen (Fingerabdruck).
  var mode = opts.mode || 'neu', vx0 = JSON.parse(JSON.stringify(PERF_.vx)), files0 = PERF_.driveFiles, scanned = [], budgetHits = 0, loadMs = null;
  EVAL_KEYS_.forEach(function (k) { sums[k] = 0; counts[k] = 0; });
  // Fortsetzung einer Messung in Etappen (messenGross): Zwischenstand des vorigen Laufs übernehmen.
  var carry = opts.carry ? JSON.parse(JSON.stringify(opts.carry)) : null, from = opts.from || 0, restarted = false;
  // Hat sich die Fallmenge zwischen zwei Etappen geändert (Abgleich dazwischen), passt der Zwischenstand nicht mehr: von vorn.
  if (carry && opts.fp && opts.fp !== set.fp) { carry = null; from = 0; restarted = true; }
  if (carry) {
    sums = carry.sums; counts = carry.counts; times = carry.times; streamsSeen = carry.streams; done = carry.done; misses = carry.misses;
    wishMisses = carry.wishMisses; plain = carry.plain; scanned = carry.scanned; budgetHits = carry.budgetHits; loadMs = carry.loadMs; rerankUsed = carry.rerankUsed;
    streamsWish = carry.streamsWish || {}; rerankKinds = carry.rerankKinds || {}; fullTimes = carry.fullTimes || [];
    EVAL_KEYS_.forEach(function (k) { if (typeof sums[k] !== 'number') { sums[k] = 0; counts[k] = 0; } }); // Zwischenstand aus älterer Fassung
  }
  var perCase = (carry && carry.perCase) || {}, curRow = null; // Ergebnis je Fall: für den gepaarten Vergleich und die Fehlfall-Diagnose
  var add = function (m) { Object.keys(m || {}).forEach(function (k) { sums[k] += m[k]; counts[k] += 1; if (curRow) curRow[k] = m[k]; }); };
  var end = Math.min(cases.length, typeof opts.to === 'number' ? opts.to : cases.length);
  for (var i = from; i < end; i++) {
    // Mit dem Urteil der App (zwei Gemini-Aufrufe) braucht ein Fall länger: Reserve, damit die Etappe sicher unter
    // Googles sechs Minuten bleibt.
    if (Date.now() > deadline - (opts.verdict !== false && mode === 'neu' ? EVAL_VERDICT_RESERVE_MS_ : 0)) break;
    if (i && i % 10 === 0) Logger.log('Fall ' + i + ' von ' + cases.length + ' bewertet'); // bricht Google ab, sieht man, wie weit es kam
    var cs = cases[i], t0 = Date.now();
    curRow = {};
    var found, rr;
    try {
      var so = { sources: RAG_SOURCES_, exclude: cs.wish ? [] : ['jira:' + cs.id], exact: mode === 'exakt', legacy: mode === 'baseline', trace: mode === 'exakt' };
      found = c.retriever.search(cs.text, so);
      if (loadMs === null) loadMs = (found.timing || {}).build || 0;
      if (mode === 'exakt') {
        var approx = c.retriever.search(cs.text, { sources: RAG_SOURCES_, exclude: so.exclude, trace: true });
        if (found.dense && found.dense.length) {
          var inApprox = {};
          (approx.dense || []).forEach(function (k) { inApprox[k] = true; });
          add({ ann_recall: found.dense.filter(function (k) { return inApprox[k]; }).length / found.dense.length });
        }
      }
      var t = found.timing || {};
      scanned.push(t.vectors_scanned || 0);
      if (t.ivf && t.ivf.budget) budgetHits += 1;
      rr = opts.rerank === false ? { rows: found.rows, used: 'none', note: '' } : rerank_(c, cs.text, found.rows);
    } catch (exc) {
      // Einbettung der Anfrage nicht möglich (Tageslimit, Vertex nicht erreichbar): mit den bisherigen Fällen auswerten.
      if (!(exc instanceof LlmUnavailable)) throw exc;
      stopped = exc.message;
      break;
    }
    if (rr.used === 'none') plain += 1;
    rerankKinds[rr.used] = (rerankKinds[rr.used] || 0) + 1;
    var th = thresholdsFor(found.vector ? found.embedder : 'default');
    var hits = groupHits_(rr.rows, th, found, rr.used !== 'none');
    times.push(Date.now() - t0);
    lastFound = found;
    if (!rerankUsed || rr.used !== 'none') rerankUsed = rr.used;
    var ranked = hits.map(function (h) { return h.source + ':' + h.id; }), cand = found.candidates || [];
    if (cs.stream) streamsSeen[cs.stream] = (streamsSeen[cs.stream] || 0) + 1;
    if (cs.wish && !cs.from) {
      // Wunsch ohne passendes Ticket: richtig ist „neu“ (kein Duplikat, nichts Ähnliches)
      add({ none_new: hits.some(function (h) { return h.level === 'duplicate' || h.level === 'similar'; }) ? 0 : 1 });
    } else if (cs.wish) {
      add({ wish_cand: cand.indexOf('jira:' + cs.from) >= 0 ? 1 : 0 });
      var pos = ranked.indexOf('jira:' + cs.from) + 1, all = [];
      rr.rows.forEach(function (r) { var k = r.source + ':' + r.doc_id; if (all.indexOf(k) < 0) all.push(k); });
      var raw = all.indexOf('jira:' + cs.from) + 1;
      add({ wish_found10: raw && raw <= 10 ? 1 : 0 });
      add({ wish1: pos === 1 ? 1 : 0, wish5: pos && pos <= 5 ? 1 : 0, wish10: pos && pos <= 10 ? 1 : 0, wish_mrr: pos && pos <= 10 ? 1 / pos : 0 });
      if (!(pos && pos <= 10) && wishMisses.length < EVAL_MISSES_) wishMisses.push(cs.from);
      // Als wäre der Wunsch neu: das eigene Ticket aus denselben Treffern nehmen (keine weitere Anfrage). Ohne verlinktes
      // Duplikat ist dann „gibt es schon“ falsch. Misst die gefährlichste Fehlaussage der App.
      if (!cs.dups) {
        var held = groupHits_(rr.rows.filter(function (r) { return !(r.source === 'jira' && r.doc_id === cs.from); }), th, found, rr.used !== 'none');
        add({ wish_false_dup: held.length && held[0].level === 'duplicate' ? 1 : 0,
          wish_holdout_new: held.some(function (h) { return h.level === 'duplicate' || h.level === 'similar'; }) ? 0 : 1 });
        // Das Urteil, das die App zeigt: Teilanforderungen gegen die Treffer ohne das eigene Ticket (auch in den Suchen je Teil).
        if (opts.verdict !== false && mode === 'neu') {
          var heldRows = rr.rows.filter(function (r) { return !(r.source === 'jira' && r.doc_id === cs.from); });
          try {
            var tv = Date.now(), pts = requirementsAnalyse_(c, cs.text, heldRows, held, RAG_SOURCES_, { exclude: ['jira:' + cs.from] });
            add({ wish_false_dup_app: pts.overall.state === 'abgedeckt' ? 1 : 0 });
            fullTimes.push(times[times.length - 1] + Date.now() - tv); // Suche plus Urteil: näher an der Wartezeit in der App
          } catch (exc3) { if (!(exc3 instanceof LlmUnavailable)) throw exc3; }
        }
      }
      // Stream aus den anderen Treffern: das Ticket selbst würde seinen eigenen Stream verraten.
      if (cs.stream) {
        var sc = streamClassify_(c, found.qvec || null, rr.rows, { emb: found.emb, exclude: [cs.from] }), sv = evalStream_(sc, cs.stream);
        add({ wish_stream1: sv.stream1, wish_stream3: sv.stream3, wish_stream_open: sc.assigned.length ? 0 : 1,
          wish_stream_top: sc.candidates.length && String(sc.candidates[0].id) === cs.stream ? 1 : 0 });
        if (sc.assigned.length) add({ wish_stream_prec: sv.stream1 });
        streamsWish[cs.stream] = (streamsWish[cs.stream] || 0) + 1;
      }
    } else {
      if (cs.gold) {
        var g2 = Object.keys(cs.gold).filter(function (k) { return cs.gold[k] === 2; });
        if (g2.length) {
          add({ dup_cand: g2.filter(function (k) { return cand.indexOf(k) >= 0; }).length / g2.length });
          // Nach dem Reranker, vor der Anzeige-Schwelle: trennt Verlust durch die Rangfolge von Verlust durch die Schwelle.
          var allR = [];
          rr.rows.forEach(function (r) { var k = r.source + ':' + r.doc_id; if (allR.indexOf(k) < 0) allR.push(k); });
          add({ dup_found10: g2.filter(function (k) { var p = allR.indexOf(k); return p >= 0 && p < 10; }).length / g2.length });
          var only2 = {};
          g2.forEach(function (k) { only2[k] = 2; });
          var m2 = evalRanking_(ranked, only2);
          add({ dup_recall5: m2.recall5, dup_recall10: m2.recall10, dup_mrr10: m2.mrr10 });
          if (m2.recall10 < 1 && misses.length < EVAL_MISSES_) misses.push(cs.id);
        }
        add(evalRanking_(ranked, cs.gold));
      }
      if (cs.stream) add(evalStream_(streamClassify_(c, found.qvec || null, rr.rows, { emb: found.emb, exclude: cs.from ? [cs.from] : [] }), cs.stream));
    }
    // Rang des erwarteten Tickets vor dem Reranker (Reihenfolge der Suche, RRF) und danach (0 = nicht dabei)
    var target = cs.wish ? (cs.from ? 'jira:' + cs.from : null) : (cs.gold ? Object.keys(cs.gold).filter(function (k) { return cs.gold[k] === 2; })[0] || null : null);
    if (target) curRow._r = [evalDocRank_(found.rows, target), evalDocRank_(rr.rows, target), (found.candidates || []).indexOf(target) >= 0 ? 1 : 0];
    curRow._k = cs.wish ? 'w' : cs.gold ? 'd' : 's';
    curRow._n = String(cs.text).length;
    perCase[cs.id] = curRow;
    curRow = null;
    done += 1;
  }
  // Vergleichswert für die Streams: immer den häufigsten Stream raten. Was darunter liegt, ist nichts wert.
  var nStream = 0, top = 0;
  Object.keys(streamsSeen).forEach(function (k) { nStream += streamsSeen[k]; top = Math.max(top, streamsSeen[k]); });
  if (nStream) { sums.stream_major = top; counts.stream_major = nStream; }
  var nW = 0, topW = 0;
  Object.keys(streamsWish).forEach(function (k) { nW += streamsWish[k]; topW = Math.max(topW, streamsWish[k]); });
  if (nW) { sums.wish_stream_major = topW; counts.wish_stream_major = nW; }
  var metrics = {};
  EVAL_KEYS_.forEach(function (k) { metrics[k] = counts[k] ? Math.round(1000 * sums[k] / counts[k]) / 1000 : null; });
  metrics.ms_p50 = evalQuantile_(times, 0.5);
  metrics.ms_p95 = evalQuantile_(times, 0.95);
  if (fullTimes.length) { metrics.ms_full_p50 = evalQuantile_(fullTimes, 0.5); metrics.ms_full_p95 = evalQuantile_(fullTimes, 0.95); }
  var vx = {};
  Object.keys(PERF_.vx).forEach(function (k) { vx[k] = PERF_.vx[k] - (vx0[k] || 0) + (carry && carry.vx ? carry.vx[k] || 0 : 0); });
  var run = { at: new Date().toISOString(), cases: done, mode: mode, vertex: vx, drive_files: PERF_.driveFiles - files0, index_load_ms: loadMs,
    vectors_scanned_avg: scanned.length ? Math.round(scanned.reduce(function (a, b) { return a + b; }, 0) / scanned.length) : 0, budget_hits: budgetHits, planned: cases.length, case_fp: set.fp, none_cases: counts.none_new, dup_cases: counts.recall5, stream_cases: counts.stream1, wish_cases: counts.wish1, holdout_cases: counts.wish_false_dup, verdict_cases: counts.wish_false_dup_app, dup_link_cases: counts.dup_recall10, rerank_kinds: rerankKinds, wish_misses: wishMisses,
    config: evalConfig_(c, lastFound, rerankUsed), metrics: metrics, misses: misses, baseline: !!opts.baseline, unranked: plain, stopped: stopped,
    label: opts.label ? String(opts.label).slice(0, 80) : '' };
  if (restarted) run.restarted = true;
  // Für eine Messung in Etappen: wo es weitergeht und der Zwischenstand (nicht im Verlauf gespeichert).
  run.next = i < cases.length && !stopped ? i : null;
  run.per_case = perCase;
  run.flags = ragFlagsText_(RAG_FLAGS_OVERRIDE_ || c.settings.flags || {});
  if (opts.split) run.split = opts.split;
  run.carry = { sums: sums, counts: counts, times: times, streams: streamsSeen, done: done, misses: misses, wishMisses: wishMisses, plain: plain,
    scanned: scanned, budgetHits: budgetHits, loadMs: loadMs, rerankUsed: rerankUsed, vx: vx, streamsWish: streamsWish, rerankKinds: rerankKinds, fullTimes: fullTimes, perCase: perCase };
  if (opts.save !== false) {
    var hist = evalHistory_(c.store), kept = {};
    Object.keys(run).forEach(function (k) { if (k !== 'carry' && k !== 'next' && k !== 'per_case') kept[k] = run[k]; });
    hist.runs.push(kept);
    if (hist.runs.length > EVAL_KEEP_) {
      var base = evalBaseline_(hist);
      hist.runs = hist.runs.slice(-EVAL_KEEP_);
      if (base && hist.runs.indexOf(base) < 0) hist.runs.unshift(base);
    }
    c.store.write_(EVAL_FILE_, hist);
    c.store.save();
  }
  return run;
}

/** Platz eines Tickets/einer Seite in einer Zeilenliste (je Treffer gezählt), 0 = nicht dabei. */
function evalDocRank_(rows, key) {
  var seen = {}, n = 0;
  for (var i = 0; i < (rows || []).length; i++) {
    var k = rows[i].source + ':' + rows[i].doc_id;
    if (seen[k]) continue;
    seen[k] = true; n += 1;
    if (k === key) return n;
  }
  return 0;
}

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

function evalText_(run, hist) {
  var base = evalBaseline_(hist);
  var name = EVAL_NAMES_;
  var lines = ['Bewertung: ' + run.cases + ' von ' + (run.planned || run.cases) + ' Fällen [' + (run.case_fp || '-') + '] (' + (run.wish_cases || 0) + ' Wünsche, ' + (run.dup_cases || 0) + ' mit Duplikat-Link, ' + (run.stream_cases || 0) + ' mit Stream), ' +
    'Laufzeit der Suche je Anfrage p50 ' + run.metrics.ms_p50 + ' ms, p95 ' + run.metrics.ms_p95 + ' ms' +
    (run.metrics.ms_full_p50 ? '; mit Urteil über die Teilanforderungen p50 ' + run.metrics.ms_full_p50 + ' ms, p95 ' + run.metrics.ms_full_p95 + ' ms' : '') + '.'];
  EVAL_KEYS_.forEach(function (k) {
    var v = run.metrics[k];
    if (v === null || v === undefined) return;
    var b = base && base !== run ? base.metrics[k] : null;
    lines.push(name[k] + ': ' + v.toFixed(3) + (b !== null && b !== undefined ? ' (Baseline ' + b.toFixed(3) + ', ' + (v - b >= 0 ? '+' : '') + (v - b).toFixed(3) + ')' : ''));
  });
  if (base && base !== run && base.case_fp && run.case_fp && base.case_fp !== run.case_fp) {
    lines.push('Achtung: Die Baseline lief auf anderen Fällen (Fingerabdruck ' + base.case_fp + ' statt ' + run.case_fp + '). Unterschiede sagen dann wenig; bewertenNeueBaseline setzt eine neue.');
  }
  if (run.metrics.wish_cand !== null && run.metrics.wish_found10 !== null && run.metrics.wish_cand < run.metrics.wish_found10) {
    lines.push('Achtung: weniger Wünsche unter den Kandidaten als unter den ersten 10, das darf nicht sein. Bitte melden.');
  }
  if (run.stopped) lines.push('Hinweis: Der Lauf endete vorzeitig (' + run.stopped + ').');
  if (!run.none_cases && !run.verdict_cases) lines.push('Hinweis: Keine Wünsche ohne passendes Ticket in reqalign-gold.json ("from": null). Ohne sie ist nicht gemessen, wie oft die App fälschlich „gibt es schon“ sagt.');
  var kinds = Object.keys(run.rerank_kinds || {}).filter(function (k) { return k !== 'none'; });
  if (kinds.length > 1) lines.push('Hinweis: Reranker wechselte im Lauf (' + kinds.map(function (k) { return k + ' ' + run.rerank_kinds[k]; }).join(', ') + ' Fälle). Die Zahlen mischen beides.');
  if (run.unranked && run.mode !== 'exakt') lines.push('Hinweis: ' + run.unranked + ' von ' + run.cases + ' Fällen liefen ohne Reranker (Tageslimit oder Ausfall)' + (run.unranked < run.cases ? '. Die Zahlen mischen beides.' : '.'));
  if (run.planned && run.cases < run.planned) lines.push('Hinweis: ' + run.cases + ' von ' + run.planned + ' geplanten Fällen geschafft (Zeitgrenze).');
  if (!run.dup_cases) lines.push('Hinweis: Keine Tickets mit Duplikat-Link gefunden. Recall, MRR und nDCG brauchen in Jira verlinkte Duplikate.');
  if (!run.wish_cases) lines.push('Hinweis: Noch keine Wunsch-Prüffälle. goldErzeugen legt sie an (prüft den Abgleich nach Bedeutung).');
  if (run.wish_misses && run.wish_misses.length) lines.push('Wunsch nicht gefunden (Ticket fehlte unter den ersten 10): ' + run.wish_misses.join(', '));
  if (run.misses.length) lines.push('Duplikat nicht unter den ersten 10: ' + run.misses.join(', '));
  return lines.join('\n');
}
