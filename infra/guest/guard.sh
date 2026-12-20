# Shared with the pre-deployment gate. Enforces the pinned ID on every Google guest.
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/identity.sh"
cd /home/oaa/only-as-asked
[[ $(pwd -P) =~ ^/home/oaa/(only-as-asked|releases/[a-zA-Z0-9_-]+)$ && -f policies/support.yaml ]] || fail "Untrusted project root"
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH
if env | grep -q '^OPENSHELL_'; then fail "Unset OpenShell environment overrides first"; fi
[[ ! -e $HOME/.config/openshell/gateway.env && ! -e $HOME/.config/openshell/gateway.d ]] || fail "Unexpected gateway overrides"
