/**
 * Prüfstand-Vermittler: eigenes kleines Apps-Script-Projekt (nicht in LidlAlign einfügen).
 * Der Prüfstand in der Cloud-Umgebung schickt die Vertex-Aufrufe der App (generateContent, predict) hierher;
 * diese Web-App reicht sie mit deinem Google-Zugang an Vertex weiter, im selben Projekt und mit denselben Modellen wie QAS.
 * Es gehen nur erfundene Testdaten durch (Welt des Prüfstands), keine Firmendaten.
 *
 * Schutz: geheimer Schlüssel (Skripteigenschaft PRUEFSTAND_SCHLUESSEL), nur Vertex-Adressen mit generateContent/predict,
 * nur Modelle aus PV_MODELLE_, Tageslimit an Aufrufen (PV_TAGESLIMIT_).
 *
 * Einrichten: PruefstandVermittler.gs → pruefstandVermittlerEinrichten
 */
var PV_MODELLE_ = ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite',
  'text-multilingual-embedding-002', 'text-embedding-005', 'gemini-embedding-001'];
var PV_TAGESLIMIT_ = 12000; // ein Lauf über 140 Fälle braucht grob 3.000 Aufrufe
var PV_URL_ = /^https:\/\/((?:[a-z0-9-]+-)?aiplatform\.googleapis\.com)\/v1\/projects\/[^\/]+\/locations\/([a-z0-9-]+)\/publishers\/google\/models\/([A-Za-z0-9.\-]+):(generateContent|predict)$/;

function doGet() {
  return ContentService.createTextOutput('Prüfstand-Vermittler läuft.');
}

function doPost(e) {
  return ContentService.createTextOutput(JSON.stringify(pvBearbeiten_(e && e.postData && e.postData.contents)))
    .setMimeType(ContentService.MimeType.JSON);
}

/** Kern von doPost (testbar). Antwort: {ok, code, text} wie UrlFetchApp; wirft nie. */
function pvBearbeiten_(rohtext) {
  var anfrage;
  try { anfrage = JSON.parse(rohtext || ''); } catch (exc) { return { ok: false, code: 400, text: 'Anfrage ist kein JSON' }; }
  var props = PropertiesService.getScriptProperties();
  var soll = props.getProperty('PRUEFSTAND_SCHLUESSEL'), projekt = props.getProperty('VERTEX_PROJECT_ID');
  if (!soll || !projekt) return { ok: false, code: 500, text: 'Nicht eingerichtet: PruefstandVermittler.gs → pruefstandVermittlerEinrichten' };
  if (!anfrage || typeof anfrage.schluessel !== 'string' || !pvGleich_(anfrage.schluessel, soll)) return { ok: false, code: 401, text: 'Schlüssel falsch' };
  var m = PV_URL_.exec(String(anfrage.url || ''));
  if (!m) return { ok: false, code: 400, text: 'Adresse nicht erlaubt' };
  if (PV_MODELLE_.indexOf(m[3]) < 0) return { ok: false, code: 400, text: 'Modell nicht erlaubt: ' + m[3].slice(0, 60) };
  if (typeof anfrage.body !== 'string' || anfrage.body.length > 2000000) return { ok: false, code: 400, text: 'Anfrage ohne Inhalt oder zu groß' };

  var zaehler = pvZaehlen_(props);
  if (zaehler) return zaehler;
  // Projekt immer das eigene (der Prüfstand kennt es nicht)
  var url = 'https://' + m[1] + '/v1/projects/' + projekt + '/locations/' + m[2] + '/publishers/google/models/' + m[3] + ':' + m[4];
  try {
    var r = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json', payload: anfrage.body, muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'x-goog-user-project': projekt, Accept: 'application/json' }
    });
    return { ok: true, code: r.getResponseCode(), text: r.getContentText() };
  } catch (exc) {
    return { ok: false, code: 599, text: 'Vertex nicht erreichbar: ' + String(exc && exc.message || exc).slice(0, 200) };
  }
}

/** Tageszähler; gibt eine Fehlerantwort zurück, wenn das Limit erreicht ist, sonst null. */
function pvZaehlen_(props) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var tag = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
    var stand = String(props.getProperty('PRUEFSTAND_ZAEHLER') || '').split('|');
    var anzahl = stand[0] === tag ? Number(stand[1]) || 0 : 0;
    if (anzahl >= PV_TAGESLIMIT_) return { ok: false, code: 429, text: 'Tageslimit von ' + PV_TAGESLIMIT_ + ' Aufrufen erreicht' };
    props.setProperty('PRUEFSTAND_ZAEHLER', tag + '|' + (anzahl + 1));
    return null;
  } catch (exc) {
    return { ok: false, code: 503, text: 'Zähler belegt, bitte gleich nochmal' };
  } finally {
    try { lock.releaseLock(); } catch (e2) { /* egal */ }
  }
}

function pvGleich_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/**
 * Einmalig ausführen. Vorher in den Projekteinstellungen die Skripteigenschaft VERTEX_PROJECT_ID setzen
 * (dieselbe wie in LidlAlign). Legt den geheimen Schlüssel an und prüft einen Gemini-Aufruf.
 * Ausführen: PruefstandVermittler.gs → pruefstandVermittlerEinrichten
 */
function pruefstandVermittlerEinrichten() {
  var props = PropertiesService.getScriptProperties();
  var projekt = props.getProperty('VERTEX_PROJECT_ID');
  if (!projekt) throw new Error('Skripteigenschaft VERTEX_PROJECT_ID fehlt (Projekteinstellungen → Skripteigenschaften).');
  var schluessel = props.getProperty('PRUEFSTAND_SCHLUESSEL');
  if (!schluessel) {
    schluessel = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('PRUEFSTAND_SCHLUESSEL', schluessel);
  }
  var probe = pvBearbeiten_(JSON.stringify({
    schluessel: schluessel,
    url: 'https://aiplatform.googleapis.com/v1/projects/x/locations/global/publishers/google/models/gemini-2.5-flash:generateContent',
    body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Antworte nur mit ok' }] }] })
  }));
  var text = [
    'Gemini-Probe: HTTP ' + probe.code + (probe.code === 200 ? ' (geht)' : ' – ' + String(probe.text).slice(0, 300)),
    'Schlüssel: ' + schluessel,
    '',
    'Weiter: Bereitstellen → Neue Bereitstellung → Typ Web-App, Ausführen als: Ich, Zugriff: Jeder.',
    'Web-App-URL und Schlüssel als PRUEFSTAND_VERMITTLER und PRUEFSTAND_VERMITTLER_SCHLUESSEL in die Cloud-Umgebung eintragen.'
  ].join('\n');
  Logger.log(text);
  return text;
}
