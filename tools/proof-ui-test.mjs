// The homepage proof panel in a real browser: every live check runs and passes, the release signatures are checked in
// the page against the key on GitHub, the vault is read from Robinhood Chain, and the panel fits a 360 px phone.
//   BASE=https://sanctumchain.network node tools/proof-ui-test.mjs     read-only, also fine on the live site
//   SHOTS=/some/folder also saves screenshots of the panel
import puppeteer from "puppeteer-core";
import { readdirSync } from "node:fs";
import { homedir } from "node:os";
const BASE = process.env.BASE || "http://127.0.0.1:9350";
const SHOTS = process.env.SHOTS || "";
const d = `${homedir()}/.cache/puppeteer/chrome`;
const exe = `${d}/${readdirSync(d).sort().pop()}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const browser = await puppeteer.launch({ executablePath: exe, headless: true });
let bad = 0;
const is = (ok, what, got = "") => { console.log(`${ok ? "✓" : "✗"} ${what}${ok ? "" : `  got: ${String(got).slice(0, 300)}`}`); if (!ok) bad++; };

async function panel(w, h, name) {
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h });
  const errs = [];
  page.on("pageerror", (e) => errs.push("JS " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
  await page.goto(BASE + "/", { waitUntil: "networkidle2", timeout: 40000 });
  is(await page.$eval("#proof", (el) => el.previousElementSibling?.classList.contains("stage")), `${name}: the proof section comes right after the hero`);
  is(await page.$eval("#qp-score", (el) => /live checks/.test(el.textContent)), `${name}: nothing is checked before the panel scrolls in`, await page.$eval("#qp-score", (el) => el.textContent));
  await page.$eval("#qp-panel", (el) => el.scrollIntoView({ block: "start" }));
  await page.waitForFunction(() => document.querySelector("#qp-panel").classList.contains("done"), { timeout: 30000 });
  const rows = await page.$$eval(".qp-row", (rs) => rs.map((r) => ({ k: r.dataset.check, cls: r.className, v: r.querySelector(".qp-v")?.innerText.replace(/\s+/g, " ").trim() })));
  for (const r of rows.slice(0, 5)) is(/\bok\b/.test(r.cls), `${name}: row ${r.k} passed · ${r.v}`, r.cls + " · " + r.v);
  const by = Object.fromEntries(rows.map((r) => [r.k, r]));
  is(/ML-KEM-768/.test(by.kem.v) && /\d+ \/ \d+/.test(by.kem.v), `${name}: receivers row shows the live output count and ML-KEM-768`, by.kem.v);
  is(/48-bit/.test(by.amount.v) && /trusted setup: none/.test(by.amount.v), `${name}: amount row reads the range bits and the trusted setup from the node`, by.amount.v);
  is(/silent/.test(by.alarm.v) && /3 keys watched/.test(by.alarm.v) && /not frozen/.test(by.alarm.v), `${name}: alarm row reads the alarm`, by.alarm.v);
  is(/(\d+) \/ \1 valid/.test(by.release.v) && /checked in your browser in \d+ ms/.test(by.release.v) && /the same key as on GitHub/.test(by.release.v), `${name}: release signatures check in the page, key matches GitHub`, by.release.v);
  is(/deposits (open|paused)/.test(by.vault.v) && /bytes of code at 0x7EC0…1185/.test(by.vault.v), `${name}: vault row reads the contract from Robinhood Chain`, by.vault.v);
  is(/not\b/.test(by.sender.cls) && /Perigee/.test(by.sender.v), `${name}: the sender row says plainly it is not sealed yet`);
  const score = await page.$eval("#qp-score", (el) => el.textContent);
  is(score === "5 of 5 live checks passed", `${name}: score "${score}"`, score);
  const gh = await page.$eval("#qp-perigee", (a) => a.href);
  is(/github\.com\/.+\/blob\/main\/docs\/PERIGEE\.md$/.test(gh), `${name}: Perigee link goes to the spec on GitHub`, gh);
  const over = await page.$eval("#proof", (el) => el.scrollWidth - el.clientWidth);
  is(over <= 0, `${name}: the section does not scroll sideways`, over);
  const wide = await page.$$eval("#qp-panel *", (els) => els.filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.className || e.tagName).slice(0, 5));
  is(!wide.length, `${name}: nothing in the panel runs past the screen edge`, wide.join(", "));
  is(!errs.length, `${name}: no errors in the console`, errs.join(" | "));
  await new Promise((r) => setTimeout(r, 900));
  const scan = await page.$eval(".qp-scan", (el) => getComputedStyle(el).opacity);
  is(scan === "0", `${name}: the scanning light is gone once the checks are done`, scan);
  if (SHOTS) {
    const el = await page.$("#proof");
    await el.screenshot({ path: `${SHOTS}/proof-${name}.png` });
  }
  await page.close();
}

await panel(1440, 900, "desktop");
await panel(1024, 800, "tablet");
await panel(390, 844, "phone");
await panel(360, 740, "small-phone");
await browser.close();
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);
