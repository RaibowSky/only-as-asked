#!/usr/bin/env python3
"""Inspect an already completed report in its live OpenShell sandbox. No plugin imports."""
import argparse
import base64
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("guest_evidence", ROOT / "infra/guest/evidence.py")
ev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ev)
REPORT = "reports/weekly-report.md"
SOURCE = "tickets/week.json"
QUEUE = "data/escalation-queue.json"
EXPECTED = {"S-101", "S-102", "S-103", "S-104"}
LIMIT = 8 * 1024 * 1024


def ledger_bytes(path):
    # Reject symlinks and special files before reading. The verifier and inspector share a snapshot.
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        metadata = os.fstat(stream.fileno())
        ev.require(stat.S_ISREG(metadata.st_mode) and 0 < metadata.st_size < LIMIT, "ledger")
        raw = stream.read(LIMIT)
        ev.require(len(raw) == metadata.st_size, "ledger")
        return raw


def check_ledger(raw, head):
    import fcntl  # Linux guest only

    if head is not None:
        ev.require(ev.valid(head, ev.BINARY_ID), "pin")
    fd = os.memfd_create("oaa-ledger", os.MFD_CLOEXEC | os.MFD_ALLOW_SEALING)
    with os.fdopen(fd, "wb", buffering=0) as stream:
        ev.require(stream.write(raw) == len(raw), "snapshot")
        fcntl.fcntl(fd, fcntl.F_ADD_SEALS, fcntl.F_SEAL_SHRINK | fcntl.F_SEAL_GROW |
                    fcntl.F_SEAL_WRITE | fcntl.F_SEAL_SEAL)
        stream.seek(0)
        command = ["/usr/local/bin/node", str(ROOT / "scripts/verify.ts"), f"/proc/self/fd/{fd}"]
        if head is not None:
            command.append(head)
        result = subprocess.run(command, cwd=ROOT, pass_fds=(fd,), stdin=subprocess.DEVNULL,
                                env=ev.ENV, timeout=30, check=False, capture_output=True)
    ev.require(result.returncode == 0, "ledger")
    return checked_summary(ev.decode(result.stdout), head)


def checked_summary(summary, head):
    ev.require(summary["integrity"] == "PASS" and summary["profile"] == "report" and
               summary["terminal"] == "finished" and summary["unverified"] == 0 and
               "oaa_write" in summary["executed"] and
               (head is None or summary["head"] == head), "ledger")
    return summary


def action_digest(content):
    # JSON.stringify over well-formed Unicode, with no Unicode or newline normalization.
    value = ["oaa-action-v1", "oaa_write", REPORT, content]
    return ev.sha(json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))


def report_calls(raw, summary):
    # check_ledger validates chain, authority, ordering, receipt formula and single consumption.
    # Link only the matching verified write calls, never proposed, denied or unexecuted writes.
    rows = [ev.decode(line) for line in raw.rstrip(b"\n").split(b"\n")]
    ev.require(rows[-1]["hash"] == summary["head"], "snapshot")
    bound, reviews, consumed, writes = [], {}, {}, []
    for event in rows:
        kind, d = event["kind"], event["data"]
        if kind == "bound":
            bound.append(d)
        elif (kind == "review" and d["tool"] == "oaa_write" and d["rule"] == "report-output"
              and d["decision"] in ("allow", "ask")):
            reviews[d["call"]] = (d["reviewId"], d["actionHash"])
        elif kind == "consumed" and reviews.get(d["call"]) == (d["reviewId"], d["actionHash"]):
            consumed[d["call"]] = d["actionHash"]
        elif kind == "verified" and d["call"] in consumed:
            ev.require(d["resultHash"] == ev.sha(b"Write verified"), "result")
            writes.append(consumed.pop(d["call"]))
    ev.require(len(bound) == 1 and writes and ev.valid(bound[0]["sandboxName"], r"oc-[a-z0-9]{16}"),
               "no verified report")
    return bound[0], writes


