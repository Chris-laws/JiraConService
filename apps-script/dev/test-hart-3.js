// Härtung 3: (1) der aktivierte Gewinner wird in der App wirklich benutzt (Modell rm, Mischung a, Liste lm);
// (2) Lauf 2 der Auswahl (Plätze 61–100): wann er läuft und wie die Werte verschoben werden;
// (3) kein Gewinn, knapper Gewinn ohne Signifikanz und schlechtere Schutzkennzahl führen nicht zur Aktivierung.
// Fast alles auf Funktionsebene (Zustand st direkt gebaut); genau ein ganzer Lauf (knappe Welt, etwa 30 s).
// Lauf: node dev/run-ov-only.js "" ./test-hart-3
'use strict';
const assert = require('assert');
const { world, rankWorld, BASE, phases } = require('./test-ov');

const LITE = 'gemini-3.5-flash-lite', NEW = 'gemini-3.8-flash', APP = 'gemini-2.5-flash';
const keysN = (n, p) => Array.from({ length: n }, (_, i) => 'jira:' + (p || 'K-') + i);

/**
 * Mitschnitt aller Gemini-Aufrufe der Laufzeit: je Aufruf Modell und Art der Aufforderung. Die Antworten des neuen
 * Rerankers ersetzt er: Einzelwerte steigen mit der Nummer des Treffers (gegen die Fusion, damit die Mischung a sichtbar
 * wirkt), die Liste („Du ordnest Suchtreffer“) kehrt die übergebene Reihenfolge um (damit sie sichtbar anders ordnet).
 */
function spyGemini(rt) {
  const calls = [], U = rt.UrlFetchApp, f1 = U.fetch, fa = U.fetchAll;
  const kind = (p) => (/^Du prüfst für einen neuen fachlichen Wunsch/.test(p) ? 'punkt' : /^Du ordnest Suchtreffer/.test(p) ? 'liste' : 'sonst');
  const wrap = (req, resp) => {
    if (!/:generateContent$/.test(req.url)) return resp;
    const prompt = JSON.parse(req.payload).contents[0].parts[0].text, model = (/models\/([^:/]+):generateContent/.exec(req.url) || [])[1];
    calls.push({ model, kind: kind(prompt) });
    if (kind(prompt) === 'sonst' || resp.getResponseCode() !== 200) return resp;
    const n = (/<<<(\S+)\n[\s\S]*\n\1>>>/.exec(prompt)[0].match(/^\[\d+\]/mg) || []).length, nums = Array.from({ length: n }, (_, i) => i + 1);
    const scores = {};
    nums.forEach((i) => { scores[i] = Math.min(100, 40 + 3 * i); }); // Einzelwerte steigen mit der Nummer: gegen die Fusion
    const ans = kind(prompt) === 'liste' ? { order: nums.reverse() } : { scores };
    const text = JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(ans) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } });
    return { getResponseCode: () => 200, getContentText: () => text, getHeaders: () => ({}) };
  };
  U.fetch = (url, req) => wrap(Object.assign({ url }, req), f1(url, req));
  U.fetchAll = (reqs) => fa(reqs).map((r, i) => wrap(reqs[i], r));
  return calls;
}

/** Datensatz der Auswahl wie ovrLoad_: Ziel t, Fusion top (100 Plätze), Einzelwerte V je Variante, Fusionsplatz fr. */
function rec(id, k, t, top, V, fr) { return { id, k, t, top, V, L: {}, fr }; }

/**
 * Zustand für ovrSelect_ mit vorgegebenen Datensätzen. far: Anzahl Wünsche (von 40), deren Ziel auf Fusionsplatz 61–100
 * liegt. better: die neue Variante (g2@3.8) ordnet besser als die aktive (g1). Nur das Modell der App und 3.8 antworten.
 */
