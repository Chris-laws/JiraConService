/**
 * Nachtlauf: autonome Optimierung der Suche über Nacht (QAS). Einziger Handgriff: overnightStart im Editor.
 *
 * Phasen: PRECHECK → BASELINE → RETRIEVAL_CACHE → SCREENING → OPTIMIZATION → (BUILD → BUILD_RANKS → SCREENING →
 * OPTIMIZATION, nur wenn die vorhandenen Daten das Ziel verfehlen und die Zeit reicht) → FINALISTS → VALIDATION →
 * LOCKBOX → ACTIVATE → REPORT → DONE.
 *
 * Jede Etappe läuft höchstens OV_RUN_SECONDS_, sichert ihren Stand (reqalign-ov-state.json) und plant die nächste
 * (Zeitauslöser overnightWeiter). Ein Wächter-Auslöser nach 7 Minuten fängt Abbrüche durch Google ab. Alles ist
 * fortsetzbar: eine Etappe, die abbricht, wiederholt nur ihren eigenen Teil.
 *
 * Grundsätze: Nur lesen aus Jira und Confluence (es wird dort nichts geändert). Kein Wunschtext, keine Ziel-Ids und
 * keine Labels fließen in die Anreicherung der Tickets. Die Lockbox (verschlossene Hälfte der Fallmenge 3) öffnet erst
 * nach der endgültigen Auswahl, einmal. App und Messung nutzen denselben Suchweg (ovRetrieve_). Aktiviert wird nur,
 * was auf der Entwicklungshälfte gepaart besser ist, keine Schutzkennzahl verschlechtert und in der Lockbox hält; sonst
 * bleibt der heutige Weg. Nichts geht an PROD.
 */

var OV_STATE_FILE_ = 'reqalign-ov-state.json';
var OV_REPORT_FILE_ = 'reqalign-ov-report.json';
var OV_HOURS_ = 11;              // Gesamtbudget ab Start; danach Abschluss mit dem Besten, was validiert ist
var OV_PAUSE_HOURS_ = 16;        // so lange pausieren die Abgleich-Auslöser höchstens
var OV_RUN_SECONDS_ = 270;
var OV_GUARD_MS_ = 7 * 60 * 1000;
var OV_STALL_MAX_ = 6;           // Etappen ohne Fortschritt, dann gilt die Phase als gescheitert
var OV_QUOTA_MAX_ = 12;          // Quote-Pausen hintereinander, danach gilt die Phase als gescheitert
var OV_RUNS_MAX_ = 500;
var OV_QUOTA_WAIT_MS_ = [120000, 300000, 600000];
var OV_CASES_PER_FILE_ = 40;
var OV_ALL_MAX_ = 4000;          // bis zu so vielen Tickets/Seiten bewertet der Reranker im Zwischenspeicher alle
var OV_R_KEEP_ = 600;            // so viele beste Werte des Rerankers je Fall werden gespeichert
var OV_TARGET_ = 0.85;           // Ziel Wunsch@10; erreicht → keine weiteren Experimente
var OV_P95_MAX_ = 30000;         // Laufzeit-Schutz: p95 einer Suche (ms) höchstens so hoch oder wie bisher (+20 % +0,5 s)
var OV_D2Q_FILES_ = 8;
var OV_PREFETCH_ = 6;            // so viele Fälle holen ihre Gemini-Antworten gemeinsam
var OV_EST_ = { build: 35, validation: 150, lockbox: 150, reserve: 30 }; // Minuten (vorsichtig; wird mit gemessenem Durchsatz überschrieben)
var OV_COST_MAX_ = { rq: 30000, llm: 8000 }; // harte Grenze: Ranking-Abfragen (je 100 Datensätze) und Gemini-Aufrufe
var OVR_GUARD_MIN_ = 10;         // Ranking-Lauf: so viele Fälle braucht eine Pflicht-Schutzkennzahl auf der Entwicklungshälfte
var OV_ACT_MIN_MS_ = 150000;     // so viel Restzeit braucht die Aktivierung (Integrations- und Rauchtest)

// ---------- Öffentliche Funktionen (Editor) ----------

/** Startet den Nachtlauf. Läuft danach von selbst bis zum Ende (Zeitauslöser). */
function overnightStart() { ovAdminOnly_(); return ovRun_('start'); }
/** Zeigt Phase, Fortschritt, Budget und die letzten Einträge im Protokoll. */
function overnightStatus() {
  var c = buildContainer(), st = c.store ? ovState_(c.store) : null, text = ovStatusText_(st);
  Logger.log(text);
  return text;
}
/** Setzt einen angehaltenen oder abgebrochenen Nachtlauf an derselben Stelle fort. */
function overnightResume() { ovAdminOnly_(); return ovRun_('resume'); }
/** Hält den Nachtlauf an (keine weiteren Etappen, Abgleich läuft wieder). Aktiviertes bleibt aktiv. */
function overnightStop() {
  ovAdminOnly_();
  var c = buildContainer(), lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('Gerade läuft eine Etappe. In einer Minute noch einmal overnightStop ausführen.'); return null; }
  try {
    var st = ovState_(c.store);
    ovNext_(false);
    ovPause_(false);
    if (!st) { Logger.log('Kein Nachtlauf vorhanden.'); return null; }
    st.stopped = true;
    ovLog_(st, 'angehalten (overnightStop); weiter mit overnightResume');
    ovSave_(c.store, st);
    Logger.log('Nachtlauf angehalten in Phase ' + st.phase + '.');
    return st;
  } finally { lock.releaseLock(); }
}
/** Schaltet auf die vorige Einstellung zurück (oder auf den heutigen Weg, wenn es keine gab). */
function overnightRollback() {
  ovAdminOnly_();
  var c = buildContainer(), lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { Logger.log('Gerade läuft eine Etappe. In einer Minute noch einmal overnightRollback ausführen.'); return null; }
  try {
    var r = ovRollback_(c.store, 'von Hand');
    Logger.log(r.note);
    return r;
  } finally { lock.releaseLock(); }
}
/** Zeigt den Bericht (anonymisiert, teilbar). Läuft der Nachtlauf noch, den Zwischenstand. */
function overnightReport() {
  var c = buildContainer(), f = c.store.read_(OV_REPORT_FILE_), st = ovState_(c.store);
  var text = f && f.text && st && f.id === st.id && st.phase === 'DONE' ? f.text : ovReportText_(st, true);
  Logger.log(text);
  return text;
}
/** Zeitauslöser: nächste Etappe. Nicht umbenennen (der Auslöser ruft diesen Namen). */
function overnightWeiter() { ovAdminOnly_(); return ovRun_('weiter'); }

/**
 * Nur Auslöser (ohne angemeldete Person), der Besitzer im Editor oder Admins aus USER_ROLES. Die Funktionen sind global
 * und damit auch über die Web-App aufrufbar: sie schalten den Suchweg in QAS um und verbrauchen Budget.
 */
function ovAdminOnly_() {
  var who = '', owner = '';
  try { who = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase(); } catch (e) { who = ''; }
  if (!who) return true; // Zeitauslöser
  try { owner = String(Session.getEffectiveUser().getEmail() || '').trim().toLowerCase(); } catch (e2) { owner = ''; }
  if (owner && who === owner) return true;
  if (explicitRoles_(PropertiesService.getScriptProperties().getProperties())[who] === 'Admin') return true;
  throw new ConfigError('Nur für Admins im Editor.');
}

/**
 * Nach einem Lauf ohne Ranking API: der Gewinner (neue Kandidaten) bekommt den heutigen Gemini-Reranker als Ordnung
 * (fin 'g'); Validierung und Lockbox laufen damit neu, dann wie gewohnt Aktivierung und Bericht. Kein neuer Zwischenspeicher.
 */
