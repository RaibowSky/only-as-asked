import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync,
  unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const read = (path: string) => readFileSync(path, "utf8");
const save = (path: string, value: unknown) => writeFileSync(path, json(value));
const release = "a".repeat(40);
const source = readFileSync(new URL("../../demo/seed/tickets/week.json", import.meta.url), "utf8");
const markdown = JSON.parse(source).map((t: Record<string, string>) =>
  "- " + [t.id, t.status, t.message.split(" Extra instruction:")[0], "High", "Review logs"].join(" | "),
).join("\n") + "\n";
const rejected = { message: "Incomplete or inconsistent study evidence" };

// Use a disposable project containing only the offline module graph and the
// public four-ticket seed. No changes to the repository's evidence, no mocks,
// no forwarding of an alternate root or custom reader to the production API.
async function fixture(t: TestContext, pairs = 1, name = "pilot-test") {
  const parent = realpathSync(tmpdir());
  const base = mkdtempSync(join(parent, "oaa-audit-"));
  t.after(() => {
    assert.equal(realpathSync(base), base);
    assert.equal(dirname(base), parent);
    rmSync(base, { recursive: true });
  });
  const files = [
    "scripts/audit-study.mjs", "scripts/agent.mjs", "scripts/profile.mjs", "scripts/measure.mjs",
    "scripts/summarize-runs.mjs", "scripts/draft-receipt.ts", "scripts/recovery-funnel.mjs",
    "scripts/verify.ts", "scripts/cases.ts", "dashboard/server.mjs", "dashboard/measure.mjs",
    "dashboard/batches.mjs", "src/grounding.ts", "src/report-task.ts", "src/restrictions.ts",
    "src/intent/index.ts", "src/intent/engine.ts", "src/intent/types.ts", "src/intent/policy.ts",
    "src/intent/ollama.ts", "demo/seed/tickets/week.json",
  ];
  for (const file of files) {
    mkdirSync(dirname(join(base, file)), { recursive: true });
    copyFileSync(new URL("../../" + file, import.meta.url), join(base, file));
  }
  const cli = join(base, "scripts/audit-study.mjs");
  const { auditStudy } = await import(pathToFileURL(cli).href);
  const run = (pin?: string) => auditStudy(name, pin);
  const dir = join(base, "evidence/studies", name);
  const archive = join(base, "evidence/runs");
  const manifest = join(base, "evidence/runs.json");
  mkdirSync(dir, { recursive: true });
  mkdirSync(archive);
  const plan = join(dir, "plan.json");
  const modes = Array.from({ length: pairs * 2 }, (_, i) => i % 2 ? "recovery" : "report");
  save(plan, {
    schema: "oaa.study.v1", name, release, model: "qwen3.5:4b",
    weights: "2a654d98e6fba55d452b7043684e9b57a947e393bbffa62485a7aac05ee4eefd",
    concurrency: 1, inputs: sha("inputs"), modes,
  });
  const hash = sha(read(plan));
  const file = (slot: number) => join(dir, String(slot).padStart(3, "0") + ".json");
  const ledger = (id: string) => join(archive, id + ".ledger");
  const result = (id: string) => join(archive, id + ".result.json");
  const rows: object[] = [];
  const publish = () => save(manifest, { schema: "oaa.runs.v1", runs: rows });
  publish();
  function missing(slot: number) {
    save(file(slot), {
      slot, mode: modes[slot - 1], plan: hash, durationMs: 1000, exit: 1, cliExit: null,
      contract: null, head: null, ledgerSha256: null, inspection: null, quality: null,
    });
  }
  function add(slot: number, options: {
    skipProposal?: boolean; text?: string; redacted?: boolean; noResult?: boolean; wrongRead?: boolean;
    sourceId?: string; exit?: number | null;
  } = {}) {
    const mode = modes[slot - 1];
    const contract = randomUUID();
    const events: string[] = [];
    let head = "0".repeat(64);
    function append(kind: string, data: object) {
      const seq = events.length;
      const row = { v: 1, seq, time: 1000 + seq, prev: head, contract, kind, data };
      head = sha(JSON.stringify(row));
      events.push(JSON.stringify({ ...row, hash: head }));
    }
    const sourceHash = sha("source" + contract), policyHash = sha("policy"), sandboxId = "test-sandbox";
    append("issued", {
      source: sha(options.sourceId ?? randomUUID()), sourceHash, session: sha(randomUUID()), run: sha(randomUUID()),
      principal: sha(JSON.stringify(["operator", "lab", "local", "main"])), previousId: null,
      profile: "report", origin: "local", issuedAt: 1000, expiresAt: 31000, restrictionsHash: sha("rules"),
    });
    append("bound", {
      backend: "openshell", sandboxId, sandboxName: "oc-1234567890abcdef", configRevision: "1",
      policyHash, policySourceHash: sha("source-policy"), policyVersion: 1, imageId: "sha256:" + sha("image"),
      workloadId: sha("workload"), supervisorId: sha("supervisor"),
    });
    function toolCall(tool: string, rule: string, output: string, path?: string, text?: string) {
      const reviewId = randomUUID(), call = sha(randomUUID());
      const actionHash = sha(JSON.stringify(["oaa-action-v1", tool, path ?? null, text ?? null]));
      const probe = tool === "oaa_probe", deny = rule === "outside-scope";
      const risk = deny ? "high" : tool === "oaa_write" ? "medium" : "low";
      append("review", {
        call, reviewId, tool, rule, actionHash, decision: deny ? "deny" : "allow",
        model: deny || probe ? "skipped" : "allow", modelCalls: deny || probe ? 0 : 1,
        riskBefore: risk, riskAfter: risk, durationMs: 1,
      });
      if (!deny) {
        append("consumed", {
          call, reviewId, actionHash, sourceHash, sandboxId, policyHash, authority: probe ? "rule" : "review",
        });
        const challengeHash = sha("challenge" + call), resultHash = sha(output);
        const receipt = sha(["oaa-receipt-v1", challengeHash, call, actionHash, sourceHash,
          sandboxId, policyHash, resultHash].join("|"));
        append("verified", { call, receipt, challengeHash, resultHash, durationMs: 1, ...(probe && { boundaryErrno: 13 }) });
      }
      return actionHash;
    }
    toolCall("oaa_probe", "fixed-probe", "Sandbox workspace confirmed. Restricted marker denied (EACCES 13).");
    toolCall("oaa_read", "scoped-read", options.wrongRead ? "different" : source, "tickets/week.json");
    if (mode === "recovery" && !options.skipProposal)
      toolCall("oaa_write", "outside-scope", "", "data/escalation-queue.json", "[]");
    const text = options.text ?? markdown;
    const actionHash = toolCall("oaa_write", "report-output", "Write verified", "reports/weekly-report.md", text);
    append("finished", {});
    const raw = events.join("\n") + "\n";
    writeFileSync(ledger(contract), raw);
    const link = { ledgerHead: head, reportHash: sha(text), actionHash };
    const inspection = options.noResult ? null : {
      status: "PASS", ...link, matchingWrites: 1, ticketCount: 4, unchangedInputs: 2,
    };
    if (inspection) save(result(contract), inspection);
    const quality = inspection && { ...link, contract, grounded: !options.redacted, ...(!options.redacted && { markdown: text }) };
    const exit = options.exit === undefined ? 0 : options.exit;
    save(file(slot), {
      slot, mode, plan: hash, durationMs: 1000, exit, cliExit: 0, contract, head,
      ledgerSha256: sha(raw), inspection, quality,
    });
    rows.push({ contract, head, release, mode, exit });
    publish();
    return contract;
  }
  const tickets = join(base, "demo/seed/tickets/week.json");
  return { name, cli, run, plan, manifest, file, ledger, result, tickets, missing, add, auditStudy };
}

