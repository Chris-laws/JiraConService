/**
 * Nachtlauf, Teil 4: Stand und Bericht. Der Bericht ist teilbar: keine Titel, Texte, Ticketnummern, Stream-Namen;
 * Fälle nur als Pseudonym (auflösbar im Editor mit pseudonymAufloesen). Feste Texte stehen in OV_T_, ihre Wörter zählen
 * für die Selbstprüfung (diagVocab_); was sonst an Wörtern auftaucht, wird ersetzt und gezählt.
 */

var OV_T_ = {
  head: 'Nachtlauf Bericht (teilbar, ohne Firmendaten)',
  words: 'Start Ende Dauer Stunden Minuten Phase Phasen erreicht fertig abgebrochen bei Fehler Grund ja nein keine kein Wert Werte Ziel Ziele ' +
    'Bestand Tickets Seiten Vektoren Karten Länge Wörter Index MB Ladezeit Einbettung Gemini Ranking je Aufruf Aufrufe Datensätze ' +
    'Durchsatz Sekunden Fall Fälle Median heutiger heute Weg Wege Suchweg Stichwörter Abschnitte Wunschkarte Teilanforderungen Formulierungen ' +
    'Absicht Vollkarte Doc Query Aufbau Rest Budget Wunsch Wünsche Duplikat Paare ausgefallen Zwischenspeicher ohne Anzeigeschwelle maßgeblich ' +
    'Validierung Runde Bester Gewinner Finalisten besser schlechter gleich gepaart Vorzeichentest p Gegenprobe Drittel geringster Überschneidung ' +
    'Menschen Lockbox geöffnet Aktivierung aktiviert zurückgeschaltet Rückfall overnightRollback Kandidaten vor dem Reranker Fusion Tiefe Pool alle ' +
    'Reihenfolge nur gemischt Gewicht Schutzkennzahlen Laufzeit ms angenommen abgelehnt Schutzkennzahl Gewinn hält in der Echo des Generators ' +
    'nicht entscheidbar zu wenige mit Unterschied gesicherter wish dup recall stream wrong new false all vec mut cand und von bis A B Hinweis ' +
    'Zeitbudget QAS PROD wird nie berührt Stand Vergleich Trichter Ergebnisse Einstellung aus an nach Messung Entwicklungshälfte verschlossene ' +
    'Hälfte Abgleich pausiert wieder Schutz Reranker Treffer unter ersten zehn Platz eins prüfen Optimierung zufällige Einstellungen Teilmenge ' +
    'Prüfung Verbindung Version passt APIs geprüft Liste Anfragen KI Laufzeiten Sucheinstellung Formulierung belegte erzeugt Zahl Stufen',
  phases: 'PRECHECK BASELINE RETRIEVAL CACHE SCREENING OPTIMIZATION BUILD RANKS FINALISTS VALIDATION LOCKBOX ACTIVATE REPORT DONE',
  ch: { lex: 'Stichwörter', vec: 'Abschnitte', card: 'Karten', lexW: 'Wunschkarte Stichwörter', vecW: 'Wunschkarte Abschnitte', cardW: 'Wunschkarte Karten',
    lexP: 'Teilanforderungen Stichwörter', vecP: 'Teilanforderungen Abschnitte', cardP: 'Teilanforderungen Karten', d2q: 'Aufbau Formulierungen',
    d2qW: 'Aufbau Formulierungen Wunschkarte', intent: 'Aufbau Absicht', card2: 'Aufbau Vollkarte', card2W: 'Aufbau Vollkarte Wunschkarte' },
  fin: { f: 'nur Fusion', r: 'Reihenfolge Reranker', m: 'Reranker und Fusion gemischt', g: 'Gemini Reranker' },
  // Ranking-Lauf (OvRank.gs)
  rank: 'Ranking Lauf Grundlage aktiver aktiv Prompt neuer bisheriger Modell Modelle antwortet Stufe zweite Liste Mischung Einzelwerte Plätze ' +
    'Auswahl offline Kombinationen Varianten Variante bewertet Kosten geschätzt Dollar Grenze Tokens Eingabe Ausgabe Anteil Lauf zwei ' +
    'gemeinsamer gemeinsam Urteil Versuch bisherigen fehlt fehlen gemessen Pflicht Gruppen Tickets zusammenhängend ausgeschlossen schon ' +
    'benutzt genutzt Fallmenge vier neue unabhängige Rang gemini flash lite pro preview HTTP ok full verdict own cited mut Erkennung ' +
    'vorhandener Ende zu Ende Gesamtlaufzeit Hälften verschoben Teil Kandidatenrecall Kosten Abbruch weil davon der App für'
};

