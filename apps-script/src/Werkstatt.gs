/**
 * Ticket-Werkstatt: die Seite „Anforderungen formulieren“. Links ein Gespräch, das wie ein Trichter Feld für Feld zur
 * Vorgabemaske führt, rechts das Ticket als Maske. Suche und Urteil laufen hier nicht neu; das Ticket kommt als Felder
 * vom Browser und geht geändert zurück. Akzeptanzkriterien entstehen erst auf dem Weg zu Test.
 *
 * Wege (Api.gs):
 *   POST /anforderung/chat       ticket (JSON), nachricht, verlauf (JSON [{role, text}]), frage (Feld der letzten Frage)
 *   POST /anforderung/kriterien  ticket (JSON)
 */

/** Textfelder in der Reihenfolge der Vorlage. links fragt der Trichter nicht ab (freiwillig). */
var WS_TEXT_ = ['title', 'ziel', 'mehrwert', 'ausgang', 'soll', 'betroffen', 'nfr', 'links'];
var WS_META_ = ['priority', 'country', 'stream', 'epic'];
var WS_ASK_ORDER_ = ['ziel', 'mehrwert', 'ausgang', 'soll', 'betroffen', 'nfr'];
var WS_FIELD_MAX_ = 3000;
var WS_HISTORY_ = 10;
var WS_QUESTIONS_ = {
  ziel: 'Was soll sich ändern, und für wen?',
  mehrwert: 'Welchen Nutzen bringt die Änderung?',
  ausgang: 'Wie ist es heute?',
  soll: 'Wie soll es künftig genau ablaufen?',
  betroffen: 'Welche Maske, welcher Prozess oder welche Kennzahl ist betroffen?',
  nfr: 'Gibt es Vorgaben zu Antwortzeit, Verfügbarkeit, Bedienung oder Mengen? Wenn nicht, schreib „keine“.'
};
var WS_LABELS_ = { title: 'Titel', ziel: '1. Ziel der Anforderung', mehrwert: '2. Mehrwert', ausgang: '3. Ausgangssituation', soll: '4. Soll-Zustand',
  betroffen: '5. Betroffene Prozesse/KPI/Maske/Parameter', nfr: 'Nicht-funktionale Anforderungen', links: '6. Links' };

var WS_CHAT_PROMPT_ = 'Du bist die Ticket-Werkstatt im Anforderungsmanagement. Ein Fachanwender formt mit dir seinen Wunsch zu einem Jira-Ticket ' +
  'nach der Vorgabemaske. Du arbeitest wie ein Trichter: kurz, freundlich, immer nur eine Frage.\n\n' +
  'Felder:\n{fields}\n\n' +
  'Regeln:\n' +
  '1. Ändere nur Felder, die die Nachricht betrifft. Alles andere lässt du weg.\n' +
  '2. Erfinde nichts: keine Zahlen, Systeme, Masken, Fristen oder Gründe, die weder im Ticket noch in der Nachricht stehen. ' +
  'Du darfst Gesagtes sauber und knapp formulieren.\n' +
  '3. Beantwortet die Nachricht die letzte Frage (Feld „{asked}“), trage die Antwort in dieses Feld ein.\n' +
  '4. Feld ziel ist ein Satz „Als … möchte ich …, damit …“. Feld nfr: nicht-funktionale Anforderungen (Antwortzeit, Verfügbarkeit, ' +
  'Bedienbarkeit, Mengen, Wartbarkeit), nur was der Anwender nennt; sagt er „keine“, schreibe „Keine besonderen.“\n' +
  '5. Danach stellst du genau eine Frage zum ersten Feld in der Reihenfolge ziel, mehrwert, ausgang, soll, betroffen, nfr, das leer ' +
  'oder unklar ist. Bei nfr fragst du gezielt nach dem, was zu diesem Wunsch passt. Ist alles da, ist ask_field leer.\n' +
  '6. new_topic ist true, wenn die Nachricht einen neuen fachlichen Gegenstand (andere Maske, anderer Prozess) ins Ticket bringt.\n' +
  '7. reply: höchstens zwei kurze Sätze auf Deutsch, was du geändert hast. Keine Wiederholung des Tickets.\n\n' +
  'Aktuelles Ticket (JSON) zwischen <<<{n}>>> und <<</{n}>>>:\n<<<{n}>>>\n{ticket}\n<<</{n}>>>\n\n' +
  'Bisheriges Gespräch:\n<<<{n}>>>\n{history}\n<<</{n}>>>\n\n' +
  'Neue Nachricht des Anwenders:\n<<<{n}>>>\n{message}\n<<</{n}>>>\n\n' +
  'Antworte nur mit JSON: {"set": {"feld": "neuer Text"}, "reply": "…", "ask_field": "feld oder leer", "question": "…", "new_topic": false}';

