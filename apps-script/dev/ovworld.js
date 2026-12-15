// Schwere synthetische Testwelt für den Nachtlauf (Ov.gs): viele fast gleiche Tickets, die sich nur in Land oder Richtung
// unterscheiden, lange Vorlagen-Tickets, Duplikat-Paare, deutsche und englische Texte, Laien-Wünsche mit Alltagswörtern
// und Wünsche aus zwei Teilen. Dazu Nachbildungen von Vertex (Einbettung, Ranking API, Gemini), deterministisch.
//
// Die Nachbildungen sind absichtlich verschieden stark: die Einbettung kennt nur Wortanfänge (keine Synonyme), die
// Ranking API und Gemini kennen die Begriffe hinter den Alltagswörtern. Ergebnisse hier sind keine Qualitätsaussage.
'use strict';
const { createRuntime } = require('./runtime');

const PORTAL = 'https://api.example.test/confluence/v1';

// Begriffe: Fachwort im Ticket (DE/EN), Alltagswörter im Wunsch. Die Einbettung sieht nur die Wörter.
const OBJECTS = [
  { id: 'bv', de: 'Bestellvorschlag', en: 'order proposal', lay: ['die Liste, was wir nachbestellen sollen', 'unsere Nachbestell-Liste', 'what we should reorder'], stream: 'Disposition' },
  { id: 'lg', de: 'Leergutrücknahme', en: 'empties return', lay: ['das Zurücknehmen von Pfandflaschen', 'Pfandflaschen am Automaten', 'bottle deposit returns'], stream: 'Logistik' },
  { id: 'iv', de: 'Inventur', en: 'stocktaking', lay: ['das Zählen der Ware im Markt', 'das jährliche Durchzählen', 'counting all goods'], stream: 'Filiale' },
  { id: 'pa', de: 'Preisauszeichnung', en: 'price labelling', lay: ['die Preisschilder am Regal', 'Schilder mit Preisen', 'shelf price tags'], stream: 'Filiale' },
  { id: 'we', de: 'Wareneingang', en: 'goods receipt', lay: ['wenn der Lkw mit Ware ankommt', 'die Annahme der Lieferung', 'when the delivery truck arrives'], stream: 'Logistik' },
  { id: 'mh', de: 'Mindesthaltbarkeit', en: 'best-before date', lay: ['Ware, die bald abläuft', 'das Ablaufdatum auf Joghurt', 'food that expires soon'], stream: 'Filiale' },
  { id: 'ak', de: 'Aktionsware', en: 'promotional goods', lay: ['Sonderangebote aus dem Prospekt', 'Angebote der Woche', 'weekly special offers'], stream: 'Disposition' },
  { id: 'rt', de: 'Retourenabwicklung', en: 'returns handling', lay: ['Ware, die wir zurückschicken', 'kaputte Sachen an das Lager zurück', 'sending damaged items back'], stream: 'Logistik' },
  { id: 'ka', de: 'Kassenabschluss', en: 'till closing', lay: ['das Abrechnen der Kasse am Abend', 'Geld zählen nach Ladenschluss', 'cashing up at night'], stream: 'Kasse' },
  { id: 'pe', de: 'Personaleinsatzplanung', en: 'staff scheduling', lay: ['der Plan, wer wann arbeitet', 'Schichten der Kollegen', 'who works which shift'], stream: 'Filiale' },
  { id: 'kk', de: 'Kühlkette', en: 'cold chain', lay: ['die Temperatur in den Kühltruhen', 'zu warme Kühlware', 'fridge temperature'], stream: 'Logistik' },
  { id: 'la', de: 'Lieferavis', en: 'delivery notice', lay: ['die Nachricht, wann die Lieferung kommt', 'Bescheid vor der Lieferung', 'heads-up before delivery'], stream: 'Logistik' },
];
const CHANGES = [
  { id: 'ft', de: 'Feiertage berücksichtigen', en: 'consider public holidays', lay: ['an Feiertagen', 'wenn Feiertag ist', 'on bank holidays'] },
  { id: 'ex', de: 'Export als CSV-Datei', en: 'export as CSV file', lay: ['das in Excel haben', 'als Tabelle herunterladen', 'get it into a spreadsheet'] },
  { id: 'wa', de: 'Warnung bei Abweichung', en: 'warning on deviation', lay: ['Bescheid, wenn etwas nicht stimmt', 'ein Hinweis bei Fehlern', 'an alert when numbers are off'] },
  { id: 'af', de: 'automatische Freigabe', en: 'automatic approval', lay: ['ohne dass jemand bestätigen muss', 'von selbst durchgehen', 'without anyone clicking ok'] },
  { id: 'hs', de: 'Anzeige im Handscanner', en: 'display on handheld scanner', lay: ['auf dem Gerät in der Hand sehen', 'direkt am Scanner', 'on the scanning device'] },
];
const COUNTRIES = [
  { id: 'AT', de: 'Österreich', lay: 'in Österreich' }, { id: 'CH', de: 'Schweiz', lay: 'bei uns in der Schweiz' },
  { id: 'NL', de: 'Niederlande', lay: 'in den Niederlanden' }, { id: 'PL', de: 'Polen', lay: 'in Polen' },
];
// Textbaustein der Vorlage: in jedem Ticket gleich, lang, ohne fachlichen Inhalt.
const BOILER = 'h3. 5. Hinweise zur Vorlage\nBitte füllen Sie alle Felder dieser Vorlage vollständig aus. Pflichtfelder sind Ausgangslage, Ziel, ' +
  'Mehrwert und Akzeptanzkriterien. Der Antrag wird im wöchentlichen Gremium besprochen und nach Prüfung durch die Fachbereiche ' +
  'priorisiert. Rückfragen bitte über das Funktionspostfach. Anhänge nur im freigegebenen Format. Die Umsetzung erfolgt nach ' +
  'Freigabe durch das Steering Committee in einem der nächsten Releases.\nh3. 6. Freigabe\nFreigabe durch Fachbereich: offen. ' +
  'Freigabe durch IT: offen. Datenschutz geprüft: offen.';

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

