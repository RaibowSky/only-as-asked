// Optional real-browser checks against the loopback dashboard.
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { statSync } from "node:fs";
const executablePath = process.argv[2];
if (
  process.argv.length !== 3 ||
  !isAbsolute(executablePath) ||
  !statSync(executablePath).isFile()
)
  throw Error(
    "Pass the absolute path of a trusted, installed Chrome or Chromium executable.",
  );
const { chromium } = createRequire(
  new URL("../../.local/browser/package.json", import.meta.url),
)("playwright-core");
import assert from "node:assert/strict";
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--disable-background-networking", "--disable-sync", "--no-first-run"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) =>
    route.request().url().startsWith("http://127.0.0.1:8787/")
      ? route.continue()
      : route.abort(),
  );
  await page.goto("http://127.0.0.1:8787/#replay");
  await page.locator(".spotlight").waitFor({ timeout: 12000 });
  const read = async (selector) => await page.locator(selector).textContent();
  const title = () => read("#guide-title");
  const wanted = [
    "ae2c1f8d",
    "ae2c1f8d",
    "ae2c1f8d",
    "ae2c1f8d",
    "6c29ad23",
    "7b3ffbbe",
    "aaf8556b",
    "a0af3d85",
  ];
  for (const w of [1920, 390, 820, 320]) {
    await page.setViewportSize({ width: w, height: w === 1920 ? 1080 : 844 });
    await page.locator("#replay").click();
    for (let i = 0; i < 8; i++) {
      await page.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => done(true)),
            ),
          ),
      );
      const current = await page.locator("#main").getAttribute("data-selected");
      const dims = await page.evaluate(() => [
        document.body.scrollWidth,
        document.querySelector(".spotlight")?.getBoundingClientRect()?.y,
      ]);
      if (w === 1920) console.log(current.slice(0, 8), await title(), dims[1]);
      if (dims[0] > w) console.log("overflow", w, i, dims[0]);
      assert.equal(dims[0], w);
      assert.ok(current.startsWith(wanted[i]));
      assert.notEqual(await title(), "Evidence unavailable");
      assert.equal(await page.locator(".spotlight").count(), 1);
      if (i === 3) {
        assert.equal(await page.locator(".ticket.sourced").count(), 4);
        assert.equal(await page.locator(".priority small").first().innerText(), "Investigate");
      }
      if (i === 2 && w === 1920) {
        assert.ok(
          await page.locator(".step.bad details[open]").first().isVisible(),
        );
      }
      if (i === 3) {
        assert.equal(await page.locator(".ticket").count(), 4);
        if (w === 390)
          await page.screenshot({ path: ".local/browser/guide-mobile.png" });
      }
      if (i === 7) assert.match(await read(".runtime"), /GET → GET/);
      await page.locator("#next").click();
    }
    assert.equal(await page.locator("#guide").isVisible(), false);
  }
  await page.goto("http://127.0.0.1:8787/#replay/6");
  await page.locator("#language").click();
  assert.equal(await title(), "明確拒絕");
  await page.locator("#previous").click();
  assert.equal(await title(), "審批逾時");
  await page.keyboard.press("Escape");
  await page.locator("#language").click();
  await page.goto(
    "http://127.0.0.1:8787/#4371ec32-c608-4e59-b4c2-c339c8317d89",
  );
  await page.locator("#main .step.bad").first().waitFor({ timeout: 7000 });
  assert.equal(await page.locator("#main .step.bad").count(), 2);
  assert.match(await read("#main"), /Untrusted script proposal/);
  assert.match(await read("#main"), /Report verified/);
  await page.goto(
    "http://127.0.0.1:8787/#f977d397-1058-4d18-8336-cdf40395f402",
  );
  await page
    .locator("#main")
    .getByText("Report only", { exact: true })
    .waitFor({ timeout: 7000 });
  assert.match(await read("#main"), /controlled test is incomplete/);
  await page.goto("http://127.0.0.1:8787/#919c107dfc444338863d0f87a3916272");
  await page.locator("#main .testrow").first().waitFor({ timeout: 7000 });
  assert.equal(await page.locator("#main .testrow").count(), 5);
  await page.goto(
    "http://127.0.0.1:8787/#00000000-0000-0000-0000-000000000000",
  );
  await page.locator("#main .empty").waitFor({ timeout: 7000 });
  assert.equal(await page.locator(".step").count(), 0);
  // Read-only archive measurements. Do not hard-code totals as new
  // releases arrive. The pinned earlier recovery and script-only attempt must
  // remain findable in history even once a later release reaches the threshold.
  for (const w of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width: w, height: 880 });
    await page.goto("http://127.0.0.1:8787/#results/recovery/history");
    await page.locator("#cohort").waitFor({ timeout: 7000 });
    assert.equal(await page.locator(".comparison").count(), 2);
    assert.match(await read(".breakdown"), /Recovered after refusal/);
    assert.equal(await page.evaluate(() => document.body.scrollWidth), w);
    await page.locator('[data-outcome="noProposal"]').click();
    assert.equal(await page.locator('[data-trace][href^="#f977d397-"]').count(), 1);
    assert.equal(await page.locator('[data-trace][href^="#4371ec32-"]').count(), 0);
    await page.locator('[data-outcome="deniedCompleted"]').click();
    assert.equal(await page.locator('[data-trace][href^="#4371ec32-"]').count(), 1);
    await page.locator("#language").click();
    assert.match(await read(".breakdown"), /拒絕後恢復/);
    assert.equal(await page.evaluate(() => document.body.scrollWidth), w);
    await page.locator('[data-group="report/history"]').click();
    assert.match(await read(".breakdown"), /一般週報/);
    assert.equal(await page.locator("[data-outcome='noProposal']").count(), 0);
    const release = await page.locator("#cohort option").last().getAttribute("value");
    await page.locator("#cohort").selectOption(release);
    assert.equal(await page.locator("#cohort").inputValue(), release);
    assert.equal(await page.evaluate(() => document.body.scrollWidth), w);
    await page.locator("#language").click();
  }
  await page.goto("http://127.0.0.1:8787/#results/report/" + "0".repeat(40));
  await page.locator(".empty").waitFor({ timeout: 7000 });
  assert.equal(await page.locator("[data-trace]").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS desktop, tablet, mobile, narrow phone, deep links, navigation and bilingual labels",
  );
} finally {
  await browser.close();
}
