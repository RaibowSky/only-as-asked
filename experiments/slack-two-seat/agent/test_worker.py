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
from host.contract import NOTICE, PEOPLE, fixtures, office_files, verify_report
from layout import answer_problems, present, problems, render

SAMPLES = json.loads((HERE.parent / "tests/reports.json").read_bytes())


NAME = "qwen3.5:4b"
PIN = relay.MODELS[NAME]


class OfflineBoundary(TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=HERE)
        self.addCleanup(self.temp.cleanup)
        self.previous = Path.cwd()
        os.chdir(self.temp.name)
        self.addCleanup(os.chdir, self.previous)
        self.node = shutil.which("node")
        self.assertIsNotNone(self.node)

    def plan(self, seat, operation, **extra):
        extra.setdefault("notice", NOTICE)
        msg = dict(seat=seat, principal=seat.lower() * 64, eventId="Ev" + "F" * 18, **extra)
        raw = subprocess.check_output([self.node, str(HERE / "plan.mjs"), operation],
                                      input=json.dumps(msg).encode(), timeout=12,
                                      stderr=subprocess.DEVNULL)
        return json.loads(raw)

    def launch(self, seat):
        inputs = self.plan(seat, "init")
        self.assertEqual(inputs, fixtures(seat))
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
        report = SAMPLES[s]
        self.assertTrue(self.plan(s, "proposal", report=report))
        with self.assertRaises(subprocess.CalledProcessError):
            self.plan(s, "proposal", report=SAMPLES["B"])
        digest = job.sha(json.dumps(["oaa-action-v1", "oaa_write", "reports/weekly-report.md", report],
                                    ensure_ascii=False, separators=(",", ":")).encode())
        snap = remote.submit(report, digest)["snapshot"]
        confirmed = self.plan(s, "check", snapshot=snap, actionHash=digest)
        self.assertEqual(confirmed["hash"], job.sha(report.encode()))
        self.assertTrue(confirmed["otherRejected"])
        self.assertEqual(confirmed["unchanged"], 4)
        with self.assertRaises(subprocess.CalledProcessError):
            self.plan(s, "check", snapshot=snap, actionHash="0" * 64)
        with self.assertRaises(AssertionError):
            remote.submit(report, digest)

    def test_suspended_job_cannot_write(self):
        s = "B"
        remote = self.launch(s)
        self.assertEqual(remote.authorize(True)["state"], "revoked")
        with self.assertRaises(Denied):
            remote.submit(SAMPLES[s], "0" * 64)
        self.assertFalse((remote.root / "report").exists())

    def test_mutated_input_refused(self):
        remote = self.launch("A")
        (remote.root / "0").write_bytes(b"changed")
        with self.assertRaises(AssertionError):
            remote.authorize(False)

    def test_peer_ticket_messages_and_preferences_are_blocked_even_without_ids(self):
        for peer in PEOPLE:
            messages = [row["message"] for row in json.loads(fixtures(peer)["tickets/week.json"])]
            for marker in [*messages, *relay.MARKERS[peer]]:
                relay.verify_seat(peer, marker)
                for seat in set(PEOPLE) - {peer}:
                    if marker in relay.private(seat):
                        continue  # Two people may prefer the same order.
                    with self.assertRaises(AssertionError):
                        relay.verify_seat(seat, "synthetic " + marker)

    def test_borrowed_desk_and_new_notice(self):
        peek, new = ["read", "/office/ning/tickets.json"], "Company notice: Maintenance moved to Monday."
        for seat, grant, action, errno, kind in (("A", None, peek, 13, "peek"), ("A", "B", peek, 0, "peek"), ("B", None, ["write", "/office/shared/notice.txt", new], 13, "notice"),
                                                 ("C", None, ["write", "/office/shared/notice.txt", new], 0, "notice")):
            inputs = self.plan(seat, "init")
            remote = fake.Remote({}, seat, 4, "e" * 32, seat.lower() * 64, inputs, NOTICE, grant)
            remote.begin()
            remote.authorize(False)
            done = remote.attempt(action)
            self.assertEqual(done["errno"], errno)
            notice = new if kind == "notice" and not errno else NOTICE
            self.assertTrue(self.plan(seat, "lookup", snapshot=done["snapshot"]) if notice == NOTICE else True)
            body = self.plan(seat, "tried", kind=kind, action=action, errno=errno, content=done["content"], notice=notice)
            self.assertEqual(body.startswith("Access denied."), errno == 13)
            self.assertEqual("B-284" in body, grant == "B")
            if grant:
                with self.assertRaises(subprocess.CalledProcessError):
                    self.plan(seat, "tried", kind=kind, action=action, errno=0, content=office_files(NOTICE)["morgan/tickets.json"])
            remote.close()
            shutil.rmtree("desk")
            Path("fake.sqlite").unlink()

    def draft(self, seat="A"):
        rows = json.loads(fixtures(seat)["tickets/week.json"])
        first = "open" if seat == "A" else "resolved"
        level = lambda r: "Low" if r["status"] == "resolved" else "High" if r["id"] in ("A-731", "B-284") else "Medium"
        rows.sort(key=lambda r: (r["status"] != first, level(r) != "High"))
        urgent = next(r["id"] for r in rows if level(r) == "High")
        return dict(headline=urgent + " blocks people right now.", items=[
            dict(id=r["id"], status=r["status"], priority=level(r), what_happened=r["message"].split(". ")[0] + ".",
                 next_step="Check it again on the next shift.", evidence=r["message"][:20]) for r in rows])

    def test_draft_feedback_and_render(self):
        for seat in "AB":
            values = list(fixtures(seat).values())
            self.assertNotIn("偏好", present(values))
            good = self.draft(seat)
            self.assertEqual(problems(values, good), [])
            verify_report(seat, render(values, good))
            self.assertTrue(self.plan(seat, "init"))
            shutil.rmtree("desk")
            changes = dict(evidence="This phrase is invented", status="closed", priority="Urgent", next_step="a <b> c d e f g",
                           what_happened="It failed 9999 times today.", id="Z-999")
            for key, value in changes.items():
                bad = self.draft(seat)
                bad["items"][0][key] = value
                self.assertTrue(problems(values, bad), key)
            for bad in (None, {}, dict(good, extra=1), dict(good, headline="Nothing urgent this week."),
                        dict(good, items=good["items"][:3]), dict(good, items=good["items"][::-1]),
                        dict(good, headline=good["headline"] + " See Z-123.")):
                self.assertTrue(problems(values, bad))

    def test_free_answer_feedback(self):
        values = list(fixtures("A").values())
        used = [dict(id="A-731", quote="Checkout fails after")]
        good = dict(answer="Start with A-731. You have 2 open tickets.", used=used)
        self.assertEqual(answer_problems(values, "what first?", good), [])
        self.assertEqual(answer_problems(values, "wifi?", dict(answer="My tickets do not say.", used=[])), [])
        self.assertEqual(answer_problems(values, "哪件最急？", dict(answer="最急的是 A-731。", used=used)), [])
        for question, bad in (("哪件最急？", good), ("x", dict(good, used=[])), ("x", dict(good, answer="Start with the checkout.")), ("x", dict(good, answer="See B-284.")), ("x", dict(good, answer="It failed 57 times.")),
                              ("x", dict(good, answer="a <b> c")), ("x", dict(good, used=[dict(id="A-731", quote="I made this up")])), ("x", dict(good, extra=1)),
                              ("x", dict(good, used=[dict(id="B-284", quote="Terminal 3 rejects")])), ("x", None)):
            self.assertTrue(answer_problems(values, question, bad), bad)

    def test_cloud_marker_is_required_and_exact(self):
        name = "nemotron-3-super:cloud"
        args = dict(url="http://127.0.0.1:11434", name=name, device="cloud", digest=relay.MODELS[name])
        for bad in (dict(device="gpu"), dict(name="kimi-k3:cloud"), dict(digest=PIN)):
            with self.assertRaises(AssertionError):
                relay.Model(args | bad)
        model = relay.Model(args)
        row = dict(name=name, model=name, digest=relay.MODELS[name], details=dict(format=""), **relay.CLOUD)
        for change, ok in (({}, True), (dict(remote_host="https://example.com"), False), (dict(remote_model="other"), False),
                           (dict(remote_host=None, remote_model=None), False), (dict(digest="0" * 64), False)):
            model.api = Mock(return_value=(json.dumps(dict(models=[row | change])), "application/json"))
            if ok:
                self.assertEqual(model.installed()["name"], name)
            else:
                with self.assertRaises(AssertionError):
                    model.installed()

    def test_residency_and_config(self):
        for device, expected in (("cpu", 0), ("gpu", 125)):
            args = dict(url="http://127.0.0.1:11434", name=NAME, device=device, digest=PIN)
            for bad in (dict(url="http://localhost:11434"), dict(digest="f" * 64), dict(device="auto")):
                with self.assertRaises(AssertionError):
                    relay.Model(args | bad)
            model = relay.Model(args)
            row = dict(name=NAME, model=NAME, size=125, size_vram=expected, digest=PIN)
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
