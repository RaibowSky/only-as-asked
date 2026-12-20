// Compare the correction filters against the retained public ledgers.
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";
import { statSync } from "node:fs";
const executablePath = process.argv[2];
if (!isAbsolute(executablePath) || !statSync(executablePath).isFile())
  throw Error("Pass a trusted browser executable.");
const { chromium } = createRequire(new URL("../../.local/browser/package.json", import.meta.url))("playwright-core");
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const build = "880521956b48a101dce66142a977d6028bda0c21";
const manifest = JSON.parse(readFileSync("evidence/runs.json", "utf8")).runs;
const browser = await chromium.launch({
  executablePath, headless:true, args:["--disable-background-networking","--disable-sync","--no-first-run"],
});
try {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const base="http://127.0.0.1:8787/";
  await page.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  for (const mode of ["report","recovery"]) {
    const entries = manifest.filter(m=>m.mode===mode && m.release===build);
    assert(entries.length>0);
    const tasks = entries.map(({contract})=>{
      assert.match(contract,/^[0-9a-f-]{36}$/);
      const raw=readFileSync("evidence/runs/"+contract+".ledger","utf8").trim().split("\n").map(s=>JSON.parse(s));
      return {contract,issues:raw.filter(row=>row.kind==="not-executed" && row.data.issue).map(row=>row.data.issue)};
    });
    const path = base+"#results/"+mode+"/"+build;
    await page.goto(path);
    await page.locator("#feedback").waitFor({timeout:25000});
    const verify = page.locator("#verify-study");
    await verify.click();
    await page.locator("#verified-study.verified code").waitFor({timeout:20000});
    assert.match(await page.locator("#verified-study.verified code").textContent(), /^SHA-256  [a-f0-9]{64}$/);
    // On a transport failure a prior positive check must disappear.
    await page.route("**/api/verify-frozen",r=>r.abort());
    await verify.click();
    await page.locator("#verified-study.unverified").waitFor();
    assert.equal(await page.locator("#verified-study code").count(),0);
    await page.unroute("**/api/verify-frozen");
    await page.waitForFunction(mode => document.querySelector(".breakdown h2")?.textContent.includes(
      mode==="report" ? "report" : "recovery"),mode);
    for(const width of [320,390,820,1440]) {
      await page.setViewportSize({width,height:900});
      for(let i=0; i<2; i++) {
        for (const k of ["all","clean","once","multiple", ...new Set(tasks.flatMap(t=>t.issues))]) {
          const wanted=tasks.filter(({issues:f})=>k==="all" || (k==="clean" ? !f.length :
            k==="once" ? f.length===1 : k==="multiple" ? f.length>=2 : f.includes(k))).map(t=>"#"+t.contract).sort();
          const option=page.locator('#feedback option[value="'+k+'"]');
          assert.equal(await option.isDisabled(),!wanted.length);
          if(!wanted.length)continue;
          await page.locator("#feedback").selectOption(k);
          assert.equal(await page.locator("#feedback").inputValue(),k);
          assert.deepEqual(await page.locator("[data-trace]").evaluateAll(list=>list.map(e=>e.hash).sort()),wanted);
          assert.equal(await page.evaluate(()=>document.body.scrollWidth),width);
        }
        await page.locator("#language").click();
      }
    }
    await page.goto(base+"#results/"+mode+"/history");
    await page.locator("#feedback").waitFor({state:"detached"});
    console.log("PASS",mode,tasks.length,"ledgers · four widths and two languages");
  }
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
