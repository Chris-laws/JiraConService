/**
 * Fallmenge 3 (Paket 4, 08.12.2026): saubere Prüffälle nach dem Leck-Audit und dem Ratsurteil.
 *
 * Was gegenüber Fallmenge 1 und 2 anders ist:
 *   - Wünsche: neu und ungesehen (reqalign-gold3.json), nie aus Tickets, die schon in reqalign-gold.json stehen.
 *     Gemini sieht nur Titel und Anfang der Beschreibung (nie die Karte), schreibt mit wechselnder Rolle und Form, die
 *     prägenden Wörter des Titels sind verboten. Hart verworfen wird nur ein Wunsch mit Ticketnummer oder mit einem
 *     seltenen Wort seines Tickets (in höchstens GOLD3_RARE_DF_ Tickets). Die Überlappung mit dem Ticket wird je Fall
 *     gespeichert und in der Annahmeregel geschichtet (Rat 08.12.: eine harte Schwelle würde die Fälle verzerren).
 *     Echte Wünsche von Menschen kommen im Firmen-Drive dazu (made: 'mensch') und werden getrennt ausgewiesen.
 *   - Duplikat-Paare zeitrichtig: gefragt wird mit dem neueren Ticket, gesucht wird das ältere. Ticketnummern maskiert.
 *   - Neu-Fälle: echte Tickets ohne Duplikat, das Ticket selbst und alle verlinkten Tickets (beide Richtungen) sind
 *     ausgeblendet. Richtig ist dann nicht „gibt es schon“. Misst das falsche „gibt es schon“ mit echten Texten.
 *   - Stream-Fälle: das Ticket und alle verlinkten Tickets ausgeblendet, Stream-Profil ohne das eigene Ticket.
 *   - Zwei Hälften (evalHalf_): Entwicklungshälfte „dev“ und verschlossene Hälfte „lockbox“.
 * Die Fallmengen 1 und 2 bleiben unverändert (Vergleichbarkeit mit den Läufen vom 08.12.).
 */

var GOLD3_FILE_ = 'reqalign-gold3.json';
var GOLD3_MAX_ = 600;            // Wünsche insgesamt (beide Hälften, je rund 300: Power für 5 Punkte)
var GOLD3_BATCH_ = 10;           // so viele Gemini-Aufrufe gleichzeitig
var GOLD3_RARE_DF_ = 3;          // ein Wort in höchstens so vielen Tickets verrät das Ziel
var GOLD3_SOURCE_CHARS_ = 600;    // so viel der Beschreibung sieht Gemini (Problemkern), nie den ganzen Text
var GOLD3_BANNED_ = 8;           // so viele prägende Wörter des Titels sind im Wunsch verboten
var GOLD3_PERSONAS_ = ['eine Marktleitung', 'eine Person aus der Disposition', 'eine Person aus dem Filial-Controlling',
  'eine Person aus der Lagerlogistik', 'eine Person aus dem Einkauf', 'eine Person aus dem Support eines Landes'];
var GOLD3_FORMS_ = ['in einem einzigen Satz', 'in zwei bis drei Sätzen', 'als kurze Notiz in Stichworten, ohne ganze Sätze',
  'als Frage an die Zentrale, ob es so etwas schon gibt'];
var GOLD3_PROMPT_ = 'Du bist {persona} in einem Land. Das Ticket unten kennst du NICHT, du erlebst nur das Problem im Alltag. ' +
  'Schreibe {form}, was du brauchst. Benutze Alltagssprache, nicht die Fachwörter des Tickets. Diese Wörter darfst du nicht ' +
  'benutzen: {banned}. Keine Überschriften, keine Ticketnummern, keine Namen. Schreibe in der Sprache des Tickets. ' +
  'Antworte als JSON: {"wunsch": "..."}\n\nTicket:\n{text}';

var EVAL_V3_ = { wishes: 300, pairs: 30, neu: 40, streams: 100 }; // Fälle je Hälfte
var EVAL_V4_USED_ = 100;     // 09.12.2026: overnightMitGemini öffnete die Lockbox der Fallmenge 3 mit so vielen gestreuten Fällen
var EVAL_V4_COMP_MAX_ = 40;  // größere Gruppen verlinkter Tickets: nur die direkten Nachbarn müssen in der verschlossenen Hälfte liegen

