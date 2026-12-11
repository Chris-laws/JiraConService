/**
 * Nachtlauf, Teil 4: Stand und Bericht. Der Bericht ist teilbar: keine Titel, Texte, Ticketnummern, Stream-Namen;
 * Fälle nur als Pseudonym (auflösbar im Editor mit pseudonymAufloesen). Feste Texte stehen in OV_T_, ihre Wörter zählen
 * für die Selbstprüfung (diagVocab_); was sonst an Wörtern auftaucht, wird ersetzt und gezählt.
 */

var OV_T_ = {
  head: 'Nachtlauf Bericht (teilbar, ohne Firmendaten)',
  words: 'Aus Teilen verschiedener Tickets mit Nachprüfung verbundenem Beleg Mit plus neue Anforderung davon durch Prüfung Neu erfundene Zusatzanforderung fälschlich eigenes als ausgeblendet Paar erkannt Start Ende Dauer Stunden Minuten Phase Phasen erreicht fertig abgebrochen bei Fehler Grund ja nein keine kein Wert Werte Ziel Ziele ' +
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
    'vorhandener Ende zu Ende Gesamtlaufzeit Hälften verschoben Teil Kandidatenrecall Kosten Abbruch weil davon der App für',
  // Auflagen des Prüf-Rats (Wirkung, Obergrenze, Übergabe); Kürzel der Einstellung, damit die Übergabe-Notiz sie nennen darf
  rat: 'Die Wirkung schätzt die Lockbox die sind auf dev durch verzerrt erwartete minus Prozentpunkte Intervall Wilson Unterschied unter den ' +
    'Obergrenze diesem Kandidatenkreis höchstens erste damit erreichbar strengere Schwelle Versuch dünn nur geprüft Abgleich früheren ' +
    'abweichend unbekannt getrennt sicher ohne Stream Duplikat abgebrochene Etappen Endpunkt global regional Datenresidenz läuft ' +
    'live Haupt Kennzahl eigenem gepaart Urteil Urteils prüft ganzem Ticket Wunsch Urteilstest Gegenprobe abgedeckt rq rq2 Entwicklungshälfte ' +
    'Schritte ganze Teile je Fall länger dreitausend Zeichen eigenes Kandidaten Teil belegt Leitplanke gekappt Anforderung außerhalb Platz eins alle gibt es mit neuer fälschlich als ' +
    'aktive bleibt feste Variante Kurztest ohne Kostengrenze vorzeitig beendet am Teurerer Reranker verworfen weniger als Prozentpunkte besser der beste nicht teurere Betriebskosten Anfrage Anfragen gemessenen Cent Tag etwa Monat übrige Suche Gewinner mit dem Teilantworten bewertete bewertet nicht alle Kandidaten Listen Schritt genähert Übergabe Notiz gesetzte Felder Feld Bedeutung ' +
    'Rückweg stellt Stand vor dem Lauf her Ov gs Version Rang Plätze ordnet gegenüber Einzelwerten ersetzt alten zweiten so viele ' +
    'fehlt Mischung Anteil Einstellung mit Erster zweiter gemeinsamem gemeinsamen Danach erst echt v Fällen jederzeit aktiven mindestens aktivierte über',
  keys: 'rv rm a n lm ln lb one rq',
  // Bedeutung der Felder einer Ranking-Einstellung (Übergabe-Notiz); steht hier, damit die Wörter zur Selbstprüfung zählen
  km: {
    rv: 'Version des Reranker Prompts: 1 bisheriger, 2 neuer Prompt mit Wunschkarte und Teilanforderungen',
    rm: 'Gemini Modell des Rerankers; fehlt es, gilt das Modell der App',
    a: 'Anteil der Fusion in der Mischung mit dem Gemini Rang; 0 heißt nur Reranker',
    n: 'so viele Plätze der Fusion bewertet der Reranker',
    lm: 'Modell der zweiten Stufe Liste; fehlt es, gibt es keine zweite Stufe',
    ln: 'so viele Plätze ordnet die zweite Stufe',
    lb: 'Gewicht der zweiten Stufe gegenüber den Einzelwerten',
    one: 'gemeinsamer Suchweg für Urteil und Stream; ersetzt den alten zweiten Reranker',
    rq: 'Version des Urteils: 2 prüft mit ganzem Ticket und ganzem Wunsch'
  }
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
    (cfg.one ? ', gemeinsamer Suchweg für Urteil und Stream' : '') + (cfg.rq === 2 ? ', Urteil mit ganzem Ticket und ganzem Wunsch' : '');
}