var WS_CRIT_PROMPT_ = 'Du bist die Ticket-Werkstatt im Anforderungsmanagement. Schreibe zu diesem Ticket die Akzeptanzkriterien im Muster ' +
  '„Gegeben …, wenn …, dann …“. Ein Kriterium je prüfbarem Verhalten aus Soll-Zustand und nicht-funktionalen Anforderungen. ' +
  'Erfinde nichts, was nicht im Ticket steht. Höchstens 8 Kriterien, Deutsch.\n\n' +
  'Ticket zwischen <<<{n}>>> und <<</{n}>>>:\n<<<{n}>>>\n{ticket}\n<<</{n}>>>\n\n' +
  'Antworte nur mit JSON: {"acceptance_criteria": ["Gegeben …, wenn …, dann …"]}';

function wsStr_(v) { return String(v === null || v === undefined ? '' : v).trim().slice(0, WS_FIELD_MAX_); }

/** Ticket aus dem Browser: nur bekannte Felder, nur Text, begrenzte Länge. Wirft ValueError bei Unbrauchbarem. */
function wsTicket_(text) {
  var raw;
  try { raw = JSON.parse(String(text || '')); } catch (exc) { raw = null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { var err = new Error('Das Ticket konnte nicht gelesen werden. Bitte die Seite neu laden.'); err.name = 'ValueError'; throw err; }
  var t = {};
  WS_TEXT_.concat(WS_META_).forEach(function (k) { t[k] = wsStr_(raw[k]); });
  if (SETTINGS.priorities.indexOf(t.priority) < 0) t.priority = SETTINGS.default_priority;
  if (Array.isArray(raw.refs)) t.refs = raw.refs.slice(0, 12).map(function (r) { return { id: wsStr_(r && r.id).slice(0, 40), url: wsStr_(r && r.url).slice(0, 400), title: wsStr_(r && r.title).slice(0, 200) }; });
  return t;
}

/** Ticket aus dem ersten Entwurf (TicketWriter) und dem Abgleich: Stream, Epic und verwandte Tickets kommen aus dem Ergebnis. */
function wsFromDraft_(draft, result, refs) {
  var st = result.streams && result.streams[0], ep = result.epics && result.epics[0];
  return {
    title: wsStr_(draft.title), ziel: wsStr_(qualityStory_(draft)), mehrwert: wsStr_(draft.benefit), ausgang: wsStr_(draft.current_state),
    soll: wsStr_(draft.target_state), betroffen: wsStr_(draft.affected), nfr: '', links: (draft.links || []).join('\n'),
    priority: draft.priority || SETTINGS.default_priority, country: wsStr_(draft.country), stream: st ? wsStr_(st.name || st.id) : '', epic: ep ? wsStr_(ep.name || ep.id) : '',
    refs: (refs || []).slice(0, 12)
  };
}

/** Erstes Feld in Reihenfolge der Vorlage, das noch leer ist; null, wenn alles da ist. */
function wsNextAsk_(t) {
  for (var i = 0; i < WS_ASK_ORDER_.length; i++) {
    var k = WS_ASK_ORDER_[i];
    if (!wsStr_(t[k])) return { field: k, question: WS_QUESTIONS_[k] };
  }
  return null;
}

/** Unscharfe Stellen je Feld (feste Wortregeln, ohne KI). */
function wsIssues_(t) {
  var out = {};
  ['ziel', 'mehrwert', 'ausgang', 'soll', 'betroffen', 'nfr'].forEach(function (k) {
    var list = t[k] ? qualityIssues_(t[k], []) : [];
    if (list.length) out[k] = list.map(function (i) { return { level: i.level, quote: i.quote, problem: i.problem, suggestion: i.suggestion }; });
  });
  return out;
}

/** Jira-Text nach der Vorgabemaske. Kriterien und nicht-funktionale Anforderungen stehen unter dem Soll-Zustand. */
function wsMarkup_(t, criteria) {
  var open = '(noch offen)', lines = ['h2. ' + (t.title || 'Neue Anforderung')];
  lines.push('', 'h3. ' + SECTIONS[0], t.ziel || open, '', 'h3. ' + SECTIONS[1], t.mehrwert || open, '', 'h3. ' + SECTIONS[2], t.ausgang || open, '', 'h3. ' + SECTIONS[3], t.soll || open);
  if (criteria && criteria.length) { lines.push('*Akzeptanzkriterien*'); criteria.forEach(function (k) { lines.push('* ' + (k.text || k.then)); }); }
  if (t.nfr) lines.push('*Nicht-funktionale Anforderungen*', t.nfr);
  lines.push('', 'h3. ' + SECTIONS[4], t.betroffen || open, '', 'h3. ' + SECTIONS[5]);
  var links = String(t.links || '').split(/\n+/).map(function (u) { return u.trim(); }).filter(String).map(function (u) { return '* ' + u; })
    .concat((t.refs || []).map(function (r) { return '* ' + (safeHttp_(r.url) ? '[' + r.id + '|' + r.url + ']' : r.id) + (r.title ? ' ' + r.title : ''); }));
  lines.push(links.length ? links.join('\n') : '–');
  return lines.join('\n');
}
function safeHttp_(u) { return /^https?:\/\//i.test(String(u || '')); }

/** Antwort an die Oberfläche: Ticket, Prüfung, nächste Frage, Jira-Text. */
function wsState_(t, extra) {
  var out = { ticket: t, issues: wsIssues_(t), ask: wsNextAsk_(t), markup: wsMarkup_(t, null), story: t.ziel };
  Object.keys(extra || {}).forEach(function (k) { out[k] = extra[k]; });
  return out;
}

function wsHistory_(text) {
  var list;
  try { list = JSON.parse(String(text || '[]')); } catch (exc) { list = []; }
  if (!Array.isArray(list)) list = [];
  return list.slice(-WS_HISTORY_).map(function (m) { return (m && m.role === 'user' ? 'Anwender: ' : 'Werkstatt: ') + wsStr_(m && m.text).slice(0, 800); }).join('\n');
}

/** Eine Nachricht im Gespräch. Ohne Nachricht: nur Prüfung und nächste Frage (kein KI-Aufruf). */
function wsChat_(c, p) {
  var t = wsTicket_(p.ticket), message = wsStr_(p.nachricht).slice(0, 2000);
  var asked = WS_ASK_ORDER_.indexOf(p.frage) >= 0 ? p.frage : '';
  if (!message) return wsState_(t, { changed: [], reply: '' });
  var before = JSON.stringify(t), ai = null;
  if (c.llm && c.llm.available) {
    try { ai = wsAskLlm_(c, t, message, wsHistory_(p.verlauf), asked); } catch (exc) {
      if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError || exc.name === 'ValueError')) throw exc;
      console.warn('Werkstatt ohne KI: ' + exc.message);
      ai = null;
    }
  }
  if (ai && !Object.keys(ai.set).length && !ai.reply) ai = null; // leere KI-Antwort: wie ohne KI, damit die Nachricht nicht verloren geht
  var changed = [];
  if (ai) {
    Object.keys(ai.set).forEach(function (k) {
      var v = wsStr_(ai.set[k]);
      if (!v || v === t[k]) return;
      if (k === 'priority' && SETTINGS.priorities.indexOf(v) < 0) return;
      t[k] = v; changed.push(k);
    });
  } else {
    // Ohne KI: die Antwort gehört in das gefragte Feld, sonst ins erste offene.
    var k = asked || (wsNextAsk_(t) || {}).field || 'soll';
    t[k] = t[k] && asked !== k ? t[k] + ' ' + message : message;
    if (k === 'nfr' && /^(keine?|nein|nichts)\b/i.test(message)) t.nfr = 'Keine besonderen.';
    changed.push(k);
  }
  var next = wsNextAsk_(t);
  var ask = ai && ai.ask_field ? { field: ai.ask_field, question: ai.question || WS_QUESTIONS_[ai.ask_field] } : ai ? null : next;
  if (ai && !ask && next) ask = next; // die KI übersieht ein leeres Feld: der Trichter fragt trotzdem
  var reply = ai && ai.reply ? ai.reply : changed.length ? 'Übernommen in „' + WS_LABELS_[changed[0]] + '“.' : '';
  return wsState_(t, { changed: JSON.stringify(t) === before ? [] : changed, reply: reply.slice(0, 500), ask: ask, new_topic: !!(ai && ai.new_topic) });
}