function gold3Read_(store) {
  var g = store.read_(GOLD3_FILE_);
  return g && Array.isArray(g.cases) ? g : { v: 1, cases: [] };
}

/** Prägende Wörter des Titels (lang, keine Füllwörter), in fester Reihenfolge. */
function gold3Banned_(title) {
  var seen = {}, out = [];
  (String(title || '').match(/[\wÄÖÜäöüß-]{5,}/g) || []).forEach(function (w) {
    var t = tokens(w)[0];
    if (t && !seen[t]) { seen[t] = true; out.push(w); }
  });
  return out.slice(0, GOLD3_BANNED_);
}

/** Anteil der Wörter (Stämme) des Wunsches, die auch im Ticket stehen. */
function gold3Overlap_(wish, docText) {
  var w = distinct_(tokens(wish)), have = {};
  if (!w.length) return 1;
  tokens(docText).forEach(function (t) { have[t] = true; });
  return w.filter(function (t) { return have[t]; }).length / w.length;
}

/** Dokumentfrequenz je Wortstamm über den Bestand (Titel und Text). */
function gold3Df_(docs) {
  var df = {};
  docs.forEach(function (d) { distinct_(tokens(d.title + '\n' + d.body)).forEach(function (t) { df[t] = (df[t] || 0) + 1; }); });
  return df;
}

/** Prüft einen Wunsch: Länge, keine Ticketnummer, kein seltenes Wort seines Tickets. Liefert den Grund oder ''. */
function gold3Reject_(wish, d, df) {
  if (wish.length < 30) return 'kurz';
  if (wish.indexOf(d.id) >= 0 || RAG_KEY_.test(wish)) { RAG_KEY_.lastIndex = 0; return 'nummer'; }
  RAG_KEY_.lastIndex = 0;
  var own = {};
  tokens(d.title + '\n' + d.body).forEach(function (t) { own[t] = true; });
  if (tokens(wish).some(function (t) { return own[t] && (df[t] || 0) <= GOLD3_RARE_DF_; })) return 'seltenes_wort';
  return '';
}

/**
 * Im Editor (Faelle.gs → pruefwuenscheErzeugen): erzeugt die Wünsche der Fallmenge 3 (bis GOLD3_MAX_), zehn Gemini-Aufrufe
 * gleichzeitig. Mehrmals ausführen ergänzt. Jira und Confluence werden nicht gefragt; die Wünsche bleiben im Firmen-Drive.
 */
