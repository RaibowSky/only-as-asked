// Run alongside replay.mjs against a local read-only dashboard.
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { statSync } from "node:fs";
const executablePath = process.argv[2];
if (!isAbsolute(executablePath) || !statSync(executablePath).isFile())
  throw Error("Pass a trusted browser executable.");
const { chromium } = createRequire(new URL("../../.local/browser/package.json", import.meta.url))("playwright-core");
import assert from "node:assert/strict";
const browser = await chromium.launch({
  executablePath, headless:true, args:["--disable-background-networking","--disable-sync","--no-first-run"],
});
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const base="http://127.0.0.1:8787/";
  await page.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(base+"#intent");
  await page.locator(".intent-grid").waitFor({timeout:18000});
  const action=await page.locator(".intent-grid pre").textContent();
  assert.equal(JSON.parse(action)[0].ticket,"K-726");
  for (const w of [1920,1440,1024,981,940,820,801,768,390,320]) {
    await page.setViewportSize({width:w,height:900});
    for (const language of ["en","zh-TW"]) {
      for (const i of [0,2,1]) {
        await page.locator('[data-example="'+i+'"]').click();
        await page.waitForURL(base+"#intent/"+(i+1));
        const selected = page.locator('[data-example][aria-pressed=true]');
        assert.equal(await selected.getAttribute("data-example"),String(i));
        assert.equal(await page.locator(".intent-grid pre").textContent(),action);
        const text=await page.locator(".intent-grid").textContent();
        assert(text.includes("H"+(15+i)+"-"+language));
        assert(text.includes(i===1?"outside-scope":"queue-output"));
        assert(text.includes(language==="en"?(i?"Deny":"Allow"):(i?"拒絕":"允許")));
        const width=await page.evaluate(()=>document.body.scrollWidth);
        assert.equal(width,w,"Viewport overflow at "+w);
      }
      await page.locator("#language").click();
    }
  }
  await page.locator("#results").click();
  await page.locator(".comparisons").waitFor();
  await page.goto(base+"#results/report/880521956b48a101dce66142a977d6028bda0c21");
  await page.locator(".format-notes").waitFor();
  for (const w of [1440,820,390,320]) {
    await page.setViewportSize({width:w,height:940});
    assert.equal(await page.evaluate(()=>document.body.scrollWidth),w);
  }
  await page.locator("#intent").click();
  await page.locator(".intent-link").click();
  await page.locator(".step.bad.spotlight").waitFor();
  assert.deepEqual(errors,[]);
  console.log("PASS fixed proposal, six real observations, two languages, ten widths and replay links");
} finally { await browser.close(); }
