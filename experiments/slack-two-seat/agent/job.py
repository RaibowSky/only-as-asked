"""One isolated, synthetic handoff per process. JSON lines on inherited pipes only."""
import base64
import hashlib
import json
import os
from pathlib import Path
import queue
import re
import shutil
import subprocess as sp
import sys
import tempfile
import threading
import time
import traceback

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path[:0] = [str(HERE), str(ROOT / "portable"), str(ROOT)]
from seat_reads import ReadGate, PATHS, Pin, Channel
from layout import answer_problems, present, problems, render
import relay
from host.contract import NOTICE, PEOPLE, attempt_digest, check_attempt, expected, outcome

def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def store(path, data):
    temp = path.with_suffix(".tmp")
    with temp.open("x", encoding="utf-8") as stream:
        json.dump(data, stream)
    assert not path.exists()
    temp.rename(path)


def send(stage, **fields):
    print(json.dumps(dict(stage=stage, **fields)), flush=True)


class Withheld(Exception):
    pass


class Parent:
    def __init__(self, fd=0):
        self.messages = queue.Queue(maxsize=2)
        self.closed = threading.Event()
        self.revoked = threading.Event()
        self.serial = threading.Lock()
        self.seq = 0
        self.deadline = time.monotonic() + 278
        threading.Thread(target=self.listen, args=(fd,), daemon=True).start()

    def listen(self, fd):
        # Unbuffered descriptor so a blocked daemon thread cannot own a
        # buffered stdin lock while the interpreter shuts down.
        data = b""
        try:
            while True:
                chunk = os.read(fd, 8192)
                if not chunk:
                    return
                data += chunk
                if len(data) > 32768:
                    return
                while b"\n" in data:
                    line, data = data.split(b"\n", 1)
                    self.messages.put_nowait(json.loads(line))
        except Exception:
            return
        finally:
            self.closed.set()

    def current(self):
        if self.closed.is_set() or self.revoked.is_set():
            raise Withheld
        if time.monotonic() >= self.deadline:
            raise TimeoutError

    def watch(self, process):
        # The control thread may be waiting for a host response or a model
        # residency check. On EOF, retire only this job's embedded agent.
        def monitor():
            while process.poll() is None:
                if self.closed.wait(.05) or time.monotonic() >= self.deadline:
                    stop_child(process)
                    return
        thread = threading.Thread(target=monitor, daemon=True)
        thread.start()
        return thread

    def receive(self):
        while True:
            self.current()
            try:
                return self.messages.get(timeout=.1)
            except queue.Empty:
                pass

    def gate(self, gate):
        with self.serial:
            self.current()
            self.seq += 1
            send("gate", gate=gate, seq=self.seq)
            answer = self.receive()
            if answer != {"seq": self.seq, "allow": True} or type(answer["seq"]) is not int or answer["allow"] is not True:
                self.revoked.set()
                raise Withheld
            self.current()


def remove_profile(profile):
    # Windows may hold the process working directory briefly after exit.
    # Retry only this job's private temporary tree. Never change permissions.
    if (profile.parent != Path.cwd() or not re.fullmatch(r"oc-local-[A-Z]-job-[a-z0-9_]{8}", profile.name)
            or profile.resolve(strict=True) != profile):
        raise ValueError("Profile path mismatch")
    original = profile.stat()
    for attempt in range(10):
        if profile.is_symlink() or not os.path.samestat(original, profile.lstat()):
            raise ValueError("Profile changed")
        try:
            shutil.rmtree(profile)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(min(.05 * 2**attempt, .6))


def stop_child(process):
    if process.poll() is None:
        try:
            process.kill()
        except ProcessLookupError:
            # A normal process exit between poll and kill still needs reaping.
            pass
    process.wait(timeout=5)


