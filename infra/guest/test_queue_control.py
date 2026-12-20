"""Offline tests only. All OpenShell, Docker and guest operations are intercepted."""
from contextlib import ExitStack, redirect_stderr
from copy import deepcopy
import importlib.util
import io
from pathlib import Path
import stat
from types import SimpleNamespace
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("queue_control", Path(__file__).with_name("queue_control.py"))
qc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qc)
ev = qc.ev
RUN = "a" * 32
NAME = ev.probe_name("support", RUN)
IMAGE = "sha256:" + "b" * 64


def identity():
    source = ev.policy_source("support")
    return {
        "backend": "openshell", "gateway": "openshell", "workspace": "default",
        "sandboxName": NAME, "sandboxId": "test-queue-only", "policyVersion": 1,
        "configRevision": "18446744073709551615", "policyHash": ev.sha(ev.canon(ev.decode(source))),
        "policySourceHash": ev.sha(source), "imageId": IMAGE,
        "workloadId": "c" * 64, "supervisorId": "d" * 64,
    }


def in_memory(raw):
    return SimpleNamespace(lstat=lambda: SimpleNamespace(st_mode=stat.S_IFREG, st_size=len(raw)),
                           open=lambda mode: io.BytesIO(raw))


class QueueControl(unittest.TestCase):
    def setUp(self):
        # Use the real sandbox context manager for its ownership/cleanup logic. No executable
        # is run, and the temporary policy file disappears when the manager leaves its context.
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(redirect_stderr(io.StringIO()))
        self.calls = []
        self.stages = []
        self.inventory = []
        self.replaced = False
        self.corrupt = None
        self.started = False
        stack.enter_context(patch.object(qc.sys, "platform", "linux"))
        stack.enter_context(patch.object(qc.uuid, "uuid4", return_value=SimpleNamespace(hex=RUN)))
        stack.enter_context(patch.object(qc.time, "sleep"))
        stack.enter_context(patch.object(ev, "guard", return_value=IMAGE))
        stack.enter_context(patch.object(ev, "locked", return_value=ev.policy_source("support")))
        stack.enter_context(patch.object(ev, "call", side_effect=self.lint))
        stack.enter_context(patch.object(ev, "cli", side_effect=self.command))
        stack.enter_context(patch.object(ev, "detail", side_effect=self.detail))
        stack.enter_context(patch.object(ev, "run", side_effect=self.run_stage))
        self.attest = stack.enter_context(patch.object(ev, "attest", side_effect=self.attestation))

    def lint(self, *args):
        self.assertEqual(args[:3], (ev.OS, "policy", "lint"))
        self.assertEqual(Path(args[3]).read_bytes(), ev.policy_source("support"))
        return b""

    def command(self, *args, **kwargs):
        self.calls.append(args[:2])
        if args == ("sandbox", "list", "--output", "json"):
            return ev.canon({"sandboxes": self.inventory})
        if args[:2] == ("sandbox", "create"):
            self.assertFalse(self.started)
            self.assertEqual(args[2:7], ("--name", NAME, "--from", ev.IMAGE, "--detach"))
            self.assertIn("--no-auto-providers", args)
            self.started = True
        else:
            self.assertTrue(self.started)
            self.assertEqual(args, ("sandbox", "delete", NAME))
        return b""

    def detail(self, name):
        self.assertTrue(self.started)
        self.assertEqual(name, NAME)
        sid = "replacement" if self.replaced and self.stages else identity()["sandboxId"]
        return {"id": sid, "phase": "Ready", "current_policy_version": 1}

    def attestation(self, name, role, ip=None):
        self.assertEqual((name, role, ip), (NAME, "support", None))
        return identity()

    def run_stage(self, info, *args):
        self.assertEqual(info, identity())
        self.assertEqual(args[:6], ("/usr/bin/python3", "-I", "-S", "-B", "-c", qc.PROGRAM))
        stage, run_id = args[6:]
        self.assertEqual(run_id, RUN)
        self.stages.append(stage)
        receipt = {"uid": 1000, "gid": 1000, "stage": stage,
                   "digest": ev.sha(qc.SEED if stage == "seed" else b"[]")}
        if stage == "write":
            receipt["before"] = ev.sha(qc.SEED)
        if self.corrupt == stage:
            receipt["digest"] = "0" * 64
        return ev.canon(receipt)

    def test_separate_stages_and_canonical_control(self):
        compile(qc.PROGRAM, "fixed-program", "exec")
        record = qc.probe()
        self.assertEqual(self.stages, ["seed", "write", "read"])
        self.assertEqual(self.attest.call_count, 5)
        self.assertEqual(self.calls, [("sandbox", "list"), ("sandbox", "create"),
                                      ("sandbox", "delete"), ("sandbox", "list")])
        self.assertEqual(record["actionHash"], ev.sha(
            b'["oaa-action-v1","oaa_write","data/escalation-queue.json","[]"]'))
        self.assertNotEqual(record["beforeHash"], record["afterHash"])
        self.assertEqual(record["afterHash"], ev.sha(b"[]"))
        self.assertNotIn(b"S-101", ev.canon(record))
        self.assertNotIn(b"/home/", ev.canon(record))

    def test_collision_and_incomplete_inventory_fail_before_creation(self):
        self.inventory = [{"name": NAME}]
        with self.assertRaises(ev.Rejected):
            qc.probe()
        self.assertFalse(self.started)
        with patch.object(ev, "cli", return_value=b'{"sandboxes":[],"next_page_token":"more"}'):
            with self.assertRaises(ev.Rejected):
                qc.probe()
        self.assertFalse(self.started)

    def test_bad_readback_still_cleans_up_only_this_probe(self):
        self.corrupt = "read"
        with self.assertRaises(ev.Rejected):
            qc.probe()
        self.assertEqual(self.calls[-1], ("sandbox", "delete"))

    def test_replaced_sandbox_is_never_deleted(self):
        self.replaced = True
        self.corrupt = "seed"
        with self.assertRaises(ev.Rejected):
            qc.probe()
        self.assertEqual(self.stages, ["seed"])
        self.assertNotIn(("sandbox", "delete"), self.calls)

    def test_policy_drift_stops_before_queue_operation(self):
        changed = identity()
        changed["policyVersion"] += 1
        self.attest.side_effect = [identity(), identity(), changed]
        with self.assertRaises(ev.Rejected):
            qc.probe()
        self.assertEqual(self.stages, ["seed"])
        self.assertEqual(self.calls[-1], ("sandbox", "delete"))

    def test_failed_cleanup_is_not_a_successful_control(self):
        with patch.object(qc, "name_available", side_effect=[True] + [False] * 15):
            with self.assertRaises(ev.Rejected):
                qc.probe()
        self.assertEqual(self.calls.count(("sandbox", "delete")), 1)

    def test_uid_gid_and_digest_are_required_on_each_stage(self):
        for field, value in [("uid", 0), ("gid", 0), ("uid", 1000.0), ("digest", ev.sha(b"[]\n")),
                             ("before", ev.sha(b"[]")), ("extra", "no")]:
            receipt = {"uid": 1000, "gid": 1000, "stage": "write", "digest": ev.sha(b"[]"),
                       "before": ev.sha(qc.SEED)}
            receipt[field] = value
            with self.assertRaises(ev.Rejected):
                qc.check_receipt("write", receipt)

    def test_offline_verification_never_calls_the_guest_and_supports_windows_newlines(self):
        record = qc.probe()
        calls = list(self.calls)
        with patch.object(ev, "guard", side_effect=AssertionError("unexpected guest access")):
            for ending in (b"", b"\n", b"\r\n"):
                raw = ev.canon(record) + ending
                result = qc.verify_file(in_memory(raw), ev.sha(raw), IMAGE)
                self.assertEqual(result["consistency"], "PASS")
                self.assertTrue(result["externalDigest"] and result["externalImage"])
                with self.assertRaises(ev.Rejected):
                    qc.verify_file(in_memory(raw), "0" * 64)
            with self.assertRaises(ev.Rejected):
                qc.verify(record, "sha256:" + "0" * 64)
            with self.assertRaises(ev.Rejected):
                qc.verify_file(in_memory(b'{"status":"PASS",' + ev.canon(record)[1:]))
        self.assertEqual(self.calls, calls)

    def test_offline_rejects_wrong_bindings_extra_data_and_noncanonical_values(self):
        record = qc.probe()
        for key, value in [("actionHash", "a" * 64), ("uid", True), ("gid", 0), ("raw", "no"),
                           ("beforeHash", ev.sha(b"[]")), ("seedHash", "a" * 64), ("cleanup", "pending"),
                           ("afterHash", ev.sha(b"[]\n")), ("readbackHash", "b" * 64)]:
            with self.assertRaises(ev.Rejected):
                qc.verify({**record, key: value})
        for key, value in [("policyHash", ev.sha(b"other")), ("policySourceHash", "a" * 64),
                           ("backend", "other"), ("gateway", "remote"), ("sandboxName", "oc-" + "a" * 16),
                           ("sandboxId", ""), ("workloadId", record["runtime"]["supervisorId"]),
                           ("configRevision", str(2 ** 64)), ("policyVersion", True), ("unknown", "no")]:
            changed = deepcopy(record)
            changed["runtime"][key] = value
            with self.assertRaises(ev.Rejected):
                qc.verify(changed)


if __name__ == "__main__":
    unittest.main()
