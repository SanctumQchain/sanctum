// /qday and /agents in a real browser: the drill, the address check, the live tools and the limits model.
//   BASE=https://sanctumchain.network node tools/labs-ui-test.mjs     read-only, also fine on the live site
import puppeteer from "puppeteer-core";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
const BASE = process.env.BASE || "http://127.0.0.1:9350";
const d = `${homedir()}/.cache/puppeteer/chrome`;
const exe = `${d}/${readdirSync(d).sort().pop()}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const browser = await puppeteer.launch({ executablePath: exe, headless: true });
let bad = 0;
const is = (ok, what, got = "") => { console.log(`${ok ? "✓" : "✗"} ${what}${ok ? "" : `  got: ${String(got).slice(0, 300)}`}`); if (!ok) bad++; };
async function open(path, w = 1440, h = 900) {
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h });
  page.errs = []; page.reqs = [];
  page.on("pageerror", (e) => page.errs.push("JS " + e.message));
  page.on("console", (m) => { if (m.type() === "error") page.errs.push(m.text().slice(0, 200)); });
  page.on("request", (r) => page.reqs.push(`${r.method()} ${r.url()} ${r.postData() || ""}`));
  await page.goto(BASE + path, { waitUntil: "networkidle2", timeout: 30000 });
  return page;
}
const t = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const click = (page, sel) => page.$eval(sel, (e) => e.click());
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

async function qday(w, h) {
  const p = await open("/qday", w, h), tag = `/qday ${w}`;
  await p.waitForFunction(() => !document.querySelector("#go").disabled);
  is((await p.$$(".pod")).length === 16 && (await p.$$(".pod.open")).length === 0, `${tag}: sixteen closed payments`);
  const before = p.reqs.length;
  await click(p, "#go");
  await p.waitForFunction(() => /^Q-Day read/.test(document.querySelector("#say").textContent), { timeout: 20000 });
  is((await t(p, "#say")) === "Q-Day read 8 of 8 classic payments, amounts included, and 0 of 8 quantum ones.", `${tag}: classic open, quantum closed`, await t(p, "#say"));
  is((await p.$$("#row-c .pod.open")).length === 8 && (await p.$$("#row-q .pod.open")).length === 0, `${tag}: the capsules say the same`);
  is(p.reqs.length === before, `${tag}: the drill sends nothing`, p.reqs.slice(before).join());
  const amount = await t(p, "#row-c .pod em");
  await click(p, "#own");
  await p.waitForFunction(() => /opens all sixteen/.test(document.querySelector("#say").textContent));
  is((await p.$$(".pod.open")).length === 16 && (await t(p, "#row-c .pod em")) === amount, `${tag}: the owner opens all, same amounts`);
  await click(p, "#again");
  await p.waitForFunction(() => !document.querySelector("#go").disabled && document.querySelectorAll(".pod.open").length === 0);
  is(true, `${tag}: new payments start closed`);
  for (const [kind, want] of [["quantum", /quantum address.*Sealed \(ML-KEM-768\).*Not sealed yet/s], ["classic", /classic address.*Exposed/s], ["evm", /public-chain address.*Public already/s]]) {
    await click(p, `[data-try=${kind}]`);
    is(want.test(await t(p, "#chk-out")), `${tag}: address check, ${kind}`, await t(p, "#chk-out"));
  }
  await p.$eval("#addr", (e) => { e.value = "<img src=x onerror=alert(1)>"; e.dispatchEvent(new Event("input")); });
  is(/Not an address/.test(await t(p, "#chk-out")) && !(await p.$("#chk-out img")), `${tag}: nonsense is refused and not rendered`);
  is(p.reqs.length === before, `${tag}: no address left the page`);
  is(/^block [\d,]+$/.test(await t(p, "#x-h")) && /^[\d,]+$/.test(await t(p, "#x-q")), `${tag}: live chain numbers`, await t(p, "#x-h"));
  is((await wide(p)) <= 0, `${tag}: no sideways scroll`);
  is(!p.errs.length, `${tag}: no errors`, p.errs.join(" | "));
  await p.close();
}

async function agents(w, h) {
  const p = await open("/agents", w, h), tag = `/agents ${w}`;
  await p.waitForFunction(() => /network/.test(document.querySelector("#con-a").textContent));
  const has = !/no transfer/.test(await t(p, "#lx-src"));
  is(!has || /ML-KEM-768|elliptic/.test(await t(p, "#lx")), `${tag}: the newest real transfer is shown`, await t(p, "#lx"));
  const tools = [["verify_transfer", has ? /valid: true/ : /no transfer/], ["get_transfer", has ? /one_time_key/ : /no transfer/], ["check_address", /public-chain address/], ["how_to_get_a_wallet", /agent\/cli\.mjs init/], ["chain_status", /sanctum-/]];
  for (const [tool, want] of tools) {
    await click(p, `[data-tool=${tool}]`);
    const ok = await p.waitForFunction((s) => new RegExp(s).test(document.querySelector("#con-a").textContent), { timeout: 15000 }, want.source).then(() => true, () => false);
    is(ok, `${tag}: live tool ${tool}`, await t(p, "#con-a"));
  }
  const ask = async (a) => { await click(p, `[data-ask="${a}"]`); return t(p, "#s-out"); };
  is(/No order has been paid/.test(await ask("again")), `${tag}: rules, nothing to repeat yet`);
  is(/^Sent: order 1, 4/.test(await ask("4")), `${tag}: rules, a payment within the limits`);
  is(/Already sent/.test(await ask("again")), `${tag}: rules, never twice`);
  is(/over the limit per payment/.test(await ask("12")), `${tag}: rules, too large`);
  for (let k = 0; k < 3; k++) await ask("4");
  is(/over the daily limit, 2 of 18/.test(await ask("4")), `${tag}: rules, the day is used up`, await t(p, "#s-out"));
  is(/allow list/.test(await ask("stranger")), `${tag}: rules, a stranger is refused`);
  is((await wide(p)) <= 0, `${tag}: no sideways scroll`);
  is(!p.errs.length, `${tag}: no errors`, p.errs.join(" | "));
  await p.close();
}

await Promise.all([qday(1440, 900), qday(390, 844), agents(1440, 900), agents(390, 844)]);
await browser.close();
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);
