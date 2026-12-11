/**
 * Prüfsatz mit echten Daten (11.12.2026): eine Google-Tabelle im Speicher-Ordner, in der Menschen festhalten, was richtig
 * ist. Die App prüft jede Zeile wie im Betrieb; die Auswertung gibt nur Zahlen aus (keine Texte, keine Ticketnummern).
 *
 *   1. Pruefsatz.gs → pruefsatzAnlegen: legt die Tabelle an (nur wenn es sie noch nicht gibt) mit
 *      - echten Duplikat-Paaren aus den Jira-Links: gefragt wird mit dem neueren Ticket (ausgeblendet), richtig ist das
 *        ältere Ticket und „gibt es schon“ (vorgetragen, von Hand änderbar),
 *      - echten Tickets ohne Link als neuem Wunsch: das Ticket selbst und alle verlinkten sind ausgeblendet, das richtige
 *        Urteil tragen Menschen ein,
 *      - leeren Zeilen für echte Wünsche.
 *   2. Pruefsatz.gs → pruefsatzPruefen: die App prüft jede Zeile ohne Ergebnis, in Etappen mit Zeitauslöser (pruefsatzWeiter).
 *      pruefsatzNeuPruefen löscht vorher alle App-Ergebnisse (nach einem neuen Paket).
 *   3. Menschen tragen in Spalte „Richtiges Urteil“ und „Richtiges Ticket“ ein, was stimmt.
 *   4. Pruefsatz.gs → pruefsatzAuswerten: Kennzahlen gegen die eingetragene Wahrheit, teilbar.
 * Die Tabelle bleibt im Firmen-Drive; sie wird nie ins Repo oder in einen Bericht kopiert.
 */

var PS_NAME_ = 'Prüfsatz';
var PS_PAIRS_ = 40;      // echte Duplikat-Paare aus Jira-Links
var PS_NEU_ = 40;        // echte Tickets ohne Link als neuer Wunsch
var PS_FREE_ = 0;        // leere Zeilen für echte Wünsche (noch keine: Prüfphase; Zeilen lassen sich später unten anfügen, Art „Echter Wunsch“)
var PS_STAGE_MS_ = 240 * 1000; // so lange startet eine Etappe neue Prüfungen (eine dauert bis etwa 60 s), dann übernimmt der Zeitauslöser (6-Minuten-Grenze)
var PS_STALL_ = 3;       // so viele Etappen ohne eine einzige geprüfte Zeile: anhalten (KI oder Speicher nicht erreichbar)
var PS_TRUTH_ = ['gibt es schon', 'teilweise', 'neu'];
var PS_COLS_ = ['Fall', 'Art', 'Wunsch', 'Ausgeblendet', 'Richtiges Urteil', 'Richtiges Ticket', 'Wahrheit von', 'Notiz',
  'App-Urteil', 'App-Ticket 1', 'App-Tickets 2–5', 'App-Kopfzeile', 'App-Beleg', 'Geprüft am'];
var PS_C_ = {}; // Spaltennummer (ab 0) je Name
PS_COLS_.forEach(function (n, i) { PS_C_[n] = i; });
var PS_ART_ = { pair: 'Jira-Duplikat', neu: 'Ticket als neuer Wunsch', own: 'Echter Wunsch' };

/** Urteil der App in der Sprache der Tabelle. */
function psAppTruth_(state) {
  return state === 'abgedeckt' ? 'gibt es schon' : state === 'teilweise' || state === 'widerspruch' ? 'teilweise' : 'neu';
}

