#!/usr/bin/env python3
"""Richtungstest am Prüfstand: wie Pruefstand.gs -> pruefsatzSchnell. Je Ticket schreibt Claude vier Wünsche
(Duplikat, Ticket plus Funktion, verwandt, irreführend) mit demselben Prompt wie die App. Ergebnis: eine Welt-Datei nur mit Fällen.
Aufruf: python3 -I dev/varianten-erzeugen.py <ziel.json> <je_welt> <welt1.json> [<welt2.json> ...]
VAR_SKIP=n überspringt je Welt die ersten n Tickets der Reihenfolge (frische Tickets für einen unberührten Satz)."""
import concurrent.futures, hashlib, json, os, re, sys, urllib.request

URL = "https://api.anthropic.com/v1/messages"
MODELL = os.environ.get("PRUEFSTAND_CLAUDE_MODELL", "claude-sonnet-4-6")


def prompt_aus_app():
    src = open(os.path.join(os.path.dirname(__file__), "..", "src", "Pruefstand.gs"), encoding="utf-8").read()
    m = re.search(r"var PS_VAR_PROMPT_ = (.*?);\n", src, re.S)
    teile = re.findall(r"'((?:[^'\\]|\\.)*)'", m.group(1))
    return "".join(teile).replace("\\n", "\n").replace("\\'", "'")


def aufruf(prompt):
    body = json.dumps({"model": MODELL, "max_tokens": 2000, "temperature": 1.0, "messages": [{"role": "user", "content": prompt}]}).encode()
    req = urllib.request.Request(URL, data=body, headers={"x-api-key": os.environ["CLAUDE_PRUEFSTAND_KEY"], "anthropic-version": "2023-06-01", "content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as r:
        t = json.load(r)["content"][0]["text"]
    return json.loads(t[t.index("{"): t.rindex("}") + 1])


def main():
    ziel, je = sys.argv[1], int(sys.argv[2])
    vorlage, faelle, auftraege = prompt_aus_app(), [], []
    for pfad in sys.argv[3:]:
        welt = json.load(open(pfad, encoding="utf-8"))
        tickets = [t for t in welt["tickets"] if len(t.get("description", "")) >= 250 and not re.search(r"reject|duplic", json.dumps(t).lower())]
        tickets.sort(key=lambda t: hashlib.sha256(("richtung:" + t["key"]).encode()).hexdigest())
        skip = int(os.environ.get("VAR_SKIP", "0"))
        auftraege += tickets[skip:skip + je]
    def einer(t):
        text = re.sub(r"\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b", "[Ticket]", t["summary"] + "\n" + t["description"])[:6000]
        return t, aufruf(vorlage.replace("{ticket}", text).replace("{nonce}", "V7f3"))
    with concurrent.futures.ThreadPoolExecutor(8) as ex:
        for t, d in ex.map(einer, auftraege):
            for art, feld, wahr in (("v-dup", "duplikat", "gibt es schon"), ("v-plus", "erweitert", "teilweise"), ("v-verwandt", "verwandt", "neu"), ("v-irre", "irrefuehrend", "neu")):
                faelle.append({"id": "W-" + t["key"] + "-" + art[2:5], "art": art, "wish": d[feld], "truth": wahr, "gold": [t["key"]] if art in ("v-dup", "v-plus") else [], "hide": [], "note": "Ursprung " + t["key"]})
    json.dump({"tickets": [], "cases": faelle}, open(ziel, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(len(faelle), "Fälle ->", ziel)


if __name__ == "__main__":
    main()