function selWorld(o) {
  const rt = world().rt, keys = keysN(100), recs = [];
  for (let i = 0; i < 40; i++) {
    const far = i < (o.far || 0), pos = far ? 60 + (i % 40) : (i * 7) % 30; // Ziel: Platz 61… (nicht bewertet) oder 1…30
    // Einzelwerte für die ersten 60: g1 lässt die Fusion stehen; g2@3.8 holt das Ziel nach vorn (wenn better)
    const g1 = keys.slice(0, 60).map((_, j) => 100 - j);
    const g2 = keys.slice(0, 60).map((_, j) => (o.better && j === pos ? 200 : 100 - j));
    recs.push(rec('w' + String(i).padStart(2, '0'), 'w', keys[pos], keys, { g1, g2: g1, ['g2@' + NEW]: g2 }, pos + 1));
  }
  rt.ovrLoad_ = () => recs;
  const models = { [APP]: { ok: true }, [LITE]: { ok: false }, [NEW]: { ok: true } };
  const st = { kind: 'rank', id: 'r', phase: 'R_SEL', ref: APP, models, base: BASE, sel: { pass: 1, at: 40 }, cap: { llm: 30000, usd: 65 },
    usage: { usd: o.usd || 0 }, endAt: Date.now() + (o.hours === undefined ? 12 : o.hours) * 3600000, log: [] };
  return { rt, st, recs };
}

/** Vergleich wie qualPaired3_ ihn liefert (nur die Felder, die ovAccept_ liest). */
function cmp(main, guards) {
  return { main, guards: guards || [], low: null, human: null };
}
const guard = (name, bad, a, b, n) => ({ name, bad, a, b, row: { n: n === undefined ? 30 : n } });
const REQ = ['wish10_q', 'stream_wrong'];
const okGuards = () => [guard('wish10_q', false, 0.5, 0.6), guard('stream_wrong', false, 0.1, 0.1)];