/** Die Fälle für eine neue Tabelle aus dem Speicher (echte Tickets, echte Links). Liefert Zeilen der Tabelle. */
function psRows_(c) {
  var built = c.corpus.build_(), meta = c.store.meta(), jira = meta.docs.jira || {}, have = {};
  built.docs.forEach(function (d) { if (d.source === 'jira') have[d.id] = d; });
  var links = evalLinks_(jira, have), mask = function (t) { return String(t).replace(RAG_KEY_, '[Ticket]').slice(0, 6000); };
  // erst die Titel der Partner verdecken (sie können Ticketnummern enthalten), dann die Ticketnummern
  var text = function (k, hideTitles) {
    var d = have[k], t = String(d.title || '') + '\n' + String(d.body || '');
    (hideTitles || []).forEach(function (o) { var pt = String(have[o].title || '').trim(); if (pt.length >= 12) t = t.split(pt).join('[Titel]'); }); // der Titel des Partners im Link-Text verriete ihn
    return mask(t);
  };
  // feste, gestreute Reihenfolge (kein Zufall: zweimal anlegen ergibt dieselben Fälle)
  var mix = {};
  Object.keys(have).forEach(function (k) { mix[k] = textHash_('pruefsatz:' + k); });
  var order = Object.keys(have).sort(function (a, b) { return mix[a] < mix[b] ? -1 : mix[a] > mix[b] ? 1 : (a < b ? -1 : 1); });
  var rows = [], used = {}, n = 0;
  var row = function (art, wish, hide, truth, ticket, by) {
    n += 1;
    var r = PS_COLS_.map(function () { return ''; });
    r[PS_C_.Fall] = 'F' + ('00' + n).slice(-3); r[PS_C_.Art] = art; r[PS_C_.Wunsch] = wish; r[PS_C_.Ausgeblendet] = hide.join(', ');
    r[PS_C_['Richtiges Urteil']] = truth; r[PS_C_['Richtiges Ticket']] = ticket; r[PS_C_['Wahrheit von']] = by;
    rows.push(r);
  };
  // ein Fall je neuerem Ticket; richtig sind alle älteren Duplikat-Partner (mehrere Links: jeder Treffer zählt)
  var pairs = 0, partners = {};
  order.forEach(function (k) {
    (jira[k].dl || []).forEach(function (x) {
      if (!have[x] || x === k) return;
      used[k] = true; used[x] = true;
      var newer = evalKeyNo_(k) >= evalKeyNo_(x) ? k : x, older = newer === k ? x : k;
      partners[newer] = partners[newer] || {};
      partners[newer][older] = true;
    });
  });
  order.forEach(function (newer) {
    if (pairs >= PS_PAIRS_ || !partners[newer] || String(have[newer].body || '').length < GOLD_MIN_CHARS_) return;
    var olds = Object.keys(partners[newer]).sort();
    row(PS_ART_.pair, text(newer, olds), [newer], 'gibt es schon', olds.join(', '), 'Jira-Link');
    pairs += 1;
  });
  var neu = 0;
  order.forEach(function (k) {
    if (neu >= PS_NEU_ || used[k] || Object.keys(links[k] || {}).length || String(have[k].body || '').length < GOLD_MIN_CHARS_) return;
    if (/duplicate|duplikat/i.test(String((jira[k] || {}).rs || ''))) return; // als Duplikat geschlossen, aber ohne Link: kein Neu-Fall
    row(PS_ART_.neu, text(k), [k], '', '', '');
    neu += 1;
  });
  for (var f = 0; f < PS_FREE_; f++) row(PS_ART_.own, '', [], '', '', '');
  return rows;
}

/** Tabellenblatt des Prüfsatzes (oder null, wenn es die Tabelle noch nicht gibt). */
function psSheet_(c, create) {
  if (!c.store) throw new ConfigError('Prüfsatz braucht den Speicher-Ordner (DATA_SOURCE live und STORE_FOLDER_ID).');
  var ss = c.store.sheet_(PS_NAME_, create);
  return ss ? ss.getSheets()[0] : null;
}

/** Im Editor ausführen: legt die Tabelle „Prüfsatz“ im Speicher-Ordner an. Eine vorhandene bleibt unverändert. */
function pruefsatzAnlegen() {
  var c = buildContainer();
  var old = psSheet_(c, false);
  if (old && old.getLastRow() > 1) {
    Logger.log('Prüfsatz gibt es schon (' + (old.getLastRow() - 1) + ' Zeilen): ' + old.getParent().getUrl() + '. Nichts geändert.');
    return { created: false, rows: old.getLastRow() - 1 };
  }
  var rows = psRows_(c), sh = psSheet_(c, true);
  sh.clear();
  sh.getRange(1, 1, 1, PS_COLS_.length).setValues([PS_COLS_]).setFontWeight('bold');
  if (rows.length) sh.getRange(2, 1, rows.length, PS_COLS_.length).setValues(rows);
  var rule = SpreadsheetApp.newDataValidation().requireValueInList(PS_TRUTH_, true).setAllowInvalid(false).build();
  sh.getRange(2, PS_C_['Richtiges Urteil'] + 1, rows.length + 200, 1).setDataValidation(rule); // auch für später angefügte echte Wünsche
  sh.setFrozenRows(1);
  var count = function (art) { return rows.filter(function (r) { return r[PS_C_.Art] === art; }).length; };
  Logger.log('Prüfsatz angelegt: ' + sh.getParent().getUrl() + '\n' + count(PS_ART_.pair) + ' Jira-Duplikate (Wahrheit aus dem Link, bitte kurz prüfen), ' +
    count(PS_ART_.neu) + ' Tickets als neuer Wunsch (Wahrheit fehlt noch), ' + count(PS_ART_.own) + ' leere Zeilen für echte Wünsche.\n' +
    'Weiter: Pruefsatz.gs → pruefsatzPruefen. Danach in „Richtiges Urteil“ und „Richtiges Ticket“ eintragen, was stimmt.');
  return { created: true, rows: rows.length, pairs: count(PS_ART_.pair), neu: count(PS_ART_.neu) };
}

