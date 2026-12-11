"""Lokale Einbettungen für den Prüfstand (ohne Google-Kontingent).

Kleiner HTTP-Dienst auf 127.0.0.1: POST {"texts": [...], "task": "RETRIEVAL_QUERY"|"RETRIEVAL_DOCUMENT"|"", "dims": 768}
→ {"vectors": [[...], ...]}. Modell intfloat/multilingual-e5-large (deutsch/englisch über Kreuz), mit den e5-Vorsätzen
„query: “ / „passage: “. Längere Vektoren als „dims“ werden mit einer festen Zufallsdrehung (Seed 7) auf „dims“ abgebildet
und normiert, damit der Index der App seine gewohnte Länge bekommt. Nur für den Prüfstand, nicht für die App.

Aufruf: python3 -I dev/emb_lokal.py [port]
"""
import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading

import numpy as np
from fastembed import TextEmbedding

MODELL = "intfloat/multilingual-e5-large"
_model = TextEmbedding(MODELL, threads=4)
_lock = threading.Lock()
_proj = {}


def projektion(von, nach):
    if (von, nach) not in _proj:
        rng = np.random.default_rng(7)
        q, _ = np.linalg.qr(rng.standard_normal((von, von)))
        _proj[(von, nach)] = q[:, :nach]
    return _proj[(von, nach)]


def einbetten(texts, task, dims):
    pre = "query: " if task == "RETRIEVAL_QUERY" else "passage: "
    with _lock:
        v = np.array(list(_model.embed([pre + (t or "") for t in texts], batch_size=16)), dtype=np.float64)
    if dims and v.shape[1] > dims:
        v = v @ projektion(v.shape[1], dims)
    v /= np.linalg.norm(v, axis=1, keepdims=True) + 1e-12
    return v.round(6).tolist()


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        out = json.dumps({"vectors": einbetten(body["texts"], body.get("task", ""), int(body.get("dims") or 0))}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    print("bereit", port, flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
