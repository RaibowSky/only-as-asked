"""Linux operator endpoint for one SSH stream. No listener, no native upload."""
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess as sp
import sys
import time

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from host.contract import (BLOCKED, HEX, TAG, ROOT, attempt_digest, check_action, check_pin, check_snapshot,
                           compact, event, exact, fixtures, need, validate)


def run(*args, data=b"", seconds=40):
    proc = sp.run(args, input=data, capture_output=True, timeout=seconds)
    need(proc.returncode == 0)
    return proc.stdout.decode().strip()


def line(pipe, limit=2048):
    raw = pipe.readline(limit + 1)
    need(raw.endswith(b"\n") and len(raw) <= limit)
    obj = json.loads(raw)
    need(type(obj) is dict)
    return obj


def gateway(port):
    rows = json.loads(run("openshell", "gateway", "list", "--output", "json"))
    need(type(rows) is list)
    profile, = [row for row in rows if row["name"] == "openshell"]
    need(profile["endpoint"] == "https://127.0.0.1:" + str(port) and profile["is_remote"] is False)
    need(profile["auth"] == "mtls" and profile["remote_host"] is None and profile["resolved_host"] is None)


def guard(job):
    validate(job)
    need(__debug__ and sys.platform == "linux" and sys.flags.isolated and sys.flags.no_site)
    need(sys.dont_write_bytecode and os.getuid() == os.geteuid() != 0 and os.getgid() != 0)
    need(Path.cwd() == ROOT and ROOT.name == "host")
    for path in (ROOT, ROOT / "state"):
        st = path.lstat()
        need(path.is_dir() and not path.is_symlink() and st.st_uid == os.getuid() and st.st_mode & 0o777 == 0o700)
    os.umask(0o077)
    # Dedicated trusted account with a separately provisioned local gateway profile.
    # An optional private home inside the installation keeps this gateway profile
    # apart from any other OpenShell gateway used by the same account.
    home = os.environ["HOME"]
    private = ROOT / "home"
    if os.path.lexists(private):
        st = private.lstat()
        need(private.is_dir() and not private.is_symlink() and st.st_uid == os.getuid() and st.st_mode & 0o777 == 0o700)
        home = str(private)
    os.environ.clear()
    os.environ.update(HOME=home, LC_ALL="C.UTF-8", PATH="/usr/local/bin:/usr/bin:/bin",
                      DOCKER_HOST="unix:///var/run/docker.sock",
                      OPENSHELL_GRPC_ENDPOINT="https://127.0.0.1:" + str(job["port"]))
    need(re.fullmatch(r"(?:openshell )?0\.1\.12", run("openshell", "--version"), re.I))
    gateway(job["port"])
    need(run("docker", "image", "inspect", TAG, "--format", "{{.Id}} {{.Config.User}}")
         == job["image"] + " 1000:1000")