function wsAskLlm_(c, t, message, history, asked) {
  var n = promptNonce_('W'), fields = WS_TEXT_.concat(['priority']).map(function (k) { return '- ' + k + ': ' + (WS_LABELS_[k] || 'Priorität (' + SETTINGS.priorities.join(', ') + ')'); }).join('\n');
  var view = {};
  WS_TEXT_.concat(WS_META_).forEach(function (k) { view[k] = t[k]; });
  var prompt = fill_(WS_CHAT_PROMPT_, { fields: fields, asked: asked || '-', n: n, ticket: redact(JSON.stringify(view, null, 1)), history: redact(history || '-'), message: redact(message) });
  var data = JSON.parse(c.llm.generate(prompt, true));
  if (!data || typeof data !== 'object' || Array.isArray(data)) { var err = new Error('KI-Antwort ohne Ticket'); err.name = 'ValueError'; throw err; }
  var set = {};
  if (data.set && typeof data.set === 'object' && !Array.isArray(data.set)) {
    Object.keys(data.set).forEach(function (k) { if (WS_TEXT_.indexOf(k) >= 0 || k === 'priority') set[k] = data.set[k]; });
  }
  var af = WS_ASK_ORDER_.indexOf(String(data.ask_field || '')) >= 0 ? String(data.ask_field) : '';
  return { set: set, reply: wsStr_(data.reply), ask_field: af, question: wsStr_(data.question).slice(0, 400), new_topic: data.new_topic === true };
}

