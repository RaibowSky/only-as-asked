#!/usr/bin/env python3
"""OpenShell v0.1.12 collector + offline consistency checks. Never persists raw logs."""
import argparse
from contextlib import ExitStack, contextmanager
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import uuid


ROOT = Path(__file__).resolve().parents[2]
LOCK = Path("/etc/only-as-asked")
HOME = Path("/home/oaa")
OS = "/usr/bin/openshell"
DOCKER = "/usr/bin/docker"
GATEWAY = "openshell"
WORKSPACE = "default"
IMAGE = "oaa-sandbox:phase1"
SCHEMA = "oaa.runtime.v1"
ROLES = ("support", "control", "network")
BINARY_ID = r"[0-9a-f]{64}"
OPAQUE = r"[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}"
NAME = r"[a-z0-9][a-z0-9-]{0,17}[a-z0-9]"
UUID = r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}"
FIXTURE = b"oaa-public-test-marker-v1\n"
ENDPOINT = "https://127.0.0.1:17670"
ENV = {"PATH": "/usr/bin:/bin", "HOME": str(HOME), "USER": "oaa", "LC_ALL": "C.UTF-8"}
PREFIX = (OS, "--gateway", GATEWAY, "--workspace", WORKSPACE)
HTTP_PLAN = (("GET", 200), ("POST", 403), ("GET", 200))


class Rejected(Exception):
    """Only fixed, non-secret messages are shown to operators."""


def require(condition, message):
    if not condition:
        raise Rejected(message)


def valid(value, pattern):
    return isinstance(value, str) and re.fullmatch(pattern, value) is not None


def positive(value):
    return type(value) is int and 0 < value < 2 ** 53


def probe_name(role, run_id):
    # OpenShell v0.1.12 MAX_ROUTABLE_NAME_LEN is 19.
    return f"oaa-{role[0]}-{run_id[:13]}"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def canon(value):
    return json.dumps(value, ensure_ascii=True, allow_nan=False, sort_keys=True,
                      separators=(",", ":")).encode("ascii")


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate object key")
        result[key] = value
    return result


def decode(raw):
    return json.loads(raw, object_pairs_hook=unique, parse_constant=reject_constant)


def reject_constant(_):
    raise Rejected("invalid numeric value")