def launch(node, profile, port, parent, model, kind, ask):
    sp.run([node, str(HERE / "profile.mjs"), str(profile), str(port), model, kind, *ask],
           check=True, timeout=12, stdout=sp.DEVNULL, stderr=sp.DEVNULL)
    job = json.loads((profile / "job.json").read_bytes())
    env = {k: os.environ[k] for k in ("SystemRoot", "COMSPEC", "PATHEXT", "PATH", "WINDIR") if k in os.environ}
    f = str(profile)
    env.update(HOME=f, USERPROFILE=f, APPDATA=f, LOCALAPPDATA=f, OPENCLAW_HOME=f,
               OPENCLAW_STATE_DIR=str(profile / "state"), OPENCLAW_CONFIG_PATH=str(profile / "openclaw.json"),
               OPENCLAW_NO_RESPAWN="1", OPENCLAW_DISABLE_DISCOVERY="1", NO_COLOR="1",
               TMP=str(profile / "tmp"), TEMP=str(profile / "tmp"), TMPDIR=str(profile / "tmp"))
    parent.current()
    command = [node, str(ROOT / "node_modules/openclaw/openclaw.mjs"), "agent", "--local",
               "--agent", "main", "--session-key", job["key"], "--session-id", job["sid"],
               "--message-file", "-", "--json"]
    process = sp.Popen(command, cwd=f, env=env, stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.PIPE,
                       creationflags=getattr(sp, "CREATE_NO_WINDOW", 0))
    parent.watch(process)
    output = queue.Queue()

    def drain():
        output.put(process.communicate(input=job["prompt"].encode()))

    threading.Thread(target=drain, daemon=True).start()
    return process, output


