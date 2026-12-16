/**
 * Ticketentwurf im Standardformat samt Jira-Text. (Streams: Streams.gs)
 */

// Reguläre Ausdrücke mit Umlaut-Wortgrenzen entstehen erst beim ersten Gebrauch. So spielt die Reihenfolge,
// in der Apps Script die Dateien lädt, keine Rolle (wordRegex steht in Util.gs).
var RX_MAKERS_ = {};
var RX_CACHE_ = {};
function rx_(name) {
  if (!(name in RX_CACHE_)) RX_CACHE_[name] = RX_MAKERS_[name]();
  return RX_CACHE_[name];
}

// =====================================================================================================
// Semantische Duplikat- und Ähnlichkeitsprüfung gegen Jira und Confluence.
// =====================================================================================================

// =====================================================================================================
// Wissensabfrage (RAG) über Jira und Confluence, Antworten nur mit Quellen.
// =====================================================================================================

// =====================================================================================================
// Eigene Tickets aus Jira (nur Lesezugriff) mit Phase im Lebenszyklus.
// =====================================================================================================

// =====================================================================================================
// Prüft die gewählte Priorität gegen den Ticket-Text ("Ist das wirklich ein Blocker?").
// Regelbasiert und nachvollziehbar; die Entscheidung bleibt bei der Person.
// =====================================================================================================

RX_MAKERS_.P_STOPPAGE_ = function () { return wordRegex('\\b(stillstand|steht still|ausfall|fällt aus|kann nicht arbeiten|können nicht arbeiten|nicht mehr möglich|geht nicht mehr|blockiert)\\b', 'i'); };
RX_MAKERS_.P_NO_WORKAROUND_ = function () { return wordRegex('\\b(kein(en)? workaround|keine umgehung|keine alternative)\\b', 'i'); };
// =====================================================================================================
// Formt Freitext in das einheitliche Ticketformat der Jira-Vorgabemaske.
// 1. Ziel (User Story), 2. Mehrwert, 3. Ausgangssituation, 4. Soll-Zustand mit Akzeptanzkriterien,
// 5. Betroffene Prozesse/KPI/Maske/Parameter, 6. Links.
// =====================================================================================================

var MIN_WORDS = 5;
var TITLE_MAX = 80;
var Q_DETAILS = 'Bitte beschreibe die Anforderung genauer: Was soll sich ändern, für wen und warum?';
var Q_BENEFIT = 'Welchen Nutzen hat die Änderung (damit …)?';
var Q_CRITERIA = 'Woran erkennt man, dass die Anforderung erfüllt ist? (Akzeptanzkriterien)';
var Q_CURRENT = 'Wie ist es heute? (Ausgangssituation)';
var SECTIONS = ['1. Ziel der Anforderung', '2. Mehrwert', '3. Ausgangssituation', '4. Soll-Zustand',
  '5. Betroffene Prozesse/KPI/Maske/Parameter', '6. Links'];

RX_MAKERS_.TW_ROLE_ = function () { return wordRegex('\\bals\\s+([\\p{L}\\p{N}_-]+(?:\\s[\\p{L}\\p{N}_-]+)?)\\s+(?:möchte|will|brauche|benötige)', 'i'); };
var TW_GOAL_ = /(?:möchte|will|brauche|benötige)\s+ich\s+(.+?)(?:,?\s+(?:damit|um)\s|[.!?]|$)/iu;
RX_MAKERS_.TW_BENEFIT_ = function () { return wordRegex('\\b(?:damit|um)\\s+(.+?)(?:[.!?]|$)', 'i'); };
RX_MAKERS_.TW_CRITERION_ = function () { return wordRegex('\\b(soll|sollen|muss|müssen|darf|dürfen)\\b', 'i'); };
var TW_SENTENCE_ = /(?<=[.!?])\s+/;
RX_MAKERS_.TW_CURRENT_ = function () { return wordRegex('\\b(aktuell|derzeit|momentan|zurzeit|bisher|heute|seit|statt|fehlt|fehlen|nicht möglich|manuell)\\b', 'i'); };
RX_MAKERS_.TW_TARGET_ = function () { return wordRegex('\\b(soll|sollen|künftig|zukünftig|automatisch)\\b', 'i'); };
var TW_URL_ = /https?:\/\/\S+/g;
var TW_BENEFIT_CUT_ = /,?\s+(?:damit|um)\s.*$/iu;
RX_MAKERS_.TW_PRIORITY_RULES_ = function () { return [
  ['Blocker', wordRegex('\\b(blocker|blockiert|stillstand|kann nicht arbeiten|können nicht)\\b', 'i')],
  ['High', wordRegex('\\b(dringend|kritisch|sofort|heute)\\b', 'i')],
  ['Low', wordRegex('\\b(wäre schön|nice to have|irgendwann|optional)\\b', 'i')]
]; };

