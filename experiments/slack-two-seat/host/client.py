"""Operator client. One restricted SSH stdio exchange per fresh job."""
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess as sp
import sys
import threading
from .contract import (HEX, NOTICE, attempt_digest, check_action, check_pin, check_snapshot, compact, event, expected,
                       fixtures, manifest, need, office_files, outcome, validate)


def validate_config(config):
    need(type(config) is dict and set(config) == {"ssh", "sshConfig", "destination", "root", "image", "port"})
    ssh = config["ssh"]
    need(isinstance(ssh, str) and (ssh == "ssh" or ssh == "local" and sys.platform == "linux" or (
        Path(ssh).is_absolute() and Path(ssh).name.lower() in ("ssh", "ssh.exe"))))
    # Optional operator-owned OpenSSH file. The fixed options below still win.
    extra = config["sshConfig"]
    need(isinstance(extra, str) and (extra == "" or Path(extra).is_absolute()))
    root = config["root"]
    need(isinstance(root, str) and re.fullmatch(r"/[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)+", root))
    need(str(PurePosixPath(root)) == root and root.endswith("/host"))
    need(isinstance(config["destination"], str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}", config["destination"]))
    need(isinstance(config["image"], str) and re.fullmatch("sha256:" + HEX, config["image"]))
    need(config["image"] != "sha256:" + "0" * 64 and type(config["port"]) is int and 1024 <= config["port"] <= 65535)
    return True


def command(config, check=False):
    validate_config(config)
    start = ("cd " + config["root"] + " && exec /usr/bin/timeout --kill-after=5s 290s "
             "/usr/bin/python3 -I -S -B -u server.py" + (" --check" if check else ""))
    if config["ssh"] == "local":
        # Everything on one Linux machine, under the account that owns the host folder.
        return ["/bin/bash", "-c", start]
    extra = ["-F", config["sshConfig"]] if config["sshConfig"] else []
    return [config["ssh"], *extra, "-T", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes",
            "-oClearAllForwardings=yes", "-oForwardAgent=no", "-oForwardX11=no",
            "-oControlMaster=no", "-oControlPath=none", "-oConnectTimeout=10",
            "-oServerAliveInterval=10", "-oServerAliveCountMax=2", config["destination"], start]


class Remote:
    def __init__(self, config, seat, generation, job_id, principal, inputs, notice=NOTICE, grant=None, check=False):
        validate_config(config)
        need(inputs == fixtures(seat, notice))
        self.job = dict(seat=seat, generation=generation, id=job_id, principal=principal,
                        port=config["port"], image=config["image"], manifest=manifest(),
                        notice=notice, grant=grant)
        self.notice = notice
        validate(self.job)
        self.process = None
        self.argv = command(config, check)
        self.state = "new"

    def send(self, op, **args):
        msg = dict(op=op, id=self.job["id"], stream=self.stream, seat=self.job["seat"], **args)
        self.process.stdin.write(compact(msg).encode() + b"\n")
        self.process.stdin.flush()

    def receive(self, stage):
        raw = self.process.stdout.readline(32768)
        need(raw.endswith(b"\n"))
        value = json.loads(raw)
        need(value["stage"] == stage and value["seat"] == self.job["seat"] and value["id"] == self.job["id"])
        need(value["event"] == event(self.job) and value["generation"] == self.job["generation"])
        tick = value["hostNs"]
        need(type(tick) is int and tick > getattr(self, "last_tick", 0))
        self.last_tick = tick
        if stage == "ready":
            self.host_ready_ns = tick
            need(re.fullmatch(HEX, value["stream"]))
            self.stream = value["stream"]
            self.pin = dict(value["pin"])
            check_pin(self.job, self.pin)
            need(value["blocked"] == expected(self.job["seat"], self.job["grant"]))
        need(value["stream"] == self.stream and value["pin"] == self.pin)
        if stage in ("ready", "written", "blocked", "tried"):
            check_snapshot(self.job["seat"], self.notice, value["snapshot"], self.report if stage == "written" else None)
        if stage in ("written", "blocked", "tried"):
            self.host_last_verified_ns = tick
        if stage == "clean":
            self.host_clean_ns = tick
        return value

    def begin(self):
        need(self.state == "new")
        self.state = "starting"
        # Without this flag Windows opens a visible console for ssh and its proxy.
        env = None if self.argv[0] != "/bin/bash" else dict(os.environ, HOME=os.path.expanduser("~"))
        self.process = sp.Popen(self.argv, env=env, stdin=sp.PIPE, stdout=sp.PIPE, stderr=sp.DEVNULL,
                                creationflags=getattr(sp, "CREATE_NO_WINDOW", 0))
        self.timer = threading.Timer(287, self.process.kill)
        self.timer.daemon = True
        self.timer.start()
        self.process.stdin.write(compact(self.job).encode() + b"\n")
        self.process.stdin.flush()
        reply = self.receive("ready")
        self.state = "ready"
        return reply

    def authorize(self, stop):
        need(self.state == "ready" and type(stop) is bool)
        self.state = "pending"
        self.send("suspend" if stop else "read")
        self.receive("suspended" if stop else "allowed")
        if stop:
            result = self.receive("blocked")
            need(result["state"] == "revoked")
            self.finish()
            return result
        self.state = "allowed"

    def submit(self, report, digest):
        need(self.state == "allowed")
        self.state = "pending"
        self.report = check_action(self.job["seat"], report, digest, self.notice)
        self.send("accept", report=report, digest=digest)
        result = self.receive("written")
        need(result["state"] == "spent" and result["actionHash"] == digest)
        self.finish()
        return result

    def attempt(self, action):
        """Let the sandbox try it. An answer that differs from the policy stops the job."""
        need(self.state == "allowed")
        self.state = "pending"
        seat, grant = self.job["seat"], self.job["grant"]
        digest, code = attempt_digest(seat, action), outcome(seat, grant, action)
        read = action[0] == "read"
        content = office_files(self.notice)[action[1][len("/office/"):]] if read and code == 0 else None
        if not read and code == 0:
            self.notice = action[2]
        self.send("attempt", action=action)
        result = self.receive("tried")
        need(result["state"] == "spent" and type(result["errno"]) is int and result["errno"] == code)
        need(result["actionHash"] == digest and result["content"] == content)
        self.finish()
        return result

    def finish(self):
        self.receive("clean")
        need(self.process.wait(timeout=10) == 0 and not self.process.stdout.read(1))
        self.state = "clean"

    def close(self):
        if self.process is None:
            return
        process = self.process
        try:
            process.stdin.close()
            process.wait(timeout=20)
            need(self.state == "clean")
        finally:
            self.timer.cancel()
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)
            process.stdout.close()
            self.process = None
