/**
 * Nutzerkonten und eigene Daten (live, mit Drive-Speicher).
 *
 * Beim ersten Aufruf legt authCurrentUser_ die Person in reqalign-users.json an (Mail als Schlüssel). Die allererste Person
 * und alle aus der Skripteigenschaft ADMIN_EMAILS (Mails, kommagetrennt) werden Admin, alle anderen Member. Ein Konto mit
 * active:false wird abgewiesen (Admin ändert das in der Datei). Wer die App überhaupt nutzen darf, regelt weiter mayUse
 * (ACCESS_MODE, USER_ROLES). Der Suchverlauf liegt je Person in reqalign-user-<Kennung>.json; jede Person sieht nur ihre eigene Datei.
 * Mit Testdaten oder ohne Speicher-Ordner gibt es keine Konten (Person gilt als Member, Verlauf bleibt im Browser).
 */
var AUTH_USERS_ = 'reqalign-users.json';
var AUTH_HISTORY_MAX_ = 30;
var AUTH_HISTORY_BYTES_ = 400000;

function authAdminMails_() {
  var raw = '';
  try { raw = String(PropertiesService.getScriptProperties().getProperty('ADMIN_EMAILS') || ''); } catch (e) { raw = ''; }
  return raw.split(',').map(function (x) { return x.trim().toLowerCase(); }).filter(String);
}

/** Dateiname des eigenen Verlaufs: aus der Mail abgeleitet, nie aus Eingaben der Person. */
function authUserFile_(email) {
  var d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'reqalign-user:' + String(email).toLowerCase(), Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < 8; i++) hex += ('0' + (d[i] & 0xff).toString(16)).slice(-2);
  return 'reqalign-user-' + hex + '.json';
}

/** Legt das Konto beim ersten Aufruf an. Gibt {email, admin, active} zurück oder null, wenn es keine Konten gibt. */
function authCurrentUser_(c, email) {
  if (!email || !c.store || c.settings.dataSource === 'mock') return null;
  var data = c.store.read_(AUTH_USERS_) || { users: {} };
  if (!data.users) data.users = {};
  var key = String(email).toLowerCase(), u = data.users[key];
  var isAdminMail = authAdminMails_().indexOf(key) >= 0;
  if (!u) {
    var first = Object.keys(data.users).length === 0;
    u = data.users[key] = { admin: first || isAdminMail, active: true, created: new Date().toISOString() };
    c.store.write_(AUTH_USERS_, data);
    try { c.store.save_(); } catch (e) { /* Anlegen klappt beim nächsten Aufruf erneut */ }
  } else if (isAdminMail && !u.admin) {
    u.admin = true;
    c.store.write_(AUTH_USERS_, data);
    try { c.store.save_(); } catch (e) { /* nächster Aufruf */ }
  }
  return { email: key, admin: !!u.admin, active: u.active !== false };
}

/** Eigener Verlauf: nur die Datei der angemeldeten Person. */
function authHistoryGet_(c, email) {
  if (!email || !c.store) return [];
  var d = c.store.read_(authUserFile_(email));
  return d && d.email === String(email).toLowerCase() && Array.isArray(d.verlauf) ? d.verlauf : [];
}

function authHistorySet_(c, email, list) {
  if (!email || !c.store) { var err = new Error('Kein Konto: Verlauf bleibt in diesem Browser.'); err.name = 'ValueError'; throw err; }
  var items = (Array.isArray(list) ? list : []).slice(0, AUTH_HISTORY_MAX_);
  while (items.length && JSON.stringify(items).length > AUTH_HISTORY_BYTES_) items.pop();
  c.store.write_(authUserFile_(email), { email: String(email).toLowerCase(), verlauf: items, updated: new Date().toISOString() });
  c.store.save_();
  return items.length;
}
