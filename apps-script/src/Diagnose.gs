/**
 * Diagnose der Messung (Paket 4): wo geht das richtige Ticket verloren, und unter welchen Bedingungen?
 *
 * Der Bericht ist zum Weitergeben gedacht: er enthält keine Titel, keine Texte, keine Ticketnummern und keine
 * Stream-Namen, nur Zahlen, feste Wörter und Pseudonyme. Eine Selbstprüfung ersetzt jedes Wort, das nicht aus den
 * festen Textbausteinen stammt. Pseudonyme lassen sich nur im Editor auf dem Arbeitsrechner auflösen
 * (Diagnose.gs → pseudonymAufloesen), mit einem geheimen Salz in den Skripteigenschaften (DIAG_SALZ, wird beim ersten
 * Bericht selbst angelegt).
 *
 * Stufen des Trichters je Fall (erwartetes Ticket):
 *   W  kein Suchweg (Stichwörter, Abschnitte, Karten) hat es überhaupt gesehen
 *   K  ein Weg hat es gesehen, aber es kam nicht unter die Kandidaten für den Reranker
 *   M  an den Reranker übergeben, aber ohne Bewertung zurück (nur Suchweg des Nachtlaufs)
 *   R  Kandidat, aber nach dem Reranker nicht unter den ersten 10
 *   S  nach dem Reranker unter den ersten 10, aber die Anzeige-Schwelle blendet es aus
 *   ok unter den ersten 10 angezeigten Treffern
 */

var DIAG_STAGES_ = ['W', 'K', 'M', 'R', 'S', 'ok'];
var DIAG_MISSES_ = 25; // so viele verfehlte Fälle zeigt der Bericht einzeln (pseudonym)

/** Sprache einer Anfrage, grob: de, en oder ?. */
function diagLang_(text) {
  var t = ' ' + String(text).toLowerCase().replace(/[^a-zäöüß]+/g, ' ') + ' ';
  var de = (t.match(/ (der|die|das|und|ist|nicht|mit|für|wir|soll) /g) || []).length, en = (t.match(/ (the|and|is|not|with|for|we|should|of|to) /g) || []).length;
  return de > en ? 'de' : en > de ? 'en' : '?';
}

/**
 * Trichter eines Falls, nur Zahlen und Kürzel: Rang je Weg (über alles Durchsuchte, 0 = nicht gesehen), Platz unter den
 * Kandidaten, Platz nach dem Reranker, angezeigter Platz, Stufe, Reranker-Werte (Ziel, Platz 10, bester Fremder),
 * Anfrage (Zeichen, Suchwörter, Sprache), Länge des Ziels, ob der stärkste Konkurrent im selben Stream liegt.
 */
function evalFunnel_(found, rows, hits, target, cs, built) {
  var tr = found.trace || {}, rk = function (r) { return tr[r] && tr[r][target] ? tr[r][target].rank : 0; };
  var cand = (found.candidates || []).indexOf(target) + 1, raw = evalDocRank_(rows, target);
  var shown = hits.map(function (h) { return h.source + ':' + h.id; }).indexOf(target) + 1;
  var stage = !rk('lex') && !rk('vec') && !rk('card') ? 'W' : !cand ? 'K' : !(raw && raw <= 10) ? 'R' : !(shown && shown <= 10) ? 'S' : 'ok';
  var docs = [], seen = {};
  rows.forEach(function (r) { var k = r.source + ':' + r.doc_id; if (!seen[k]) { seen[k] = true; docs.push({ k: k, s: typeof r.rerank === 'number' ? r.rerank : null, st: r.stream || null }); } });
  var gold = cs.gold || {}, mine = null, other = null;
  docs.forEach(function (d) {
    if (d.k === target) mine = d;
    else if (!gold[d.k] && !other) other = d;
  });
  var r3 = function (x) { return typeof x === 'number' ? Math.round(x * 1000) / 1000 : null; };
  if (!built._byKey) { built._byKey = {}; built.docs.forEach(function (d) { built._byKey[d.source + ':' + d.id] = d; }); }
  var td = built._byKey[target];
  return { l: rk('lex'), v: rk('vec'), c: rk('card'), p: cand, r: raw, s: shown, st: stage,
    sc: [r3(mine && mine.s), r3(docs[9] && docs[9].s), r3(other && other.s)],
    q: [String(cs.text).length, found.terms || 0, diagLang_(cs.text)], t: td ? String(td.body || '').length : 0,
    o: other && cs.stream ? (other.st === cs.stream ? 1 : 0) : null };
}

