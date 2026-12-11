/**
 * Zugriffsschutz für Inhalte: eine Prüfung, die über allen Suchwegen steht (Index, Delta, Rückroll-Fassung, Cache,
 * Bestand für Karten, Datenanalyse und Bewertung).
 *
 * Warum eine eigene Schicht: Der Index besteht aus unveränderlichen Fassungen, Teile liegen bis zu sechs Stunden im
 * Script-Cache, und indexZurueck schaltet auf eine ältere Fassung. Wird ein Ticket nachträglich eingeschränkt, steht es
 * dort noch drin. Deshalb entscheidet nicht der Index, sondern diese Prüfung bei jeder Anfrage neu:
 *
 *   Sperrliste   Skripteigenschaften REQALIGN_SPERRE_<n>, bei jeder Ausführung frisch gelesen (kein Cache), unabhängig
 *                von jeder Indexfassung. Der Abgleich trägt eingeschränkte Inhalte ein (Code s: Jira-Sicherheitsstufe
 *                oder Confluence-Leserechte, auch geerbt) und trägt sie aus, sobald sie wieder offen sind. Von Hand:
 *                sperren / freigeben im Editor (Code m, bleibt bis zur Freigabe).
 *   Bereiche     je Person in USER_ROLES optional {"rolle": "INT", "bereiche": ["jira:ADFCR", "confluence:ADINT"]}.
 *                Ohne Angabe: alle abgeglichenen Projekte und Bereiche.
 *
 * Grenze, ehrlich: Die App liest mit einem Zugang (PAT) und nimmt nur offene Inhalte auf (keine Sicherheitsstufe,
 * keine Leserechte auf Seite oder Elternseite). Wer ein Projekt oder einen Bereich überhaupt sehen darf, legt
 * USER_ROLES fest; die App kann die Rechte einer Person in Jira oder Confluence nicht selbst abfragen.
 */

var ACCESS_PROP_ = 'REQALIGN_SPERRE_';
var ACCESS_PROP_CHARS_ = 8000;    // je Eigenschaft (Grenze 9 KB)
var ACCESS_PROP_MAX_ = 40;        // höchstens so viele Teile (zusammen rund 320 KB, Grenze aller Eigenschaften 500 KB)
var ACCESS_CODES_ = { s: 'eingeschränkt in der Quelle', m: 'von Hand gesperrt' };

/** Sperrliste aus den Skripteigenschaften: {schlüssel: code}. Kaputte Teile machen alles unlesbar (dann sperrt die Prüfung alles). */
function accessReadBlock_(props) {
  var out = {}, broken = false;
  for (var n = 0; n < ACCESS_PROP_MAX_; n++) {
    var raw = props[ACCESS_PROP_ + n];
    if (raw === undefined || raw === null || raw === '') continue;
    try {
      var part = JSON.parse(raw);
      Object.keys(part).forEach(function (k) { if (ACCESS_CODES_[part[k]]) out[k] = part[k]; });
    } catch (e) { broken = true; }
  }
  return { keys: out, broken: broken };
}

/** Schreibt die Sperrliste (unter der Sperre des Skripts aufrufen). */
function accessWriteBlock_(keys) {
  var props = PropertiesService.getScriptProperties(), parts = [], cur = {}, size = 2;
  Object.keys(keys).sort().forEach(function (k) {
    var add = JSON.stringify(k).length + 5;
    if (size + add > ACCESS_PROP_CHARS_) { parts.push(cur); cur = {}; size = 2; }
    cur[k] = keys[k]; size += add;
  });
  if (Object.keys(cur).length) parts.push(cur);
  if (parts.length > ACCESS_PROP_MAX_) throw new ConfigError('Sperrliste ist voll (' + Object.keys(keys).length + ' Einträge)');
  var values = {};
  for (var n = 0; n < ACCESS_PROP_MAX_; n++) values[ACCESS_PROP_ + n] = n < parts.length ? JSON.stringify(parts[n]) : '';
  props.setProperties(values, false);
  Object.keys(values).forEach(function (k) { if (!values[k]) props.deleteProperty(k); });
}

/**
 * Trägt Schlüssel ein (code s oder m) oder aus (code null). Von Hand gesperrte bleiben beim automatischen Austragen
 * gesperrt. Liefert die Zahl der Änderungen. Liest frisch, damit parallel Eingetragenes nicht verloren geht.
 */
function accessUpdateBlock_(add, remove, code) {
  var cur = accessReadBlock_(PropertiesService.getScriptProperties().getProperties());
  if (cur.broken) throw new ConfigError('Sperrliste in den Skripteigenschaften ist beschädigt (REQALIGN_SPERRE_…)');
  var keys = cur.keys, changed = 0;
  (add || []).forEach(function (k) { if (keys[k] !== 'm' && keys[k] !== code) { keys[k] = code; changed += 1; } });
  (remove || []).forEach(function (k) { if (keys[k] && (code === 'm' || keys[k] === 's')) { delete keys[k]; changed += 1; } });
  if (changed) accessWriteBlock_(keys);
  return changed;
}