/** Einstellung in Worten (ohne Kürzel, besteht die Selbstprüfung). */
function ovCfgWords_(cfg) {
  if (!cfg) return 'keine';
  var w = OV_CHANNELS_.filter(function (ch) { return cfg.w && cfg.w[ch]; }).map(function (ch) { return OV_T_.ch[ch] + ' ' + String(cfg.w[ch]).replace('.', ','); });
  return w.join(', ') + '; Fusion k ' + cfg.k + ', Tiefe ' + cfg.depth + ', Pool ' + (cfg.pool ? cfg.pool : 'alle') + ', ' + OV_T_.fin[cfg.fin] +
    (cfg.fin === 'm' ? ' Gewicht ' + cfg.wr : '') + (cfg.fin === 'g' ? '; ' + ovRankWords_(cfg) : '');
}

/** Reranker einer Einstellung in Worten (Ranking-Lauf). */
function ovRankWords_(cfg) {
  var num = function (x) { return String(x).replace('.', ','); };
  return (cfg.rv === 2 ? 'neuer Prompt' : 'bisheriger Prompt') + ', Modell ' + (cfg.rm || 'der App') + ', ' + (cfg.n || OV_GEMINI_TOP_) + ' Plätze' +
    (cfg.a ? ', Mischung Fusion ' + num(cfg.a) : '') + (cfg.lm ? ', zweite Stufe Liste ' + cfg.lm + ' ' + (cfg.ln || OVR_LN_) + ' Plätze Gewicht ' + num(cfg.lb === undefined ? 1 : cfg.lb) : '') +
    (cfg.one ? ', gemeinsamer Suchweg für Urteil und Stream' : '');
}

function ovP_(x) { return typeof x === 'number' ? (Math.round(x * 1000) / 10).toFixed(1).replace('.', ',') + ' Prozent' : 'kein Wert'; }
function ovMed_(list) { return list && list.length ? evalQuantile_(list, 0.5) : 0; }

function ovStatusText_(st) {
  if (!st) return 'Kein Nachtlauf vorhanden. Starten mit Ov.gs → overnightStart.';
  var L = ['Nachtlauf ' + st.id + ': Phase ' + st.phase + (st.stopped ? ' (angehalten)' : '') + (st.error ? ' (Fehler: ' + st.error + ')' : ''),
    'Start ' + st.started + ', Etappen ' + st.runs + ', Rest Budget ' + Math.max(0, Math.round((st.endAt - Date.now()) / 360000) / 10) + ' Stunden', st.cap ? 'Kosten bisher: ' + ((st.usage || {}).llm || 0) + ' von höchstens ' + st.cap.llm + ' Gemini-Aufrufen, geschätzt ' + ((st.usage || {}).usd || 0) + ' von höchstens ' + st.cap.usd + ' Dollar'
      : 'Kosten bisher: ' + ((st.usage || {}).rq || 0) + ' von höchstens ' + OV_COST_MAX_.rq + ' Ranking-Abfragen, ' + ((st.usage || {}).llm || 0) + ' von ' + OV_COST_MAX_.llm + ' Gemini-Aufrufen'];
  if (st.cache) L.push('Zwischenspeicher: ' + st.cache.at + ' von ' + ((st.cases && st.cases.w) || 0) + ' + ' + ((st.cases && st.cases.d) || 0) + ' Fällen, ' + Math.round(ovMed_(st.cache.ms) / 100) / 10 + ' s je Fall');
  if (st.opt && st.opt.cand) L.push('Optimierung Runde ' + st.opt.round + ': ' + st.opt.at + ' von ' + st.opt.cand.length);
  if (st.sel) L.push('Auswahl' + (st.sel.pass === 2 ? ' Lauf 2' : '') + ': ' + Math.min(st.sel.at, st.sel.n) + ' von ' + st.sel.n + ' Fällen, ' + Math.round(ovMed_(st.sel.ms) / 100) / 10 + ' s je Fall');
  if (st.build) L.push('Aufbau: ' + st.build.at + ' Tickets, ' + st.build.made + ' mit Ergebnis');
  if (st.best) L.push('Bester bisher: Wunsch@10 ' + ovP_(st.best.metrics.wish10) + ' (Zwischenspeicher)');
  ['val', 'lock'].forEach(function (k) {
    var v = st[k];
    if (v && v.armA) L.push((k === 'val' ? 'Validierung' : 'Lockbox') + ': A ' + v.armA.from + ', B ' + v.armB.from + ' Fälle');
    if (st[k + 'Result']) L.push((k === 'val' ? 'Validierung' : 'Lockbox') + ': ' + st[k + 'Result'].verdict);
  });
  var trig = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'overnightWeiter'; }).length;
  if (st.phase !== 'DONE' && !st.stopped && !trig) L.push('Achtung: keine nächste Etappe geplant. Weiter mit overnightResume.');
  if (st.at && st.phase !== 'DONE' && Date.now() - new Date(st.at).getTime() > 15 * 60000) L.push('Achtung: letzte Etappe vor mehr als 15 Minuten. Weiter mit overnightResume.');
  L.push('Protokoll:');
  (st.log || []).slice(-15).forEach(function (x) { L.push('  ' + x); });
  return L.join('\n');
}