/** Tickets, Seiten und Laien-Wünsche. n Tickets (Standard 150). */
function makeData(n) {
  n = n || 150;
  const r = rng(42), tickets = [], combos = [];
  OBJECTS.forEach((o) => CHANGES.forEach((c) => COUNTRIES.forEach((k) => combos.push({ o, c, k }))));
  // feste Mischung: fast gleiche Tickets (gleiches Objekt und Änderung, anderes Land) bleiben häufig
  combos.sort(() => r() - 0.5);
  for (let i = 0; i < n; i++) {
    const { o, c, k } = combos[i % combos.length], en = r() < 0.25, key = 'ADF-' + (100 + i), up = r() < 0.5;
    const title = en ? `${o.en}: ${c.en} (${k.id})` : `${o.de}: ${c.de} für ${k.de}`;
    const goal = en ? `The ${o.en} in ${k.de} shall ${c.en}${up ? ' for all stores' : ' only for pilot stores'}.`
      : `Der ${o.de} in ${k.de} soll ${c.de}${up ? ', für alle Filialen' : ', nur für Pilotfilialen'}.`;
    const body = `h3. 1. Ausgangslage\n${en ? 'Today the ' + o.en + ' ignores this.' : 'Heute fehlt beim ' + o.de + ' diese Funktion.'}\n` +
      `h3. 2. Ziel\n${goal}\nh3. 3. Mehrwert\n${en ? 'Less manual work in ' + k.de + '.' : 'Weniger Handarbeit in ' + k.de + '.'}\n` +
      `h3. 4. Akzeptanzkriterien\n# ${c.de} ist umgesetzt\n# gilt für ${k.de}\n` + BOILER;
    tickets.push({ key, summary: title, description: body, stream: o.stream, o: o.id, c: c.id, k: k.id, links: [] });
  }
  // Zwillinge: jedes sechste Ticket bekommt ein später angelegtes Duplikat in anderen Worten (oft Englisch)
  const base = tickets.length;
  for (let i = 0; i < base; i += 6) {
    const t = tickets[i], o = OBJECTS.find((x) => x.id === t.o), c = CHANGES.find((x) => x.id === t.c), k = COUNTRIES.find((x) => x.id === t.k);
    const key = 'ADF-' + (100 + tickets.length);
    const body = `h3. 1. Ausgangslage\nIn ${k.de} gibt es beim Thema ${o.en} noch keine Lösung.\nh3. 2. Ziel\nPlease ${c.en} for the ${o.en} in ${k.de}.\n` +
      `h3. 3. Mehrwert\nFachseite spart Zeit.\n` + BOILER;
    tickets.push({ key, summary: `${o.en} – ${c.en} – ${k.de}`, description: body, stream: o.stream, o: o.id, c: c.id, k: k.id, links: [] });
  }
  // Duplikate: gleiches Objekt, Änderung und Land (das neuere verweist auf das ältere), dazu „relates“ bei gleichem Objekt
  const byCombo = {};
  tickets.forEach((t) => { const id = t.o + t.c + t.k; (byCombo[id] = byCombo[id] || []).push(t); });
  Object.keys(byCombo).forEach((id) => { const g = byCombo[id]; for (let j = 1; j < g.length; j++) { g[j].links.push({ type: 'Duplicate', key: g[0].key }); g[0].links.push({ type: 'Duplicate', key: g[j].key, in: true }); } }); // Jira zeigt den Link auf beiden Seiten
  tickets.forEach((t, i) => { if (i % 9 === 4) { const other = tickets.find((x) => x.o === t.o && x.c !== t.c && x.key !== t.key); if (other) t.links.push({ type: 'Relates', key: other.key }); } });
  // Wünsche: Alltagswörter statt Fachwörter, mal Englisch, mal mit einem zweiten, fremden Anliegen
  const wishes = [];
  tickets.forEach((t, i) => {
    if (i % 5 === 3) return; // nicht jedes Ticket hat einen Wunsch
    const o = OBJECTS.find((x) => x.id === t.o), c = CHANGES.find((x) => x.id === t.c), k = COUNTRIES.find((x) => x.id === t.k);
    const pick = (a) => a[Math.floor(r() * a.length)];
    let q;
    // oft ohne Land: dann sind die Varianten der anderen Länder gleich gut, das Ziel ist nur eines davon
    const where = r() < 0.4 ? '' : ' ' + k.lay;
    if (r() < 0.2) q = `We need ${pick(o.lay.slice(2))} ${pick(c.lay.slice(2))} for our stores${where}.`;
    else q = `Wir hätten gern für ${pick(o.lay.slice(0, 2))} etwas, ${pick(c.lay.slice(0, 2))}${where ? ', das betrifft uns' + where : ''}.`;
    if (i % 4 === 1) { const o2 = OBJECTS[(OBJECTS.indexOf(o) + 5) % OBJECTS.length]; q += ` Und außerdem nervt uns ${o2.lay[0]}.`; }
    wishes.push({ id: 'W3-' + t.key.toLowerCase(), from: t.key, query: q, made: 'gemini', ov: 0.1 });
  });
  const pages = [{ id: '9001', title: 'Leitfaden Disposition', html: '<h1>Disposition</h1><p>Der Bestellvorschlag wird täglich berechnet.</p>', ancestors: [], labels: [] },
    { id: '9002', title: 'Handbuch Logistik', html: '<h1>Logistik</h1><p>Wareneingang und Leergutrücknahme im Lager.</p>', ancestors: [], labels: [] }];
  return { tickets, pages, wishes };
}

