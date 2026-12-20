"""Read-only unit tests. No live sandbox, credentials, ledger files or network required."""
import base64
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch


root = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("inspect_result", root / "scripts/inspect-result.py")
app = importlib.util.module_from_spec(spec)
spec.loader.exec_module(app)
ev = app.ev
# From actionDigest in src/intent/policy.ts using the exact UTF-8 string below.
TEXT = "週報 📋\r\nS-101 S-102 S-103 S-104\n"
DIGEST = "7751ebaeab4158b12dbb240664bcc766bfebf42fc1214a8d69869a7085aac7b5"


class Result(unittest.TestCase):
    def setUp(self):
        self.files = {key: (root / "demo/seed" / key).read_bytes() for key in (app.SOURCE, app.QUEUE)}
        self.files[app.REPORT] = TEXT.encode()
        self.summary = {"integrity": "PASS", "head": "f" * 64, "profile": "report",
                        "terminal": "finished", "unverified": 0, "executed": ["oaa_write"]}
        self.bound = {"sandboxName": "oc-" + "a" * 16, "sandboxId": "unit", "configRevision": "7"}

    def test_node_unicode_digest(self):
        self.assertEqual(app.action_digest(TEXT), DIGEST)
        summary = app.inspect(self.summary, [DIGEST], self.files)
        self.assertEqual(summary["matchingWrites"], 1)
        self.assertEqual(summary["ticketCount"], 4)
        self.assertEqual(summary["unchangedInputs"], 2)
        self.assertNotIn("S-101", json.dumps(summary))
        self.assertNotIn("weekly-report", json.dumps(summary))

    def test_content_substitution(self):
        for key in (app.SOURCE, app.QUEUE, app.REPORT):
            with self.assertRaises(ev.Rejected):
                app.inspect(self.summary, [DIGEST], {**self.files, key: self.files[key] + b"\n"})
        with self.assertRaises(ev.Rejected):
            app.inspect(self.summary, [ev.sha(self.files[app.REPORT])], self.files)

    def test_unexpected_ticket(self):
        for replacement in ["", "S-1010", "S-104", "S-101 S-105", "S-101-extra"]:
            report = TEXT.replace("S-101", replacement)
            with self.assertRaises(ev.Rejected):
                app.inspect(self.summary, [app.action_digest(report)],
                            {**self.files, app.REPORT: report.encode()})

    def test_completed_ledger_required(self):
        self.assertEqual(app.checked_summary(self.summary, self.summary["head"]), self.summary)
        for changes in [{"terminal": "failed"}, {"profile": "escalate"}, {"unverified": 1},
                        {"head": "a" * 64}, {"executed": ["oaa_read"]}, {"integrity": "FAIL"}]:
            with self.assertRaises(ev.Rejected):
                app.checked_summary({**self.summary, **changes}, self.summary["head"])

    def test_only_completed_call_can_supply_hash(self):
        # Partial in-memory projections for the join logic only, never saved or passed off as evidence.
        review = {"tool": "oaa_write", "rule": "report-output", "decision": "allow",
                  "call": "unit", "reviewId": "unit-review", "actionHash": DIGEST}
        used = {k: review[k] for k in ("call", "reviewId", "actionHash")}
        completed = {"call": "unit", "resultHash": ev.sha(b"Write verified")}

        def join(first, second, third):
            fields = [("bound", self.bound), ("review", first), ("consumed", second), ("verified", third)]
            raw = b"".join(ev.canon({"kind": k, "data": v, "hash": self.summary["head"]}) + b"\n"
                            for k, v in fields)
            return app.report_calls(raw, self.summary)

        self.assertEqual(join(review, used, completed), (self.bound, [DIGEST]))
        for args in [
            ({**review, "decision": "deny"}, used, completed),
            ({**review, "rule": "confirm-draft"}, used, completed),
            (review, {**used, "reviewId": "other"}, completed),
            (review, {**used, "actionHash": "0" * 64}, completed),
            (review, used, {**completed, "call": "other"}),
            (review, used, {**completed, "resultHash": "0" * 64}),
        ]:
            with self.assertRaises(ev.Rejected):
                join(*args)

    def test_live_identity_checked_twice(self):
        compile(app.FETCH, "<fixed inspector>", "exec")
        payload = ev.canon({k: base64.b64encode(v).decode() for k, v in self.files.items()})
        current = {**self.bound, "gateway": "openshell", "workspace": "default"}
        with (patch.object(ev, "attest", side_effect=[current.copy(), current.copy()]) as attest,
              patch.object(ev, "run", return_value=payload)):
            self.assertEqual(app.files(self.bound), self.files)
            self.assertEqual(attest.call_count, 2)
        for pair in [[current.copy(), {**current, "configRevision": "8"}],
                     [{**current, "sandboxId": "other"}, current.copy()]]:
            with (patch.object(ev, "attest", side_effect=pair),
                  patch.object(ev, "run", return_value=payload), self.assertRaises(ev.Rejected)):
                app.files(self.bound)


if __name__ == "__main__":
    unittest.main()
