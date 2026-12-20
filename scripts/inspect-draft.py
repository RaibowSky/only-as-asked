#!/usr/bin/env python3
"""Read back a single, fixed synthetic approval in an independently selected sandbox."""
import argparse
import base64
import json
from pathlib import Path
import runpy
import subprocess
import sys

shared = runpy.run_path(str(Path(__file__).with_name("inspect-result.py")))
ev = shared["ev"]
DRAFT = "reports/escalation-draft.md"
TEXT = b"Synthetic escalation draft for human review."
ACTION = ev.sha(ev.canon(["oaa-action-v1", "oaa_write", DRAFT, TEXT.decode("ascii")]))
# The script has exactly one constant output path for this test.
FETCH = shared["FETCH"].replace('"reports/weekly-report.md"', '"reports/escalation-draft.md"')


def selection(raw, head):
    summary = shared["check_ledger"](raw, head)
    ev.require(summary["head"] == head and summary["approved"] == 1 and
               summary["executed"] == ["oaa_probe", "oaa_write"] and
               summary["dispatched"] == summary["verified"] == 2, "workflow")
    events = [ev.decode(line) for line in raw.splitlines()]
    ev.require([r["kind"] for r in events] == [
        "issued", "bound", "review", "consumed", "verified",
        "review", "resolution", "consumed", "verified", "finished"], "order")
    origin, bound, _, _, probe, review, resolution, consumed, receipt, _ = [
        r["data"] for r in events]
    ev.require(origin["origin"] == "local" and probe["boundaryErrno"] == 13, "probe")
    ev.require(review["tool"] == "oaa_write" and review["rule"] == "confirm-draft" and
               review["decision"] == "ask" and review["actionHash"] == ACTION, "draft")
    ev.require(resolution["resolution"] == consumed["authority"] == "allow-once" and
               resolution["accepted"] is True and consumed["actionHash"] == ACTION and
               review["reviewId"] == resolution["reviewId"] == consumed["reviewId"] and
               review["call"] == consumed["call"] == receipt["call"] and
               receipt["resultHash"] == ev.sha(b"Write verified"), "grant")
    return bound


def inspect(bound, head):
    shared["confirm_identity"](bound)
    raw = ev.run(bound, "/usr/bin/python3", "-I", "-S", "-B", "-c", FETCH)
    shared["confirm_identity"](bound)
    ev.require(len(raw) <= 200000, "size")
    result = ev.decode(raw)
    expected = {DRAFT: TEXT}
    for key in (shared["SOURCE"], shared["QUEUE"]):
        expected[key] = (ev.ROOT / "demo/seed" / key).read_bytes()
    ev.require(set(result) == set(expected) and
               all(base64.b64decode(result[key], validate=True) == data
                   for key, data in expected.items()), "unexpected bytes")
    return {"schema": "oaa.draft.v1", "status": "PASS", "ledgerHead": head,
            "actionHash": ACTION, "contentHash": ev.sha(TEXT), "matchingWrites": 1,
            "unchangedInputs": 2}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ledger", type=Path)
    parser.add_argument("--head", required=True)
    args = parser.parse_args()
    try:
        ev.guard()
        bound = selection(shared["ledger_bytes"](args.ledger), args.head)
        print(ev.canon(inspect(bound, args.head)).decode("ascii"))
        return 0
    except (ev.Rejected, ValueError, KeyError, OSError, AttributeError, IndexError,
            TypeError, subprocess.SubprocessError):
        print(json.dumps({"status": "FAIL"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