/** Akzeptanzkriterien für Test aus dem fertigen Ticket. Ohne KI: Sätze mit soll/muss aus Soll-Zustand und nfr. */
function wsCriteria_(c, p) {
  var t = wsTicket_(p.ticket), list = null;
  if (c.llm && c.llm.available) {
    try {
      var n = promptNonce_('W'), view = {};
      WS_TEXT_.forEach(function (k) { view[k] = t[k]; });
      var data = JSON.parse(c.llm.generate(fill_(WS_CRIT_PROMPT_, { n: n, ticket: redact(JSON.stringify(view, null, 1)) }), true));
      list = data && Array.isArray(data.acceptance_criteria) ? strList_(data.acceptance_criteria) : null;
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError || exc.name === 'ValueError')) throw exc;
      list = null;
    }
  }
  if (!list || !list.length) {
    list = [];
    sentences_([t.soll, /^keine besonderen/i.test(t.nfr) ? '' : t.nfr].filter(String).join(' ')).filter(function (s) { return rx_('TW_CRITERION_').test(s) || (t.nfr && t.nfr.indexOf(s) >= 0); })
      .forEach(function (s) { list = list.concat(criterionSplit_(s)); });
    if (!list.length && t.soll) list = [t.soll];
  }
  var criteria = qualityCriteria_(list.slice(0, 8));
  return { criteria: criteria, markup: wsMarkup_(t, criteria), story: t.ziel };
}