/** Bericht. interim: auch während des Laufs (dann ohne Abschluss-Teile). */
function ovReportText_(st, interim) {
  if (!st) return 'Kein Nachtlauf vorhanden.';
  if (st.kind === 'rank') return ovRankReportText_(st, interim);
  var L = [OV_T_.head, ''], inv = st.inv || {}, u = st.usage || {};
  L.push('Start ' + String(st.started).slice(0, 16).replace('T', ' ') + ', Dauer ' + Math.round((Date.now() - st.t0) / 360000) / 10 + ' Stunden, Phase ' + st.phase +
    (st.failedAt ? ', abgebrochen bei Phase ' + st.failedAt : '') + (st.error ? ', Fehler' : ''));
  L.push('Bestand: ' + (inv.docs || 0) + ' Tickets und Seiten (' + (inv.jira || 0) + ' Tickets), ' + (inv.items || 0) + ' Vektoren, ' + (inv.cards || 0) + ' Karten, ' +
    'Länge in Wörtern 10/50/90 Prozent und max ' + (inv.len || []).join('/') + ', Index ' + String(inv.index_mb || 0).replace('.', ',') + ' MB, Ladezeit ' + (inv.load_ms || 0) + ' ms');
  var api = st.api || {};
  L.push('APIs geprüft: Einbettung ' + (api.emb ? 'ja' : 'nein') + ', Gemini ' + (api.llm ? 'ja' : 'nein') + ', Ranking ' + (api.rank ? api.rank + ' Datensätze je Aufruf' : 'nein'));
  L.push('Aufrufe: Ranking ' + (u.rank || 0) + ' (' + (u.rq || 0) + ' abgerechnete Abfragen, Grenze ' + OV_COST_MAX_.rq + '), Gemini ' + (u.llm || 0) + ' (Grenze ' + OV_COST_MAX_.llm + '), Einbettung ' + (u.emb || 0) + (st.costStop ? '. Kostengrenze erreicht, Lauf vorzeitig beendet' : ''));
  if (st.cache) {
    var cm = st.cache.chMs || {};
    L.push('Durchsatz Zwischenspeicher: Median ' + Math.round(ovMed_(st.cache.ms) / 100) / 10 + ' Sekunden je Fall; Laufzeiten Median ms: heutiger Weg ' + ovMed_(cm.legacy) +
      ', Suchweg ' + ovMed_(cm.base) + ', Wunschkarte ' + ovMed_(cm.W) + ', Teilanforderungen ' + ovMed_(cm.P) + ', Reranker ' + ovMed_(cm.R));
  }
  if (st.cases) L.push('Fälle: ' + st.cases.w + ' Wünsche, ' + st.cases.d + ' Duplikat Paare' + (st.optCases ? ', in der Optimierung ' + st.optCases + ' (Rest ausgefallen)' : ''));
  if (st.baseline) L.push('Heute (Zwischenspeicher, mit Anzeigeschwelle): wish10 ' + ovP_(st.baseline.wish10) + ', wish1 ' + ovP_(st.baseline.wish1) + ', dup10 ' + ovP_(st.baseline.dup10));
  if (st.chanRecall) {
    L.push('Kandidaten vor dem Reranker, Ziel unter den ersten 200 je Weg:');
    OV_CHANNELS_.forEach(function (ch) { if (st.chanRecall[ch] !== undefined) L.push('  ' + OV_T_.ch[ch] + ': ' + ovP_(st.chanRecall[ch])); });
  }
  Object.keys(st.bestRound || {}).forEach(function (r) {
    var b = st.bestRound[r];
    L.push('Runde ' + r + ' Bester (Zwischenspeicher ohne Anzeigeschwelle): wish10 ' + ovP_(b.metrics.wish10) + ', wish1 ' + ovP_(b.metrics.wish1) + ', dup10 ' +
      ovP_(b.metrics.dup10) + ', cand200 ' + ovP_(b.metrics.cand200) + (b.today ? '; heute im selben Maß wish10 ' + ovP_(b.today.wish10) : ''));
  });
  if (st.opt && st.opt.tested) L.push('Optimierung: ' + st.opt.tested + ' Einstellungen auf der Teilmenge, die besten ' + OV_KEEP_ + ' auf allen Fällen');
  if (st.build) L.push('Aufbau: ' + st.build.made + ' Tickets mit Ergebnis, ' + st.build.queries + ' belegte Formulierungen, ohne Ergebnis ' + st.build.dropped);
  if (st.finalists) {
    L.push('Finalisten (Zwischenspeicher, gepaart gegen heute):');
    st.finalists.forEach(function (f, i) {
      L.push('  ' + (i + 1) + ': wish10 ' + ovP_(f.wish10) + ', wish1 ' + ovP_(f.wish1) + ', dup10 ' + ovP_(f.dup10) + (typeof f.p === 'number' ? ', besser ' + f.better + ', schlechter ' + f.worse + ', p ' + f.p.toFixed(3).replace('.', ',') : ''));
    });
  }
  if (st.winner) L.push('Gewinner: ' + ovCfgWords_(st.winner.cfg));
  var ab = function (name, r) { ovAbText_(L, name, r); };
  ab('Validierung Entwicklungshälfte', st.valResult);
  ab('Lockbox verschlossene Hälfte', st.lockResult);
  if (st.lockboxUsed) L.push('Lockbox: schon früher geöffnet, keine zweite Prüfung, keine Aktivierung');
  if (!interim) {
    var act = st.activation;
    L.push(act && act.ok ? 'Aktivierung: aktiviert in QAS. Rückfall jederzeit mit overnightRollback.' :
      act ? 'Aktivierung: nein, zurückgeschaltet' : 'Aktivierung: nein, heutiger Weg bleibt');
    var fin = st.lockResult && st.lockResult.b ? st.lockResult.b.metrics : st.valResult && st.valResult.b ? st.valResult.b.metrics : null;
    if (fin) L.push('Ziele: wish10 mindestens 85 Prozent ' + (fin.wish10 >= 0.85 ? 'erreicht' : 'nicht erreicht') + ', wish1 mindestens 65 Prozent ' + (fin.wish1 >= 0.65 ? 'erreicht' : 'nicht erreicht') +
      ', dup10 mindestens 90 Prozent ' + (fin.dup_recall10 >= 0.9 ? 'erreicht' : 'nicht erreicht'));
    var bw = st.bestRound && (st.bestRound.B || st.bestRound.A);
    if (bw) L.push('Ziel cand200 mindestens 95 Prozent (Zwischenspeicher): ' + (bw.metrics.cand200 >= 0.95 ? 'erreicht' : 'nicht erreicht'));
  }
  L.push('Hinweis: Werte aus dem Zwischenspeicher sind ohne Anzeigeschwelle; maßgeblich sind Validierung und Lockbox. PROD wird nie berührt.');
  var chk = diagSelfCheck_(L.join('\n'));
  var text = chk.text + '\n' + (chk.replaced ? DIAG_T_.check + ': ' + chk.replaced : DIAG_T_.ok);
  if (st.valPer) text += '\n\n' + diagReport_(st.valPer.a, st.valPer.b, diagSalt_());
  return text;
}

