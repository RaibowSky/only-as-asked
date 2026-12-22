"""Offline only. Replaces SSH, Docker and OpenShell before any process is started."""
import base64
import io
import json
from pathlib import Path
import sqlite3
import sys
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from host import client, server
from host.contract import BLOCKED, attempt_digest, compact, event, exact, fixtures, manifest, sha, verify_report

SAMPLES = json.loads((Path(__file__).resolve().parent.parent / "tests/reports.json").read_bytes())

CFG = dict(ssh="ssh", sshConfig="", destination="demo-host", root="/srv/kit/host", image="sha256:" + "a"*64, port=17670)


def make(seat="A", gen=1, key="1"):
    return dict(seat=seat, generation=gen, id=key*32, principal=seat.lower()*64,
                port=CFG["port"], image=CFG["image"], manifest=manifest(seat))


def pin(job):
    policy = json.loads((server.ROOT / ("policy-" + job["seat"] + ".yaml")).read_bytes())
    return dict(seat=job["seat"], principal=job["principal"], generation=job["generation"],
                sandbox="sandbox-1234", workload="b"*64, supervisor="c"*64,
                policy=exact(policy), image="a"*64, mounts="e"*64)


def snapshot(seat, written=False):
    inputs, report = fixtures(seat), SAMPLES[seat]
    data = [base64.b64encode(v.encode()).decode() for v in inputs.values()]
    data.append(base64.b64encode(report.encode()).decode() if written else "EMPTY")
    return dict(code=0, stdout="\n".join(data)+"\n", stderr="")


