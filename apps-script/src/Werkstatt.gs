/**
 * Ticket-Werkstatt: die Seite „Anforderungen formulieren“. Links ein Gespräch, das wie ein Trichter Feld für Feld zur
 * Vorgabemaske führt, rechts das Ticket als Maske. Suche und Urteil laufen hier nicht neu; das Ticket kommt als Felder
 * vom Browser und geht geändert zurück. Acceptance criteria entstehen erst auf dem Weg zu Test.
 *
 * Wege (Api.gs):
 *   POST /anforderung/chat       ticket (JSON), nachricht, verlauf (JSON [{role, text}]), frage (Feld der letzten Frage)
 *   POST /anforderung/kriterien  ticket (JSON)
 */

/** Textfelder in der Reihenfolge der Vorlage. links fragt der Trichter nicht ab (freiwillig). */
var WS_TEXT_ = ['title', 'ziel', 'mehrwert', 'ausgang', 'soll', 'betroffen', 'nfr', 'links'];
var WS_META_ = ['priority', 'country', 'stream', 'epic'];
/** Detailfelder wie in der Jira-Maske (Chris 17.12.2026). Stichwörter: durch Leerzeichen getrennt, wie Jira-Labels. */
var WS_DETAIL_ = ['type', 'labels', 'components', 'versions', 'effort', 'package', 'app', 'responsible'];
var WS_TYPES_ = ['Story', 'Task', 'Bug'];
var WS_DETAIL_MAX_ = 200;
var WS_ASK_ORDER_ = ['ziel', 'mehrwert', 'ausgang', 'soll', 'betroffen', 'nfr'];
var WS_FIELD_MAX_ = 3000;
var WS_HISTORY_ = 10;
var WS_QUESTIONS_ = {
  ziel: 'What needs to change and for whom?',
  mehrwert: 'What benefit should this change deliver?',
  ausgang: 'How does it work today?',
  soll: 'How should it work after the change?',
  betroffen: 'Which screen, process or KPI is affected?',
  nfr: 'Are there any performance, availability, usability or volume requirements? If there are none, enter None.'
};
var WS_LABELS_ = { title: 'Titel', ziel: '1. Ziel der Anforderung', mehrwert: '2. Mehrwert', ausgang: '3. Ausgangssituation', soll: '4. Soll-Zustand',
  betroffen: '5. Betroffene Prozesse/KPI/Maske/Parameter', nfr: 'Non-functional requirements', links: '6. Links' };

var WS_DETAIL_LABELS_ = { type: 'Vorgangstyp (' + WS_TYPES_.join(', ') + ')', labels: 'Stichwörter, durch Leerzeichen getrennt, je ein Wort', components: 'Komponente(n)',
  versions: 'betrifft Version(en)', effort: 'IT estimated effort (nur wenn genannt)', package: 'Package (nur wenn genannt)', app: 'Implementing application', responsible: 'Functionally responsible' };

