/**
 * Diagnose des Urteils für EINE Anfrage (Chris 17.12.2026: „warum steht es auf Neu?“). Gibt nur aus, was nötig ist, um die Ursache zu
 * finden, ohne Tickettexte und Zitate: je Teil das Urteil, den Grund der festen Regeln, was die KI selbst gesagt hat (Urteil, Ticketnummer,
 * ob sie den Hauptgegenstand als gleich ansah) und die obersten Treffer der Suche mit Stufe und Stand.
 * Benutzung: unten in DIAG_WUNSCH den Wunschtext eintragen, UrteilGruende.gs → urteilGruende ausführen, das Protokoll kopieren.
 */
var DIAG_WUNSCH = ''; // der Wunschtext, wie er im Chat stand

function urteilGruende() { return urteilGruende_(buildContainer(), DIAG_WUNSCH); }

function urteilGruende_(c, text) {
  text = String(text || '').trim();
  if (!text) throw new ConfigError('Bitte oben in der Zeile DIAG_WUNSCH den Wunschtext eintragen.');
  var r = ragAnalyse_(c, text, 'pruefen', {}), pts = r.points || { items: [], overall: {} }, lines = [];
  lines.push('Urteil: ' + (r.verdict && r.verdict.state) + ' | ' + (pts.overall && pts.overall.label || '') + ' | KI: ' + (pts.method || '?'));
  (pts.items || []).forEach(function (it, i) {
    var ki = it.ki;
    lines.push('Teil ' + (i + 1) + ': „' + String(it.text || '').slice(0, 160) + '“');
    lines.push('  Urteil: ' + it.verdict + (it.why ? ' | Grund der festen Regeln: ' + it.why : '') + (it.ref ? ' | Beleg: ' + it.ref.id : ''));
    lines.push('  Was die KI selbst sagte: ' + (ki ? 'Urteil ' + (ki.v || '-') + ', Ticket ' + (ki.id || '-') + ', Hauptgegenstand gleich: ' + (ki.main_same === null ? 'keine Angabe' : ki.main_same) : 'nichts (kein KI-Urteil zu diesem Teil)'));
  });
  var wh = pts.overall && pts.overall.whole;
  if (wh) {
    lines.push('Prüfung am ganzen Ticket: ' + wh.asked + ' Tickets gefragt, ' + wh.checked + ' beantwortet; als Duplikat anerkannt: ' + (wh.dup || 'keins') +
      (wh.denied ? '; Duplikat von der zweiten Prüfung abgelehnt: ' + wh.denied + ' (' + (wh.counter || '-') + ')' : '') + (wh.near ? '; fast ein Duplikat: ' + wh.near : ''));
    (wh.tickets || []).forEach(function (t) {
      lines.push('  ' + t.id + ' | gleicher Zusammenhang: ' + t.ctx + ' | KI meldet Duplikat: ' + t.dup + ' | Teile je: ' + (t.v || []).join('/') + ' | Zusätze: ' + t.extra + ' | Zitate nicht wörtlich: ' + t.qno);
    });
    if ((wh.context_no || []).length) lines.push('  anderer Zusammenhang laut Prüfung: ' + wh.context_no.join(', '));
  } else lines.push('Prüfung am ganzen Ticket: nicht gelaufen (Teile nicht geprüft oder keine KI).');
  lines.push('Oberste Treffer der Suche:');
  (r.hits || []).slice(0, 8).forEach(function (h, i) {
    lines.push('  ' + (i + 1) + '. ' + h.id + ' | Stufe ' + h.level + ' | Status ' + (h.status || '-') + ' | Wert ' + (h.score === undefined ? '-' : h.score));
  });
  Logger.log(lines.join('\n'));
  return lines;
}