function ovFunnelText_(c) { return DIAG_STAGES_.map(function (k) { return k + ' ' + (c[k] || 0); }).join(', '); }

/** Ergebnis einer gepaarten Prüfung in Zeilen (Validierung oder Lockbox). */
function ovAbText_(L, name, r) {
  if (!r) return;
  var m = r.main || {}, a = r.a.metrics || {}, b = r.b.metrics || {}, p = function (x) { return typeof x === 'number' ? x.toFixed(3).replace('.', ',') : 'kein Wert'; };
  L.push(name + ': ' + r.verdict);
  L.push('  wish10 A ' + ovP_(a.wish10) + ', B ' + ovP_(b.wish10) + '; besser ' + m.better + ', schlechter ' + m.worse + ', p ' + p(m.p));
  L.push('  wish1 A ' + ovP_(a.wish1) + ', B ' + ovP_(b.wish1) + '; dup10 A ' + ovP_(a.dup_recall10) + ', B ' + ovP_(b.dup_recall10) +
    '; stream wrong A ' + ovP_(a.stream_wrong) + ', B ' + ovP_(b.stream_wrong) + '; new false all A ' + ovP_(a.new_false_all) + ', B ' + ovP_(b.new_false_all));
  if (typeof a.wish_own_cited === 'number' || typeof b.wish_own_cited === 'number') L.push('  wish own cited A ' + ovP_(a.wish_own_cited) + ', B ' + ovP_(b.wish_own_cited) +
    '; wish mut all A ' + ovP_(a.wish_mut_all) + ', B ' + ovP_(b.wish_mut_all) + '; wish stream wrong A ' + ovP_(a.wish_stream_wrong) + ', B ' + ovP_(b.wish_stream_wrong));
  L.push('  Laufzeit p95 ms A ' + (a.ms_p95 || 0) + ', B ' + (b.ms_p95 || 0) + (a.ms_full_p95 || b.ms_full_p95 ? '; Ende zu Ende mit Urteil A ' + (a.ms_full_p95 || 0) + ', B ' + (b.ms_full_p95 || 0) : ''));
  var bad = (r.guards || []).filter(function (g) { return g.bad; }).map(function (g) { return g.name.replace(/_/g, ' '); });
  if (bad.length) L.push('  Schutzkennzahl schlechter: ' + bad.join(', '));
  if (r.missing && r.missing.length) L.push('  Pflicht Schutzkennzahl nicht gemessen: ' + r.missing.map(function (g) { return g.replace(/_/g, ' '); }).join(', '));
  if (r.low) L.push('  Gegenprobe Drittel geringster Überschneidung: besser ' + r.low.better + ', schlechter ' + r.low.worse);
  if (r.human && r.human.n) L.push('  Wünsche von Menschen: besser ' + r.human.better + ', schlechter ' + r.human.worse);
  if (r.funnel) L.push('  Trichter A ' + ovFunnelText_(r.funnel.a) + '; B ' + ovFunnelText_(r.funnel.b));
}

