# Vom Wunsch zum Urteil

Dieses Dokument beschreibt, wie die App aus einem frei geschriebenen Wunsch das Urteil
„gibt es schon“, „teilweise“ oder „neu“ ableitet. Es richtet sich an alle, die den Code
warten oder übernehmen. Stand: 11.12.2026.

## Ziel in einem Absatz

Ein Fachanwender beschreibt eine Sache (zum Beispiel eine Maske) mit mehreren Funktionen.
Manche davon gibt es schon als Ticket oder Seite, andere nicht. Die App sagt, was davon
schon vorhanden ist, und belegt es wörtlich aus der Quelle. Eine Funktion zählt nur
zusammen mit ihrer Hauptsache: „Export nach Excel“ gibt es oft, aber nicht für genau
diese Maske. Das schlimmste Fehlurteil ist ein falsches „gibt es schon“, deshalb heißt es
im Zweifel „teilweise“.

## Ablauf

| Schritt | Datei → Funktion | Was passiert |
|---|---|---|
| 1. Suche | `Rag.gs` → `ragAnalyse_` | Sucht Kandidaten über alle Wege, sortiert sie und ruft das Urteil auf. |
| 2. Zerlegen | `Requirements.gs` → `rqSplitLlm_`, `rqSplitParse_` | Die KI nennt zuerst die Hauptsache des Wunsches (`main`) und dann die Teilanforderungen. Jeder Teil trägt die Hauptsache mit. |
| 3. Kandidaten je Teil | `Requirements.gs` → `rqCandidates_`, `rqQuery_` | Je Teil eine eigene Suche mit „Hauptsache: Teil“ als Anfrage, dazu die besten Treffer der Gesamtsuche. |
| 4. Urteil je Teil | `Requirements.gs` → `rqMatchLlm_` | Ein Aufruf für alle Teile: je Teil identisch, teilweise, verwandt, widersprüchlich oder kein Treffer, mit wörtlichem Beleg. Dieses Urteil ist vorläufig. |
| 5. Ganzprüfung | `Requirements.gs` → `rqWhole_` | Der ganze Wunsch wird gegen bis zu fünf ganze Tickets oder Seiten geprüft (ein Aufruf je Quelle, mit Nachdenken). Sie entscheidet, was zählt. |
| 6. Gesamturteil | `Requirements.gs` → `requirementsAnalyse_`, `rqOverall_` | Aus den bestätigten Teilen entsteht das Urteil für den ganzen Wunsch. |
| 7. Karten | `Rag.gs` → `ragAnalyse_` | Die Stufe der Trefferkarten (Duplikat, sehr ähnlich, verwandt) folgt allein aus dem Urteil. |

## Die Ganzprüfung im Einzelnen

Geprüft werden, in dieser Reihenfolge und höchstens `RQ_WHOLE_MAX_` (5) Quellen:

1. die Quelle mit den meisten Teil-Treffern,
2. die ersten zwei Jira-Tickets der Trefferliste, auch wenn kein Teil sie nennt (ihr Text
   wird nachgeladen),
3. jede weitere Quelle mit einem Teil-Treffer,
4. Quellen, die ein Teil als verwandt nennt.

Die KI beantwortet je Quelle (`RQ_WHOLE_PROMPT_`):

- `same_context`: Geht es um denselben Gegenstand im selben Ablauf?
- `parts`: je Teilanforderung identisch, teilweise oder fehlt, mit wörtlichem Beleg.
- `extra`: Was verlangt der Wunsch, das die Quelle nicht enthält?
- `duplicate`: Erfüllt die Umsetzung der Quelle den ganzen Wunsch?

Daraus folgt:

| Antwort | Wirkung |
|---|---|
| anderer Zusammenhang | Die Quelle belegt nichts. Teil-Treffer aus ihr verfallen („anderer Zusammenhang“). |
| gleicher Zusammenhang, Teil mit Beleg | Der Teil gilt als identisch oder teilweise, belegt aus dieser Quelle. |
| Beleg steht nicht wörtlich in der Quelle | Kein Treffer für diesen Teil (`rqQuoteWhole_`). |
| Teil-Treffer aus einer ungeprüften Quelle | Zählt nicht, bleibt als „verwandt“ sichtbar. |
| keine Quelle liefert eine lesbare Antwort | Nie „gibt es schon“, höchstens „teilweise“ (nicht fertig geprüft). |

Die Quelle mit der besten Abdeckung trägt jeden Teil, den sie hat. Andere Quellen füllen
nur ihre Lücken. So zeigt das Ergebnis, ob eine einzige Quelle den Wunsch deckt.

### Wann heißt es „gibt es schon“?

Nur wenn alle Bedingungen zugleich gelten:

