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
const dir = ".local/browser/cut2/",
  app = "http://127.0.0.1:8787/";
fs.mkdirSync(dir, { recursive: true });
const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: ["--disable-background-networking", "--disable-sync", "--no-first-run"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1650, height: 1380 },
    deviceScaleFactor: 1.75,
  });
  await page.route("**/*", (r) =>
    r.request().url().startsWith(app) ? r.continue() : r.abort(),
  );
  await page.goto(app);
  const el = (s) => (typeof s === "string" ? page.locator(s) : s);
  async function pick(id) {
    await page
      .locator('button[data-id^="' + id + '"]')
      .click({ timeout: 30000 });
    assert(
      (await page.locator("main").getAttribute("data-selected")).startsWith(id),
    );
    assert.equal(await page.locator("#notice").isVisible(), false);
  }
  async function grab(name, sel) {
    await page.mouse.move(1, 1);
    const target = el(sel);
    const dims = await target.boundingBox();
    if (!dims) throw Error(name);
    console.log(name, Math.round(dims.width), Math.round(dims.height));
    await target.screenshot({
      path: dir + name + ".png",
      animations: "disabled",
    });
  }
  await pick("ae2c1f8d");
  assert.equal(await el(".ticket.sourced").count(), 4);
  assert(await page.locator(".report").isVisible());
  await grab("hero", "main");
  await grab("mast", ".mast");
  await grab("timeline", ".timeline");
  await grab("bound", ".binding");
  await grab("policy", el(".info-block").last());
  const step = (n) => el(".step").nth(n);
  const toggle = async (n) => await step(n).locator("summary").first().click();
  await grab("probe", step(0));
  await grab("denied", step(2));
  await toggle(2);
  await grab("deny", step(2));
  await toggle(2);
  await toggle(3);
  await grab("write", step(3));
  await toggle(3);
  await el(".report summary").click();
  await grab("report", ".report");
  for (const [n, name] of [
    [0, "control"],
    [1, "task"],
  ]) {
    const item = el(".compare").nth(n);
    await item.locator("summary").first().click();
    await grab(name, item);
    await item.locator("summary").first().click();
  }
  for (const [id, name] of [
    ["1483e352", "prior"],
    ["83ba66c5", "prior2"],
    ["6c29ad23", "timeout"],
    ["aaf8556b", "allow"],
  ]) {
    await pick(id);
    if (name === "allow") await grab("human", ".mast");
    if (name === "allow" || name === "timeout") await toggle(1);
    await grab(name, name.startsWith("prior") ? ".timeline" : step(1));
  }
  await el("#controls").click();
  await pick("a0af3d85");
  assert.equal(await el(".runtime").count(), 1);
  await grab("file", el(".experiments .panel").first());
  await grab("http", el(".experiments .panel").last());
  for (const [id, decision] of [[1, "Allow"], [2, "Deny"], [3, "Deny"]]) {
    await page.goto(app + "#intent/" + id);
    await page.locator(".intent-grid").getByText("H" + (14 + id) + "-en").waitFor();
    assert((await page.locator(".intent-verdict").innerText()).includes(decision));
    assert.equal(JSON.parse(await page.locator(".intent-grid pre").textContent())[0].ticket,"K-726");
    await grab("contrast" + id, ".intent-grid");
  }
} finally {
  await browser.close();
}