var TICKET_PROMPT = 'Du bist Assistent im Anforderungsmanagement. Forme die Anforderung in das Standardformat.\n' +
  'Regeln: Erfinde keine Fakten (keine Systeme, Zahlen, Masken oder Artikel, die nicht in der Anforderung stehen). ' +
  'Fehlen Rolle, Mehrwert, Ausgangssituation oder Priorität, schlage einen plausiblen Wert aus dem Zusammenhang vor, ' +
  'nenne das Feld in "assumed" und stelle dazu eine kurze Frage in "open_questions". Priorität nur aus: {priorities}.\n' +
  'Die Felder role, goal, benefit ergeben den Satz „Als <role> möchte ich <goal>, damit <benefit>.“: role ist eine Rolle ' +
  'ohne Artikel (z. B. "Disponent M&P"), goal ein Satzteil im Infinitiv, der nach „möchte ich“ passt, benefit ein Satzteil, ' +
  'der nach „damit“ passt; beide ohne Punkt am Ende. Alle drei immer ausfüllen.\n' +
  'Antworte nur mit JSON mit den Feldern:\n' +
  'title (max. 80 Zeichen), role, goal, benefit, current_state (Ausgangssituation), target_state (Soll-Zustand), assumed (Liste aus role, benefit, current_state, priority),\n' +
  'acceptance_criteria (Liste; jedes Kriterium prüfbar und möglichst im Muster "Gegeben …, wenn …, dann …"),\n' +
  'affected (betroffene Prozesse/KPI/Maske/Parameter), background, priority, open_questions (Liste),\n' +
  'unclear (Liste von Objekten {quote, level, problem, suggestion}: Stellen der Anforderung, die so nicht testbar\n' +
  '("rot") oder unscharf ("gelb") sind; quote ist die Stelle wörtlich aus der Anforderung).\n' +
  'Land: {country}\nAnforderung:\n"""{text}"""';

var TICKET_EXAMPLES = '\nSo sind ähnliche, vorhandene Tickets formuliert. Übernimm nur Stil, Begriffe und Detailtiefe, keine Inhalte:\n"""';

/**
 * Ein Satz mit angehängten Bedingungen („…, auch ohne X und bei Y“) wird zu mehreren Kriterien: der Hauptsatz
 * und je Bedingung der Hauptsatz mit dieser Bedingung. So bekommt jede Bedingung einen eigenen Testfall.
 */
var TW_COND_ = /,\s*(?:auch|selbst|sogar)?\s*(?=(?:ohne|bei|wenn|sobald|nachdem|falls)\b)|\s+und\s+(?:auch\s+)?(?=(?:ohne|bei|wenn|sobald|nachdem|falls)\b)/i;
function criterionSplit_(sentence) {
  var s = String(sentence || '').trim().replace(/[.!?]+$/, ''), bits = s.split(TW_COND_).map(function (b) { return b.trim().replace(/^,\s*/, ''); }).filter(String);
  if (bits.length < 2) return s ? [s] : [];
  var main = bits[0];
  return [main].concat(bits.slice(1).map(function (c) { return main + ', auch ' + c; }));
}