/**
 * Zweite Prüfung durchsehen (Chris 18.12.2026, auf den Prüfsatz „Abschluss“ vom 17.12.: 16 echte Duplikate wurden von der zweiten, strengen
 * Prüfung zu „teilweise“). Baut diese Fälle aus dem Speicher der KI-Antworten neu auf (Pruefsatz.gs → Replay; Antworten, deren Prompt sich
 * seit dem Lauf geändert hat, werden einmal neu gefragt, höchstens einige Dutzend Aufrufe) und gibt je Fall ins Protokoll aus: Fall, Ticket,
 * Wunsch, Kategorie der Prüfung und die Punkte, die sie nennt. Chris hat zugestimmt, dass diese Texte an Claude gehen.
 * Benutzung: UrteilGruende.gs → zweitePruefungListe ausführen und das Protokoll kopieren.
 */
var ZP_KATEGORIE_ = { wahr: 'gibt es schon', art: 'Variante Duplikat' };

function zweitePruefungListe() {
  var c = buildContainer();
  measureNoLimit_(c);
  var ss = c.store && c.store.sheet_(PS_FINAL_NAME_, false);
  if (!ss) throw new ConfigError('Tabelle „' + PS_FINAL_NAME_ + '“ fehlt: erst Pruefsatz.gs → pruefsatzRealistisch.');
  var sh = ss.getSheets()[0], data = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), PS_COLS_.length).getValues(), rf = psReplayFolder_(c), lines = [], n = 0, asked = 0, t0 = Date.now(), left = 0;
  data.forEach(function (r) {
    if (String(r[PS_C_.Art]) !== ZP_KATEGORIE_.art || String(r[PS_C_['Richtiges Urteil']]).trim() !== ZP_KATEGORIE_.wahr) return;
    if (String(r[PS_C_['App-Urteil']]).trim() === ZP_KATEGORIE_.wahr) return; // wurde als „gibt es schon“ erkannt
    var wish = String(r[PS_C_.Wunsch] || '').trim(), fall = String(r[PS_C_.Fall] || ''), hide = String(r[PS_C_.Ausgeblendet] || '').split(/[\s,;]+/).filter(Boolean).map(function (k) { return 'jira:' + k; });
    if (!wish) return;
    if (Date.now() - t0 > 270000) { left += 1; return; } // Apps Script bricht nach 6 Minuten ab: rechtzeitig aufhören, der nächste Aufruf nutzt die gespeicherten Antworten
    var out;
    psReplayOpen_(rf, fall);
    try { out = ragAnalyse_(c, wish, 'pruefen', { exclude: hide, diag: true }); } catch (exc) { if (!(exc instanceof LlmUnavailable || exc instanceof SourceUnavailable)) throw exc; lines.push('Fall ' + fall + ': nicht geprüft (' + String(exc.message).slice(0, 100) + ')'); return; }
    finally { var rs = psReplayClose_(); if (rs) asked += rs.miss; }
    var wh = out.points && out.points.overall && out.points.overall.whole;
    if (!wh || !wh.denied) return; // nur Fälle, die die zweite Prüfung wirklich abgelehnt hat
    var cp = wh.counter_pts || {}, right = String(r[PS_C_['Richtiges Ticket']] || '');
    n += 1;
    lines.push('Fall ' + fall + ' | Richtiges Ticket: ' + right + ' | abgelehntes Duplikat: ' + wh.denied + ' | Kategorie: ' + (wh.counter || '-') + ' | gleicher Zusammenhang: ' + cp.ctx + ', gleiche Funktion: ' + cp.fn + ', ganz abgedeckt: ' + cp.cover);
    lines.push('  Wunsch: ' + wish.slice(0, 500));
    (cp.uncovered || []).forEach(function (x) { lines.push('  nicht abgedeckt laut Prüfung: ' + x); });
    (cp.contra || []).forEach(function (x) { lines.push('  Widerspruch laut Prüfung: ' + x); });
    if (cp.counter) lines.push('  Gegenbeispiel der Prüfung: ' + cp.counter);
    lines.push('');
  });
  lines.unshift('Zweite Prüfung abgelehnt: ' + n + ' Fälle (neue KI-Aufrufe: ' + asked + ')' + (left ? '; NOCH NICHT FERTIG: ' + left + ' Fälle offen, bitte die Funktion nochmal ausführen (die fertigen Fälle kommen dann aus dem Speicher)' : '') + '.', '');
  psLog_(lines.join('\n'));
  return n;
}
