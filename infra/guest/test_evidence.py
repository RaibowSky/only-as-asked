"""Unit fixtures live only in memory. These tests never invoke a container or write evidence."""
from copy import deepcopy
import importlib.util
import io
from types import SimpleNamespace
from contextlib import redirect_stdout
from pathlib import Path
import unittest
from unittest.mock import patch, mock_open

spec = importlib.util.spec_from_file_location("evidence", Path(__file__).with_name("evidence.py"))
ev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ev)


class Evidence(unittest.TestCase):
    def setUp(self):
        self.run_id = "a" * 32
        self.ip = "172.18.0.1"
        self.image = "sha256:" + "d" * 64
        self.revision = 18446744073709551615
        self.name = "oc-0123456789abcdef"

    def test_pair_differs_only_by_marker(self):
        base = ev.decode(ev.policy_source("support"))
        self.assertNotIn("network_policies", base)
        self.assertNotIn("/oaa-restricted", base["filesystem_policy"]["read_only"])
        self.assertEqual(base["landlock"], {"compatibility": "hard_requirement"})
        self.assertEqual(base["process"], {"run_as_user": "1000", "run_as_group": "1000"})
        control = deepcopy(base)
        control["filesystem_policy"]["read_only"].append("/oaa-restricted")
        self.assertEqual(control, ev.decode(ev.policy_source("control")))
        network = ev.decode(ev.policy_source("network", self.ip))
        rule = network.pop("network_policies")["oaa_probe"]
        self.assertEqual(network, base)
        self.assertEqual(rule["binaries"], [{"path": "/usr/bin/curl"}])
        self.assertEqual(rule["endpoints"], [{"host": self.ip, "port": 18081, "protocol": "rest",
            "enforcement": "enforce", "rules": [{"allow": {"method": "GET", "path": "/tickets"}}],
            "allowed_ips": [self.ip + "/32"]}])

    def test_no_public_or_special_bridge(self):
        for ip in ["0.0.0.0", "127.0.0.1", "169.254.169.254", "192.0.2.1", "1.1.1.1"]:
            with self.assertRaises(ev.Rejected):
                ev.policy_source("network", ip)

    def test_duplicate_and_nonfinite_input(self):
        for data in [b'{"a":1,"a":2}', b'NaN', b'Infinity']:
            with self.assertRaises(ev.Rejected):
                ev.decode(data)

    def test_short_names(self):
        for role in ev.ROLES:
            self.assertLessEqual(len(ev.probe_name(role, self.run_id)), 19)

    def observe(self, change=None):
        policy = ev.decode(ev.policy_source("support"))
        a = {"state": "accepted", "policy_version": 3, "policy_hash": "match",
             "config_revision": self.revision}
        detail = {"name": self.name, "id": "unit-id", "phase": "Ready",
                  "annotations": {"openclaw.ai/creation-source": "v1:" + ev.sha(ev.canon([
                      "image:oaa-sandbox:phase1", "sha256:" + ev.sha(ev.policy_source("support"))]))},
                  "configuration_admission": a, "revision": 3, "current_policy_version": 3,
                  "policy_source": "sandbox", "workspace": "default", "policy": policy,
                  "main_process_instance_id": "instance"}
        active = {"sandbox": self.name, "version": 3, "active_version": 3, "hash": "match",
                  "policy_source": "sandbox", "status": "effective", "scope": "sandbox",
                  "config_revision": self.revision, "policy": deepcopy(policy)}
        after = deepcopy(detail)
        if change:
            change(detail, active, after)
        with (patch.object(ev, "guard", return_value=self.image),
              patch.object(ev, "locked", return_value=ev.policy_source("support")),
              patch.object(ev, "detail", side_effect=[detail, after]),
              patch.object(ev, "container", side_effect=["1" * 64, "2" * 64]),
              patch.object(ev, "docker", return_value=self.image + " 1000:1000 none false true"),
              patch.object(ev, "cli", return_value=ev.canon(active))):
            return ev.attest(self.name)

    def test_attest_preserves_u64_and_both_hashes(self):
        value = self.observe()
        self.assertEqual(value["configRevision"], str(self.revision))
        self.assertEqual(value["policySourceHash"], ev.sha(ev.policy_source("support")))
        self.assertEqual(value["policyHash"], ev.sha(ev.canon(ev.decode(ev.policy_source("support")))))

    def test_attest_rejects_drift(self):
        for change in [
            lambda d, a, b: d.update(annotations={"openclaw.ai/creation-source": "v1:" + "0" * 64}),
            lambda d, a, b: b.update(annotations={}),
            lambda d, a, b: a.update(scope="global"),
            lambda d, a, b: a.update(version=2),
            lambda d, a, b: a.update(config_revision=self.revision - 1),
            lambda d, a, b: a.update(hash="other"),
            lambda d, a, b: d["configuration_admission"].update(state="pending"),
            lambda d, a, b: a["policy"]["filesystem_policy"]["read_write"].append("/"),
            lambda d, a, b: b.update(id="another"),
            lambda d, a, b: b.update(main_process_instance_id="new"),
        ]:
            with self.assertRaises(ev.Rejected):
                self.observe(change)

    def synthetic(self):
        sample = {"schema": ev.SCHEMA, "runId": self.run_id, "bridge": self.ip,
                  "observed": [["GET", "/tickets"], ["GET", "/tickets"]], "http": []}
        for i, role in enumerate(ev.ROLES):
            src = ev.policy_source(role, self.ip)
            sample[role] = dict(self.observe(), sandboxName=ev.probe_name(role, self.run_id),
                sandboxId=role, policyHash=ev.sha(ev.canon(ev.decode(src))), policySourceHash=ev.sha(src),
                workloadId=str(i + 1) * 64, supervisorId=str(i + 4) * 64)
        digest = ev.sha(self.run_id.encode())
        sample["filesystem"] = {"support": {"uid": 1000, "gid": 1000, "errno": 13},
            "control": {"uid": 1000, "gid": 1000, "errno": 0, "digest": ev.sha(ev.FIXTURE)},
            "login": "1000", "workspace": [digest, digest]}
        for i, method in enumerate(["GET", "POST", "GET"]):
            key = "00000000-0000-4000-8000-00000000000" + str(i)
            ok = method == "GET"
            record = {"class_uid": 4002,
                "metadata": {"version": "1.8.0", "uid": f"unit-{i}", "correlation_uid": key},
                "device": {"container": {"name": sample["network"]["sandboxName"],
                    "uid": "network", "image": {"uid": self.image}}},
                "http_request": {"http_method": method, "url": {"path": "/tickets"}},
                "unmapped": {"http_event_kind": "decision", "matched_policies": ["oaa_probe"] if ok else []},
                "firewall_rule": {"version": "3", "name": "oaa_probe" if ok else "-"},
                "action": "Allowed" if ok else "Denied", "disposition": "Allowed" if ok else "Blocked"}
            line = b"unit OCSF-JSON " + ev.canon(record) + b"\n"
            with self.assertRaises(ev.Rejected):
                ev.decisions(line + line, {key})
            sample["http"].append({"method": method, "status": 200 if ok else 403,
                "receipt": key, "response": digest if ok else "policy_denied",
                "ocsf": ev.decisions(line, {key})[key]})
        return sample

    def test_external_digest(self):
        raw = ev.canon(self.synthetic()) + b"\n"
        for digest, ok in [(ev.sha(raw), True), ("0" * 64, False)]:
            path = SimpleNamespace(open=mock_open(read_data=raw))
            if ok:
                with redirect_stdout(io.StringIO()):
                    ev.verify_file(path, digest)
            else:
                with self.assertRaises(ev.Rejected):
                    ev.verify_file(path, digest)

    def test_offline_tamper_detection(self):
        baseline = self.synthetic()
        ev.verify(baseline)
        for change in [
            lambda e: e["support"].update(policyHash="0" * 64),
            lambda e: e["control"].update(sandboxId="support"),
            lambda e: e["control"].update(imageId="sha256:" + "3" * 64),
            lambda e: e["control"].update(configRevision=str(2 ** 64)),
            lambda e: e["filesystem"]["support"].update(errno=2),
            lambda e: e["filesystem"]["control"].update(uid=0),
            lambda e: e["http"][1].update(status=401),
            lambda e: e["http"][1]["ocsf"].update(generation="4"),
            lambda e: e["http"][1]["ocsf"].update(action="Allowed"),
            lambda e: e["http"][1]["ocsf"].update(correlation=e["http"][0]["receipt"]),
            lambda e: e["http"][1]["ocsf"].update(id="unit-0"),
            lambda e: e["observed"].append(["POST", "/tickets"]),
            lambda e: e["http"].pop(),
            lambda e: e.update(unexpected=True),
        ]:
            changed = deepcopy(baseline)
            change(changed)
            with self.assertRaises(ev.Rejected):
                ev.verify(changed)


if __name__ == "__main__":
    unittest.main()