function sentences_(text) {
  return text.split(TW_SENTENCE_).map(function (s) { return s.trim(); }).filter(String);
}

function draftTitle_(text) {
  var first = text ? sentences_(text)[0] : 'Neue Anforderung';
  var stripped = first.replace(/[.!?]+$/, '');
  first = stripped.replace(TW_BENEFIT_CUT_, '') || first;
  if (first.length <= TITLE_MAX) return first;
  var cut = first.slice(0, TITLE_MAX - 1);
  if (cut.indexOf(' ') >= 0) cut = cut.slice(0, cut.lastIndexOf(' '));
  return cut.replace(/[ ,;:-]+$/, '') + '…';
}

function strList_(value) {
  if (!Array.isArray(value)) return [];
  return value.map(function (v) { return String(v).trim(); }).filter(String);
}

function newDraft_(fields) {
  var d = { title: '', role: '', goal: '', benefit: '', acceptance_criteria: [], background: '', priority: '', country: '',
    open_questions: [], source: 'offline', notice: '', current_state: '', target_state: '', affected: '', links: [], unclear: [], assumed: [] };
  Object.keys(fields).forEach(function (k) { d[k] = fields[k]; });
  return d;
}

function TicketWriter(llm) { this.llm = llm; this.priorities = SETTINGS.priorities; this.def = SETTINGS.default_priority; }
/** examples (optional): Text ähnlicher, vorhandener Tickets als Vorbild für Stil und Aufbau. */
TicketWriter.prototype.draft = function (text, country, examples) {
  this.last = this.draft_(text, country, examples); // die Werkstatt (Werkstatt.gs) baut daraus das Ticket als Felder
  return this.last;
};
TicketWriter.prototype.draft_ = function (text, country, examples) {
  text = String(text).split(/\s+/).filter(String).join(' ');
  if (this.llm.available && text.split(' ').length >= MIN_WORDS) {
    try {
      return this.fromLlm_(text, country, examples);
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError || exc.name === 'ValueError')) throw exc;
      var d = this.offline_(text, country);
      d.notice = 'KI nicht nutzbar (' + exc.message + '); Entwurf wurde offline erstellt.';
      return d;
    }
  }
  return this.offline_(text, country);
};
TicketWriter.prototype.priority_ = function (value) { return this.priorities.indexOf(value) >= 0 ? value : this.def; };
TicketWriter.prototype.fromLlm_ = function (text, country, examples) {
  var prompt = fill_(TICKET_PROMPT, { priorities: this.priorities.join(', '), country: country, text: redact(text) });
  if (examples) prompt += TICKET_EXAMPLES + redact(String(examples)) + '\n"""';
  var data = JSON.parse(this.llm.generate(prompt, true));
  if (!data || typeof data !== 'object' || Array.isArray(data) || !String(data.title || '').trim()) {
    var err = new Error('KI-Antwort hat kein gültiges Ticket'); err.name = 'ValueError'; throw err;
  }
  var s = function (v) { return String(v || '').trim(); };
  return newDraft_({
    title: String(data.title).trim().slice(0, TITLE_MAX), role: s(data.role), goal: s(data.goal), benefit: s(data.benefit),
    acceptance_criteria: strList_(data.acceptance_criteria), background: String(data.background || text).trim(),
    priority: this.priority_(data.priority), country: country, open_questions: strList_(data.open_questions), source: 'gemini',
    current_state: s(data.current_state), target_state: s(data.target_state), affected: Array.isArray(data.affected) ? strList_(data.affected).join(', ') : s(data.affected),
    assumed: strList_(data.assumed).filter(function (k) { return ['role', 'benefit', 'current_state', 'priority'].indexOf(k) >= 0; }),
    links: text.match(TW_URL_) || [], unclear: Array.isArray(data.unclear) ? data.unclear.slice(0, 12) : []
  });
};
TicketWriter.prototype.offline_ = function (text, country) {
  var words = text ? text.split(' ').length : 0;
  if (words < MIN_WORDS) {
    return newDraft_({ title: text ? draftTitle_(text) : 'Neue Anforderung', goal: text, background: text,
      priority: this.def, country: country, open_questions: [Q_DETAILS] });
  }
  var m;
  var role = (m = rx_('TW_ROLE_').exec(text)) ? m[1].trim() : '';
  var goal = (m = TW_GOAL_.exec(text)) ? m[1].trim() : draftTitle_(text);
  var benefit = (m = rx_('TW_BENEFIT_').exec(text)) ? m[1].trim() : '';
  var sents = sentences_(text);
  var criteria = [];
  sents.filter(function (s) { return rx_('TW_CRITERION_').test(s); }).forEach(function (s) { criteria = criteria.concat(criterionSplit_(s)); });
  criteria = criteria.slice(0, 12);
  var current = sents.filter(function (s) { return rx_('TW_CURRENT_').test(s) && !rx_('TW_TARGET_').test(s); }).join(' ');
  var target = sents.filter(function (s) { return rx_('TW_TARGET_').test(s); }).join(' ');
  var questions = [];
  if (!benefit) questions.push(Q_BENEFIT);
  if (!current) questions.push(Q_CURRENT);
  if (!criteria.length) questions.push(Q_CRITERIA);
  var priority = this.def;
  for (var i = 0; i < rx_('TW_PRIORITY_RULES_').length; i++) {
    if (rx_('TW_PRIORITY_RULES_')[i][1].test(text)) { priority = rx_('TW_PRIORITY_RULES_')[i][0]; break; }
  }
  return newDraft_({
    title: draftTitle_(text), role: role || 'Fachanwender (' + country + ')', goal: goal, benefit: benefit,
    acceptance_criteria: criteria, background: text, priority: this.priority_(priority), country: country,
    open_questions: questions, current_state: current, target_state: target, links: text.match(TW_URL_) || []
  });
};

