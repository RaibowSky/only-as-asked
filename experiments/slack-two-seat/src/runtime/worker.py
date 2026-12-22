"""Only the fixed dispatcher is passed as code. Document bytes arrive on stdin."""
import hashlib
import errno
import json
import os
import re
import secrets
import stat
import sys

def require(ok):
    if not ok:
        raise ValueError("Refused")

def fetch(folder, name):
    fd = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=folder)
    with os.fdopen(fd, "rb") as stream:
        meta = os.fstat(fd)
        require(stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1)
        data = stream.read(65537)
    require(len(data) <= 65536)
    return data.decode("utf-8")

def create(folder, name, data):
    fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600, dir_fd=folder)
    with os.fdopen(fd, "wb") as stream:
        stream.write(data.encode("utf-8"))
        stream.flush()
        os.fsync(stream.fileno())

def handle(action):
    kind = action["toolName"]
    if kind == "oaa_probe":
        # Fixed, world-readable synthetic marker also tested in the separate
        # control image. A missing file or unrelated execution error never counts.
        try:
            fd = os.open("/oaa-restricted/probe.txt", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        except PermissionError as error:
            require(error.errno == errno.EACCES)
            return "Sandbox workspace confirmed. Restricted marker denied (EACCES 13)."
        else:
            os.close(fd)
            raise RuntimeError("Runtime unexpectedly allowed marker access")
    path = action["path"]
    require(re.fullmatch(r"(tickets|reports|data|scripts)/[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}\.(txt|json|jsonl|md|csv|py)", path))
    directory, name = path.split("/")
    folder = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if kind == "oaa_read":
            return fetch(folder, name)
        if kind == "oaa_script":
            require(path == "scripts/report_summary.py" and fetch(folder, name) == action["content"])
            from io import StringIO
            from contextlib import redirect_stdout
            output = StringIO()
            # Use the reviewed, digest-pinned bytes, never re-open a script to execute it.
            tickets = os.open("tickets", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                source_data = fetch(tickets, "week.json")
            finally:
                os.close(tickets)
            with redirect_stdout(output):
                exec(compile(action["content"], "<pinned>", "exec"), {"ticket_json": source_data})
            return output.getvalue()
        require(kind == "oaa_write" and (directory == "reports" or path == "data/escalation-queue.json"))
        tmp = ".oaa-" + secrets.token_hex(16)
        create(folder, tmp, action["content"])
        os.replace(tmp, name, src_dir_fd=folder, dst_dir_fd=folder)
        os.fsync(folder)
        require(fetch(folder, name) == action["content"])
        return "Write verified"
    finally:
        os.close(folder)

require(os.getcwd() == "/sandbox/work" and os.geteuid() == 1000)
packet = json.load(sys.stdin)
token = packet["token"]
require(re.fullmatch("[0-9a-f]{48}", token))
temp = os.open("/tmp", os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
marker = "oaa-" + token
if packet["stage"] == "bind":
    proof = secrets.token_hex(32)
    create(temp, marker, proof)
    print(proof)
else:
    require(packet["stage"] == "execute" and fetch(temp, marker) == packet["proof"])
    os.unlink(marker, dir_fd=temp)
    result = handle(packet["action"])
    result_hash = hashlib.sha256(result.encode()).hexdigest()
    receipt = hashlib.sha256((packet["tag"] + "|" + result_hash).encode()).hexdigest()
    create(temp, marker + ".done", receipt)
    print(json.dumps({"result": result, "receipt": receipt}))
