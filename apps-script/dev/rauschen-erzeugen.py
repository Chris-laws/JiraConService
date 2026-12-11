"""Rausch-Tickets für den Prüfstand erzeugen (erfundene Welt, nie echte Daten).

Erzeugt mit Claude (Messages API, Schlüssel CLAUDE_PRUEFSTAND_KEY) viele Tickets im Stil der Prüfstand-Welten, damit die
Suche wie auf QAS unter Tausenden Tickets unterscheiden muss. Viele nahe Nachbarn (gleiches Objekt, anderer Bereich,
anderes Land, andere Richtung, andere Schwelle), aber kein Ticket darf einen Wunsch der Fälle ganz oder teilweise
erfüllen (Tabu-Liste), sonst stimmt die feste Wahrheit nicht mehr. Schlüssel ab ADF-6001, damit Treffer auf Rauschen im
Bericht auffallen.

Aufruf: python3 -I dev/rauschen-erzeugen.py <welt1.json,welt2.json,...> <ausgabe.json> [anzahl_aufrufe] [parallel]
"""
import concurrent.futures as cf
import json
import os
import random
import re
import sys
import urllib.request

URL = "https://api.anthropic.com/v1/messages"
MODELL = os.environ.get("PRUEFSTAND_CLAUDE_MODELL", "claude-sonnet-4-6")
JE_AUFRUF = 40

THEMEN = [
    ("AD Fusion Lager", t) for t in [
        "Wareneingang vom Lieferanten, Avis, Lieferscheinabgleich", "Einlagerung, Lagerplatzvergabe, Reserveplätze",
        "Kommissionierung, Pickliste, Pick-by-Voice", "Nachschub vom Reserve- auf den Greifplatz", "Tourenplanung und Verladung",
        "Inventur im Lager, Zählungen, Bestandskorrektur", "Leergut, Ladungsträger, Paletten, Pfand", "Retouren von Filialen ins Lager",
        "Temperaturgeführte Ware, Kühl- und TK-Lager", "MHD-Steuerung im Lager, FEFO, Restlaufzeit", "Cross-Docking und Durchlaufware",
        "Lager-Kennzahlen, Picks pro Stunde, Schichtplanung", "Gefahrgut, Sonderzonen, Sperrbestände", "Lagerbestand WH stock, Projected WH stock"]
] + [
    ("AD Fusion Filiale", t) for t in [
        "Wareneingang in der Filiale, Containerscan", "Filialinventur, Zählung per Handheld", "Preisauszeichnung, Etiketten, ESL",
        "Reduzierungen, MHD in der Filiale, Abschriften", "Kasse, Kassenabschluss, Pfandautomat", "Backstation, Backplan",
        "Filialbestellung, Bestellmaske im Backoffice", "Regalpflege, Planogramm, Platzierung", "Aktionsware in der Filiale, Aufbau, Abverkauf",
        "Filialretouren, Reklamationen, Bruch", "Handheld-Funktionen, Scanner, mobile Drucker", "Öffnungszeiten, Feiertage, Filialkalender"]
] + [
    ("AD Fusion Disposition", t) for t in [
        "Prognose, Forecast, Saisonalität", "Sicherheitsbestand, Servicegrad", "Bestellvorschlag Filiale, order proposal",
        "Lieferantenbestellung, Bestellfreigabe, order release", "Bestellgrenzen, Mindest- und Höchstmengen", "Aktionsdisposition, Vorlauf, Aktionsartikel",
        "Obst & Gemüse (F&V) Disposition", "Molkereiprodukte und Frische (M&P) Disposition", "Non-Food und Saisonartikel Disposition",
        "Nachtlauf, Vorberechnung, precalculation, recalculation", "Lieferrhythmen, Lead Time, Liefertage", "Neue Artikel, Auslistung, Artikelwechsel",
        "Projected Stock Filiale", "Länder-Parameter, Rollout in neue Länder (NL, AT, PL, CZ, ES)"]
] + [
    ("Ad Fusion Reporting", t) for t in [
        "Dashboards für Verfügbarkeit, Out-of-Stock", "Abschriften- und Bestandsreports", "Lieferantenperformance, Liefertreue",
        "Prognosegüte, Forecast Accuracy", "Lager- und Logistik-KPIs", "Exporte, Datenqualität, Stammdaten-Prüfberichte"]
]

