"""Contract tests for the worker. No model, daemon, socket or SSH invocations."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from unittest import TestCase, main
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import job
import fake
from seat_gate import Denied
import relay
from host.contract import fixtures


class OfflineBoundary(TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=HERE)
        self.addCleanup(self.temp.cleanup)
        self.previous = Path.cwd()
        os.chdir(self.temp.name)
        self.addCleanup(os.chdir, self.previous)
        self.node = shutil.which("node")
        self.assertIsNotNone(self.node)

    def plan(self, seat, action, **extra):
        msg = dict(seat=seat, principal=seat.lower() * 64, eventId="Ev" + "F" * 18, **extra)
        raw = subprocess.check_output([self.node, str(HERE / "plan.mjs"), action],
                                      input=json.dumps(msg).encode(), timeout=12,
                                      stderr=subprocess.DEVNULL)
        return json.loads(raw)

    def launch(self, seat):
        inputs = self.plan(seat, "init")
        self.assertEqual(inputs, fixtures(seat)[0])
        remote = fake.Remote({}, seat, 4, "f" * 32, seat.lower() * 64, inputs)
        self.addCleanup(remote.close)
        initial = remote.begin()
        self.assertTrue(self.plan(seat, "lookup", snapshot=initial["snapshot"]))
        return remote

    def test_transient_profile_lock_and_permanent_refusal(self):
        profile = Path(tempfile.mkdtemp(prefix="oc-local-A-job-", dir=Path.cwd()))
        self.addCleanup(lambda: shutil.rmtree(profile) if profile.exists() else None)
        with patch.object(job.shutil, "rmtree", side_effect=[PermissionError(), None]) as clean:
            job.remove_profile(profile)
            self.assertEqual(clean.call_count, 2)
        with patch.object(job.shutil, "rmtree", side_effect=PermissionError()), patch.object(job.time, "sleep"):
            with self.assertRaises(PermissionError):
                job.remove_profile(profile)
        with self.assertRaises(ValueError):
            job.remove_profile(Path.cwd())

    def test_fake_readback_and_verified_comparison(self):
        s = "A"
        remote = self.launch(s)
        remote.authorize(False)
        report = fixtures(s)[1]
        self.assertTrue(self.plan(s, "proposal", report=report))
        with self.assertRaises(subprocess.CalledProcessError):
            self.plan(s, "proposal", report=fixtures("B")[1])
        digest = job.sha(json.dumps(["oaa-action-v1", "oaa_write", "reports/weekly-report.md", report],
                                    ensure_ascii=False, separators=(",", ":")).encode())
        snap = remote.submit({}, digest, report)["snapshot"]
        confirmed = self.plan(s, "check", snapshot=snap, actionHash=digest)
        self.assertEqual(confirmed["hash"], job.sha(report.encode()))
        self.assertTrue(confirmed["otherRejected"])
        self.assertEqual(confirmed["unchanged"], 4)
        with self.assertRaises(subprocess.CalledProcessError):
            self.plan(s, "check", snapshot=snap, actionHash="0" * 64)
        with self.assertRaises(AssertionError):
            remote.submit({}, digest, report)

    def test_suspended_job_cannot_write(self):
        s = "B"
        remote = self.launch(s)
        self.assertEqual(remote.authorize(True)["state"], "revoked")
        with self.assertRaises(Denied):
            remote.submit({}, "0" * 64, fixtures(s)[1])
        self.assertFalse((remote.root / "report").exists())

    def test_mutated_input_refused(self):
        remote = self.launch("A")
        (remote.root / "0").write_bytes(b"changed")
        with self.assertRaises(AssertionError):
            remote.authorize(False)

    def test_peer_ticket_messages_and_preferences_are_blocked_even_without_ids(self):
        for seat, peer in (("A", "B"), ("B", "A")):
            inputs, report = fixtures(peer)
            messages = [row["message"] for row in json.loads(inputs["tickets/week.json"])]
            for marker in [report, inputs["tickets/preference.txt"], *messages, *relay.MARKERS[peer]]:
                with self.assertRaises(AssertionError):
                    relay.verify_seat(seat, "synthetic " + marker)
                relay.verify_seat(peer, marker)

    def test_residency_and_config(self):
        for device, expected in (("cpu", 0), ("gpu", 125)):
            args = dict(url="http://127.0.0.1:11434", name=relay.MODEL, device=device, digest=relay.PIN)
            for bad in (dict(url="http://localhost:11434"), dict(digest="f" * 64), dict(device="auto")):
                with self.assertRaises(AssertionError):
                    relay.Model(args | bad)
            model = relay.Model(args)
            row = dict(name=relay.MODEL, model=relay.MODEL, size=125, size_vram=expected, digest=relay.PIN)
            def reply(*items):
                model.api = Mock(return_value=(json.dumps(dict(models=items)), "application/json"))
            reply(row)
            self.assertEqual(model.resident(), (125, expected))
            for bad in (dict(size_vram=1), dict(remote_host="other"), dict(size_vram=False), dict(digest="0" * 64)):
                reply(row | bad)
                with self.assertRaises(AssertionError):
                    model.resident()
            reply(row, row)
            with self.assertRaises(ValueError):
                model.resident()


class ChildLifecycle(TestCase):
    def test_pipe_eof_kills_owned_child_even_when_main_is_not_polling(self):
        read_fd, write_fd = os.pipe()
        parent = job.Parent(read_fd)
        self.addCleanup(os.close, read_fd)
        child = subprocess.Popen([sys.executable, "-I", "-S", "-B", "-c",
                                  "import time; print('ready', flush=True); time.sleep(30)"],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.addCleanup(child.stdout.close)
        self.addCleanup(job.stop_child, child)
        try:
            self.assertEqual(child.stdout.readline().strip(), b"ready")
            monitor = parent.watch(child)
            self.assertIsNone(child.poll())
        finally:
            os.close(write_fd)
        self.assertTrue(parent.closed.wait(2))
        monitor.join(3)
        self.assertFalse(monitor.is_alive())
        self.assertIsNotNone(child.returncode)
        self.assertNotEqual(child.returncode, 0)
        with self.assertRaises(job.Withheld):
            parent.current()

    def test_normal_exit_and_exit_race_are_reaped(self):
        child = Mock()
        child.poll.return_value = 0
        job.stop_child(child)
        child.kill.assert_not_called()
        child.wait.assert_called_once_with(timeout=5)
        child.reset_mock()
        child.poll.return_value = None
        child.kill.side_effect = ProcessLookupError()
        job.stop_child(child)
        child.kill.assert_called_once()
        child.wait.assert_called_once_with(timeout=5)


if __name__ == "__main__":
    main()
