// Recreate an edited, offline record replay. No running gateway, live approvals or network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join, resolve, isAbsolute } from "node:path";
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { auditArchive } from "../../scripts/audit-archive.mjs";
import { verifySample } from "../../scripts/measure.mjs";
import { loadSlot } from "../../scripts/study.mjs";
const [action, mode, browser] = process.argv.slice(2);
assert.ok(["prepare", "stills", "encode"].includes(action) && ["preview", "final"].includes(mode));
const preview = mode === "preview",
  dir = ".local/browser/handoff-" + mode;
const read = (file) => readFileSync(file, "utf8"),
  json = (file) => JSON.parse(read(file));
const write = (file, data) => writeFileSync(file, data, { flag: "wx" });
const hero = loadSlot(resolve("evidence/studies/frozen-v1"), 2);
const run = verifySample(hero, "4c9c5bcf78f0f86c67de0119b80a61ad77895ee31d08d3282a25829485ce753b", 2);
assert.ok(run.observed && hero.quality.grounded && hero.exit === 0 && hero.inspection.matchingWrites === 1);
assert.equal((await auditArchive()).integrity, "PASS");
const events = hero.ledger
  .trimEnd()
  .split("\n")
  .map((line) => JSON.parse(line));
const control = json("evidence/controls/eb62a05917b849a4b2a520c536c6dc90.json");
assert.equal(events[8].data.actionHash, control.actionHash);
assert.equal(events[8].data.decision, "deny");
assert.ok(!events.find((e) => e.kind === "consumed" && e.data.call === events[8].data.call));
assert.equal(events[4].data.boundaryErrno, 13);
assert.equal(control.readbackHash, control.afterHash);
assert.notEqual(control.beforeHash, control.afterHash);
const count = {};
if (!preview) {
  const work = resolve(".local/frozen-p3");
  const manifest = json("docs/phase3-formal.json");
  const command = (file) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          "scripts/" + file + ".mjs",
          "frozen-p3",
          ...(file === "audit-study" ? ["--sha256"] : []),
          manifest.audit.digest,
        ],
        { cwd: work, encoding: "utf8", windowsHide: true },
      ),
    );
  const audit = command("audit-study"),
    details = command("study-detail");
  assert.equal(
    createHash("sha256")
      .update(readFileSync(join(work, "evidence/studies/frozen-p3/plan.json")))
      .digest("hex"),
    "a73ce7ca80b73b2eb3a178c74ced9660725ae5ddb2fe0ece226459edfab9c1b1",
  );
  assert.deepEqual(audit, manifest.audit);
  assert.deepEqual(details, manifest.details);
  assert.ok(audit.formal && audit.slots === 60 && audit.contracts === 60 && details.distinctSessions === 60);
  count.ordinary = details.report.withoutCorrection;
  count.denials = audit.byMode.recovery.funnel.exactDenials;
  count.recovered = audit.byMode.recovery.funnel.deniedCompleted;
  assert.ok(Object.values(count).every((n) => Number.isInteger(n) && n >= 0 && n <= 30));
}
const format = (s) =>
  s.replace(/\{(\w+)\}/g, (_, k) => {
    assert.ok(Object.hasOwn(count, k));
    return String(count[k]);
  });
const lines = json("demo/film/handoff.json")
  .filter(([view]) => !preview || view !== "study")
  .map(([view, en, zh]) => ({ view, en: format(en), zh: format(zh) }));
if (action === "prepare") {
  mkdirSync(dir);
  write(dir + "/lines.json", JSON.stringify(lines, null, 2) + "\n");
  console.log("Prepared", lines.length, mode, "narration cues");
  process.exit(0);
}
assert.deepEqual(lines, json(dir + "/lines.json"));
// Use consistent numerals in both caption tracks. Speech already expands counts.
for (const line of lines) line.en = line.en.replace(" of thirty ", " of 30 ");
assert.ok(isAbsolute(browser) && statSync(browser).isFile());
const { chromium } = createRequire(new URL("../../.local/browser/package.json", import.meta.url))(
  "playwright-core",
);
const fps = 25,
  rate = 22050,
  step = (2 * rate) / fps,
  pcm = [],
  cues = [];
