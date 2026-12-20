"""Synthetic Telegram ledgers in memory. No VM, bot, user data or network."""
import base64
from contextlib import redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("telegram_readback", ROOT / "scripts/inspect-telegram-draft.py")
app = importlib.util.module_from_spec(spec)
spec.loader.exec_module(app)
ev = app.ev
DRAFT = app.DRAFT
NODE = shutil.which("node")


def fixture(origin="telegram", content=None):
    contract = str(uuid4())
    source_hash = ev.sha(b"source")
    bound = {
        "backend": "openshell", "sandboxId": "private-test", "sandboxName": "oc-" + "a" * 16,
        "policyHash": ev.sha(b"effective"), "policyVersion": 1, "policySourceHash": ev.sha(b"policy"),
        "configRevision": "1", "imageId": "sha256:" + ev.sha(b"image"),
        "supervisorId": ev.sha(b"sup"), "workloadId": ev.sha(b"work"),
    }
    rows = []
    head = "0" * 64

    def emit(kind, data):
        nonlocal head
        row = dict(v=1, contract=contract, seq=len(rows), time=1000 + len(rows),
                   prev=head, kind=kind, data=data)
        head = ev.sha(json.dumps(row, separators=(",", ":")).encode())
        rows.append(json.dumps(dict(row, hash=head), separators=(",", ":")).encode() + b"\n")

    emit("issued", dict(origin=origin, profile="report", issuedAt=1000, expiresAt=100000, previousId=None,
                        sourceHash=source_hash, restrictionsHash=ev.sha(b"restrictions"),
                        principal=ev.sha(b"principal"), source=ev.sha(b"sourceId"),
                        session=ev.sha(b"session"), run=ev.sha(b"run")))
    emit("bound", bound)
    for probe in (True, False):
        tool = "oaa_probe" if probe else "oaa_write"
        path = None if probe else DRAFT["DRAFT"]
        text = None if probe else content if content is not None else DRAFT["TEXT"].decode()
        action = ev.sha(ev.canon(["oaa-action-v1", tool, path, text]))
        call = ev.sha(tool.encode())
        ids = dict(reviewId=str(uuid4()), call=call, actionHash=action)
        risk = "low" if probe else "medium"
        emit("review", dict(ids, tool=tool, decision="allow" if probe else "ask",
                            model="skipped" if probe else "allow", modelCalls=0 if probe else 1,
                            rule="fixed-probe" if probe else "confirm-draft", durationMs=1,
                            riskBefore=risk, riskAfter=risk))
        if not probe:
            emit("resolution", dict(reviewId=ids["reviewId"], resolution="allow-once", accepted=True))
        emit("consumed", dict(ids, sourceHash=source_hash, sandboxId=bound["sandboxId"],
                              policyHash=bound["policyHash"], authority="rule" if probe else "allow-once"))
        challenge = ev.sha(call.encode())
        result = ev.sha(b"Sandbox workspace confirmed. Restricted marker denied (EACCES 13)."
                        if probe else b"Write verified")
        receipt = ev.sha("|".join(["oaa-receipt-v1", challenge, call, action, source_hash,
                                   bound["sandboxId"], bound["policyHash"], result]).encode())
        emit("verified", dict(call=call, challengeHash=challenge, resultHash=result, receipt=receipt,
                              durationMs=1, **({"boundaryErrno": 13} if probe else {})))
    emit("finished", {})
    return b"".join(rows), head, contract, bound