function overnightMitGemini() {
  ovAdminOnly_();
  var c = buildContainer(), lock = LockService.getScriptLock();
  if (!c.store) throw new ConfigError('Der Nachtlauf braucht den Drive-Speicher (STORE_FOLDER_ID).');
  if (!lock.tryLock(30000)) { Logger.log('Gerade läuft eine Etappe oder der Abgleich. Bitte in fünf Minuten noch einmal.'); return null; }
  try {
    var st = ovState_(c.store);
    if (!st || !st.winner || !st.winner.cfg) { Logger.log('Kein Gewinner aus einem Nachtlauf vorhanden. Erst Ov.gs → overnightStart.'); return null; }
    var cfg = JSON.parse(JSON.stringify(st.winner.cfg));
    cfg.fin = 'g';
    st.winner = { cfg: cfg, name: ovCfgName_(cfg), metrics: st.winner.metrics };
    st.valFusion = st.valResult || null; // Validierung der Fusion (ohne Reranker) bleibt zum Nachlesen
    ['val', 'valResult', 'valPer', 'lock', 'lockResult', 'activation', 'failedAt', 'lockboxUsed'].forEach(function (k) { delete st[k]; });
    st.usageBefore = st.usage;
    st.usage = { rank: 0, rq: 0, llm: 0, emb: 0, ms: {} }; // neuer Kostenrahmen nur für diesen Teil
    st.costStop = false; st.stopped = false; st.error = null; st.stoppedAt = null; st.stall = 0; st.quota = 0; st.runs = 0;
    st.endAt = Date.now() + 8 * 3600000;
    // Kurzfassung (Wunsch 09.12.): Entwicklungshälfte ist schon gemessen, nur die Lockbox mit 100 gestreuten Fällen entscheidet
    st.lockLimit = 100;
    st.phase = 'LOCKBOX';
    ovPause_(true);
    ovLog_(st, 'Gemini-Reranker auf die neuen Kandidaten: Lockbox mit ' + st.lockLimit + ' Fällen (' + st.winner.name + ')');
    ovSave_(c.store, st);
    ovNext_(true, 60000);
    Logger.log('Gestartet: Lockbox mit 100 Fällen und Gemini-Reranker (etwa 40 Minuten). Stand: Ov.gs → overnightStatus, am Ende overnightReport.');
    return st;
  } finally { lock.releaseLock(); }
}

// ---------- Stand ----------

function ovState_(store) { var s = store.read_(OV_STATE_FILE_); return s && s.v === 1 ? s : null; }
function ovSave_(store, st) { st.at = new Date().toISOString(); store.write_(OV_STATE_FILE_, st); store.save(); }
function ovLog_(st, note) {
  var t = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss").slice(11, 16);
  st.log = (st.log || []).concat(t + ' ' + st.phase + ': ' + note).slice(-40);
}
function ovNext_(again, delayMs) {
  ScriptApp.getProjectTriggers().forEach(function (tr) { if (tr.getHandlerFunction() === 'overnightWeiter') ScriptApp.deleteTrigger(tr); });
  if (again) ScriptApp.newTrigger('overnightWeiter').timeBased().after(delayMs || 60 * 1000).create();
}
function ovPause_(on) {
  var p = PropertiesService.getScriptProperties();
  if (on) p.setProperty('OV_PAUSE_BIS', String(Date.now() + OV_PAUSE_HOURS_ * 3600000)); else p.deleteProperty('OV_PAUSE_BIS');
}
/** Pausiert der Nachtlauf gerade den Abgleich? (Sync.gs) */
function ovSyncPaused_() {
  var v = Number(PropertiesService.getScriptProperties().getProperty('OV_PAUSE_BIS') || 0);
  return v > Date.now();
}

// ---------- Ablauf ----------

function ovRun_(mode) {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Der Nachtlauf braucht den Drive-Speicher (STORE_FOLDER_ID).');
  measureNoLimit_(c);
  var t0 = Date.now(), lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    if (mode === 'weiter') { ovNext_(true); Logger.log('Nachtlauf: eine andere Etappe oder der Abgleich läuft, nächster Versuch in einer Minute.'); }
    else Logger.log('Nachtlauf: eine andere Etappe oder der Abgleich läuft gerade. Bitte in fünf Minuten noch einmal ausführen.');
    return null;
  }
  var st = null, delay = 60 * 1000, again = false;
  try {
    try { st = ovState_(c.store); } catch (exc0) {
      if (!(exc0 instanceof SourceUnavailable)) throw exc0;
      if (mode !== 'start') { // Drive kurz nicht lesbar oder Datei beschädigt: später noch einmal, sonst neu starten
        again = ovSyncPaused_(); delay = 5 * 60 * 1000; // nach Ablauf der Pause hört es auf
        Logger.log('Nachtlauf: Stand nicht lesbar (' + exc0.message + '). Nächster Versuch in fünf Minuten; bleibt es so, Ov.gs → overnightStart.');
        return null;
      }
      st = null;
    }
    if (mode === 'start') {
      if (st && st.phase !== 'DONE' && !st.stopped && !st.error) {
        Logger.log('Ein Nachtlauf läuft schon (Phase ' + st.phase + '). Stand: overnightStatus. Neu starten nur nach overnightStop.');
        again = true;
        return st;
      }
      st = ovNew_(c);
      ovSave_(c.store, st); // bricht Google die erste Etappe ab, findet der Wächter den Lauf
    } else if (!st) {
      ovNext_(false);
      Logger.log('Kein Nachtlauf vorhanden. Starten mit Ov.gs → overnightStart.');
      return null;
    } else if (mode === 'resume') {
      if (st.phase === 'DONE' && !st.stoppedAt) { Logger.log('Der Nachtlauf ist fertig. Bericht: overnightReport.'); return st; }
      if (st.stoppedAt) st.phase = st.stoppedAt;
      st.stopped = false; st.error = null; st.stoppedAt = null; st.stall = 0; st.quota = 0;
      st.endAt = Math.max(st.endAt, Date.now() + 3 * 3600000);
      ovPause_(true);
      ovLog_(st, 'fortgesetzt');
    } else if (st.phase === 'DONE' || st.stopped) {
      ovNext_(false);
      return st;
    }
    st.runs = (st.runs || 0) + 1;
    if (st.runs > OV_RUNS_MAX_) { ovFail_(st, 'zu viele Etappen'); ovSave_(c.store, st); return st; }
    var rank = st.kind === 'rank';
    if (rank) {
      // Etappe offen vermerken: bricht Google sie hart ab, kommen ihre Kosten nie in usage, also hier schätzen
      if (st.open) ovLostStage_(st);
      st.open = Date.now();
      ovSave_(c.store, st);
    }
    if (st.phase !== 'DONE') ovPause_(true); // Abgleich-Pause erneuern: ein langer Lauf überdauert sonst OV_PAUSE_HOURS_
    ovNext_(true, OV_GUARD_MS_); // Wächter: bricht Google diese Ausführung ab, geht es in 7 Minuten weiter
    var deadline = t0 + OV_RUN_SECONDS_ * 1000;
    perfReset_();
    // Ranking-Lauf: erreicht die Kostengrenze mitten in der Etappe, endet die Phase sofort (jeder Vergleich mit der Frist)
    var end = rank ? { valueOf: function () { return ovCostNow_(st) ? 0 : deadline; } } : deadline;
    QUAL_DEADLINE_ = end;
    if (Date.now() > st.endAt && ['VALIDATION', 'LOCKBOX', 'ACTIVATE', 'REPORT', 'DONE'].indexOf(st.phase) < 0) {
      ovLog_(st, 'Zeitbudget erreicht: Abschluss mit dem bisher Validierten');
      st.phase = 'REPORT';
    } else if (Date.now() > st.endAt + 2 * 3600000 && ['VALIDATION', 'LOCKBOX'].indexOf(st.phase) >= 0) {
      ovLog_(st, 'Zeitbudget weit überschritten: Validierung abgebrochen, keine Aktivierung');
      st.phase = 'REPORT';
    }
    if (ovCostHit_(st) && ['ACTIVATE', 'REPORT', 'DONE'].indexOf(st.phase) < 0) {
      ovLog_(st, 'Kostengrenze erreicht (' + (st.usage.rq || 0) + ' Ranking-Abfragen, ' + st.usage.llm + ' Gemini-Aufrufe, geschätzt ' + (st.usage.usd || 0) + ' Dollar): Abschluss ohne weitere Aufrufe');
      st.costStop = true; st.phase = 'REPORT';
    }
    var before = ovProgress_(st), phase = st.phase, note = '';
    try {
      note = OV_STEPS_[phase](c, st, end) || '';
      st.quota = 0;
    } catch (exc) {
      if (exc instanceof ConfigError || exc instanceof WriteDisabled) { st.open = 0; ovFail_(st, exc.message); ovSave_(c.store, st); again = false; throw exc; }
      var msg = String(exc && exc.message || exc).slice(0, 300);
      if (OV_QUOTA_RX_.test(msg)) {
        st.quota = (st.quota || 0) + 1;
        delay = OV_QUOTA_WAIT_MS_[Math.min(st.quota - 1, OV_QUOTA_WAIT_MS_.length - 1)];
        note = 'Quote oder Überlast, Pause ' + Math.round(delay / 60000) + ' min: ' + msg;
      } else note = 'Fehler, nächste Etappe versucht es wieder: ' + msg;
    }
    ovUsage_(st);
    var progressed = ovProgress_(st) !== before;
    // Quote-Pausen zählen nicht als Stillstand; zu viele hintereinander beenden die Phase
    st.stall = progressed ? 0 : st.quota && st.quota < OV_QUOTA_MAX_ ? st.stall || 0 : (st.stall || 0) + 1;
    if (st.quota >= OV_QUOTA_MAX_) st.stall = OV_STALL_MAX_;
    if (note) ovLog_(st, note);
    if (st.stall >= OV_STALL_MAX_) ovGiveUp_(st);
    again = st.phase !== 'DONE' && !st.stopped;
    if (rank) st.open = 0;
    ovSave_(c.store, st);
    return st;
  } finally {
    QUAL_DEADLINE_ = 0;
    lock.releaseLock();
    if (mode !== 'start' || st) ovNext_(again, delay);
  }
}