/**
 * Trichter auf dem Suchweg des Nachtlaufs (found.ov): W keiner der gewichteten Wege sah das Ziel (nicht in der Fusion),
 * K in der Fusion, aber nicht an den Reranker übergeben, M übergeben, aber ohne Bewertung, R bewertet, aber nach der
 * Ordnung hinter Platz 10, S von der Anzeige-Schwelle ausgeblendet. fr: Platz in der Fusion (0 = nicht dabei).
 */
function evalFunnelOv_(found, rows, hits, target, cs, built) {
  var f = evalFunnel_(found, rows, hits, target, cs, built), ov = found.ov;
  var fr = ov.fused.indexOf(target) + 1, passed = ov.passed.indexOf(target) >= 0;
  // Ohne Bewertungen (fin 'f': nur Fusion) fehlt keine Bewertung: ein übergebener Kandidat zählt als bewertet
  var scored = ov.scores ? !!(ov.scores.has && ov.scores.has(target)) : passed;
  f.fr = fr;
  f.st = !fr ? 'W' : !passed ? 'K' : !scored ? 'M' : !(f.r && f.r <= 10) ? 'R' : !(f.s && f.s <= 10) ? 'S' : 'ok';
  return f;
}

/** Pseudonym eines Falls: aus dem geheimen Salz, ohne das Salz nicht umkehrbar. */
function diagPseudo_(salt, id) { return 'P-' + textHash_(salt + ':' + id).replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toLowerCase(); }

function diagSalt_() {
  var props = PropertiesService.getScriptProperties(), s = props.getProperty('DIAG_SALZ');
  if (!s) { s = Utilities.getUuid(); props.setProperty('DIAG_SALZ', s); }
  return s;
}

// Feste Textbausteine des Berichts. Nur Wörter aus diesen Bausteinen dürfen im Bericht stehen (Selbstprüfung).
var DIAG_T_ = {
  head: 'Diagnose der Messung (teilbar: keine Titel, Texte, Ticketnummern oder Stream-Namen)',
  arm: 'Arm', armA: 'A Stand vorher', armB: 'B Stand neu', none: 'Noch keine Messung mit Trichter. Den Trichter des Nachtlaufs zeigt overnightReport in Ov.gs.',
  kinds: { w: 'Wünsche', d: 'Duplikat-Paare' },
  stages: 'Trichter (wo das richtige Ticket verloren geht): W kein Suchweg sah es, K nicht unter den Kandidaten, M an den Reranker übergeben aber ohne Bewertung, R vom Reranker hinter Platz 10, S von der Anzeige-Schwelle ausgeblendet, ok gefunden',
  recall: 'Ziel unter den ersten der Fusion (Kandidaten vor dem Reranker)',
  routes: 'Ziel unter den ersten 100 je Suchweg: Stichwörter, Abschnitte, Karten, nur ein einziger Weg',
  strata: 'Wunsch unter den ersten 10 je Bedingung', len: 'Anfrage kurz bis 120 Zeichen, mittel bis 400, lang darüber',
  lang: 'Sprache der Anfrage de en unklar', human: 'Wünsche von Menschen gegen Wünsche von Gemini',
  margin: 'Abstand im Reranker bei Verlust in Stufe R: Median bester Fremder minus Ziel', comp: 'Stärkster Konkurrent im selben Stream bei Verlust',
  flow: 'Wechsel der Stufe von A nach B je Fall (gepaart)', misses: 'Verfehlte Fälle (Pseudonym, Art, Stufe, Rang je Weg Stichwörter Abschnitte Karten, Kandidat, nach Reranker, angezeigt, Werte Ziel Platz zehn Fremder, Anfrage Zeichen Sprache, Ziel Zeichen, Konkurrent gleicher Stream ja nein)',
  check: 'Selbstprüfung: Wörter ersetzt, die nicht aus den festen Bausteinen stammen', ok: 'Selbstprüfung bestanden: nur feste Wörter, Zahlen und Pseudonyme',
  resolve: 'Auflösen nur im Editor auf dem Arbeitsrechner: Skripteigenschaft PSEUDONYM setzen, dann pseudonymAufloesen in Diagnose.gs',
  words: 'von Fälle Fall keine kein ja nein n p Median gleich besser schlechter unverändert Prozent Wunsch Duplikat'
};

function diagVocab_() {
  var v = {};
  var walk = function (x) { if (typeof x === 'string') (x.match(/[A-Za-zÄÖÜäöüß]+/g) || []).forEach(function (w) { v[w.toLowerCase()] = true; }); else if (x && typeof x === 'object') Object.keys(x).forEach(function (k) { walk(x[k]); }); };
  walk(DIAG_T_);
  if (typeof OV_T_ !== 'undefined') walk(OV_T_); // Bericht des Nachtlaufs (OvReport.gs)
  DIAG_STAGES_.forEach(function (s) { v[s.toLowerCase()] = true; });
  ['de', 'en', 'w', 'd', 'a', 'b', 'nan'].forEach(function (w) { v[w] = true; });
  return v;
}

