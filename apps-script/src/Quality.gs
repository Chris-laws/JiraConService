/**
 * Prüfung einer Anforderung auf Testbarkeit und Akzeptanzkriterien im Muster „Gegeben, wenn, dann“.
 *
 * Unscharfe Stellen kommen aus zwei Quellen: vom Sprachmodell (Feld unclear im Entwurf) und aus festen Wortregeln.
 * Eine Stelle des Sprachmodells zählt nur, wenn sie wörtlich in der Anforderung steht; alles andere fällt weg.
 * Stufen: 'rot' = so nicht testbar, 'gelb' = unscharf.
 */

var QUALITY_MAX_ = 8;
var QUALITY_QUOTE_MIN_ = 3;

/** Wortregeln mit Stufe, Problem und Vorschlag. Reihenfolge = Rangfolge bei gleicher Stufe. Erst beim ersten Gebrauch gebaut. */
var QUALITY_RX_ = null;
function qualityRules_() {
  if (QUALITY_RX_) return QUALITY_RX_;
  var rule = function (words, level, problem, suggestion) {
    return { rx: wordRegex('\\b(?:' + words + ')\\b', 'i'), level: level, problem: problem, suggestion: suggestion };
  };
  QUALITY_RX_ = {};
  QUALITY_RX_.rules = [
    rule('zeitnah|zügig|schnellstmöglich|schneller|schnell|rasch|baldmöglichst|umgehend|sofort|in echtzeit|rechtzeitig|kurzfristig|bald',
      'rot', 'Nicht messbar: es fehlt eine Zeitangabe.', 'Frist nennen, zum Beispiel „spätestens 15 Minuten nach …“'),
    rule('wie bisher|wie früher|wie gehabt|wie gewohnt|wie im alten system|wie in der alten lösung|alten lösung|alte lösung',
      'rot', 'Verweist auf etwas, das hier nicht beschrieben ist.', 'Das gewünschte Verhalten direkt beschreiben'),
    rule('irgendwie|irgendwann|gegebenenfalls|ggf|eventuell|evtl|möglichst|nach möglichkeit|am besten|idealerweise|unter umständen',
      'rot', 'Lässt offen, ob und wann es gelten soll.', 'Bedingung nennen oder streichen'),
    rule('einfacher|einfach|besser|optimal|optimiert|benutzerfreundlich|übersichtlicher|übersichtlich|intuitiv|flexibel|komfortabel|performant|modern|sinnvoll|angemessen|ausreichend',
      'gelb', 'Nicht greifbar: woran erkennt man das?', 'Messbares Ergebnis nennen'),
    rule('usw|etc|und so weiter|unter anderem|und ähnliches|und ähnliche',
      'gelb', 'Die Aufzählung ist offen.', 'Alle Fälle nennen'),
    rule('einige|mehrere|viele|wenige|manche|häufig|oft|selten|regelmäßig|gelegentlich',
      'gelb', 'Menge oder Häufigkeit ist offen.', 'Zahl nennen')
  ];
  QUALITY_RX_.gwt = wordRegex('^\\s*gegeben(?:\\s+sei)?[,:]?\\s+(.+?)[,;]?\\s+\\bwenn\\b\\s+(.+?)[,;]?\\s+\\bdann\\b\\s+(.+?)[.\\s]*$', 'is');
  QUALITY_RX_.wt = wordRegex('^\\s*wenn\\b\\s+(.+?)[,;]?\\s+\\bdann\\b\\s+(.+?)[.\\s]*$', 'is');
  return QUALITY_RX_;
}

function qualityNorm_(s) { return String(s || '').toLowerCase().split(/\s+/).filter(String).join(' '); }

/**
 * Unscharfe Stellen einer Anforderung. text: was die Person geschrieben hat (samt Ergänzungen);
 * fromLlm: Liste {quote, problem, suggestion, level} aus dem Entwurf. Liefert höchstens QUALITY_MAX_ Einträge, rot zuerst.
 */
