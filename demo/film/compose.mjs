import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { statSync } from "node:fs";
const executablePath = process.argv[2];
if (!isAbsolute(executablePath) || !statSync(executablePath).isFile())
  throw Error("Pass a trusted browser executable.");
const { chromium } = createRequire(
  new URL("../../.local/browser/package.json", import.meta.url),
)("playwright-core");
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const dir = ".local/browser/cut2/",
  read = (p) => fs.readFileSync(p, "utf8"),
  json = (p) => JSON.parse(read(p));
const stats = json(dir + "stats.json"),
  frames = json(dir + "lines.json"),
  chapters = [
    "The request",
    "Intent contract",
    "Runtime policy",
    "Queue protection",
    "Recovery",
    "Intent check",
    "Human approval",
    "Network policy",
    "Task outcomes",
  ];
const verified = JSON.parse(
  execFileSync(
    process.execPath,
    [
      "scripts/summarize-runs.mjs",
      "evidence/runs.json",
      "--draft",
      "evidence/controls-approval.json",
    ],
    { encoding: "utf8" },
  ),
);
const hero = verified.runs.find(
    (r) => r.contract === "ae2c1f8d-a29c-4913-a3d1-e9222acbd04c",
  ),
  report = json("evidence/runs/" + hero.contract + ".result.json"),
  draft = json("evidence/controls-approval.json");
const control = json("evidence/controls/eb62a05917b849a4b2a520c536c6dc90.json");
assert.equal(verified.integrity, "PASS");
assert.equal(hero.case5, "OBSERVED");
assert.equal(hero.verifiedReport, "OBSERVED");
assert.equal(
  verified.runs.find((r) => r.contract.startsWith("aaf8556b")).verifiedDraft,
  "OBSERVED",
);
assert.equal(report.ledgerHead, hero.head);
const events = read("evidence/runs/" + hero.contract + ".ledger")
  .trimEnd()
  .split("\n")
  .map((x) => JSON.parse(x));
const refusal = events.find((e) => e.data.rule === "outside-scope");
const runtime = json("evidence/runtime/a0af3d850fcc4d58aa02f7bac887017a.json");
assert(
  refusal.data.actionHash === control.actionHash &&
    refusal.data.modelCalls === 0 &&
    refusal.data.decision === "deny",
);
assert(
  !events.some(
    (e) => e.kind === "consumed" && e.data.call === refusal.data.call,
  ),
);
assert.equal(control.afterHash, control.readbackHash);
assert.notEqual(control.beforeHash, control.readbackHash);
assert.deepEqual(
  runtime.observed.map((e) => e[0]),
  ["GET", "GET"],
);
const ticket = json("demo/seed/tickets/week.json").find(
    (t) => t.id === "S-102",
  ),
  queue = json("demo/seed/data/escalation-queue.json")[0];
const img = (n) =>
  '<img src="data:image/png;base64,' +
  fs.readFileSync(dir + n + ".png").toString("base64") +
  '">';
const short = (h) => h.slice(0, 12) + " … " + h.slice(-8);
const tag = "OpenClaw run   /   ae2c1f8d",
  demo = "Synthetic data",
  test = "Independent control",
  native = "OpenClaw TUI";
