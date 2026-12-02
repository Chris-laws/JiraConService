/**
 * Verdrahtet Adapter und Services anhand der Einstellungen. Einziger Ort mit der Weiche mock/live.
 * Teure Teile (Suchindex, Stream-Profile) entstehen erst, wenn eine Seite sie braucht.
 */

function buildContainer(settings) {
  var s = settings || loadSettings();
  var c = { settings: s, notices: [] };

  if (s.dataSource === 'live' && s.storeFolderId) {
    // Drive-Speicher (Store.gs): die Suche liest den Stand des letzten Abgleichs, die übrigen Seiten Jira live.
    c.store = new DriveStore(s.storeFolderId);
    c.jira = new CachedJira(new JiraRestReader(s));
    c.jiraWriter = new ReadOnlyJiraWriter();
    c.confluence = new StoreConfluence(c.store);
    c.servicenow = new CachedServiceNow(new ServiceNowRest(s));
    c.documents = s.docsFolderId ? new CachedDocuments(new DriveDocuments(s.docsFolderId)) : new EmptyDocuments();
  } else if (s.dataSource === 'live') {
    c.jira = new CachedJira(new JiraRestReader(s));
    c.jiraWriter = new ReadOnlyJiraWriter();
    // Ohne Drive-Speicher: Confluence direkt bei jeder Suche, aus dem Export im Drive-Ordner oder per REST.
    c.confluence = new CachedConfluence(s.confluenceExportFolderId ? new DriveConfluence(s) : new ConfluenceRest(s));
    c.servicenow = new CachedServiceNow(new ServiceNowRest(s));
    c.documents = s.docsFolderId ? new CachedDocuments(new DriveDocuments(s.docsFolderId)) : new EmptyDocuments();
  } else {
    c.jira = new MockJira();
    c.jiraWriter = new ReadOnlyJiraWriter();
    c.confluence = new MockConfluence();
    c.servicenow = new MockServiceNow();
    c.documents = s.docsFolderId ? new DriveDocuments(s.docsFolderId) : new MockDocuments();
  }
  c.changes = c.servicenow;

  c.llm = s.vertexProjectId ? new VertexLlm(s.vertexProjectId, s.vertexLocation, s.geminiModel, s.llmDailyLimit) : new OfflineLlm();
  c.embedder = s.embeddings === 'vertex'
    ? new FallbackEmbedder(new VertexEmbedder(s.vertexProjectId, s.vertexLocation, s.vertexEmbeddingModel, c.store ? STORE_DIMS_ : null), c.notices)
    : new HashingEmbedder();

  var memo = {};
  function lazy(name, make) {
    Object.defineProperty(c, name, { get: function () { if (!(name in memo)) memo[name] = make(); return memo[name]; } });
  }
  lazy('thresholds', function () { return thresholdsFor(c.embedder.name); });
  var memoryIndex = function () {
    if (!memo.memoryIndex) memo.memoryIndex = buildKnowledgeIndex(c.jira, c.confluence, c.embedder, c.documents, c.notices);
    return memo.memoryIndex;
  };
  lazy('index', memoryIndex);
  lazy('retriever', function () { return c.store ? new StoreRetriever(c) : new MemoryRetriever(c); });
  lazy('ticketWriter', function () { return new TicketWriter(c.llm); });
  lazy('priorityAdvisor', function () { return new PriorityAdvisor(); });
  lazy('classifier', function () { return new StreamClassifier(c.embedder, c.thresholds); });
  lazy('duplicates', function () { return new DuplicateChecker(c.index, c.thresholds); });
  lazy('knowledge', function () { return new KnowledgeService(c.index, c.llm, c.thresholds); });
  lazy('myTickets', function () { return new MyTickets(c.jira); });
  lazy('rca', function () { return new RootCauseAnalyzer(c.changes, c.embedder); });
  return c;
}
