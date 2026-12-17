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
