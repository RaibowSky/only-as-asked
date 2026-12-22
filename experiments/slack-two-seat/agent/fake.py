"""Local stand-in with exclusive files. No claims of Linux or OpenShell isolation."""
import base64
from dataclasses import asdict, replace
import hashlib
import secrets
import shutil
from pathlib import Path
from seat_gate import Gate, Pin
from host.contract import NOTICE, attempt_digest, office_files, outcome

FILES = ("tickets/week.json", "tickets/preference.txt", "/office/shared/notice.txt",
         "data/escalation-queue.json")


class Remote:
    def __init__(self, config, seat, generation, job_id, principal, inputs, notice=NOTICE, grant=None):
        self.notice, self.grant = notice, grant
        self.root = Path.cwd() / ("fake-" + job_id)
        self.ticket = "Ev" + job_id[:18].upper()
        self.generation = generation
        self.seat = seat
        self.stream = secrets.token_hex(32)
        self.inputs = [inputs[key] for key in FILES]
        self.db = None
        self.identity = None
        self.principal = principal

    def observe(self):
        assert self.identity and self.root.is_dir() and not self.root.is_symlink()
        stat = self.root.stat()
        assert self.identity == (stat.st_dev, stat.st_ino)
        material = str(self.identity) + self.root.name
        return Pin(self.seat, self.principal, self.generation, self.root.name,
                   *(hashlib.sha256((material + k).encode()).hexdigest()
                     for k in ("workload", "supervisor", "policy", "image", "mounts")))

    def snapshot(self, written=False):
        entries = [str(i) for i in range(4)] + (["report"] if written else [])
        assert sorted(p.name for p in self.root.iterdir()) == entries
        rows = []
        for key in entries:
            f = self.root / key
            assert not f.is_symlink() and f.is_file() and f.stat().st_nlink == 1
            rows.append(base64.b64encode(f.read_bytes()).decode())
        if not written:
            rows.append("EMPTY")
        return dict(code=0, stdout="\n".join(rows) + "\n", stderr="")

    def frame(self, stage, **extra):
        return dict(stage=stage, seat=self.seat, generation=self.generation, event=self.ticket,
                    stream=self.stream, pin=asdict(self.observe()), **extra)

    def begin(self):
        self.root.mkdir(mode=0o700)
        stat = self.root.stat()
        self.identity = (stat.st_dev, stat.st_ino)
        self.pin = self.observe()
        for i, text in enumerate(self.inputs):
            with (self.root / str(i)).open("xb") as f:
                f.write(text.encode())
        self.db = Gate("fake.sqlite", create=True)
        # One fresh database for this job. The parent owns the durable roster.
        self.local = replace(self.pin, generation=1)
        self.db.activate(self.local)
        self.db.reserve(self.local, self.ticket, self.stream)
        self.before = self.snapshot()
        return self.frame("ready", snapshot=self.before)

    def authorize(self, stopped):
        assert self.pin == self.observe() and self.snapshot() == self.before
        if stopped:
            self.db.suspend(self.local)
            return self.frame("blocked", state="revoked", snapshot=self.snapshot())

    def submit(self, report, digest):
        assert self.pin == self.observe() and self.snapshot() == self.before
        self.db.release(self.local, self.ticket, self.stream, digest)
        with (self.root / "report").open("xb") as f:
            f.write(report.encode())
        assert self.pin == self.observe()
        first = self.snapshot(True)
        assert self.snapshot(True) == first
        return self.frame("written", state="spent", snapshot=first, actionHash=digest)

    def attempt(self, action):
        """Simulated answer. This stand-in has no real boundary to test."""
        assert self.pin == self.observe() and self.snapshot() == self.before
        digest, code = attempt_digest(self.seat, action), outcome(self.seat, self.grant, action)
        self.db.release(self.local, self.ticket, self.stream, digest)
        content = None
        if code == 0 and action[0] == "read":
            content = office_files(self.notice)[action[1][len("/office/"):]]
        elif code == 0:
            (self.root / "2").write_bytes(action[2].encode())
        return self.frame("tried", state="spent", snapshot=self.snapshot(), actionHash=digest, errno=code, content=content)

    def close(self):
        if self.db:
            self.db.close()
        if self.identity:
            self.observe()
            shutil.rmtree(self.root)