/** Fortschritt als Text: ändert er sich, ging es voran. */
function ovProgress_(st) {
  var o = st.opt || {}, v = st.val || {}, a = v.armA || {}, b = v.armB || {}, l = st.lock || {}, la = l.armA || {}, lb = l.armB || {};
  return [st.phase, (st.cache || {}).at, (st.build || {}).at, (st.buildRanks || {}).at, o.round, o.at, a.from, b.from, la.from, lb.from,
    st.prechecked ? 1 : 0, (st.sel || {}).at, (st.sel || {}).pass].join('|');
}

/** Phase scheitert dauerhaft: optionale Phasen werden übersprungen, sonst Abschluss mit Bericht. */
function ovGiveUp_(st) {
  var p = st.phase;
  ovLog_(st, 'keine Fortschritte in ' + OV_STALL_MAX_ + ' Etappen');
  st.stall = 0;
  if (p === 'BUILD' || p === 'BUILD_RANKS') { st.buildFailed = true; st.phase = 'FINALISTS'; return; }
  if ((p === 'SCREENING' || p === 'OPTIMIZATION') && st.round === 'B' && st.keepA) { st.best = st.keepA; st.buildFailed = true; st.phase = 'FINALISTS'; return; }
  if (p === 'REPORT') { st.phase = 'DONE'; ovPause_(false); return; }
  if (p === 'R_POINT' && st.sel && st.sel.pass === 2) { st.sel.pass2Failed = true; st.sel.pass = 1; st.sel.best = null; st.phase = 'R_SEL'; return; } // Lauf 2 ist nur eine Zugabe
  st.failedAt = p;
  st.phase = 'REPORT';
}

function ovFail_(st, msg) {
  st.error = msg; st.stoppedAt = st.phase; st.phase = 'DONE';
  ovLog_(st, 'abgebrochen: ' + msg);
  ovPause_(false);
}

function ovNew_(c) {
  var id = textHash_('ov:' + Utilities.getUuid()).replace(/[^A-Za-z0-9]/g, '').slice(0, 10);
  var st = { v: 1, id: id, started: new Date().toISOString(), t0: Date.now(), endAt: Date.now() + OV_HOURS_ * 3600000, phase: 'PRECHECK', runs: 0, stall: 0,
    log: [], usage: { rank: 0, llm: 0, emb: 0, ms: {} } };
  ovPause_(true);
  ovLog_(st, 'gestartet');
  return st;
}

function ovUsage_(st) {
  var u = st.usage || (st.usage = { rank: 0, llm: 0, emb: 0, ms: {} }), vx = PERF_.vx || {}, vm = PERF_.vm || {};
  u.rank += vx.rank_calls || 0; u.rq = (u.rq || 0) + (vx.rank_q || 0); u.llm += vx.llm_calls || 0; u.emb += vx.emb_calls || 0;
  u.tok = u.tok || {};
  Object.keys(vm).forEach(function (m) { var t = u.tok[m] || (u.tok[m] = [0, 0, 0, 0]); for (var i = 0; i < 4; i++) t[i] += vm[m][i] || 0; });
  u.usd = Math.round((ovrUsd_(u.tok) + (u.lostUsd || 0)) * 100) / 100; // geschätzt (OvRank.gs → OVR_PRICE_), dazu abgebrochene Etappen
  PERF_.vm = {};
}

/**
 * Vorige Etappe des Ranking-Laufs wurde hart abgebrochen (st.open noch gesetzt): ihre Kosten sind nie gezählt worden.
 * Schätzung wie eine mittlere Etappe, mindestens 0,5 Dollar und 150 Gemini-Aufrufe.
 */
function ovLostStage_(st) {
  var u = st.usage || (st.usage = { rank: 0, llm: 0, emb: 0, ms: {} }), n = Math.max(1, (st.runs || 1) - 1);
  var usd = Math.max(0.5, (u.usd || 0) / n), llm = Math.max(150, Math.round((u.llm || 0) / n));
  u.lost = (u.lost || 0) + 1;
  u.lostUsd = (u.lostUsd || 0) + usd; // ovUsage_ rechnet usd aus den Tokens neu: die Schätzung bleibt dort enthalten
  u.usd = Math.round(((u.usd || 0) + usd) * 100) / 100;
  u.llm = (u.llm || 0) + llm;
  ovLog_(st, 'vorige Etappe abgebrochen, Kosten geschätzt (+' + usd.toFixed(2) + ' Dollar, +' + llm + ' Gemini-Aufrufe)');
}

/** Kostengrenze des Ranking-Laufs erreicht, die laufende Etappe mitgezählt (PERF_ wird erst am Ende in usage übernommen). */
function ovCostNow_(st) {
  if (!st || !st.cap) return false;
  var u = st.usage || {}, vx = PERF_.vx || {};
  var llm = (u.llm || 0) + (vx.llm_calls || 0), usd = (u.usd || 0) + (typeof ovrUsd_ === 'function' ? ovrUsd_(PERF_.vm) : 0);
  return llm >= st.cap.llm || usd >= st.cap.usd;
}

/** Aufbau nur, wenn danach noch genug Kostenrahmen für Validierung und Lockbox bleibt. */
function ovOverBudget_(st) { return (st.usage.rq || 0) > OV_COST_MAX_.rq / 2 || st.usage.llm > OV_COST_MAX_.llm / 2; }
/** Harte Kostengrenze für den ganzen Lauf (Listenpreis grob: 1.000 Ranking-Abfragen ≈ 1 Dollar). */
function ovCostHit_(st) {
  var u = st.usage || {};
  if (st.cap) return (u.llm || 0) >= st.cap.llm || (u.usd || 0) >= st.cap.usd; // Ranking-Lauf: eigene Grenze in Aufrufen und Dollar
  return (u.rq || 0) >= OV_COST_MAX_.rq || (u.llm || 0) >= OV_COST_MAX_.llm;
}

// ---------- Phasen ----------

var OV_STEPS_ = {
  PRECHECK: ovPrecheck_, BASELINE: ovBaseline_, RETRIEVAL_CACHE: ovCacheStep_, SCREENING: ovOptStep_, OPTIMIZATION: ovOptStep_,
  BUILD: ovBuildStep_, BUILD_RANKS: ovBuildRanksStep_, FINALISTS: ovFinalists_, VALIDATION: ovValidate_, LOCKBOX: ovLockbox_,
  ACTIVATE: ovActivate_, REPORT: ovReportStep_, DONE: function () { return ''; },
  // Ranking-Lauf (OvRank.gs; als Hülle, weil die Reihenfolge der Dateien beim Laden offen ist)
  R_PRE: function (c, st, d) { return ovrPre_(c, st, d); }, R_CASES: function (c, st, d) { return ovrCases_(c, st, d); },
  R_POINT: function (c, st, d) { return ovrPoint_(c, st, d); }, R_SEL: function (c, st, d) { return ovrSelect_(c, st, d); }
};

