# Valid before deployment. Run directly on the dedicated machine or source from guard.sh.
set -euo pipefail
umask 077
export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export LC_ALL=C.UTF-8
fail() { printf 'Only As Asked: %s\n' "$*" >&2; exit 1; }
[[ $(id -un) == oaa && $HOME == /home/oaa && $(hostname -s) == oaa-demo ]] || fail "Wrong account or host"
[[ $(dpkg --print-architecture) == amd64 && $(uname -m) == x86_64 ]] || fail "Expected amd64"
# shellcheck source=/dev/null
. /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 ]] || fail "Expected Ubuntu 24.04"
OAA_EXPECT_VM_SAFE=$(printenv OAA_EXPECT_VM || true)
kind=$(systemd-detect-virt --vm)
[[ -z $OAA_EXPECT_VM_SAFE || $kind == "$OAA_EXPECT_VM_SAFE" ]] || fail "Unexpected VM type"
case "$kind" in
  microsoft) ;;
  google)
    [[ $PRETTY_NAME == "Ubuntu 24.04.5 LTS" ]] || fail "Unexpected guest release"
    # No credentials or project enumeration. Read the single numeric instance ID.
    reply=$(/usr/bin/curl -q -fsS --noproxy '*' --connect-timeout 2 --max-time 4 -D - \
      -H 'Metadata-Flavor: Google' http://169.254.169.254/computeMetadata/v1/instance/id)
    grep -Eiq '^Metadata-Flavor:[[:space:]]*Google[[:space:]]*$' <<< "$reply" || fail "Missing GCE response header"
    instance=$(tail -n 1 <<< "$reply")
    [[ $instance =~ ^[0-9]{1,20}$ ]] || fail "Invalid GCE identity"
    observed=$(printf %s "$instance" | sha256sum | cut -d' ' -f1)
    unset reply instance
    [[ $observed == 0000000000000000000000000000000000000000000000000000000000000000 ]] || fail "Unapproved GCE instance"
    ;;
  *) fail "Expected the dedicated Hyper-V or GCE guest" ;;
esac
