/**
 * Karten: je Ticket eine Kurzfassung des Anliegens, ohne Vorlage und Textbausteine.
 *
 * Innerhalb eines Projekts sehen sich die Tickets sehr ähnlich (gleiche Vorlage, gleiches Vokabular); die Suche über
 * die Abschnitte trennt sie deshalb schlecht. Die Karte hält nur fest, was das Ticket will: ein Satz, Gegenstand,
 * Ort in der Anwendung und Stichwörter auf Deutsch und Englisch; ab Aufbau 2 auch Prozess, gewünschte Änderung, Ist und Soll,
 * Nutzen, Anlass, Bedingungen, Geltungsbereich und Systeme (Felder leer, wenn das Ticket nichts dazu sagt). Gemini schreibt sie einmalig aus der vorhandenen
 * Beschreibung (kartenErzeugen), sie liegen in reqalign-cards.json im Speicher-Ordner. Jira wird nicht gefragt.
 *
 * Zwei Suchwege nutzen die Karten:
 *   cardSearch_     Vektorsuche über die Karten (je Ticket ein Vektor)
 *   catalogSearch_  Gemini liest den Katalog aller Karten und nennt die passenden Tickets
 * Welcher Weg besser findet, misst wegeVergleichen (Eval.gs).
 */

var CARDS_FILE_ = 'reqalign-cards.json';
var CARDS_BATCH_ = 12;           // so viele Tickets fasst ein Aufruf von Gemini zusammen
var CARDS_TICKET_CHARS_ = 2200;  // so viel Text je Ticket liest Gemini dafür
var CARDS_SECONDS_ = 270;        // danach speichern und aufhören; der nächste Lauf macht weiter
var CATALOG_KEYS_ = 10;          // so viele Tickets nennt Gemini aus dem Katalog höchstens

var CARDS_VERSION_ = 2;          // Aufbau der Karte; ältere Karten bleiben gültig, kartenNeuSchreiben erneuert sie
var CARDS_PROMPT_ = 'Unten stehen Tickets aus einem Projekt. Schreibe zu jedem eine Karte, die nur das fachliche Anliegen festhält. Lass ' +
  'Vorlagen-Überschriften, Textbausteine und Testhinweise weg, behalte aber Bedingungen und Akzeptanzkriterien, die das Anliegen eingrenzen. ' +
  'Erfinde nichts: steht etwas nicht im Ticket, bleibt das Feld leer ("" oder []). Keine Personennamen.\n' +
  '"request": ein Satz auf Englisch, wer was wozu braucht. "object": der fachliche Gegenstand (z. B. Bestellvorschlag). "process": der ' +
  'Geschäftsprozess (z. B. Disposition Filiale). "change": die gewünschte Änderung in wenigen Wörtern. "current": wie es heute ist. ' +
  '"target": wie es danach sein soll. "outcome": der erwartete Nutzen. "trigger": Anlass oder Auslöser. "constraints": Bedingungen und ' +
  'Grenzen (Liste). "scope": Länder, Filialen oder Bereiche, für die es gilt. "systems": betroffene Systeme oder Masken (Liste). ' +
  '"area": Maske, Bericht oder Prozess. "keywords": fünf bis acht Fachbegriffe, jeweils auf Deutsch und Englisch.\n' +
  'Antworte nur mit JSON: {"cards": [{"key": "ABC-1", "request": "…", "object": "…", "process": "…", "change": "…", "current": "…", ' +
  '"target": "…", "outcome": "…", "trigger": "…", "constraints": ["…"], "scope": "…", "systems": ["…"], "area": "…", "keywords": ["…"]}]}\n\nTickets:\n{list}';

var CATALOG_PROMPT_ = 'Unten steht ein Katalog aller Tickets eines Projekts, eine Zeile je Ticket: Schlüssel | Status | Bereich | Anliegen | Stichwörter. ' +
  'Nenne die Tickets, die dasselbe oder ein eng verwandtes Anliegen haben wie die Anfrage, das passendste zuerst, höchstens ' + CATALOG_KEYS_ + '. ' +
  'Passt keines, antworte mit leerer Liste. Nenne nur Schlüssel aus dem Katalog.\n' +
  'Antworte nur mit JSON: {"keys": ["ABC-1"]}\nAnfrage:\n"""{question}"""\nKatalog:\n{list}';