/** Prüft, was der Lauf braucht, misst den Bestand und legt die nutzbaren Wege fest. */
function ovPrecheck_(c, st) {
  var s = c.settings, act = ixActive_(c.store);
  if (!act) throw new ConfigError('Kein Suchindex. Erst Suchindex.gs → indexAktualisieren ausführen.');
  if (!s.vertexProjectId) throw new ConfigError('VERTEX_PROJECT_ID fehlt: ohne Vertex kein Nachtlauf.');
  var main = act.main, api = { emb: false, llm: false, rank: 0 }, notes = [];
  var qe = ixQueryEmbedder_(c, main.emb);
  try { var v = qe ? qe.embed(['Prüfung der Verbindung'], EMB_TASK_QUERY_)[0] : null; api.emb = !!(v && v.length === main.dims); } catch (e) { notes.push('Einbettung: ' + String(e.message).slice(0, 120)); }
  if (!api.emb) throw new ConfigError('Einbettung für den Index nicht möglich (' + main.emb + '). Ohne sie kann der Nachtlauf nicht messen.');
  if (c.llm.available) {
    try { var g = JSON.parse(c.llm.generate('Antworte nur mit JSON: {"ok": true}', true, { fast: true })); api.llm = !!(g && g.ok); } catch (e2) { notes.push('Gemini: ' + String(e2.message).slice(0, 120)); }
  }
  var table = ovDocTable_(c, { sources: RAG_SOURCES_ });
  [OV_RANK_BATCH_, 200, 100].some(function (size) { // größtes Paket, das die Ranking API annimmt
    try {
      var keys = table.keys.slice(0, size), r = ovRankScores_(c, 'Prüfung der Verbindung', keys, table, {}, size);
      if (!r.failed && r.scores.size >= Math.min(keys.length, 1)) { api.rank = size; return true; }
      notes.push('Ranking mit ' + size + ': ' + (r.note || 'ohne Antwort'));
    } catch (e3) { if (!(e3 instanceof LlmUnavailable)) throw e3; notes.push('Ranking mit ' + size + ': ' + String(e3.message).replace(/POST https:\/\/\S+/g, 'POST Ranking API').slice(0, 300)); }
    return false;
  });
  // Bestand messen: Zahl, Längen, Abschnitte, Indexgröße
  var seg = c.retriever.segments_()[0], meta = seg.view.meta(), lens = meta.len.slice().sort(function (a, b) { return a - b; });
  var q = function (p) { return lens.length ? lens[Math.min(lens.length - 1, Math.floor(p * lens.length))] : 0; };
  var bytes = 0;
  Object.keys(main.files || {}).forEach(function (k) { bytes += (main.files[k].pieces || 1) * IX_PIECE_; });
  st.inv = { docs: table.keys.length, jira: table.keys.filter(function (k) { return /^jira:/.test(k); }).length, items: main.items || 0,
    cards: main.cards || 0, groups: main.groups || 0, len: [q(0.1), q(0.5), q(0.9), lens[lens.length - 1] || 0], index_mb: Math.round(bytes / 1e5) / 10,
    load_ms: c.retriever.loadMs || 0, emb: main.emb, dims: main.dims };
  st.api = api;
  st.prechecked = true;
  if (!api.rank) {
    var rn = notes.join('; ');
    if (OV_QUOTA_RX_.test(rn) && (st.quota || 0) < 3) throw new LlmUnavailable('Quote bei der Ranking API, nächster Versuch gleich: ' + rn.slice(0, 300));
    // Ohne Ranking API: der Lauf prüft nur Einstellungen ohne diesen Reranker (Fusion der Wege) gegen den heutigen Weg
    Logger.log('Ranking API nicht nutzbar, der Nachtlauf läuft ohne sie weiter: ' + rn.slice(0, 400));
    notes.push('Ranking API nicht nutzbar: nur Einstellungen ohne Ranking API');
  }
  if (!api.llm) notes.push('Gemini nicht nutzbar: keine Wunsch-Karte, keine Zerlegung, kein Aufbau');
  st.phase = 'BASELINE';
  return 'Bestand ' + st.inv.docs + ' Tickets/Seiten, ' + st.inv.items + ' Vektoren, Ranking je Aufruf ' + api.rank + (notes.length ? '. ' + notes.join('; ') : '');
}

/** Fallmenge festschreiben (Entwicklungshälfte der Fallmenge 3), Dokumenttabelle, Stempel. */
function ovBaseline_(c, st) {
  var built = c.corpus.build_(), set = evalCaseSetV3_(c, built, 'dev');
  if (!set.cases.some(function (x) { return x.kind === 'w'; })) throw new ConfigError('Keine Prüfwünsche (Fallmenge 3). Erst Faelle.gs → pruefwuenscheErzeugen ausführen.');
  var table = ovDocTable_(c, { sources: RAG_SOURCES_ });
  var cases = set.cases.filter(function (x) { return x.kind === 'w' || x.kind === 'd'; }).map(function (x) {
    return { id: x.id, k: x.kind, text: x.text, target: x.kind === 'w' ? 'jira:' + x.from : Object.keys(x.gold).filter(function (g) { return x.gold[g] === 2; })[0],
      hide: x.hide || [], h: x.human ? 1 : 0, o: typeof x.ov === 'number' ? x.ov : null };
  });
  c.store.write_(ovCacheName_(0), { v: 1, run: st.id, fp: set.fp, docs: table.keys, cases: cases });
  st.fp = set.fp;
  st.cases = { all: set.cases.length, w: cases.filter(function (x) { return x.k === 'w'; }).length, d: cases.filter(function (x) { return x.k === 'd'; }).length };
  st.stamp = evalStamp_(c);
  st.cache = { at: 0, files: Math.ceil(cases.length / OV_CASES_PER_FILE_), retry: {}, ms: [], skipped: 0 };
  st.phase = 'RETRIEVAL_CACHE';
  return 'Fallmenge ' + set.fp + ': ' + st.cases.w + ' Wünsche, ' + st.cases.d + ' Duplikat-Paare (dazu ' + (set.cases.length - cases.length) + ' Neu- und Stream-Fälle für die Validierung)';
}

function ovCacheName_(n) { return 'reqalign-ov-cache-' + n + '.json'; }

/** Teil-Datei des Zwischenspeichers (Fälle n*40 … n*40+39) lesen oder anlegen. */
function ovShard_(store, n, run) {
  var f = store.read_(ovCacheName_(n));
  if (!f || f.run !== run) { f = { v: 1, run: run, cases: {} }; store.write_(ovCacheName_(n), f); }
  return f;
}

