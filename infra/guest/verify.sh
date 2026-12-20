#!/bin/bash
# A nonzero exit keeps the clean checkpoint gate closed.
set -euo pipefail
# shellcheck source=infra/guest/guard.sh
source "$(dirname -- "$0")/guard.sh"
[[ ! -e /etc/only-as-asked/initializing ]] || fail "Incomplete bootstrap"
[[ $(node --version) == v24.24.0 ]] || fail "Unexpected Node runtime"
dpkg --compare-versions "$(docker version --format '{{.Server.Version}}')" ge 28.0 || fail "Docker 28+ required"
cmp /etc/only-as-asked/gateway.toml "$HOME/.config/openshell/gateway.toml"
cmp /etc/only-as-asked/gateway.toml infra/guest/gateway.toml
for role in support control network; do
    cmp "/etc/only-as-asked/$role.yaml" "policies/$role.yaml"
    /usr/bin/openshell policy lint "policies/$role.yaml"
done
/usr/bin/openshell-prover check policies/support.yaml --boundary policies/control.yaml
/usr/bin/python3 -I -B infra/guest/test_evidence.py
/usr/bin/python3 -I -B infra/guest/test_result.py
/usr/bin/python3 -I -S -B tests/runtime/test_report_quality.py
/usr/bin/python3 -I -S -B tests/runtime/test_telegram_draft.py
/usr/bin/python3 -I -B infra/guest/test_queue_control.py
npm ci --ignore-scripts --no-fund --no-audit
npm run typecheck
npm test
npm run test:history
npm run test:load
npm run test:refusal
node scripts/telegram.mjs --preflight
systemctl --user daemon-reload
systemctl --user enable --now openshell-gateway
if ! /usr/bin/openshell gateway list --output json | jq -e 'any(.[]; .name == "openshell")' >/dev/null; then
    for i in {1..30}; do
        if /usr/bin/openshell gateway add https://127.0.0.1:17670 --local --name openshell >/dev/null 2>&1; then break; fi
        [[ $i -lt 30 ]] || fail "Cannot register local mTLS gateway"
        sleep 2
    done
fi
systemctl --user is-active --quiet openshell-gateway
# Activation and registration can both succeed while the Docker driver is still starting.
for i in {1..60}; do
    if timeout 8s /usr/bin/openshell --gateway openshell --workspace default sandbox list --output json 2>/dev/null |
        jq -e '.sandboxes | type == "array"' >/dev/null; then break; fi
    [[ $i -lt 60 ]] || fail "No authenticated sandbox list from the dedicated gateway"
    sleep 2
done
/usr/bin/python3 -I -B infra/guest/evidence.py probe
printf '%s\n' 'OAA_GUEST_BASE_VERIFIED'
