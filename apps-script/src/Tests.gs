/**
 * Testfälle aus bestätigten Akzeptanzkriterien ableiten.
 *
 * Mit Sprachmodell: ein Aufruf, die Leitlinie steht im Auftrag. Jeder Testfall muss zu einem vorhandenen Kriterium gehören
 * und Schritte samt erwartetem Ergebnis nennen, sonst fällt er weg. Ohne Sprachmodell: feste Regeln je Kriterium.
 * Ein Kriterium ohne Testfall ist eine Lücke; dazu gibt es einen Vorschlag, den die Person übernehmen kann.
 * Hier wird nichts ausgeführt und nichts gespeichert: die App hat keinen Zugang zum getesteten System.
 */

var TEST_KINDS_ = ['Normalfall', 'Grenzfall', 'Fehlerfall'];
var TEST_MAX_ = 16;
var TEST_PER_CRITERION_ = 4;
var TEST_GUIDE_MAX_ = 4000;
var TEST_STEPS_MAX_ = 6;

/** Vorgabe der Leitlinie. Die Person kann sie in ihrem Browser ändern; sie geht mit jeder Ableitung an den Server. */
var TEST_GUIDELINE_ = [
  '# Leitlinie für Testfälle',
  '## 1. Grundsätze',
  '- Jeder Testfall nennt Ausgangslage, Schritte und erwartetes Ergebnis.',
  '- Ein Testfall prüft genau ein Akzeptanzkriterium.',
  '- Ein Kriterium ohne Testfall ist eine Lücke und wird gemeldet.',
  '## 2. Testarten',
  '### Normalfall',
  'Der erwartete Ablauf, einmal je Hauptkriterium.',
  '### Grenzfall',
  'Bei Fristen und Zahlen: genau auf der Grenze und einen Schritt daneben, zum Beispiel 21 und 22 Tage.',
  '### Fehlerfall',
  'Wenn etwas fehlt oder zurückgenommen wird: fehlende Länderzuordnung, fehlende Freigabe, Storno.',
  '## 3. Masken',
  '- Zentrale: Aktionsartikel (anlegen, freigeben, stornieren)',
  '- Land: Dispo-Übersicht (Sichtbarkeit prüfen)',
  '- Reihenfolge je Test: erst Zentrale, dann Abgleich abwarten, dann Land',
  '- Testartikel: eigener Artikel je Anforderung, nie Echtdaten',
  '## 4. Ergebnis prüfen',
  '- Sichtbar oder nicht sichtbar in der Dispo-Übersicht',
  '- Hinweistext wörtlich vergleichen',
  '- Zeitgrenze: Abgleich höchstens 15 Minuten',
  '## 5. Nicht testen',
  '- Layout und Farben der Maske',
  '- Fälle ohne Akzeptanzkriterium'
].join('\n');

/**
 * Nachbau der Maske, in der die Testfälle durchgeklickt werden (Seite Test). Nur zum Zeigen: die App verbindet sich mit keinem
 * Zielsystem. Reiter, Navigation und Bestandszeilen lassen sich hier ändern, ohne die Oberfläche anzufassen.
 */
var TEST_MASK_ = {
  system: 'ADFusion', titel: 'Dispo-Übersicht', titelZentral: 'Aktionsartikel', artikel: 'Testartikel', gruppe: 'Aktionsplanung', nutzer: 'Dispo Testnutzer',
  reiter: ['Stammdaten', 'Aktionen & Sortiment', 'Bestand', 'Berichte'],
  navigation: ['Aktionsartikel', 'Dispo-Übersicht', 'Länderzuordnung', 'Freigaben', 'Stornierungen'],
  spalten: { artikel: 'Artikel', aktion: 'Aktion', status: 'Status', start: 'Aktionsstart', land: 'Land', freigabe: 'Freigabe', abgleich: 'Letzter Abgleich' },
  bestand: [{ artikel: 'Grillkohle 5 kg', start: 'in 4 Tagen', status: 'Freigegeben' }, { artikel: 'Sonnenschirm 3 m', start: 'in 12 Tagen', status: 'Freigegeben' }]
};

