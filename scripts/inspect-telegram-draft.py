#!/usr/bin/env python3
"""Verify one Telegram approval and independently read the fixed synthetic draft."""
import os
from pathlib import Path
import runpy
import stat
import subprocess
import sys

# Share only the fixed readback code. The TUI selector must remain local-only.
DRAFT = runpy.run_path(str(Path(__file__).with_name("inspect-draft.py")))
ev = DRAFT["ev"]
NODE = "/usr/local/bin/node"
LIMIT = 64 * 1024
SCHEMA = "oaa.telegram-draft.v1"


def private_meta(info, uid, directory):
    ev.require(info.st_uid == uid and uid != 0, "owner")
    if directory:
        ev.require(stat.S_ISDIR(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o700, "directory")
    else:
        ev.require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and
                   stat.S_IMODE(info.st_mode) in (0o400, 0o600) and 0 < info.st_size <= LIMIT, "file")


def private_ledger(path):
    name = path.name
    ev.require(name.endswith(".jsonl") and ev.valid(path.stem, ev.UUID), "name")
    directory = ev.ROOT / ".local" / "ledger"
    ev.require(path.parent.resolve(strict=True) == directory, "location")
    uid = os.geteuid()
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK

    # Open the two private directories by descriptor to prevent redirection.
    parent = os.open(directory.parent, flags | os.O_DIRECTORY)
    try:
        private_meta(os.fstat(parent), uid, True)
        folder = os.open("ledger", flags | os.O_DIRECTORY, dir_fd=parent)
    finally:
        os.close(parent)
    try:
        private_meta(os.fstat(folder), uid, True)
        with os.fdopen(os.open(name, flags, dir_fd=folder), "rb") as source:
            before = os.fstat(source.fileno())
            private_meta(before, uid, False)
            raw = source.read(LIMIT + 1)
            after = os.fstat(source.fileno())
            current = os.stat(name, dir_fd=folder, follow_symlinks=False)
            ev.require(len(raw) == before.st_size and os.path.samestat(before, current) and
                       before.st_ctime_ns == after.st_ctime_ns == current.st_ctime_ns, "change")
            return raw
    finally:
        os.close(folder)


def selection(raw, head, contract):
    ev.require(0 < len(raw) <= LIMIT and ev.valid(head, ev.BINARY_ID) and
               ev.valid(contract, ev.UUID), "input")
    # The existing observer runs verifyLedger and verifyCases against these
    # exact bytes. Never derive the expected pin from the input itself.
    result = subprocess.run(
        [NODE, str(ev.ROOT / "scripts/telegram-evidence.mjs"), "allow-once", head],
        cwd=ev.ROOT, env=ev.ENV, input=raw, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        timeout=30, check=False,
    )
    ev.require(result.returncode == 0 and len(result.stdout) <= 2048, "verifier")
    answer = ev.decode(result.stdout)
    ev.require(answer["observation"] == "OBSERVED" and answer["scope"] == "ledger-only" and
               answer["mode"] == "allow-once" and answer["terminal"] == "finished" and
               answer["draftDispatches"] == 1 and answer["verified"] == 2 and
               answer["delivery"] == answer["operatorIdentity"] == answer["independentReadback"] == "UNKNOWN",
               "observation")
    rows = [ev.decode(line) for line in raw.splitlines()]
    ev.require(len(rows) == 10 and rows[0]["contract"] == contract and
               rows[0]["data"]["origin"] == "telegram" and rows[-1]["hash"] == head and
               rows[1]["kind"] == "bound" and rows[5]["data"]["actionHash"] == DRAFT["ACTION"] and
               rows[7]["data"]["actionHash"] == DRAFT["ACTION"], "binding")
    bound = rows[1]["data"]
    ev.require(ev.valid(bound["sandboxName"], r"oc-[a-z0-9]{16}"), "sandbox")
    return bound


def readback(bound, head):
    # Re-attest on both sides of a fixed, read-only, three-file fetch.
    checked = DRAFT["inspect"](bound, head)
    ev.require(checked["status"] == "PASS" and checked["ledgerHead"] == head and
               checked["actionHash"] == DRAFT["ACTION"] and checked["contentHash"] == ev.sha(DRAFT["TEXT"]) and
               checked["matchingWrites"] == 1 and checked["unchangedInputs"] == 2, "readback")
    return {
        "schema": SCHEMA, "status": "PASS", "ledgerHead": head,
        "actionHash": checked["actionHash"], "contentHash": checked["contentHash"],
        "matchingWrites": 1, "unchangedInputs": 2, "independentReadback": "OBSERVED",
        "delivery": "UNKNOWN", "operatorIdentity": "UNKNOWN",
    }


def main(args):
    stage = "input"
    try:
        ev.require(len(args) == 3 and args[1] == "--head" and ev.valid(args[2], ev.BINARY_ID), "arguments")
        ev.require(sys.platform == "linux" and os.geteuid() != 0 and Path.home() == ev.HOME and
                   ev.ROOT == (ev.HOME / "only-as-asked").resolve(strict=True), "guest")
        path, head = Path(args[0]), args[2]
        stage = "ledger"
        bound = selection(private_ledger(path), head, path.stem)
        stage = "guest"
        ev.guard()
        stage = "readback"
        print(ev.canon(readback(bound, head)).decode("ascii"))
        return 0
    except (ev.Rejected, ValueError, KeyError, IndexError, OSError, AttributeError,
            TypeError, RecursionError, subprocess.SubprocessError):
        print(ev.canon({"schema": SCHEMA, "status": "FAIL", "stage": stage,
                        "independentReadback": "UNKNOWN"}).decode("ascii"))
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
