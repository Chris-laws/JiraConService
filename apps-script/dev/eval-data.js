// Kleiner, erfundener Prüfdatensatz für die Bewertung im Repo (dev/eval.js, Test in dev/test.js).
// Jira-Tickets in vier Streams, darunter Paare, die in Jira als Duplikat verlinkt sind und das Gleiche mit anderen
// Worten beschreiben, dazu englische Confluence-Seiten. Keine echten Daten.

const T = (key, stream, summary, description, links) => ({ key, stream, summary, description, links: links || [] });
const dup = (key) => ({ key, type: 'Duplicate' });
const rel = (key) => ({ key, type: 'Relates' });

const tickets = [
  T('ADF-101', 'Disposition', 'Bestellvorschlag berücksichtigt Feiertage nicht', 'h2. Problem\nVor Feiertagen schlägt die Disposition zu wenig Ware vor, weil geschlossene Tage nicht als Liefertage fehlen.\nh2. Ziel\nFeiertage je Land im Bestellvorschlag berücksichtigen.', [dup('ADF-102')]),
  T('ADF-102', 'Disposition', 'Feiertagslogik im automatischen Bestellvorschlag', 'Wenn ein gesetzlicher Feiertag ansteht, muss der automatische Vorschlag die Menge erhöhen. Heute fehlen an Brückentagen Artikel im Regal.', [dup('ADF-101')]),
  T('ADF-103', 'Disposition', 'Mindestbestand je Filiale pflegbar machen', 'Filialen sollen einen eigenen Mindestbestand je Artikel hinterlegen können, der in die Disposition einfließt.', [rel('ADF-104')]),
  T('ADF-104', 'Disposition', 'Sicherheitsbestand für Aktionsware', 'Für Aktionsartikel braucht der Bestellvorschlag einen höheren Sicherheitsbestand in der Aktionswoche.'),
  T('ADF-105', 'Disposition', 'Bestellvorschlag rundet auf volle Kartons', 'Die vorgeschlagene Menge soll auf ganze Kartons beziehungsweise Lagen gerundet werden, damit keine Anbrüche entstehen.', [dup('ADF-106')]),
  T('ADF-106', 'Disposition', 'Rundung der Bestellmenge auf Verpackungseinheit', 'Bestellmengen müssen auf die Verpackungseinheit des Lieferanten aufgerundet werden. Heute entstehen krumme Mengen.', [dup('ADF-105')]),
  T('ADF-107', 'Disposition', 'Wettereinfluss auf Getränkeabsatz', 'Bei Hitze steigt der Absatz von Wasser stark. Eine Wetterprognose soll in die Absatzprognose einfließen.'),
  T('ADF-108', 'Disposition', 'Abschriften bei Frischeartikeln senken', 'Frischeartikel mit kurzer Haltbarkeit werden zu viel bestellt. Die Disposition soll Abschriften der letzten Wochen berücksichtigen.'),
  T('ADF-201', 'Logistik', 'Lieferavis vom Lager an die Filiale', 'Die Filiale soll vor Ankunft des LKW ein Avis mit Paletten und Ankunftszeit bekommen.', [dup('ADF-202')]),
  T('ADF-202', 'Logistik', 'Ankunftszeit der Belieferung in der Filiale anzeigen', 'Filialmitarbeiter wissen nicht, wann die Ware kommt. Gewünscht ist eine Vorabmeldung mit Uhrzeit und Palettenanzahl.', [dup('ADF-201')]),
  T('ADF-203', 'Logistik', 'Leergutrücknahme im Zentrallager', 'Pfandkisten und Leergut aus den Filialen sollen im Lager gezählt und gutgeschrieben werden.', [dup('ADF-204')]),
  T('ADF-204', 'Logistik', 'Pfandgut beim Rücktransport erfassen', 'Beim Rücktransport bringt der LKW Pfandflaschen und Kisten mit. Diese Menge muss erfasst und der Filiale gutgeschrieben werden.', [dup('ADF-203')]),
  T('ADF-205', 'Logistik', 'Tourenplanung bei Straßensperrung', 'Wenn eine Straße gesperrt ist, muss die Tour neu geplant werden, ohne dass Filialen ausfallen.'),
  T('ADF-206', 'Logistik', 'Kühlkette lückenlos dokumentieren', 'Für Tiefkühlware muss die Temperatur vom Lager bis zur Filiale aufgezeichnet werden.', [rel('ADF-207')]),
  T('ADF-207', 'Logistik', 'Temperaturalarm im Kühl-LKW', 'Steigt die Temperatur im Kühlfahrzeug über den Grenzwert, soll der Fahrer und das Lager benachrichtigt werden.'),
  T('ADF-208', 'Logistik', 'Palettenstellplätze im Lager optimieren', 'Schnelldreher sollen näher an der Rampe stehen, um Wege beim Kommissionieren zu sparen.'),
  T('ADF-301', 'Stammdaten', 'Neuen Artikel schneller anlegen', 'Die Anlage eines neuen Artikels dauert zu lange. Pflichtfelder sollen aus der Lieferantenmeldung vorbelegt werden.', [dup('ADF-302')]),
  T('ADF-302', 'Stammdaten', 'Artikelanlage aus Lieferantendaten vorbefüllen', 'Daten, die der Lieferant schon schickt, wie EAN, Maße und Gewicht, sollen bei der Artikelneuanlage automatisch übernommen werden.', [dup('ADF-301')]),
  T('ADF-303', 'Stammdaten', 'Doppelte EAN erkennen', 'Wird eine EAN zweimal vergeben, soll das System warnen, bevor der Artikel gespeichert wird.'),
  T('ADF-304', 'Stammdaten', 'Lieferantenwechsel für einen Artikel', 'Wenn ein Artikel einen neuen Lieferanten bekommt, müssen Preise und Lieferzeiten übernommen werden.', [rel('ADF-305')]),
  T('ADF-305', 'Stammdaten', 'Einkaufspreise mit Gültigkeitsdatum', 'Preise sollen ab einem Stichtag gelten, damit Preisänderungen im Voraus gepflegt werden können.'),
  T('ADF-306', 'Stammdaten', 'Allergene im Artikelstamm pflegen', 'Für Lebensmittel müssen Allergene und Zutaten im Artikelstamm hinterlegt werden.', [dup('ADF-307')]),
  T('ADF-307', 'Stammdaten', 'Zutaten und Allergenkennzeichnung erfassen', 'Die Kennzeichnung von Allergenen fehlt in den Stammdaten. Wir brauchen Felder für Zutatenliste und Allergene.', [dup('ADF-306')]),
  T('ADF-401', 'Reporting', 'Bericht Abschriften je Warengruppe', 'Ein wöchentlicher Bericht soll Abschriften nach Warengruppe und Filiale zeigen.', [dup('ADF-402')]),
  T('ADF-402', 'Reporting', 'Auswertung Verderb nach Sortiment', 'Wir brauchen eine Auswertung, wie viel Ware je Sortimentsbereich verdirbt, aufgeschlüsselt nach Filialen und Woche.', [dup('ADF-401')]),
  T('ADF-403', 'Reporting', 'Dashboard Lieferfähigkeit', 'Die Lieferfähigkeit der Lieferanten soll als Kennzahl im Dashboard erscheinen.'),
  T('ADF-404', 'Reporting', 'Export der Umsatzdaten nach Excel', 'Umsätze je Filiale und Tag sollen als Excel-Datei exportiert werden können.', [rel('ADF-405')]),
  T('ADF-405', 'Reporting', 'Datenexport als CSV', 'Neben Excel wird auch ein CSV-Export der Berichte gebraucht.'),
  T('ADF-406', 'Reporting', 'Fehlmengenbericht für die Filiale', 'Die Filiale soll sehen, welche Artikel gestern ausverkauft waren und wie lange.'),
  T('ADF-407', 'Reporting', 'Out-of-Stock Auswertung je Artikel', 'Welche Artikel waren wie lange nicht verfügbar? Gewünscht ist eine Auswertung der Fehlbestände je Artikel und Filiale.'),
];

