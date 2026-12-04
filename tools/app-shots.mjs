// node tools/app-shots.mjs <outdir> [w] [h] — the App: gate, create screen, then every view of a fresh test wallet
import puppeteer from "puppeteer-core";
import { readdirSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
const [out = "/tmp/appshots", w = 1440, h = 900] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const BASE = process.env.BASE || "http://127.0.0.1:9350";
const d = `${homedir()}/.cache/puppeteer/chrome`;
const exe = `${d}/${readdirSync(d).sort().pop()}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await browser.newPage();
await page.setViewport({ width: +w, height: +h, deviceScaleFactor: 1, isMobile: +w < 700, hasTouch: +w < 700 });
const errs = [];
page.on("pageerror", (e) => errs.push("JS " + e.message));
page.on("console", (m) => { if (m.type() === "error") errs.push("console " + m.text()); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await page.goto(BASE + "/dashboard", { waitUntil: "networkidle2" });
await wait(3000);
await page.screenshot({ path: `${out}/0-gate.png` });
await page.click("#mk");
await wait(900);
await page.screenshot({ path: `${out}/1-create.png` });
await page.click("#ok1");
await page.type("#pw1", "sanctum-test-pw");
await page.type("#pw2", "sanctum-test-pw");
await page.click("#go");
await page.waitForSelector("#ovbal", { timeout: 30000 });
await wait(3500);
await page.screenshot({ path: `${out}/2-overview.png` });
if (process.env.FULL) await page.screenshot({ path: `${out}/2-overview-full.png`, fullPage: true });
for (const v of (process.env.VIEWS || "send,receive,activity,faucet,contacts,profile,security").split(",")) {
  await page.evaluate((v) => (location.hash = "#/" + v), v);
  await wait(1200);
  await page.screenshot({ path: `${out}/3-${v}.png` });
}
console.log(errs.length ? errs.join("\n") : "no errors");
await browser.close();