// ---------- Begriffe erkennen (Ranking API und Gemini „verstehen“ Alltagswörter) ----------

const low = (t) => String(t || '').toLowerCase();
/** Begriffe im Text. partial: kennt die zweite Alltagsformulierung nicht (so „versteht“ die Ranking API weniger als Gemini). */
function concepts(text, partial) {
  const t = low(text), out = new Set(), lay = (a) => (partial ? [a[0], a[2]] : a);
  OBJECTS.forEach((o) => { if ([o.de, o.en].concat(lay(o.lay)).some((w) => t.includes(low(w)))) out.add('o:' + o.id); });
  CHANGES.forEach((c) => { if ([c.de, c.en].concat(lay(c.lay)).some((w) => t.includes(low(w)))) out.add('c:' + c.id); });
  COUNTRIES.forEach((k) => { if (t.includes(low(k.de)) || new RegExp('\\(' + k.id + '\\)').test(text)) out.add('k:' + k.id); });
  return out;
}
const conceptWords = (set) => Array.from(set).map((x) => {
  const [kind, id] = x.split(':');
  if (kind === 'o') return OBJECTS.find((o) => o.id === id).de;
  if (kind === 'c') return CHANGES.find((c) => c.id === id).de;
  return COUNTRIES.find((k) => k.id === id).de;
});
function hash(s) { let h = 2166136261; for (const ch of String(s)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0; return h; }

/** Einbettung: Wortanfänge (6 Zeichen) in 64 Fächer, Länge 1. Kennt keine Synonyme. */
function embed(text) {
  const v = new Array(64).fill(0);
  low(text).split(/[^a-zäöüß0-9]+/).filter((w) => w.length > 2).forEach((w) => { v[hash(w.slice(0, 6)) % 64] += 1; });
  const len = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / len);
}
/** Ranking: Objekt 0,5, Änderung 0,3, Land 0,2 (Begriffe, nicht Wörter), dazu ein kleiner fester Anteil je Id. */
function rankScore(query, rec) {
  const q = concepts(query, true), d = concepts(rec.title + '\n' + rec.content);
  let s = 0;
  q.forEach((x) => { if (d.has(x)) s += x[0] === 'o' ? 0.5 : x[0] === 'c' ? 0.3 : 0.2; });
  return Math.min(1, s) * 0.95 + (hash(rec.id + query) % 1000) / 1e6;
}

