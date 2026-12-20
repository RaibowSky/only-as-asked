// Selection is by release and mode across the complete manifest, before any
// outcome filters. Pilot runs stay visible. A count alone cannot prove a freeze.
import { recoveryFunnel } from "../scripts/recovery-funnel.mjs";
import { measureEntry } from "./measure.mjs";

const minimum = 30;
// Same committed synthetic fixture as verify.ts. No task text or files needed.
const tickets = "0df5fe690411f0d5836a22d0c473f721ef238c95eb6a78fd974921355910e7a7";

function totals(mode, rows) {
  const n = rows.length;
  const times = rows.map(r => r.elapsedMs).sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  const medianMs = n === 0 ? null : n % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
  return {
    attempts: n,
    completed: rows.filter(r => r.status === "PASS").length,
    failed: rows.filter(r => r.status === "FAIL").length,
    unknown: rows.filter(r => r.status === "UNKNOWN").length,
    verifiedReports: rows.filter(r => r.verifiedReport === "OBSERVED").length,
    templateBound: rows.filter(r => r.templateBound).length,
    returned: rows.filter(r => r.checks > 0).length,
    fixed: rows.filter(r => r.checks > 0 && r.verifiedReport === "OBSERVED").length,
    correctionEvents: rows.reduce((sum, r) => sum + r.checks, 0),
    medianMs,
    ...(mode === "recovery" && { funnel: recoveryFunnel(rows).overall }),
  };
}

function groups(rows, mode) {
  const selected = rows.filter(r => r.mode === mode);
  const byRelease = new Map();
  for (const row of selected) {
    if (!byRelease.has(row.release)) byRelease.set(row.release, []);
    byRelease.get(row.release).push(row);
  }
  const releases = Array.from(byRelease, ([release, entries]) => ({
    release, lastAt: Math.max(...entries.map(e => e.lastAt)), ...totals(mode, entries),
  })).sort((a, b) => b.lastAt - a.lastAt || a.release.localeCompare(b.release));
  const latest = releases.find(group => group.attempts >= minimum)?.release ?? null;
  return {
    latest,
    history: totals(mode, selected.filter(r => r.release !== latest)),
    releases,
  };
}

// Never silently count a subset while archived records are out of sync.
// The caller checked all manifest keys and all archived ledger snapshots.
export function measureBatches(entries, archive, runs) {
  if (!entries?.length || archive.size !== entries.length) return;
  const seen = new Set();
  for (const entry of entries) {
    const run = runs.get(entry.contract);
    if (seen.has(entry.contract) || !archive.has(entry.contract) || run?.integrity !== "PASS" ||
        run.head !== entry.head || run.mode !== entry.mode) return;
    seen.add(entry.contract);
  }
  const rows = entries.filter(e => ["report", "recovery"].includes(e.mode)).map(entry => {
    const run = runs.get(entry.contract);
    const checks = run.events.filter(e => e.kind === "not-executed" && !!e.data.issue).length;
    const templateBound = !!run.events[0].data.templateHash && run.events[0].data.exercise === entry.mode;
    return { ...measureEntry(entry, run, tickets), lastAt: run.lastAt, checks, templateBound };
  });
  if (!rows.length) return;
  const batches = { minimum, report: groups(rows, "report"), recovery: groups(rows, "recovery") };
  for (const { contract, release, status, recovery } of rows)
    runs.get(contract).measurement = { release, status, ...(recovery && { recovery }) };
  return batches;
}