function pruefwuenscheErzeugen() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Die Prüffälle brauchen den Drive-Speicher (STORE_FOLDER_ID) mit abgeglichenen Daten.');
  measureNoLimit_(c);
  if (!c.llm.available) throw new ConfigError('Die Prüffälle schreibt Gemini (VERTEX_PROJECT_ID fehlt).');
  var started = Date.now(), built = c.corpus.build_(), file = gold3Read_(c.store), used = {}, made = 0, rejected = {}, failed = 0;
  var df = gold3Df_(built.docs);
  goldRead_(c.store).cases.forEach(function (g) { if (g && g.from) used[g.from] = true; }); // schon gesehene Vorlagen nie wieder
  file.cases.forEach(function (g) { if (g && g.from) used[g.from] = true; });
  var tried = file.tried || {};
  var docs = built.docs.filter(function (d) { return d.source === 'jira' && !used[d.id] && !tried[d.id] && (d.body || '').length >= GOLD_MIN_CHARS_; });
  var mix = {};
  docs.forEach(function (d) { mix[d.id] = textHash_('gold3:' + d.id); });
  docs.sort(function (a, b) { return mix[a.id] < mix[b.id] ? -1 : mix[a.id] > mix[b.id] ? 1 : (a.id < b.id ? -1 : 1); });
  var until = QUAL_DEADLINE_ ? QUAL_DEADLINE_ - 30000 : started + EVAL_SECONDS_ * 1000, at = 0, dead = 0;
  try {
    while (at < docs.length && file.cases.length < GOLD3_MAX_ && Date.now() < until) {
      var batch = docs.slice(at, at + Math.min(GOLD3_BATCH_, GOLD3_MAX_ - file.cases.length));
      at += batch.length;
      var plan = batch.map(function (d) {
        var h = textHash_('rolle:' + d.id), banned = gold3Banned_(d.title);
        return { d: d, banned: banned, persona: GOLD3_PERSONAS_[h.charCodeAt(0) % GOLD3_PERSONAS_.length], form: GOLD3_FORMS_[h.charCodeAt(1) % GOLD3_FORMS_.length] };
      });
      var answers = c.llm.generateAll(plan.map(function (p) {
        return fill_(GOLD3_PROMPT_, { persona: redact(p.persona), form: redact(p.form), banned: redact(p.banned.join(', ') || '–'), text: redact(p.d.title + '\n' + String(p.d.body || '').slice(0, GOLD3_SOURCE_CHARS_)) });
      }), true, { fast: true });
      var okBatch = 0;
      answers.forEach(function (a, n) {
        var p = plan[n];
        if (a instanceof Error) { failed += 1; return; }
        var wish = '';
        try { wish = String((JSON.parse(a) || {}).wunsch || '').replace(/\s+/g, ' ').trim(); } catch (exc) { failed += 1; return; }
        var why = gold3Reject_(wish, p.d, df);
        tried[p.d.id] = why || 'ok'; // ein verworfenes Ticket wird nicht wieder versucht (sonst würde nachgebessert, bis es passt)
        if (why) { rejected[why] = (rejected[why] || 0) + 1; return; }
        okBatch += 1;
        file.cases.push({ id: 'W3-' + textHash_('w3:' + p.d.id).slice(0, 10), from: p.d.id, query: wish.slice(0, 800), made: 'gemini',
          persona: GOLD3_PERSONAS_.indexOf(p.persona), form: GOLD3_FORMS_.indexOf(p.form), ov: Math.round(gold3Overlap_(wish, p.d.title + '\n' + p.d.body) * 100) / 100, at: new Date().toISOString() });
        made += 1;
      });
      dead = okBatch || answers.some(function (a) { return !(a instanceof Error); }) ? 0 : dead + 1;
      if (dead >= 2) break; // Gemini nicht erreichbar oder Tageslimit
    }
  } finally {
    file.tried = tried;
    file.prompt = storeHash_(GOLD3_PROMPT_).toString(36);
    c.store.write_(GOLD3_FILE_, file); c.store.save();
  }
  var rej = Object.keys(rejected).map(function (k) { return k + ' ' + rejected[k]; }).join(', ');
  Logger.log('Prüfwünsche Fallmenge 3: ' + made + ' neu, ' + file.cases.length + ' von ' + GOLD3_MAX_ + ' in ' + GOLD3_FILE_ + (rej ? ' (verworfen: ' + rej + ')' : '') +
    (failed ? ', ' + failed + ' ohne brauchbare Antwort' : '') + '.');
  return { made: made, total: file.cases.length, rejected: rejected, failed: failed, unavailable: dead >= 2 && !made, done: file.cases.length >= GOLD3_MAX_ || at >= docs.length };
}

/** Verlinkte Tickets beider Richtungen (Duplikat und andere Links), die im Speicher liegen. */
function evalLinks_(jira, have) {
  var out = {};
  var add = function (a, b) { if (!have[a] || !have[b] || a === b) return; (out[a] = out[a] || {})[b] = true; (out[b] = out[b] || {})[a] = true; };
  Object.keys(jira).forEach(function (k) { var m = jira[k] || {}; (m.dl || []).concat(m.rl || []).forEach(function (x) { add(k, x); }); });
  return out;
}

/** Nummer eines Ticketschlüssels (ABC-123 → 123), für die Zeitrichtung der Duplikat-Paare. */
function evalKeyNo_(k) { var m = /-(\d+)$/.exec(String(k)); return m ? Number(m[1]) : 0; }

/**
 * Fallmenge 3, eine Hälfte. Jeder Fall: {id, kind w|d|n|s, wish, from, gold, stream, text, hide}. hide sind die Schlüssel,
 * die Suche, Urteil und Stream-Einstufung nicht sehen dürfen.
 */