class Ledger:
    """Single writer per seat. Persistent duplicate and stale-generation exclusion."""
    def __init__(self, path, job):
        self.job = job
        self.db = sqlite3.connect(path, isolation_level="IMMEDIATE", timeout=4)
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
          CREATE TABLE IF NOT EXISTS roster(seat TEXT PRIMARY KEY, principal TEXT UNIQUE, gen INTEGER, active INTEGER);
          CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, seat TEXT, event TEXT UNIQUE,
             state TEXT, stream TEXT UNIQUE, pin TEXT, digest TEXT);
          CREATE TABLE IF NOT EXISTS used(resource TEXT PRIMARY KEY);
        """)
        s, g, p = job["seat"], job["generation"], job["principal"]
        with self.db as db:
            db.execute("BEGIN IMMEDIATE")
            prev = db.execute("SELECT principal,gen,active FROM roster WHERE seat=?", (s,)).fetchone()
            need(prev is None or (prev[0] == p and (g > prev[1] or (g == prev[1] and prev[2] == 1))))
            db.execute("INSERT INTO roster VALUES(?,?,?,1) ON CONFLICT(seat) DO UPDATE SET gen=excluded.gen,active=1",
                       (s, p, g))
            db.execute("INSERT INTO jobs(id,seat,event,state) VALUES(?,?,?,'reserved')", (job["id"], s, event(job)))

    def pending(self, pin, stream):
        check_pin(self.job, pin)
        need(re.fullmatch(HEX, stream))
        with self.db as db:
            for item in ("sandbox", "workload", "supervisor"):
                db.execute("INSERT INTO used VALUES(?)", (pin[item],))
            need(db.execute("UPDATE jobs SET pin=?, stream=?, state='pending' WHERE id=? AND state='reserved'",
                            (exact(pin), stream, self.job["id"])).rowcount == 1)

    def transition(self, pin, stream, op, digest=None):
        check_pin(self.job, pin)
        old, new = {"suspend": ("pending", "revoked"), "read": ("pending", "allowed"),
                    "accept": ("allowed", "spent")}[op]
        need((op == "accept" and type(digest) is str and re.fullmatch(HEX, digest)) or
             (op != "accept" and digest is None))
        with self.db as db:
            db.execute("BEGIN IMMEDIATE")
            s = pin["seat"]
            need(db.execute("SELECT principal,gen,active FROM roster WHERE seat=?", (s,)).fetchone()
                 == (pin["principal"], pin["generation"], 1))
            need(db.execute("UPDATE jobs SET state=?, digest=? WHERE id=? AND pin=? AND stream=? AND state=?",
                            (new, digest, self.job["id"], exact(pin), stream, old)).rowcount == 1)
            if op == "suspend":
                db.execute("UPDATE roster SET active=0 WHERE seat=?", (s,))


SEED = """import os,sys,json,pathlib
assert os.geteuid()==os.getegid()==1000
os.chdir('/sandbox/work')
assert not os.listdir('.')
for name,text in json.load(sys.stdin).items():
 with open(name,'xb') as f:
  f.write(text.encode()); f.flush(); os.fsync(f.fileno())