class Tests(unittest.TestCase):
    def setUp(self):
        stop = patch("subprocess.Popen", side_effect=AssertionError("external command disabled"))
        self.addCleanup(stop.stop)
        stop.start()

    def test_no_command_injection(self):
        for k, v in (("destination", "-oBad"), ("destination", "user@host"), ("root", "/tmp/../host"),
                     ("root", "/ok/host;who"), ("ssh", "other"), ("sshConfig", "relative.conf"), ("sshConfig", None), ("port", True),
                     ("image", "sha256:" + "0"*64), ("extra", "x")):
            with self.assertRaises(ValueError):
                client.command(dict(CFG, **{k: v}))
        own = str(Path(__file__).resolve())
        self.assertEqual(client.command(dict(CFG, sshConfig=own))[:4], ["ssh", "-F", own, "-T"])
        argv = client.command(CFG)
        self.assertNotIn("-F", argv)
        for name in ["-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oClearAllForwardings=yes"]:
            self.assertIn(name, argv)

    def test_bound_job_and_seat(self):
        for seat, peer in [("A","B"),("B","A")]:
            s = make(seat)
            server.validate(s)
            self.assertEqual(len(fixtures(seat)), 4)
            with self.assertRaises(ValueError):
                client.Remote(CFG, seat, 1, s["id"], s["principal"], fixtures(peer))
            with self.assertRaises(ValueError):
                server.check_snapshot(seat, snapshot(peer, True), SAMPLES[seat])
            with self.assertRaises(ValueError):
                server.validate(dict(s, manifest="f"*64))

    def test_written_report_samples(self):
        # The JavaScript check runs the same samples in slack/workflow/report.test.mjs.
        for seat, peer in (("A", "B"), ("B", "A")):
            self.assertEqual(verify_report(seat, SAMPLES[seat]), SAMPLES[seat])
            for name, text in [("peer", SAMPLES[peer]), *SAMPLES["bad" + seat]]:
                with self.subTest(seat=seat, case=name), self.assertRaises(ValueError):
                    verify_report(seat, text)

    def test_office_image_and_policies(self):
        text = (server.ROOT / "Dockerfile").read_text()
        rules = {}
        for seat, desk in server.sys.modules["host.contract"].DESKS.items():
            self.assertIn("/office/" + desk + "/tickets.json\n" + fixtures(seat)["tickets/week.json"] + "\nEOF", text)
            policy = json.loads((server.ROOT / ("policy-" + seat + ".yaml")).read_bytes())["filesystem_policy"]
            rules[seat] = policy["read_only"]
            office = [p for p in policy["read_only"] + policy["read_write"] if p.startswith("/office")]
            self.assertEqual(sorted(office), sorted(["/office/shared", "/office/" + desk]))
            self.assertFalse(any(p.startswith("/office") or p == "/" for p in policy["read_write"]))
        self.assertEqual(set(rules["A"]) ^ set(rules["B"]), {"/office/rainbow-sky", "/office/ning"})

    def test_attempt_reports_only_a_real_refusal(self):
        for seat, action, errno, ok in (("A", "peek", 13, True), ("B", "notice", 13, True), ("A", "peek", 0, False), ("A", "notice", 30, False)):
            job = make(seat)
            agent = client.Remote(CFG, seat, 1, job["id"], job["principal"], fixtures(seat))
            head = dict(seat=seat, id=job["id"], generation=1, stream="9"*64, event=event(job), pin=pin(job))
            records = [dict(head, stage="ready", snapshot=snapshot(seat), blocked=BLOCKED), dict(head, stage="allowed"),
                       dict(head, stage="denied", state="spent", snapshot=snapshot(seat), errno=errno,
                            actionHash=attempt_digest(seat, action)), dict(head, stage="clean")]
            for n, item in enumerate(records, 1):
                item["hostNs"] = n
            proc = Mock(stdin=io.BytesIO(), stdout=io.BytesIO(b"".join(compact(r).encode()+b"\n" for r in records)))
            proc.wait.return_value = proc.poll.return_value = 0
            with patch.object(client.sp, "Popen", return_value=proc):
                agent.begin()
                agent.authorize(False)
                if ok:
                    self.assertEqual(agent.attempt(action)["errno"], 13)
                    agent.close()
                else:
                    with self.assertRaises(ValueError):
                        agent.attempt(action)
                    agent.timer.cancel()

    def test_replay_and_generation(self):
        job = make()
        db = server.Ledger(":memory:", job)
        self.addCleanup(db.db.close)
        p = pin(job)
        stream = "d"*64
        db.pending(p, stream)
        with self.assertRaises(ValueError):
            db.transition(dict(p, workload="f"*64), stream, "read")
        db.transition(p, stream, "read")
        with self.assertRaises(ValueError):
            db.transition(p, stream, "read")
        db.transition(p, stream, "accept", "e"*64)
        with self.assertRaises(ValueError):
            db.transition(p, stream, "accept", "e"*64)
        self.assertEqual(db.db.execute("SELECT state FROM jobs").fetchall(), [("spent",)])
        with patch.object(server.sqlite3, "connect", return_value=db.db):
            with self.assertRaises(sqlite3.IntegrityError):
                server.Ledger(":memory:", job)
            second = server.Ledger(":memory:", make(key="2"))
            with self.assertRaises(sqlite3.IntegrityError):
                second.pending(p, "f"*64)
            fresh = dict(p, workload="1"*64, supervisor="2"*64, sandbox="sandbox-5678")
            second.pending(fresh, "f"*64)
            second.transition(fresh, "f"*64, "suspend")
            with self.assertRaises(ValueError):
                second.transition(fresh, "f"*64, "read")
            with self.assertRaises(ValueError):
                server.Ledger(":memory:", make(key="3"))
            server.Ledger(":memory:", make(gen=2, key="4"))
            with self.assertRaises(ValueError):
                server.Ledger(":memory:", make(key="5"))

    def test_workload_drift(self):
        job = make()
        sess = server.Session(job)
        p = pin(job)
        policy = json.loads(sess.policy.read_bytes())
        adm = dict(state="accepted", policy_hash="hash", policy_version=1, config_revision=1)
        x = dict(id=p["sandbox"], phase="Ready", workspace=sess.workspace, name=sess.name,
                 policy=policy, current_policy_version=1, configuration_admission=adm)
        y = dict(sandbox=sess.name, status="effective", policy=policy, hash="hash", version=1, config_revision=1)
        mounts = [dict(Destination="/.openshell/channel/control", Type="bind", RW=False),
                  dict(Destination="/.openshell/channel", Type="bind", RW=True)]
        for kind in ("tickets", "data"):
            target = "/sandbox/work/" + kind
            sess.mounts.append(dict(type="volume", source=kind, target=target, read_only=True))
            mounts.append(dict(Destination=target, Name=kind, Type="volume", RW=False))

        def shell(*a):
            if a[0] == "openshell":
                return compact(x if "sandbox" in a else y)
            if a[1] == "ps":
                return p["workload"] if a[-1].endswith("=sandbox") else p["supervisor"]
            if ".Mounts" in a[3]:
                return compact(mounts)
            if ".StartedAt" in a[3]:
                return "image-id 2026-01-01"
            return CFG["image"] + " 1000:1000 none false true"

        with patch.object(server, "run", side_effect=shell):
            sess.pin = sess.observe()
            mounts.reverse()
            self.assertEqual(sess.observe(), sess.pin)
            for obj, key, value in [(x,"workspace","desk-b"), (x,"id","other-identity"),
                                    (p,"workload","8"*64), (p,"supervisor","9"*64),
                                    (y,"status","pending"), (adm,"policy_hash","different"),
                                    (mounts[0],"RW",True), (mounts[1],"Name","unrelated"),
                                    (job,"image","sha256:"+"9"*64)]:
                with patch.dict(obj, {key:value}), self.assertRaises(ValueError):
                    sess.observe()

    def test_exchange_and_cleanup(self):
        for seat, stop in (("A",False),("B",True)):
            job = make(seat)
            inputs, report = fixtures(seat), SAMPLES[seat]
            agent = client.Remote(CFG, seat, 1, job["id"], job["principal"], inputs)
            digest = sha(compact(["oaa-action-v1","oaa_write","reports/weekly-report.md",report]).encode())
            head = dict(seat=seat, id=job["id"], generation=1, stream="9"*64, event=event(job), pin=pin(job))
            records = [dict(head, stage="ready", snapshot=snapshot(seat), blocked=BLOCKED),
                       dict(head, stage="suspended" if stop else "allowed"),
                       dict(head, stage="blocked" if stop else "written", state="revoked" if stop else "spent",
                            snapshot=snapshot(seat, not stop), actionHash="EMPTY" if stop else digest),
                       dict(head, stage="clean")]
            for n, item in enumerate(records, 1):
                item["hostNs"] = n
            proc = Mock(stdin=io.BytesIO(), stdout=io.BytesIO(b"".join(compact(r).encode()+b"\n" for r in records)))
            proc.wait.return_value = proc.poll.return_value = 0
            with patch.object(client.sp, "Popen", return_value=proc):
                initial = agent.begin()
                end = agent.authorize(stop)
                if not stop:
                    end = agent.submit(report, digest)
                self.assertEqual(initial["pin"], end["pin"])
                self.assertEqual(agent.state, "clean")
                self.assertEqual((agent.host_ready_ns, agent.host_last_verified_ns, agent.host_clean_ns), (1, 3, 4))
                agent.close()

    def test_named_profile_must_match_explicit_mtls_loopback(self):
        row = dict(name="openshell", auth="mtls", remote_host=None, resolved_host=None,
                   is_remote=False, endpoint="https://127.0.0.1:17670")
        with patch.object(server, "run", return_value=compact([row])):
            server.gateway(17670)
            with self.assertRaises(ValueError):
                server.gateway(17671)
        for bad in ([], [row,row], [dict(row, auth="plaintext")], [dict(row, is_remote=True)],
                    [dict(row, endpoint="https://other.example.invalid")]):
            with patch.object(server, "run", return_value=compact(bad)), self.assertRaises(ValueError):
                server.gateway(17670)

    def test_stream_aborts_on_drift_before_spend_and_rejects_wrong_stream(self):
        job = make()
        sess = server.Session(job)
        p, token = pin(job), "c"*64
        sess.pin = p
        ledger = server.Ledger(":memory:", job)
        self.addCleanup(ledger.db.close)
        opened = dict(seat="A", stream=token, blocked=BLOCKED, values=list(sess.inputs.values()))
        worker = Mock(stdout=io.BytesIO(compact(opened).encode() + b"\n"))
        report = SAMPLES["A"]
        digest = sha(compact(["oaa-action-v1","oaa_write","reports/weekly-report.md",report]).encode())
        read = dict(op="read", seat="A", id=job["id"], stream=token)
        accepted = dict(read, op="accept", digest=digest, report=report)
        pipe = Mock(buffer=io.BytesIO((compact(read)+"\n"+compact(accepted)+"\n").encode()))
        with patch.object(server.sys, "stdin", pipe), patch.object(sess, "emit"), \
                patch.object(sess, "seed"), patch.object(sess, "create"), \
                patch.object(sess, "snapshot", return_value=snapshot("A")), \
                patch.object(sess, "observe", side_effect=[p, p, ValueError("drift")]), \
                patch.object(server.sp, "Popen", return_value=worker), self.assertRaises(ValueError):
            sess.operate(ledger)
        worker.communicate.assert_not_called()
        self.assertEqual(ledger.db.execute("SELECT state FROM jobs").fetchone(), ("allowed",))
        pipe = Mock(buffer=io.BytesIO((compact(dict(accepted, stream="e"*64))+"\n").encode()))
        with patch.object(server.sys, "stdin", pipe), self.assertRaises(ValueError):
            sess.receive(("accept",))

    def test_aborted_exchange_cannot_report_clean(self):
        job = make()
        agent = client.Remote(CFG, "A", 1, job["id"], job["principal"], fixtures("A"))
        agent.process = Mock()
        agent.timer = Mock()
        with self.assertRaises(ValueError):
            agent.close()


if __name__ == "__main__":
    unittest.main()