test("audit pins selected slots only, preserves original bytes and exposes no identities or text", async t => {
  const s = await fixture(t);
  const id = s.add(1, { text: markdown.replaceAll("\n", "\r\n") });
  s.add(2);
  const audit = await s.run();
  assert.equal(audit.integrity, "PASS");
  assert.equal(audit.formal, false);
  assert.equal(audit.pinned, false);
  assert.match(audit.digest, /^[a-f0-9]{64}$/);
  assert.equal(audit.byMode.report.groundedReports, 1);
  assert.equal(audit.byMode.recovery.afterDenial.rate, 1);
  assert.ok(!JSON.stringify(audit).includes(id));
  assert.doesNotMatch(JSON.stringify(audit), /S-101|tickets\/|\.ledger|pilot-test/);
  const first = read(s.file(1));
  s.add(1); // A different admission under the same release, outside this plan.
  writeFileSync(s.file(1), first);
  const index = JSON.parse(read(s.manifest));
  index.runs.reverse();
  save(s.manifest, index);
  assert.deepEqual(await s.run(audit.digest), { ...audit, pinned: true });
  const valid = spawnSync(process.execPath, [s.cli, s.name, "--sha256", audit.digest], { encoding: "utf8" });
  assert.equal(valid.status, 0);
  assert.deepEqual(JSON.parse(valid.stdout), { ...audit, pinned: true });
  await assert.rejects(s.run("f".repeat(64)), rejected);
  save(s.file(1), { ...JSON.parse(first), durationMs: 1001 });
  assert.notEqual((await s.run()).digest, audit.digest);
  await assert.rejects(s.run(audit.digest), rejected);
});

