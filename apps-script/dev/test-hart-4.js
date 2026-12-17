// Härtung 4: Tests gegen überlebende Mutationen des Rats (M20, M21, M36, M12, M14) und gegen die bisher nur trivial
// erfüllte Laufzeit-Schutzkennzahl ms_full_p95 (in der Testwelt ist die Laufzeit sonst praktisch 0).
// Lauf: node dev/run-ov-only.js "" ./test-hart-4
'use strict';
const assert = require('assert');
const vm = require('vm');
const { rankWorld, BASE } = require('./test-ov');

const REF = 'gemini-2.5-flash', LITE = 'gemini-3.5-flash-lite', NEU = 'gemini-3.8-flash';
const modelOf = (url) => (/models\/([^:/]+):generateContent/.exec(String(url)) || [])[1] || '';
/** Vergleich über JSON: Felder aus der Laufzeit stammen aus einem anderen Realm. */
const same = (a, b, msg) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg);

/**
 * Gemini-Aufrufe der Welt mitschneiden und auf Wunsch verändern. onCall(model, code, req) wird je Aufruf gerufen;
 * tokens = true ersetzt die festen 10/10 Tokens der Welt durch realistische Zahlen (etwa 4 Zeichen je Token).
 */
function tapGemini(rt, opts) {
  const uf = rt.UrlFetchApp, f0 = uf.fetch, fa0 = uf.fetchAll;
  const fix = (url, req, r) => {
    if (!/:generateContent$/.test(String(url))) return r;
    const code = r.getResponseCode();
    if (opts.onCall) opts.onCall(modelOf(url), code, req);
    if (!opts.tokens || code !== 200) return r;
    const d = JSON.parse(r.getContentText()), prompt = JSON.parse(req.payload).contents[0].parts[0].text;
    d.usageMetadata = { promptTokenCount: Math.ceil(prompt.length / 4), candidatesTokenCount: Math.ceil(d.candidates[0].content.parts[0].text.length / 4) };
    const text = JSON.stringify(d);
    return { getResponseCode: () => 200, getContentText: () => text, getHeaders: () => ({}) };
  };
  uf.fetch = (url, req) => fix(url, req, f0(url, req));
  uf.fetchAll = (reqs) => {
    const out = fa0(reqs).map((r, i) => fix(reqs[i].url, reqs[i], r));
    if (opts.onBatch) opts.onBatch(reqs.map((q) => modelOf(q.url)));
    return out;
  };
}

/** Gespeicherter Fall des Ranking-Laufs (Format von ovrPoint_): 100 Plätze der Fusion, Ziel auf Fusionsplatz 31. */
function recOf(i, V) {
  const top = Array.from({ length: 100 }, (x, k) => 'jira:T' + i + '-' + k);
  return { id: 'f' + String(i).padStart(3, '0'), k: 'w', t: top[30], fr: 31, top, V, L: {}, card: '', parts: null, ms: {} };
}
/** Bewertung der ersten 60: Fusionsreihenfolge (Ziel bleibt auf Platz 31) oder Ziel ganz vorn. */
const scores = (hit) => Array.from({ length: 60 }, (x, k) => (hit && k === 30 ? 1 : (60 - k) / 100));

