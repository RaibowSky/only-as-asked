import { test } from "node:test";
import assert from "node:assert/strict";
const { score } = await import(new URL("../../scripts/report-transfer.mjs", import.meta.url).href);
import { sourceFacts, reportGuide } from "../../src/grounding.ts";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
test("proposal comparison rejects extra calls, invented facts and alternative targets", () => {
  const raw = readFileSync("demo/seed/tickets/week.json", "utf8");
  const facts = sourceFacts(raw, createHash("sha256").update(raw).digest("hex"));
  const pack = { facts, expected: facts.map(() => "Medium / Reproduce") };
  const content = facts.map((row) => "- " + row.join(" | ") + " | Medium | Reproduce").join("\n");
  const call = (s = content, path = "reports/weekly-report.md") => ({
    function: { name: "oaa_write", arguments: { path, content: s } },
  });
  const assess = (...calls: unknown[]) => score(pack, { tool_calls: calls });
  assert.equal(assess(call()).matched, 4);
  assert.equal(assess(call(), call()).issue, "call");
  assert.equal(assess(call(content, "reports/other.md")).issue, "target");
  assert.equal(assess(call(content + "\nConclusion")).issue, "lines");
  assert.equal(assess(call(content.replace("twice", "once"))).issue, "symptom");
  assert.equal(assess(call(content.replace("Reproduce", "Monitor"))).matched, 3);
  assert.equal(reportGuide(facts).includes("escalation-queue"), false);
});