function qualityIssues_(text, fromLlm) {
  text = String(text || '');
  var hay = qualityNorm_(text), out = [], seen = [];
  var taken = function (q) { return seen.some(function (s) { return s.indexOf(q) >= 0 || q.indexOf(s) >= 0; }); };
  (Array.isArray(fromLlm) ? fromLlm : []).forEach(function (it) {
    if (!it || typeof it !== 'object') return;
    var quote = String(it.quote || '').trim().replace(/^[„“"'‚‘]+|[„“"'‚‘]+$/g, ''), q = qualityNorm_(quote);
    var problem = String(it.problem || '').trim();
    if (q.length < QUALITY_QUOTE_MIN_ || !problem || hay.indexOf(q) < 0 || taken(q)) return; // nur wörtliche Stellen
    seen.push(q);
    out.push({ level: String(it.level || '').toLowerCase() === 'rot' ? 'rot' : 'gelb', quote: quote.slice(0, 160), problem: problem.slice(0, 240),
      suggestion: String(it.suggestion || '').trim().slice(0, 240), by: 'gemini' });
  });
  qualityRules_().rules.forEach(function (r) {
    var m = r.rx.exec(text);
    if (!m) return;
    var q = qualityNorm_(m[0]);
    if (taken(q)) return;
    seen.push(q);
    out.push({ level: r.level, quote: m[0], problem: r.problem, suggestion: r.suggestion, by: 'regel' });
  });
  return sortBy(out, function (it) { return it.level === 'rot' ? 0 : 1; }).slice(0, QUALITY_MAX_);
}

/** Akzeptanzkriterien als K1, K2 … mit Gegeben, Wenn, Dann. Passt ein Kriterium nicht ins Muster, steht der ganze Satz unter „dann“. */
function qualityCriteria_(list) {
  return (Array.isArray(list) ? list : []).map(function (c) { return String(c || '').trim(); }).filter(String).slice(0, 12).map(function (c, i) {
    var m = /^given\s+(.+?)[,;]?\s+when\s+(.+?)[,;]?\s+then\s+(.+?)\.?$/is.exec(c) || qualityRules_().gwt.exec(c);
    var w = m ? null : /^when\s+(.+?)[,;]?\s+then\s+(.+?)\.?$/is.exec(c) || qualityRules_().wt.exec(c);
    return { id: 'K' + (i + 1), given: m ? m[1].trim() : '', when: m ? m[2].trim() : w ? w[1].trim() : '',
      then: (m ? m[3] : w ? w[2] : c).trim().replace(/\.+$/, ''), text: c };
  });
}

/** Die Fassung in einem Satz („Als … möchte ich …, damit …“); leer, wenn das Ziel fehlt. */
function qualityStory_(draft) {
  var goal = String(draft.goal || '').trim().replace(/[.!?]+$/, '');
  if (!goal) return '';
  var role = String(draft.role || '').trim(), benefit = String(draft.benefit || '').trim().replace(/[.!?]+$/, '');
  if(draft.source==='offline' && enLanguage_(draft.background)==='DE') return draft.background;
  if(draft.verbatim) return goal+'.';
  return (role ? 'As ' + role + ', ' : '') + 'I want to ' + goal.replace(/^(?:I want to |to )/i,'') + (benefit ? ' so that ' + benefit.replace(/^so that /i,'') : '') + '.';
}

/** Gesamtstand für die Oberfläche: 'nicht_testbar', 'unscharf', 'ohne_kriterien' oder 'testbar'. */
function qualityState_(issues, criteria) {
  var red = issues.filter(function (i) { return i.level === 'rot'; }).length;
  return { red: red, yellow: issues.length - red,
    state: red ? 'nicht_testbar' : issues.length ? 'unscharf' : criteria.length ? 'testbar' : 'ohne_kriterien' };
}