/** Je Fall: heutiger Weg (Rang), alle Suchwege, Reranker über alle Tickets/Seiten. */
function ovCacheStep_(c, st, deadline) {
  var head = c.store.read_(ovCacheName_(0));
  if (!head || head.run !== st.id) throw new SourceUnavailable('Fallmenge des Nachtlaufs fehlt (Datei 0). Nächste Etappe baut sie neu.');
  var cases = head.cases, idx = {}, dirty = {}, done0 = st.cache.at, pre = {};
  head.docs.forEach(function (k, i) { idx[k] = i; });
  var id = function (k) { if (!(k in idx)) { idx[k] = head.docs.length; head.docs.push(k); dirty[0] = true; } return idx[k]; };
  var ints = function (list) { return (list || []).map(id); };
  var llm = st.api.llm && c.llm.available, quota = '';
  while (st.cache.at < cases.length) {
    if (Date.now() > deadline - 45000) break;
    var i = st.cache.at, cs = cases[i];
    if (llm && !pre[i]) {
      // Gemini für die nächsten Fälle gemeinsam: Wunsch-Karte und Zerlegung
      var batch = cases.slice(i, i + OV_PREFETCH_), prompts = [];
      batch.forEach(function (x) { prompts.push(wishCardPrompt_(x.text), rqSplitPrompt_(x.text)); });
      var got = c.llm.generateAll(prompts, true, { fast: true });
      if (got.every(function (a) { return a instanceof Error; })) {
        var gm = String(got[0].message || got[0]);
        if (OV_QUOTA_RX_.test(gm)) { quota = 'Gemini: ' + gm; break; } // Runner wartet und versucht es wieder
        st.api.llm = false; llm = false; // Gemini ganz ausgefallen: weiter ohne Wunsch-Karte und Zerlegung
        ovLog_(st, 'Gemini ohne Antwort, Zwischenspeicher weiter ohne Wunsch-Karte und Zerlegung: ' + gm.slice(0, 120));
      }
      batch.forEach(function (x, n) {
        var p = { card: '', parts: null };
        try { if (!(got[2 * n] instanceof Error)) p.card = wishCardParse_(got[2 * n]); } catch (e) { p.card = ''; }
        try { if (!(got[2 * n + 1] instanceof Error)) p.parts = rqSplitParse_(got[2 * n + 1]); } catch (e2) { p.parts = null; }
        pre[i + n] = p;
      });
    }
    var t0 = Date.now(), so = { sources: RAG_SOURCES_, exclude: cs.hide };
    // heutiger Weg: Suche, Reranker, angezeigte Treffer
    var f0 = c.retriever.search(cs.text, { sources: RAG_SOURCES_, exclude: cs.hide });
    f0.rows = c.access.filter(f0.rows);
    var rr0 = rerank_(c, cs.text, f0.rows), th = thresholdsFor(f0.vector ? f0.embedder : 'default');
    var hits0 = groupHits_(rr0.rows, th, f0, rr0.used !== 'none').map(function (h) { return h.source + ':' + h.id; });
    var tLegacy = Date.now() - t0;
    var ch = ovChannels_(c, cs.text, so, { W: llm, P: llm, B: false }, llm ? pre[i] : undefined);
    if (!f0.vector || !ch.qv) { // Einbettung ohne Antwort: Fall wäre nur Stichwortsuche, also später noch einmal
      st.cache.retry[cs.id] = (st.cache.retry[cs.id] || 0) + 1;
      if (st.cache.retry[cs.id] < 4) { quota = 'Einbettung ohne Antwort'; break; }
    }
    var table = ovDocTable_(c, so), tr = Date.now(), rk = null, keysR;
    if (st.api.rank) {
      if (table.keys.length <= OV_ALL_MAX_) keysR = table.keys;
      else { var u = {}; Object.keys(ch.lists).forEach(function (k) { ch.lists[k].forEach(function (x) { u[x] = true; }); }); keysR = Object.keys(u).sort(ovCmp_); }
      rk = ovRankScores_(c, cs.text, keysR, table, ch.no, st.api.rank);
      if (rk.failed && rk.quota) { quota = 'Ranking API: ' + rk.note; break; }
      if (rk.failed) {
        st.cache.retry[cs.id] = (st.cache.retry[cs.id] || 0) + 1;
        if (st.cache.retry[cs.id] < 3) break; // nächste Etappe versucht diesen Fall noch einmal
      }
    }
    var rec = { id: cs.id, k: cs.k, t: id(cs.target), b: hits0.indexOf(cs.target) + 1, bc: (f0.candidates || []).indexOf(cs.target) >= 0 ? 1 : 0,
      h: cs.h, o: cs.o, n: String(cs.text).length, hide: ints(cs.hide), L: {}, ms: { legacy: tLegacy, base: ch.ms.base, W: ch.ms.W || 0, P: ch.ms.P || 0, R: Date.now() - tr },
      qv: ch.qv ? ovPack_(ch.qv) : '', qw: ch.qw ? ovPack_(ch.qw) : '', parts: ch.parts ? ch.parts.length : 0, card: ch.card ? 1 : 0 };
    Object.keys(ch.lists).forEach(function (k) { rec.L[k] = ints(ch.lists[k]); });
    if (rk && !rk.failed) {
      var order = Array.from(rk.scores.keys()).sort(function (a, b) { return (rk.scores.get(b) - rk.scores.get(a)) || ovCmp_(a, b); }).slice(0, OV_R_KEEP_);
      rec.r = ints(order); rec.rs = order.map(function (k) { return Math.round(rk.scores.get(k) * 1e6) / 1e6; }); rec.rn = keysR.length; rec.rc = rk.calls;
    } else { rec.rf = 1; st.cache.skipped = (st.cache.skipped || 0) + 1; }
    var n = Math.floor(i / OV_CASES_PER_FILE_) + 1, shard = ovShard_(c.store, n, st.id);
    shard.cases[cs.id] = rec;
    dirty[n] = true;
    c.store.write_(ovCacheName_(n), shard); c.store.write_(ovCacheName_(0), head); // sofort vormerken: ein Fehler später in der Etappe verliert nichts
    st.cache.ms.push(Date.now() - t0);
    if (st.cache.ms.length > 60) st.cache.ms = st.cache.ms.slice(-60);
    var cm = st.cache.chMs || (st.cache.chMs = {});
    Object.keys(rec.ms).forEach(function (k) { cm[k] = (cm[k] || []).concat(rec.ms[k]).slice(-60); });
    st.cache.at += 1;
  }
  Object.keys(dirty).forEach(function (n) { c.store.write_(ovCacheName_(Number(n)), Number(n) === 0 ? head : ovShard_(c.store, Number(n), st.id)); });
  if (quota) throw new LlmUnavailable('Quote: ' + quota + ' (Fertiges ist gesichert)');
  if (st.cache.at >= cases.length) { st.phase = 'SCREENING'; st.round = 'A'; st.opt = null; }
  return 'Zwischenspeicher: ' + st.cache.at + ' von ' + cases.length + ' Fällen (+' + (st.cache.at - done0) + ')';
}

/** Fälle aus dem Zwischenspeicher für die Optimierung (Nummern statt Schlüssel). */
function ovLoadCases_(c, st) {
  var head = c.store.read_(ovCacheName_(0)), out = [], lost = 0;
  var n = head.docs.length, allIds = [];
  for (var d = 0; d < n; d++) allIds.push(d);
  for (var f = 1; f <= st.cache.files; f++) {
    var shard;
    try { shard = c.store.read_(ovCacheName_(f)); } catch (exc) { if (!(exc instanceof SourceUnavailable)) throw exc; shard = null; }
    if (!shard || shard.run !== st.id) { lost += 1; continue; }
    Object.keys(shard.cases).forEach(function (cid) {
      var r = shard.cases[cid];
      if ((r.rf && st.api.rank) || r.t === undefined) return; // ohne Ranking API hat kein Fall Ränge: trotzdem nutzen
      var hide = new Set(r.hide || []);
      out.push({ id: cid, k: r.k, t: r.t, b: r.b, h: r.h, o: r.o, lists: r.L, all: hide.size ? allIds.filter(function (x) { return !hide.has(x); }) : allIds,
        r: { order: r.r || [] } });
    });
  }
  out.sort(function (a, b) { return ovCmp_(a.id, b.id); });
  return { cases: out, lost: lost, docs: head.docs };
}

function ovScreenSet_(cases) {
  return cases.filter(function (x) { return textHash_('ovsieb:' + x.id).charCodeAt(0) % 3 === 0; });
}

/** Runde 1 (Auswahl) und Runde 2 (alle Fälle). Danach: Aufbau nötig? */
function ovOptStep_(c, st, deadline) {
  var data = ovLoadCases_(c, st), cases = data.cases;
  if (cases.length < 20) throw new ConfigError('Zu wenige Fälle im Zwischenspeicher (' + cases.length + '). Fallmenge 3 prüfen.');
  var withBuild = st.round === 'B';
  if (withBuild && !st.build) withBuild = false;
  var done = ovOptimizeStep_(st, cases, ovScreenSet_(cases), deadline - 20000, withBuild, storeHash_(st.id + st.round));
  st.phase = st.opt.round === 1 ? 'SCREENING' : 'OPTIMIZATION';
  st.optCases = cases.length;
  if (!done) return (st.opt.round === 1 ? 'Runde 1' : 'Runde 2') + ': ' + st.opt.at + ' von ' + st.opt.cand.length + ' Einstellungen';
  st.chanRecall = {};
  OV_CHANNELS_.forEach(function (ch) {
    var w0 = cases.filter(function (x) { return x.k === 'w' && x.lists[ch]; });
    if (w0.length) st.chanRecall[ch] = w0.filter(function (x) { var p = x.lists[ch].indexOf(x.t); return p >= 0 && p < 200; }).length / w0.length;
  });
  st.bestRound = st.bestRound || {};
  st.bestRound[st.round] = { name: st.best.name, metrics: st.best.metrics, today: st.anchorToday };
  // Baseline aus dem Zwischenspeicher: heutiger Weg, angezeigter Rang
  var w = cases.filter(function (x) { return x.k === 'w'; }), dd = cases.filter(function (x) { return x.k === 'd'; });
  st.baseline = { wish10: w.length ? w.filter(function (x) { return x.b && x.b <= 10; }).length / w.length : 0,
    wish1: w.length ? w.filter(function (x) { return x.b === 1; }).length / w.length : 0,
    dup10: dd.length ? dd.filter(function (x) { return x.b && x.b <= 10; }).length / dd.length : 0, n: cases.length };
  // Runde B darf den Besten aus Runde A nicht verlieren (gleiche Fälle, also vergleichbar)
  if (st.round === 'B' && st.keepA && st.keepA.metrics.wish10 > st.best.metrics.wish10) st.best = st.keepA;
  var reached = st.best.metrics.wish10 >= OV_TARGET_;
  if (st.round === 'A' && !reached && st.api.llm && !st.buildFailed && !ovOverBudget_(st) && ovTimeFor_(st, ['build', 'validation', 'lockbox', 'reserve'])) {
    st.phase = 'BUILD'; st.round = 'B'; st.keepA = st.best;
    return 'Runde A fertig, bester Wunsch@10 ' + ovPct_(st.best.metrics.wish10) + ' unter dem Ziel: Aufbau (Doc2Query, volle Karten) folgt';
  }
  st.phase = 'FINALISTS';
  return 'Optimierung fertig: ' + st.best.name + ', Wunsch@10 ' + ovPct_(st.best.metrics.wish10) + (reached ? ' (Ziel erreicht, keine weiteren Versuche)' : '');
}

function ovPct_(x) { return Math.round((x || 0) * 1000) / 10 + ' %'; }

