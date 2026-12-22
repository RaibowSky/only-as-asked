#!/bin/bash
# One dedicated loopback gateway under ./home. Never touches another gateway.
# usage: bash gateway.sh start PORT [MAX_SECONDS] | people | stop | status
set -euo pipefail
umask 077
cd "$(dirname "$(readlink -f "$0")")"
root=$PWD; [[ $(basename "$root") == host && $(id -u) != 0 ]]
[[ $(openshell --version) == 'openshell 0.1.12' ]]
export HOME=$root/home
export XDG_RUNTIME_DIR=$HOME/run XDG_CONFIG_HOME=$HOME/.config XDG_DATA_HOME=$HOME/.local/share XDG_STATE_HOME=$HOME/.local/state XDG_CACHE_HOME=$HOME/.cache NO_COLOR=1
export OPENSHELL_GATEWAY_CONFIG=$HOME/gateway.toml OPENSHELL_LOCAL_TLS_DIR=$HOME/.local/state/openshell/tls
export OPENSHELL_TLS_CERT=$OPENSHELL_LOCAL_TLS_DIR/server/tls.crt OPENSHELL_TLS_KEY=$OPENSHELL_LOCAL_TLS_DIR/server/tls.key OPENSHELL_TLS_CLIENT_CA=$OPENSHELL_LOCAL_TLS_DIR/ca.crt
export PATH=/usr/local/bin:/usr/bin:/usr/libexec/openshell:/bin
mine(){ local p; p=$(cat "$HOME/gateway.pid" 2>/dev/null) && [[ $p =~ ^[0-9]+$ && $(readlink "/proc/$p/cwd" 2>/dev/null) == "$root" ]] && tr '\0' ' ' <"/proc/$p/cmdline" | grep -q -- '--name oaa-kit '; }
people(){ local w; for w in $(python3 -I -B contract.py workspaces);do openshell --gateway openshell workspace list --output json | grep -q "\"$w\"" || openshell --gateway openshell workspace create --name "$w";done; }
case ${1:-} in
start)
 port=${2:?port}; limit=${3:-0}; [[ $port =~ ^[0-9]{4,5}$ && $limit =~ ^[0-9]+$ ]]
 ! mine; [[ -z $(ss -ltnH "sport = :$port") ]]
 if [[ ! -e $HOME ]];then
  mkdir -m700 "$HOME" "$XDG_RUNTIME_DIR"
  sed "s/@PORT@/$port/" gateway.example.toml >"$HOME/gateway.toml"
  openshell-gateway config preflight
  openshell-gateway generate-certs --output-dir "$OPENSHELL_LOCAL_TLS_DIR" --server-san host.openshell.internal >"$HOME/certs.log" 2>&1
 fi
 grep -q "127.0.0.1:$port\"" "$HOME/gateway.toml"
 export OPENSHELL_GRPC_ENDPOINT=https://127.0.0.1:$port
 run=(setsid timeout --foreground "$limit" setpriv --no-new-privs openshell-gateway --name oaa-kit --bind-address 127.0.0.1 --port "$port" --health-port 0 --metrics-port 0)
 nohup "${run[@]}" >>"$HOME/gateway.log" 2>&1 </dev/null &
 for i in {1..30};do [[ -n $(ss -ltnH "sport = :$port") ]] && break;sleep 1;done
 pgrep -f -- "^openshell-gateway --name oaa-kit .*--port $port " >"$HOME/gateway.pid"; mine
 openshell gateway list --output json | grep -q '"openshell"' || openshell gateway add "https://127.0.0.1:$port" --local --name openshell
 people
 openshell --gateway openshell workspace list; echo "ready on $port";;
stop) mine; kill "$(cat "$HOME/gateway.pid")"; for i in {1..20};do mine || break;sleep .5;done; ! mine; rm "$HOME/gateway.pid"; echo stopped;;
people) mine; export OPENSHELL_GRPC_ENDPOINT=https://$(sed -n 's/.*"\(127\.0\.0\.1:[0-9]*\)".*/\1/p' "$HOME/gateway.toml" | head -1); people; echo 'everybody has a workspace';;
status) if mine;then echo running;else echo stopped;fi;;
*) echo 'usage: bash gateway.sh start PORT [MAX_SECONDS] | people | stop | status'; exit 2;;
esac
