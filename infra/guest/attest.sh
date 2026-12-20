#!/bin/bash
# Read-only, no provider tokens or parent process configuration forwarded.
set -euo pipefail
[[ $# == 1 && $(id -un) == oaa && $(hostname -s) == oaa-demo ]] || exit 2
exec /usr/bin/env -i HOME=/home/oaa USER=oaa PATH=/usr/bin:/bin LC_ALL=C.UTF-8 \
    /usr/bin/python3 -I -B /home/oaa/only-as-asked/infra/guest/evidence.py attest "$1"