var TEST_PROMPT_ = 'Du leitest Testfälle aus Akzeptanzkriterien ab und hältst dich an die Leitlinie.\n' +
  'Regeln: Erfinde keine Masken, Felder oder Werte, die nicht in Anforderung, Kriterien oder Leitlinie stehen. ' +
  'Jeder Testfall prüft genau ein Kriterium. Schließt die Leitlinie ein Kriterium aus, lass es weg.\n' +
  'Antworte nur mit JSON: {"cases":[{"criterion":"K1","kind":"Normalfall","steps":["…","…"],"expected":"…"}]}\n' +
  'kind ist eines von: {kinds}. steps sind zwei bis fünf kurze Schritte. Höchstens {per} Testfälle je Kriterium.\n' +
  'Leitlinie:\n"""{guide}"""\nAnforderung:\n"""{text}"""\nAkzeptanzkriterien:\n{criteria}';

var TEST_NEGATIVE_RX_ = null;
function testNegative_() { return TEST_NEGATIVE_RX_ || (TEST_NEGATIVE_RX_ = wordRegex('\\b(nicht|kein|keine|keinen|keiner|ohne|fehlt|fehlen|fehlende|fehlender|storniert|stornierte|storno|abgelehnt|ungültig|fehler)\\b', 'i')); }
var TEST_NUMBER_ = /(\d+(?:[.,]\d+)?)\s*(Tagen|Tage|Tag|Minuten|Minute|Stunden|Stunde|Sekunden|Sekunde|Wochen|Woche|Prozent|%|Stück|Paletten|Palette|Euro|€)/i;

function testValue_(name) { var err = new Error(name); err.name = 'ValueError'; return err; }

/** Kriterien aus der Oberfläche säubern: höchstens zwölf, jedes mit Kennung K1, K2 … und einem „dann“. */
function testCriteria_(list) {
  var out = [];
  (Array.isArray(list) ? list : []).slice(0, 12).forEach(function (c) {
    if (!c || typeof c !== 'object') return;
    var s = function (v) { return String(v || '').trim().slice(0, 400); };
    var then = s(c.then);
    if (!then) return;
    out.push({ id: 'K' + (out.length + 1), given: s(c.given), when: s(c.when), then: then });
  });
  return out;
}

function testSteps_(value) {
  var list = Array.isArray(value) ? value : String(value || '').split(/\n|;\s+/);
  return list.map(function (x) { return String(x || '').trim().replace(/^\d+[.)]\s*/, '').slice(0, 240); }).filter(String).slice(0, TEST_STEPS_MAX_);
}

/** Feste Regeln je Kriterium: ein Normal- oder Fehlerfall aus Gegeben, Wenn, Dann; bei einer Zahl mit Einheit zusätzlich ein Grenzfall. */
function testsOffline_(criteria) {
  var cases = [];
  criteria.forEach(function (k) {
    var all = [k.given, k.when, k.then].join(' ');
    var steps = [k.given ? 'Ausgangslage herstellen: ' + k.given : '', k.when ? 'Auslösen: ' + k.when : '', 'Ergebnis prüfen'].filter(String);
    cases.push({ criterion: k.id, kind: testNegative_().test(all) ? 'Fehlerfall' : 'Normalfall', steps: steps, expected: k.then });
    // Fehlerfall zum positiven Kriterium: die Ausgangslage fehlt, dann darf das Ergebnis nicht eintreten
    if (!testNegative_().test(all)) {
      cases.push({ criterion: k.id, kind: 'Fehlerfall',
        steps: [k.given ? 'Ausgangslage weglassen: ' + k.given : 'Ausgangslage unvollständig herstellen', k.when ? 'Auslösen: ' + k.when : 'Auslösen', 'Ergebnis prüfen'].filter(String),
        expected: 'Ohne diese Ausgangslage tritt nicht ein: ' + k.then });
    }
    var m = TEST_NUMBER_.exec(all);
    if (m) {
      cases.push({ criterion: k.id, kind: 'Grenzfall',
        steps: ['Ausgangslage genau auf der Grenze herstellen: ' + m[1] + ' ' + m[2], 'Wiederholen mit einem Schritt daneben', 'Beide Ergebnisse vergleichen'],
        expected: 'Auf der Grenze gilt: ' + k.then + '. Daneben gilt es nicht' });
    }
  });
  return cases;
}

