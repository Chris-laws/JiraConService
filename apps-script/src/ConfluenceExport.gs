/**
 * Confluence aus einem Export im Drive-Ordner (Skripteigenschaft CONFLUENCE_EXPORT_FOLDER_ID). Ausweichweg, falls das
 * API-Portal nicht zur Verfügung steht: der Export (HTML-ZIP, einzelne HTML-Dateien, Word oder die JSON-Datei des
 * Confluence-Knopfs) liegt in einem Drive-Ordner und wird von dort nur gelesen.
 */


/**
 * Liest den Confluence-Export aus dem Drive-Ordner CONFLUENCE_EXPORT_FOLDER_ID:
 *   - ZIP aus „Bereich exportieren → HTML“ (Bereichs-Admin), die Seiten heißen Titel_12345.html
 *   - einzelne .html-Dateien
 *   - .doc aus „Seite exportieren → Word“ (MIME-HTML, auch ohne Admin-Rechte möglich)
 * Liefert {pages, updated} (updated = jüngste Änderung im Ordner).
 */
function readConfluenceExport_(folderId, baseUrl) {
  var it = DriveApp.getFolderById(folderId).getFiles();
  var files = [];
  while (it.hasNext()) files.push(it.next());
  // Neueste Datei zuerst: steht eine Seite in mehreren Exporten, gilt der jüngste Stand.
  files = sortBy(files.map(function (f) { return { f: f, at: f.getLastUpdated() }; }), function (x) { return -x.at.getTime(); });
  var pages = [], seen = {}, updated = null;
  var push = function (p) {
    if (p && p.body && !seen[p.id]) { seen[p.id] = true; p.body = p.body.slice(0, RAG_PAGE_CHARS_); pages.push(p); }
  };
  var add = function (name, html) { push(parseConfluenceHtml_(name, html, baseUrl)); };
  files.forEach(function (x) {
    var f = x.f, name = f.getName();
    if (!updated || x.at > updated) updated = x.at;
    if (/\.zip$/i.test(name)) {
      var blob = f.getBlob();
      if (blob.setContentType) blob.setContentType('application/zip');
      Utilities.unzip(blob).forEach(function (b) {
        var n = b.getName();
        if (/\.html?$/i.test(n) && !/(^|\/)index\.html?$/i.test(n)) add(n, b.getDataAsString('UTF-8'));
      });
    } else if (/\.json$/i.test(name)) {
      confluenceJsonPages_(f.getBlob().getDataAsString('UTF-8'), name).forEach(push);
    } else if (/\.html?$/i.test(name)) {
      add(name, f.getBlob().getDataAsString('UTF-8'));
    } else if (/\.doc$/i.test(name)) {
      add(name, mimeHtml_(f.getBlob().getDataAsString('UTF-8')));
    }
  });
  return { pages: pages, updated: updated };
}

/**
 * Datei vom Confluence-Knopf (Confluence-Knopf.html): {format: 'confluence-pages', space, pages: [{id, title, body, url}]},
 * body als Confluence-HTML. Der Knopf liest im Browser mit der eigenen Anmeldung, nur lesend.
 */
function confluenceJsonPages_(text, name) {
  var data;
  try { data = JSON.parse(text); } catch (e) { throw new SourceUnavailable('Confluence-Datei ' + name + ' ist kein gültiges JSON'); }
  if (!data || data.format !== 'confluence-pages' || !Array.isArray(data.pages)) return [];
  var safeUrl = function (u) { return /^https:\/\//i.test(String(u || '')) ? String(u) : ''; };
  return data.pages.map(function (p) {
    return { id: String(p.id || ''), title: String(p.title || ''), body: htmlToText_(p.body || ''),
      space: String(p.space || data.space || ''), url: safeUrl(p.url) };
  }).filter(function (p) { return p.id && p.title; });
}

/** Confluence aus dem Drive-Ordner (ohne Drive-Speicher: direkt bei jeder Suche gelesen). */
function DriveConfluence(s) { this.s = s; }
DriveConfluence.prototype.pages = function () {
  try {
    return readConfluenceExport_(this.s.confluenceExportFolderId, this.s.confluenceUrl).pages;
  } catch (exc) {
    if (exc instanceof SourceUnavailable) throw exc;
    throw new SourceUnavailable('Confluence-Export im Drive-Ordner nicht lesbar: ' + safeFetchMessage_(exc));
  }
};

/** HTML-Teil einer Word-Export-Datei (MIME, quoted-printable). */
function mimeHtml_(text) {
  var start = text.search(/<html[\s>]/i), end = text.search(/<\/html>/i);
  var html = start >= 0 ? text.slice(start, end > start ? end + 7 : undefined) : text;
  if (/quoted-printable/i.test(text)) {
    html = html.replace(/=\r?\n/g, '');
    try {
      html = decodeURIComponent(html.replace(/%/g, '%25').replace(/=([0-9A-F]{2})/g, '%$1'));
    } catch (e) {
      html = html.replace(/=([0-9A-F]{2})/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); });
    }
  }
  return html;
}

function parseConfluenceHtml_(fileName, html, baseUrl) {
  var t = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  var full = t ? stripHtml(t[1]) : '';
  var space = '', title = full;
  var sep = full.indexOf(' : ');
  if (sep > 0) { space = full.slice(0, sep).trim(); title = full.slice(sep + 3).trim(); }
  var base = String(fileName).split('/').pop().replace(/\.(html?|doc)$/i, '');
  var idm = /(?:^|_)(\d{3,})$/.exec(base);
  var id = idm ? idm[1] : base;
  var bodyHtml = html;
  var main = html.search(/id="main-content"/i);
  if (main >= 0) {
    bodyHtml = html.slice(html.indexOf('>', main) + 1);
    var stop = bodyHtml.search(/class="pageSection|id="footer"|<\/body>/i);
    if (stop >= 0) bodyHtml = bodyHtml.slice(0, Math.max(0, bodyHtml.lastIndexOf('<', stop)));
  } else {
    var b = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
    if (b) bodyHtml = b[1];
  }
  var body = htmlToText_(bodyHtml);
  if (!title) title = base.replace(/_\d+$/, '').replace(/[-_]+/g, ' ');
  var url = idm && baseUrl ? baseUrl.replace(/\/+$/, '') + '/pages/viewpage.action?pageId=' + id : '';
  return { id: id, title: title, body: body, space: space, url: url };
}