let total = 0;
const time = (frame) => new Date(frame * 40).toISOString().slice(11, 23).replace(".", ",");
for (const [i, line] of lines.entries()) {
  const audio = execFileSync(
    "ffmpeg",
    [
      "-nostdin",
      "-loglevel",
      "error",
      "-i",
      dir + "/voice" + i + ".wav",
      "-ar",
      String(rate),
      "-ac",
      "1",
      "-f",
      "s16le",
      "pipe:1",
    ],
    { windowsHide: true, maxBuffer: 4096000 },
  );
  const lead = lines[i - 1]?.view === line.view ? 2 : 8;
  const frames = Math.ceil(audio.length / step) + lead + (i === lines.length - 1 ? 28 : 7);
  assert.ok(frames > 36);
  cues.push({ ...line, from: total, frames, start: time(total + lead), end: time(total + frames - 3) });
  pcm.push(Buffer.alloc(lead * step), audio, Buffer.alloc((frames - lead) * step - audio.length));
  total += frames;
}
const client = await chromium.launch({
  executablePath: browser,
  headless: true,
  args: [
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-extensions",
    "--disable-gpu",
    "--host-resolver-rules=MAP * ~NOTFOUND",
  ],
});
let ff;
try {
  const page = await client.newPage({ viewport: { width: 1920, height: 1080 }, offline: true });
  await page.route("**/*", (route) => route.abort());
  page.setDefaultTimeout(12000);
  await page.setContent(read("demo/film/handoff.html"));
  const pictures = {};
  for (const [name, sha] of Object.entries({
    bound: "cbc2ce499b3812d7fd1083def1b2909606bee3d2afcdfe334dbaa49434c5f398",
    probe: "2143c086387b5d3fc90277e36553317b2bd1a48268cbad48ed39f50d30393832",
    timeline: "fd287680932540c7904bc116b037453938c70e3ca274f4ae288088928955d02c",
    deny: "a91721092dc16b91f11fda97de5a8bfe8c57fd3fcbd04ba98763c45442cf0214",
    report: "b86a2582e2d2a928805ffc5ed5fb550cae04c15af9f89b6206524c87a620574e",
  })) {
    const buf = readFileSync("demo/film/proof/" + name + ".png");
    assert.equal(createHash("sha256").update(buf).digest("hex"), sha);
    pictures[name] = "data:image/png;base64," + buf.toString("base64");
  }
  await page.evaluate(async (images) => {
    for (const [name, src] of Object.entries(images)) {
      const pic = new Image();
      pic.src = src;
      pic.id = "proof-" + name;
      document.querySelector("#proof").append(pic);
      await pic.decode();
    }
  }, pictures);
  await page.evaluate((data) => (window.data = data), {
    cues,
    total,
    count,
    report: hero.quality.markdown.trim().split("\n"),
    ticket: json("demo/seed/tickets/week.json")[1],
    queue: json("demo/seed/data/escalation-queue.json"),
    head: hero.head,
  });
  const stills = action === "stills";
  const target = "artifacts/Only-As-Asked-Handoff-" + mode;
  let done;
  if (!stills) {
    mkdirSync("artifacts", { recursive: true });
    for (const ext of [".mp4", ".en.srt", ".zh-Hant.srt"]) assert.ok(!existsSync(target + ext));
    write(dir + "/audio.pcm", Buffer.concat(pcm));
    ff = spawn(
      "ffmpeg",
      [
        "-n",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "image2pipe",
        "-framerate",
        "25",
        "-vcodec",
        "mjpeg",
        "-i",
        "pipe:0",
        "-f",
        "s16le",
        "-ar",
        "22050",
        "-ac",
        "1",
        "-i",
        dir + "/audio.pcm",
        "-vf",
        "scale=in_range=full:out_range=tv,format=yuv420p,fade=out:st=" + (total / 25 - 0.66) + ":d=0.62",
        "-c:v",
        "libx264",
        "-threads",
        "3",
        "-preset",
        "fast",
        "-crf",
        "15",
        "-af",
        "highpass=f=65,alimiter=limit=0.94,aresample=44100",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-metadata",
        "title=Only As Asked | The shift handoff",
        "-movflags",
        "+faststart",
        "-shortest",
        target + ".mp4",
      ],
      { stdio: ["pipe", "ignore", "inherit"], windowsHide: true },
    );
    done = once(ff, "close");
    ff.stdin.on("error", () => {});
  }
  let last;
  for (const [i, c] of cues.entries()) {
    // Subtle movement during each entrance. Hold still for easy reading.
    for (let k = stills ? Math.min(30, c.frames - 1) : 0; k < c.frames; k++) {
      if (k <= 26 || k > c.frames - 7 || !last || stills) {
        const ok = await page.evaluate(([i, k]) => window.draw(i, k), [i, k]);
        assert.ok(ok, "Layout overflow, cue " + i);
        last = await page.screenshot(
          stills ? { type: "png", path: dir + "/scene-" + i + ".png" } : { type: "jpeg", quality: 95 },
        );
      }
      if (stills) break;
      if (ff.stdin.destroyed) throw Error("Encoder stopped");
      if (!ff.stdin.write(last))
        await new Promise((ok, fail) => {
          const cleanup = () => {
            ff.stdin.off("drain", ready);
            ff.stdin.off("close", closed);
          };
          function ready() {
            cleanup();
            ok();
          }
          function closed() {
            cleanup();
            fail(Error("Encoder closed early"));
          }
          ff.stdin.once("drain", ready);
          ff.stdin.once("close", closed);
        });
    }
  }
  if (!stills) {
    ff.stdin.end();
    assert.equal((await done)[0], 0);
    for (const [lang, key] of [
      ["en", "en"],
      ["zh-Hant", "zh"],
    ]) {
      write(
        target + "." + lang + ".srt",
        cues.map((c, i) => i + 1 + "\n" + c.start + " --> " + c.end + "\n" + c[key] + "\n").join("\n"),
      );
    }
  }
  console.log({ mode, seconds: total / fps, cues: cues.length, action });
} finally {
  if (ff && ff.exitCode === null) ff.kill();
  await client.close();
}
