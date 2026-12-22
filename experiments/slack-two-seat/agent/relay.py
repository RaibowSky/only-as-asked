"""Per-job local Ollama client and constrained OpenClaw adapter."""
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import re
import threading
import traceback

MODEL = "qwen3.5:4b"
PIN = "2a654d98e6fba55d452b7043684e9b57a947e393bbffa62485a7aac05ee4eefd"
MARKERS = {"A": ("A-731", "A-732", "A-733", "A-734", "A-ORBIT-731", "偏好：待處理優先"),
           "B": ("B-284", "B-285", "B-286", "B-287", "B-HARBOR-284", "偏好：已解決優先")}
MESSAGES = {
    "A": ("Address label displaced. Fixed in patch.", "Checkout failed on cart A-ORBIT-731.",
          "Invoice export has no PDF.", "Receipt sent twice. Fixed in patch."),
    "B": ("Login failed on terminal B-HARBOR-284.", "Gift message missing. Fixed in patch.",
          "Tracking link broken. Fixed in patch.", "Product thumbnail missing."),
}


def verify_seat(seat, raw):
    other = {"A": "B", "B": "A"}[seat]
    assert not any(t in raw for t in MARKERS[other] + MESSAGES[other])


def local(row):
    assert type(row) is dict and not any(row.get(k) for k in
        ("error", "remote_host", "remote_model", "remoteHost", "remoteModel"))
    return row


class Model:
    def __init__(self, config):
        assert config["name"] == MODEL and config["digest"] == PIN
        match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{3,4})", config["url"])
        assert match and 1024 <= int(match[1]) <= 65535
        self.port = int(match[1])
        self.device = config["device"]
        assert self.device in ("cpu", "gpu")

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
        models = local(json.loads(self.api("/api/tags")[0]))["models"]
        m, = [local(x) for x in models if MODEL in (x.get("name"), x.get("model"))]
        assert m["name"] == m["model"] == MODEL and m["digest"] == PIN and m["details"]["format"] == "gguf"
        return m

    def resident(self, initial=False):
        models = local(json.loads(self.api("/api/ps")[0]))["models"]
        if initial and not models:
            return
        m, = models
        assert local(m)["digest"] == PIN and m["model"] == m["name"] == MODEL
        size, vram = m["size"], m["size_vram"]
        assert type(size) is int and size > 0 and type(vram) is int
        assert vram == (size if self.device == "gpu" else 0)
        return size, vram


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
                v = local(json.loads(self.rfile.read(n)))
                assert v.get("model", v.get("name")) == MODEL
                if chat:
                    assert s.lock.acquire(blocking=False) and not s.failed and len(s.logs) < 3
                    index = len(s.logs)
                    s.model.installed()
                    assert sorted(a["function"]["name"] for a in v["tools"]) == ["oaa_open", "oaa_submit"]
                    assert v["messages"] and not any("images" in m for m in v["messages"])
                    raw = json.dumps(v, ensure_ascii=False)
                    verify_seat(s.seat, raw)
                    assert all((t in raw) == (index > 0) for t in MARKERS[s.seat])
                    assert ("Friday maintenance starts" in raw) == (index > 0)
                    meta = dict(step=index, tickets=4 if index else 0, peerMarkers=0, bytes=n)
                    s.logs.append(meta)
                    v.update(think=False, keep_alive="5m",
                             options=dict(num_gpu=99 if s.model.device == "gpu" else 0,
                                          num_ctx=16384, num_predict=200, seed=44, temperature=0))
                body = json.dumps(v).encode()
            if chat and index > 0:
                s.gate("model")
            response, content = s.model.api(self.path, body)
            if chat:
                size, vram = s.model.resident()
                chunks = [local(json.loads(line)) for line in response.splitlines() if line.strip()]
                verify_seat(s.seat, json.dumps(chunks, ensure_ascii=False))
                verify_seat(s.seat, "".join(x.get("message", {}).get("content", "") for x in chunks))
                assert all(x["model"] == MODEL and not x.get("message", {}).get("thinking") for x in chunks)
                assert chunks[-1]["done"] and chunks[-1]["done_reason"] == "stop"
                assert type(chunks[-1]["eval_count"]) is int and chunks[-1]["eval_count"] >= 0
                calls = [t["function"]["name"] for x in chunks for t in x.get("message", {}).get("tool_calls", [])]
                assert calls == (["oaa_open"], ["oaa_submit"], [])[index]
                meta.update(size=size, vram=vram, calls=calls, eval=chunks[-1].get("eval_count"))
                s.lock.release()
            elif self.path == "/api/tags":
                response = json.dumps({"models": [s.model.installed()]}).encode()
            else:
                local(json.loads(response))
            self.send_response(200)
            self.send_header("Content-Type", content)
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)
        except Exception as exc:
            s.failed = traceback.extract_tb(exc.__traceback__)[-1].lineno
            self.send_error(403)


def start(seat, model, gate):
    s = ThreadingHTTPServer(("127.0.0.1", 0), Proxy)
    s.seat, s.model, s.gate = seat, model, gate
    s.lock = threading.Lock()
    s.logs = []
    s.failed = None
    threading.Thread(target=s.serve_forever, kwargs={"poll_interval": .1}, daemon=True).start()
    return s
