"""Per-job Ollama client and constrained OpenClaw adapter.

The connection always goes to the local Ollama endpoint. With a cloud model,
Ollama forwards released ticket text to ollama.com. A cloud name is not a pinned build.
"""
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
import threading
import traceback

from host.contract import FIRST, NOTICE, PEOPLE

CLOUD = dict(remote_host="https://ollama.com", remote_model="nemotron-3-super")
MODELS = {"nemotron-3-super:cloud": "c6398e09afd407f9988333b6e48629c0afb143c1116f5f79e877552b68a684e4",
          "qwen3.5:4b": "2a654d98e6fba55d452b7043684e9b57a947e393bbffa62485a7aac05ee4eefd"}
ORDER = {"open": "List open tickets first", "resolved": "List resolved tickets first"}
MARKERS = {s: (*(row[0] for row in p["tickets"]), ORDER[p["first"]]) for s, p in PEOPLE.items()}


def private(seat):
    p = PEOPLE[seat]
    return {*MARKERS[seat], FIRST[p["first"]], *(row[2] for row in p["tickets"])}


def verify_seat(seat, raw):
    """Nothing that belongs to another person may pass. Two people may share an ordering."""
    for other in PEOPLE:
        assert other == seat or not any(t in raw for t in private(other) - private(seat))


def origin(row, cloud=False):
    """A local row has no remote marker. A cloud row names exactly the expected remote."""
    assert type(row) is dict and not any(row.get(k) for k in ("error", "remoteHost", "remoteModel"))
    assert {k: row.get(k) or None for k in CLOUD} == (CLOUD if cloud else dict.fromkeys(CLOUD))
    return row


class Model:
    def __init__(self, config):
        self.name, self.pin = config["name"], config["digest"]
        assert MODELS.get(self.name) == self.pin
        match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{3,4})", config["url"])
        assert match and 1024 <= int(match[1]) <= 65535
        self.port = int(match[1])
        self.device = config["device"]
        self.cloud = self.name.endswith(":cloud")
        assert self.device in (("cloud",) if self.cloud else ("cpu", "gpu"))

    def api(self, path, body=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=180)
        try:
            conn.request("POST" if body else "GET", path, body, {"Content-Type": "application/json"})
            r = conn.getresponse()
            assert r.status == 200 and r.getheader("Location") is None
            raw = r.read(2**21)
            assert len(raw) < 2**21
            return raw, r.getheader("Content-Type")
        finally:
            conn.close()

    def installed(self):
        models = origin(json.loads(self.api("/api/tags")[0]))["models"]
        m, = [x for x in models if self.name in (x.get("name"), x.get("model"))]
        origin(m, self.cloud)
        assert m["name"] == m["model"] == self.name and m["digest"] == self.pin
        assert m["details"]["format"] == ("" if self.cloud else "gguf")
        return m

    def resident(self, initial=False):
        if self.cloud:
            return None, None
        models = origin(json.loads(self.api("/api/ps")[0]))["models"]
        if initial and not models:
            return
        m, = models
        assert origin(m)["digest"] == self.pin and m["model"] == m["name"] == self.name
        size, vram = m["size"], m["size_vram"]
        assert type(size) is int and size > 0 and type(vram) is int
        assert vram == (size if self.device == "gpu" else 0)
        return size, vram

    def options(self):
        if self.cloud:
            return dict(think=True, options=dict(num_predict=6000, seed=44, temperature=0))
        return dict(think=False, keep_alive="5m", options=dict(num_gpu=99 if self.device == "gpu" else 0,
                    num_ctx=16384, num_predict=2500, seed=44, temperature=0))


