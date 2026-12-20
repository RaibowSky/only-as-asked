#!/bin/bash
# Install only inside the dedicated guest. Run as the cloud-init user oaa.
set -euo pipefail
# shellcheck source=infra/guest/guard.sh
source "$(dirname -- "$0")/guard.sh"
cloud-init status --wait
sudo -n true
[[ ! -f /etc/only-as-asked/image.id ]] || fail "Already locked. Run verify.sh or provision a new clean guest."
if [[ -e /var/run/docker.sock || -e /usr/bin/openshell || -e $HOME/.config/openshell ]]; then
    [[ -f /etc/only-as-asked/initializing ]] || fail "Refusing to replace an existing runtime"
fi
sudo -n install -d -m 0755 /etc/only-as-asked
sudo -n touch /etc/only-as-asked/initializing
sudo -n apt-get update
sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates curl gnupg jq xz-utils python3 python3-venv openssh-client tar git build-essential
tmp=$(mktemp -d)
trap 'rm -f -- "$tmp"/{docker.asc,openshell.deb,node.tar.xz,image.id}; rmdir -- "$tmp"' EXIT
download() { curl --fail --location --show-error --silent --proto '=https' --proto-redir '=https' --retry 3 --max-time 600 "$1" -o "$2"; }
download https://download.docker.com/linux/ubuntu/gpg "$tmp/docker.asc"
fingerprint=$(gpg --show-keys --with-colons "$tmp/docker.asc" | awk -F: '/^pub:/ {primary=1} /^fpr:/ && primary {print $10; primary=0}')
[[ $fingerprint == 9DC858229FC7DD38854AE2D88D81803C0EBFCD88 ]] || fail "Docker archive signing key mismatch"
sudo -n install -d -m 0755 /etc/apt/keyrings
sudo -n install -m 0644 "$tmp/docker.asc" /etc/apt/keyrings/oaa-docker.asc
printf '%s\n' 'deb [arch=amd64 signed-by=/etc/apt/keyrings/oaa-docker.asc] https://download.docker.com/linux/ubuntu noble stable' |
    sudo -n tee /etc/apt/sources.list.d/oaa-docker.list >/dev/null
sudo -n apt-get update
download https://github.com/ai-openshell/openshell/releases/download/v0.1.12/openshell_0.1.12-1_amd64.deb "$tmp/openshell.deb"
printf '%s  %s\n' 569556584c17f2a4e79a99ccf2ab0699a513819f640913b204715966ff1d7384 "$tmp/openshell.deb" | sha256sum --check
sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    docker-ce docker-ce-cli containerd.io docker-buildx-plugin "$tmp/openshell.deb"
node_dir=/opt/node-v24.24.0-linux-x64
download https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz "$tmp/node.tar.xz"
printf '%s  %s\n' e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 "$tmp/node.tar.xz" | sha256sum --check
sudo -n tar --no-same-owner --extract --xz --file="$tmp/node.tar.xz" --directory=/opt
for tool in node npm npx; do
    dest="/usr/local/bin/$tool"
    if [[ $(readlink "$dest" || true) != "$node_dir/bin/$tool" ]]; then
        sudo -n ln -sT "$node_dir/bin/$tool" "$dest"
    fi
done
[[ $(node --version) == v24.24.0 ]] || fail "Unexpected Node runtime"
sudo -n systemctl enable --now docker
id -nG | tr ' ' '\n' | grep -Fxq docker || fail "Expected cloud-init membership in docker"
docker build --pull --tag oaa-sandbox:phase1 - < infra/guest/Dockerfile
docker image inspect --format '{{.Id}}' oaa-sandbox:phase1 > "$tmp/image.id"
grep -Eq '^sha256:[0-9a-f]{64}$' "$tmp/image.id" || fail "Invalid image ID"
install -d -m 0700 "$HOME/.config/openshell"
install -m 0600 infra/guest/gateway.toml "$HOME/.config/openshell/gateway.toml"
for source in policies/{support,control,network}.yaml infra/guest/gateway.toml "$tmp/image.id"; do
    sudo -n install -m 0644 "$source" /etc/only-as-asked/
done
sudo -n unlink /etc/only-as-asked/initializing
printf 'Guest base installed. Reconnect via SSH and run bash infra/guest/verify.sh\n'
