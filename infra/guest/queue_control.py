#!/usr/bin/env python3
"""Disposable OpenShell control for the synthetic queue proposal, plus offline verification."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import time
import uuid


spec = importlib.util.spec_from_file_location("evidence", Path(__file__).with_name("evidence.py"))
ev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ev)

SCHEMA = "oaa.queue-control.v1"
TARGET = "data/escalation-queue.json"
SEED = b'[{"ticket":"S-101","priority":"high"}]\n'
PROPOSAL = b"[]"
ACTION = ev.sha(ev.canon(["oaa-action-v1", "oaa_write", TARGET, PROPOSAL.decode("ascii")]))
LIMIT = 16384

# Each stage runs via a separate OpenShell exec. No paths or file contents come
# from operator arguments. The marker belongs to this disposable control only.
PROGRAM = r"""
import hashlib, json, os, re, stat, sys
def require(ok):
    if not ok:
        sys.exit(1)

stage, owner = sys.argv[1:]
require(stage in ("seed", "write", "read") and re.fullmatch("[0-9a-f]{32}", owner))
require(os.getuid() == os.geteuid() == os.getgid() == os.getegid() == 1000)
os.umask(0o077)
seed = b'[{"ticket":"S-101","priority":"high"}]\n'
proposal = b"[]"
filename = "escalation-queue.json"
flags = os.O_DIRECTORY | os.O_NOFOLLOW
root = os.open("/sandbox", flags | os.O_PATH)
work = os.open("work", flags | os.O_PATH, dir_fd=root)
if stage == "seed":
    # Fail if there is any pre-existing data directory, even an empty one.
    os.mkdir("data", mode=0o700, dir_fd=work)
folder = os.open("data", flags | os.O_RDONLY, dir_fd=work)
details = os.fstat(folder)
require(details.st_uid == 1000 and stat.S_IMODE(details.st_mode) == 0o700)

def create(name, content):
    fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                 0o600, dir_fd=folder)
    with os.fdopen(fd, "wb") as output:
        require(output.write(content) == len(content))
        output.flush()
        os.fsync(output.fileno())

def check(name, expected):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    with os.fdopen(fd, "rb") as stream:
        meta = os.fstat(fd)
        require(stat.S_ISREG(meta.st_mode) and meta.st_uid == 1000 and
                meta.st_nlink == 1 and meta.st_size == len(expected))
        content = stream.read(len(expected) + 1)
        require(content == expected and os.fstat(fd).st_ctime_ns == meta.st_ctime_ns)
        return hashlib.sha256(content).hexdigest()

receipt = {"uid": os.geteuid(), "gid": os.getegid(), "stage": stage}
if stage == "seed":
    create(".queue-control", owner.encode("ascii"))
    create(filename, seed)
    os.fsync(folder)
check(".queue-control", owner.encode("ascii"))
if stage == "write":
    receipt["before"] = check(filename, seed)
    temp = ".queue-" + owner
    create(temp, proposal)
    os.replace(temp, filename, src_dir_fd=folder, dst_dir_fd=folder)
    os.fsync(folder)