class Proxy(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.forward(False)

    def do_POST(self):
        self.forward(True)

    def forward(self, post):
        s = self.server
        try:
            self.connection.settimeout(10)
            assert self.client_address[0] == "127.0.0.1"
            assert self.headers.get_all("Host") == ["127.0.0.1:" + str(s.server_port)]
            assert not self.headers.get_all("Transfer-Encoding")
            assert self.path in (("/api/chat", "/api/show") if post else ("/api/tags", "/api/version"))
            body = None
            chat = self.path == "/api/chat"
            if post:
                length, = self.headers.get_all("Content-Length")
                n = int(length)
                assert 0 < n < 262144
                v = origin(json.loads(self.rfile.read(n)))
                assert v.get("model", v.get("name")) == s.model.name
                if chat:
                    assert s.lock.acquire(blocking=False) and not s.failed and not s.finished and len(s.logs) < 4
                    index = len(s.logs)
                    s.model.installed()
                    report, asked = s.kind == "report", s.kind == "ask"
                    last = "oaa_submit" if report else "oaa_reply"
                    assert sorted(a["function"]["name"] for a in v["tools"]) == (["oaa_open", last] if report or asked else ["oaa_office"])
                    assert v["messages"] and not any("images" in m for m in v["messages"])
                    raw = json.dumps(v, ensure_ascii=False)
                    verify_seat(s.seat, raw)
                    # Trying to open or change something never brings ticket text to the model.
                    # A question may name its own ticket before anything is released.
                    if asked:
                        assert index == 0 or s.notice in raw and all(row[2] in raw for row in PEOPLE[s.seat]["tickets"])
                    else:
                        assert all((t in raw) == (report and index > 0) for t in MARKERS[s.seat])
                        assert not report or (s.notice in raw) == (index > 0)
                    meta = dict(step=index, tickets=len(PEOPLE[s.seat]["tickets"]) if (report or asked) and index else 0, peerMarkers=0, bytes=n)
                    s.logs.append(meta)
                    v.update(s.model.options())
                body = json.dumps(v).encode()
            if chat and index > 0:
                s.gate("model")
            response, content = s.model.api(self.path, body)
            if chat:
                size, vram = s.model.resident()
                chunks = [origin(json.loads(line)) for line in response.splitlines() if line.strip()]
                verify_seat(s.seat, json.dumps(chunks, ensure_ascii=False))
                verify_seat(s.seat, "".join(x.get("message", {}).get("content", "") for x in chunks))
                # Ollama reports a forwarded answer under the remote name.
                names = {s.model.name, CLOUD["remote_model"]} if s.model.cloud else {s.model.name}
                assert all(x["model"] in names for x in chunks)
                thought = "".join(x.get("message", {}).get("thinking") or "" for x in chunks)
                verify_seat(s.seat, thought)
                assert s.model.cloud or not thought
                # The agent needs the answer and tool calls, not private reasoning.
                for x in chunks:
                    x.get("message", {}).pop("thinking", None)
                response = b"".join(json.dumps(x, ensure_ascii=False).encode() + b"\n" for x in chunks)
                assert chunks[-1]["done"] and chunks[-1]["done_reason"] == "stop"
                assert type(chunks[-1]["eval_count"]) is int and chunks[-1]["eval_count"] >= 0
                calls = [t["function"]["name"] for x in chunks for t in x.get("message", {}).get("tool_calls", [])]
                # One returned draft may be corrected once.
                assert calls in (([["oaa_open"]], [[last]], [[last], []], [[]]) if report or asked else ([["oaa_office"]], [[]]))[index]
                s.finished = not calls
                meta.update(size=size, vram=vram, calls=calls, eval=chunks[-1].get("eval_count"))
                s.lock.release()
            elif self.path == "/api/tags":
                response = json.dumps({"models": [s.model.installed()]}).encode()
            else:
                origin(json.loads(response), s.model.cloud and self.path == "/api/show")
            self.send_response(200)
            self.send_header("Content-Type", content)
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)
        except Exception as exc:
            s.failed = traceback.extract_tb(exc.__traceback__)[-1].lineno
            self.send_error(403)


def start(seat, model, gate, kind="report", notice=NOTICE):
    s = ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
    s.seat, s.model, s.gate, s.kind, s.notice = seat, model, gate, kind, notice
    s.lock = threading.Lock()
    s.logs = []
    s.finished = False
    s.failed = None
    threading.Thread(target=s.serve_forever, kwargs={"poll_interval": .1}, daemon=True).start()
    return s