var WS_CHAT_PROMPT_ = 'Du bist die Ticket-Werkstatt im Anforderungsmanagement. Ein Fachanwender formt mit dir seinen Wunsch zu einem Jira-Ticket ' +
  'nach der Vorgabemaske. Du arbeitest wie ein Trichter: kurz, freundlich, immer nur eine Frage.\n\n' +
  'Felder:\n{fields}\n\n' +
  'Regeln:\n' +
  '1. Ändere nur Felder, die die Nachricht betrifft. Alles andere lässt du weg.\n' +
  '2. Erfinde nichts: keine Zahlen, Systeme, Masken, Fristen oder Gründe, die weder im Ticket noch in der Nachricht stehen. ' +
  'Du darfst Gesagtes sauber und knapp formulieren.\n' +
  '3. Beantwortet die Nachricht die letzte Frage (Feld „{asked}“), trage die Antwort in dieses Feld ein.\n' +
  '4. Schreibe Ticketfelder auf Englisch, auch bei deutschen Eingaben. Feld ziel ist ein Satz „As …, I want to … so that …“. Feld nfr: nicht-funktionale Anforderungen (Antwortzeit, Verfügbarkeit, ' +
  'Bedienbarkeit, Mengen, Wartbarkeit), nur was der Anwender nennt; sagt er „keine“, schreibe „None specified.“\n' +
  '5. Danach stellst du genau eine Frage zum ersten Feld in der Reihenfolge ziel, mehrwert, ausgang, soll, betroffen, nfr, das leer ' +
  'oder unklar ist. Bei nfr fragst du gezielt nach dem, was zu diesem Wunsch passt. Ist alles da, ist ask_field leer.\n' +
  '6. new_topic ist true, wenn die Nachricht einen neuen fachlichen Gegenstand (andere Maske, anderer Prozess) ins Ticket bringt.\n' +
  '7. reply: höchstens zwei kurze Sätze in der Sprache der Nachricht, was du geändert hast. Keine Wiederholung des Tickets.\n\n' +
  'Aktuelles Ticket (JSON) zwischen <<<{n}>>> und <<</{n}>>>:\n<<<{n}>>>\n{ticket}\n<<</{n}>>>\n\n' +
  'Bisheriges Gespräch:\n<<<{n}>>>\n{history}\n<<</{n}>>>\n\n' +
  'Neue Nachricht des Anwenders:\n<<<{n}>>>\n{message}\n<<</{n}>>>\n\n' +
  'Antworte nur mit JSON: {"set": {"feld": "neuer Text"}, "reply": "…", "ask_field": "feld oder leer", "question": "…", "new_topic": false}';

var WS_CRIT_PROMPT_ = 'Du bist die Ticket-Werkstatt im Anforderungsmanagement. Schreibe zu diesem Ticket die Acceptance criteria im Muster ' +
  '„Given …, When …, Then …“. Ein Kriterium je prüfbarem Verhalten aus Soll-Zustand und nicht-funktionalen Anforderungen. ' +
  'Erfinde nichts, was nicht im Ticket steht. Höchstens 8 Kriterien, auf Englisch.\n\n' +
  'Ticket zwischen <<<{n}>>> und <<</{n}>>>:\n<<<{n}>>>\n{ticket}\n<<</{n}>>>\n\n' +
  'Antworte nur mit JSON: {"acceptance_criteria": ["Given …, When …, Then …"]}';

function wsStr_(v) { return String(v === null || v === undefined ? '' : v).trim().slice(0, WS_FIELD_MAX_); }