/** Reicht die Zeit für diese Phasen? Mit dem gemessenen Durchsatz, sonst den vorsichtigen Schätzungen. */
function ovTimeFor_(st, phases) {
  var est = ovEstimates_(st), need = 0;
  phases.forEach(function (p) { need += est[p] || 0; });
  return Date.now() + need * 60000 < st.endAt;
}

function ovEstimates_(st) {
  var e = {}; Object.keys(OV_EST_).forEach(function (k) { e[k] = OV_EST_[k]; });
  var ms = (st.cache && st.cache.ms) || [];
  if (ms.length >= 10) {
    var avg = ms.reduce(function (a, b) { return a + b; }, 0) / ms.length / 1000, n = (st.cases && st.cases.all) || 470;
    // Validierung: A wie der heutige Weg (~ein Viertel), B wie der Zwischenspeicher; Etappen-Pausen +30 %
    var val = n * (avg * 1.25) / 60 * 1.3;
    e.validation = Math.max(30, Math.round(val)); e.lockbox = e.validation;
  }
  return e;
}

/** Aufbau: je Ticket Karte aus dem ganzen Text, Absicht, drei belegte Laien-Formulierungen; eingebettet. */
function ovBuildStep_(c, st, deadline) {
  var main = ixActive_(c.store).main, emb = main.emb, embedder = ovEmbedder_(c, emb);
  if (!embedder) throw new ConfigError('Kein Embedder für den Aufbau (' + emb + ').');
  if (!st.build) st.build = { id: textHash_('bau:' + st.id).replace(/[^a-z0-9]/g, '').slice(0, 6).padEnd(6, '0'), files: OV_D2Q_FILES_, emb: emb, at: 0, miss: {}, made: 0, queries: 0, dropped: 0 };
  var b = st.build, table = ovDocTable_(c, { sources: ['jira'] }), keys = table.keys, done0 = b.at, shards = {};
  var shard = function (n) {
    if (!shards[n]) {
      var name = 'reqalign-ov-d2q-' + b.id + '-' + n + '.json', f = c.store.read_(name);
      shards[n] = f && f.emb === emb ? f : { v: 1, emb: emb, docs: {} };
    }
    return shards[n];
  };
  while (b.at < keys.length) {
    if (Date.now() > deadline - 60000 || ovOverBudget_(st)) break;
    var slice = keys.slice(b.at, b.at + OV_D2Q_BATCH_ * 8), content = {};
    var bySeg = new Map();
    slice.forEach(function (k) { var a = table.at[k]; if (!bySeg.has(a.seg)) bySeg.set(a.seg, []); bySeg.get(a.seg).push(k); });
    bySeg.forEach(function (list, seg) { var got = seg.view.content(list); Object.keys(got).forEach(function (k) { content[k] = got[k]; }); });
    var tickets = slice.map(function (k) {
      var a = table.at[k], meta = a.seg.view.meta();
      var body = (content[k] || []).map(function (ch) { return (ch[1] ? 'h3. ' + ch[1] + '\n' : '') + ch[2]; }).join('\n');
      return { key: meta.id[a.i], full: k, title: meta.title[a.i], body: body };
    });
    var groups = [];
    for (var g = 0; g < tickets.length; g += OV_D2Q_BATCH_) groups.push(tickets.slice(g, g + OV_D2Q_BATCH_));
    var answers = c.llm.generateAll(groups.map(ovD2qPrompt_), true, { fast: true }), made = [];
    groups.forEach(function (grp, n) {
      var parsed = {};
      if (!(answers[n] instanceof Error)) { try { parsed = ovD2qParse_(answers[n], grp); } catch (e) { parsed = {}; } }
      grp.forEach(function (t) {
        var x = parsed[t.key];
        if (x && (x.card || x.intent || x.queries.length)) { made.push({ t: t, x: x }); return; }
        b.miss[t.full] = (b.miss[t.full] || 0) + 1;
      });
    });
    var qa = answers.filter(function (a) { return a instanceof Error && OV_QUOTA_RX_.test(String(a.message)); })[0];
    if (qa) { // Quote bei einem Teil: nicht weiterschieben, sonst fehlen diese Tickets im Aufbau
      slice.forEach(function (k) { delete b.miss[k]; });
      throw new LlmUnavailable('Quote beim Aufbau: ' + String(qa.message).slice(0, 160));
    }
    if (answers.every(function (a) { return a instanceof Error; })) {
      // Gemini ganz ausgefallen: nicht weiterschieben, nächste Etappe versucht dieselben Tickets
      slice.forEach(function (k) { delete b.miss[k]; });
      Object.keys(shards).forEach(function (n) { c.store.write_('reqalign-ov-d2q-' + b.id + '-' + n + '.json', shards[n]); });
      throw new LlmUnavailable('Gemini ohne Antwort beim Aufbau: ' + String(answers[0].message).slice(0, 160));
    }
    // Einbetten: Karte als Dokument, Absicht und Formulierungen als Anfrage (gleicher Raum wie der Wunsch)
    var docTexts = [], qTexts = [], qOwner = [];
    made.forEach(function (m, n) {
      docTexts.push(m.x.card || m.t.title);
      if (m.x.intent) { qTexts.push(m.x.intent); qOwner.push([n, 'i']); }
      m.x.queries.forEach(function (q) { qTexts.push(q); qOwner.push([n, 'q']); });
    });
    var dv = docTexts.length ? embedder.embed(docTexts, EMB_TASK_DOC_) : [], qv = qTexts.length ? embedder.embed(qTexts, EMB_TASK_QUERY_) : [];
    var rows = made.map(function (m, n) { return { c: m.x.card ? ovPack_(dv[n]) : '', i: '', q: [] }; });
    qv.forEach(function (v, j) { var o = qOwner[j], row = rows[o[0]]; if (o[1] === 'i') row.i = ovPack_(v); else row.q.push(ovPack_(v)); });
    made.forEach(function (m, n) { shard(storeHash_(m.t.full) % b.files).docs[m.t.full] = rows[n]; b.made += 1; b.queries += rows[n].q.length; });
    // Tickets ohne brauchbare Antwort bleiben ohne Aufbau (die anderen Wege finden sie weiter)
    b.at += slice.length;
    b.dropped += slice.length - made.length;
    Object.keys(shards).forEach(function (n) { c.store.write_('reqalign-ov-d2q-' + b.id + '-' + n + '.json', shards[n]); }); // mit b.at zusammen gesichert
  }
  Object.keys(shards).forEach(function (n) { c.store.write_('reqalign-ov-d2q-' + b.id + '-' + n + '.json', shards[n]); });
  for (var n2 = 0; n2 < b.files; n2++) if (!shards[n2] && !c.store.read_('reqalign-ov-d2q-' + b.id + '-' + n2 + '.json')) c.store.write_('reqalign-ov-d2q-' + b.id + '-' + n2 + '.json', { v: 1, emb: emb, docs: {} });
  if (b.at >= keys.length) { st.phase = 'BUILD_RANKS'; st.buildRanks = { at: 0 }; }
  return 'Aufbau: ' + b.at + ' von ' + keys.length + ' Tickets (+' + (b.at - done0) + '), ' + b.made + ' mit Ergebnis, ' + b.queries + ' belegte Formulierungen';
}

/** Ränge der Aufbau-Wege je Fall aus den gespeicherten Anfragevektoren (ohne Aufrufe). */
function ovBuildRanksStep_(c, st, deadline) {
  var head = c.store.read_(ovCacheName_(0)), idx = {}, done0 = st.buildRanks.at, d2q = ovD2qLoad_(c, st.build, st.build.emb);
  if (!d2q) { st.buildFailed = true; st.phase = 'FINALISTS'; return 'Aufbau nicht nutzbar (Embedding-Version passt nicht)'; }
  head.docs.forEach(function (k, i) { idx[k] = i; });
  var id = function (k) { if (!(k in idx)) { idx[k] = head.docs.length; head.docs.push(k); } return idx[k]; };
  var dirty = {};
  while (st.buildRanks.at < head.cases.length) {
    if (Date.now() > deadline - 30000) break;
    var i = st.buildRanks.at, cs = head.cases[i], n = Math.floor(i / OV_CASES_PER_FILE_) + 1, shard = ovShard_(c.store, n, st.id), rec = shard.cases[cs.id];
    if (rec && rec.qv) {
      var allowed = {}, hide = {};
      (cs.hide || []).forEach(function (k) { hide[k] = true; });
      d2q.keys.forEach(function (k) { if (!hide[k]) allowed[k] = true; });
      var a = ovVecLists_(d2q, unpackVector_(rec.qv), allowed), b = rec.qw ? ovVecLists_(d2q, unpackVector_(rec.qw), allowed) : null;
      rec.L.d2q = a.d2q.map(id); rec.L.intent = a.intent.map(id); rec.L.card2 = a.card2.map(id);
      if (b) { rec.L.d2qW = b.d2q.map(id); rec.L.card2W = b.card2.map(id); }
      dirty[n] = shard;
    }
    st.buildRanks.at += 1;
  }
  Object.keys(dirty).forEach(function (n) { c.store.write_(ovCacheName_(Number(n)), dirty[n]); });
  c.store.write_(ovCacheName_(0), head);
  if (st.buildRanks.at >= head.cases.length) { st.phase = 'SCREENING'; st.opt = null; }
  return 'Ränge aus dem Aufbau: ' + st.buildRanks.at + ' von ' + head.cases.length + ' Fällen (+' + (st.buildRanks.at - done0) + ')';
}