/** Im Editor ausführen: die App prüft jede Zeile mit Wunsch, die noch kein App-Urteil hat. Läuft in Etappen weiter. */
function pruefsatzPruefen() { psClearStall_(); return psRun_(); }
/** Im Editor ausführen (nach einem neuen Paket): alle App-Ergebnisse löschen und neu prüfen. Die Wahrheit bleibt. */
function pruefsatzNeuPruefen() {
  var sh = psSheet_(buildContainer(), false);
  if (!sh || sh.getLastRow() < 2) throw new ConfigError('Prüfsatz fehlt: zuerst Pruefsatz.gs → pruefsatzAnlegen ausführen.');
  sh.getRange(2, PS_C_['App-Urteil'] + 1, sh.getLastRow() - 1, PS_COLS_.length - PS_C_['App-Urteil']).clearContent();
  psClearStall_();
  return psRun_();
}
/** Folgeetappe (Zeitauslöser). */
function pruefsatzWeiter() { return psRun_(); }

function psClearStall_() { PropertiesService.getScriptProperties().deleteProperty('PRUEFSATZ_LEER'); }
var PS_GUARD_MS_ = 7 * 60 * 1000; // Ersatz-Folgelauf: erst nach der 6-Minuten-Grenze, nie neben der laufenden Etappe
function psNext_(again, delayMs) {
  ScriptApp.getProjectTriggers().forEach(function (tr) { if (tr.getHandlerFunction() === 'pruefsatzWeiter') ScriptApp.deleteTrigger(tr); });
  if (again) ScriptApp.newTrigger('pruefsatzWeiter').timeBased().after(delayMs || 60 * 1000).create();
}