const pages = [
  { id: '9001', title: 'Holiday handling in replenishment', ancestors: ['Knowledge base', 'Disposition'], labels: ['disposition'],
    html: '<h2>Purpose</h2><p>Public holidays per country shift delivery days. The order proposal adds the missing days (see ADF-101).</p><h2>Rules</h2><p>Bridge days are treated like holidays when stores close.</p>' },
  { id: '9002', title: 'Returnable containers and deposit', ancestors: ['Knowledge base', 'Logistics'], labels: ['logistik', 'leergut'],
    html: '<h2>Process</h2><p>Crates and deposit bottles come back with the return trip and are counted in the warehouse.</p>' },
  { id: '9003', title: 'Article master data creation', ancestors: ['Knowledge base', 'Master data'], labels: ['stammdaten'],
    html: '<h2>Required fields</h2><p>EAN, dimensions and weight come from the supplier feed (ADF-302).</p><h2>Checks</h2><p>Duplicate EANs are rejected.</p>' },
  { id: '9004', title: 'Cold chain monitoring', ancestors: ['Knowledge base', 'Logistics'], labels: ['logistik'],
    html: '<p>Frozen goods need a temperature log from warehouse to store. Alarms go to the driver.</p>' },
  { id: '9005', title: 'Waste reporting', ancestors: ['Knowledge base', 'Reporting'], labels: ['reporting'],
    html: '<h2>Weekly waste report</h2><p>Write-offs per product group and store, delivered every Monday.</p>' },
  { id: '9006', title: 'Delivery notification to stores', ancestors: ['Knowledge base', 'Logistics'], labels: ['logistik'],
    html: '<p>Stores receive an advance notice with pallet count and arrival time before the truck arrives (ADF-201).</p>' },
];