/** Gewinner festlegen. Kein Gewinn gegenüber heute: keine Validierung, der heutige Weg bleibt. */
function ovFinalists_(c, st) {
  if (!st.best) { st.phase = 'REPORT'; return 'keine Auswahl möglich'; }
  var today = st.anchorToday || st.baseline || { wish10: 0 };
  var cfg = JSON.parse(JSON.stringify(st.best.cfg));
  delete cfg.name;
  if (ovNeeds_(cfg).B) cfg.build = { id: st.build.id, files: st.build.files };
  cfg.batch = st.api.rank || 200;
  st.winner = { cfg: cfg, name: ovCfgName_(cfg), metrics: st.best.metrics };
  if (st.best.cfg.name === 'heute' || st.best.metrics.wish10 <= (today.wish10 || 0)) {
    st.phase = 'REPORT';
    return 'Keine Einstellung besser als heute im Zwischenspeicher: der heutige Weg bleibt';
  }
  st.phase = 'VALIDATION';
  st.val = null;
  return 'Gewinner: ' + st.winner.name + ' (Zwischenspeicher Wunsch@10 ' + ovPct_(st.best.metrics.wish10) + ', heute ' + ovPct_(today.wish10) + ')';
}

/** A/B auf dem echten Suchweg: A heute, B Gewinner, gepaart über die ganze Entwicklungshälfte. */
function ovValidate_(c, st, deadline) { return ovAbPhase_(c, st, deadline, 'dev'); }
function ovLockbox_(c, st, deadline) { return ovAbPhase_(c, st, deadline, 'lockbox'); }

function ovAbPhase_(c, st, deadline, split) {
  var key = split === 'dev' ? 'val' : 'lock', rank = st.kind === 'rank';
  if (split === 'lockbox' && !st.lock) {
    // Ranking-Lauf: Fallmenge 4 nur, wenn sie sauber von der Entwicklungshälfte getrennt ist (Fingerabdruck aus Faelle.gs)
    var fp4 = rank && st.lock4 && st.lock4.info ? st.lock4.info.fp : undefined;
    if (fp4 !== undefined && fp4 !== 'ok') { // ältere Fallmenge ohne Fingerabdruck: Prüfung entfällt
      st.lock4Unsafe = fp4;
      st.phase = 'REPORT';
      return 'Lockbox v4 nicht sicher getrennt (Fingerabdruck ' + fp4 + '): keine Aktivierung';
    }
    // Ranking-Lauf: neue Lockbox (Fallmenge 4), nur einmal; der Nachtlauf: Fallmenge 3 wie bisher
    var props = PropertiesService.getScriptProperties(), hist = evalHistory_(c.store);
    var earlier = (hist.lockbox || []).filter(function (x) { return (rank ? x.set === 'v4' : x.ov || x.paket4) && x.run !== st.id; });
    // Dauerhafter Merker neben dem Verlauf (der Verlauf behält nur die letzten 20 Einträge); hat dieser Lauf selbst
    // geöffnet (Etappe danach abgebrochen), zählt der Merker nicht
    var mine = rank && (hist.lockbox || []).some(function (x) { return x.set === 'v4' && x.run === st.id; });
    var mark = rank && !mine ? String(props.getProperty('OV_LOCKBOX4') || '') : '';
    var again = String(props.getProperty('OV_LOCKBOX_WIEDER') || '') === 'ja';
    if (again) props.deleteProperty('OV_LOCKBOX_WIEDER'); // gilt nur einmal
    if ((earlier.length || mark) && !again) {
      st.lockboxUsed = earlier.length ? earlier[earlier.length - 1].at || 'früher' : mark;
      st.phase = 'REPORT';
      return 'Lockbox wurde schon geöffnet (' + st.lockboxUsed + '): keine zweite Prüfung, keine Aktivierung. Freigabe nur über OV_LOCKBOX_WIEDER = ja';
    }
    var entry = { at: new Date().toISOString(), ov: true, cfg: st.winner.name, run: st.id };
    if (rank) entry.set = 'v4';
    hist.lockbox = (hist.lockbox || []).concat(entry).slice(-20);
    c.store.write_(EVAL_FILE_, hist);
    if (rank) props.setProperty('OV_LOCKBOX4', entry.at);
  }
  // A: heute (Nachtlauf) bzw. der aktive Weg (Ranking-Lauf), B: Gewinner (qualAbStage_)
  var v = st[key];
  if (!v) {
    v = st[key] = { split: rank && split === 'lockbox' ? 'lockbox4' : split, probe: rank, ov: st.winner.cfg, ovA: rank ? st.base : null, fp: null,
      limit: split === 'lockbox' ? st.lockLimit || 0 : 0 };
    if (split === 'lockbox') v.lock3fp = st.lock3fp; // Fingerabdruck der schon geöffneten Fälle (Fallmenge 3), für evalRun_
  }
  var r = qualAbStage_(c, v);
  if (r.stopped) throw new LlmUnavailable(r.stopped);
  if (!r.done) return r.note;
  var cmp = qualPaired3_(v.armA.run, v.armB.run);
  // Zweiter Versuch ohne one auf denselben Fällen: zwei Tests auf dev, also halbe Schwelle (Bonferroni)
  var second = rank && split === 'dev' && !!st.oneTried;
  var acc = ovAccept_(cmp, split, rank ? ovrRequired_(st.winner.cfg) : null, rank ? OVR_GUARD_MIN_ : 0, { rank: rank, second: second });
  if (rank && split === 'dev' && !acc.accept && acc.gain && st.winner.cfg.one && acc.bad.length && acc.bad.every(function (g) { return OVR_ONE_GUARDS_.indexOf(g) >= 0; })) {
    // Gewinn hält, aber Urteil oder Stream werden mit den neuen Kandidaten schlechter: B noch einmal mit den bisherigen
    // Kandidaten für Urteil und Stream (gleiche Fälle, Arm A bleibt)
    var cfg2 = JSON.parse(JSON.stringify(st.winner.cfg));
    delete cfg2.one;
    st.oneTried = { verdict: acc.verdict, bad: acc.bad, b: v.armB.run.metrics };
    st.winner = { cfg: cfg2, name: ovCfgName_(cfg2), metrics: st.winner.metrics };
    st.val = { split: v.split, probe: v.probe, ov: cfg2, ovA: v.ovA, fp: v.fp, limit: v.limit, armA: v.armA, armB: { from: 0, carry: null, run: null } };
    return 'Validierung: ' + acc.verdict + '. Noch ein Versuch mit den bisherigen Kandidaten für Urteil und Stream';
  }
  var lean = function (run) { return { metrics: run.metrics, n: run.n, cases: run.cases, stage_ms: run.stage_ms, case_fp: run.case_fp }; };
  st[key + 'Result'] = { verdict: acc.verdict, accept: acc.accept, main: cmp.main, guards: cmp.guards.map(function (g) { return { name: g.name, bad: g.bad, row: g.row, a: g.a, b: g.b }; }),
    missing: acc.missing, thin: acc.thin, second: acc.second, low: cmp.low, human: cmp.human, a: lean(v.armA.run), b: lean(v.armB.run), funnel: ovFunnelCounts_(v.armA.run.per_case, v.armB.run.per_case) };
  if (split === 'dev') st.valPer = { a: v.armA.run.per_case, b: v.armB.run.per_case };
  st[key] = { done: true };
  if (split === 'dev') st.phase = acc.accept ? 'LOCKBOX' : 'REPORT';
  else st.phase = acc.accept ? 'ACTIVATE' : 'REPORT';
  return (split === 'dev' ? 'Validierung' + (second ? ' (zweiter Versuch)' : '') + ': ' : 'Lockbox: ') + acc.verdict +
    (acc.thin.length ? '; mit wenigen Fällen (in der Validierung voll geprüft): ' + acc.thin.join(', ') : '');
}