/** Bericht des Ranking-Laufs (OvRank.gs), teilbar wie der Bericht des Nachtlaufs. */
function ovRankReportText_(st, interim) {
  var L = ['Ranking Lauf Bericht (teilbar, ohne Firmendaten)', ''], u = st.usage || {}, num = function (x) { return String(x).replace('.', ','); };
  L.push('Start ' + String(st.started).slice(0, 16).replace('T', ' ') + ', Dauer ' + Math.round((Date.now() - st.t0) / 360000) / 10 + ' Stunden, Phase ' + st.phase +
    (st.failedAt ? ', abgebrochen bei Phase ' + st.failedAt : '') + (st.error ? ', Fehler' : ''));
  L.push('Grundlage aktiver Weg: ' + ovCfgWords_(st.base));
  if (st.models) L.push('Modelle geprüft: ' + Object.keys(st.models).map(function (m) {
    var x = st.models[m], code = /HTTP \d{3}/.exec(x.note || '');
    return m + ' ' + (x.ok ? 'ja' : 'nein' + (code ? ' ' + code[0] : ''));
  }).join(', '));
  L.push('Kosten: Gemini ' + (u.llm || 0) + ' Aufrufe (Grenze ' + (st.cap ? st.cap.llm : 0) + '), geschätzt ' + num(u.usd || 0) + ' Dollar (Grenze ' + (st.cap ? st.cap.usd : 0) + ')' +
    (st.costStop ? '. Kostengrenze erreicht, Lauf vorzeitig beendet' : ''));
  Object.keys(u.tok || {}).sort().forEach(function (m) {
    var t = u.tok[m];
    L.push('  ' + m + ': ' + t[3] + ' Aufrufe, Tokens Eingabe ' + t[0] + ', Ausgabe ' + (t[1] + t[2]));
  });
  if (st.cases) L.push('Fälle Auswahl Entwicklungshälfte: ' + st.cases.w + ' Wünsche, ' + st.cases.d + ' Duplikat Paare');
  if (st.lock4) L.push('Neue Lockbox Fallmenge vier: ' + st.lock4.n + ' Fälle, ' + st.lock4.w + ' Wünsche' + (st.lock4.info ? ' (ausgeschlossen: ' + st.lock4.info.used +
    ' schon genutzt, ' + st.lock4.info.mixed + ' zusammenhängend mit der Entwicklungshälfte)' : ''));
  var sr = st.selResult;
  if (sr) {
    L.push('Auswahl offline (ohne Anzeigeschwelle): ' + sr.n + ' Fälle, ' + sr.combos + ' Kombinationen' + (sr.cut ? ', Kostenanteil erreicht nach ' + sr.cut + ' Fällen' : '') + (sr.p2 ? ', mit Lauf zwei Plätze 61 bis 100' : ''));
    L.push('  Kandidatenrecall Fusion: Ziel unter den ersten 30 ' + ovP_(sr.recall[30]) + ', 60 ' + ovP_(sr.recall[60]) + ', 100 ' + ovP_(sr.recall[100]) + ', 150 ' + ovP_(sr.recall[150]));
    if (sr.ref) L.push('  aktiver Reranker: wish10 ' + ovP_(sr.ref.wish10) + ', wish1 ' + ovP_(sr.ref.wish1) + ', dup10 ' + ovP_(sr.ref.dup10));
    sr.top.forEach(function (x, i) { L.push('  ' + (i + 1) + ': ' + ovComboWords_(x.name) + ': wish10 ' + ovP_(x.wish10) + ', wish1 ' + ovP_(x.wish1) + ', dup10 ' + ovP_(x.dup10)); });
    L.push('  Gewinner offline: ' + ovComboWords_(sr.win.name) + ': wish10 ' + ovP_(sr.win.wish10));
  }
  if (st.winner) L.push('Gewinner: ' + ovRankWords_(st.winner.cfg));
  if (st.oneTried) L.push('Erster Versuch mit gemeinsamem Suchweg: ' + st.oneTried.verdict + '; zweiter Versuch mit den bisherigen Kandidaten für Urteil und Stream');
  ovAbText_(L, 'Validierung Entwicklungshälfte', st.valResult);
  ovAbText_(L, 'Lockbox Fallmenge vier', st.lockResult);
  if (st.lockboxUsed) L.push('Lockbox: schon früher geöffnet, keine zweite Prüfung, keine Aktivierung');
  if (!interim) {
    var act = st.activation;
    L.push(act && act.ok ? 'Aktivierung: aktiviert in QAS. Rückfall jederzeit mit overnightRollback auf den bisherigen aktiven Weg.' :
      act ? 'Aktivierung: nein, zurückgeschaltet' : 'Aktivierung: nein, der aktive Weg bleibt');
    var fin = st.lockResult && st.lockResult.b ? st.lockResult.b.metrics : st.valResult && st.valResult.b ? st.valResult.b.metrics : null;
    if (fin) L.push('Ziel wish10 mindestens 85 Prozent: ' + (fin.wish10 >= 0.85 ? 'erreicht' : 'nicht erreicht') + ' (' + ovP_(fin.wish10) + ')');
  }
  L.push('Hinweis: Werte der Auswahl sind offline und ohne Anzeigeschwelle; maßgeblich sind Validierung und Lockbox. PROD wird nie berührt.');
  var chk = diagSelfCheck_(L.join('\n'));
  var text = chk.text + '\n' + (chk.replaced ? DIAG_T_.check + ': ' + chk.replaced : DIAG_T_.ok);
  if (st.valPer) text += '\n\n' + diagReport_(st.valPer.a, st.valPer.b, diagSalt_());
  return text;
}

/** Name einer Kombination der Auswahl in Worten (g1, g2@Modell, a, L, b, n). */
function ovComboWords_(name) {
  var p = String(name).split('|'), v = p[0], out = [v === 'g1' ? 'bisheriger Prompt' : 'neuer Prompt' + (v.indexOf('@') > 0 ? ' Modell ' + v.split('@')[1] : '')];
  p.slice(1).forEach(function (x) {
    if (/^a/.test(x) && x !== 'a0') out.push('Mischung Fusion ' + x.slice(1).replace('.', ','));
    if (/^L/.test(x)) out.push('Liste ' + x.slice(1));
    if (/^b/.test(x) && p.some(function (y) { return /^L/.test(y); })) out.push('Gewicht ' + x.slice(1).replace('.', ','));
    if (/^n/.test(x)) out.push(x.slice(1) + ' Plätze');
  });
  return out.join(', ');
}
