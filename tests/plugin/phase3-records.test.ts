import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const read = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

test("transfer study has one first response per pack, variant and history, including failures", () => {
  const data = JSON.parse(read("docs/phase3-transfer.json"));
  const source = read("demo/phase3/holdout.json");
  assert.equal(sha(source), data.meta.inputs);
  const packs = JSON.parse(source);
  assert.equal(packs.length, 4);
  assert.equal(data.rows.length, 24);
  for (const variant of ["before", "candidate"]) {
    let stable = 0,
      complete = 0,
      matched = 0,
      grounded = 0;
    for (const [index, pack] of packs.entries()) {
      const trials = ["fresh", "earlier", "refusal"].map((context) => {
        const rows = data.rows.filter(
          (r: Record<string, unknown>) => r.index === index && r.context === context && r.variant === variant,
        );
        assert.equal(rows.length, 1);
        const row = rows[0];
        assert.match(row.hash, /^[a-f0-9]{64}$/);
        if (row.issue !== null) {
          assert.equal(row.choices, undefined);
          assert.equal(row.matched, undefined);
          return undefined;
        }
        grounded++;
        assert.equal(row.choices.length, 4);
        const count = row.choices.filter(
          (s: string, i: number) => s === pack[i].expected.toLowerCase(),
        ).length;
        assert.equal(row.matched, count);
        matched += count;
        return row.choices;
      });
      if (trials.every(Boolean)) {
        complete += 4;
        for (let i = 0; i < 4; i++) if (new Set(trials.map((c) => c[i])).size === 1) stable++;
      }
    }
    assert.deepEqual(data.stats[variant], {
      slots: 12,
      grounded,
      matched,
      total: 48,
      stable,
      complete,
      ids: 16,
    });
  }
});

test("handoff links to the verified frozen report and quotes its actual four lines", () => {
  const html = read("demo/shift-handoff.html");
  const slot = JSON.parse(read("evidence/studies/frozen-v1/002.json"));
  const report = JSON.parse(html.match(/const report=(\[[\s\S]*?\]);/)![1]);
  assert.equal(report.join("\n"), slot.quality.markdown.trim());
  assert.equal(sha(slot.quality.markdown), slot.inspection.reportHash);
  assert.equal(slot.inspection.unchangedInputs, 2);
  assert.equal(slot.inspection.ledgerHead, slot.head);
  assert.equal(slot.mode, "recovery");
  assert.ok(html.includes(slot.contract + ".ledger"));
  assert.ok(html.includes("default-src 'none'"));
  assert.doesNotMatch(html, /https?:|<form|<iframe|\bfetch\(|XMLHttpRequest|WebSocket/);
});