function testsFromLlm_(c, text, criteria, guide) {
  var lines = criteria.map(function (k) {
    return k.id + ': ' + (k.given ? 'Gegeben ' + k.given + ', ' : '') + (k.when ? 'wenn ' + k.when + ', ' : '') + 'dann ' + k.then;
  }).join('\n');
  var prompt = fill_(TEST_PROMPT_, { kinds: redact(TEST_KINDS_.join(', ')), per: redact(String(TEST_PER_CRITERION_)), guide: redact(guide), text: redact(text), criteria: redact(lines) });
  var data = JSON.parse(c.llm.generate(prompt, true));
  if (!data || typeof data !== 'object' || !Array.isArray(data.cases)) throw testValue_('KI-Antwort enthält keine Testfälle');
  var ids = {}, per = {}, out = [];
  criteria.forEach(function (k) { ids[k.id] = true; });
  data.cases.forEach(function (t) {
    if (!t || typeof t !== 'object') return;
    var crit = String(t.criterion || '').trim().toUpperCase(), kind = TEST_KINDS_.filter(function (x) { return x.toLowerCase() === String(t.kind || '').trim().toLowerCase(); })[0];
    var steps = testSteps_(t.steps), expected = String(t.expected || '').trim().slice(0, 400);
    if (!ids[crit] || !kind || !steps.length || !expected) return; // nur vollständige Testfälle zu einem vorhandenen Kriterium
    per[crit] = (per[crit] || 0) + 1;
    if (per[crit] > TEST_PER_CRITERION_ || out.length >= TEST_MAX_) return;
    out.push({ criterion: crit, kind: kind, steps: steps, expected: expected });
  });
  if (!out.length) throw testValue_('KI-Antwort enthält keinen gültigen Testfall');
  return out;
}

/**
 * Anforderung in Satzteile zerlegen, damit die Spur zeigt, welcher Teil zu welchem Kriterium führt:
 * an Satzgrenzen und vor „damit“, „auch“, „wenn“, „sodass“ und ähnlichen Anschlüssen. Teile unter drei Wörtern hängen am vorigen.
 */
var TEST_CLAUSE_ = /(?<=[.!?;])\s+|,\s+(?=(?:damit|auch|wenn|sodass|weil|aber|sobald|nachdem|falls|bevor|wie bisher)\b)/i;
function testClauses_(text) {
  var out = [];
  String(text || '').split(TEST_CLAUSE_).forEach(function (p) {
    p = String(p || '').trim().replace(/[.;!?]+$/, '');
    if (!p) return;
    if (out.length && p.split(/\s+/).length < 3) out[out.length - 1] += ', ' + p; else out.push(p);
  });
  return out.map(function (p) { return p.slice(0, 400); }).slice(0, 8);
}

/** Welcher Teil der Anforderung zu welchem Kriterium führt: der Teil mit den meisten gemeinsamen Wortstämmen. */
function testTrace_(parts, criteria) {
  var rows = parts.map(function (p, i) { return { id: 'S' + (i + 1), text: p, criteria: [] }; });
  var sets = parts.map(function (p) { return tokenSet(p); });
  criteria.forEach(function (k) {
    var ks = tokenSet([k.given, k.when, k.then].join(' ')), best = -1, score = 0;
    sets.forEach(function (s, i) { var n = countIntersection(ks, s); if (n > score) { score = n; best = i; } });
    if (best < 0 && rows.length === 1) best = 0;
    if (best >= 0) rows[best].criteria.push(k.id);
  });
  return rows;
}

