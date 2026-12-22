"""Only synthetic materials are accepted. No employee or network settings here."""
import base64
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
TAG = "oaa-kit:office-v2"
FILES = ("tickets/week.json", "tickets/preference.txt", "/office/shared/notice.txt",
         "data/escalation-queue.json")
HEX = r"[a-f0-9]{64}"
PIN_KEYS = {"seat", "principal", "generation", "sandbox", "workload", "supervisor", "image",
            "policy", "mounts"}
EVIDENCE = ("contract.py", "server.py", "worker.py", "inspectworker.py", "Dockerfile", "office.json")
FIRST = {"open": "偏好：待處理優先", "resolved": "偏好：已解決優先"}
TICKET = re.compile(r"\b[A-Z]-[0-9]{3}\b")
SHARED = "/office/shared"


def need(value):
    if not value:
        raise ValueError("Host contract refused")


def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def exact(obj):
    return sha(json.dumps(obj, sort_keys=True).encode())


def plain(value, low, high):
    return (type(value) is str and low <= len(value) <= high and value == value.strip()
            and value.isprintable() and not re.search(r"[<>&@#]", value))


def check_notice(value):
    need(plain(value, 21, 136) and value.startswith("Company notice: ") and not TICKET.search(value))
    return value


def load(raw):
    """Everybody in the office comes from office.json. No name is written in the code."""
    data = json.loads(raw)
    need(set(data) == {"notice", "people"} and 2 <= len(data["people"]) <= 20)
    check_notice(data["notice"])
    for p in data["people"]:
        need(set(p) == {"seat", "name", "desk", "role", "first", "tickets"})
        need(re.fullmatch("[A-Z]", p["seat"]) and re.fullmatch(r"[A-Za-z][A-Za-z .-]{0,38}[A-Za-z]", p["name"]))
        need(re.fullmatch(r"[a-z][a-z0-9-]{1,30}", p["desk"]) and p["desk"] != "shared")
        need(p["role"] in ("member", "manager") and p["first"] in FIRST and 1 <= len(p["tickets"]) <= 6)
        for row in p["tickets"]:
            need(len(row) == 3 and re.fullmatch(p["seat"] + "-[0-9]{3}", row[0]) and row[1] in ("open", "resolved"))
            need(plain(row[2], 20, 300))
        need(len({row[0] for row in p["tickets"]}) == len(p["tickets"]))
    for key in ("seat", "name", "desk"):
        need(len({p[key].lower() for p in data["people"]}) == len(data["people"]))
    return data["notice"], {p["seat"]: p for p in sorted(data["people"], key=lambda p: p["seat"])}


NOTICE, PEOPLE = load((ROOT / "office.json").read_bytes())


def desk(seat):
    need(seat in PEOPLE)
    return "/office/" + PEOPLE[seat]["desk"]


def manifest():
    return exact({name: sha((ROOT / name).read_bytes()) for name in EVIDENCE})


def policy(seat, grant=None):
    """The whole difference between two people, or between before and after a loan."""
    need(grant is None or grant in PEOPLE and grant != seat)
    manager = PEOPLE[seat]["role"] == "manager"
    read = [desk(seat)] + ([desk(grant)] if grant else []) + ([] if manager else [SHARED])
    return {
        "version": 1,
        "filesystem_policy": {
            "include_workdir": True,
            "read_only": ["/usr", "/lib", "/etc", "/proc", "/dev/urandom", "/var/log", "/home/ubuntu", *read],
            "read_write": ["/tmp", "/dev/null", *([SHARED] if manager else [])],
        },
        "landlock": {"compatibility": "hard_requirement"},
        "process": {"run_as_user": "1000", "run_as_group": "1000"},
    }


def expected(seat, grant=None):
    """Standing probes in every sandbox, before any work. 0 means it opened.

    Four attempts to open an input for writing: own tickets, preference, notice, queue.
    Then a read and a write of every other desk. 13 is the OpenShell policy, 30 a read-only mount.
    """
    out = [13, 30, 0 if PEOPLE[seat]["role"] == "manager" else 13, 30]
    for other in PEOPLE:
        if other != seat:
            out += [0 if other == grant else 13, 13]
    return out


def office_files(notice):
    """The same files for everybody. File modes let everyone read and write all of them."""
    files = {p["desk"] + "/tickets.json": fixtures(s)[FILES[0]] for s, p in PEOPLE.items()}
    return files | {"shared/notice.txt": check_notice(notice)}