module.exports = function (test) {
  // ---------- 1. Gewinner in der App (M29, M30, M31) ----------
  test('Härtung 3: nach Aktivierung sucht die App mit cfg.rm, mischt mit cfg.a und wendet die Liste von cfg.lm an', () => {
    const w = rankWorld(), rt = w.rt;
    const cfg = Object.assign({}, BASE, { rv: 2, rm: LITE, a: 0.6, n: 20, lm: NEW, ln: 8, lb: 1, one: true });
    assert.ok(rt.ovCfgValid_(cfg), 'Einstellung gültig');
    // Aktivierung wie ovActivate_: Datei reqalign-ov-active.json, Zwischenspeicher der App geleert
    const store = rt.buildContainer().store;
    store.write_('reqalign-ov-active.json', { v: 1, cfg, name: rt.ovCfgName_(cfg), at: '2026-12-09T09:00:00Z', run: 'test', prev: null });
    store.save();
    rt.CacheService.getScriptCache().remove('ov:active');
    // Mitschnitt: welche Einstellung die App an den Suchweg gibt und was er liefert (ohne etwas zu ändern)
    const seen = [], retrieve = rt.ovRetrieve_;
    rt.ovRetrieve_ = function (c, text, cf) { const out = retrieve.apply(null, arguments); seen.push({ cfg: cf, out }); return out; };
    const calls = spyGemini(rt);
    const res = JSON.parse(rt.apiRequest('POST', '/abgleich', { text: [w.data.wishes[0].query] })).ctx.result;
    assert.strictEqual(res.search.ov, rt.ovCfgName_(cfg), 'die App sucht mit der aktivierten Einstellung');
    assert.strictEqual(seen.length, 1, 'genau ein Suchweg');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(seen[0].cfg)), cfg);
    // M31: jede Einzelbewertung des neuen Prompts geht an cfg.rm, keine an das Modell der App
    const punkt = calls.filter((x) => x.kind === 'punkt'), liste = calls.filter((x) => x.kind === 'liste');
    assert.ok(punkt.length >= 1, 'Einzelbewertung gesendet');
    assert.deepStrictEqual(Array.from(new Set(punkt.map((x) => x.model))), [LITE], 'Einzelbewertung an cfg.rm: ' + JSON.stringify(punkt));
    assert.deepStrictEqual(liste.map((x) => x.model), [NEW], 'genau eine Liste, an cfg.lm');
    // Erwartete Reihenfolge, unabhängig nachgerechnet aus den Einzelwerten der App:
    // Kopf = erste ln nach Mischung mit a = 0,6; die (umgekehrte) Liste ordnet den Kopf mit lb = 1 allein.
    const out = seen[0].out, passed = out.found.ov.passed, scores = out.found.ov.scores;
    assert.strictEqual(passed.length, 20);
    assert.ok(scores && scores.size >= 10, 'Einzelwerte vorhanden');
    const arr = (x) => Array.from(x);
    const head = arr(rt.ovRankFinal_(passed, scores, 0.6, null, 0, 0).slice(0, 8));
    const list = head.slice().reverse();
    const want = arr(rt.ovRankFinal_(passed, scores, 0.6, list, 8, 1));
    assert.deepStrictEqual(arr(out.res.order.slice(0, 8)), list, 'M29: Kopf folgt der Liste von cfg.lm');
    assert.deepStrictEqual(arr(out.res.order.slice(0, 20)), want, 'M30: Mischung mit a = 0,6');
    // Gegenproben: ohne Mischung (a = 0) und ohne Liste käme hier eine andere Reihenfolge heraus (der Test unterscheidet)
    const head0 = arr(rt.ovRankFinal_(passed, scores, 0, null, 0, 0).slice(0, 8));
    const noA = arr(rt.ovRankFinal_(passed, scores, 0, head0.slice().reverse(), 8, 1));
    assert.notDeepStrictEqual(noA, want, 'a wirkt in dieser Welt');
    assert.notDeepStrictEqual(arr(rt.ovRankFinal_(passed, scores, 0.6, null, 0, 0)), want, 'Liste wirkt in dieser Welt');
    // Die Treffer der App folgen dieser Reihenfolge (erster Treffer = erster Schlüssel)
    const first = out.rr.rows[0];
    assert.strictEqual(first.source + ':' + first.doc_id, want[0]);
  });

  // ---------- 2. Lauf 2 der Auswahl (M15, M16, M17) ----------
  test('Härtung 3: Lauf 2 startet, wenn Platz 61–100 genug Ziele bringt und Geld und Zeit reichen', () => {
    const { rt, st } = selWorld({ far: 4, better: true }); // 4 von 40 = 10 % ≥ 3 %
    const c = rt.buildContainer(), msg = rt.ovrSelect_(c, st);
    assert.strictEqual(st.phase, 'R_POINT', msg);
    assert.strictEqual(st.sel.pass, 2);
    assert.strictEqual(st.sel.at, 0);
    assert.strictEqual(st.sel.p2Done, true);
    assert.strictEqual(st.sel.best.id, 'g2@' + NEW, 'Lauf 2 mit der besten Variante');
    assert.ok(/Lauf 2/.test(msg), msg);
    assert.ok(!st.winner, 'noch kein Gewinner');
  });

  test('Härtung 3: kein Lauf 2 ohne Gewinn auf Platz 61–100, bei aufgebrauchtem Kostenanteil, bei knapper Zeit, und nur einmal', () => {
    const cases = [
      ['ohne Gewinn', { far: 0, better: true }],
      ['knapp unter 3 % (1 von 40)', { far: 1, better: true }],
      ['Kostenanteil erreicht', { far: 4, better: true, usd: 65 * 0.4 + 0.01 }],
      ['weniger als 6 Stunden Rest', { far: 4, better: true, hours: 5 }],
    ];
    cases.forEach(([name, o]) => {
      const { rt, st } = selWorld(o), msg = rt.ovrSelect_(rt.buildContainer(), st);
      assert.strictEqual(st.phase, 'VALIDATION', name + ': ' + msg);
      assert.strictEqual(st.sel.pass, 1, name);
      assert.ok(!st.sel.p2Done, name);
      assert.ok(st.winner && st.winner.cfg.rm === NEW, name + ': Gewinner direkt');
    });
    // schon gelaufen: kein zweites Mal
    const { rt, st } = selWorld({ far: 4, better: true });
    st.sel.p2Done = true;
    rt.ovrSelect_(rt.buildContainer(), st);
    assert.strictEqual(st.phase, 'VALIDATION');
    assert.strictEqual(st.sel.pass, 1);
  });

  test('Härtung 3: Lauf 2 verschiebt die neuen Werte um (Anker Lauf 1 − Anker Lauf 2), nicht umgekehrt', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer(), keys = keysN(100);
    const st = { kind: 'rank', id: 'r2', base: BASE, cap: { llm: 30000, usd: 65 }, usage: {}, log: [],
      sel: { pass: 2, at: 0, n: 1, best: { id: 'g2@' + NEW, rv: 2, rm: NEW }, ms: [], fail: {}, partial: {} } };
    c.store.write_(rt.ovrCacheName_(0), { v: 1, run: 'r2', cases: [{ id: 'w1', k: 'w', text: 'Wunsch eins', target: keys[70], hide: [] }] });
    // Lauf 1: die ersten 60 bewertet; Anker sind die ersten zwei mit Wert (K-0 fehlt → K-1 und K-2, beide 0,8)
    const v1 = keys.slice(0, 60).map((_, j) => (j === 0 ? -1 : j <= 2 ? 0.8 : 0.5));
    c.store.write_(rt.ovrCacheName_(1), { v: 1, run: 'r2', cases: { w1: { id: 'w1', k: 'w', t: keys[70], fr: 71, top: keys, V: { ['g2@' + NEW]: v1 }, L: {} } } });
    rt.ovChannels_ = () => ({ lists: {}, card: '', parts: null });
    rt.ovDocTable_ = () => ({ keys: [], at: {} });
    rt.ovOrder_ = () => ({ fused: keys.slice(), f: null });
    let asked = null;
    // Lauf 2 bewertet die Anker mit 0,6 (Mittel), die neuen Plätze 61–100 mit 0,5; K-61 ohne Wert
    rt.ovPointwiseMany_ = (cc, text, variants, ks) => {
      asked = Array.from(ks);
      const m = new Map();
      ks.forEach((k, i) => { if (k !== keys[61]) m.set(k, i === 0 ? 0.7 : i === 1 ? 0.5 : 0.5); });
      return [{ scores: m, calls: 1, note: '' }];
    };
    rt.ovrPoint_(c, st, Date.now() + 3600000);
    assert.deepStrictEqual(asked, [keys[1], keys[2]].concat(keys.slice(60)), 'Anker (über den Schlüssel) und Plätze 61–100');
    const r = c.store.read_(rt.ovrCacheName_(1)).cases.w1, V = r.V['g2@' + NEW];
    assert.strictEqual(r.p2, 1);
    assert.strictEqual(V.length, 100);
    assert.deepStrictEqual(Array.from(V.slice(0, 60)), v1, 'Werte aus Lauf 1 bleiben');
    // Verschiebung = Mittel Anker Lauf 1 (0,8) − Mittel Anker Lauf 2 (0,6) = +0,2 → 0,5 + 0,2 = 0,7
    assert.strictEqual(V[60], 0.7);
    assert.strictEqual(V[61], -1, 'ohne Wert bleibt −1');
    assert.strictEqual(V[99], 0.7);
    assert.strictEqual(st.phase, 'R_SEL');
  });

  // ---------- 3. Kein oder knapper Gewinn, schlechtere Schutzkennzahl (M22, M33, M34) ----------
  test('Härtung 3: Auswahl ohne bessere Kombination als die aktive: kein Gewinner, Phase REPORT, keine Validierung', () => {
    // 3.8 ordnet genau wie die aktive Einstellung (kein Gewinn), Ziele alle in den ersten 60
    const { rt, st } = selWorld({ far: 0, better: false }), msg = rt.ovrSelect_(rt.buildContainer(), st);
    assert.strictEqual(st.phase, 'REPORT', msg);
    assert.ok(!st.winner, 'kein Gewinner');
    assert.ok(/Keine Kombination besser/.test(msg), msg);
    assert.strictEqual(st.selResult.ref.name, 'g1|a0|n60');
    assert.strictEqual(st.selResult.win.wish10, st.selResult.ref.wish10);
    // schlechter als die aktive: die aktive Einstellung selbst ist der beste Kandidat, auch dann kein Gewinner
    const s2 = selWorld({ far: 0, better: false });
    s2.recs.forEach((r) => { r.V['g2@' + NEW] = r.V.g1.map((v, j) => (r.t === r.top[j] ? 0 : v)); }); // 3.8 schiebt das Ziel nach hinten
    s2.rt.ovrSelect_(s2.rt.buildContainer(), s2.st);
    assert.strictEqual(s2.st.phase, 'REPORT');
    assert.ok(!s2.st.winner);
  });

  test('Härtung 3: Validierung (dev) verlangt p < 0,05: knapper Vorsprung ohne Signifikanz wird nicht angenommen', () => {
    const rt = world().rt, A = (m, o) => rt.ovAccept_(cmp(m, okGuards()), 'dev', REQ, 10, Object.assign({ rank: true }, o || {}));
    // knapp besser, aber nicht signifikant
    const knapp = A({ better: 14, worse: 10, p: 0.54 });
    assert.strictEqual(knapp.accept, false, JSON.stringify(knapp));
    assert.strictEqual(knapp.gain, false);
    assert.strictEqual(knapp.verdict, 'kein gesicherter Gewinn');
    // Grenze: p = 0,05 reicht nicht, p = 0,049 reicht
    assert.strictEqual(A({ better: 30, worse: 15, p: 0.05 }).accept, false);
    assert.strictEqual(A({ better: 30, worse: 15, p: 0.049 }).accept, true);
    // zweiter Versuch (ohne one): halbe Schwelle
    assert.strictEqual(A({ better: 30, worse: 15, p: 0.03 }, { second: true }).accept, false);
    assert.strictEqual(A({ better: 30, worse: 15, p: 0.02 }, { second: true }).accept, true);
    // mehr schlechter als besser: nie, auch bei kleinem p
    assert.strictEqual(A({ better: 10, worse: 30, p: 0.001 }).accept, false);
    // Lockbox (Ranking-Lauf) ist bewusst lockerer: p < 0,2 und mindestens 8 Fälle mit Unterschied
    const L = (m) => rt.ovAccept_(cmp(m, okGuards()), 'lockbox', REQ, 10, { rank: true }).accept;
    assert.strictEqual(L({ better: 14, worse: 10, p: 0.54 }), false);
    assert.strictEqual(L({ better: 12, worse: 4, p: 0.08 }), true);
  });

  test('Härtung 3: schlechtere Schutzkennzahl führt zur Ablehnung, auch bei klarem Gewinn (dev und Lockbox)', () => {
    const rt = world().rt, main = { better: 40, worse: 5, p: 0.0001 };
    ['dev', 'lockbox'].forEach((split) => {
      const ok = rt.ovAccept_(cmp(main, okGuards()), split, REQ, 10, { rank: true });
      assert.strictEqual(ok.accept, true, split + ': Gegenprobe ohne Verschlechterung');
      const g = [guard('wish10_q', false, 0.5, 0.6), guard('stream_wrong', true, 0.1, 0.3)];
      const r = rt.ovAccept_(cmp(main, g), split, REQ, 10, { rank: true });
      assert.strictEqual(r.accept, false, split + ': ' + JSON.stringify(r));
      assert.deepStrictEqual(r.bad, ['stream_wrong']);
      assert.ok(/Schutzkennzahl schlechter \(stream_wrong\)/.test(r.verdict), r.verdict);
      assert.strictEqual(r.gain, true, 'der Gewinn selbst hält (für den zweiten Versuch ohne one)');
      // auch eine Schutzkennzahl, die nicht Pflicht ist, blockiert
      const r2 = rt.ovAccept_(cmp(main, okGuards().concat(guard('new_false_all', true, 0.1, 0.2))), split, REQ, 10, { rank: true });
      assert.strictEqual(r2.accept, false);
    });
    // Laufzeit: ms_p95 gilt erst über max(OV_P95_MAX_, A·1,2 + 0,5 s) als schlechter
    const p95 = (b) => rt.ovAccept_(cmp(main, okGuards().concat({ name: 'ms_p95', bad: true, a: 1000, b, row: null })), 'dev', REQ, 10, { rank: true }).accept;
    assert.strictEqual(p95(rt.OV_P95_MAX_), true);
    assert.strictEqual(p95(rt.OV_P95_MAX_ + 1), false);
  });

  // ---------- 4. Ein ganzer Lauf in einer knappen Welt (M15, M33 im Zusammenspiel) ----------
  test('Härtung 3: ganzer Lauf mit knappem Vorsprung (nur Lite, ohne Liste): Lauf 2 läuft, Validierung ohne p < 0,05, keine Aktivierung', () => {
    // Ohne 3.8 und ohne Liste bewertet der neue Prompt nicht besser als der aktive Reranker: offline nur wenige
    // Prozentpunkte Vorsprung, gepaart nur eine Handvoll Fälle mit Unterschied.
    const w = rankWorld(), rt = w.rt;
    rt.OVR_POINT_MODELS_ = [LITE];
    rt.OVR_LIST_MODELS_ = [];
    rt.OVR_COST_GAIN_ = 0; // Kostenregel aus: hier geht es um Lauf 2 und die Signifikanz (Kostenregel: dev/test-kosten.js)
    rt.overnightRankingStart();
    const st = w.run(400).st, ph = phases(st);
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-5)));
    assert.ok(!st.error, st.error);
    // knapp: offline besser, aber weniger als 10 Prozentpunkte
    const sr = st.selResult, gap = sr.win.wish10 - sr.ref.wish10;
    assert.ok(gap > 0 && gap < 0.1, JSON.stringify([sr.ref, sr.win]));
    // Lauf 2: Ziele auf Platz 61–100 gibt es in dieser Welt; die beste Variante wird dort auch bewertet
    assert.ok(sr.recall[100] - sr.recall[60] >= rt.OVR_P2_GAIN_, JSON.stringify(sr.recall));
    assert.strictEqual(ph.filter((p) => p === 'R_POINT').length >= 2, true, ph.join(' '));
    assert.ok(st.sel.p2Done && sr.p2, 'Lauf 2 gelaufen');
    assert.ok(st.log.some((l) => /Lauf 2/.test(l)), 'Lauf 2 im Protokoll');
    // Validierung: Richtung stimmt, aber nicht signifikant → nicht angenommen, keine Lockbox, keine Aktivierung
    const v = st.valResult;
    assert.ok(v && v.main.better > v.main.worse, JSON.stringify(v && v.main));
    assert.ok(v.main.p >= 0.05, 'Welt ist knapp: ' + JSON.stringify(v.main));
    assert.strictEqual(v.accept, false, v.verdict);
    assert.ok(!ph.includes('LOCKBOX') && !ph.includes('ACTIVATE'), ph.join(' '));
    assert.ok(!st.activation, JSON.stringify(st.activation));
    const act = w.file('reqalign-ov-active.json');
    assert.deepStrictEqual(act.cfg, BASE, 'aktiver Weg bleibt');
    assert.strictEqual(((w.file('reqalign-eval.json') || {}).lockbox || []).length, 0, 'Lockbox nicht geöffnet');
  });
};