/** Ticket aus dem Browser: nur bekannte Felder, nur Text, begrenzte Länge. Wirft ValueError bei Unbrauchbarem. */
function wsTicket_(text) {
  var raw;
  try { raw = JSON.parse(String(text || '')); } catch (exc) { raw = null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { var err = new Error('Das Ticket konnte nicht gelesen werden. Bitte die Seite neu laden.'); err.name = 'ValueError'; throw err; }
  var t = {};
  WS_TEXT_.concat(WS_META_).forEach(function (k) { t[k] = wsStr_(raw[k]); });
  if (SETTINGS.priorities.indexOf(t.priority) < 0) t.priority = SETTINGS.default_priority;
  wsDetails_(t, raw);
  if (Array.isArray(raw.refs)) t.refs = raw.refs.slice(0, 12).map(function (r) { return { id: wsStr_(r && r.id).slice(0, 40), url: wsStr_(r && r.url).slice(0, 400), title: wsStr_(r && r.title).slice(0, 200) }; });
  return t;
}

/** Detailfelder säubern: kurz, Vorgangstyp aus der Liste, Stichwörter ohne Leerzeichen und Kommas. */
function wsDetails_(t, raw) {
  WS_DETAIL_.forEach(function (k) { t[k] = wsStr_(raw[k]).replace(/\s+/g, ' ').slice(0, WS_DETAIL_MAX_); });
  if (WS_TYPES_.indexOf(t.type) < 0) t.type = WS_TYPES_[0];
  t.labels = t.labels.split(/[\s,;]+/).filter(String).slice(0, 12).join(' ');
  return t;
}

/** Ticket aus dem ersten Entwurf (TicketWriter) und dem Abgleich: Stream, Epic und verwandte Tickets kommen aus dem Ergebnis. */
function wsFromDraft_(draft, result, refs) {
  var st = result.streams && result.streams[0], ep = result.epics && result.epics[0];
  return {
    title: wsStr_(draft.title), ziel: wsStr_(qualityStory_(draft)), mehrwert: wsStr_(draft.benefit), ausgang: wsStr_(draft.current_state),
    soll: wsStr_(draft.target_state), betroffen: wsStr_(draft.affected), nfr: '', links: (draft.links || []).join('\n'),
    priority: draft.priority || SETTINGS.default_priority, country: wsStr_(draft.country), stream: st ? wsStr_(st.name || st.id) : '', epic: ep ? wsStr_(ep.name || ep.id) : '',
    type: WS_TYPES_[0], labels: '', components: '', versions: '', effort: '', package: '', app: '', responsible: '',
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

/**
 * Beschreibung zum Einfügen in Jira, ohne Titel (eigenes Feld) und ohne verwandte Tickets (gehören nicht ins Ticket).
 * text: schlichter Text ohne Wiki-Zeichen; html: dasselbe mit Überschriften und Listen für den Editor. Kriterien und
 * nicht-funktionale Anforderungen stehen unter dem Soll-Zustand.
 */
function wsMarkup_(t, criteria) { return wsDescription_(t, criteria).text; }
function wsDescription_(t, criteria) {
  var open = '(TBD)', text = [], html = [];
  var add = function (head, body, list) {
    text.push(head, body || open);
    html.push('<h3>' + wsEsc_(head) + '</h3>', '<p>' + (body ? wsEsc_(body).replace(/\n/g, '<br>') : open) + '</p>');
    if (list) { text.push.apply(text, list.text); html.push(list.html); }
    text.push('');
  };
  var crit = criteria && criteria.length ? criteria.map(function (k) { return k.text || k.then; }) : [];
  var under = { text: [], html: '' };
  if (crit.length) { under.text.push('', 'Acceptance criteria'); crit.forEach(function (k) { under.text.push('• ' + k); }); under.html += '<p><strong>Acceptance criteria</strong></p><ul>' + crit.map(function (k) { return '<li>' + wsEsc_(k) + '</li>'; }).join('') + '</ul>'; }
  if (t.nfr) { under.text.push('', 'Non-functional requirements', t.nfr); under.html += '<p><strong>Non-functional requirements</strong></p><p>' + wsEsc_(t.nfr).replace(/\n/g, '<br>') + '</p>'; }
  add(SECTIONS[0], t.ziel); add(SECTIONS[1], t.mehrwert); add(SECTIONS[2], t.ausgang); add(SECTIONS[3], t.soll, under); add(SECTIONS[4], t.betroffen);
  var links = String(t.links || '').split(/\n+/).map(function (u) { return u.trim(); }).filter(String);
  text.push(SECTIONS[5]); html.push('<h3>' + wsEsc_(SECTIONS[5]) + '</h3>');
  if (links.length) {
    links.forEach(function (u) { text.push('• ' + u); });
    html.push('<ul>' + links.map(function (u) { return '<li>' + (safeHttp_(u) ? '<a href="' + wsEsc_(u) + '">' + wsEsc_(u) + '</a>' : wsEsc_(u)) + '</li>'; }).join('') + '</ul>');
  } else { text.push('–'); html.push('<p>–</p>'); }
  return { text: text.join('\n'), html: html.join('') };
}
function wsEsc_(v) { return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function safeHttp_(u) { return /^https?:\/\//i.test(String(u || '')); }

/** Antwort an die Oberfläche: Ticket, Prüfung, nächste Frage, Jira-Text. */
function wsState_(t, extra) {
  var desc = wsDescription_(t, null), out = { ticket: t, issues: wsIssues_(t), ask: wsNextAsk_(t), markup: desc.text, html: desc.html, story: t.ziel };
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
      if (WS_DETAIL_.indexOf(k) >= 0) {
        if (k === 'type' && WS_TYPES_.indexOf(v) < 0) return;
        var probe = {}; probe[k] = v; v = wsDetails_({}, probe)[k];
        if (!v || v === t[k]) return;
      }
      t[k] = v; changed.push(k);
    });
  } else {
    // Ohne KI: die Antwort gehört in das gefragte Feld, sonst ins erste offene.
    var k = asked || (wsNextAsk_(t) || {}).field || 'soll';
    t[k] = t[k] && asked !== k ? t[k] + ' ' + message : message;
    if (k === 'nfr' && /^(keine?|nein|nichts|no|none|none specified)[.!]?$/i.test(message)) t.nfr = 'None specified.';
    changed.push(k);
  }
  var next = wsNextAsk_(t);
  var ask = ai && ai.ask_field ? { field: ai.ask_field, question: ai.question || WS_QUESTIONS_[ai.ask_field] } : ai ? null : next;
  if (ai && !ask && next) ask = next; // die KI übersieht ein leeres Feld: der Trichter fragt trotzdem
  var reply = ai && ai.reply ? ai.reply : changed.length ? 'Updated the ticket.' : '';
  return wsState_(t, { changed: JSON.stringify(t) === before ? [] : changed, reply: reply.slice(0, 500), ask: ask, new_topic: !!(ai && ai.new_topic) });
}

function wsAskLlm_(c, t, message, history, asked) {
  var n = promptNonce_('W'), fields = WS_TEXT_.concat(['priority'], WS_DETAIL_).map(function (k) { return '- ' + k + ': ' + (WS_LABELS_[k] || (k === 'priority' ? 'Priorität (' + SETTINGS.priorities.join(', ') + ')' : WS_DETAIL_LABELS_[k])); }).join('\n');
  var view = {};
  WS_TEXT_.concat(WS_META_, WS_DETAIL_).forEach(function (k) { view[k] = t[k]; });
  var prompt = fill_(WS_CHAT_PROMPT_, { fields: fields, asked: asked || '-', n: n, ticket: redact(JSON.stringify(view, null, 1)), history: redact(history || '-'), message: redact(message) });
  var data = JSON.parse(c.llm.generate(prompt, true));
  if (!data || typeof data !== 'object' || Array.isArray(data)) { var err = new Error('KI-Antwort ohne Ticket'); err.name = 'ValueError'; throw err; }
  var set = {};
  if (data.set && typeof data.set === 'object' && !Array.isArray(data.set)) {
    Object.keys(data.set).forEach(function (k) { if (WS_TEXT_.indexOf(k) >= 0 || k === 'priority' || WS_DETAIL_.indexOf(k) >= 0) set[k] = data.set[k]; });
  }
  var af = WS_ASK_ORDER_.indexOf(String(data.ask_field || '')) >= 0 ? String(data.ask_field) : '';
  return { set: set, reply: wsStr_(data.reply), ask_field: af, question: wsStr_(data.question).slice(0, 400), new_topic: data.new_topic === true };
}

/** Acceptance criteria für Test aus dem fertigen Ticket. Ohne KI: Sätze mit soll/muss aus Soll-Zustand und nfr. */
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
    sentences_([t.soll, /^(?:keine besonderen|none specified)/i.test(t.nfr) ? '' : t.nfr].filter(String).join(' ')).filter(function (s) { return /\b(must|shall|should|given|when)\b/i.test(s) || rx_('TW_CRITERION_').test(s) || (t.nfr && t.nfr.indexOf(s) >= 0); })
      .forEach(function (s) { list = list.concat(criterionSplit_(s)); });
    if (!list.length && t.soll) list = [t.soll];
  }
  var criteria = qualityCriteria_(list.slice(0, 8));
  var desc = wsDescription_(t, criteria);
  return { criteria: criteria, markup: desc.text, html: desc.html, story: t.ziel };
}