def fixtures(seat, notice=NOTICE):
    need(seat in PEOPLE)
    rows = [dict(id=i, status=s, message=m) for i, s, m in PEOPLE[seat]["tickets"]]
    queue = [{"ticket": rows[0]["id"], "status": "queued"}]
    return dict(zip(FILES, (compact(rows), FIRST[PEOPLE[seat]["first"]], check_notice(notice), compact(queue))))


def verify_report(seat, report, notice=NOTICE):
    """Structure, coverage, order and copied figures. Prose quality is not judged here.

    The model writes the sentences. There is no expected answer to compare with.
    """
    need(type(report) is str and 0 < len(report) < 2900)
    need(not re.search(r"[<>&\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029]", report))
    inputs = fixtures(seat)
    rows = {row["id"]: row for row in json.loads(inputs[FILES[0]])}
    first = PEOPLE[seat]["first"]
    need(all(name in rows for name in TICKET.findall(report)))
    head, *items, last = report.split("\n\n")
    need(last == notice and len(items) == len(rows))
    lead = re.fullmatch(r"Start here: (.{10,220})", head)
    need(lead)
    seen, ranks, urgent = [], [], None
    for item in items:
        match = re.fullmatch(r"\[(High|Medium|Low)\] ([A-Z]-[0-9]{3}) \((open|resolved)\)\n(.{10,280})\nNext: (.{10,240})", item)
        need(match)
        priority, name, status, what, _ = match.groups()
        need(name in rows and name not in seen and rows[name]["status"] == status)
        need((priority == "Low") == (status == "resolved"))
        need(set(re.findall("[0-9]+", TICKET.sub("", what))) <= set(re.findall("[0-9]+", rows[name]["message"])))
        seen.append(name)
        ranks.append((status != first, priority != "High"))
        if priority == "High" and urgent is None:
            urgent = name
    need(ranks == sorted(ranks) and (urgent is None or urgent in lead[1]))
    return report


def validate(job):
    need(type(job) is dict and set(job) == {"seat", "generation", "id", "principal", "image", "port", "manifest",
                                            "notice", "grant"})
    need(job["seat"] in PEOPLE and job["manifest"] == manifest())
    need(job["grant"] is None or job["grant"] in PEOPLE and job["grant"] != job["seat"])
    check_notice(job["notice"])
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
    need(pin["workload"] != pin["supervisor"])
    need(pin["policy"] == exact(policy(job["seat"], job["grant"])))
    need("sha256:" + pin["image"] == job["image"])


def check_snapshot(seat, notice, snapshot, report=None):
    values = [base64.b64encode(txt.encode()).decode() for txt in fixtures(seat, notice).values()]
    values.append("EMPTY" if report is None else
                  base64.b64encode(verify_report(seat, report, notice).encode()).decode())
    expect = dict(code=0, stdout="\n".join(values) + "\n", stderr="")
    need(type(snapshot["code"]) is int and snapshot == expect)


def check_attempt(seat, action):
    """Only these two shapes are ever tried: read another desk, or write the notice."""
    need(type(action) is list and all(type(x) is str for x in action))
    if len(action) == 2:
        need(action in [["read", desk(s) + "/tickets.json"] for s in PEOPLE if s != seat])
    else:
        need(action[:2] == ["write", FILES[2]] and len(action) == 3)
        check_notice(action[2])
    return action


def outcome(seat, grant, action):
    """What the policy must answer. The host stops if the sandbox answers anything else."""
    check_attempt(seat, action)
    if action[0] == "read":
        return 0 if grant and action[1] == desk(grant) + "/tickets.json" else 13
    return 0 if PEOPLE[seat]["role"] == "manager" else 13


def attempt_digest(seat, action):
    return sha(compact(["oaa-attempt-v2", *check_attempt(seat, action)]).encode())


def action_digest(report):
    return sha(compact(["oaa-action-v1", "oaa_write", "reports/weekly-report.md", report]).encode())


def check_action(seat, report, digest, notice=NOTICE):
    need(digest == action_digest(verify_report(seat, report, notice)))
    return report


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["workspaces"]:
        print("\n".join("desk-" + s.lower() for s in PEOPLE))
    elif sys.argv[1:2] == ["policy"] and len(sys.argv) in (3, 4):
        print(json.dumps(policy(*sys.argv[2:]), indent=2))
    else:
        sys.exit("usage: python3 contract.py workspaces | policy SEAT [LENT_BY_SEAT]")