module.exports = function (test) {
  // ---------- M20: Modell mit 404 darf keine Bewertungsaufrufe mehr bekommen ----------
  test('Härtung 4: M20 Modell mit 404 in der Vorprüfung ist keine Variante mehr; in R_POINT kein einziger Aufruf an dieses Modell', () => {
    const w = rankWorld(), rt = w.rt;
    // Einheit: ovrVariants_ nimmt nur Modelle, die in der Vorprüfung geantwortet haben
    const ids = rt.ovrVariants_({ ref: REF, models: { [REF]: { ok: true }, [LITE]: { ok: false, note: 'HTTP 404' }, [NEU]: { ok: true } } }).map((v) => v.id);
    same(ids, ['g1', 'g2', 'g2@' + NEU], 'Variante trotz 404: ' + ids.join(', '));
    // Im Lauf: Lite antwortet mit 404, die Auswahl auf wenigen Fällen darf Lite nur in der Vorprüfung fragen
    w.faults.modelDown = LITE;
    const calls = {};
    tapGemini(rt, { onCall: (m, code) => { const k = m + ' ' + code; calls[k] = (calls[k] || 0) + 1; } });
    rt.overnightRankingStart();
    let st = w.run(5, (s) => s.phase === 'R_POINT').st;
    assert.strictEqual(st.phase, 'R_POINT', JSON.stringify(st.log.slice(-4)));
    assert.strictEqual(st.models[LITE].ok, false);
    const before = calls[LITE + ' 404'] || 0;
    assert.strictEqual(before, 1, 'Vorprüfung: ein Aufruf an ' + LITE + ': ' + JSON.stringify(calls));
    // nur 12 Fälle bewerten (spart Zeit; Auswahl selbst ist hier nicht Gegenstand)
    const store = rt.buildContainer().store, head = w.file('reqalign-ovr-cache-0.json');
    store.write_('reqalign-ovr-cache-0.json', Object.assign({}, head, { cases: head.cases.slice(0, 12) }));
    store.save();
    st = w.run(3, (s) => s.phase !== 'R_POINT').st;
    assert.notStrictEqual(st.phase, 'R_POINT', JSON.stringify(st.log.slice(-4)));
    assert.strictEqual(calls[LITE + ' 404'] || 0, 1, 'nach der Vorprüfung noch Aufrufe an das 404-Modell: ' + JSON.stringify(calls));
    assert.ok((calls[NEU + ' 200'] || 0) >= 12, 'das erreichbare Modell wird weiter bewertet: ' + JSON.stringify(calls));
    const recs = rt.ovrLoad_(rt.buildContainer(), st);
    assert.strictEqual(recs.length, 12);
    recs.forEach((r) => assert.ok(!Object.keys(r.V).some((id) => id.indexOf(LITE) >= 0), 'Variante mit ' + LITE + ' in ' + r.id + ': ' + Object.keys(r.V)));
  });

  // ---------- M21: Referenzmodell nicht erreichbar ----------
  test('Härtung 4: M21 Referenzmodell (Modell der App) mit 404: Abbruch in R_PRE mit ConfigError und HTTP-Code, keine Auswahl, keine Aktivierung', () => {
    // Erwartet laut ovrPre_: ohne Antwort des Referenzmodells gibt es keine Referenz (rv 1 = heutiger Reranker) → ConfigError
    const w = rankWorld(), rt = w.rt;
    w.faults.modelDown = REF;
    const calls = {};
    tapGemini(rt, { onCall: (m, code) => { const k = m + ' ' + code; calls[k] = (calls[k] || 0) + 1; } });
    assert.throws(() => rt.overnightRankingStart(), (e) => /antwortet nicht/.test(e.message) && /HTTP 404/.test(e.message) && e.message.indexOf(REF) >= 0,
      'ConfigError mit Modell und HTTP-Code erwartet');
    const st = w.state();
    assert.strictEqual(st.phase, 'DONE');
    assert.strictEqual(st.stoppedAt, 'R_PRE');
    assert.ok(/HTTP 404/.test(st.error), st.error);
    assert.ok(!st.prechecked && !st.sel && !st.winner, 'keine Auswahl ohne Referenz: ' + JSON.stringify(st.log));
    assert.strictEqual(w.file('reqalign-ovr-cache-0.json'), null, 'keine Fälle angelegt');
    assert.strictEqual(w.triggers().length, 0, 'kein weiterer Auslöser');
    // nur die Vorprüfung hat Gemini gefragt (je Modell ein Aufruf)
    const total = Object.values(calls).reduce((a, b) => a + b, 0);
    assert.ok(total <= 3, 'nur Vorprüfung: ' + JSON.stringify(calls));
    same(w.file('reqalign-ov-active.json').cfg, BASE, 'aktiver Stand bleibt');
  });

  // ---------- M36: Abdeckungsfilter ----------
  test('Härtung 4: M36 Variante, die nur in der Hälfte der Fälle geantwortet hat, nimmt an der Auswahl nicht teil, auch wenn sie dort glänzt', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    const st = { id: 'hart4', kind: 'rank', ref: REF, base: BASE, models: { [REF]: { ok: true }, [LITE]: { ok: true }, [NEU]: { ok: true } },
      sel: { at: 40, pass: 1, n: 40, ms: [], fail: {}, partial: {} }, cap: { llm: 30000, usd: 65 }, usage: { usd: 0 }, endAt: Date.now() + 16 * 3600000, log: [] };
    const recs = [];
    for (let i = 0; i < 40; i++) {
      // g2 holt das Ziel in 12 von 40 Fällen nach vorn (30 %); 3.8 nur in 20 Fällen bewertet (50 % < OVR_COVER_), dort immer
      const V = { g1: scores(false), g2: scores(i % 10 < 3), ['g2@' + LITE]: scores(false) };
      if (i < 20) V['g2@' + NEU] = scores(true);
      recs.push(recOf(i, V));
    }
    c.store.write_('reqalign-ovr-cache-0.json', { v: 1, run: st.id, cases: recs.map((r) => ({ id: r.id, k: 'w', text: 'x', target: r.t, hide: [] })) });
    const sh = { v: 1, run: st.id, cases: {} };
    recs.forEach((r) => { sh.cases[r.id] = r; });
    c.store.write_('reqalign-ovr-cache-1.json', sh);
    assert.strictEqual(rt.OVR_COVER_, 0.9);
    rt.ovrSelect_(c, st);
    const sel = st.selResult;
    assert.ok(sel.variants.indexOf('g2@' + NEU) < 0, 'Variante mit 50 % Abdeckung in der Auswahl: ' + sel.variants.join(', '));
    same(sel.variants, ['g1', 'g2', 'g2@' + LITE]);
    assert.strictEqual(st.phase, 'VALIDATION');
    assert.strictEqual(st.winner.cfg.rv, 2);
    assert.strictEqual(st.winner.cfg.rm, undefined, 'Gewinner darf nicht das lückenhafte Modell sein: ' + st.winner.name);
    assert.ok(Math.abs(sel.win.wish10 - 0.3) < 1e-9, JSON.stringify(sel.win));
    assert.strictEqual(sel.ref.wish10, 0);
  });

  // ---------- Laufzeit: ms_full_p95 wird gemessen, langsame Variante scheitert ----------
  test('Härtung 4: Laufzeit Ende zu Ende (ms_full_p95) wird gemessen; eine Variante mit 40 s je Aufruf an ihr Modell (über der Grenze von 30 s) scheitert an der Laufzeit-Schutzkennzahl', () => {
    const w = rankWorld(), rt = w.rt, c = rt.buildContainer();
    rt.measureNoLimit_(c); // wie die Messung im Lauf: kein Tageslimit für KI-Aufrufe
    // künstliche Uhr in der Laufzeit: jeder Aufruf (oder parallele Block) mit dem langsamen Modell kostet 40 s
    const D = vm.runInContext('Date', rt), now0 = D.now;
    let skew = 0, slow = 0;
    D.now = () => now0.call(D) + skew;
    tapGemini(rt, {
      onCall: (m) => { if (m === NEU) slow += 1; },
      onBatch: (models) => { if (models.indexOf(NEU) >= 0) skew += 40000; },
    });
    const uf = rt.UrlFetchApp, f1 = uf.fetch;
    uf.fetch = (url, req) => { if (modelOf(url) === NEU) skew += 40000; return f1(url, req); };
    try {
      const cfgB = Object.assign({}, BASE, { rv: 2, rm: NEU, one: true });
      const v = { split: 'dev', probe: true, ov: cfgB, ovA: BASE, fp: null, limit: 40 };
      rt.QUAL_DEADLINE_ = now0.call(D) + 1e12;
      let r = null, k = 0;
      do { r = rt.qualAbStage_(c, v); k += 1; } while (!r.done && !r.stopped && k < 20);
      assert.ok(r.done, JSON.stringify(r));
      const a = v.armA.run.metrics, b = v.armB.run.metrics;
      assert.ok(slow > 0, 'das langsame Modell wurde gefragt');
      // gemessen, nicht nur vorhanden: A ohne das langsame Modell, B mit mindestens einem langsamen Aufruf je Fall
      assert.strictEqual(typeof a.ms_full_p95, 'number', 'A ms_full_p95 fehlt');
      assert.strictEqual(typeof b.ms_full_p95, 'number', 'B ms_full_p95 fehlt');
      assert.ok(a.ms_full_p95 > 0 && a.ms_full_p95 < 4000, 'A: ' + a.ms_full_p95);
      assert.ok(b.ms_full_p95 >= 4000, 'B: ' + b.ms_full_p95);
      // die Verzögerung steckt in der Suche (Reranker mit dem langsamen Modell): Ende zu Ende muss sie enthalten
      assert.ok(b.ms_p95 >= 4000, 'B Suche: ' + b.ms_p95);
      const cmp = rt.qualPaired3_(v.armA.run, v.armB.run), g = cmp.guards.find((x) => x.name === 'ms_full_p95');
      assert.ok(g && g.bad, 'Schutzkennzahl ms_full_p95 nicht verletzt: ' + JSON.stringify(g));
      // Annahme mit der echten Pflichtliste: abgelehnt wegen Laufzeit, auch wenn der Hauptwert gewinnen würde
      cmp.main = { better: 30, worse: 2, p: rt.qualSignP_(30, 2) };
      const acc = rt.ovAccept_(cmp, 'dev', rt.ovrRequired_(cfgB), rt.OVR_GUARD_MIN_, { rank: true });
      assert.strictEqual(acc.accept, false, acc.verdict);
      assert.ok(acc.bad.indexOf('ms_full_p95') >= 0, acc.verdict);
      assert.ok(/Schutzkennzahl schlechter/.test(acc.verdict), acc.verdict);
    } finally { D.now = now0; }
  });

  // ---------- M12 und M14: Dollar-Grenze mit realistischen Tokenzahlen (ein ganzer Lauf, von zwei Tests genutzt) ----------
  let kosten = null;
  const kostenLauf = () => {
    if (!kosten) {
      const w = rankWorld(), rt = w.rt;
      w.faults.v1Noise = true;
      tapGemini(rt, { tokens: true });
      // Aufrufgrenze praktisch aus; Dollar-Grenze so, dass 40 % davon mitten in der Auswahl erreicht werden
      rt.OVR_CAP_ = { llm: 1e6, usd: 7.5 };
      rt.overnightRankingStart();
      kosten = { w, st: w.run(800).st };
    }
    return kosten;
  };

  test('Härtung 4: M12/M14 realistische Tokens: Auswahl endet am Kostenanteil, Dollar-Grenze (nicht die Aufrufgrenze) beendet den Lauf ohne Aktivierung', () => {
    const { w, st } = kostenLauf();
    assert.strictEqual(st.phase, 'DONE', JSON.stringify(st.log.slice(-6)));
    assert.ok(!st.error, st.error);
    // M14: Kostenanteil der Auswahl (40 % von 7,5 Dollar; die Grenze ist auf die Länge des Zerlege-Prompts eingestellt, nach dessen Verlängerung am 17.12. von 7 auf 7,5) greift nach mindestens 40 Fällen, die Auswahl geht mit ihnen weiter
    const cutLog = st.log.filter((l) => /Kostenanteil der Auswahl erreicht/.test(l));
    assert.strictEqual(cutLog.length, 1, 'Kostenanteil nicht geprüft: ' + JSON.stringify(st.log.slice(0, 8)));
    assert.ok(st.sel.cut >= 40 && st.sel.cut < st.sel.n, 'sel.cut ' + st.sel.cut + ' von ' + st.sel.n);
    assert.strictEqual(st.selResult.cut, st.sel.cut);
    const ph = st.log.map((l) => / ([A-Z_0-9]+): /.exec(l)[1]);
    assert.ok(ph.includes('R_SEL') && ph.includes('VALIDATION'), 'Auswahl abgeschlossen, Validierung begonnen: ' + ph.join(' '));
    assert.ok(!st.log.some((l) => /Lauf 2/.test(l)), 'kein Lauf 2 nach erreichtem Kostenanteil');
    // M12: die Dollar-Grenze beendet den Lauf (Aufrufe weit unter ihrer Grenze)
    assert.ok(st.costStop, 'Dollar-Grenze nicht gemeldet: ' + JSON.stringify(st.log.slice(-5)));
    assert.ok(st.usage.usd >= 7.5 && st.usage.usd < 9.5, 'Dollar ' + st.usage.usd);
    assert.ok(st.usage.llm < 20000, 'Aufrufe ' + st.usage.llm);
    assert.ok(!st.failedAt, 'nicht durch Stillstand beendet: ' + st.failedAt);
    assert.ok(!(st.activation && st.activation.ok) && !st.lockResult, 'keine Lockbox, keine Aktivierung');
    same(w.file('reqalign-ov-active.json').cfg, BASE, 'aktiver Stand bleibt');
  });

  test('Härtung 4: Bericht nach Dollar-Grenze nennt die Kostengrenze lesbar (Selbstprüfung darf den Hinweis nicht schwärzen)', () => {
    const { w, st } = kostenLauf();
    assert.ok(st.costStop);
    const line = w.rt.overnightReport().split('\n').find((l) => /^Kosten: Gemini/.test(l)) || '';
    assert.ok(/Kostengrenze erreicht, Lauf vorzeitig beendet/.test(line), 'Hinweis geschwärzt: ' + line);
  });
};