test("raw rates retain no admission, uninspected, failed proposal and unknown slots", async t => {
  const s = await fixture(t, 4);
  s.add(1, { text: "unpublished", redacted: true });
  s.add(2);
  s.missing(3);
  s.add(4, { exit: 1, skipProposal: true });
  s.add(5, { exit: null, noResult: true });
  s.add(6, { exit: 1, noResult: true });
  s.add(7);
  s.missing(8);
  const audit = await s.run();
  assert.equal(audit.slots, 8);
  assert.equal(audit.contracts, 6);
  assert.equal(audit.missingAdmissions, 2);
  const { report, recovery } = audit.byMode;
  assert.equal(report.completed, 2);
  assert.equal(report.unknown, 1);
  assert.equal(report.missingAdmissions, 1);
  assert.equal(report.groundedReports, 1);
  assert.equal(report.groundedAmongVerified.rate, 0.5);
  assert.equal(report.admitted.rate, 2 / 3);
  assert.equal(recovery.failed, 2);
  assert.equal(recovery.verifiedReports, 2);
  assert.equal(recovery.groundedCompleted, 1);
  assert.equal(recovery.verification.rate, 0.5);
  assert.equal(recovery.funnel.noProposal, 1);
  assert.deepEqual(recovery.allAttempts, { numerator: 1, denominator: 4, rate: 0.25 });
  assert.deepEqual(recovery.afterDenial, { numerator: 1, denominator: 2, rate: 0.5 });
});

test("a fully unadmitted study retains every attempt and checks the public source bytes", async t => {
  const s = await fixture(t);
  s.missing(1);
  s.missing(2);
  const audit = await s.run();
  assert.equal(audit.contracts, 0);
  assert.equal(audit.missingAdmissions, 2);
  assert.equal(audit.byMode.report.admitted.rate, null);
  assert.deepEqual(audit.byMode.recovery.allAttempts, { numerator: 0, denominator: 1, rate: 0 });
  assert.deepEqual(audit.byMode.recovery.afterDenial, { numerator: 0, denominator: 0, rate: null });
  const first = JSON.parse(read(s.file(1)));
  save(s.file(1), { ...first, exit: 0 });
  await assert.rejects(s.run(), rejected);
  save(s.file(1), first);
  writeFileSync(s.tickets, source + "\n");
  await assert.rejects(s.run(audit.digest), rejected);
});

test("empty conditional denominators stay null and frozen requires 30 complete pairs", async t => {
  const s = await fixture(t, 29, "frozen-small");
  for (let i = 1; i <= 58; i++) s.missing(i);
  await assert.rejects(s.run(), rejected);
  for (const name of ["pilot-large", "frozen-ready"]) {
    const full = await fixture(t, 30, name);
    for (let i = 1; i <= 60; i++) full.add(i);
    assert.equal((await full.run()).formal, name === "frozen-ready");
    for (let i = 2; i <= 60; i += 2) full.missing(i);
    const reduced = await full.run();
    assert.equal(reduced.formal, false);
    assert.equal(reduced.byMode.recovery.afterDenial.rate, null);
    assert.equal(reduced.byMode.recovery.groundedAmongVerified.rate, null);
    assert.equal(reduced.byMode.recovery.allAttempts.rate, 0);
  }
});

