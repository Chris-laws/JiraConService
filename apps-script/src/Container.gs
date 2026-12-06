/**
 * Verdrahtet Adapter und Services anhand der Einstellungen. Einziger Ort mit der Weiche mock/live.
 * Teure Teile (Suche, Stream-Profile) entstehen erst, wenn eine Seite sie braucht.
 */

function buildContainer(settings) {
  var s = settings || loadSettings();
  var c = { settings: s, notices: [] };

  if (s.dataSource === 'live' && s.storeFolderId) {
    // Drive-Speicher (Store.gs): die Suche liest den Stand des letzten Abgleichs.
    c.store = new DriveStore(s.storeFolderId);
  } else if (s.dataSource === 'live') {
    // Ohne Drive-Speicher: Jira und Confluence direkt bei jeder Suche (mit Cache).
    c.jira = new CachedJira(new JiraRestReader(s));
    c.confluence = new CachedConfluence(new ConfluenceRest(s));
  } else {
    c.jira = new MockJira();
    c.confluence = new MockConfluence();
  }

  c.llm = s.vertexProjectId ? new VertexLlm(s.vertexProjectId, s.vertexLocation, s.geminiModel, s.llmDailyLimit) : new OfflineLlm();
  c.embedder = s.embeddings === 'vertex'
    ? new FallbackEmbedder(new VertexEmbedder(s.vertexProjectId, s.vertexLocation, s.vertexEmbeddingModel, s.embeddingDims), c.notices)
    : new HashingEmbedder();

  var memo = {};
  function lazy(name, make) {
    Object.defineProperty(c, name, { get: function () { if (!(name in memo)) memo[name] = make(); return memo[name]; } });
  }
  // Zugriffsschutz (Access.gs): Sperrliste und Bereiche der angemeldeten Person; route_ setzt c.viewerEmail vorher
  lazy('access', function () { return new AccessPolicy(s, c.viewerEmail || null); });
  lazy('thresholds', function () { return thresholdsFor(c.embedder.name); });
  lazy('retriever', function () { return new IndexRetriever(c); });
  // Ganzer Bestand (Karten, Datenanalyse, Bewertung): nur für Arbeiten im Editor, nie pro Anfrage
  lazy('corpus', function () { return c.store ? new StoreRetriever(c) : new MemoryRetriever(c); });
  lazy('ticketWriter', function () { return new TicketWriter(c.llm); });
  lazy('classifier', function () { return new StreamClassifier(c.embedder, c.thresholds); });
  return c;
}