/** Wie rankScore, aber mit allen Alltagswörtern der Anfrage (ein „besseres“ Modell). */
function fullScore(query, rec) {
  const q = concepts(query), d = concepts(rec.title + '\n' + rec.content);
  let s = 0;
  q.forEach((x) => { if (d.has(x)) s += x[0] === 'o' ? 0.5 : x[0] === 'c' ? 0.3 : 0.2; });
  return Math.min(1, s) * 0.95 + (hash(rec.id + query) % 1000) / 1e6;
}
const modelOf = (url) => (/models\/([^:/]+):generateContent/.exec(url) || [])[1] || '';

const between = (prompt) => { const m = /<<<(\S+)\n([\s\S]*)\n\1>>>/.exec(prompt); return m ? m[2] : ''; };

/** Gemini: Antworten je Aufgabe (erkannt am Wortlaut der Aufforderung). Liefert das JSON-Objekt oder einen String. */
function gemini(prompt, model, opts) {
  opts = opts || {};
  if (/Antworte nur mit JSON: \{"ok": true\}/.test(prompt)) return { ok: true };
  if (/Unten stehen Tickets aus einem IT-Projekt/.test(prompt)) {
    const list = between(prompt), out = [];
    list.split(/\n(?=### )/).forEach((block) => {
      const m = /^### (\S+): (.*)\n([\s\S]*)$/.exec(block.trim());
      if (!m) return;
      const words = conceptWords(concepts(m[2] + '\n' + m[3]));
      const goal = (/h3\. 2\. Ziel\n(.*)/.exec(m[3]) || [])[1] || m[2];
      const o = OBJECTS.find((x) => concepts(m[2]).has('o:' + x.id)), c = CHANGES.find((x) => concepts(m[2]).has('c:' + x.id));
      const fr = o && c ? [o.lay[0] + ' ' + c.lay[0], o.lay[1] + ' ' + c.lay[1], o.lay[2] + ' ' + c.lay[2]] : [m[2]];
      out.push({ key: m[1], karte: { request: 'Need: ' + words.join(', '), object: o ? o.de : '', keywords: words },
        absicht: 'Die Fachseite will ' + words.join(' und ') + '.', fragen: fr.map((t) => ({ text: t, beleg: goal.slice(0, 60) })) });
    });
    return { tickets: out };
  }
  if (/Unten steht ein Wunsch an ein IT-Projekt/.test(prompt)) {
    const words = conceptWords(concepts(between(prompt)));
    return words.length ? { request: 'Need: ' + words.join(', '), object: words[0], keywords: words } : { request: '' };
  }
  if (/fachlichen? Teilanforderungen \(höchstens/.test(prompt)) {
    // wie Gemini: eine angehängte, fremde Anforderung (Gegenprobe, EVAL_MUTATIONS_) ist ein eigener Teil
    return { items: between(prompt).split(/\s*Und außerdem\s*|(?<=\.)\s+(?=Zusätzlich |Außerdem )/).filter(Boolean).map((t) => ({ text: t })) };
  }
  if (/Du bewertest Suchtreffer/.test(prompt) && opts.v1Noise) { // schwacher alter Reranker: Bewertung fast zufällig
    const scores = {};
    between(prompt).split('\n').forEach((l) => { const m = /^\[(\d+)\] ([\s\S]*)$/.exec(l); if (m) scores[m[1]] = hash(m[2]) % 100; });
    return { scores };
  }
  if (/Du bewertest Suchtreffer/.test(prompt)) { // Gemini als Reranker: kennt alle Alltagswörter (anders als die Ranking API)
    const q = (/Anfrage:\n"""([\s\S]*?)"""/.exec(prompt) || [])[1] || '', scores = {};
    between(prompt).split('\n').forEach((l) => { const m = /^\[(\d+)\] ([\s\S]*)$/.exec(l); if (m) scores[m[1]] = Math.round(100 * rankScore(q, { id: m[1], title: '', content: m[2] })); });
    return { scores };
  }
  // Neuer Reranker (OvRank.gs): 3.8 kennt alle Alltagswörter, die anderen nur die Hälfte (wie der alte)
  if (/Du prüfst für einen neuen fachlichen Wunsch/.test(prompt)) {
    const q = (/Wunsch:\n"""([\s\S]*?)"""/.exec(prompt) || [])[1] || '', scores = {};
    const f = /3\.8/.test(model || '') ? fullScore : rankScore;
    between(prompt).split('\n').forEach((l) => { const m = /^\[(\d+)\] ([\s\S]*)$/.exec(l); if (m) scores[m[1]] = Math.round(100 * f(q, { id: m[1], title: '', content: m[2] })); });
    return { scores };
  }
  if (/Du ordnest Suchtreffer/.test(prompt)) {
    const q = (/Wunsch:\n"""([\s\S]*?)"""/.exec(prompt) || [])[1] || '', sc = [];
    between(prompt).split('\n').forEach((l) => { const m = /^\[(\d+)\] ([\s\S]*)$/.exec(l); if (m) sc.push([+m[1], fullScore(q, { id: m[1], title: '', content: m[2] })]); });
    return { order: sc.sort((a, b) => b[1] - a[1]).map((x) => x[0]) };
  }
  if (/Prüfe für jede Teilanforderung eines Wunsches/.test(prompt)) { // Urteil v2: sieht das ganze Ticket, zitiert wörtlich daraus
    const parts = between(prompt).split('\n\nTeilanforderungen:\n'), cands = {}, items = [];
    const wish = (between(prompt).split('\n\nKandidaten:\n')[0] || '').replace(/^Wunsch:\n/, '');
    (parts[0].split('Kandidaten:\n')[1] || '').split(/\n\n(?=\[\d+\] )/).forEach((b) => { const m = /^\[(\d+)\] [^\n]*\n([\s\S]*)$/.exec(b); if (m) cands[m[1]] = m[2]; });
    (parts[1] || '').split(/\n\n(?=Teilanforderung \d+: )/).forEach((b) => {
      const m = /^Teilanforderung (\d+): ([^\n]*)[\s\S]*\nKandidaten: ([\d, ]*)/.exec(b);
      if (!m) return;
      const want = [...concepts(m[2])];
      const land = (set) => [...set].filter((x) => x[0] === 'k').sort().join(); // Geltungsbereich wie im Prompt: Land des Kandidaten = Land des Wunsches
      const best = m[3].split(/,\s*/).filter(Boolean).find((no) => { const have = concepts(cands[no] || ''); return want.length && want.every((x) => have.has(x)) && land(have) === land(concepts(wish)); });
      items.push(best ? { part: +m[1], verdict: 'identisch', source: +best, quote: cands[best].replace(/\s+/g, ' ').trim().slice(0, 40), same: ['object'] }
        : { part: +m[1], verdict: 'kein_treffer' });
    });
    // wie Gemini: eine angehängte Anforderung des Wunsches, die keine Teilanforderung ist, steht in missing
    // … und die kein Kandidat enthält, der eine Teilanforderung identisch abdeckt
    const covering = items.filter((x) => x.verdict === 'identisch').map((x) => concepts(cands[x.source] || ''));
    const inCover = (x) => { const c = [...concepts(x)]; return c.length && covering.some((h) => c.every((y) => h.has(y))); };
    const partsText = parts[1] || '', missing = wish.split(/(?<=\.)\s+/).filter((x) => /^(Zusätzlich|Außerdem) /.test(x) && partsText.indexOf(x.slice(0, 30)) < 0 && !inCover(x));
    return { items, missing };
  }
  if (/Prüfe für jede Teilanforderung/.test(prompt)) return { items: [{ part: 1, verdict: 'kein_treffer' }] };
  if (/Prüfe unabhängig, ob ein vorhandenes Ticket einen Wunsch vollständig abdeckt/.test(prompt)) { // zweite Prüfung (Gegenbeispiel), gleiche Sicht wie die Ganzprüfung
    const a = gemini(prompt.replace('Prüfe unabhängig, ob ein vorhandenes Ticket einen Wunsch vollständig abdeckt', 'Prüfe, ob ein vorhandenes Ticket einen Wunsch schon enthält'));
    return { same_context: a.same_context, same_function: a.same_context && a.parts.some((x) => x.verdict === 'identisch'), counterexample: '',
      uncovered_requirements: a.extra, contradictions: [], fully_covered: a.duplicate };
  }
  if (/Prüfe, ob ein vorhandenes Ticket einen Wunsch schon enthält/.test(prompt)) { // Ganzprüfung je Ticket
    const b = between(prompt), wish = (/Wunsch:\n([\s\S]*?)\n\nHauptgegenstand/.exec(b) || [])[1] || '', ticket = (/\nTicket [^\n]*:\n([\s\S]*)$/.exec(b) || [])[1] || '';
    const list = ((/Teilanforderungen:\n([\s\S]*?)\n\nTicket /.exec(b) || [])[1] || '').split('\n').filter(Boolean);
    const head = (/\nTicket ([^\n]*):\n/.exec(b) || [])[1] || '';
    // Stellen nummeriert („[n] Text“ je Zeile): wie Gemini antwortet das Modell mit Nummern
    const lines = ticket.split('\n').map((x) => { const m = /^\[(\d+)\] ([\s\S]*)$/.exec(x); return m ? [+m[1], m[2]] : null; }).filter(Boolean);
    const plain = lines.length ? lines.map((x) => x[1]).join(' ') : ticket;
    const have = concepts(head + ' ' + plain), sents = plain.replace(/\s+/g, ' ').split(/(?<=\.)\s+/);
    // wie ein sorgfältiges Modell: jeder Teil braucht alle seine Begriffe im Ticket; der Beleg ist der Satz mit den meisten davon
    const parts = list.map((line, i) => {
      const want = [...concepts(line.replace(/^\d+\.\s*/, ''))];
      if (!want.length || !want.every((x) => have.has(x))) return { part: i + 1, verdict: 'fehlt', quote: '' };
      if (lines.length) {
        const bl = lines.map((x) => [want.filter((y) => concepts(x[1]).has(y)).length, x[0]]).sort((p, q) => q[0] - p[0])[0];
        return { part: i + 1, verdict: 'identisch', evidence: bl ? [bl[1]] : [] };
      }
      const best = sents.map((x) => [want.filter((y) => concepts(x).has(y)).length, x]).sort((p, q) => q[0] - p[0])[0];
      return { part: i + 1, verdict: 'identisch', quote: best ? best[1].slice(0, 280) : '' };
    });
    const lands = (set) => [...set].filter((x) => x[0] === 'k').sort().join();
    const all = [...concepts(wish)], extra = all.filter((x) => !have.has(x));
    const ctx = all.some((x) => have.has(x) && x[0] !== 'k');
    return { ticket_context: 't', wish_context: 'w', same_context: ctx, parts: ctx ? parts : [], extra: extra.map(String), duplicate: ctx && !extra.length && parts.every((x) => x.verdict === 'identisch') && lands(have) === lands(concepts(wish)) };
  }
  return {};
}

function issue(t) {
  return { key: t.key, fields: {
    summary: t.summary, description: t.description, status: { name: 'NEW REQUIREMENT' }, reporter: { emailAddress: 'a@example.test' },
    updated: '2026-11-30T10:00:00.000+0100', created: '2026-11-01T10:00:00.000+0100', resolutiondate: null,
    components: [{ name: t.stream }], issuetype: { name: 'Story' },
    issuelinks: t.links.map((l) => ({ type: l.type === 'Duplicate' ? { name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' } : { name: 'Relates', inward: 'relates to', outward: 'relates to' },
      [l.in ? 'inwardIssue' : 'outwardIssue']: { key: l.key } })) } };
}
function page(p) {
  return { id: p.id, title: p.title, restrictions: { read: { restrictions: { user: { results: [] }, group: { results: [] } } } }, body: { storage: { value: p.html } },
    version: { when: '2026-11-30T10:00:00.000+01:00' }, ancestors: [], metadata: { labels: { results: [] } }, _links: { webui: '/pages/' + p.id } };
}

/**
 * Welt für den Nachtlauf. opts.n Tickets; opts.rankMax größtes Paket der Ranking API (Standard 200, wie dokumentiert);
 * w.faults steuert Ausfälle: {rank429: Zahl, rankDown: bool, llmBad: bool, llmDown: bool}.
 */
function ovWorld(opts) {
  opts = opts || {};
  const data = makeData(opts.n), log = { rank: 0, rankRecords: 0, llm: 0, emb: 0, jira: 0, writes: [], prompts: [] }, faults = {};
  const reply = (obj) => ({ code: 200, text: JSON.stringify({ candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] } }],
    usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } }) });
  const fetch = (url, req) => {
    const method = String((req && req.method) || 'get').toLowerCase();
    if (/jira\.example\.test|api\.example\.test/.test(url) && method !== 'get') log.writes.push(url);
    if (url.indexOf('/rest/api/2/search') >= 0) {
      log.jira += 1;
      const start = +((/startAt=(\d+)/.exec(url) || [])[1] || 0);
      return { code: 200, text: JSON.stringify({ total: data.tickets.length, issues: start ? [] : data.tickets.map(issue) }) };
    }
    if (url.startsWith(PORTAL + '/content')) {
      const start = +((/start=(\d+)/.exec(url) || [])[1] || 0);
      return { code: 200, text: JSON.stringify({ results: start ? [] : data.pages.map(page), _links: {} }) };
    }
    if (url.startsWith('https://discoveryengine.googleapis.com/')) {
      const body = JSON.parse(req.payload);
      if (faults.rankDown) return { code: 403, text: '{"error":{"status":"PERMISSION_DENIED"}}' }; // wie im Projekt ohne Discovery Engine
      if (faults.rank429 > 0) { faults.rank429 -= 1; return { code: 429, text: '{"error":{"status":"RESOURCE_EXHAUSTED"}}' }; }
      if (body.records.length > (opts.rankMax || 200)) return { code: 400, text: '{"error":{"message":"too many records"}}' };
      log.rank += 1; log.rankRecords += body.records.length;
      return { code: 200, text: JSON.stringify({ records: body.records.map((x) => ({ id: x.id, score: rankScore(body.query, x) })) }) };
    }
    if (/:predict$/.test(url)) {
      log.emb += 1;
      return { code: 200, text: JSON.stringify({ predictions: JSON.parse(req.payload).instances.map((x) => ({ embeddings: { values: embed(x.content) } })) }) };
    }
    if (/:generateContent$/.test(url)) {
      log.llm += 1;
      if (faults.llmDown) return { code: 503, text: '{}' };
      if (faults.modelDown && modelOf(url) === faults.modelDown) return { code: 404, text: '{"error":{"status":"NOT_FOUND"}}' };
      const prompt = JSON.parse(req.payload).contents[0].parts[0].text;
      log.prompts.push(prompt);
      (log.models = log.models || {})[modelOf(url)] = (log.models[modelOf(url)] || 0) + 1;
      if (faults.llmBad && !/\{"ok": true\}/.test(prompt)) return reply('das ist kein JSON');
      return reply(gemini(prompt, modelOf(url), { v1Noise: faults.v1Noise }));
    }
    return { code: 404, text: '{}' };
  };
  const drive = { 'ov-ordner-0001': [] };
  const props = Object.assign({
    DATA_SOURCE: 'live', JIRA_URL: 'https://jira.example.test', JIRA_PAT: 'pat-j', JIRA_JQL: 'project = ADF ORDER BY updated DESC', JIRA_ADFCR_JQL: '',
    CONFLUENCE_URL: 'https://wiki.example.test', CONFLUENCE_PAT: 'pat-c', CONFLUENCE_SPACES: 'KB', CONFLUENCE_API_BASE: PORTAL,
    CONFLUENCE_API_KEY_HEADER: 'x-apikey', CONFLUENCE_API_KEY: 'k', STORE_FOLDER_ID: 'ov-ordner-0001', USER_ROLES: '{"a@example.test": "Admin"}',
    VERTEX_PROJECT_ID: 'mein-projekt-123', VERTEX_LOCATION: 'europe-west3',
  }, opts.props || {});
  const rt = createRuntime({ scriptProperties: props, fetch, email: 'a@example.test', drive });
  rt.abgleichEinrichten();
  if (opts.noIndex) { const i = drive['ov-ordner-0001'].findIndex((f) => f.name === 'reqalign-ix-active.json'); drive['ov-ordner-0001'].splice(i, 1); rt.CacheService.getScriptCache().remove('ix:active'); }
  if (!opts.noWishes) {
    const store = rt.buildContainer().store;
    store.write_('reqalign-gold3.json', { v: 1, cases: data.wishes });
    store.save();
  }
  const files = () => drive['ov-ordner-0001'];
  const file = (name) => { const f = files().find((x) => x.name === name); return f ? JSON.parse(f.text) : null; };
  const state = () => file('reqalign-ov-state.json');
  const triggers = () => rt.__triggers.filter((t) => t.fn === 'overnightWeiter');
  /** Etappen laufen lassen, bis nichts mehr geplant ist oder die Grenze erreicht ist. */
  const drive_ = (max, until) => {
    let runs = 0, st = state();
    while (triggers().length && runs < (max || 400) && !(until && st && until(st))) { st = rt.overnightWeiter(); runs += 1; }
    return { st: state(), runs };
  };
  return { rt, data, log, faults, drive, files, file, state, triggers, run: drive_ };
}

module.exports = { ovWorld, makeData, concepts, embed, rankScore, gemini, OBJECTS, CHANGES, COUNTRIES };