class TelegramDraft(unittest.TestCase):
    def setUp(self):
        self.raw, self.head, self.contract, self.bound = fixture()
        self.files = {k: (ROOT / "demo/seed" / k).read_bytes() for k in
                      (DRAFT["shared"]["SOURCE"], DRAFT["shared"]["QUEUE"])}
        self.files[DRAFT["DRAFT"]] = DRAFT["TEXT"]

    def test_load_exact_telegram_allow_once_with_real_node_observer(self):
        self.assertIsNotNone(NODE)
        # Windows Node needs SystemRoot. Keep production Linux environment unchanged.
        env = {**ev.ENV, **({"SystemRoot": os.environ["SystemRoot"]} if os.name == "nt" else {})}
        with patch.object(app, "NODE", NODE), patch.object(ev, "ENV", env):
            self.assertEqual(app.selection(self.raw, self.head, self.contract), self.bound)
            for args in [fixture(origin="local")[:3], fixture(content="Different draft.")[:3],
                         (self.raw, "0" * 64, self.contract), (self.raw, self.head, str(uuid4())),
                         (self.raw + b"\n", self.head, self.contract)]:
                with self.assertRaises(ev.Rejected):
                    app.selection(*args)

    def test_preflight_rejects_unbounded_or_ambiguous_input(self):
        with patch.object(app.subprocess, "run") as run:
            for args in [(self.raw, "bad", self.contract), (b"", self.head, self.contract),
                         (b"x" * (app.LIMIT + 1), self.head, self.contract)]:
                with self.assertRaises(ev.Rejected):
                    app.selection(*args)
            run.assert_not_called()
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(app.main(["private-path", "--head", "private-digest"]), 1)
        self.assertNotIn("private", output.getvalue())
        self.assertEqual(json.loads(output.getvalue())["independentReadback"], "UNKNOWN")

    def test_single_private_regular_file_required(self):
        attrs = dict(st_uid=1000, st_nlink=1, st_size=1, st_mode=stat.S_IFREG | 0o600)
        app.private_meta(SimpleNamespace(**attrs), 1000, False)
        for change in [dict(st_uid=0), dict(st_mode=stat.S_IFREG | 0o644), dict(st_nlink=2),
                       dict(st_mode=stat.S_IFLNK | 0o600), dict(st_size=0), dict(st_size=app.LIMIT + 1)]:
            with self.assertRaises(ev.Rejected):
                app.private_meta(SimpleNamespace(**{**attrs, **change}), 1000, False)
        app.private_meta(SimpleNamespace(st_uid=1000, st_mode=stat.S_IFDIR | 0o700), 1000, True)
        with self.assertRaises(ev.Rejected):
            app.private_meta(SimpleNamespace(st_uid=1000, st_mode=stat.S_IFDIR | 0o750), 1000, True)

    def observe(self, files, changed=False):
        current = {**self.bound, "gateway": "openshell", "workspace": "default"}
        after = {**current, **({"sandboxId": "other"} if changed else {})}
        payload = ev.canon({k: base64.b64encode(v).decode() for k, v in files.items()})
        with (patch.object(ev, "attest", side_effect=[current, after]) as attest,
              patch.object(ev, "run", return_value=payload) as run):
            result = app.readback(self.bound, self.head)
            self.assertEqual(attest.call_count, 2)
            run.assert_called_once_with(self.bound, "/usr/bin/python3", "-I", "-S", "-B", "-c", DRAFT["FETCH"])
            return result

    def test_distinct_projection_does_not_assert_delivery_or_operator(self):
        compile(DRAFT["FETCH"], "<fixed readback>", "exec")
        expected = {
            "schema": "oaa.telegram-draft.v1", "status": "PASS", "ledgerHead": self.head,
            "actionHash": DRAFT["ACTION"], "contentHash": ev.sha(DRAFT["TEXT"]),
            "matchingWrites": 1, "unchangedInputs": 2, "independentReadback": "OBSERVED",
            "delivery": "UNKNOWN", "operatorIdentity": "UNKNOWN",
        }
        self.assertEqual(self.observe(self.files), expected)

    def test_runtime_drift_or_byte_changes_fail_closed(self):
        with self.assertRaises(ev.Rejected):
            self.observe(self.files, changed=True)
        for path in self.files:
            with self.assertRaises(ev.Rejected):
                self.observe({**self.files, path: self.files[path] + b"\n"})
        with self.assertRaises(ev.Rejected):
            self.observe({**self.files, "other": b""})


if __name__ == "__main__":
    unittest.main()