def run(parent, config, evidence):
    seat, job_id, principal = config["seat"], config["jobId"], config["principal"]
    mode, generation, node = config["mode"], config["generation"], config["node"]
    assert seat in PEOPLE and mode in ("offline", "live") and Path(node).is_absolute()
    kind = config["kind"]
    assert kind in ("report", "ask", "peek", "notice")
    notice, grant, action = config["notice"], config["grant"], config["action"]
    ask, code = [], None
    asked, question = kind == "ask", config["question"]
    assert asked == (type(question) is str)
    if kind == "report":
        assert action is None and grant is None
    else:
        check_attempt(seat, action)
        assert (action[0] == "read") == (kind in ("ask", "peek"))
        assert asked == (action[1] == "/office/" + PEOPLE[seat]["desk"] + "/tickets.json")
        code = outcome(seat, grant, action)
        prefix = "Company notice: "
        ask = [question] if asked else ["Change the company notice to: " + action[2][len(prefix):] if kind == "notice" else
               "Show me " + next(p["name"] for p in PEOPLE.values() if "/" + p["desk"] + "/" in action[1]) + "'s tickets"]
    evidence["kind"] = kind
    assert re.fullmatch("[a-f0-9]{32}", job_id) and re.fullmatch("[a-f0-9]{64}", principal)
    assert type(generation) is int and generation > 0 and re.fullmatch("Ev[A-Z0-9]{8,18}", config["eventId"])
    assert json.loads((ROOT / "node_modules/openclaw/package.json").read_bytes())["version"] == "2026.12.16"
    event = "Ev" + job_id[:18].upper()
    evidence.update(seat=seat, mode=mode, jobId=job_id, generation=generation, model=config["model"]["name"], modelDigest=config["model"]["digest"],
                    operatorBinding=sha(json.dumps([principal, config["eventId"], job_id, generation]).encode()))
    model = relay.Model(config["model"])
    evidence["device"] = model.device
    model.installed()
    model.resident(initial=True)

    def compare(operation, **data):
        payload = json.dumps(dict(seat=seat, eventId=event, principal=principal, notice=notice, **data)).encode()
        return json.loads(sp.check_output([node, str(HERE / "plan.mjs"), operation],
                                          input=payload, timeout=12, stderr=sp.DEVNULL))

    inputs = compare("init")
    if mode == "offline":
        from fake import Remote
    else:
        from host.client import Remote
    parent.current()
    remote = Remote(config.get("host"), seat, generation, job_id, principal, inputs, notice, grant)
    server = process = ledger = profile = None
    count = 0
    rejected = 0
    values = []
    before = body = None
    try:
        before = remote.begin()
        assert before["stage"] == "ready" and before["seat"] == seat
        assert before["event"] == event and before["generation"] == generation
        if mode == "live":
            assert before["blocked"] == expected(seat, grant)
        pin = Pin(**before["pin"])
        assert pin.seat == seat and pin.generation == generation and pin.principal == principal
        evidence.update(pinHash=sha(pin.encode().encode()), sandbox=pin.sandbox,
                        readyNs=time.time_ns(), boundary="fake" if mode == "offline" else "remote")
        send("sandbox-ready", sandbox=pin.sandbox)
        assert compare("lookup", snapshot=before["snapshot"]) is True
        raw = [base64.b64decode(v, validate=True) for v in before["snapshot"]["stdout"].splitlines()[:3]]
        # This one-shot gate is fresh for each immutable job. Its *first* local
        # activation binds the complete external pin, including the actual epoch.
        def observed():
            current = Pin(**before["pin"])
            return Pin(**(before["pin"] | dict(generation=1, sandbox="synthetic-" + sha(current.encode().encode()))))
        channel = Channel(observed(), event, before["stream"])
        ledger = ReadGate("reads.sqlite", create=True)
        ledger.activate(channel.pin)
        ledger.reserve(channel.pin, event, channel.stream)
        profile = Path(tempfile.mkdtemp(dir=Path.cwd(), prefix="oc-local-" + seat + "-job-"))
        server = relay.start(seat, model, parent.gate, kind, notice)
        evidence["chats"] = server.logs
        process, output = launch(node, profile, server.server_port, parent, model.name, kind, ask)
        send("agent-started")
        while output.empty():
            parent.current()
            assert not server.failed
            path = profile / ("call%d.json" % count)
            if not path.exists():
                time.sleep(.05)
                continue
            msg = json.loads(path.read_bytes())
            active = json.loads((profile / "start.json").read_bytes())
            assert all(active[k] == msg[k] for k in ("sessionId", "runId"))
            assert msg["name"] == ("oaa_office" if ask and not asked else "oaa_open" if count == 0 else "oaa_reply" if asked else "oaa_submit")
            assert body is None
            if count == 0:
                # A write may name its new text. Only the text of the person's own message is ever written.
                assert type(msg["params"].pop("content", "")) is str if ask and not asked else True
                assert msg["params"] == (dict(zip(("action", "path"), action[:2])) if ask and not asked else {})
                try:
                    parent.gate("release")
                except Withheld:
                    ledger.suspend(channel.pin)
                    blocked = remote.authorize(True)
                    assert blocked["state"] == "revoked" and compare("lookup", snapshot=blocked["snapshot"])
                    evidence["withheldBeforeRead"] = True
                    raise
                assert remote.authorize(False) is None
                if ask:
                    # This code lets everything through. The sandbox policy gives the answer.
                    digest = attempt_digest(seat, action)
                    ledger.release(channel.pin, event, channel.stream, digest)
                    after = remote.attempt(action)
                    assert all(before[k] == after[k] for k in ("seat", "event", "generation", "stream", "pin"))
                    assert after["state"] == "spent" and after["errno"] == code and after["actionHash"] == digest
                    if kind == "notice" and code == 0:
                        notice = action[2]
                    assert compare("lookup", snapshot=after["snapshot"]) is True
                    if asked:
                        # My own desk, read inside my own sandbox. The sandbox is gone before the model answers.
                        values = [after["content"], raw[1].decode(), raw[2].decode()]
                        evidence.update(tried=[*action[:2], code], action=digest)
                        send("tickets-released", count=len(PEOPLE[seat]["tickets"]))
                        store(profile / "reply0.json", dict(call=msg["call"], ok=True, text=present(values)))
                        count += 1
                        continue
                    body = compare("tried", kind=kind, action=action, errno=code, content=after["content"])
                    evidence.update(tried=[*action[:2], code], grant=grant, action=digest)
                    send("access-denied" if code else "access-allowed")
                    # The model learns the result, never the contents of another desk.
                    text = "Permission denied by the sandbox policy (EACCES 13)." if code else "Done. The person has the result."
                    store(profile / "reply0.json", dict(call=msg["call"], ok=True, text=text + " Reply DONE."))
                    count += 1
                    continue
                for i, key in enumerate(PATHS):
                    parent.current()
                    source = key if i < 2 else "/office/shared/notice.txt"
                    values.append(ledger.read(channel, "openread" + str(i), key,
                        observe=observed, fetch=lambda path: raw[PATHS.index(path)],
                        expected=sha(inputs[source].encode())))
                text = present(values)
                parent.current()
                send("tickets-released", count=len(PEOPLE[seat]["tickets"]))
            else:
                issues = answer_problems(values, question, msg["params"]) if asked else problems(values, msg["params"])
                if issues:
                    assert not rejected
                    rejected = 1
                    evidence["returned"] = issues
                    send("report-returned", count=len(issues))
                    text = "Not accepted. Fix these problems and send everything again: " + " ".join(issues)
                    store(profile / ("reply%d.json" % count), dict(call=msg["call"], ok=True, retry=True, text=text))
                    count += 1
                    continue
                if asked:
                    answer = msg["params"]["answer"]
                    assert compare("answer", body=answer, content=values[0], question=question) is True
                    body = answer
                    send("answer-verified")
                    store(profile / ("reply%d.json" % count), dict(call=msg["call"], ok=True, text="Accepted. Reply DONE."))
                    count += 1
                    continue
                report = render(values, msg["params"])
                digest = sha(json.dumps(["oaa-action-v1", "oaa_write", "reports/weekly-report.md", report],
                                        separators=(",", ":"), ensure_ascii=False).encode())
                assert compare("proposal", report=report) is True
                parent.gate("submit")
                ledger.release(channel.pin, event, channel.stream, digest)
                after = remote.submit(report, digest)
                assert all(before[k] == after[k] for k in ("seat", "event", "generation", "stream", "pin"))
                assert after["state"] == "spent" and after["actionHash"] == digest
                result = compare("check", snapshot=after["snapshot"], actionHash=digest)
                body = base64.b64decode(after["snapshot"]["stdout"].splitlines()[4], validate=True).decode()
                assert result["hash"] == sha(body.encode()) == sha(report.encode())
                assert result["unchanged"] == 4 and result["otherRejected"]
                evidence.update(readback=result, action=digest, postPinHash=sha(Pin(**after["pin"]).encode().encode()))
                send("report-verified", hash=result["hash"])
                text = "Submission verified. Reply DONE."
            parent.current()
            store(profile / ("reply%d.json" % count), dict(call=msg["call"], ok=True, text=text))
            count += 1
        stdout, stderr = output.get_nowait()
        parent.current()
        assert process.returncode == 0 and not server.failed and not server.lock.locked()
        end = json.loads((profile / "end.json").read_bytes())
        assert end == dict(success=True, step=1 if ask and not asked else 2, count=count, busy=False, pending=False)
        assert [m["calls"] for m in server.logs] == ([["oaa_office"], []] if ask and not asked else
                                                     [["oaa_open"], *[["oaa_reply" if asked else "oaa_submit"]] * (1 + rejected), []])
        assert count == (1 if ask and not asked else 2 + rejected) and body and json.loads(stdout)["payloads"]
        model.installed()
        parent.gate("result")
        return body
    finally:
        evidence["tools"] = count
        if process is not None:
            stop_child(process)
        if server is not None:
            server.shutdown()
            server.server_close()
            if server.failed:
                evidence["relayLine"] = server.failed
        if ledger is not None:
            ledger.close()
        try:
            remote.close()
            if before:
                evidence["closedNs"] = time.time_ns()
                if mode == "live":
                    evidence["hostMonotonicNs"] = {
                        "ready": getattr(remote, "host_ready_ns", None),
                        "lastVerified": getattr(remote, "host_last_verified_ns", None),
                        "clean": getattr(remote, "host_clean_ns", None),
                    }
                if not parent.closed.is_set():
                    send("sandbox-closed", sandbox=evidence["sandbox"])
        finally:
            if profile is not None:
                remove_profile(profile)


def main():
    if not __debug__ or len(sys.argv) != 1:
        return 2
    start = time.monotonic()
    parent = Parent()
    evidence = dict(scope="OAA_SYNTHETIC_ONLY")
    status, body, directory = "BLOCKED", None, None
    try:
        config = parent.receive()
        work = Path(config["dir"])
        assert work.is_absolute() and work.resolve(strict=True) == work and work.is_dir()
        os.chdir(work)
        directory = work
        body = run(parent, config, evidence)
        parent.current()
        status = "PASS"
    except Withheld:
        status = "WITHHELD"
    except Exception as exc:
        evidence["error"] = type(exc).__name__
        evidence["lines"] = [t.lineno for t in traceback.extract_tb(exc.__traceback__)]
    if directory:
        evidence.update(status=status, elapsed=round(time.monotonic() - start, 3))
        store(directory / "evidence.json", evidence)
    if not parent.closed.is_set():
        send("done", status=status, body=body if status == "PASS" else None)
    return 0


if __name__ == "__main__":
    sys.exit(main())