/** Ersetzt jedes Wort, das nicht aus den Bausteinen stammt, und jede Ticketnummer. Liefert {text, replaced}. */
function diagSelfCheck_(text) {
  var vocab = diagVocab_(), replaced = 0;
  var out = String(text).replace(RAG_KEY_, function () { replaced += 1; return '▢'; });
  out = out.split(/(P-[a-z0-9]{6})/).map(function (part) {
    if (/^P-[a-z0-9]{6}$/.test(part)) return part;
    return part.replace(/[A-Za-zÄÖÜäöüß]+/g, function (w) { if (vocab[w.toLowerCase()]) return w; replaced += 1; return '▢'; });
  }).join('');
  return { text: out, replaced: replaced };
}

function diagPct_(a, n) { return n ? Math.round(100 * a / n) + ' Prozent von ' + n : 'keine Fälle'; }

/** Bericht aus dem Ergebnis je Fall eines oder zweier Arme (pa = A, pb = B oder null). */
function diagReport_(pa, pb, salt) {
  var L = [DIAG_T_.head];
  var arms = pb ? [[DIAG_T_.armA, pa], [DIAG_T_.armB, pb]] : [['', pa]];
  arms.forEach(function (arm) {
    var pc = arm[1] || {}, ids = Object.keys(pc).sort();
    ['w', 'd'].forEach(function (kind) {
      var rows = ids.map(function (id) { return pc[id]; }).filter(function (r) { return r._k === kind && r._f; });
      if (!rows.length) return;
      var cnt = {};
      rows.forEach(function (r) { cnt[r._f.st] = (cnt[r._f.st] || 0) + 1; });
      L.push('', (arm[0] ? DIAG_T_.arm + ' ' + arm[0] + ', ' : '') + DIAG_T_.kinds[kind] + ' (' + rows.length + ' Fälle)');
      L.push(DIAG_T_.stages + ': ' + DIAG_STAGES_.map(function (s) { return s + ' ' + (cnt[s] || 0); }).join(', '));
      if (rows.some(function (r) { return typeof r._f.fr === 'number'; })) {
        L.push(DIAG_T_.recall + ': ' + [30, 60, 100, 150].map(function (k) { return k + ' ' + diagPct_(rows.filter(function (r) { return r._f.fr && r._f.fr <= k; }).length, rows.length); }).join(', '));
      }
      var r100 = function (k) { return rows.filter(function (r) { return r._f[k] && r._f[k] <= 100; }).length; };
      var single = rows.filter(function (r) { return ['l', 'v', 'c'].filter(function (k) { return r._f[k] && r._f[k] <= 100; }).length === 1; }).length;
      L.push(DIAG_T_.routes + ': ' + [r100('l'), r100('v'), r100('c'), single].map(function (x) { return diagPct_(x, rows.length); }).join(', '));
      var hit = function (r) { return r._f.st === 'ok' ? 1 : 0; };
      var strat = function (name, f) {
        var g = {};
        rows.forEach(function (r) { var k = f(r); (g[k] = g[k] || [0, 0]); g[k][0] += hit(r); g[k][1] += 1; });
        L.push(name + ': ' + Object.keys(g).sort().map(function (k) { return k + ' ' + diagPct_(g[k][0], g[k][1]); }).join(', '));
      };
      if (kind === 'w') {
        L.push(DIAG_T_.strata + ':');
        strat(DIAG_T_.len, function (r) { return r._f.q[0] <= 120 ? 'kurz' : r._f.q[0] <= 400 ? 'mittel' : 'lang'; });
        strat(DIAG_T_.lang, function (r) { return r._f.q[2] === '?' ? 'unklar' : r._f.q[2]; });
        if (rows.some(function (r) { return r._h; })) strat(DIAG_T_.human, function (r) { return r._h ? 'Menschen' : 'Gemini'; });
      }
      var lostR = rows.filter(function (r) { return r._f.st === 'R' && typeof r._f.sc[0] === 'number' && typeof r._f.sc[2] === 'number'; }).map(function (r) { return r._f.sc[2] - r._f.sc[0]; });
      if (lostR.length) L.push(DIAG_T_.margin + ': ' + (Math.round(1000 * evalQuantile_(lostR, 0.5)) / 1000).toFixed(3).replace('.', ',') + ' (' + lostR.length + ' Fälle)');
      var lost = rows.filter(function (r) { return r._f.st !== 'ok' && r._f.o !== null; });
      if (lost.length) L.push(DIAG_T_.comp + ': ' + diagPct_(lost.filter(function (r) { return r._f.o === 1; }).length, lost.length));
    });
  });
  if (pb) {
    var flow = {};
    Object.keys(pa || {}).forEach(function (id) {
      var x = pa[id], y = pb[id];
      if (!x || !y || !x._f || !y._f || x._f.st === y._f.st) return;
      var k = x._f.st + ' nach ' + y._f.st;
      flow[k] = (flow[k] || 0) + 1;
    });
    var fk = Object.keys(flow).sort();
    L.push('', DIAG_T_.flow + ': ' + (fk.length ? fk.map(function (k) { return k + ' ' + flow[k]; }).join(', ') : 'keine'));
  }
  var last = pb || pa || {}, misses = Object.keys(last).sort().filter(function (id) { return last[id]._f && last[id]._f.st !== 'ok'; });
  if (misses.length) {
    L.push('', DIAG_T_.misses + ':');
    misses.slice(0, DIAG_MISSES_).forEach(function (id) {
      var r = last[id], f = r._f, n = function (x) { return typeof x === 'number' ? x.toFixed(3).replace('.', ',') : 'nan'; };
      L.push(diagPseudo_(salt, id) + ' ' + (r._k === 'w' ? 'Wunsch' : 'Duplikat') + ' ' + f.st + ' ' + [f.l, f.v, f.c].join('/') + ' ' + f.p + ' ' + f.r + ' ' + f.s + ' ' +
        n(f.sc[0]) + '/' + n(f.sc[1]) + '/' + n(f.sc[2]) + ' ' + f.q[0] + ' ' + (f.q[2] === '?' ? 'unklar' : f.q[2]) + ' ' + f.t + ' ' + (f.o === null ? 'nan' : f.o ? 'ja' : 'nein'));
    });
  }
  L.push('', DIAG_T_.resolve);
  var chk = diagSelfCheck_(L.join('\n'));
  return chk.text + '\n' + (chk.replaced ? DIAG_T_.check + ': ' + chk.replaced : DIAG_T_.ok);
}

