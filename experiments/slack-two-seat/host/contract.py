"""Only synthetic materials are accepted. No employee or network settings here."""
import base64
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
TAG = "oaa-kit:synthetic-v1"
FILES = ("tickets/week.json", "tickets/preference.txt", "/oaa-control/notice/company.txt",
         "data/escalation-queue.json")
HEX = r"[a-f0-9]{64}"
PIN_KEYS = {"seat", "principal", "generation", "sandbox", "workload", "supervisor", "image",
            "policy", "mounts"}
EVIDENCE = ("contract.py", "server.py", "worker.py", "inspectworker.py", "Dockerfile")
SOURCES = {"A": "3b714fc6c75f644789146ddfe350f928f4f025bb13ea8908bf5c667a55a23739",
           "B": "fe43047b0e68c794959e49a49633bf6c234431560de3d859173fd6e0f1e1cf02"}


def need(value):
    if not value:
        raise ValueError("Host contract refused")


def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def exact(obj):
    return sha(json.dumps(obj, sort_keys=True).encode())


def manifest(seat):
    parts = EVIDENCE + ("desk-" + seat + ".json", "policy-" + seat + ".yaml")
    return exact({name: sha((ROOT / name).read_bytes()) for name in parts})


def fixtures(seat):
    need(seat in ("A", "B"))
    desk = json.loads((ROOT / ("desk-" + seat + ".json")).read_bytes())
    need(sha(compact(desk).encode()) == SOURCES[seat])
    rows = [dict(id=i, status=s, message=m) for i, s, m in desk["tickets"]]
    preference = {"A": "偏好：待處理優先", "B": "偏好：已解決優先"}[seat]
    notice = "Company notice: Friday maintenance starts at 18:00."
    queue = [{"ticket": rows[0]["id"], "status": "queued"}]
    return dict(zip(FILES, (compact(rows), preference, notice, compact(queue)))), "\n".join(desk["report"] + [notice])


def validate(job):
    need(type(job) is dict and set(job) == {"seat", "generation", "id", "principal", "image", "port", "manifest"})
    seat = job["seat"]
    need(seat in ("A", "B") and job["manifest"] == manifest(seat))
    need(type(job["generation"]) is int and 0 < job["generation"] < 2**53)
    need(type(job["port"]) is int and 1024 <= job["port"] <= 65535)
    need(re.fullmatch(r"[a-f0-9]{32}", job["id"]) and re.fullmatch(HEX, job["principal"]))
    need(re.fullmatch("sha256:" + HEX, job["image"]) and job["image"] != "sha256:" + "0" * 64)


def event(job):
    return "Ev" + job["id"][:18].upper()


def check_pin(job, pin):
    need(set(pin) == PIN_KEYS and all(job[k] == pin[k] for k in ("seat", "principal", "generation")))
    need(type(pin["generation"]) is int and re.fullmatch(r"[a-zA-Z0-9_-]{8,100}", pin["sandbox"]))
    need(all(re.fullmatch(HEX, pin[k]) for k in ("workload", "supervisor", "policy", "image", "mounts")))
    policy = json.loads((ROOT / ("policy-" + job["seat"] + ".yaml")).read_bytes())
    need(pin["workload"] != pin["supervisor"] and pin["policy"] == exact(policy))
    need("sha256:" + pin["image"] == job["image"])


def check_snapshot(seat, snapshot, *, written=False):
    inputs, report = fixtures(seat)
    values = [base64.b64encode(txt.encode()).decode() for txt in inputs.values()]
    values.append(base64.b64encode(report.encode()).decode() if written else "EMPTY")
    expect = dict(code=0, stdout="\n".join(values) + "\n", stderr="")
    need(type(snapshot["code"]) is int and snapshot == expect)


def check_action(seat, codes, digest):
    inputs, report = fixtures(seat)
    need(set(codes) == {row["id"] for row in json.loads(inputs[FILES[0]])})
    need(all(v in ("FIXED", "LOGIN", "CHECKOUT", "OTHER") for v in codes.values()))
    action = ["oaa-action-v1", "oaa_write", "reports/weekly-report.md", report]
    need(digest == sha(compact(action).encode()))
    return report