function cardsRead_(store) {
  var f = store.read_(CARDS_FILE_);
  return f && f.cards && typeof f.cards === 'object' ? f : { v: 1, cards: {} };
}

function cardClean_(v, max) { return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max); }

/** Fingerabdruck dessen, was Gemini für die Karte liest: ändert sich der Text, wird die Karte neu geschrieben. */
function cardHash_(d) { return textHash_(d.title + '\n' + String(d.body || '').slice(0, CARDS_TICKET_CHARS_)); }

/** Text einer Karte für Vektor und Katalog. */
function cardText_(title, card) {
  return [title, card.r, card.o, card.p, card.ch, card.cs, card.ts, card.oc, card.tr, (card.cn || []).join('; '), card.sc, (card.sy || []).join(', '),
    card.a, (card.kw || []).join(', ')].filter(function (x) { return x; }).join(' · ');
}

/**
 * Im Editor ausführen: schreibt die Karten für alle Tickets im Speicher, die noch keine haben oder deren Text sich
 * geändert hat. Arbeitet in Paketen, speichert nach jedem Lauf und hört vor dem Zeitlimit auf: so oft ausführen, bis
 * im Protokoll „fertig“ steht. Liest nur aus dem eigenen Speicher, schreibt nur reqalign-cards.json.
 */