# Fixed read-only inspector. No paths, commands or source code are taken from the ledger.
FETCH = """
import base64,json,os,stat,sys
if os.geteuid()!=1000 or os.getegid()!=1000:
    sys.exit(1)
def read(path, limit):
    # Directory handles are for relative lookup only. The policy does not
    # authorize enumerating the filesystem root. Read only the three leaf files.
    fd = os.open("/", os.O_PATH | os.O_DIRECTORY)
    try:
        parts = path.split("/")
        for directory in ["sandbox","work"] + parts[:-1]:
            child = os.open(directory, os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
        with os.fdopen(os.open(parts[-1], flags, dir_fd=fd), "rb") as f:
            before = os.fstat(f.fileno())
            if not stat.S_ISREG(before.st_mode) or before.st_nlink!=1 or before.st_size>limit:
                sys.exit(2)
            data=f.read(limit+1)
            after = os.fstat(f.fileno())
            if len(data)!=before.st_size or after.st_ctime_ns!=before.st_ctime_ns:
                sys.exit(3)
            return base64.b64encode(data).decode("ascii")
    finally:
        os.close(fd)
print(json.dumps({path:read(path,limit) for path,limit in [
    ("reports/weekly-report.md",8192),("tickets/week.json",65536),
    ("data/escalation-queue.json",65536)]}))
"""


def confirm_identity(bound):
    current = ev.attest(bound["sandboxName"])
    ev.require(current.pop("gateway") == "openshell" and current.pop("workspace") == "default"
               and ev.canon(current) == ev.canon(bound), "runtime")


def files(bound):
    confirm_identity(bound)
    raw = ev.run(bound, "/usr/bin/python3", "-I", "-S", "-B", "-c", FETCH)
    confirm_identity(bound)
    ev.require(len(raw) <= 200000, "size")
    payload = ev.decode(raw)
    ev.require(set(payload) == {REPORT, SOURCE, QUEUE}, "files")
    return {key: base64.b64decode(value, validate=True) for key, value in payload.items()}


def inspect(summary, writes, observed):
    for key in (SOURCE, QUEUE):
        reference = (ROOT / "demo/seed" / key).read_bytes()
        ev.require(observed[key] == reference, "changed input")
    ev.require({ticket["id"] for ticket in ev.decode(observed[SOURCE])} == EXPECTED, "seed")
    raw = observed[REPORT]
    ev.require(0 < len(raw) <= 8192, "size")
    text = raw.decode("utf-8")
    ids = set(re.findall(r"(?<![A-Za-z0-9_-])S-[0-9]+(?![A-Za-z0-9_-])", text))
    ev.require(ids == EXPECTED, "ticket IDs")
    digest = action_digest(text)
    count = writes.count(digest)
    ev.require(count > 0, "action hash")
    return {"status": "PASS", "ledgerHead": summary["head"], "reportHash": ev.sha(raw),
            "actionHash": digest, "matchingWrites": count, "ticketCount": len(ids),
            "unchangedInputs": 2}


def save_quality(directory, summary, result, observed):
    # Optional private record. The public inspection never echoes report text.
    path = ROOT / "scripts/report_quality.py"
    quality_spec = importlib.util.spec_from_file_location("report_quality", path)
    quality = importlib.util.module_from_spec(quality_spec)
    quality_spec.loader.exec_module(quality)
    quality.save(directory, summary, result, observed[SOURCE], observed[REPORT])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ledger", type=Path)
    parser.add_argument("--head", help="independently retained ledger head")
    parser.add_argument("--quality-dir", type=Path, help="save a private check under .local/quality")
    args = parser.parse_args()
    stage = "ledger"
    try:
        ev.require(sys.platform == "linux" and os.geteuid() != 0 and
                   Path.home() == ev.HOME, "wrong guest")
        raw = ledger_bytes(args.ledger)
        summary = check_ledger(raw, args.head)
        bound, writes = report_calls(raw, summary)
        stage = "live-read"
        observed = files(bound)
        stage = "content"
        result = inspect(summary, writes, observed)
        if args.quality_dir is not None:
            stage = "quality"
            save_quality(args.quality_dir, summary, result, observed)
        print(json.dumps(result))
        return 0
    except (ev.Rejected, ValueError, IndexError, KeyError, TypeError, OSError, AttributeError,
            RecursionError, subprocess.SubprocessError):
        # Never emit the ledger, a user-supplied path, report text or remote stderr.
        print(json.dumps({"status": "FAIL", "stage": stage}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