var OV_STATUS_PRIVATE_ = 'ACHTUNG: Dieser Status enthält Roh-Fehlertexte und Protokollzeilen ohne Selbstprüfung. Nicht teilen. Teilbar ist nur der Bericht (Ov.gs → overnightReport).';

function ovP_(x) { return typeof x === 'number' ? (Math.round(x * 1000) / 10).toFixed(1).replace('.', ',') + ' Prozent' : 'kein Wert'; }
function ovMed_(list) { return list && list.length ? evalQuantile_(list, 0.5) : 0; }

function ovStatusText_(st) {
  if (!st) return 'Kein Nachtlauf vorhanden. Starten mit Ov.gs → overnightStart.';
  // Status zeigt Fehlermeldungen und Protokoll ungefiltert (Rohtexte von Google, Modellen, Tickets): nur für den Betreiber
  var L = [OV_STATUS_PRIVATE_, 'Nachtlauf ' + st.id + ': Phase ' + st.phase + (st.stopped ? ' (angehalten)' : '') + (st.error ? ' (Fehler: ' + st.error + ')' : ''),
    'Start ' + st.started + ', Etappen ' + st.runs + ', Rest Budget ' + Math.max(0, Math.round((st.endAt - Date.now()) / 360000) / 10) + ' Stunden', st.cap ? 'Kosten bisher: ' + ((st.usage || {}).llm || 0) + ' von höchstens ' + st.cap.llm + ' Gemini-Aufrufen, geschätzt ' + ((st.usage || {}).usd || 0) + ' von höchstens ' + st.cap.usd + ' Dollar'
      : 'Kosten bisher: ' + ((st.usage || {}).rq || 0) + ' von höchstens ' + OV_COST_MAX_.rq + ' Ranking-Abfragen, ' + ((st.usage || {}).llm || 0) + ' von ' + OV_COST_MAX_.llm + ' Gemini-Aufrufen'];
  if (st.cache) L.push('Zwischenspeicher: ' + st.cache.at + ' von ' + ((st.cases && st.cases.w) || 0) + ' + ' + ((st.cases && st.cases.d) || 0) + ' Fällen, ' + Math.round(ovMed_(st.cache.ms) / 100) / 10 + ' s je Fall');
  if (st.opt && st.opt.cand) L.push('Optimierung Runde ' + st.opt.round + ': ' + st.opt.at + ' von ' + st.opt.cand.length);
  if (st.sel && st.quick !== 'urteil') L.push('Auswahl' + (st.sel.pass === 2 ? ' Lauf 2' : '') + ': ' + Math.min(st.sel.at, st.sel.n) + ' von ' + st.sel.n + ' Fällen, ' + Math.round(ovMed_(st.sel.ms) / 100) / 10 + ' s je Fall');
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
  var mk = m.key || 'wish10'; // Haupt-Kennzahl (Urteilstest: wish own all)
  L.push('  ' + mk.replace(/_/g, ' ') + ' A ' + ovP_(a[mk]) + ', B ' + ovP_(b[mk]) + '; besser ' + m.better + ', schlechter ' + m.worse + ', p ' + p(m.p));
  if (mk !== 'wish10') L.push('  wish10 A ' + ovP_(a.wish10) + ', B ' + ovP_(b.wish10));
  L.push('  wish1 A ' + ovP_(a.wish1) + ', B ' + ovP_(b.wish1) + '; dup10 A ' + ovP_(a.dup_recall10) + ', B ' + ovP_(b.dup_recall10) +
    '; stream wrong A ' + ovP_(a.stream_wrong) + ', B ' + ovP_(b.stream_wrong) + '; new false all A ' + ovP_(a.new_false_all) + ', B ' + ovP_(b.new_false_all));
  if (typeof a.wish_own_cited === 'number' || typeof b.wish_own_cited === 'number') L.push('  wish own cited A ' + ovP_(a.wish_own_cited) + ', B ' + ovP_(b.wish_own_cited) +
    '; wish mut all A ' + ovP_(a.wish_mut_all) + ', B ' + ovP_(b.wish_mut_all) + '; wish stream wrong A ' + ovP_(a.wish_stream_wrong) + ', B ' + ovP_(b.wish_stream_wrong));
  // Urteilstest: die Schritte des Urteils, getrennt für ganze Tickets als Wunsch (wie ein Test in der App) und für Wünsche
  var dec = function (x) { return typeof x === 'number' ? (Math.round(x * 10) / 10).toFixed(1).replace('.', ',') : 'kein Wert'; };
  [['l', 'Ticket als Wunsch'], ['w', 'Wunsch']].forEach(function (s) {
    var k = function (x) { return s[0] + '_' + x; };
    if (typeof a[k('parts')] !== 'number' && typeof b[k('parts')] !== 'number') return;
    L.push('  ' + s[1] + ' Schritte: Teile je Fall A ' + dec(a[k('parts')]) + ', B ' + dec(b[k('parts')]) + '; eigenes Ticket unter den Kandidaten je Teil A ' +
      ovP_(a[k('cand')]) + ', B ' + ovP_(b[k('cand')]) + '; Teil mit eigenem Ticket belegt A ' + ovP_(a[k('part_own')]) + ', B ' + ovP_(b[k('part_own')]) +
      '; von der Leitplanke gekappt A ' + ovP_(a[k('capped')]) + ', B ' + ovP_(b[k('capped')]) + '; Anforderung außerhalb der Teile A ' + ovP_(a[k('rest')]) + ', B ' + ovP_(b[k('rest')]));
  });
  if (typeof a.live_own_all === 'number' || typeof b.live_own_all === 'number') L.push('  Ticket als Wunsch: Platz eins A ' + ovP_(a.live1) + ', B ' + ovP_(b.live1) +
    '; alle gibt es schon A ' + ovP_(a.live_own_all) + ', B ' + ovP_(b.live_own_all) + '; mit neuer Anforderung fälschlich alle gibt es schon A ' + ovP_(a.live_mut_all) + ', B ' + ovP_(b.live_mut_all) +
    '; ohne eigenes Ticket fälschlich alle gibt es schon A ' + ovP_(a.live_false_all) + ', B ' + ovP_(b.live_false_all) + '; länger als dreitausend Zeichen ' + ovP_(b.l_long));
  // Eigene Duplikat-Prüfung (bis 11.12.2026, ersetzt durch die Ganzprüfung rqWhole_; Werte seitdem 0): welcher Anteil von „gibt es schon“ allein durch sie entstand
  if (typeof b.wish_own_dup === 'number' || typeof b.new_false_dup === 'number') L.push('  davon durch die Duplikat-Prüfung: Neu-Fall fälschlich B ' + ovP_(b.new_false_dup) +
    '; erfundene Zusatzanforderung fälschlich B ' + ovP_(b.wish_mut_dup) + '; eigenes Ticket als Duplikat B ' + ovP_(b.wish_own_dup) +
    '; Ticket als Wunsch ausgeblendet fälschlich B ' + ovP_(b.live_false_dup) + '; Duplikat-Paar erkannt B ' + ovP_(b.dup_app_dup));
  // Weg zu „gibt es schon“: Nachprüfung (bis 11.12.2026) und verbundener Beleg (rqQuoteIn_), Messung 10.12.2026
  if (typeof b.wish_mut_lift === 'number' || typeof b.new_false_lift === 'number') L.push('  davon mit Nachprüfung: Neu-Fall fälschlich B ' + ovP_(b.new_false_lift) +
    '; erfundene Zusatzanforderung fälschlich B ' + ovP_(b.wish_mut_lift) + '; Ticket plus neue Anforderung fälschlich B ' + ovP_(b.live_mut_lift) + '; eigenes Ticket B ' + ovP_(b.wish_own_lift) +
    '. Mit verbundenem Beleg: Neu-Fall B ' + ovP_(b.new_false_stitch) + '; Zusatzanforderung B ' + ovP_(b.wish_mut_stitch) + '; Ticket plus neue Anforderung B ' + ovP_(b.live_mut_stitch) + '; eigenes Ticket B ' + ovP_(b.wish_own_stitch) +
    '. Duplikat-Prüfung bei Ticket plus neue Anforderung B ' + ovP_(b.live_mut_dup) +
    (typeof b.wish_mut_multi === 'number' ? '. Aus Teilen verschiedener Tickets: Neu-Fall B ' + ovP_(b.new_false_multi) + '; Zusatzanforderung B ' + ovP_(b.wish_mut_multi) +
      '; Ticket plus neue Anforderung B ' + ovP_(b.live_mut_multi) + '; Ticket ausgeblendet B ' + ovP_(b.live_false_multi) + '; eigenes Ticket B ' + ovP_(b.wish_own_multi) : ''));
  L.push('  Laufzeit p95 ms A ' + (a.ms_p95 || 0) + ', B ' + (b.ms_p95 || 0) + (a.ms_full_p95 || b.ms_full_p95 ? '; Ende zu Ende mit Urteil A ' + (a.ms_full_p95 || 0) + ', B ' + (b.ms_full_p95 || 0) : ''));
  var bad = (r.guards || []).filter(function (g) { return g.bad; }).map(function (g) { return g.name.replace(/_/g, ' '); });
  if (bad.length) L.push('  Schutzkennzahl schlechter: ' + bad.join(', '));
  if (r.missing && r.missing.length) L.push('  Pflicht Schutzkennzahl nicht gemessen: ' + r.missing.map(function (g) { return g.replace(/_/g, ' '); }).join(', '));
  if (r.thin && r.thin.length) L.push('  Schutzkennzahl dünn (zu wenige Fälle, nur in der Validierung geprüft): ' + r.thin.map(function (g) { return String(g).replace(/_/g, ' '); }).join(', '));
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
  // Modelle: nur Ja/Nein, HTTP-Code und Endpunkt; die Fehlermeldung selbst ist Rohtext und bleibt im Status
  if (st.models) L.push('Modelle geprüft: ' + Object.keys(st.models).map(function (m) {
    var x = st.models[m], code = /HTTP \d{3}/.exec(x.note || '');
    return m + ' ' + (x.ok ? 'ja' : 'nein' + (code ? ' ' + code[0] : '')) + (x.loc ? ' (Endpunkt ' + ovLocWord_(x.loc) + ')' : '');
  }).join(', '));
  L.push('Kosten: Gemini ' + (u.llm || 0) + ' Aufrufe (Grenze ' + (st.cap ? st.cap.llm : 0) + '), geschätzt ' + num(u.usd || 0) + ' Dollar (Grenze ' + (st.cap ? st.cap.usd : 0) + ')' +
    (st.costStop ? '. Kostengrenze erreicht, Lauf vorzeitig beendet' : ''));
  // Abgebrochene Etappen wurden nie gezählt: ihre Kosten sind nur geschätzt (in den Summen oben enthalten)
  if (u.lost) L.push('  davon geschätzt für ' + u.lost + ' abgebrochene Etappen' + (typeof u.lostUsd === 'number' ? ': ' + num(Math.round(u.lostUsd * 100) / 100) + ' Dollar' : ''));
  Object.keys(u.tok || {}).sort().forEach(function (m) {
    var t = u.tok[m];
    L.push('  ' + m + ': ' + t[3] + ' Aufrufe, Tokens Eingabe ' + t[0] + ', Ausgabe ' + (t[1] + t[2]));
  });
  // Betriebskosten: Reranker je Anfrage aus gemessenen Tokens, hochgerechnet auf 100 Nutzer mit je 10 Anfragen am Tag
  if (st.kind === 'rank' && st.base) {
    var qb = ovrQueryUsd_(st.base, st), qw = st.winner ? ovrQueryUsd_(st.winner.cfg, st) : null;
    var mon = function (x) { return num(Math.round(x * OVR_LOAD_DAY_ * 30)); }, cent = function (x) { return num(Math.round(x * 10000) / 100); };
    if (qb !== null) L.push('Betriebskosten Reranker je Anfrage (geschätzt aus gemessenen Tokens): heute ' + cent(qb) + ' Cent' +
      (qw !== null ? ', Gewinner ' + cent(qw) + ' Cent' : '') + '. Bei ' + OVR_LOAD_DAY_ + ' Anfragen am Tag etwa ' + mon(qb) + ' Dollar im Monat' +
      (qw !== null ? ' heute, ' + mon(qw) + ' Dollar mit dem Gewinner' : '') + ' (ohne Einbettung und übrige Gemini-Aufrufe der Suche)');
  }
  if (st.quick === 'urteil') L.push('Urteilstest: feste Variante, ohne Auswahl, gepaart auf der Entwicklungshälfte, Haupt Kennzahl Gegenprobe abgedeckt mit eigenem Ticket, für Wünsche und ganze Tickets als Wunsch');
  else if (st.quick) L.push('Kurztest: feste Variante, ohne Auswahl, nur Lockbox');
  if (st.cases && !st.quick) L.push('Fälle Auswahl Entwicklungshälfte: ' + st.cases.w + ' Wünsche, ' + st.cases.d + ' Duplikat Paare');
  if (st.lock4 && st.quick !== 'urteil') { // Urteilstest öffnet keine Lockbox
    var k4 = st.lock4.kinds, i4 = st.lock4.info;
    L.push('Neue Lockbox Fallmenge vier: ' + st.lock4.n + ' Fälle, ' + (k4 ? (k4.w || 0) + ' Wünsche, ' + (k4.d || 0) + ' Duplikat Paare, ' + (k4.n || 0) + ' ohne Duplikat, ' + (k4.s || 0) + ' Stream'
      : st.lock4.w + ' Wünsche') + (i4 ? ' (ausgeschlossen: ' + i4.used + ' schon genutzt, ' + i4.mixed + ' zusammenhängend mit der Entwicklungshälfte)' : ''));
  }
  var sr = st.selResult;
  if (sr) {
    L.push('Auswahl offline (ohne Anzeigeschwelle): ' + sr.n + ' Fälle, ' + sr.combos + ' Kombinationen' + (sr.cut ? ', Kostenanteil erreicht nach ' + sr.cut + ' Fällen' : '') + (sr.p2 ? ', mit Lauf zwei Plätze 61 bis 100' : ''));
    L.push('  Kandidatenrecall Fusion: Ziel unter den ersten 30 ' + ovP_(sr.recall[30]) + ', 60 ' + ovP_(sr.recall[60]) + ', 100 ' + ovP_(sr.recall[100]) + ', 150 ' + ovP_(sr.recall[150]));
    if (sr.ref) L.push('  aktiver Reranker: wish10 ' + ovP_(sr.ref.wish10) + ', wish1 ' + ovP_(sr.ref.wish1) + ', dup10 ' + ovP_(sr.ref.dup10));
    sr.top.forEach(function (x, i) { L.push('  ' + (i + 1) + ': ' + ovComboWords_(x.name) + ': wish10 ' + ovP_(x.wish10) + ', wish1 ' + ovP_(x.wish1) + ', dup10 ' + ovP_(x.dup10)); });
    // Der Gewinner ist auf denselben Fällen ausgewählt und gemessen: sein Wert ist nach oben verzerrt, keine erwartete Wirkung
    L.push('  Gewinner der Auswahl: ' + ovComboWords_(sr.win.name) + ': wish10 offline ' + ovP_(sr.win.wish10) + ' (offline, keine erwartete Wirkung)');
    if (sr.costNote) L.push('  Teurerer Reranker verworfen: weniger als ' + Math.round(OVR_COST_GAIN_ * 100) + ' Prozentpunkte besser als der beste nicht teurere');
    if (sr.listApprox) L.push('  Listen Schritt offline genähert (die zweite Stufe wird erst in der Validierung echt gemessen)');
    if (sr.bound) {
      var reach = function (x) { return typeof x === 'number' ? (x >= 0.85 ? 'erreichbar' : 'nicht erreichbar') : 'kein Wert'; };
      L.push('  Obergrenze mit diesem Kandidatenkreis: wish10 höchstens ' + ovP_(sr.bound.r60) + ' (erste 60 der Fusion), ' + ovP_(sr.bound.r100) + ' (erste 100); Ziel 85 Prozent damit ' +
        reach(sr.bound.r60) + ' mit 60, ' + reach(sr.bound.r100) + ' mit 100');
    }
    var part = Object.keys(sr.partial || {}).filter(function (k) { return sr.partial[k] > 0; }).sort();
    if (part.length) L.push('  Teilantworten (Gemini bewertete nicht alle Kandidaten): ' + part.map(function (k) { return ovComboWords_(k) + ' ' + sr.partial[k] + ' Fälle'; }).join(', '));
  }
  if (st.winner) L.push((st.quick ? 'Variante B: ' : 'Gewinner: ') + ovRankWords_(st.winner.cfg));
  if (st.oneTried) L.push('Erster Versuch mit gemeinsamem Suchweg: ' + st.oneTried.verdict + (st.oneTried.bad && st.oneTried.bad.length ? ' (schlechter: ' +
    st.oneTried.bad.map(function (g) { return String(g).replace(/_/g, ' '); }).join(', ') + ')' : '') +
    '. Danach zweiter Versuch, strengere Schwelle: B ohne gemeinsamen Suchweg, mit den bisherigen Kandidaten für Urteil und Stream');
  ovAbText_(L, 'Validierung Entwicklungshälfte', st.valResult);
  ovAbText_(L, 'Lockbox Fallmenge vier', st.lockResult);
  ovRankEffect_(L, st);
  if (st.lockboxUsed) L.push('Lockbox: schon früher geöffnet, keine zweite Prüfung, keine Aktivierung');
  if (!interim) {
    var act = st.activation;
    L.push(act && act.ok ? 'Aktivierung: aktiviert in QAS. Rückfall jederzeit mit overnightRollback auf den bisherigen aktiven Weg.' :
      act ? 'Aktivierung: nein, zurückgeschaltet' : 'Aktivierung: nein, der aktive Weg bleibt');
    var fin = st.lockResult && st.lockResult.b ? st.lockResult.b.metrics : st.valResult && st.valResult.b ? st.valResult.b.metrics : null;
    if (fin && st.quick !== 'urteil') L.push('Ziel wish10 mindestens 85 Prozent: ' + (fin.wish10 >= 0.85 ? 'erreicht' : 'nicht erreicht') + ' (' + ovP_(fin.wish10) + ')');
    ovHandover_(L, st);
  }
  L.push('Hinweis: Werte der Auswahl sind offline und ohne Anzeigeschwelle; maßgeblich sind Validierung und Lockbox. PROD wird nie berührt.');
  var chk = diagSelfCheck_(L.join('\n'));
  var text = chk.text + '\n' + (chk.replaced ? DIAG_T_.check + ': ' + chk.replaced : DIAG_T_.ok);
  if (st.valPer) text += '\n\n' + diagReport_(st.valPer.a, st.valPer.b, diagSalt_());
  return text;
}