// Wünsche in anderen Worten (wie sie goldErzeugen im echten Bestand von Gemini schreiben lässt). Erwartet wird das Ticket in „from“.
const W = (from, query) => ({ id: 'W-' + from, from, query, stream: null, made: 'hand' });
const wishes = [
  W('ADF-101', 'Rund um gesetzliche freie Tage steht bei uns zu wenig im Regal. Die automatische Mengenplanung sollte wissen, an welchen Tagen nicht geliefert wird.'),
  W('ADF-103', 'Jeder Markt sollte selbst festlegen können, wie viel von einem Produkt mindestens vorrätig sein muss, und das System soll danach nachbestellen.'),
  W('ADF-107', 'An heißen Tagen geht uns das Mineralwasser aus. Kann die Vorhersage der Verkäufe die Temperaturaussichten einbeziehen?'),
  W('ADF-108', 'Wir werfen zu viel Obst und Gemüse weg. Die Nachbestellung sollte aus dem Verderb der vergangenen Wochen lernen.'),
  W('ADF-201', 'Unsere Kollegen im Markt wüssten gern vorher, wann der Lastwagen eintrifft und wie viele Paletten er bringt.'),
  W('ADF-205', 'Ist eine Strecke nicht befahrbar, soll die Route automatisch umgeplant werden, damit trotzdem jeder Markt beliefert wird.'),
  W('ADF-207', 'Wird es im gekühlten Laderaum zu warm, müssen Fahrer und Lager sofort eine Warnung bekommen.'),
  W('ADF-208', 'Produkte, die sich schnell verkaufen, sollten im Lager dicht an der Verladung stehen, damit die Wege kürzer werden.'),
  W('ADF-303', 'Das System soll verhindern, dass derselbe Strichcode bei zwei verschiedenen Produkten eingetragen wird.'),
  W('ADF-305', 'Wir möchten künftige Einkaufskonditionen schon heute eintragen, sie sollen aber erst ab einem bestimmten Tag wirken.'),
  W('ADF-306', 'Bei Nahrungsmitteln fehlt uns die Angabe, welche Stoffe Unverträglichkeiten auslösen können. Das gehört zu den Produktdaten.'),
  W('ADF-403', 'Wir brauchen eine Übersicht, wie zuverlässig unsere Lieferanten die bestellte Ware tatsächlich liefern.'),
  W('ADF-404', 'Die täglichen Erlöse pro Markt hätten wir gern als Tabelle zum Herunterladen für die Tabellenkalkulation.'),
  W('ADF-406', 'Der Markt möchte am nächsten Morgen sehen, welche Produkte am Vortag vergriffen waren und für wie viele Stunden.'),
];

module.exports = { tickets, pages, wishes };
