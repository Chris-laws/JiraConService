// Bewertungs-Pipeline im Repo: spielt den Prüfdatensatz (dev/eval-data.js) durch den echten Abgleich und die echte
// Suche (src/*.gs, ohne Netz, Offline-Embedder) und misst Wunsch-Treffer, Recall, MRR, nDCG und Stream-Treffer wie Pruefstand.gs (Bewertung).
//
//   node apps-script/dev/eval.js              Kennzahlen zeigen und mit dev/eval-baseline.json vergleichen
//   node apps-script/dev/eval.js --baseline   Baseline anheben (nur Werte, die besser geworden sind)
//
// dev/test.js prüft bei jedem Guard-Lauf, dass keine Kennzahl unter die Baseline fällt (Ratsche).
'use strict';
const fs = require('fs');
const path = require('path');
const { createRuntime } = require('./runtime');
const { tickets, pages, wishes } = require('./eval-data');

const BASELINE = path.join(__dirname, 'eval-baseline.json');
const PORTAL = 'https://api.example.test/confluence/v1';
const KEYS = ['wish1', 'wish5', 'wish10', 'wish_mrr', 'wish_found10', 'wish_stream1', 'wish_stream3', 'recall5', 'recall10', 'mrr10', 'ndcg10', 'stream1', 'stream3'];

function issue(t) {
  return { key: t.key, fields: {
    summary: t.summary, description: t.description, status: { name: 'NEW REQUIREMENT' }, reporter: { emailAddress: 'a@example.test' },
    updated: '2026-11-30T10:00:00.000+0100', created: '2026-11-01T10:00:00.000+0100', resolutiondate: null,
    components: [{ name: t.stream }], issuetype: { name: 'Story' },
    issuelinks: t.links.map((l) => ({ type: l.type === 'Duplicate' ? { name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' } : { name: 'Relates', inward: 'relates to', outward: 'relates to' },
      outwardIssue: { key: l.key } })) } };
}

function page(p) {
  return { id: p.id, title: p.title, restrictions: { read: { restrictions: { user: { results: [] }, group: { results: [] } } } }, body: { storage: { value: p.html } }, version: { when: '2026-11-30T10:00:00.000+01:00' },
    ancestors: p.ancestors.map((title) => ({ title })), metadata: { labels: { results: p.labels.map((name) => ({ name })) } }, _links: { webui: '/pages/' + p.id } };
}

/** Eine Welt mit Speicher, abgeglichen aus dem Prüfdatensatz. extra.scriptProperties ergänzt/überschreibt Einstellungen. */
function evalWorld(extra) {
  const log = [];
  const fetch = (url, req) => {
    log.push({ url, req });
    if (url.indexOf('/rest/api/2/search') >= 0) {
      const start = +((/startAt=(\d+)/.exec(url) || [])[1] || 0);
      return { code: 200, text: JSON.stringify({ total: tickets.length, issues: start ? [] : tickets.map(issue) }) };
    }
    if (url.startsWith(PORTAL + '/content')) {
      const start = +((/start=(\d+)/.exec(url) || [])[1] || 0);
      return { code: 200, text: JSON.stringify({ results: start ? [] : pages.map(page), _links: {} }) };
    }
    return { code: 404, text: '{}' };
  };
  const drive = { 'eval-ordner-0001': [] };
  const props = Object.assign({
    DATA_SOURCE: 'live', JIRA_URL: 'https://jira.example.test', JIRA_PAT: 'pat-j', JIRA_JQL: 'project = ADF ORDER BY updated DESC', JIRA_ADFCR_JQL: '',
    CONFLUENCE_URL: 'https://wiki.example.test', CONFLUENCE_PAT: 'pat-c', CONFLUENCE_SPACES: 'KB', CONFLUENCE_API_BASE: PORTAL,
    CONFLUENCE_API_KEY_HEADER: 'x-apikey', CONFLUENCE_API_KEY: 'k', STORE_FOLDER_ID: 'eval-ordner-0001', USER_ROLES: '{"a@example.test": "Admin"}',
  }, (extra && extra.scriptProperties) || {});
  const rt = createRuntime({ scriptProperties: props, fetch, email: 'a@example.test', drive });
  rt.abgleichEinrichten();
  if (!(extra && extra.noWishes)) {
    const store = rt.buildContainer().store;
    store.write_('reqalign-gold.json', { v: 1, cases: wishes });
    store.save();
  }
  return { rt, log, drive };
}

/** Bewertung mit allen Fällen des Prüfdatensatzes. */
function runEval(extra) {
  const w = evalWorld(extra);
  const run = w.rt.evalRun_(w.rt.buildContainer(), { max: 1000, save: false });
  return { run, world: w };
}

function readBaseline() {
  try { return JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch (e) { return null; }
}

if (require.main === module) {
  const { run } = runEval();
  const base = readBaseline();
  console.log('Fälle: ' + run.cases + ' (' + run.wish_cases + ' Wunsch, ' + run.dup_cases + ' Duplikat, ' + run.stream_cases + ' Stream), Embedder ' + run.config.embedder + ', Reranker ' + run.config.reranker);
  KEYS.forEach((k) => {
    const v = run.metrics[k], b = base && base.metrics[k];
    console.log(k.padEnd(13) + ' ' + v.toFixed(3) + (b !== undefined && b !== null ? '   Baseline ' + b.toFixed(3) + '   ' + (v - b >= 0 ? '+' : '') + (v - b).toFixed(3) : ''));
  });
  ['wish_stream_top', 'wish_stream_open', 'wish_stream_prec', 'wish_stream_major', 'dup_recall10'].forEach((k) => {
    if (typeof run.metrics[k] === 'number') console.log(k.padEnd(13) + ' ' + run.metrics[k].toFixed(3) + '   (nur Anzeige)');
  });
  if (process.argv.includes('--baseline')) {
    const next = { note: 'Untergrenzen für dev/test.js. Nur mit node apps-script/dev/eval.js --baseline anheben, nie von Hand senken.', metrics: {} };
    KEYS.forEach((k) => { next.metrics[k] = Math.max(run.metrics[k], base && base.metrics[k] !== undefined ? base.metrics[k] : 0); });
    fs.writeFileSync(BASELINE, JSON.stringify(next, null, 2) + '\n');
    console.log('Baseline gespeichert: ' + BASELINE);
  }
}

module.exports = { evalWorld, runEval, readBaseline, KEYS };
