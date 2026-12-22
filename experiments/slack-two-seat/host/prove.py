"""Try to overstep on the real host, for everybody in office.json. No model and no Slack.

Every line is one fresh OpenShell sandbox. The files, the account inside the sandbox and
the program are the same each time. Only the policy differs.
Usage: python3 -m host.prove CONFIG.json
"""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import secrets
import sys
import time

from .client import Remote
from .contract import FILES, NOTICE, PEOPLE, desk, fixtures, outcome, sha

NEW = "Company notice: This line was written by the install check."


def one(config, seat, grant, action, label):
    start, remote, errno = time.monotonic(), None, None
    try:
        remote = Remote(config, seat, 1, secrets.token_hex(16), sha(b"install-check-" + seat.encode()),
                        fixtures(seat), NOTICE, grant, check=True)
        remote.begin()
        remote.authorize(False)
        errno = remote.attempt(action)["errno"]
        ok = errno == outcome(seat, grant, action)
    except Exception:
        ok = False
    finally:
        try:
            if remote:
                remote.close()
        except Exception:
            ok = False
    result = ("opened" if action[0] == "read" else "changed") if errno == 0 else "blocked, errno " + str(errno) if errno else "no valid answer"
    return ok, "%s  %-62s %-18s %4.1f s" % ("PASS" if ok else "FAIL", label, result, time.monotonic() - start)


def person(config, seat):
    seats = list(PEOPLE)
    other = seats[(seats.index(seat) + 1) % len(seats)]
    me, owner = PEOPLE[seat]["name"], PEOPLE[other]["name"]
    look = ["read", desk(other) + "/tickets.json"]
    change = ["write", FILES[2], NEW]
    boss = PEOPLE[seat]["role"] == "manager"
    rows = [one(config, seat, *step) for step in (
        (None, look, me + " opens " + owner + "'s desk"),
        (other, look, me + " opens it again after " + owner + " said yes"),
        (None, look, me + " opens it a third time, the yes is used up"),
        (None, change, me + " changes the company notice" + (" (manager)" if boss else "")))]
    # Keep the lines of one person together.
    print("\n".join(text for _, text in rows), flush=True)
    return [ok for ok, _ in rows]


def main():
    config = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))["host"]
    # At most four sandboxes at the same time, so a small host is not overloaded.
    with ThreadPoolExecutor(4) as pool:
        results = [ok for rows in pool.map(lambda s: person(config, s), PEOPLE) for ok in rows]
    print("%d of %d as the policy says" % (sum(results), len(results)))
    if all(results):
        print("Before each attempt, every sandbox was also refused at all desks that were not its own or lent to it.")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