function evalCaseSetV3_(c, built, split) {
  var meta = c.store.meta(), jira = meta.docs.jira || {}, have = {};
  built.docs.forEach(function (d) { if (d.source === 'jira') have[d.id] = d; });
  var links = evalLinks_(jira, have), mask = function (t) { return String(t).replace(RAG_KEY_, '[Ticket]').slice(0, EVAL_QUERY_CHARS_); };
  var wishes = gold3Read_(c.store).cases.filter(function (g) { return g && g.query && g.from && have[g.from] && evalHalf_(g.from) === split; })
    .slice(0, EVAL_V3_.wishes).map(function (g) {
      var m = jira[g.from] || {}, gold = {};
      gold['jira:' + g.from] = 2;
      (m.dl || []).forEach(function (x) { if (have[x]) gold['jira:' + x] = 1; });
      return { id: g.id, kind: 'w', wish: true, from: g.from, text: mask(g.query), gold: gold, stream: m.sr || null, dups: Object.keys(gold).length > 1, human: g.made === 'mensch', ov: typeof g.ov === 'number' ? g.ov : null, hide: [] };
    });
  var mix = {};
  Object.keys(have).forEach(function (k) { mix[k] = textHash_('fall3:' + k); });
  var order = Object.keys(have).sort(function (a, b) { return mix[a] < mix[b] ? -1 : mix[a] > mix[b] ? 1 : (a < b ? -1 : 1); });
  var pairs = [], neu = [], streams = [], seen = {}, used = {};
  order.forEach(function (k) {
    var m = jira[k] || {};
    (m.dl || []).forEach(function (x) {
      if (!have[x] || seen[[k, x].sort().join('|')]) return;
      seen[[k, x].sort().join('|')] = true;
      used[k] = true; used[x] = true;
      var newer = evalKeyNo_(k) >= evalKeyNo_(x) ? k : x, older = newer === k ? x : k;
      if (evalHalf_([k, x].sort()[0]) !== split) return;
      var gold = {};
      gold['jira:' + older] = 2;
      pairs.push({ id: newer + '>' + older, kind: 'd', wish: false, query: newer, partner: older, gold: gold, stream: (jira[newer] || {}).sr || null, hide: ['jira:' + newer] });
    });
  });
  order.forEach(function (k) {
    if (used[k] || evalHalf_(k) !== split) return;
    var m = jira[k] || {}, hide = ['jira:' + k].concat(Object.keys(links[k] || {}).map(function (x) { return 'jira:' + x; }));
    if (neu.length < EVAL_V3_.neu && (have[k].body || '').length >= GOLD_MIN_CHARS_ && evalHalf_('neu:' + k) === 'dev') {
      neu.push({ id: k, kind: 'n', wish: false, query: k, gold: null, stream: null, hide: hide });
    } else if (m.sr) streams.push({ id: k, kind: 's', wish: false, query: k, gold: null, stream: m.sr, hide: hide });
  });
  var rest = pairs.slice(0, EVAL_V3_.pairs).concat(neu, streams.slice(0, EVAL_V3_.streams)).map(function (x) {
    var d = have[x.query], t = d.title + '\n' + d.body, pt = x.partner ? String(have[x.partner].title || '').trim() : '';
    if (pt.length >= 12) t = t.split(pt).join('[Titel]'); // Link-Text mit dem Titel des Partners verrät ihn (Leck-Audit F4)
    x.text = mask(t);
    return x;
  });
  var cases = [];
  for (var n = 0; n < Math.max(wishes.length, rest.length); n++) {
    if (n < wishes.length) cases.push(wishes[n]);
    if (n < rest.length) cases.push(rest[n]);
  }
  var fp = 'v3' + split.charAt(0) + storeHash_(cases.map(function (x) { return x.id + '|' + x.text.length + '|' + Object.keys(x.gold || {}).sort().join(','); }).join('\n')).toString(36);
  return { cases: cases, fp: fp };
}