/** Letztes Ergebnis mit Trichter: frühere A/B-Messung (zwei Arme) oder Qualitätsprüfung (ein Arm). */
function diagResult_(store) {
  var st = qualState_(store), r = st && st.result;
  if (!r) return null;
  if (r.ab) return { a: r.a && r.a.per_case, b: r.b && r.b.per_case };
  return { a: r.per_case, b: null };
}

/**
 * Im Editor (Diagnose.gs → diagnoseBericht): schreibt den teilbaren Bericht ins Protokoll. Er darf aus dem Firmennetz
 * kopiert werden: keine Titel, Texte, Ticketnummern oder Stream-Namen.
 */
function diagnoseBericht() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Die Diagnose braucht den Drive-Speicher (STORE_FOLDER_ID).');
  var res = diagResult_(c.store);
  var has = res && [res.a, res.b].some(function (pc) { return pc && Object.keys(pc).some(function (id) { return pc[id]._f; }); });
  var text = has ? diagReport_(res.a, res.b, diagSalt_()) : DIAG_T_.none;
  Logger.log(text);
  return text;
}

/**
 * Im Editor auf dem Arbeitsrechner (Diagnose.gs → pseudonymAufloesen): zeigt zum Pseudonym aus der Skripteigenschaft
 * PSEUDONYM (z. B. P-3f9a2c) den Fall mit Ticketnummer. Diese Ausgabe enthält Firmendaten und bleibt im Firmennetz.
 */
function pseudonymAufloesen() {
  var c = buildContainer(), want = String(PropertiesService.getScriptProperties().getProperty('PSEUDONYM') || '').trim().toLowerCase();
  if (!want) throw new ConfigError('Skripteigenschaft PSEUDONYM fehlt (z. B. P-3f9a2c aus dem Diagnosebericht).');
  var res = c.store ? diagResult_(c.store) : null, salt = diagSalt_(), found = [];
  [res && res.a, res && res.b].forEach(function (pc) { Object.keys(pc || {}).forEach(function (id) { if (diagPseudo_(salt, id).toLowerCase() === want && found.indexOf(id) < 0) found.push(id); }); });
  var text = found.length ? want + ' ist Fall ' + found.join(', ') + ' (Wunsch: Kennung in ' + GOLD3_FILE_ + '; Duplikat-Paar: neueres>älteres Ticket). Nur im Firmennetz verwenden.' :
    want + ': kein Fall in der letzten Messung.';
  Logger.log(text);
  return found;
}