/** Endpunkt eines Modells in Worten: Regionsnamen sind keine festen Wörter, daher nur global oder regional. */
function ovLocWord_(loc) { return loc === 'global' ? 'global' : 'regional'; }

/** Abgleich der Lockbox v4 mit der früher geöffneten Lockbox (Faelle.gs: ok, abweichend, unbekannt). */

/** 95-Prozent-Intervall nach Wilson für k Treffer von n (auch bei kleinem n und Anteilen nahe 0 oder 1 brauchbar). */
function ovWilson_(k, n) {
  if (!n) return null;
  var z = 1.96, ph = k / n, den = 1 + z * z / n, mid = (ph + z * z / (2 * n)) / den;
  var half = z * Math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n)) / den;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

/**
 * Wirkung: nur die Lockbox ist unverzerrt (dev hat die Auswahl gesehen). Differenz der Wunsch@10-Raten B minus A
 * über die gepaarten Fälle und Anteil „besser“ unter den Fällen mit Unterschied samt Wilson-Intervall.
 */
function ovRankEffect_(L, st) {
  var m = st.lockResult && st.lockResult.main;
  if (!m || !m.n) return;
  var pp = function (x) { var v = Math.round(x * 1000) / 10; return (v < 0 ? 'minus ' : '+') + Math.abs(v).toFixed(1).replace('.', ',') + ' Prozentpunkte'; };
  var d = m.better + m.worse, ci = ovWilson_(m.better, d);
  L.push('Wirkung Lockbox: wish10 B minus A ' + pp((m.better - m.worse) / m.n) + ' (' + m.n + ' Fälle, besser ' + m.better + ', schlechter ' + m.worse + ')' +
    (ci ? '; Anteil besser unter den Fällen mit Unterschied ' + ovP_(m.better / d) + ', 95 Prozent Intervall nach Wilson ' + ovP_(ci[0]) + ' bis ' + ovP_(ci[1]) : '; kein Fall mit Unterschied'));
  L.push('  Die Wirkung schätzt nur die Lockbox; die Werte auf dev sind durch die Auswahl verzerrt');
}