function psRun_() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) { Logger.log('Prüfsatz: eine Etappe läuft schon, nächster Versuch später.'); psNext_(true, PS_GUARD_MS_); return { busy: true }; }
  try {
    var c = buildContainer(), sh = psSheet_(c, false), started = Date.now();
    measureNoLimit_(c); // Messung: das Tageslimit je Person gilt hier nicht (wie Urteilstest und Nachtlauf)
    psNext_(true, PS_GUARD_MS_); // Ersatz-Folgelauf, falls diese Etappe an der 6-Minuten-Grenze abbricht; am Ende ersetzt
    var ovOn = !!ovActiveCfg_(c);
    if (!sh || sh.getLastRow() < 2) throw new ConfigError('Prüfsatz fehlt: zuerst Pruefsatz.gs → pruefsatzAnlegen ausführen.');
    var data = sh.getRange(2, 1, sh.getLastRow() - 1, PS_COLS_.length).getValues(), done = 0, failed = 0, open = 0;
    for (var i = 0; i < data.length; i++) {
      var r = data[i], wish = String(r[PS_C_.Wunsch] || '').trim();
      if (!wish || String(r[PS_C_['App-Urteil']] || '')) continue;
      if ((done + failed > 0 && Date.now() - started > PS_STAGE_MS_) || (failed >= 2 && !done)) { open += 1; continue; } // mindestens eine Zeile je Etappe; KI zweimal nicht erreichbar: Rest später
      var hide = String(r[PS_C_.Ausgeblendet] || '').split(/[\s,;]+/).filter(Boolean).map(function (k) { return 'jira:' + k; });
      var out;
      try { out = ragAnalyse_(c, wish, 'pruefen', { exclude: hide }); } catch (exc) {
        if (!(exc instanceof LlmUnavailable || exc instanceof SourceUnavailable)) throw exc;
        failed += 1; open += 1;
        Logger.log('Prüfsatz ' + r[PS_C_.Fall] + ': nicht geprüft (' + String(exc.message).slice(0, 160) + ')');
        continue;
      }
      // Urteil ohne KI oder Rückfall auf den alten Suchweg: so arbeitet die App im Betrieb nicht, also nicht als Ergebnis eintragen
      if (out.points.method !== 'gemini' || (ovOn && !out.search.ov)) {
        failed += 1; open += 1;
        Logger.log('Prüfsatz ' + r[PS_C_.Fall] + ': nicht geprüft (' + (out.points.method !== 'gemini' ? 'Urteil ohne KI' : 'aktiver Suchweg nicht erreichbar') + ')');
        continue;
      }
      var hits = out.hits || [], key = function (h) { return h ? h.id : ''; };
      var quote = (out.points.items || []).filter(function (it) { return it.ref && it.ref.quote; }).map(function (it) { return it.ref.id + ': „' + it.ref.quote + '“'; })[0] || '';
      var res = [psAppTruth_(out.verdict.state), key(hits[0]), hits.slice(1, 5).map(key).join(', '), out.verdict.label || '', quote.slice(0, 500), new Date()];
      // Menschen arbeiten parallel in der Tabelle (sortieren, Zeilen einfügen): Zeile über die Fallnummer finden
      var at = i + 2, fall = String(r[PS_C_.Fall] || '');
      if (fall && String(sh.getRange(at, PS_C_.Fall + 1, 1, 1).getValues()[0][0]) !== fall) {
        var ids = sh.getRange(2, PS_C_.Fall + 1, sh.getLastRow() - 1, 1).getValues().map(function (x) { return String(x[0]); });
        at = ids.indexOf(fall) + 2;
        if (at < 2) { open += 1; continue; }
      }
      sh.getRange(at, PS_C_['App-Urteil'] + 1, 1, res.length).setValues([res]);
      done += 1;
    }
    SpreadsheetApp.flush();
    var props = PropertiesService.getScriptProperties(), idle = done ? 0 : Number(props.getProperty('PRUEFSATZ_LEER') || 0) + 1;
    props.setProperty('PRUEFSATZ_LEER', String(idle));
    var again = open > 0 && idle < PS_STALL_;
    psNext_(again);
    Logger.log('Prüfsatz: ' + done + ' Zeilen geprüft' + (failed ? ', ' + failed + ' nicht erreichbar' : '') + ', ' + open + ' offen. ' +
      (again ? 'Nächste Etappe in einer Minute (pruefsatzWeiter).' : open ? 'Angehalten: ' + PS_STALL_ + ' Etappen ohne Fortschritt. Später pruefsatzPruefen erneut starten.'
        : 'Fertig. Wahrheit eintragen, dann Pruefsatz.gs → pruefsatzAuswerten.'));
    return { done: done, failed: failed, open: open, again: again };
  } finally { lock.releaseLock(); }
}

/** Anteil mit 95-%-Bereich als Text, z. B. „12 von 40 (30 %, 18–45 %)“. */
function psShare_(k, n) {
  if (!n) return 'keine Fälle';
  var w = qualWilson_(k / n, n);
  return k + ' von ' + n + ' (' + Math.round(100 * k / n) + ' %, ' + Math.round(100 * w[0]) + '–' + Math.round(100 * w[1]) + ' %)';
}

/** Kennzahlen aus Zeilen [{art, truth, ticket, app, top1, top5}] (ohne Texte). */
function psStats_(rows) {
  var lab = rows.filter(function (r) { return r.app && PS_TRUTH_.indexOf(r.truth) >= 0; });
  var m = {};
  PS_TRUTH_.forEach(function (t) { m[t] = {}; PS_TRUTH_.forEach(function (a) { m[t][a] = 0; }); });
  lab.forEach(function (r) { m[r.truth][r.app] += 1; });
  var said = lab.filter(function (r) { return r.app === 'gibt es schon'; }), dupT = lab.filter(function (r) { return r.truth === 'gibt es schon'; });
  var notDup = lab.filter(function (r) { return r.truth !== 'gibt es schon'; }), withT = lab.filter(function (r) { return r.ticket && r.truth !== 'neu'; });
  var key = function (x) { return String(x || '').trim().toUpperCase(); };
  // „Richtiges Ticket“ darf mehrere Tickets nennen (mit Komma): jedes davon zählt als Treffer
  var gold = function (r) { var g = {}; String(r.ticket || '').split(/[\s,;]+/).filter(Boolean).forEach(function (x) { g[key(x)] = true; }); return g; };
  return {
    rows: rows.length, checked: rows.filter(function (r) { return r.app; }).length, labeled: lab.length, matrix: m,
    precision: [said.filter(function (r) { return r.truth === 'gibt es schon'; }).length, said.length],
    false_dup: [notDup.filter(function (r) { return r.app === 'gibt es schon'; }).length, notDup.length],
    dup_found: [dupT.filter(function (r) { return r.app === 'gibt es schon'; }).length, dupT.length],
    dup_seen: [dupT.filter(function (r) { return r.app !== 'neu'; }).length, dupT.length],
    top1: [withT.filter(function (r) { return gold(r)[key(r.top1)]; }).length, withT.length],
    top5: [withT.filter(function (r) { var g = gold(r); return g[key(r.top1)] || r.top5.split(/[\s,;]+/).some(function (x) { return g[key(x)]; }); }).length, withT.length]
  };
}