PROMPT = """Erzeuge {n} erfundene Jira-Tickets eines Handels-IT-Projekts ("AD Fusion"), Stream "{stream}", Themenfeld: {thema}.
Alles ist ERFUNDEN: keine echten Firmen (kein Lidl, Schwarz, Kaufland), keine echten Personen, E-Mails oder Telefonnummern.

Stil wie die echten Tickets:
- Titel meist Englisch, oft mit Präfix für den Bestellbereich: [M&P], [F&V], [HC], [Non-Food], [Bakery] oder ohne.
- Beschreibung meist nach Vorlage, Überschriften zweisprachig, Inhalt meist Englisch, manchmal Deutsch oder gemischt:
  "Ziel der Anforderung (Target of the request)" / "2. Mehrwert (Added value)" / "3. Ausgangssituation (Initial situation)" /
  "4. Soll-Zustand (Target state)" mit Aufzählungen, Feld- und Tabellennamen (z. B. T195_FVITEMS, DISPOPOS, MAX_ORDER_QTY),
  "Scope & Exclusions:" / "5. Betroffene Prozesse/KPI/Maske/Parameter" / "6. Links (optional)". Abschnitte bleiben oft leer.
- Etwa jedes sechste Ticket ist dünn: nur ein Satz Beschreibung. Etwa jedes fünfte ist schlecht ausgefüllt (Lösung unter
  Ausgangssituation, Stichworte, Tabelle statt Text).
- Länge der Vorlagen-Tickets 300 bis 1800 Zeichen.
- Viele NAHE NACHBARN: dasselbe Geschäftsobjekt in anderem Bestellbereich, anderem Land, anderer Richtung (Wareneingang im
  Lager ist nicht die Belieferung der Filiale), andere Schwelle, andere Rolle, Bericht statt Funktion. Orientiere dich an diesen
  vorhandenen Tickets und baue Varianten, die sich in mindestens einem solchen Punkt klar unterscheiden:
{nachbarn}

TABU: Kein Ticket darf einen der folgenden Wünsche ganz oder teilweise erfüllen (auch nicht in anderen Worten, auch nicht
eine einzelne Teilanforderung davon). Prüfe jedes Ticket dagegen; im Zweifel ein anderes Thema nehmen.
{tabu}

Felder je Ticket: summary, description (Text mit \\n), status (einer von "New Requirement", "Development Backlog", "In Progress",
"Done", "Rejected"; etwa 10 % Rejected), resolution ("Done" bei Done, "Won't Do" bei Rejected, sonst null), labels (Liste,
oft leer), land ("INT", "NL", "AT", "PL", "CZ", "ES", "DE").
Antworte nur mit JSON: {{"tickets": [{{"summary": "…", "description": "…", "status": "…", "resolution": null, "labels": [], "land": "INT"}}]}}"""


def json_kern(t):
    t = t.strip()
    m = re.search(r"```[a-zA-Z]*\s*\n([\s\S]*?)\n?```", t)
    if m:
        t = m.group(1).strip()
    a, b = t.find("{"), t.rfind("}")
    return json.loads(t[a:b + 1])


def aufruf(prompt):
    body = json.dumps({"model": MODELL, "max_tokens": 32000, "temperature": 1.0,
                       "messages": [{"role": "user", "content": prompt}]}).encode()
    req = urllib.request.Request(URL, data=body, headers={
        "x-api-key": os.environ["CLAUDE_PRUEFSTAND_KEY"], "anthropic-version": "2023-06-01", "content-type": "application/json"})
    for versuch in range(5):
        try:
            with urllib.request.urlopen(req, timeout=900) as r:
                d = json.load(r)
            return json_kern("".join(b.get("text", "") for b in d["content"] if b["type"] == "text"))["tickets"], d["usage"]
        except Exception as e:  # noqa: BLE001 - erneut versuchen, am Ende melden
            fehler = e
    raise RuntimeError("Aufruf gescheitert: %s" % fehler)


def main():
    welten, aus = sys.argv[1].split(","), sys.argv[2]
    aufrufe = int(sys.argv[3]) if len(sys.argv) > 3 else 50
    parallel = int(sys.argv[4]) if len(sys.argv) > 4 else 10
    tickets, faelle = [], []
    for f in welten:
        d = json.load(open(f, encoding="utf-8"))
        tickets += d["tickets"]
        faelle += d["cases"]
    tabu = "\n".join("- " + re.sub(r"\s+", " ", c["wish"])[:400] for c in faelle)
    rnd = random.Random(11)
    auftraege = []
    for i in range(aufrufe):
        stream, thema = THEMEN[i % len(THEMEN)]
        nachbarn = "\n".join("- " + t["summary"] for t in rnd.sample(tickets, 12))
        auftraege.append(PROMPT.format(n=JE_AUFRUF, stream=stream, thema=thema, nachbarn=nachbarn, tabu=tabu))
    alle, ein, aus_tok = [], 0, 0
    with cf.ThreadPoolExecutor(parallel) as ex:
        for k, fut in enumerate(cf.as_completed([ex.submit(aufruf, p) for p in auftraege])):
            try:
                ts, u = fut.result()
            except RuntimeError as e:
                print("Aufruf ohne Ergebnis:", e, flush=True)
                continue
            alle += [(t, auftraege.index(auftraege[0])) for t in ts]
            ein += u["input_tokens"]
            aus_tok += u["output_tokens"]
            print("Aufruf %d/%d: %d Tickets" % (k + 1, aufrufe, len(ts)), flush=True)
    out = []
    for n, (t, _) in enumerate(alle):
        status = t.get("status") or "New Requirement"
        out.append({"key": "ADF-%d" % (6001 + n), "summary": str(t.get("summary", ""))[:250],
                    "description": str(t.get("description", ""))[:4000], "status": status,
                    "resolution": t.get("resolution"), "stream": None, "labels": t.get("labels") or [],
                    "land": t.get("land") or "INT", "created": "2025-%02d-%02dT10:00:00.000+0100" % (1 + n % 12, 1 + n % 28), "links": []})
    # Stream aus dem Auftrag ist nicht mehr zuzuordnen (as_completed); stattdessen aus dem Titel nicht raten: gleichmäßig verteilen
    streams = sorted({s for s, _ in THEMEN})
    for n, t in enumerate(out):
        t["stream"] = streams[n % len(streams)]
    json.dump({"tickets": out, "cases": []}, open(aus, "w", encoding="utf-8"), ensure_ascii=False, indent=0)
    print("Fertig: %d Tickets, Tokens ein %d, aus %d, etwa %.2f $" % (len(out), ein, aus_tok, ein * 3e-6 + aus_tok * 15e-6))


if __name__ == "__main__":
    main()