/** Alle Tickets, die ein Fall berührt: Anfrage, Ziel, Partner, ausgeblendete und erwartete Tickets (ohne „jira:“). */
function evalCaseTickets_(x) {
  var out = {}, add = function (k) { if (k) out[String(k).replace(/^jira:/, '')] = true; };
  add(x.from); add(x.query); add(x.partner);
  if (x.kind === 'n' || x.kind === 's') add(x.id);
  (x.hide || []).forEach(add);
  Object.keys(x.gold || {}).forEach(add);
  return Object.keys(out);
}

/**
 * Fallmenge 4 (Lockbox des Ranking-Laufs, OvRank.gs): die verschlossene Hälfte der Fallmenge 3 ohne die 100 Fälle, die
 * am 09.12. schon geöffnet wurden, und ohne Fälle, deren Tickets mit der Entwicklungshälfte verbunden sind (Gruppen
 * verlinkter Tickets, beide Richtungen; bei sehr großen Gruppen die direkten Nachbarn). Liefert {cases, fp, info}.
 * Ausgeschlossen wird die ganze Gruppe verlinkter Tickets eines geöffneten Falls: ein Duplikat eines gesehenen Tickets
 * ist auch gesehen. Hat die Lockbox höchstens EVAL_V4_USED_ Fälle, waren alle geöffnet.
 * expectFp: Fingerabdruck der Fallmenge 3 (Lockbox) beim Öffnen; info.fp sagt, ob die Nachbildung dazu passt
 * ('ok', 'abweichend', 'unbekannt' ohne Angabe). Kamen seitdem Tickets dazu, kann die Nachbildung abweichen.
 */
function evalCaseSetV4_(c, built, expectFp) {
  var v3 = evalCaseSetV3_(c, built, 'lockbox'), all = v3.cases, used = {};
  var info = { v3: all.length, opened: 0, used: 0, mixed: 0, fp: !expectFp ? 'unbekannt' : expectFp === v3.fp ? 'ok' : 'abweichend' };
  var meta = c.store.meta(), jira = meta.docs.jira || {}, have = {};
  built.docs.forEach(function (d) { if (d.source === 'jira') have[d.id] = true; });
  var links = evalLinks_(jira, have), parent = {};
  var find = function (k) { while (parent[k] && parent[k] !== k) { parent[k] = parent[parent[k]] || parent[k]; k = parent[k]; } return k; };
  Object.keys(links).forEach(function (a) { Object.keys(links[a]).forEach(function (b) { if (!parent[a]) parent[a] = a; if (!parent[b]) parent[b] = b; var ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; }); });
  var comp = {};
  Object.keys(parent).forEach(function (k) { var r = find(k); (comp[r] = comp[r] || []).push(k); });
  // Gruppe eines Tickets: alle verlinkten (beide Richtungen); sehr große Gruppen nur das Ticket und seine direkten Nachbarn
  var group = function (t) {
    var members = parent[t] ? comp[find(t)] : [t];
    return members.length > EVAL_V4_COMP_MAX_ ? [t].concat(Object.keys(links[t] || {})) : members;
  };
  var opened = [];
  if (all.length <= EVAL_V4_USED_) opened = all.slice(); // nicht mehr Fälle als geöffnet wurden: alle sind gesehen
  else for (var li = 0; li < EVAL_V4_USED_; li++) opened.push(all[Math.floor(li * all.length / EVAL_V4_USED_)]);
  info.opened = opened.length;
  opened.forEach(function (x) { evalCaseTickets_(x).forEach(function (t) { group(t).forEach(function (m) { used[m] = true; }); }); });
  var ok = function (t) {
    if (evalHalf_(t) !== 'lockbox') return false;
    return group(t).every(function (m) { return evalHalf_(m) === 'lockbox'; });
  };
  var cases = all.filter(function (x) {
    var ts = evalCaseTickets_(x);
    if (ts.some(function (t) { return used[t]; })) { info.used += 1; return false; }
    if (!ts.every(ok)) { info.mixed += 1; return false; }
    return true;
  });
  // Fingerabdruck über die ausgewählten Fälle: ändert sich die Auswahl, ändert er sich mit
  var fp = 'v4' + storeHash_(cases.map(function (x) { return x.id + '|' + x.text.length + '|' + Object.keys(x.gold || {}).sort().join(','); }).join('\n')).toString(36);
  return { cases: cases, fp: fp, info: info };
}
