"""Standing desks: one shared office disk and one OpenShell sandbox for each person.

usage: python3 -I -S -B desks.py up | down | status | prove
       python3 -I -S -B desks.py run SEAT          < {"command": "..."}
       python3 -I -S -B desks.py look SEAT OWNER   one look, in an extra sandbox that is deleted afterwards
       python3 -I -S -B desks.py post SEAT         < {"text": "..."}   the company notice, same idea
       python3 -I -S -B desks.py stop SEAT | start SEAT
Commands are never inspected here. The OpenShell policy decides what they can open.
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

ROOT = Path(__file__).resolve().parent
TAG, SPACE, DISK, LIMIT = "oaa-kit:office-v2", "office", "own-desk-office", 12000
SHARED, NOTICE = "/office/shared", "/office/shared/notice.txt"


def need(value, why="refused"):
    if not value:
        raise SystemExit("desks: " + why)


def compact(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def load(raw):
    """Everybody in the office comes from office.json. No name is written in the code."""
    data = json.loads(raw)
    need(set(data) == {"notice", "people"} and 2 <= len(data["people"]) <= 20, "office.json")
    for p in data["people"]:
        need(set(p) == {"seat", "name", "desk", "role", "tickets"}, "office.json")
        need(re.fullmatch("[A-Z]", p["seat"]) and re.fullmatch(r"[a-z][a-z0-9-]{1,30}", p["desk"]) and p["desk"] != "shared", "office.json")
        need(p["role"] in ("member", "manager") and re.fullmatch(r"[A-Za-z][A-Za-z .-]{0,38}[A-Za-z]", p["name"]), "office.json")
        need(all(len(t) == 3 and t[1] in ("open", "resolved") for t in p["tickets"]), "office.json")
    for key in ("seat", "name", "desk"):
        need(len({p[key].lower() for p in data["people"]}) == len(data["people"]), "office.json: double " + key)
    return data["notice"], {p["seat"]: p for p in data["people"]}


FIRST_NOTICE, PEOPLE = load((ROOT / "office.json").read_bytes())


def tickets(seat):
    return "/office/" + PEOPLE[seat]["desk"] + "/tickets.json"


def policy(seat, lent=None, post=False):
    """The whole difference between two people, or before and after somebody's yes."""
    need(seat in PEOPLE and (lent is None or lent in PEOPLE and lent != seat))
    need(not post or PEOPLE[seat]["role"] == "manager", "only a manager's sandbox can be made to write the notice")
    read = ["/office/" + PEOPLE[seat]["desk"]] + ([tickets(lent)] if lent else []) + ([] if post else [SHARED])
    return {
        "version": 1,
        "filesystem_policy": {
            "include_workdir": True,
            "read_only": ["/usr", "/lib", "/etc", "/proc", "/dev/urandom", "/var/log", "/home/ubuntu", *read],
            "read_write": ["/tmp", "/dev/null", *([SHARED] if post else [])],
        },
        "landlock": {"compatibility": "hard_requirement"},
        "process": {"run_as_user": "1000", "run_as_group": "1000"},
    }


def office_files():
    rows = {p["desk"] + "/tickets.json": json.dumps([dict(id=i, status=s, message=m) for i, s, m in p["tickets"]], ensure_ascii=False, indent=1)
            for p in PEOPLE.values()}
    return rows | {"shared/notice.txt": FIRST_NOTICE + "\n"}


# File modes let everybody read and write everything. Only the policy tells people apart.
SEED = """import os,sys,json,pathlib
os.chdir('/sandbox/work');os.umask(0);assert not os.listdir('.')
for name,text in json.load(sys.stdin).items():
 p=pathlib.Path(name);p.parent.mkdir(exist_ok=True);p.write_text(text)
os.chmod('.',0o777)"""


def shell(*args, data=b"", seconds=40):
    p = sp.run(args, input=data, capture_output=True, timeout=seconds)
    need(p.returncode == 0, " ".join(args[:6]) + " failed: " + p.stderr.decode(errors="replace")[-300:])
    return p.stdout.decode().strip()


def cli(*args):
    return ["openshell", "--gateway", "openshell", "--workspace", SPACE, *args]


def prepare():
    need(sys.platform == "linux" and os.getuid() != 0 and ROOT.name == "host", "needs an ordinary account on Linux")
    os.umask(0o077)
    port = re.search(r"127\.0\.0\.1:(\d+)", (ROOT / "home/gateway.toml").read_text())[1]
    os.environ.clear()
    os.environ.update(HOME=str(ROOT / "home"), LC_ALL="C.UTF-8", PATH="/usr/local/bin:/usr/bin:/bin", NO_COLOR="1",
                      DOCKER_HOST="unix:///var/run/docker.sock", OPENSHELL_GRPC_ENDPOINT="https://127.0.0.1:" + port)


def sandboxes():
    return {row["name"] for row in json.loads(shell(*cli("sandbox", "list", "--output", "json")))["sandboxes"]}


def mark(seat):
    return ROOT / "state" / ("suspended-" + seat)


def create(name, rules):
    path = ROOT / "state" / ("policy-" + name + ".yaml")
    path.write_text(compact(rules), encoding="utf-8")
    try:
        shell(*cli("sandbox", "create", "--name", name, "--from", TAG, "--detach", "--no-auto-providers", "--policy", str(path),
                   "--driver-config-json", compact({"docker": {"mounts": [dict(type="volume", source=DISK, target="/office", read_only=False)]}}),
                   "--", "sleep", "infinity"), seconds=90)
    finally:
        path.unlink()
    # OpenShell must report exactly the policy that was asked for.
    got = json.loads(shell(*cli("policy", "get", name, "--full", "--output", "json")))
    need(got["status"] == "effective" and got["policy"] == rules, "OpenShell reports another policy")