/**
 * Beschreibung im Aufbau der Jira-Vorgabemaske, fertig zum Einfügen: nur die Abschnitte 1–6. Land, Priorität, Stream, Epic
 * und offene Fragen sind Jira-Felder bzw. stehen in der Oberfläche. refs: verwandte Tickets ({id, url, title}) unter Links.
 */
function toJiraMarkup(draft, refs) {
  var open = '(noch offen)';
  var bare = function (v) { return String(v || '').trim().replace(/[.!?…]+$/, ''); };
  var role = bare(draft.role), goal = bare(draft.goal), benefit = bare(draft.benefit);
  var lines = ['h2. ' + draft.title, '', 'h3. ' + SECTIONS[0]];
  if (goal) lines.push((role ? '*Als* ' + role + ' *möchte ich* ' : '*Ich möchte* ') + goal + (benefit ? ', *damit* ' + benefit : '') + '.');
  lines.push('', 'h3. ' + SECTIONS[1], draft.benefit || open);
  lines.push('', 'h3. ' + SECTIONS[2], draft.current_state || open);
  lines.push('', 'h3. ' + SECTIONS[3]);
  if (draft.target_state) lines.push(draft.target_state);
  lines.push('*Akzeptanzkriterien*');
  if (draft.acceptance_criteria.length) draft.acceptance_criteria.forEach(function (c) { lines.push('* ' + c); });
  else lines.push('* ' + open);
  lines.push('', 'h3. ' + SECTIONS[4], draft.affected || open);
  lines.push('', 'h3. ' + SECTIONS[5]);
  var links = draft.links.map(function (u) { return '* ' + u; }).concat((refs || []).map(function (r) {
    return '* ' + (r.url ? '[' + r.id + '|' + r.url + ']' : r.id) + (r.title ? ' ' + r.title : '');
  }));
  lines.push(links.length ? links.join('\n') : '–');
  return lines.join('\n');
}