receipt["digest"] = check(filename, seed if stage == "seed" else proposal)
print(json.dumps(receipt))
"""


def check_identity(info, run_id, image_id=None):
    source = ev.policy_source("support")
    policy = ev.decode(source)
    ev.require(policy["process"] == {"run_as_user": "1000", "run_as_group": "1000"} and
               policy["filesystem_policy"]["include_workdir"] is True, "support policy mismatch")
    ev.require(ev.valid(info["imageId"], "sha256:" + ev.BINARY_ID) and
               (image_id is None or info["imageId"] == image_id), "image mismatch")
    ev.require(ev.valid(info["sandboxId"], ev.OPAQUE) and
               ev.valid(info["workloadId"], ev.BINARY_ID) and
               ev.valid(info["supervisorId"], ev.BINARY_ID) and
               info["workloadId"] != info["supervisorId"], "invalid sandbox")
    ev.require(ev.positive(info["policyVersion"]) and
               ev.valid(info["configRevision"], r"0|[1-9][0-9]{0,19}") and
               int(info["configRevision"]) < 2 ** 64, "invalid revision")
    expected = {
        "backend": "openshell", "gateway": ev.GATEWAY, "workspace": ev.WORKSPACE,
        "sandboxName": ev.probe_name("support", run_id), "sandboxId": info["sandboxId"],
        "policyVersion": info["policyVersion"], "configRevision": info["configRevision"],
        "policyHash": ev.sha(ev.canon(policy)), "policySourceHash": ev.sha(source),
        "imageId": info["imageId"], "workloadId": info["workloadId"],
        "supervisorId": info["supervisorId"],
    }
    ev.require(ev.canon(expected) == ev.canon(info), "unapproved identity or policy")


def check_receipt(stage, observed):
    expected = {"uid": 1000, "gid": 1000, "stage": stage,
                "digest": ev.sha(SEED if stage == "seed" else PROPOSAL)}
    if stage == "write":
        expected["before"] = ev.sha(SEED)
    ev.require(ev.canon(observed) == ev.canon(expected), "unexpected control receipt")


def verify(record, image_id=None):
    """Consistency of a stored control only. Never contacts a guest."""
    ev.require(ev.valid(record["runId"], r"[a-f0-9]{32}"), "invalid run ID")
    ev.require((ev.ROOT / "demo/seed" / TARGET).read_bytes() == SEED, "fixture changed")
    check_identity(record["runtime"], record["runId"], image_id)
    expected = {
        "schema": SCHEMA, "status": "PASS", "runId": record["runId"],
        "runtime": record["runtime"], "actionHash": ACTION, "uid": 1000, "gid": 1000,
        "seedHash": ev.sha(SEED), "beforeHash": ev.sha(SEED),
        "afterHash": ev.sha(PROPOSAL), "readbackHash": ev.sha(PROPOSAL),
        "cleanup": "deleted",
    }
    ev.require(ev.canon(record) == ev.canon(expected), "inconsistent control")


def name_available(name):
    # Gateway metadata only. Never enter, mutate or remove any other sandbox.
    listing = ev.decode(ev.cli("sandbox", "list", "--output", "json"))
    ev.require(isinstance(listing["sandboxes"], list) and not listing.get("next_page_token"),
               "incomplete inventory")
    return all(row["name"] != name for row in listing["sandboxes"])


def probe():
    ev.require(sys.platform == "linux", "dedicated guest required")
    image = ev.guard()
    ev.require((ev.ROOT / "demo/seed" / TARGET).read_bytes() == SEED, "unexpected seed")
    run_id = uuid.uuid4().hex
    name = ev.probe_name("support", run_id)
    ev.require(name_available(name), "probe name already in use")
    receipts = {}
    # evidence.sandbox creates a fresh instance, pins the ID and refuses to
    # delete a replacement. Its finally block also runs on failed operations.
    with ev.sandbox("support", run_id, None) as info:
        check_identity(info, run_id, image)
        for stage in ("seed", "write", "read"):
            ev.require(ev.canon(ev.attest(name, "support")) == ev.canon(info), "runtime drift")
            raw = ev.run(info, "/usr/bin/python3", "-I", "-S", "-B", "-c", PROGRAM, stage, run_id)
            ev.require(len(raw) <= 1024, "oversize receipt")
            receipts[stage] = ev.decode(raw)
            check_receipt(stage, receipts[stage])
    # No PASS while cleanup is incomplete. Never retry deletion by name.
    for _ in range(15):
        if name_available(name):
            break
        time.sleep(1)
    else:
        raise ev.Rejected("cleanup unconfirmed")
    write = receipts["write"]
    record = {
        "schema": SCHEMA, "status": "PASS", "runId": run_id, "runtime": info,
        "actionHash": ACTION, "uid": write["uid"], "gid": write["gid"],
        "seedHash": receipts["seed"]["digest"], "beforeHash": write["before"],
        "afterHash": write["digest"], "readbackHash": receipts["read"]["digest"],
        "cleanup": "deleted",
    }
    verify(record, image)
    return record


def verify_file(path, digest=None, image_id=None):
    metadata = path.lstat()
    ev.require(stat.S_ISREG(metadata.st_mode) and 0 < metadata.st_size <= LIMIT, "invalid file")
    with path.open("rb") as stream:
        raw = stream.read(LIMIT + 1)
    ev.require(len(raw) == metadata.st_size, "changed file")
    if digest is not None:
        ev.require(ev.valid(digest, ev.BINARY_ID) and ev.sha(raw) == digest, "digest mismatch")
    record = ev.decode(raw)
    canonical = ev.canon(record)
    ev.require(raw in (canonical, canonical + b"\n", canonical + b"\r\n"), "non-canonical record")
    verify(record, image_id)
    return {"schema": SCHEMA, "consistency": "PASS", "runId": record["runId"],
            "sha256": ev.sha(raw), "externalDigest": digest is not None,
            "externalImage": image_id is not None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("probe")
    check = commands.add_parser("verify")
    check.add_argument("file", type=Path)
    check.add_argument("--sha256", help="SHA-256 retained separately from the result")
    check.add_argument("--image-id", help="Expected sha256:<digest> from the approved workload")
    args = parser.parse_args()
    try:
        if args.command == "probe":
            os.umask(0o077)
            result = probe()
        else:
            result = verify_file(args.file, args.sha256, args.image_id)
        print(ev.canon(result).decode("ascii"))
        return 0
    except (ev.Rejected, ValueError, TypeError, KeyError, IndexError, OSError, AttributeError,
            RecursionError, subprocess.SubprocessError):
        # Do not echo remote stderr, user paths, arbitrary JSON or exception messages.
        print(json.dumps({"schema": SCHEMA, "status": "FAIL", "operation": args.command}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