print(json.dumps({n:pathlib.Path(n).read_text() for n in os.listdir('.')}))
"""


class Session:
    def __init__(self, job):
        validate(job)
        self.job, self.seat = job, job["seat"]
        self.workspace = "desk-" + self.seat.lower()
        # OpenShell 0.1.12 allows 19 characters. The full job ID stays in the ledger.
        self.name = "kit-" + self.seat.lower() + "-" + job["id"][:12]
        self.policy = ROOT / ("policy-" + self.seat + ".yaml")
        self.inputs = fixtures(self.seat)
        self.volumes, self.mounts = {}, []
        self.pin = self.worker = None

    def cli(self, *args):
        return ["openshell", "--gateway", "openshell", "--workspace", self.workspace, *args]

    def volume(self, name, labels):
        item, = json.loads(run("docker", "volume", "inspect", name))
        need(item["Name"] == name and item["Labels"] == labels and not item["Options"] and
             item["Driver"] == item["Scope"] == "local")
        return item["CreatedAt"]

    def seed(self):
        for kind in ("tickets", "data"):
            files = {k.split("/")[1]: v for k, v in self.inputs.items() if k.startswith(kind + "/") and k != "tickets/week.json"}
            rev = exact([self.job, kind, files])
            name = "oaa-" + self.workspace + "-" + kind + "-" + rev
            labels = {"openshell.ai/sandbox-attachable": "true",
                      "openshell.ai/sandbox-attachable-workspace": self.workspace,
                      "oaa.kind": kind, "oaa.revision": rev}
            need(name not in run("docker", "volume", "ls", "-q").splitlines())
            opts = [arg for k, v in labels.items() for arg in ("--label", k + "=" + v)]
            need(run("docker", "volume", "create", *opts, name) == name)
            self.volumes[name] = (labels, self.volume(name, labels))
            seeded = run("docker", "run", "--rm", "-i", "--pull=never", "--user", "1000:1000",
                         "--cap-drop=ALL", "--security-opt=no-new-privileges", "--read-only", "--network=none",
                         "--mount", "type=volume,src=" + name + ",dst=/sandbox/work", self.job["image"],
                         "python3", "-I", "-S", "-B", "-c", SEED, data=compact(files).encode())
            need(json.loads(seeded) == files and self.volume(name, labels) == self.volumes[name][1])
            self.mounts.append(dict(type="volume", source=name, target="/sandbox/work/" + kind, read_only=True))

    def create(self):
        run(*self.cli("sandbox", "create", "--name", self.name, "--from", TAG, "--detach",
                      "--no-auto-providers", "--policy", str(self.policy), "--driver-config-json",
                      compact({"docker": {"mounts": self.mounts}}), "--", "sleep", "infinity"), seconds=90)
        self.pin = self.observe()

    def observe(self):
        def get(*args):
            return json.loads(run(*self.cli(*args, "--output", "json")))
        x = get("sandbox", "get", self.name)
        p = get("policy", "get", self.name, "--full")
        admission = x["configuration_admission"]
        need(x["phase"] == "Ready" and x["workspace"] == self.workspace and x["name"] == p["sandbox"] == self.name)
        need(admission["state"] == "accepted" and p["status"] == "effective" and
             p["policy"] == x["policy"] == json.loads(self.policy.read_bytes()) and p["hash"] == admission["policy_hash"] and
             p["version"] == admission["policy_version"] == x["current_policy_version"] and
             p["config_revision"] == admission["config_revision"])
        need(re.fullmatch(r"[a-zA-Z0-9_-]{8,100}", x["id"]))

        def container(role):
            labels = {"sandbox-id": x["id"], "sandbox-name": self.name, "managed-by": "openshell", "isolation-role": role}
            opts = [arg for k, v in labels.items() for arg in ("--filter", "label=openshell.ai/" + k + "=" + v)]
            cid = run("docker", "ps", "--no-trunc", "-q", *opts)
            need(re.fullmatch(HEX, cid))
            return cid

        def inspect(cid, fmt):
            return run("docker", "inspect", "--format", fmt, cid)

        worker, supervisor = container("sandbox"), container("supervisor")
        fmt = "{{.Image}} {{.Config.User}} {{.HostConfig.NetworkMode}} {{.HostConfig.Privileged}} {{.State.Running}}"
        need(inspect(worker, fmt) == self.job["image"] + " 1000:1000 none false true")
        mounts = json.loads(inspect(worker, "{{json .Mounts}}"))
        need(len(mounts) == 4)
        got = {m["Destination"]: (m["Type"], m.get("Name"), m["RW"]) for m in mounts}
        need(got.pop("/.openshell/channel/control")[2] is False and got.pop("/.openshell/channel")[2] is True)
        need(got == {m["target"]: ("volume", m["source"], False) for m in self.mounts})
        for name, (labels, stamp) in self.volumes.items():
            need(self.volume(name, labels) == stamp)
        starts = [inspect(cid, "{{.Image}} {{.State.StartedAt}}") for cid in (worker, supervisor)]
        meta = [self.workspace, self.name, self.volumes, sorted(mounts, key=lambda m: m["Destination"]), starts, p["hash"], p["version"], admission["config_revision"]]
        pin = dict(seat=self.seat, principal=self.job["principal"], generation=self.job["generation"],
                   sandbox=x["id"], workload=worker, supervisor=supervisor, policy=exact(p["policy"]),
                   image=self.job["image"][7:], mounts=exact(meta))
        check_pin(self.job, pin)
        if self.pin is not None:
            need(self.pin == pin)
        return pin

    def argv(self, script, *args):
        return self.cli("sandbox", "exec", self.name, "--timeout", "270", "--no-tty", "--no-login-shell",
                        "--", "/usr/bin/python3", "-I", "-S", "-B", "-u", "-c",
                        (ROOT / script).read_text(encoding="utf-8"), *args)

    def snapshot(self, report=None):
        self.observe()
        proc = sp.run(self.argv("inspectworker.py", self.seat, *(["--lookup"] if report is None else [])),
                      stdin=sp.DEVNULL, capture_output=True, timeout=32)
        need(proc.returncode == 0 and not proc.stderr)
        result = dict(code=0, stdout=proc.stdout.decode(), stderr="")
        check_snapshot(self.seat, result, report)
        self.observe()
        return result

    def emit(self, stage, **fields):
        print(compact(dict(stage=stage, seat=self.seat, id=self.job["id"], generation=self.job["generation"],
                           event=event(self.job), stream=self.stream, pin=self.pin,
                           hostNs=time.monotonic_ns(), **fields)), flush=True)

    def receive(self, accepted):
        msg = line(sys.stdin.buffer, 16384)
        need(msg["seat"] == self.seat and msg["stream"] == self.stream and msg["id"] == self.job["id"])
        need(msg["op"] in accepted)
        expected = {"op", "id", "seat", "stream"}
        if msg["op"] == "accept":
            expected.update({"report", "digest"})
        elif msg["op"] == "attempt":
            expected.add("action")
        need(set(msg) == expected)
        return msg

    def operate(self, ledger):
        self.seed()
        self.create()
        self.worker = sp.Popen(self.argv("worker.py", self.seat), stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.DEVNULL)
        opened = line(self.worker.stdout, 8192)
        need(opened["seat"] == self.seat and opened["blocked"] == BLOCKED)
        need(opened["values"] == list(self.inputs.values()))
        self.stream = opened["stream"]
        ledger.pending(self.observe(), self.stream)
        initial = self.snapshot()
        self.emit("ready", snapshot=initial, blocked=opened["blocked"])
        msg = self.receive(("read", "suspend"))
        ledger.transition(self.observe(), self.stream, msg["op"])
        stop = msg["op"] == "suspend"
        self.emit("suspended" if stop else "allowed")
        report = tried = None
        if stop:
            payload, expected = dict(abort=True), b"EMPTY"
        else:
            msg = self.receive(("accept", "attempt"))
        if not stop and msg["op"] == "attempt":
            tried = attempt_digest(self.seat, msg["action"])
            ledger.transition(self.observe(), self.stream, "accept", tried)
            payload, expected = dict(attempt=msg["action"], digest=tried), (tried + " 13").encode()
        elif not stop:
            report = check_action(self.seat, msg["report"], msg["digest"])
            ledger.transition(self.observe(), self.stream, "accept", msg["digest"])
            payload, expected = dict(report=report, digest=msg["digest"]), msg["digest"].encode()
        payload.update(seat=self.seat, stream=self.stream)
        result, _ = self.worker.communicate(compact(payload).encode() + b"\n", timeout=30)
        need(self.worker.returncode == 0 and result.strip() == expected)
        back = self.snapshot(report)
        need(back == self.snapshot(report))
        if tried:
            self.emit("denied", state="spent", snapshot=back, actionHash=tried, errno=13)
            return
        self.emit("blocked" if stop else "written", state="revoked" if stop else "spent",
                  snapshot=back, actionHash=expected.decode())

    def cleanup(self):
        if self.worker is not None and self.worker.poll() is None:
            try:
                self.worker.communicate(timeout=5)
            except sp.TimeoutExpired:
                self.worker.kill()
                self.worker.wait(timeout=5)
        if self.pin is not None:
            self.observe()
            run(*self.cli("sandbox", "delete", self.name))
            for _ in range(20):
                found = run("docker", "ps", "-aq", "--filter", "label=openshell.ai/sandbox-id=" + self.pin["sandbox"])
                if not found:
                    break
                time.sleep(0.5)
            need(not found)
            inventory = json.loads(run(*self.cli("sandbox", "list", "--output", "json")))
            need(not any(row["name"] == self.name or row["id"] == self.pin["sandbox"] for row in inventory["sandboxes"]))
        for name, (labels, stamp) in self.volumes.items():
            need(self.volume(name, labels) == stamp)
            need(not run("docker", "ps", "-aq", "--filter", "volume=" + name))
            need(run("docker", "volume", "rm", name) == name)


def main():
    import fcntl
    need(len(sys.argv) == 1)
    job = line(sys.stdin.buffer)
    guard(job)
    state = ROOT / "state"
    with (state / ("seat-" + job["seat"] + ".lock")).open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        ledger = Ledger(state / "actions.sqlite", job)
        try:
            session = Session(job)
            try:
                session.operate(ledger)
            finally:
                session.cleanup()
            session.emit("clean")
        finally:
            ledger.db.close()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