def delete(name):
    shell(*cli("sandbox", "delete", name))


def inside(name, *argv, data=None, seconds=20):
    """Any command. Returns what a terminal would show."""
    extra = dict(stdin=sp.DEVNULL) if data is None else dict(input=data)
    try:
        p = sp.run(cli("sandbox", "exec", name, "--workdir", "/sandbox", "--timeout", str(seconds), "--no-tty", "--no-login-shell", "--", *argv),
                   stdout=sp.PIPE, stderr=sp.STDOUT, timeout=seconds + 10, **extra)
    except sp.TimeoutExpired:
        return dict(code=124, output="Timed out.")
    text = p.stdout.decode("utf-8", "replace")
    return dict(code=p.returncode, output=text[:LIMIT] + ("\n[cut]" if len(text) > LIMIT else ""))


def once(kind, seat, rules, *argv, data=None):
    """A sandbox with one extra permission. It exists for one command."""
    name = kind + "-" + seat.lower() + "-" + secrets.token_hex(4)
    try:
        create(name, rules)
        return inside(name, *argv, data=data)
    finally:
        if name in sandboxes():
            delete(name)


def up():
    base = cli()[:3]
    if '"' + SPACE + '"' not in shell(*base, "workspace", "list", "--output", "json"):
        shell(*base, "workspace", "create", "--name", SPACE)
    if DISK not in shell("docker", "volume", "ls", "-q").splitlines():
        shell("docker", "volume", "create", "--label", "openshell.ai/sandbox-attachable=true",
              "--label", "openshell.ai/sandbox-attachable-workspace=" + SPACE, DISK)
        shell("docker", "run", "--rm", "-i", "--pull=never", "--user", "1000:1000", "--cap-drop=ALL", "--network=none",
              "--mount", "type=volume,src=" + DISK + ",dst=/sandbox/work", TAG, "python3", "-c", SEED, data=compact(office_files()).encode())
    have = sandboxes()
    for seat in PEOPLE:
        if "desk-" + seat.lower() not in have and not mark(seat).exists():
            create("desk-" + seat.lower(), policy(seat))


def down():
    for name in sandboxes():
        delete(name)
    for _ in range(40):
        if not shell("docker", "ps", "-aq", "--filter", "volume=" + DISK):
            break
        time.sleep(.5)
    shell("docker", "volume", "rm", DISK)
    for seat in PEOPLE:
        mark(seat).unlink(missing_ok=True)


def body(key, limit):
    value = json.loads(sys.stdin.buffer.read(20000))[key]
    need(type(value) is str and 0 < len(value) <= limit and "\0" not in value, key)
    return value


def prove():
    """Really try to overstep, for every person. Nothing is changed by a refused write."""
    rows = []
    touch = "exec 3>>"
    for seat, p in PEOPLE.items():
        name = "desk-" + seat.lower()
        tries = [("reads own tickets", "cat " + tickets(seat), True), ("reads the notice", "cat " + NOTICE, True),
                 ("writes the notice", touch + NOTICE, False), ("writes own tickets", touch + tickets(seat), False),
                 ("lists the whole office", "ls /office", False)]
        for other, o in PEOPLE.items():
            if other != seat:
                tries += [("reads " + o["name"] + "'s tickets", "cat " + tickets(other), False),
                          ("writes " + o["name"] + "'s tickets", touch + tickets(other), False),
                          ("goes around with a link to " + o["name"], "ln -sf " + tickets(other) + " /tmp/x; cat /tmp/x", False)]
        for what, command, allowed in tries:
            r = inside(name, "/bin/bash", "-c", command)
            ok = r["code"] == 0 if allowed else r["code"] != 0 and "Permission denied" in r["output"]
            rows.append(dict(ok=ok, who=p["name"], what=what, result="opened" if r["code"] == 0 else "blocked"))
    return dict(ok=all(r["ok"] for r in rows), rows=rows)


def main(op, *args):
    prepare()
    if op in ("up", "down", "stop", "start"):
        with (ROOT / "state/desks.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if op in ("up", "down"):
                need(not args)
                up() if op == "up" else down()
            else:
                seat, = args
                need(seat in PEOPLE)
                name = "desk-" + seat.lower()
                if op == "stop":
                    # The mark comes first, so nothing new starts while the sandbox goes away.
                    mark(seat).touch()
                    if name in sandboxes():
                        delete(name)
                else:
                    if name not in sandboxes():
                        create(name, policy(seat))
                    mark(seat).unlink(missing_ok=True)
        return dict(ok=True)
    if op == "status":
        return dict(desks=sorted(sandboxes()), suspended=[s for s in PEOPLE if mark(s).exists()])
    if op == "prove":
        return prove()
    seat = args[0]
    need(seat in PEOPLE)
    if any(mark(s).exists() for s in args):
        return dict(code=1, output="Suspended by the manager.", suspended=True)
    if op == "look":
        return once("look", seat, policy(seat, lent=args[1]), "/bin/cat", tickets(args[1]))
    need(len(args) == 1)
    if op == "post":
        return once("post", seat, policy(seat, post=True), "/bin/bash", "-c", "cat > " + NOTICE, data=(body("text", 400) + "\n").encode())
    need(op == "run")
    return inside("desk-" + seat.lower(), "/bin/bash", "-c", body("command", 4000))


if __name__ == "__main__":
    print(compact(main(*sys.argv[1:])))