/** Übergabe-Notiz: welche Felder der jetzt aktiven Einstellung gesetzt sind, was sie bedeuten, und der Rückweg. */
function ovHandover_(L, st) {
  var cfg = st.activation && st.activation.ok && st.winner ? st.winner.cfg : st.base;
  if (!cfg) return;
  var keys = OV_T_.keys.split(' ').filter(function (k) { return cfg[k] !== undefined && cfg[k] !== null && cfg[k] !== 0 && cfg[k] !== false; });
  L.push('Übergabe Notiz: in der aktiven Einstellung gesetzte Felder: ' + (keys.length ? keys.join(', ') : 'keine'));
  keys.forEach(function (k) { L.push('  ' + k + ' ' + (cfg[k] === true ? 'an' : typeof cfg[k] === 'number' ? String(cfg[k]).replace('.', ',') : cfg[k]) + ': ' + OV_T_.km[k]); });
  // Datenresidenz: ein neu aktiviertes Modell, das nur über den globalen Endpunkt läuft, verlässt ggf. die Region
  if (st.activation && st.activation.ok && st.models) [cfg.rm, cfg.lm].filter(function (m, i, all) { return m && all.indexOf(m) === i; }).forEach(function (m) {
    if (st.models[m] && st.models[m].loc === 'global') L.push('  Hinweis: das aktivierte Modell ' + m + ' läuft über den Endpunkt global; Datenresidenz prüfen');
  });
  L.push('  Rückweg: Ov.gs → overnightRollback stellt den Stand vor dem Lauf wieder her');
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
