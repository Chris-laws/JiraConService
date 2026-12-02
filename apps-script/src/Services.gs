/**
 * Stream-Vorschlag aus den Stream-Profilen (Rückfall, wenn die Nachbartickets keinen Stream hergeben) und
 * Ticketentwurf im Standardformat samt Jira-Text.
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
// Stream- und Epic-Vorschlag mit Konfidenz; erkennt Multi-Stream-Anforderungen.
// =====================================================================================================

var TOP_N = 3;
var MIN_CLAUSE_TOKENS = 3;
var CLAUSE_SPLIT_ = /(?<=[.!?;])\s+|\s+(?:und außerdem|sowie|zusätzlich soll)\s+/iu;

function softmax_(values, temperature) {
  var max = Math.max.apply(null, values);
  var t = Math.max(temperature, 1e-6);
  var e = values.map(function (v) { return Math.exp((v - max) / t); });
  var sum = e.reduce(function (a, b) { return a + b; }, 0);
  return e.map(function (v) { return v / sum; });
}

function argmax_(values) {
  var best = 0;
  for (var i = 1; i < values.length; i++) if (values[i] > values[best]) best = i;
  return best;
}

function StreamClassifier(embedder, thresholds) {
  this.streams = activeStreams();
  this.embedder = embedder;
  this.th = thresholds;
  this.profiles = embedder.embed(this.streams.map(streamProfileText));
}
StreamClassifier.prototype.similarities_ = function (text) {
  var q = this.embedder.embed([text])[0];
  return this.profiles.map(function (p) { return dot(p, q); });
};
StreamClassifier.prototype.matched_ = function (stream, text) {
  var textTokens = tokenSet(text);
  return (stream.keywords || []).filter(function (k) { return intersects(tokenSet(k), textTokens); });
};
StreamClassifier.prototype.epic_ = function (stream, text) {
  if (!stream.epics || !stream.epics.length) return null;
  var q = this.embedder.embed([text])[0];
  var sims = this.embedder.embed(stream.epics.map(function (e) { return e.title; })).map(function (v) { return dot(v, q); });
  return stream.epics[argmax_(sims)];
};
StreamClassifier.prototype.split_ = function (text) {
  var self = this, parts = {}, order = [];
  text.split(CLAUSE_SPLIT_).map(function (c) { return c.trim(); }).forEach(function (clause) {
    if (tokens(clause).length < MIN_CLAUSE_TOKENS) return;
    var sims = self.similarities_(clause);
    var best = argmax_(sims);
    if (sims[best] >= self.th.multi_stream_min) {
      var id = self.streams[best].id;
      if (!parts[id]) { parts[id] = []; order.push(id); }
      parts[id].push(clause);
    }
  });
  return order.map(function (id) { return { stream: streamById(id), text: parts[id].join(' ') }; });
};
StreamClassifier.prototype.classify = function (text) {
  var self = this;
  var sims = this.similarities_(text);
  var conf = softmax_(sims, this.th.stream_temperature);
  var scored = this.streams.map(function (s, i) {
    return { stream: s, similarity: pyRound(sims[i], 4), confidence: conf[i], matched_keywords: self.matched_(s, text) };
  });
  var ranked = sortBy(scored, function (s) { return s.similarity; }, true);
  var top = ranked[0];
  var uncertain = top.similarity < this.th.multi_stream_min;
  var split = uncertain ? [] : this.split_(text);
  var multi = split.length >= 2;
  if (!multi && ranked.length > 1 && !uncertain) {
    var second = ranked[1];
    var close = second.similarity >= this.th.multi_stream_ratio * top.similarity;
    multi = close && second.similarity >= this.th.multi_stream_min;
    if (multi) split = [{ stream: top.stream, text: text }, { stream: second.stream, text: text }];
  }
  return {
    suggestions: ranked.slice(0, TOP_N),
    all_scores: scored,
    epic: uncertain ? null : this.epic_(top.stream, text),
    multi_stream: multi,
    uncertain: uncertain,
    split_proposal: multi ? split : []
  };
};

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
  'Regeln: Erfinde nichts. Fehlende Angaben gehören in "open_questions". Priorität nur aus: {priorities}.\n' +
  'Antworte nur mit JSON mit den Feldern:\n' +
  'title (max. 80 Zeichen), role, goal, benefit, current_state (Ausgangssituation), target_state (Soll-Zustand),\n' +
  'acceptance_criteria (Liste), affected (betroffene Prozesse/KPI/Maske/Parameter), background, priority,\n' +
  'open_questions (Liste).\nLand: {country}\nAnforderung:\n"""{text}"""';

var TICKET_EXAMPLES = '\nSo sind ähnliche, vorhandene Tickets formuliert. Übernimm nur Stil, Begriffe und Detailtiefe, keine Inhalte:\n"""';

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
    open_questions: [], source: 'offline', notice: '', current_state: '', target_state: '', affected: '', links: [] };
  Object.keys(fields).forEach(function (k) { d[k] = fields[k]; });
  return d;
}

function TicketWriter(llm) { this.llm = llm; this.priorities = SETTINGS.priorities; this.def = SETTINGS.default_priority; }
/** examples (optional): Text ähnlicher, vorhandener Tickets als Vorbild für Stil und Aufbau. */
TicketWriter.prototype.draft = function (text, country, examples) {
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
    current_state: s(data.current_state), target_state: s(data.target_state), affected: s(data.affected),
    links: text.match(TW_URL_) || []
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
  var criteria = sents.filter(function (s) { return rx_('TW_CRITERION_').test(s); }).map(function (s) { return s.replace(/\.+$/, ''); });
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

/** Beschreibung im Aufbau der Jira-Vorgabemaske, dazu die Einordnung für die Pflichtfelder. */
function toJiraMarkup(draft, streamName, epicKey) {
  var open = '(noch offen)';
  var lines = ['h2. ' + draft.title, '', 'h3. ' + SECTIONS[0]];
  lines.push('*Als* ' + draft.role + ' *möchte ich* ' + draft.goal + ', *damit* ' + (draft.benefit || '…') + '.');
  lines.push('', 'h3. ' + SECTIONS[1], draft.benefit || open);
  lines.push('', 'h3. ' + SECTIONS[2], draft.current_state || open);
  lines.push('', 'h3. ' + SECTIONS[3]);
  if (draft.target_state) lines.push(draft.target_state);
  lines.push('*Akzeptanzkriterien*');
  if (draft.acceptance_criteria.length) draft.acceptance_criteria.forEach(function (c) { lines.push('* ' + c); });
  else lines.push('* ' + open);
  lines.push('', 'h3. ' + SECTIONS[4], draft.affected || open);
  lines.push('', 'h3. ' + SECTIONS[5]);
  if (draft.links.length) draft.links.forEach(function (u) { lines.push('* ' + u); });
  else lines.push('–');
  lines.push('', 'h3. Einordnung', 'Land: ' + draft.country, 'Priorität: ' + draft.priority);
  if (streamName) lines.push('Stream: ' + streamName);
  if (epicKey) lines.push('Epic: ' + epicKey);
  if (draft.open_questions.length) {
    lines.push('', 'h3. Offene Fragen');
    draft.open_questions.forEach(function (q) { lines.push('# ' + q); });
  }
  return lines.join('\n');
}