1. Eine einzige Quelle hat denselben Zusammenhang und belegt **jeden** Teil als identisch.
2. Die KI meldet `duplicate: true` und nennt nichts unter `extra`.
3. Eine zweite, strenge Prüfung derselben Quelle (`RQ_WHOLE_STRICT_`) kommt zum selben
   Ergebnis. Fällt sie aus, gilt das Duplikat als nicht bestätigt.
4. Der Wunsch ist kürzer als `RQ_WISH_CHARS_` (6000 Zeichen), also sicher ganz gelesen.

Grund für die zweite Prüfung: Ein einzelner Aufruf irrt in etwa 1 bis 2 von 100 Fällen
(gemessen am 11.12.2026). Ist ein Teil in der Quelle nur teilweise beschrieben, lautet die
Kopfzeile „Fast deckungsgleich mit …“ und das Urteil „teilweise“.

Eine Confluence-Seite kann „gibt es schon“ auslösen, die Karte „Duplikat“ gibt es aber
nur für Jira-Tickets.

## Belege

Ein Beleg zählt nur, wenn er wörtlich in der Quelle steht. `rqQuoteWhole_` vergleicht
Wort für Wort in der Reihenfolge des Zitats. Satzzeichen, Tabellenstriche und
Groß-/Kleinschreibung zählen nicht. Ein Zitat darf aus bis zu vier Stücken bestehen,
getrennt durch „…“ oder „[...]“. Für das vorläufige Urteil je Teil gilt die strengere
Prüfung `rqQuoteIn_` (Stücke nah beieinander).

## Feste Regeln außerhalb der Ganzprüfung

- **Bezugsteile** („dies gilt für alle Länder“) haben keinen eigenen Gegenstand
  (`rqIsRef_`). Sie zählen nur, wenn dieselbe Quelle auch einen Teil mit Gegenstand
  belegt.
- **Andere Hauptsache**: Meldet die KI im Urteil je Teil `main_same: false`, ist die
  Quelle für diesen Teil kein Treffer und erscheint dort nicht.
- **Abgelehnte Tickets**: Status „Rejected“ schlägt die Lösung „Fertig“. Die Karte zeigt
  „schon gewünscht, abgelehnt“ (`implStatus_`).
- **Ohne KI** gibt es je Teil höchstens „verwandt“ und nie „gibt es schon“.
- **Keine Prozentzahlen** in der Oberfläche, nur Urteil und Beleg.

## Messen

| Was | Datei → Funktion | Wozu |
|---|---|---|
| Richtungstest | `Pruefstand.gs` → `pruefsatzSchnell` | Je Runde 15 Tickets, die KI schreibt je Ticket vier Wünsche (Duplikat, Ticket plus Funktion, verwandt, irreführend). Die App urteilt, der Lauf wertet selbst aus. |
| Großer Test | `Pruefstand.gs` → `pruefsatzAutomatisch` | Etwa 95 Fälle aus echten Verknüpfungen, zur Bestätigung. |
| Stand ansehen | `Pruefstand.gs` → `pruefsatzStatus` | Fortschritt, laufende Etappe, geplanter Folgelauf. Ändert nichts. |
| Bericht | `Pruefstand.gs` → `pruefsatzAuswerten` | Nur Zahlen und feste Kategorien, keine Inhalte. |

Die Spalte „App-Teile“ der Tabelle enthält je Fall Zähler ohne Inhalt, unter anderem:
`gp` geprüfte Quellen, `gx` davon anderer Zusammenhang, `gq` Belege verworfen,
`gu` Treffer ohne Ganzprüfung, `gd` Duplikat bestätigt, `gi` fast ein Duplikat,
`gz` von der zweiten Prüfung abgelehnt.

Regeln für die Auswertung: Code wird nur für Gründe geändert, die in einer Runde
mindestens dreimal vorkommen. Bei n Fällen ohne Fehler liegt die wahre Fehlerrate unter
etwa 3/n. Werte nahe 100 % sind ein Anlass, die Messung zu prüfen.

## Tests

- `dev/test-urteil.js`: Regeln des Urteils, je Regel mindestens ein Fall (Ganzprüfung,
  zweite Prüfung, Belege, Hauptsache, Bezugsteile).
- `dev/test-pruefsatz.js`: Aufbau, Ablauf, Status und Bericht des Prüfsatzes.
- `node dev/test.js` führt alle Tests aus. Danach `node dev/bundle.js`, ein Test prüft,
  dass das Bündel aktuell ist.

## Bekannte Grenzen

- Trefferkarten aus einem anderen Zusammenhang erscheinen noch als „verwandt“ in der
  Liste. Die Ganzprüfung streicht sie bisher nur aus dem Urteil.
- Die Ganzprüfung kostet je Anfrage bis zu sechs zusätzliche Aufrufe mit Nachdenken.
- Der lokale Prüfstand (`dev/pruefstand.js`) nutzt ein anderes Sprachmodell als der
  Betrieb. Seine Zahlen zeigen Fehler im Code, nicht die Güte im Betrieb.
