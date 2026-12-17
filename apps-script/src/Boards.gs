/**
 * Weitere Jira-Boards einlesen (Chris 17.12.2026: über 50 Skripteigenschaften, der Editor zeigt keine Tabelle mehr und lässt keine
 * neue zu). Statt der Tabelle: in der Zeile BOARDS_NEU unten die Board-IDs eintragen (Zahl hinter rapidView= in der Jira-Adresse,
 * mehrere durch Komma) und Boards.gs → boardsSetzen ausführen. Die IDs kommen zu JIRA_BOARDS dazu, vorhandene bleiben.
 * Danach einmal Sync.gs → abgleichVoll, damit auch ältere Tickets der neuen Boards in den Index kommen.
 */
var BOARDS_NEU = ''; // zum Beispiel '12345,67890'

function boardsSetzen() { return boardsSetzen_(BOARDS_NEU, PropertiesService.getScriptProperties()); }

/** Nur Board-IDs (Ziffern) werden übernommen; schon vorhandene und doppelte fallen weg. Liefert die ganze Liste. */
function boardsSetzen_(input, props) {
  var want = String(input || '').split(/[\s,;]+/).filter(Boolean);
  var bad = want.filter(function (x) { return !/^\d{1,9}$/.test(x); });
  if (bad.length) throw new ConfigError('Das sind keine Board-IDs: ' + bad.join(', ') + '. Gemeint ist die Zahl hinter rapidView= in der Jira-Adresse.');
  if (!want.length) throw new ConfigError('Bitte oben in der Zeile BOARDS_NEU die Board-IDs eintragen, zum Beispiel \'12345,67890\'.');
  var have = String(props.getProperty('JIRA_BOARDS') || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
  var all = have.slice();
  want.forEach(function (x) { if (all.indexOf(x) < 0) all.push(x); });
  props.setProperty('JIRA_BOARDS', all.join(','));
  Logger.log('JIRA_BOARDS: ' + all.join(', ') + ' (' + (all.length - have.length) + ' neu). Weiter: Sync.gs → abgleichVoll.');
  return all;
}
