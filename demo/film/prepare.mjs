// Expand the last chapter only from a verified 60-slot archive.
// A partial cut omits the result cards. It never fills a gap with an estimate.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { auditStudy } from "../../scripts/audit-study.mjs";
import { auditArchive } from "../../scripts/audit-archive.mjs";
import { detail } from "../../scripts/study-detail.mjs";
import { verifySample } from "../../scripts/measure.mjs";
import { loadSlot } from "../../scripts/study.mjs";
import assert from "node:assert/strict";
import { resolve } from "node:path";
const dir = ".local/browser/cut2/",
  study = resolve("evidence/studies/frozen-v1");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const preview = process.argv[2] === "--preview";
assert(process.argv.length === (preview ? 3 : 2));
const hero = loadSlot(study, 2);
assert.equal(hero.contract, "ae2c1f8d-a29c-4913-a3d1-e9222acbd04c");
assert.equal(
  verifySample(
    hero,
    "4c9c5bcf78f0f86c67de0119b80a61ad77895ee31d08d3282a25829485ce753b",
    2,
  ).observed,
  true,
);
assert(hero.quality.grounded && hero.exit === 0);
let frames = read("demo/film/story.json");
let statistics = null;
if (preview)
  frames = frames.filter((f) => !["results", "recovery"].includes(f.view));
else {
  const archive = await auditArchive();
  assert.equal(archive.integrity, "PASS");
  const batch = await auditStudy("frozen-v1");
  assert(batch.formal && batch.slots === 60 && batch.contracts === 60);
  const { report, recovery } = batch.byMode;
  const observations = await detail("frozen-v1", batch.digest);
  assert.equal(observations.distinctSessions, 60);
  const plan = read(study + "/plan.json");
  assert.equal(plan.release, "880521956b48a101dce66142a977d6028bda0c21");
  const values = {
    returned: observations.report.returned,
    ordinary: report.completed,
    denials: recovery.funnel.exactDenials,
    recovered: recovery.funnel.deniedCompleted,
  };
  for (const f of frames)
    f.s = f.s.replace(/\{(ordinary|denials|recovered|returned)\}/g, (_, key) =>
      String(values[key]),
    );
  assert(!frames.some((f) => /[{}]/.test(f.s)));
  statistics = {
    ...values,
    overall: recovery.completed,
    missed: recovery.funnel.noProposal,
    incomplete: recovery.funnel.deniedIncomplete,
    unknown: recovery.funnel.unknown,
    digest: batch.digest,
  };
}
mkdirSync(dir, { recursive: true });
writeFileSync(dir + "lines.json", JSON.stringify(frames, null, 2) + "\n");
writeFileSync(dir + "stats.json", JSON.stringify(statistics) + "\n");
console.log({ preview, clips: frames.length, statistics });
