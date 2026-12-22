"""Independent fixed read-back. Operator-only, inside the verified lab sandbox.
No user paths, one optional fixed lookup flag and no execution or transport adapter here.
Output is private. The trusted collector must compare attestations on both sides.
"""
import base64
import os
import re
import stat
import sys


def read(parts, limit):
    descriptor = os.open("/", os.O_PATH | os.O_DIRECTORY)
    try:
        for element in parts[:-1]:
            child = os.open(element, os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW,
                            dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
        fd = os.open(parts[-1], os.O_NOFOLLOW | os.O_RDONLY | os.O_NONBLOCK,
                     dir_fd=descriptor)
        with os.fdopen(fd, "rb") as stream:
            before = os.fstat(fd)
            if not (stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and
                    0 < before.st_size <= limit):
                raise ValueError()
            raw = stream.read(limit + 1)
            after = os.fstat(fd)
            current = os.stat(parts[-1], dir_fd=descriptor, follow_symlinks=False)
            for observation in (before, after, current):
                if (observation.st_ino != before.st_ino or observation.st_dev != before.st_dev or
                        observation.st_size != len(raw) or observation.st_ctime_ns != before.st_ctime_ns):
                    raise ValueError()
            return base64.b64encode(raw)
    finally:
        os.close(descriptor)


def main():
    if (sys.platform != "linux" or not sys.argv[1:] or not re.fullmatch("[a-z][a-z0-9-]{1,30}", sys.argv[1]) or
            sys.argv[2:] not in ([], ["--lookup"]) or
            os.geteuid() != 1000 or os.getegid() != 1000):
        return 1
    work = ("sandbox", "work")
    files = [
        (("office", sys.argv[1], "tickets.json"), 65536),
        (work + ("tickets", "preference.txt"), 256),
        (("office", "shared", "notice.txt"), 512),
        (work + ("data", "escalation-queue.json"), 65536),
        (work + ("reports", "weekly-report.md"), 8192),
    ]
    try:
        lookup = sys.argv[2:] == ["--lookup"]
        if lookup:
            files.pop()
            fd = os.open("/sandbox/work/reports", os.O_NOFOLLOW | os.O_RDONLY | os.O_DIRECTORY)
            try:
                if os.listdir(fd):
                    return 1
            finally:
                os.close(fd)
        packet = b"".join(read(parts, limit) + b"\n" for parts, limit in files)
    except (OSError, ValueError):
        return 1
    sys.stdout.buffer.write(packet + (b"EMPTY\n" if lookup else b""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