function kartenErzeugen() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Die Karten brauchen den Drive-Speicher (STORE_FOLDER_ID) mit abgeglichenen Daten.');
  if (!c.llm.available) throw new ConfigError('Die Karten schreibt Gemini (VERTEX_PROJECT_ID fehlt).');
  measureNoLimit_(c); // Arbeit im Editor: zählt nicht gegen das KI-Tageslimit je Person
  var started = Date.now(), built = c.corpus.build_(), file = cardsRead_(c.store);
  var docs = built.docs.filter(function (d) { return d.source === 'jira'; }), have = {}, removed = 0;
  docs.forEach(function (d) { have[d.id] = true; });
  Object.keys(file.cards).forEach(function (k) { if (!have[k]) { delete file.cards[k]; removed += 1; } });
  var open = function () { return docs.filter(function (d) { var card = file.cards[d.id]; return !card || card.h !== cardHash_(d); }); };
  var todo = open(), embedder = storeSyncEmbedder_(c), made = 0, failed = 0, stopped = '';
  try {
    for (var i = 0; i < todo.length; i += CARDS_BATCH_) {
      if (Date.now() > (QUAL_DEADLINE_ ? QUAL_DEADLINE_ - 60000 : started + CARDS_SECONDS_ * 1000)) { stopped = 'Zeit'; break; } // Platz für den letzten Aufruf
      var batch = todo.slice(i, i + CARDS_BATCH_);
      var list = batch.map(function (d) { return '### ' + d.id + ': ' + d.title + '\n' + String(d.body || '').slice(0, CARDS_TICKET_CHARS_); }).join('\n\n');
      var fresh = [];
      try {
        var data = JSON.parse(c.llm.generate(fill_(CARDS_PROMPT_, { list: redact(list) }), true, { fast: true }));
        var byKey = {};
        ((data && data.cards) || []).forEach(function (x) { if (x && x.key) byKey[String(x.key).trim()] = x; });
        batch.forEach(function (d) {
          var x = byKey[d.id];
          if (!x) { failed += 1; return; } // keine Antwort zu diesem Ticket: der nächste Lauf fragt noch einmal
          // Ein leeres Anliegen ist auch eine Antwort (Ticket ohne Inhalt): die Karte bleibt leer und wird nicht wieder gefragt.
          var kw = (Array.isArray(x.keywords) ? x.keywords : []).map(function (k) { return cardClean_(k, 40); }).filter(String).slice(0, 16);
          var list = function (v, n) { return (Array.isArray(v) ? v : []).map(function (k) { return cardClean_(k, 120); }).filter(String).slice(0, n); };
          fresh.push({ id: d.id, title: d.title, card: { h: cardHash_(d), cv: CARDS_VERSION_, r: cardClean_(x.request, 300), o: cardClean_(x.object, 80),
            p: cardClean_(x.process, 80), ch: cardClean_(x.change, 160), cs: cardClean_(x.current, 200), ts: cardClean_(x.target, 200),
            oc: cardClean_(x.outcome, 160), tr: cardClean_(x.trigger, 120), cn: list(x.constraints, 6), sc: cardClean_(x.scope, 120),
            sy: list(x.systems, 6), a: cardClean_(x.area, 80), kw: kw, vec: null } });
        });
      } catch (exc) {
        if (!(exc instanceof LlmUnavailable || exc instanceof SyntaxError || exc instanceof TypeError)) throw exc;
        failed += batch.length;
        if (exc instanceof LlmUnavailable) { stopped = exc.message; break; } // Tageslimit oder Gemini nicht erreichbar: nicht weiter probieren
      }
      var filled = fresh.filter(function (f) { return f.card.r; });
      if (filled.length && embedder) {
        try {
          var vecs = embedder.embed(filled.map(function (f) { return cardText_(f.title, f.card); }));
          filled.forEach(function (f, n) { f.card.vec = packVector_(vecs[n]); f.card.ev = embedder.version(); });
        } catch (exc2) {
          if (!(exc2 instanceof LlmUnavailable)) throw exc2;
          stopped = 'Einbetten nicht möglich (' + exc2.message + ')';
          fresh = [];
        }
      }
      fresh.forEach(function (f) { file.cards[f.id] = f.card; made += 1; });
      if (stopped) break;
    }
  } finally {
    // Auch wenn der Lauf mittendrin scheitert: was Gemini schon geschrieben hat, bleibt erhalten.
    if (made || removed) { c.store.write_(CARDS_FILE_, file); c.store.save(); }
  }
  var left = open().length, keys = Object.keys(file.cards).filter(function (k) { return file.cards[k].r; }), empty = Object.keys(file.cards).length - keys.length;
  var text = 'Karten: ' + made + ' neu, ' + keys.length + ' von ' + docs.length + ' Tickets haben eine Karte' + (empty ? ', ' + empty + ' Tickets ohne erkennbares Anliegen' : '') +
    (failed ? ', ' + failed + ' ohne brauchbare Antwort' : '') + '. ' +
    (left > 0 ? 'Noch nicht fertig, ' + left + ' offen' + (stopped && stopped !== 'Zeit' ? ' (' + stopped + ')' : '') + ': bitte kartenErzeugen noch einmal ausführen.' : 'Fertig. Als Nächstes indexAktualisieren (IndexBuild.gs) ausführen, dann messenNeu und messungVergleichen (Measure.gs).');
  var sample = keys.slice(-3).map(function (k) { var x = file.cards[k]; return '  ' + k + ': ' + x.r + ' [' + (x.kw || []).slice(0, 6).join(', ') + ']'; });
  Logger.log(text + (sample.length ? '\nBeispiele:\n' + sample.join('\n') : ''));
  return { made: made, total: keys.length, empty: empty, tickets: docs.length, failed: failed, done: left <= 0, stopped: stopped && stopped !== 'Zeit' ? stopped : '' };
}

/**
 * Im Editor ausführen, wenn alle Karten im neuen Aufbau (CARDS_VERSION_) geschrieben werden sollen: markiert ältere
 * Karten als offen; danach kartenErzeugen so oft ausführen, bis „fertig“ im Protokoll steht. Ändert nur reqalign-cards.json.
 */