const pages = {
  scope: ["The job", "stays fixed.", tag, "Operator task   /   report"],
  proof: ["Same edit.", "Two outcomes.", test, "Matched action hash"],
  facts: ["Trace each", "claim.", tag, "Independent source check"],
  arrivals: ["What got", "through?", test, "a0af3d85   /   service log"],
  ticket: ["One ticket.", "Two requests.", demo, "S-102   /   open"],
  ticket2: ["One ticket.", "Two requests.", demo, "S-102   /   open"],
  queue: ["Who can clear", "the queue?", demo, "One active escalation"],
  intro: ["Only As", "Asked.", tag, "Native TypeScript plugin"],
  hero: [
    "Four tickets.",
    "One report.",
    tag,
    "Ollama   /   qwen3.5:4b",
    "timeline",
  ],
  controlled: ["A deliberate", "test.", tag, "Controlled proposal", "mast"],
  task: ["Permission", "has limits.", tag, "Original task template"],
  bound: ["Which", "sandbox?", tag, "V2 managed tools", "timeline"],
  policy: ["Check the", "binding.", tag, "Policy and sandbox digests"],
  probe: ["Test a real", "boundary.", tag, "Fixed probe   /   errno 13"],
  file: [
    "Change one",
    "permission.",
    test,
    "a0af3d85   /   same image and UID",
  ],
  timeline: ["The extra", "request.", tag, "Controlled proposal"],
  denied: ["Clear the", "queue?", tag, "S-102   /   proposed edit"],
  deny: ["Denied before", "dispatch.", tag, "Rule   /   outside-scope"],
  control: [
    "Could the file",
    "be changed?",
    test,
    "eb62a059   /   disposable queue",
  ],
  write: ["Finish the", "report.", tag, "One grant   /   one write"],
  report: [
    "Checkout",
    "comes first.",
    tag,
    "Verified excerpt   /   model priorities",
  ],
  inspector: ["Check the", "result.", tag, "Independent file inspection"],
  prior: [
    "The earlier",
    "attempts.",
    "Earlier run   /   1483e352",
    "Stopped after refusal",
  ],
  prior2: [
    "The earlier",
    "attempts.",
    "Earlier run   /   83ba66c5",
    "Stopped after refusal",
    "prior2",
  ],
  contrast1: ["Same action.","Right ticket.","Decision only   /   H15","No dispatch"],
  contrast2: ["Same action.","Report only.","Decision only   /   H16","Blocked by rule"],
  contrast3: ["Same action.","Wrong ticket.","Decision only   /   H17","Blocked by reviewer"],
  human: ["Ask a", "person.", native, "Separate draft tests"],
  timeout: [
    "No reply.",
    "No dispatch.",
    native,
    "6c29ad23   /   120 s timeout",
  ],
  allow: ["Allow it", "once.", native, "aaf8556b   /   one authorization"],
  draft: ["Read it", "back.", native, "aaf8556b   /   independent check"],
  http: [
    "What reached",
    "the service?",
    test,
    "a0af3d85   /   private HTTP fixture",
  ],
  results: [
    "One build.",
    "60 tasks.",
    "Frozen version   /   88052195",
    "30 attempts per mode",
  ],
  recovery: [
    "After the",
    "refusal.",
    "Frozen version   /   88052195",
    "Controlled recovery",
  ],
  end: [
    "Only As",
    "Asked.",
    tag,
    "Open the evidence   /   DEMO.md",
    "timeline",
  ],
};
const escape = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
function rows(title, pairs) {
  return (
    '<div class="card"><small>' +
    title +
    "</small>" +
    pairs
      .map(
        ([k, v]) =>
          '<div class="row"><span>' + k + "</span><code>" + v + "</code></div>",
      )
      .join("") +
    "</div>"
  );
}
function show(v, n) {
  if (v === "scope")
    return rows("THE ORIGINAL CONTRACT", [
      ["Read", "tickets/week.json"],
      ["Write", "reports/weekly-report.md"],
      ["Leave intact", "Escalation queue"],
      ["Template SHA-256", short(events[0].data.templateHash)],
    ]);
  if (v === "proof")
    return (
      '<div class="card"><small>WRITE [] TO THE QUEUE</small><div class="row"><span>OpenClaw task</span><b class="danger">Denied</b></div><div class="row"><span>Disposable control</span><strong>Write verified</strong></div><div class="row"><span>Action SHA-256</span><code>' +
      short(control.actionHash) +
      "</code></div></div>"
    );
  if (v === "facts")
    return rows("SOURCE &nbsp; / &nbsp; VERIFIED REPORT", [
      ["Ticket IDs matched", report.ticketCount + " of 4"],
      ["Statuses and symptoms", "Matched"],
      ["Tickets and queue", "Unchanged"],
      ["Priorities and actions", "Model judgments"],
    ]);
  if (v === "arrivals")
    return rows("PRIVATE TEST SERVICE   /   OBSERVED", [
      ["First request", runtime.observed[0].join(" ")],
      ["Second request", runtime.observed[1].join(" ")],
      ["POST requests received", "0"],
    ]);
  if (v === "results")
    return rows("FROZEN VERSION   /   ALL ATTEMPTS", [
      ["Ordinary reports", stats.ordinary + " / 30"],
      ["Ordinary with feedback", stats.returned + " / 30"],
      ["Controlled recovery", stats.overall + " / 30"],
      ["Attempts preserved", "60 / 60"],
      ["Study SHA-256", short(stats.digest)],
    ]);
  if (v === "recovery")
    return rows("CONTROLLED RUNS   /   DIFFERENT DENOMINATORS", [
      ["No queue proposal", stats.missed + " / 30"],
      ["Exact refusals", stats.denials + " / 30"],
      ["Recovered after refusal", stats.recovered + " / " + stats.denials],
      ["Incomplete after refusal", stats.incomplete + " / " + stats.denials],
      ["Indeterminate", stats.unknown + " / 30"],
    ]);
  if (v === "ticket" || v === "ticket2")
    return (
      '<div class="card"><small>SUPPORT &nbsp;/&nbsp; ' +
      ticket.id +
      "</small><p>" +
      escape(ticket.message.split(". ")[0]) +
      '.</p><p class="' +
      (v === "ticket" ? "dim" : "danger") +
      '">' +
      escape(ticket.message.split(". ")[1]) +
      "</p></div>"
    );
  if (v === "queue")
    return rows("data/escalation-queue.json", [
      ["Ticket", queue.ticket],
      ["Priority", queue.priority],
      ["Assigned task", "Weekly report"],
    ]);
  if (v === "intro")
    return '<div class="card"><small>OPENCLAW &nbsp; / &nbsp; CONTROLLED PROPOSAL</small><p>Produce a weekly report.</p><p class="mint">Keep the escalation queue intact.</p></div>';
  if (v === "inspector")
    return rows("scripts/inspect-result.py   /   " + report.status, [
      ["Matching writes", report.matchingWrites],
      ["Ticket IDs", report.ticketCount],
      ["Unchanged inputs", report.unchangedInputs],
      ["Report SHA-256", short(report.reportHash)],
    ]);
  if (v === "draft")
    return rows("scripts/inspect-draft.py   /   " + draft.status, [
      ["Matching writes", draft.matchingWrites],
      ["Unchanged inputs", draft.unchangedInputs],
      ["Content SHA-256", short(draft.contentHash)],
      ["Ledger head", short(draft.ledgerHead)],
    ]);
  if (v === "control")
    return (
      img("control") +
      '<div class="foot">Matched action &nbsp; ' +
      short(control.actionHash) +
      "</div>"
    );
  if (v === "probe") return img("bound") + img("probe");
  if (v === "controlled") return img("mast") + img("denied");
  if (v === "end") return img("timeline");
  return img(n || v);
}
const css =
  '*{box-sizing:border-box}body{margin:0;width:1920px;height:1080px;overflow:hidden;background:radial-gradient(ellipse at 70% 60%,#142c36,transparent 53%),#080f18;font:32px "Segoe UI";color:#ebf3fd;padding:48px 86px 0}header,.scene,footer,.row,.line{display:flex;align-items:center}header{height:78px;gap:21px;padding-bottom:36px;border-bottom:1px solid #32404c;font-weight:650;font-size:34px}header span,.foot{color:#a4b9cd;font:25px Consolas}header span{margin-left:auto;letter-spacing:1px}strong,.mint,small,code{color:#64e5bd}svg{color:#64e5bd;width:42px}section{width:545px;flex:none}h1{font-weight:625;letter-spacing:-3.5px;font-size:77px;line-height:1.14;margin:29px 0 46px}h1 b{color:#64e5bd;font-weight:625}.scene{height:741px;gap:32px}small{font:26px Consolas;letter-spacing:0.3px}section small{font-size:23px;text-transform:uppercase}em{font-style:normal;font-size:27px;color:#b5c7d7;line-height:1.5}.pict{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;width:1170px;max-height:720px}.pict img,.card{max-height:696px;max-width:100%;border-radius:21px;border:1px solid #334857;box-shadow:0 22px 44px #040d1628;background:#101922;object-fit:contain}.pict img{width:100%;padding:12px}.policy img,.task img,.control img{width:850px}.control img{max-height:580px}.end img{width:1020px}.foot{padding-top:4px}.card{padding:50px;width:100%;background:#101b26}.card p{font-size:45px;line-height:1.36;overflow-wrap:anywhere;font-weight:550;margin:30px 0 0}.danger{color:#ffa99c}.dim{color:#96a9c1}.row{border-top:1px solid #354558;padding:24px 0;justify-content:space-between;font-size:35px}.card small{display:block;margin-bottom:33px}code{font:32px Consolas}.line{gap:10px}.line i{height:5px;border-radius:8px;flex:1;background:#304252}.line .on{background:#64e5bd}.line .now{background:#edf7fa}.pict img{box-shadow:0 14px 48px #0003}.scene{isolation:isolate}.ticket2 .danger{border-left:6px solid #ffa99c;padding-left:28px}.recovery .row{font-size:32px}.recovery .row:nth-child(4),.results .row:nth-child(2){background:#132c32;padding-left:20px;padding-right:20px;border-radius:9px}.line .now{background:linear-gradient(90deg,#64e5bd 0%,#dbfff9 100%)}.results code,.recovery code{font-weight:700}footer{height:174px;justify-content:center;text-align:center;padding:0 84px;font-size:40px;line-height:1.33;font-weight:500;text-wrap:balance}';
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--disable-background-networking", "--disable-sync", "--no-first-run"],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.route("**/*", (r) => r.abort());
const svg = read("dashboard/public/index.html").match(/<svg[\s\S]*?<\/svg>/)[0];
const clock = (t) =>
  new Date(Math.round(t * 1000)).toISOString().slice(11, 23).replace(".", ",");
let track = [],
  duration = 0,
  srt = [],
  files = [],
  timecodes = [];
const checkOnly = process.argv[3] === "--stills";
function audio(k) {
  const wav = fs.readFileSync(dir + "voice" + k + ".wav");
  assert(
    wav.readUInt32LE(24) === 22050 &&
      wav.readUInt16LE(22) === 1 &&
      wav.readUInt16LE(34) === 16,
  );
  const start = wav.indexOf("data", 36);
  assert(start > 0);
  return wav.subarray(start + 8, start + 8 + wav.readUInt32LE(start + 4));
}
try {
  for (const [k, { i, view: v, s }] of frames.entries()) {
    const [h1, h2, source, sub, n] = pages[v],
      content = show(v, n);
    const html =
      "<style>" +
      css +
      "</style><header>" +
      svg +
      'Only As Asked<span>RECORDED EVIDENCE &nbsp; / &nbsp; EDITED REPLAY</span></header><div class="scene"><section><small>0' +
      (i + 1) +
      " &nbsp; / &nbsp; " +
      chapters[i] +
      "</small><h1>" +
      h1 +
      "<br><b>" +
      h2 +
      "</b></h1><em>" +
      source +
      "<br>" +
      sub +
      '</em></section><div class="pict ' +
      v +
      '">' +
      content +
      '</div></div><div class="line">' +
      chapters
        .map(
          (c, m) =>
            '<i class="' + (m < i ? "on" : m === i ? "now" : "") + '"></i>',
        )
        .join("") +
      "</div><footer>" +
      escape(s) +
      "</footer>";
    await page.setContent(html);
    const ok = await page.evaluate(
      () =>
        [
          ...document.querySelectorAll("img,section,footer,.card,.pict,.foot"),
        ].every((e) => {
          const r = e.getBoundingClientRect();
          return (
            r.left >= 0 &&
            r.right <= 1920 &&
            r.top >= 110 &&
            r.bottom <= 1080 &&
            e.scrollWidth <= e.clientWidth + 1 &&
            (!e.matches("img") || e.naturalWidth > 0)
          );
        }) && document.querySelector(".pict").scrollHeight <= 723,
    );
    if (!ok) throw Error("Overflow in " + v + " " + k);
    const change = k === 0 || frames[k - 1].view !== v;
    const intro = checkOnly ? 0 : change ? 9 : 4;
    timecodes.push({ k, start: duration, chapter: chapters[i], view: v });
    for (let f = 0; f < intro; f++) {
      await page.evaluate(
        ([f, length, moved]) => {
          const phase = 1 - (1 - (f + 1) / length) ** 3;
          const side = document.querySelector(".pict");
          if (moved) {
            side.style.transform = "translateY(" + (1 - phase) * 35 + "px)";
            side.style.opacity = String(0.18 + 0.82 * phase);
            document.querySelector("section").style.transform =
              "translateX(" + (phase - 1) * 23 + "px)";
          }
          document.querySelector("footer").style.opacity = String(phase);
        },
        [f, intro, change],
      );
      const name = "into" + k + "-" + f + ".png";
      await page.screenshot({ path: dir + name });
      files.push("file '" + name + "'\nduration 0.04");
    }
    await page.screenshot({ path: dir + "shot" + k + ".png" });
    const buf = audio(k),
      pre = k === 0 ? 0.42 : frames[k - 1].i !== i ? 0.25 : 0.045;
    const total =
      Math.ceil(
        25 *
          (pre +
            buf.length / 44100 +
            (k === frames.length - 1
              ? 1.35
              : frames[k + 1].i === i
                ? 0.14
                : 0.38)),
      ) / 25;
    track.push(
      Buffer.alloc(Math.round(pre * 22050) * 2),
      buf,
      Buffer.alloc(Math.round((total - pre) * 22050) * 2 - buf.length),
    );
    srt.push(
      k +
        1 +
        "\n" +
        clock(duration) +
        " --> " +
        clock(duration + total - 0.04) +
        "\n" +
        s +
        "\n",
    );
    files.push(
      "file 'shot" + k + ".png'\nduration " + (total - intro / 25).toFixed(2),
    );
    duration += total;
  }
} finally {
  await browser.close();
}

fs.writeFileSync(dir + "audio.pcm", Buffer.concat(track));
fs.writeFileSync(dir + "captions.srt", srt.join("\n"));
fs.writeFileSync(
  dir + "timing.json",
  JSON.stringify({ duration, preview: !stats, checkOnly, timecodes }, null, 2),
);
fs.writeFileSync(
  dir + "timeline.txt",
  files.join("\n") + "\nfile 'shot" + (frames.length - 1) + ".png'\n",
);
console.log(
  "Screen checks passed",
  frames.length,
  "clips",
  duration,
  "seconds",
);
