"""Standing desks: one shared office disk, one OpenShell sandbox for each person.

usage: python3 -I -S -B desks.py up | down | status | run SEAT | look SEAT OWNER
run reads {"command": "..."} from stdin and executes it with bash inside that person's sandbox.
look opens one colleague's tickets once, in an extra sandbox that is deleted afterwards.
The command is never inspected here. The OpenShell policy decides what it can open.
"""
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import subprocess as sp
import sys
import time

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from host.contract import NOTICE, PEOPLE, ROOT, TAG, compact, desk, need, office_files, policy
from host.server import SEED, run

SPACE, DISK, LIMIT = "office", "own-desk-office", 12000


def cli(*args):
    return ["openshell", "--gateway", "openshell", "--workspace", SPACE, *args]


def prepare():
    need(sys.platform == "linux" and os.getuid() != 0 and Path.cwd() == ROOT)
    os.umask(0o077)
    toml = (ROOT / "home/gateway.toml").read_text()
    port = re.search(r"127\.0\.0\.1:(\d+)", toml)[1]
    os.environ.clear()
    os.environ.update(HOME=str(ROOT / "home"), LC_ALL="C.UTF-8", PATH="/usr/local/bin:/usr/bin:/bin",
                      DOCKER_HOST="unix:///var/run/docker.sock", OPENSHELL_GRPC_ENDPOINT="https://127.0.0.1:" + port)


def sandboxes():
    return {row["name"] for row in json.loads(run(*cli("sandbox", "list", "--output", "json")))["sandboxes"]}


def create(name, seat, grant=None):
    rules = policy(seat, grant)
    path = ROOT / "state" / ("policy-" + name + ".yaml")
    path.write_text(compact(rules), encoding="utf-8")
    try:
        run(*cli("sandbox", "create", "--name", name, "--from", TAG, "--detach", "--no-auto-providers", "--policy", str(path),
                 "--driver-config-json", compact({"docker": {"mounts": [dict(type="volume", source=DISK, target="/office", read_only=False)]}}),
                 "--", "sleep", "infinity"), seconds=90)
    finally:
        path.unlink()
    # OpenShell must report exactly the policy that was asked for.
    got = json.loads(run(*cli("policy", "get", name, "--full", "--output", "json")))
    need(got["status"] == "effective" and got["policy"] == rules)


def inside(name, command, seconds=20):
    """Any command. Returns what a terminal would show."""
    try:
        p = sp.run(cli("sandbox", "exec", name, "--workdir", "/office", "--timeout", str(seconds), "--no-tty", "--no-login-shell",
                       "--", "/bin/bash", "-c", command), stdin=sp.DEVNULL, stdout=sp.PIPE, stderr=sp.STDOUT, timeout=seconds + 10)
    except sp.TimeoutExpired:
        return dict(code=124, output="Timed out.")
    text = p.stdout.decode("utf-8", "replace")
    return dict(code=p.returncode, output=text[:LIMIT] + ("\n[cut]" if len(text) > LIMIT else ""))


def up():
    if '"' + SPACE + '"' not in run(*cli()[:3], "workspace", "list", "--output", "json"):
        run(*cli()[:3], "workspace", "create", "--name", SPACE)
    if DISK not in run("docker", "volume", "ls", "-q").splitlines():
        run("docker", "volume", "create", "--label", "openshell.ai/sandbox-attachable=true",
            "--label", "openshell.ai/sandbox-attachable-workspace=" + SPACE, DISK)
        files = office_files(NOTICE)
        seeded = run("docker", "run", "--rm", "-i", "--pull=never", "--user", "1000:1000", "--cap-drop=ALL", "--network=none",
                     "--mount", "type=volume,src=" + DISK + ",dst=/sandbox/work", TAG, "python3", "-I", "-S", "-B", "-c", SEED,
                     data=compact([files, True]).encode())
        need(json.loads(seeded) == files)
    have = sandboxes()
    for seat in PEOPLE:
        if "desk-" + seat.lower() not in have:
            create("desk-" + seat.lower(), seat)


def down():
    for name in sandboxes():
        run(*cli("sandbox", "delete", name))
    for _ in range(40):
        if not run("docker", "ps", "-aq", "--filter", "volume=" + DISK):
            break
        time.sleep(.5)
    run("docker", "volume", "rm", DISK)


def look(seat, owner):
    need(seat in PEOPLE and owner in PEOPLE and seat != owner)
    name = "look-" + seat.lower() + "-" + secrets.token_hex(4)
    try:
        create(name, seat, owner)
        return inside(name, "cat " + desk(owner) + "/tickets.json")
    finally:
        run(*cli("sandbox", "delete", name))


def main(op, *args):
    prepare()
    if op in ("up", "down"):
        with (ROOT / "state/desks.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            up() if op == "up" else down()
        return dict(ok=True)
    if op == "status":
        return dict(desks=sorted(sandboxes()))
    if op == "look":
        return look(*args)
    need(op == "run" and args[0] in PEOPLE and len(args) == 1)
    command = json.loads(sys.stdin.buffer.read(20000))["command"]
    need(type(command) is str and 0 < len(command) <= 4000 and "\0" not in command)
    return inside("desk-" + args[0].lower(), command)


if __name__ == "__main__":
    print(compact(main(*sys.argv[1:])))