/**
 * input: { text, criteria: [{given, when, then}], parts: [Teilanforderungen], guideline }.
 * Liefert { criteria, cases: [{id, criterion, kind, steps, expected}], gaps: [{criterion, proposal}], trace, method, note }.
 */
function testsDerive_(c, input) {
  input = input || {};
  var criteria = testCriteria_(input.criteria);
  if (!criteria.length) throw testValue_('Ohne Akzeptanzkriterien lassen sich keine Testfälle ableiten.');
  var text = String(input.text || '').trim().slice(0, 6000);
  var guide = String(input.guideline || '').trim().slice(0, TEST_GUIDE_MAX_) || TEST_GUIDELINE_;
  var parts = (Array.isArray(input.parts) ? input.parts : []).map(function (p) { return String(p || '').trim().slice(0, 400); }).filter(String).slice(0, 8);
  if (parts.length < 2 && text) { var cl = testClauses_(text); if (cl.length > parts.length) parts = cl; }
  if (!parts.length && text) parts = [text.slice(0, 400)];
  var cases = null, method = 'offline', note = '';
  if (c.llm.available) {
    try {
      cases = testsFromLlm_(c, text, criteria, guide);
      method = 'gemini';
    } catch (exc) {
      if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError || exc.name === 'ValueError')) throw exc;
      note = 'KI nicht nutzbar (' + exc.message + '); Testfälle wurden nach festen Regeln abgeleitet.';
    }
  }
  if (!cases) cases = testsOffline_(criteria);
  // Reihenfolge: je Kriterium, darin Normalfall, Grenzfall, Fehlerfall
  var order = {};
  criteria.forEach(function (k, i) { order[k.id] = i; });
  cases = sortBy(cases, function (t) { return order[t.criterion] * 10 + TEST_KINDS_.indexOf(t.kind); }).slice(0, TEST_MAX_);
  cases.forEach(function (t, i) { t.id = 'T' + (i + 1); });
  var covered = {};
  cases.forEach(function (t) { covered[t.criterion] = true; });
  var n = cases.length;
  var gaps = criteria.filter(function (k) { return !covered[k.id]; }).map(function (k) {
    var p = testsOffline_([k])[0];
    p.id = 'T' + (++n);
    return { criterion: k.id, proposal: p };
  });
  return { criteria: criteria, cases: cases, gaps: gaps, trace: testTrace_(parts, criteria), method: method, note: note };
}

/** Im Editor ausführen: leitet Testfälle für ein Beispiel ab und zeigt, ob das Sprachmodell oder die festen Regeln gearbeitet haben. */
function testfaelleTesten() {
  var c = buildContainer();
  var r = testsDerive_(c, { text: 'Als Disponent möchte ich freigegebene Aktionsartikel spätestens 15 Minuten nach der Freigabe sehen.',
    criteria: [{ given: 'ein Aktionsartikel ist freigegeben', when: 'der Aktionsstart 21 Tage oder weniger entfernt ist', then: 'erscheint der Artikel spätestens 15 Minuten später in der Übersicht' },
      { given: 'ein Aktionsartikel hat keine Länderzuordnung', when: 'die Übersicht geladen wird', then: 'erscheint der Artikel nicht' }] });
  var lines = ['Abgeleitet: ' + (r.method === 'gemini' ? 'mit Sprachmodell' : 'nach festen Regeln') + (r.note ? ' (' + r.note + ')' : '')];
  r.cases.forEach(function (t) { lines.push(t.id + ' ' + t.kind + ' prüft ' + t.criterion + ': ' + t.steps.join(' / ') + ' → ' + t.expected); });
  r.gaps.forEach(function (g) { lines.push('Lücke: ' + g.criterion + ' hat keinen Test'); });
  Logger.log(lines.join('\n'));
  return lines;
}