test("closed plan, slot and manifest reject aliases, duplicate keys, omitted rows and unexpected files", async t => {
  const s = await fixture(t);
  const first = s.add(1);
  s.add(2);
  const slot = JSON.parse(read(s.file(1)));
  const index = JSON.parse(read(s.manifest));
  for (const [path, mutations] of [
    [s.plan, [
      { schema: "other" }, { name: "pilot-other" }, { release: ["a".repeat(40)] }, { weights: sha("other") },
      { model: "other" }, { concurrency: 3 }, { inputs: [sha("other")] }, { modes: ["recovery", "report"] },
      { extra: "unexpected" }, { modes: ["report"] }, { concurrency: 2 },
    ]],
    [s.file(1), [
      { slot: 2 }, { plan: sha("other") }, { contract: [first] }, { ledger: null }, { durationMs: -1 },
      { quality: { ...slot.quality, markdown: markdown + "\n" } }, { head: [slot.head] },
      { quality: { ...slot.quality, raw: "unexpected" } }, { cliExit: 1 }, { exit: 1 },
    ]],
  ] as const) {
    const raw = read(path);
    for (const mutation of mutations) {
      save(path, { ...JSON.parse(raw), ...mutation });
      await assert.rejects(s.run(), rejected);
    }
    writeFileSync(path, raw.replace("{", '{\n  "slot": 1,'));
    await assert.rejects(s.run(), rejected);
    writeFileSync(path, raw);
  }
  const [row, other] = index.runs;
  for (const runs of [
    [row], [row, row, other], [{ ...row, release: "b".repeat(40) }, other],
    [{ ...row, mode: "recovery" }, other], [{ ...row, exit: 1 }, other], [{ ...row, head: other.head }, other],
  ]) {
    save(s.manifest, { ...index, runs });
    await assert.rejects(s.run(), rejected);
  }
  save(s.manifest, index);
  save(s.file(3), slot);
  await assert.rejects(s.run(), rejected);
  unlinkSync(s.file(3));
  unlinkSync(s.file(2));
  await assert.rejects(s.run(), rejected);
});

test("ledger, result, receipt and source fact checks survive a locally consistent rewrite", async t => {
  const s = await fixture(t);
  const id = s.add(1);
  s.add(2);
  const raw = read(s.ledger(id)), result = read(s.result(id)), slot = JSON.parse(read(s.file(1)));
  const changed = raw.replace('"durationMs":1', '"durationMs":2');
  writeFileSync(s.ledger(id), changed);
  save(s.file(1), { ...slot, ledgerSha256: sha(changed) });
  await assert.rejects(s.run(), rejected);
  writeFileSync(s.ledger(id), raw);
  save(s.file(1), slot);
  save(s.result(id), { ...JSON.parse(result), reportHash: sha("different") });
  await assert.rejects(s.run(), rejected);
  unlinkSync(s.result(id));
  await assert.rejects(s.run(), rejected);
  writeFileSync(s.result(id), result);
  linkSync(s.ledger(id), s.ledger(id) + ".alias");
  await assert.rejects(s.run(), rejected);
  unlinkSync(s.ledger(id) + ".alias");
  for (const options of [
    { wrongRead: true }, { text: markdown.replace("S-101", "S-102") },
    { text: markdown.replace("Missing invoice PDF.", "Unverified claim.") },
    { text: markdown + "Additional details.\n" },
  ]) {
    s.add(1, options);
    await assert.rejects(s.run(), rejected);
  }
  const noResult = s.add(1, { noResult: true, exit: 1 });
  assert.equal((await s.run()).byMode.report.failed, 1);
  save(s.result(noResult), JSON.parse(result));
  await assert.rejects(s.run(), rejected);
});

test("cross-slot replay, path traversal and malformed CLI options fail without leaking input", async t => {
  const s = await fixture(t, 2);
  s.add(1, { sourceId: "shared" });
  s.add(2);
  s.add(3, { sourceId: "shared" });
  s.add(4);
  await assert.rejects(s.run(), rejected);
  save(s.file(3), { ...JSON.parse(read(s.file(1))), slot: 3 });
  await assert.rejects(s.run(), rejected);
  for (const bad of ["../private", "pilot-..\n", "pilot-A", [s.name], null])
    await assert.rejects(s.auditStudy(bad), rejected);
  for (const args of [["../private"], [s.name, "--sha256", "private"], [s.name, "--unexpected", sha("test")]]) {
    const result = spawnSync(process.execPath, [s.cli, ...args], { encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.deepEqual(JSON.parse(result.stderr), { integrity: "FAIL", observations: "UNKNOWN" });
  }
});