/**
 * Prüfung für eine Person (email) oder für Arbeiten im Editor (email null: alle Bereiche, Sperrliste gilt trotzdem).
 * scopes: null = alle, sonst ['jira:ADFCR', 'confluence:ADINT'].
 */
function AccessPolicy(settings, email) {
  var blk = settings.blocked || { keys: {}, broken: false };
  this.blocked = blk.keys;
  this.broken = !!blk.broken;
  this.scopes = null;
  if (email && settings.dataSource !== 'mock') {
    var sc = (settings.userScopes || {})[String(email).toLowerCase()];
    if (sc && sc.length) this.scopes = sc;
  }
}
/** Bereich eines Inhalts: Jira-Projekt aus dem Schlüssel, Confluence-Bereich. */
function accessScopeOf_(source, id, space) {
  if (source === 'jira') return 'jira:' + String(id).split('-')[0];
  return 'confluence:' + String(space || '');
}
/** Darf die Person diesen Inhalt sehen? key 'jira:ABC-1' oder 'confluence:123'. */
AccessPolicy.prototype.allows = function (source, id, space) {
  if (this.broken) return false;
  if (this.blocked[source + ':' + id]) return false;
  return !this.scopes || this.scopes.indexOf(accessScopeOf_(source, id, space)) >= 0;
};
/** Filtert Zeilen mit {source, doc_id|id, space}. */
AccessPolicy.prototype.filter = function (rows) {
  var self = this;
  return rows.filter(function (r) { return self.allows(r.source, r.doc_id !== undefined ? r.doc_id : r.id, r.space); });
};
/** Fingerabdruck der Sperrliste und Bereiche (für Caches, deren Inhalt davon abhängt). */
AccessPolicy.prototype.fingerprint = function () {
  return storeHash_(JSON.stringify([Object.keys(this.blocked).sort(), this.scopes, this.broken])).toString(36);
};

/** Bereiche je Person aus USER_ROLES ({"mail": {"rolle": "INT", "bereiche": [...]}}); Personen mit nur einer Rolle fehlen. */
function accessUserScopes_(raw) {
  var out = {};
  Object.keys(raw || {}).forEach(function (k) {
    var v = raw[k];
    if (v && typeof v === 'object' && Array.isArray(v.bereiche)) {
      out[String(k).trim().toLowerCase()] = v.bereiche.map(function (b) { return String(b).trim(); })
        .filter(function (b) { return /^(jira|confluence):[\w.-]{1,64}$/.test(b); });
    }
  });
  return out;
}

// ---------- Im Editor ----------

/** Sperrt Inhalte sofort für alle Suchen, auch in älteren Indexfassungen. Beispiel: sperren('ADFCR-123') oder sperren('confluence:4711'). */
function sperren(schluessel) { return accessByHand_(schluessel, true); }
/** Hebt eine Sperre von Hand wieder auf. */
function freigeben(schluessel) { return accessByHand_(schluessel, false); }

function accessByHand_(input, block) {
  // Aus dem Editor (Ausführen-Knopf ohne Argument): Schlüssel aus der Eigenschaft SPERR_SCHLUESSEL, danach wird sie geleert.
  var props = PropertiesService.getScriptProperties();
  if (!input) { input = props.getProperty('SPERR_SCHLUESSEL') || ''; if (input) props.deleteProperty('SPERR_SCHLUESSEL'); }
  var keys = String(input || '').split(/[\s,;]+/).filter(String).map(function (k) {
    if (/^(jira|confluence):/.test(k)) return k;
    if (/^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/.test(k)) return 'jira:' + k;
    if (/^\d+$/.test(k)) return 'confluence:' + k;
    throw new ConfigError('Unbekannter Schlüssel: ' + k + ' (Beispiel ADFCR-123 oder confluence:4711)');
  });
  if (!keys.length) throw new ConfigError('Bitte den Schlüssel in die Eigenschaft SPERR_SCHLUESSEL eintragen (z. B. ADFCR-123 oder confluence:4711) und erneut ausführen.');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new ConfigError('Abgleich läuft gerade, bitte gleich noch einmal.');
  try {
    var n = block ? accessUpdateBlock_(keys, [], 'm') : accessUpdateBlock_([], keys, 'm');
    Logger.log((block ? 'Gesperrt: ' : 'Freigegeben: ') + keys.join(', ') + ' (' + n + ' geändert). Gilt ab der nächsten Suche.');
    return { changed: n, keys: keys };
  } finally {
    lock.releaseLock();
  }
}

/** Zeigt die Sperrliste im Protokoll. */
function sperrlisteZeigen() {
  var blk = accessReadBlock_(PropertiesService.getScriptProperties().getProperties());
  var keys = Object.keys(blk.keys).sort();
  Logger.log((blk.broken ? 'ACHTUNG: Sperrliste beschädigt, die Suche zeigt nichts. ' : '') + keys.length + ' gesperrt' +
    (keys.length ? ': ' + keys.map(function (k) { return k + ' (' + ACCESS_CODES_[blk.keys[k]] + ')'; }).join(', ') : ''));
  return blk;
}