/** Im Editor ausführen: Kennzahlen gegen die eingetragene Wahrheit. Nur Zahlen, teilbar. */
function pruefsatzAuswerten() {
  var sh = psSheet_(buildContainer(), false);
  if (!sh || sh.getLastRow() < 2) throw new ConfigError('Prüfsatz fehlt: zuerst Pruefsatz.gs → pruefsatzAnlegen ausführen.');
  var data = sh.getRange(2, 1, sh.getLastRow() - 1, PS_COLS_.length).getValues().filter(function (r) { return String(r[PS_C_.Wunsch] || '').trim(); });
  var rows = data.map(function (r) {
    return { art: String(r[PS_C_.Art]), truth: String(r[PS_C_['Richtiges Urteil']] || '').trim(), ticket: String(r[PS_C_['Richtiges Ticket']] || ''),
      app: String(r[PS_C_['App-Urteil']] || ''), top1: String(r[PS_C_['App-Ticket 1']] || ''), top5: String(r[PS_C_['App-Tickets 2–5']] || '') };
  });
  var L = ['Prüfsatz-Auswertung (teilbar, ohne Firmendaten)'];
  var block = function (name, rs) {
    var s = psStats_(rs);
    if (!rs.length) return;
    L.push('', name + ': ' + s.rows + ' Fälle, ' + s.checked + ' von der App geprüft, ' + s.labeled + ' mit Wahrheit');
    // Ohne Wahrheit: wie die App urteilte. Ihre „gibt es schon“ von Hand prüfen und die Wahrheit eintragen (Minuten statt alle Zeilen)
    var open = rs.filter(function (r) { return r.app && PS_TRUTH_.indexOf(r.truth) < 0; });
    if (open.length) L.push('  ohne Wahrheit, App sagt (gibt es schon / teilweise / neu): ' + PS_TRUTH_.map(function (a) { return open.filter(function (r) { return r.app === a; }).length; }).join('/') +
      (open.some(function (r) { return r.app === 'gibt es schon'; }) ? ' – bitte die Zeilen mit „gibt es schon“ prüfen und „Richtiges Urteil“ eintragen' : ''));
    if (!s.labeled) return;
    L.push('  „gibt es schon“ stimmt: ' + psShare_(s.precision[0], s.precision[1]));
    L.push('  fälschlich „gibt es schon“ (Wahrheit teilweise oder neu): ' + psShare_(s.false_dup[0], s.false_dup[1]));
    L.push('  echtes Duplikat als „gibt es schon“ erkannt: ' + psShare_(s.dup_found[0], s.dup_found[1]) + '; wenigstens „teilweise“: ' + psShare_(s.dup_seen[0], s.dup_seen[1]));
    L.push('  richtiges Ticket auf Platz 1: ' + psShare_(s.top1[0], s.top1[1]) + '; unter den ersten 5: ' + psShare_(s.top5[0], s.top5[1]));
    L.push('  Wahrheit → App (gibt es schon / teilweise / neu): ' + PS_TRUTH_.map(function (t) { return t + ' ' + PS_TRUTH_.map(function (a) { return s.matrix[t][a]; }).join('/'); }).join('; '));
  };
  block('Alle', rows);
  [PS_ART_.pair, PS_ART_.neu, PS_ART_.own].forEach(function (a) { block(a, rows.filter(function (r) { return r.art === a; })); });
  var text = L.join('\n');
  Logger.log(text);
  return text;
}