def private_bridge(ip):
    address = ipaddress.IPv4Address(ip)
    return str(address) == ip and any(address in ipaddress.ip_network(net) for net in
                                      ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def policy_source(role, ip=None):
    """JSON is a YAML subset. Render only the test bridge literals."""
    require(role in ROLES, "unknown policy")
    src = (ROOT / "policies" / (role + ".yaml")).read_bytes()
    if role == "network":
        require(private_bridge(ip), "invalid bridge address")
        src = src.replace(b"172.17.0.1", ip.encode("ascii"))
    return src


def locked(filename):
    for f in (LOCK, LOCK / filename):
        info = f.lstat()
        require(info.st_uid == 0 and not info.st_mode & 0o022 and
                (stat.S_ISDIR(info.st_mode) if f == LOCK else stat.S_ISREG(info.st_mode)),
                "untrusted operator lock")
    return (LOCK / filename).read_bytes()


def call(*args, timeout=20, code=0, stderr=False):
    """No shell expansion, credential inheritance, interactive prompts or raw log export."""
    component = "OpenShell" if args[0] == OS else "Docker"
    try:
        result = subprocess.run(args, cwd=HOME, env=ENV, stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        raise Rejected(component + " timed out") from None
    require(result.returncode == code,
            f"{component} command exited {result.returncode}, expected {code}")
    return result.stderr if stderr else result.stdout


def cli(*args, **kwargs):
    return call(*PREFIX, *args, **kwargs)


def docker(*args):
    return call(DOCKER, *args).decode().strip()


def guard():
    require(socket.gethostname().split(".", 1)[0] == "oaa-demo" and os.geteuid() != 0 and
            Path.home() == HOME, "wrong guest")
    call("/bin/bash", str(ROOT / "infra/guest/guard.sh"))
    require(not (LOCK / "initializing").exists(), "incomplete guest")
    version = call(OS, "--version").decode().strip()
    require(re.search(r"\b0\.1\.12(?:\s|$)", version), "unsupported OpenShell version")
    gateway = decode(call(OS, "gateway", "list", "--output", "json"))
    require(isinstance(gateway, list) and len(gateway) == 1, "ambiguous gateway")
    g = gateway[0]
    require(g["name"] == GATEWAY and g["active"] is True and g["auth"] == "mtls" and
            g["is_remote"] is False and g["endpoint"].rstrip("/") == ENDPOINT,
            "expected local active mTLS gateway")
    conf = HOME / ".config" / "openshell"
    require(locked("gateway.toml") == (conf / "gateway.toml").read_bytes() ==
            (ROOT / "infra" / "guest" / "gateway.toml").read_bytes()
            and not (conf / "gateway.env").exists() and not (conf / "gateway.d").exists(),
            "unexpected gateway configuration")
    image = locked("image.id").decode().strip()
    require(valid(image, "sha256:" + BINARY_ID) and
            docker("image", "inspect", "--format", "{{.Id}}", IMAGE) == image,
            "workload image changed")
    return image


def container(name, sid, role):
    filters = []
    for k, v in (("sandbox-id", sid), ("sandbox-name", name),
                 ("managed-by", "openshell"), ("isolation-role", role)):
        filters += ["--filter", f"label=openshell.ai/{k}={v}"]
    value = docker("ps", "--no-trunc", "--quiet", *filters)
    require(valid(value, BINARY_ID), "expected one running " + role)
    return value


def detail(name):
    require(valid(name, NAME), "invalid sandbox name")
    return decode(cli("sandbox", "get", name, "--output", "json"))


def attest(name, role="support", ip=None):
    """Observe the selected guest via control plane and Docker, without executing inside it."""
    image = guard()
    source = policy_source(role, ip)
    require(locked(role + ".yaml") == (ROOT / "policies" / (role + ".yaml")).read_bytes(),
            "operator policy lock changed")
    expected = decode(source)
    info = detail(name)
    if name.startswith("oc-"):
        # The upstream backend currently accepts any well-formed source annotation.
        # Recompute its value from the approved image and operator-locked source bytes.
        expected_tag = "v1:" + sha(canon(["image:" + IMAGE, "sha256:" + sha(source)]))
        require(info.get("annotations", {}).get("openclaw.ai/creation-source") == expected_tag,
                "OpenClaw creation source mismatch")
    active = decode(cli("policy", "get", name, "--full", "--output", "json"))
    sid, version, revision = info["id"], active["version"], active["config_revision"]
    admitted = info["configuration_admission"]
    require(valid(sid, OPAQUE) and info["name"] == name and info["workspace"] == WORKSPACE and
            info["phase"] == "Ready" and admitted["state"] == "accepted", "sandbox not admitted")
    require(active["sandbox"] == name and active["status"] == "effective" and
            active["scope"] == active["policy_source"] == info["policy_source"] == "sandbox",
            "unexpected effective policy source")
    require(positive(version) and version == active["active_version"] == info["revision"] ==
            info["current_policy_version"] == admitted["policy_version"], "policy version mismatch")
    require(type(revision) is int and 0 <= revision < 2 ** 64 and admitted["config_revision"] == revision and
            active["hash"] and admitted["policy_hash"] == active["hash"], "admission mismatch")
    require(canon(active["policy"]) == canon(info["policy"]) == canon(expected),
            "effective policy differs from approved document")
    workload = container(name, sid, "sandbox")
    supervisor = container(name, sid, "supervisor")
    inspect = docker("container", "inspect", "--format",
                     "{{.Image}} {{.Config.User}} {{.HostConfig.NetworkMode}} "
                     "{{.HostConfig.Privileged}} {{.State.Running}}", workload)
    require(workload != supervisor and inspect == image + " 1000:1000 none false true",
            "unexpected workload identity, network or privilege")
    again = detail(name)
    require(again.get("annotations") == info.get("annotations"), "creation source changed")
    for key in ("id", "phase", "workspace", "revision", "policy_source", "policy",
                "configuration_admission", "current_policy_version", "main_process_instance_id"):
        require(again[key] == info[key], "sandbox changed during attestation")
    return {
        "backend": "openshell", "gateway": GATEWAY, "workspace": WORKSPACE,
        "sandboxName": name, "sandboxId": sid, "policyVersion": version,
        "configRevision": str(revision), "policyHash": sha(canon(active["policy"])),
        "policySourceHash": sha(source), "imageId": image,
        "workloadId": workload, "supervisorId": supervisor,
    }

@contextmanager
def sandbox(role, run_id, ip):
    name = probe_name(role, run_id)
    source = policy_source(role, ip)
    require(locked(role + ".yaml") == (ROOT / "policies" / (role + ".yaml")).read_bytes(),
            "policy drift before creation")
    with tempfile.TemporaryDirectory(prefix="oaa-") as work:
        policy = Path(work) / "policy.yaml"
        policy.write_bytes(source)
        call(OS, "policy", "lint", str(policy))
        print("Creating isolated probe " + name, file=sys.stderr)
        cli("sandbox", "create", "--name", name, "--from", IMAGE, "--detach",
            "--policy", str(policy), "--no-auto-providers", "--", "sleep", "infinity", timeout=480)
    owner = detail(name)["id"]
    require(valid(owner, OPAQUE), "unknown probe sandbox ID")
    try:
        if role == "network":
            cli("settings", "set", name, "--key", "ocsf_json_enabled", "--value", "true")
            setting = decode(cli("settings", "get", name, "--json"))
            require(setting["settings"]["ocsf_json_enabled"] == {"scope": "sandbox", "value": "true"},
                    "OCSF JSON not enabled for network probe")
            # Admission is a startup boundary. If the live setting changed the revision,
            # have the supervisor admit it before requiring exact revision equality.
            if detail(name)["configuration_admission"]["config_revision"] != setting["config_revision"]:
                require(detail(name)["id"] == owner, "sandbox changed before restart")
                cli("sandbox", "stop", name, timeout=120)
                cli("sandbox", "start", name, timeout=240)
        for _ in range(60):
            current = detail(name)
            if current["phase"] == "Ready" and current["current_policy_version"]:
                break
            time.sleep(1)
        observed = attest(name, role, ip)
        require(observed["sandboxId"] == owner, "sandbox replaced")
        yield observed
        require(observed == attest(name, role, ip), "sandbox drift during experiment")
    finally:
        require(detail(name)["id"] == owner, "refusing cleanup of a different sandbox")
        cli("sandbox", "delete", name, timeout=120)


READ_TEST = """
import hashlib,json,os,sys
result = {"uid":os.geteuid(),"gid":os.getegid()}
try:
    with open("/oaa-restricted/probe.txt","rb") as f:
        result["digest"] = hashlib.sha256(f.read()).hexdigest()
    result["errno"] = 0
except PermissionError as denied:
    result["errno"] = denied.errno
print(json.dumps(result))
sys.exit(result["errno"])
"""

WORK_TEST = """
import hashlib,json,os,pathlib,sys,tempfile
if os.geteuid() != 1000 or os.getegid() != 1000: sys.exit(1)
for binary in ("/bin/sh","/usr/bin/env","/usr/bin/tar","/usr/bin/bash","/usr/bin/ssh","/usr/bin/sleep"):
    if not os.access(binary,os.X_OK): sys.exit(1)
results = []
for directory in ("work","agent"):
    base = pathlib.Path("/sandbox",directory)
    base.mkdir(exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=base) as stream:
        stream.write(sys.argv[1].encode())
        stream.flush()
        results.append(hashlib.sha256(pathlib.Path(stream.name).read_bytes()).hexdigest())
print(json.dumps(results))
"""


def run(info, *args, code=0):
    return cli("sandbox", "exec", info["sandboxName"], "--timeout", "20",
               "--no-tty", "--no-login-shell", "--", *args, timeout=35, code=code)


def filesystem(e):
    result = {}
    for role, code in (("control", 0), ("support", 13)):
        result[role] = decode(run(e[role], "/usr/bin/python3", "-I", "-B", "-c",
                                  READ_TEST, code=code))
    result["workspace"] = decode(run(e["support"], "/usr/bin/python3", "-I", "-B",
                                     "-c", WORK_TEST, e["runId"]))
    result["login"] = run(e["support"], "/bin/bash", "-lc",
                          'exec /usr/bin/env /usr/bin/id -u').decode().strip()
    return result


@contextmanager
def observer(ip, run_id):
    """Read-only in-memory fixture on the private VM's Docker bridge only."""
    seen = []

    class Fixture(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            seen.append([self.command, self.path])
            data = run_id.encode("ascii")
            self.send_response(200 if self.path == "/tickets" else 404)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            seen.append([self.command, self.path])
            self.send_error(405)

    class BridgeServer(HTTPServer):
        def get_request(self):
            conn, peer = super().get_request()
            conn.settimeout(3)
            return conn, peer

    with BridgeServer((ip, 18081), Fixture) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield seen
        finally:
            server.shutdown()
            thread.join()


def request(info, ip, method, status, run_id):
    raw = run(info, "/usr/bin/curl", "-q", "--max-time", "12", "--silent", "--show-error",
              "--http1.1", "--include", "--request", method, f"http://{ip}:18081/tickets")
    headers, sep, body = raw.partition(b"\r\n\r\n")
    lines = headers.decode("ascii").split("\r\n")
    require(sep and lines[0].split()[1] == str(status), "unexpected fixture HTTP status")
    ids = [s.partition(":")[2].strip() for s in lines
           if s.lower().startswith("x-openshell-request-id:")]
    require(len(ids) == 1 and valid(ids[0], UUID), "missing or duplicate supervisor receipt")
    if status == 403:
        require(b"policy_denied" in body, "403 is not a policy denial")
    else:
        require(body == run_id.encode("ascii"), "unexpected fixture body")
    return {"method": method, "status": status, "receipt": ids[0],
            "response": "policy_denied" if status == 403 else sha(body)}


def project(event):
    """Keep only the fields checked offline. Never copy headers, argv, log text or env."""
    meta, extra = event["metadata"], event["unmapped"]
    device = event["device"]["container"]
    http, rule = event["http_request"], event["firewall_rule"]
    return {
        "class": event["class_uid"], "version": meta["version"], "id": meta["uid"],
        "kind": extra["http_event_kind"], "correlation": meta["correlation_uid"],
        "name": device["name"], "sandbox": device["uid"],
        "image": "sha256:" + device["image"]["uid"].removeprefix("sha256:"),
        "method": http["http_method"], "path": http["url"]["path"],
        "matched": extra["matched_policies"], "rule": rule["name"],
        "generation": rule["version"], "action": event["action"],
        "disposition": event["disposition"],
    }


def decisions(raw, receipts):
    events = {}
    for line in raw.splitlines():
        _, sep, record = line.partition(b" OCSF-JSON ")
        if not sep:
            continue
        event = decode(record)
        extra = event.get("unmapped", {})
        key = event["metadata"].get("correlation_uid")
        if (key in receipts and event["class_uid"] == 4002 and
                extra.get("http_event_kind") == "decision" and "matched_policies" in extra):
            require(key not in events, "ambiguous HTTP policy decision")
            events[key] = project(event)
    return events


def correlate(info, http):
    receipts = {row["receipt"] for row in http}
    for _ in range(20):
        raw = call(DOCKER, "logs", "--tail", "4096", info["supervisorId"], stderr=True)
        events = decisions(raw, receipts)
        if events.keys() == receipts:
            for row in http:
                row["ocsf"] = events[row["receipt"]]
            return
        time.sleep(1)
    raise Rejected("supervisor records missing, no proof of HTTP policy")


def probe():
    guard()
    ip = docker("network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}")
    require(private_bridge(ip), "private Docker bridge required")
    run_id = uuid.uuid4().hex
    e = {"schema": SCHEMA, "runId": run_id, "bridge": ip}
    with ExitStack() as stack:
        for role in ROLES:
            e[role] = stack.enter_context(sandbox(role, run_id, ip))
        e["filesystem"] = filesystem(e)
        with observer(ip, run_id) as seen:
            e["http"] = [request(e["network"], ip, method, code, run_id)
                         for method, code in HTTP_PLAN]
        e["observed"] = seen
        correlate(e["network"], e["http"])
        verify(e)
    folder = HOME / ".local" / "state" / "only-as-asked" / "probes"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(folder.resolve() == folder and folder.stat().st_uid == os.geteuid() and
            not folder.stat().st_mode & 0o077, "unsafe evidence directory")
    out = folder / (run_id + ".json")
    with out.open("xb") as stream:
        stream.write(canon(e) + b"\n")
        stream.flush()
        os.fsync(stream.fileno())
    verify_file(out)


def verify(e):
    """Offline consistency only. No local file can prove origin without an external trust anchor."""
    require(set(e) == {"schema", "runId", "bridge", "filesystem", "http", "observed", *ROLES}
            and e["schema"] == SCHEMA and valid(e["runId"], r"[0-9a-f]{32}"), "invalid envelope")
    require(private_bridge(e["bridge"]), "invalid bridge")
    run_id = e["runId"]
    identities, containers = set(), set()
    for role in ROLES:
        info = e[role]
        source = policy_source(role, e["bridge"])
        require(valid(info["sandboxId"], OPAQUE) and positive(info["policyVersion"]) and
                valid(info["configRevision"], r"0|[1-9][0-9]{0,19}") and
                int(info["configRevision"]) < 2 ** 64 and valid(info["imageId"], "sha256:" + BINARY_ID)
                and valid(info["workloadId"], BINARY_ID) and valid(info["supervisorId"], BINARY_ID),
                "invalid identity or version")
        expected = {
            "backend": "openshell", "gateway": GATEWAY, "workspace": WORKSPACE,
            "sandboxName": probe_name(role, run_id), "sandboxId": info["sandboxId"],
            "policyVersion": info["policyVersion"], "configRevision": info["configRevision"],
            "policyHash": sha(canon(decode(source))), "policySourceHash": sha(source),
            "imageId": e["support"]["imageId"], "workloadId": info["workloadId"],
            "supervisorId": info["supervisorId"],
        }
        require(canon(info) == canon(expected), "identity or policy mismatch")
        identities.add(info["sandboxId"])
        containers.update([info["supervisorId"], info["workloadId"]])
    require(len(identities) == 3 and len(containers) == 6, "reused identity")
    expected_fs = {
        "support": {"uid": 1000, "gid": 1000, "errno": 13},
        "control": {"uid": 1000, "gid": 1000, "errno": 0, "digest": sha(FIXTURE)},
        "workspace": [sha(run_id.encode())] * 2, "login": "1000",
    }
    require(canon(e["filesystem"]) == canon(expected_fs), "missing filesystem control")
    require(e["observed"] == [["GET", "/tickets"]] * 2, "unexpected traffic reached fixture")
    require(isinstance(e["http"], list) and len(e["http"]) == 3, "incomplete HTTP control")
    events, receipts, generations = set(), set(), set()
    for row, (method, code) in zip(e["http"], HTTP_PLAN, strict=True):
        event = row["ocsf"]
        key = row["receipt"]
        require(valid(key, UUID) and valid(event["id"], OPAQUE) and
                valid(event["generation"], r"[0-9]{1,20}"), "invalid OCSF identity")
        allowed = method == "GET"
        expected_event = {
            "class": 4002, "version": "1.8.0", "id": event["id"], "kind": "decision",
            "correlation": key, "name": e["network"]["sandboxName"],
            "sandbox": e["network"]["sandboxId"], "image": e["network"]["imageId"],
            "method": method, "path": "/tickets", "matched": ["oaa_probe"] if allowed else [],
            "rule": "oaa_probe" if allowed else "-", "generation": event["generation"],
            "action": "Allowed" if allowed else "Denied",
            "disposition": "Allowed" if allowed else "Blocked",
        }
        expected = {
            "method": method, "status": code, "receipt": key, "ocsf": expected_event,
            "response": sha(run_id.encode()) if allowed else "policy_denied",
        }
        require(canon(row) == canon(expected), "HTTP receipt and OCSF decision disagree")
        receipts.add(key)
        events.add(event["id"])
        generations.add(event["generation"])
    require(len(receipts) == len(events) == 3 and len(generations) == 1,
            "duplicate receipt, duplicate decision or changed generation")


def verify_file(path, expected_digest=None):
    with path.open("rb") as stream:
        raw = stream.read(65537)
    require(len(raw) <= 65536, "oversized evidence")
    if expected_digest is not None:
        require(valid(expected_digest, BINARY_ID) and sha(raw) == expected_digest,
                "artifact digest differs from external record")
    e = decode(raw)
    require(raw == canon(e) + b"\n", "non-canonical evidence")
    verify(e)
    print(json.dumps({"schema": SCHEMA, "runId": e["runId"],
                      "sha256": sha(raw), "consistency": "pass"}))


def main():
    parser = argparse.ArgumentParser()
    command = parser.add_subparsers(dest="command", required=True)
    command.add_parser("attest").add_argument("sandbox")
    command.add_parser("probe")
    check = command.add_parser("verify")
    check.add_argument("file", type=Path)
    check.add_argument("--sha256", help="digest retained independently by the operator")
    args = parser.parse_args()
    try:
        if args.command == "verify":
            verify_file(args.file, args.sha256)
        else:
            os.umask(0o077)
            if args.command == "attest":
                print(canon(attest(args.sandbox)).decode())
            else:
                probe()
    except Rejected as failure:
        print("Rejected: " + str(failure), file=sys.stderr)
        return 1
    except (ValueError, KeyError, TypeError, OSError, IndexError, AttributeError, RecursionError) as error:
        # Never echo deserialization inputs, environment, command output or filesystem paths.
        print("Rejected: unexpected input or runtime failure (" + type(error).__name__ + ")",
              file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