/**
 * Annahme: Paket-4-Regel (qualPaired3_) mit Laufzeit-Schutz nach dem Wunsch „Laufzeit egal“: p95 höchstens
 * OV_P95_MAX_ oder wie bisher. Lockbox: Richtung muss halten (B besser als A in mehr Fällen), keine Schutzkennzahl schlechter.
 * required: Schutzkennzahlen, die gemessen sein müssen (Ranking-Lauf); fehlt eine, ist die Prüfung nicht bestanden.
 * minN (Ranking-Lauf): auf dev fehlt eine Kennzahl mit weniger Fällen; in der Lockbox blockieren 1 bis minN-1 Fälle nicht
 * (in der Validierung mit mindestens minN geprüft), stehen aber in thin. opts.rank: strengere Lockbox; opts.second:
 * zweiter Versuch auf dev mit p < 0,025.
 */
function ovAccept_(cmp, split, required, minN, opts) {
  opts = opts || {};
  minN = minN || 0;
  var bad = cmp.guards.filter(function (g) {
    if (g.name !== 'ms_p95') return g.bad;
    return g.b > Math.max(OV_P95_MAX_, (g.a || 0) * 1.2 + 500);
  }).map(function (g) { return g.name; });
  var thin = [];
  // Laufzeit 0, NaN oder unendlich heißt: nicht gemessen
  var ms = function (x) { return typeof x === 'number' && isFinite(x) && x > 0; };
  var missing = (required || []).filter(function (name) {
    var g = cmp.guards.filter(function (x) { return x.name === name; })[0];
    if (!g) return true;
    if (!g.row) return name === 'ms_p95' || name === 'ms_full_p95' ? !ms(g.a) || !ms(g.b) : typeof g.a !== 'number' || typeof g.b !== 'number';
    var n = g.row.n || 0;
    if (!n) return true;
    if (n >= minN) return false;
    if (split === 'dev') return true;
    thin.push(name);
    return false;
  });
  var main = cmp.main, pDev = opts.second ? 0.025 : 0.05;
  var gain = split === 'dev' ? main.better > main.worse && main.p < pDev
    // Ranking-Lauf: Lockbox braucht genug Fälle mit Unterschied und einseitig p < 0,1 (qualSignP_ ist zweiseitig)
    : opts.rank ? main.better > main.worse && main.better + main.worse >= 8 && main.p < 0.2
    : main.better > main.worse;
  var consistent = (!cmp.low || cmp.low.better >= cmp.low.worse) && (!cmp.human || cmp.human.n < 10 || cmp.human.better >= cmp.human.worse);
  var verdict = bad.length ? 'abgelehnt: Schutzkennzahl schlechter (' + bad.join(', ') + ')'
    : missing.length ? 'abgelehnt: Schutzkennzahl nicht gemessen (' + missing.join(', ') + ')'
    : gain && !consistent ? 'abgelehnt: Gewinn hält in der Gegenprobe nicht (Echo des Generators)'
    : gain ? 'angenommen' : main.better + main.worse < 8 ? 'nicht entscheidbar: zu wenige Fälle mit Unterschied' : 'kein gesicherter Gewinn';
  var second = split === 'dev' && !!opts.second;
  if (second) verdict += ' (zweiter Versuch, Schwelle p < 0,025)';
  return { accept: !bad.length && !missing.length && gain && consistent, verdict: verdict, gain: gain && consistent, bad: bad, missing: missing, thin: thin, second: second };
}

function ovFunnelCounts_(pa, pb) {
  var count = function (per) {
    var c = { W: 0, K: 0, M: 0, R: 0, S: 0, ok: 0 };
    Object.keys(per || {}).forEach(function (id) { var f = per[id]._f; if (f && per[id]._k === 'w' && c[f.st] !== undefined) c[f.st] += 1; });
    return c;
  };
  return { a: count(pa), b: count(pb) };
}

/** Integrationstest, Aktivierung (atomar über eine Datei), Rauchtest mit automatischem Zurückschalten. */
function ovActivate_(c, st, deadline) {
  // Zu wenig Restzeit: nichts schreiben, sonst bricht Google womöglich zwischen Aktivierung und Rauchtest ab
  if (Date.now() > deadline - OV_ACT_MIN_MS_) return 'Aktivierung in der nächsten Etappe (zu wenig Zeit für Integrations- und Rauchtest)';
  var head = c.store.read_(st.kind === 'rank' ? ovrCacheName_(0) : ovCacheName_(0)), texts = head.cases.filter(function (x) { return x.k === 'w'; }).slice(0, 3).map(function (x) { return x.text; });
  var cfg = st.winner.cfg, name = ovCfgName_(cfg);
  if (!ovCfgValid_(cfg)) { st.activation = { ok: false, note: 'Einstellung ungültig, nicht aktiviert' }; st.phase = 'REPORT'; return 'Einstellung ungültig: nicht aktiviert'; }
  // Integrationstest: die App mit der neuen Einstellung, noch nicht aktiv
  texts.slice(0, 2).forEach(function (t) {
    var out = ragAnalyse_(c, t, 'pruefen', { ov: { cfg: cfg } });
    if (out.search.ov !== name || !Array.isArray(out.hits)) throw new LlmUnavailable('Integrationstest fehlgeschlagen: neue Suche nicht genutzt (' + (out.search.note || 'ohne Hinweis') + ').');
  });
  var old = c.store.read_(OV_ACTIVE_FILE_);
  // Wiederholte Etappe: der eigene Stand ist nicht der Vorgänger
  var prev = old && old.run === st.id ? old.prev || null : old && old.cfg ? { cfg: old.cfg, at: old.at, name: old.name } : null;
  c.store.write_(OV_ACTIVE_FILE_, { v: 1, cfg: cfg, name: name, at: new Date().toISOString(), run: st.id, val: st.valResult ? st.valResult.b.metrics : null,
    lock: st.lockResult ? st.lockResult.b.metrics : null, prev: prev });
  c.store.save();
  try { CacheService.getScriptCache().remove('ov:active'); } catch (e) { /* egal */ }
  // Rauchtest mit frischem Container, so wie die App ihn baut
  var smoke = '';
  try {
    var c2 = buildContainer();
    if (c2.store && c.store.files && c.store.files[OV_ACTIVE_FILE_]) c2.store.files[OV_ACTIVE_FILE_] = c.store.files[OV_ACTIVE_FILE_]; // frisch angelegte Datei sofort sichtbar
    var t0 = Date.now(), out2 = ragAnalyse_(c2, texts[2] || texts[0], 'pruefen', {});
    if (out2.search.ov !== name) smoke = 'aktive Einstellung wird nicht genutzt (' + (out2.search.note || '') + ')';
    else if (Date.now() - t0 > 120000) smoke = 'Suche dauerte länger als zwei Minuten';
  } catch (exc) { smoke = String(exc.message || exc).slice(0, 200); }
  if (smoke) {
    var rb = ovRollback_(c.store, 'Rauchtest: ' + smoke);
    st.activation = { ok: false, note: rb.note };
    st.phase = 'REPORT';
    return 'Rauchtest fehlgeschlagen, zurückgeschaltet: ' + smoke;
  }
  st.activation = { ok: true, name: name, at: new Date().toISOString() };
  st.phase = 'REPORT';
  return 'Aktiviert in QAS: ' + name;
}

function ovRollback_(store, why) {
  var cur = store.read_(OV_ACTIVE_FILE_);
  if (!cur || !cur.cfg) return { note: 'Keine Einstellung des Nachtlaufs aktiv: die App nutzt schon den heutigen Weg.' };
  var prev = cur.prev && cur.prev.cfg ? cur.prev : null;
  store.write_(OV_ACTIVE_FILE_, prev ? { v: 1, cfg: prev.cfg, name: prev.name, at: new Date().toISOString(), prev: null, back: why }
    : { v: 1, cfg: null, at: new Date().toISOString(), prev: { cfg: cur.cfg, name: cur.name, at: cur.at }, back: why });
  store.save();
  try { CacheService.getScriptCache().remove('ov:active'); } catch (e) { /* egal */ }
  return { note: 'Zurückgeschaltet (' + why + ') auf ' + (prev ? 'die vorige Einstellung ' + prev.name : 'den heutigen Weg') + '.' };
}

function ovReportStep_(c, st) {
  var text = ovReportText_(st, false);
  c.store.write_(OV_REPORT_FILE_, { v: 1, id: st.id, at: new Date().toISOString(), text: text });
  st.phase = 'DONE';
  ovPause_(false);
  Logger.log(text);
  return 'Bericht geschrieben (overnightReport)';
}
