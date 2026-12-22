#!/bin/bash
# One Linux machine, one ordinary account. Safe to run again. Creates only files inside
# this folder, ~/.own-desk for the Slack files, one Docker image and one local gateway.
# Without PORT it takes the first free one from 17710.
# usage: bash setup.sh [PORT]
set -euo pipefail
umask 077
cd "$(dirname "$(readlink -f "$0")")"
port=${1:-}; image=oaa-kit:office-v2
say(){ printf '\n== %s\n' "$*"; }
stop(){ printf 'STOP  %s\n' "$*" >&2; exit 1; }
say '1/6 What this machine has'
[[ $(uname -s) == Linux ]] || stop 'This script is for Linux. For a Windows operator see slack/README.md.'
[[ $(id -u) != 0 ]] || stop 'Use an ordinary account, not root.'
docker info >/dev/null 2>&1 || stop 'Docker is not running or this account may not use it. Install Docker Engine and add the account to the docker group.'
[[ $(openshell --version 2>/dev/null) == 'openshell 0.1.12' ]] || stop 'OpenShell 0.1.12 is needed, exactly this version. See INSTALL.md.'
command -v openshell-gateway >/dev/null || stop 'openshell-gateway is missing. It is part of the OpenShell package.'
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a===24&&b>=16||a===26&&b>=1||a>26?0:1)' 2>/dev/null || stop 'Node 24.16 or newer is needed.'
/usr/bin/python3 -c 'import sys,sqlite3;assert sys.version_info>=(3,11)' 2>/dev/null || stop 'Python 3.11 or newer is needed at /usr/bin/python3.'
command -v ss >/dev/null || stop 'The ss command is missing. Install iproute2.'
echo OK
say '2/6 Packages'
[[ -d node_modules/openclaw && -d node_modules/typebox ]] || npm ci --ignore-scripts --no-audit --no-fund
say '3/6 Sandbox image'
# The host reads its own folder, so it must be private.
chmod 700 host; mkdir -p host/state; chmod 700 host/state
# A rebuild gets a new ID. Another copy of this kit on the same machine may use the
# image, so one that came from exactly this Dockerfile is kept.
recipe=$(sha256sum host/Dockerfile | cut -d' ' -f1)
have=$(docker image inspect $image --format '{{index .Config.Labels "own-desk.recipe"}}' 2>/dev/null || true)
if [[ $have == "$recipe" ]]; then echo 'Already built.'
elif docker image inspect $image >/dev/null 2>&1; then stop "An image named $image exists and was not built from this Dockerfile. Another install may need it. Remove it first if nothing does: docker image rm $image"
else docker build --quiet --label "own-desk.recipe=$recipe" --tag $image - <host/Dockerfile; fi
say '4/6 OpenShell gateway'
if [[ $(bash host/gateway.sh status) == running ]]; then bash host/gateway.sh people; else
  if [[ -z $port ]]; then for port in {17710..17760}; do [[ -z $(ss -ltnH "sport = :$port") ]] && break; done; fi
  [[ -z $(ss -ltnH "sport = :$port") ]] || stop "Port $port is in use. Choose another: bash setup.sh PORT"
  # A stopped gateway keeps the port it was created with.
  [[ -e host/home/gateway.toml ]] && port=$(sed -n 's/.*127\.0\.0\.1:\([0-9]*\)".*/\1/p' host/home/gateway.toml | head -1)
  bash host/gateway.sh start "$port"
fi
port=$(sed -n 's/.*127\.0\.0\.1:\([0-9]*\)".*/\1/p' host/home/gateway.toml | head -1)
say '5/6 Settings'
IMAGE=$(docker image inspect $image --format '{{.Id}}') PORT=$port node -e '
const fs=require("fs"),path=require("path"),here=process.cwd();
const c=JSON.parse(fs.readFileSync(fs.existsSync("config.json")?"config.json":"config.example.json"));
if(!path.isAbsolute(c.privateDir||"")||/^[A-Z]:/.test(c.privateDir))c.privateDir=path.join(require("os").homedir(),".own-desk");
fs.mkdirSync(c.privateDir,{recursive:true,mode:0o700});
c.host={ssh:"local",sshConfig:"",destination:"local",port:Number(process.env.PORT),root:path.join(here,"host"),image:process.env.IMAGE};
fs.writeFileSync("config.json",JSON.stringify(c,null,2)+"\n");
console.log("config.json written. Slack files go in",c.privateDir)'
say '6/6 Try to overstep, for every person'
node kit/cli.mjs prove
printf '\nThe sandboxes work. Next: the model and Slack, see INSTALL.md steps 3 and 4.\n'
