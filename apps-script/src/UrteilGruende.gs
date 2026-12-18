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
var ZP_STATE_ = 'zweite-pruefung-state.json';
var ZP_STAGE_MS_ = 240 * 1000; // so lange startet eine Etappe neue Fälle; dann übernimmt der Zeitauslöser (6-Minuten-Grenze)

/** Startet die Durchsicht neu: Stand löschen, erste Etappe laufen lassen. Läuft von selbst weiter, bis nichts mehr offen ist. */
function zweitePruefungListe() {
  var c = buildContainer(), rf = psReplayFolder_(c);
  rf.write(ZP_STATE_, JSON.stringify({ done: {}, asked: 0 }));
  return zpRun_(c, rf);
}

/** Folgeetappe (Zeitauslöser); nicht von Hand starten. */
function zweitePruefungWeiter() { var c = buildContainer(); return zpRun_(c, psReplayFolder_(c)); }

function zpNext_(again, delayMs) {
  ScriptApp.getProjectTriggers().forEach(function (tr) { if (tr.getHandlerFunction() === 'zweitePruefungWeiter') ScriptApp.deleteTrigger(tr); });
  if (again) ScriptApp.newTrigger('zweitePruefungWeiter').timeBased().after(delayMs || 60 * 1000).create();
}

function zpRun_(c, rf) {
  measureNoLimit_(c);
  zpNext_(true, 7 * 60 * 1000); // Ersatz-Folgelauf, falls diese Etappe an der 6-Minuten-Grenze abbricht; am Ende ersetzt
  var ss = c.store && c.store.sheet_(PS_FINAL_NAME_, false);
  if (!ss) { zpNext_(false); throw new ConfigError('Tabelle „' + PS_FINAL_NAME_ + '“ fehlt: erst Pruefsatz.gs → pruefsatzRealistisch.'); }
  var sh = ss.getSheets()[0], data = sh.getRange(2, 1, Math.max(sh.getLastRow() - 1, 1), PS_COLS_.length).getValues(), t0 = Date.now(), open = 0, state;
  try { state = JSON.parse(rf.read(ZP_STATE_) || ''); } catch (exc) { if (!(exc instanceof SyntaxError)) throw exc; state = null; }
  state = state || { done: {}, asked: 0 };
  data.forEach(function (r) {
    if (String(r[PS_C_.Art]) !== ZP_KATEGORIE_.art || String(r[PS_C_['Richtiges Urteil']]).trim() !== ZP_KATEGORIE_.wahr) return;
    if (String(r[PS_C_['App-Urteil']]).trim() === ZP_KATEGORIE_.wahr) return; // wurde als „gibt es schon“ erkannt
    var wish = String(r[PS_C_.Wunsch] || '').trim(), fall = String(r[PS_C_.Fall] || '');
    if (!wish || state.done[fall]) return;
    if (Date.now() - t0 > ZP_STAGE_MS_) { open += 1; return; }
    var hide = String(r[PS_C_.Ausgeblendet] || '').split(/[\s,;]+/).filter(Boolean).map(function (k) { return 'jira:' + k; }), out;
    psReplayOpen_(rf, fall);
    try { out = ragAnalyse_(c, wish, 'pruefen', { exclude: hide, diag: true }); } catch (exc) { if (!(exc instanceof LlmUnavailable || exc instanceof SourceUnavailable)) throw exc; open += 1; Logger.log('Fall ' + fall + ': nicht geprüft (' + String(exc.message).slice(0, 100) + '), später nochmal'); return; }
    finally { var rs = psReplayClose_(); if (rs) state.asked += rs.miss; }
    var wh = out.points && out.points.overall && out.points.overall.whole, L = [];
    if (wh && wh.denied) { // nur Fälle, die die zweite Prüfung wirklich abgelehnt hat
      var cp = wh.counter_pts || {};
      L.push('Fall ' + fall + ' | Richtiges Ticket: ' + String(r[PS_C_['Richtiges Ticket']] || '') + ' | abgelehntes Duplikat: ' + wh.denied + ' | Kategorie: ' + (wh.counter || '-') + ' | gleicher Zusammenhang: ' + cp.ctx + ', gleiche Funktion: ' + cp.fn + ', ganz abgedeckt: ' + cp.cover);
      L.push('  Wunsch: ' + wish.slice(0, 500));
      (cp.uncovered || []).forEach(function (x) { L.push('  nicht abgedeckt laut Prüfung: ' + x); });
      (cp.contra || []).forEach(function (x) { L.push('  Widerspruch laut Prüfung: ' + x); });
      if (cp.counter) L.push('  Gegenbeispiel der Prüfung: ' + cp.counter);
      L.push('');
    }
    state.done[fall] = L;
    rf.write(ZP_STATE_, JSON.stringify(state)); // nach jedem Fall: bricht Apps Script ab, geht nichts verloren
  });
  if (open) {
    zpNext_(true, 60 * 1000);
    Logger.log('Zweite Prüfung: ' + Object.keys(state.done).length + ' Fälle fertig, ' + open + ' offen. Läuft in einer Minute von selbst weiter (UrteilGruende.gs → zweitePruefungWeiter), nichts zu tun.');
    return { open: open };
  }
  zpNext_(false);
  var lines = [], n = 0;
  Object.keys(state.done).forEach(function (k) { if (state.done[k].length) { n += 1; lines = lines.concat(state.done[k]); } });
  lines.unshift('Zweite Prüfung abgelehnt: ' + n + ' von ' + Object.keys(state.done).length + ' Fällen (neue KI-Aufrufe: ' + state.asked + '). Fertig.', '');
  psLog_(lines.join('\n'));
  return { open: 0, rejected: n };
}