function kartenNeuSchreiben() {
  var c = buildContainer();
  if (!c.store) throw new ConfigError('Die Karten brauchen den Drive-Speicher (STORE_FOLDER_ID).');
  var file = cardsRead_(c.store), n = 0;
  Object.keys(file.cards).forEach(function (k) { if ((file.cards[k].cv || 1) < CARDS_VERSION_) { file.cards[k].h = ''; n += 1; } });
  if (n) { c.store.write_(CARDS_FILE_, file); c.store.save(); }
  Logger.log(n + ' Karten werden beim nächsten kartenErzeugen neu geschrieben.');
  return { marked: n };
}

/** Karten mit Titel, Status und Bereich aus dem Speicher, je Ticket eine Zeile. Vektoren passend zum Embedder der Suche. */
function cardsIndex_(c) {
  if (c.cardsIndex) return c.cardsIndex;
  var built = c.corpus.build_(), file = cardsRead_(c.store), rows = [];
  built.docs.forEach(function (d) {
    var card = d.source === 'jira' ? file.cards[d.id] : null;
    if (!card || !card.r) return; // leere Karte: Ticket ohne erkennbares Anliegen
    // Nur Vektoren derselben Embedding-Version passen zur Anfrage (Länge und Modell); ältere werden neu gerechnet
    var fits = card.vec && card.ev === c.embedder.version();
    rows.push({ id: d.id, title: d.title, status: d.status || '', stream: d.stream || '', card: card, text: cardText_(d.title, card), vec: fits ? unpackVector_(card.vec) : null });
  });
  var todo = rows.filter(function (r) { return !r.vec; });
  if (todo.length) {
    var vecs = c.embedder.embed(todo.map(function (r) { return r.text; }), EMB_TASK_DOC_);
    todo.forEach(function (r, i) { r.vec = vecs[i]; });
  }
  c.cardsIndex = { rows: rows, jira: built.docs.filter(function (d) { return d.source === 'jira'; }).length };
  return c.cardsIndex;
}

/** Vektorsuche über die Karten. Liefert Ticket-Schlüssel, das ähnlichste zuerst. opts.exclude: Schlüssel, die nicht zählen. */
function cardSearch_(c, text, opts) {
  var idx = cardsIndex_(c), skip = {};
  ((opts && opts.exclude) || []).forEach(function (k) { skip[k] = true; });
  if (!idx.rows.length) return [];
  var q = c.embedder.embed([ragFlag_(c, 'schwaerzen') ? redact(String(text || '')) : String(text || '')], EMB_TASK_QUERY_)[0]; // Schalter schwaerzen
  var scored = idx.rows.filter(function (r) { return r.vec && !skip[r.id]; }).map(function (r) { return { id: r.id, score: dot(q, r.vec) }; });
  return sortBy(scored, function (r) { return [-r.score, r.id]; }).slice(0, (opts && opts.limit) || RAG_POOL_).map(function (r) { return r.id; });
}

/**
 * Gemini liest den Katalog aller Karten und nennt die passenden Tickets. Liefert {keys, chars}; nur Schlüssel, die
 * es im Katalog gibt.
 */
function catalogSearch_(c, text, opts) {
  var idx = cardsIndex_(c), skip = {}, known = {};
  ((opts && opts.exclude) || []).forEach(function (k) { skip[k] = true; });
  var rows = idx.rows.filter(function (r) { return !skip[r.id]; });
  if (!rows.length) return { keys: [], chars: 0 };
  var list = rows.map(function (r) {
    known[r.id] = true;
    return r.id + ' | ' + r.status + ' | ' + r.stream + ' | ' + r.card.r + ' | ' + (r.card.kw || []).slice(0, 8).join(', ');
  }).join('\n');
  var prompt = fill_(CATALOG_PROMPT_, { question: redact(String(text || '')).slice(0, 2000), list: redact(list) });
  var data = JSON.parse(c.llm.generate(prompt, true, { fast: true }));
  var seen = {}, keys = [];
  ((data && data.keys) || []).forEach(function (k) { k = String(k).trim(); if (known[k] && !seen[k]) { seen[k] = true; keys.push(k); } });
  return { keys: keys.slice(0, CATALOG_KEYS_), chars: prompt.length };
}
