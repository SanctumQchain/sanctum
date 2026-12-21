// The dashboard's connected wallet (signature + password) in a real browser, against a throwaway local testnet node:
//   node tools/evm-wallet-ui-test.mjs [shotsDir]
// Paths: new wallet, weak and mismatched passwords, reopening, a mistyped password, a second device, the older wallet
// without a password, 24 words, a declined signature, an account that signs differently every time.
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";
import { ethers } from "ethers";
import puppeteer from "puppeteer-core";
import * as L from "../lib/client.mjs";
import { evmSeed, evmSeedV1, evmMessage, walletCode } from "../lib/evm-wallet.mjs";

const HERE = new URL("..", import.meta.url).pathname, PORT = 9377, NODE = process.env.BASE || `http://127.0.0.1:${PORT}`; // BASE=https://… checks a running site (read only)
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const user = new ethers.Wallet("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"); // public anvil key
const PW = "violet anchor mango drift pencil";
let failed = 0, browser;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) failed++; };
const node = process.env.BASE ? null : spawn(process.execPath, ["server.mjs"], { cwd: HERE, stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, NETWORK: "testnet", PORT: String(PORT), DATA_DIR: mkdtempSync(join(tmpdir(), "sanctum-evm-ui-")), FAUCET: "0", MINER: "0", PUBLIC: "1" } });
const tagOf = (seed) => L.bytesToHex(L.sha256(L.keysFromSeed(seed).A.toBytes())).slice(0, 16);

try {
  for (let i = 0; ; i++) { try { await fetch(NODE + "/api/network"); break; } catch (e) { if (i > 60) throw e; await new Promise((r) => setTimeout(r, 250)); } }
  const sig = await user.signMessage(evmMessage(user.address));
  const code = walletCode(tagOf(await evmSeed(sig, PW))), oldCode = walletCode(tagOf(evmSeedV1(sig)));
  const d = `${homedir()}/.cache/puppeteer/chrome`;
  browser = await puppeteer.launch({ executablePath: `${d}/${readdirSync(d).sort().pop()}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`, headless: true });
  const errs = [];
  // a "device" is a fresh browser profile with an injected wallet
  const device = async (mode = "plain", size = { width: 1366, height: 1000 }) => {
    const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
    await page.setViewport(size);
    page.setDefaultTimeout(15_000);
    page.on("pageerror", (e) => errs.push(e.message));
    page.on("console", (m) => { if (m.type() === "error" && /Content Security|Refused/.test(m.text())) errs.push(m.text()); });
    const S = { signs: 0, mode, chain: "0x1", asked: [], signedOn: [] };
    await page.exposeFunction("__eth", async (method, params = []) => {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return { r: [user.address] };
      if (method === "eth_chainId") return { r: S.chain };
      if (method === "wallet_switchEthereumChain") { S.asked.push(params[0].chainId); if (S.noSwitch) return { e: { code: S.noSwitch, message: "no" } }; S.chain = params[0].chainId; return { r: null }; }
      if (method === "personal_sign") {
        S.signs++; S.signedOn.push(S.chain);
        if (S.mode === "decline") return { e: { code: 4001, message: "User rejected the request." } };
        if (S.mode === "random") return { r: await ethers.Wallet.createRandom().signMessage(ethers.getBytes(params[0])) };
        if (S.mode === "smart") return { r: "0x" + "ab".repeat(300) };
        return { r: await user.signMessage(ethers.getBytes(params[0])) };
      }
      return { r: null };
    });
    await page.evaluateOnNewDocument(() => {
      window.ethereum = { isMetaMask: true, on() {}, request: async ({ method, params }) => { const x = await window.__eth(method, params); if (x.e) throw Object.assign(new Error(x.e.message), { code: x.e.code }); return x.r; } };
    });
    await page.goto(NODE + "/dashboard", { waitUntil: "networkidle2" });
    return { page, S };
  };
  const text = (p, s) => p.$eval(s, (e) => e.textContent).catch(() => "");
  const waitText = (p, s, re, ms = 20_000) => p.waitForFunction((s, r) => new RegExp(r).test(document.querySelector(s)?.textContent || ""), { timeout: ms }, s, re.source);
  const click = (p, s) => p.$eval(s, (e) => e.click());
  const fill = async (p, s, v) => { await p.$eval(s, (e) => (e.value = "")); await p.type(s, v); };
  const connect = async (p) => { await p.waitForSelector("#cw, #cont"); if (await p.$("#cont")) return click(p, "#cont"); await click(p, "#cw"); await p.waitForSelector("[data-w]"); await click(p, "[data-w]"); };
  const shot = async (p, n) => { if (shots) { await new Promise((r) => setTimeout(r, 900)); await p.screenshot({ path: `${shots}/${n}.png` }); } };

  // ---- first device: a new wallet
  const a = await device();
  await connect(a.page);
  await a.page.waitForSelector("#ew-p2");
  ok(a.S.signs === 2, `new account: signature asked twice and compared (${a.S.signs}×)`);
  ok(a.S.asked.join() === "0x1237" && a.S.signedOn.every((c) => c === "0x1237"), "the wallet moves to Robinhood Chain once, before it signs");
  await shot(a.page, "1-new-password");
  ok(!(await a.page.$eval("#ew-cp", (e) => e.offsetParent)), "no Copy button before there is something to copy");
  await a.page.setViewport({ width: 1280, height: 640 });
  ok(await a.page.evaluate(() => { const e = document.querySelector("#ew-old"); e.scrollIntoView({ block: "end", behavior: "instant" }); const r = e.getBoundingClientRect(); return r.bottom <= innerHeight + 1 && r.top >= 0; }), "short laptop screen: the whole step can be reached");
  await a.page.setViewport({ width: 1366, height: 1000 });
  await fill(a.page, "#ew-p", "password1234"); await click(a.page, "#ew-go");
  ok(/easy to guess/.test(await text(a.page, "#ew-msg")), "weak password refused");
  await fill(a.page, "#ew-p", PW); await fill(a.page, "#ew-p2", PW + "x"); await click(a.page, "#ew-go");
  ok(/do not match/.test(await text(a.page, "#ew-msg")), "mismatched repeat refused");
  await fill(a.page, "#ew-p2", PW); await click(a.page, "#ew-go");
  ok(/saved the password/.test(await text(a.page, "#ew-msg")), "asks to confirm the password is saved");
  await click(a.page, "#ew-sg");
  const sug = await text(a.page, "#ew-sv");
  ok(sug.split(" ").length === 6 && (await a.page.$eval("#ew-p2", (e) => e.value)) === sug, "suggestion: six words, filled in both fields");
  await shot(a.page, "2-suggested");
  await fill(a.page, "#ew-p", PW); await fill(a.page, "#ew-p2", PW);
  await click(a.page, "#ew-ok"); await click(a.page, "#ew-go");
  await a.page.waitForSelector(".ew-code");
  ok((await text(a.page, ".ew-code")) === code, `wallet code ${code}, the same the library computes`);
  await shot(a.page, "3-wallet-code");
  await click(a.page, "#ew-go");
  await a.page.waitForSelector("#ovsec .ck");
  ok(new RegExp(code).test(await text(a.page, "#ovsec")), "wallet open, code on the overview");
  await shot(a.page, "4-open");
  const stored = await a.page.evaluate(() => JSON.stringify(localStorage));
  const seedHex = L.bytesToHex(await evmSeed(sig, PW));
  ok(!stored.includes(PW) && !stored.includes(seedHex) && !stored.includes(sig.slice(2, 60)), "nothing secret in browser storage (no password, seed or signature)");

  // ---- 24 words, with a wrong password first
  await a.page.evaluate(() => (location.hash = "#/security"));
  await a.page.waitForSelector("#lkp");
  await shot(a.page, "5-security");
  await fill(a.page, "#lkp", "wrong password here"); await click(a.page, "#lkw");
  await a.page.waitForFunction(() => !document.querySelector("#lkw").disabled);
  ok(!(await a.page.$(".sc-words")), "24 words stay hidden with a wrong password");
  await fill(a.page, "#lkp", PW); await click(a.page, "#lkw");
  await a.page.waitForSelector(".sc-words");
  const words = await a.page.$$eval(".sc-words span", (l) => l.map((x) => x.lastChild.textContent).join(" "));
  ok(L.bytesToHex(L.wordsToSeed(words)) === seedHex, "24 words restore exactly this wallet");

  // ---- reopening in the same browser: wrong password, then the right one
  a.S.signs = 0;
  await a.page.goto(NODE + "/dashboard", { waitUntil: "networkidle2" });
  await connect(a.page);
  await a.page.waitForSelector("#ew-p");
  ok(a.S.signs === 1 && !(await a.page.$("#ew-p2")), "coming back: one signature, one password field");
  await fill(a.page, "#ew-p", PW + "s"); await click(a.page, "#ew-go");
  await waitText(a.page, "#ew-msg", /Not the password/);
  ok(await a.page.$eval("#ew-any", (e) => !e.hidden), "a mistyped password is caught, not opened as an empty wallet");
  await shot(a.page, "6-wrong-password");
  await fill(a.page, "#ew-p", PW); await a.page.keyboard.press("Enter");
  await a.page.waitForSelector("#ovsec .ck");
  ok(new RegExp(code).test(await text(a.page, "#ovsec")), "right password (Enter key): the same wallet again");
  // disconnect forgets the account
  await a.page.evaluate(() => (location.hash = "#/security")); await a.page.waitForSelector("#dc"); await click(a.page, "#dc");
  await a.page.waitForSelector("#cw");
  ok(!(await a.page.evaluate(() => JSON.stringify(localStorage))).toLowerCase().includes(user.address.toLowerCase().slice(2)), "disconnect leaves no trace of the account in this browser");

  // the rest does not depend on the first device or on each other: run together
  await Promise.all([async () => {
  // ---- second device (phone size), which does not know Robinhood Chain: the existing password
  const b = await device("plain", { width: 390, height: 844, isMobile: true, hasTouch: true });
  b.S.noSwitch = 4902;
  await connect(b.page);
  await b.page.waitForSelector("#ew-have"); await click(b.page, "#ew-have");
  await shot(b.page, "7-phone-have");
  await fill(b.page, "#ew-p", "  " + PW + " "); await click(b.page, "#ew-go");
  await b.page.waitForSelector(".ew-code");
  ok((await text(b.page, ".ew-code")) === code, "second device: same password, same wallet code, signed on another network");
  ok(await b.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "phone: no sideways scroll");
  await shot(b.page, "8-phone-code");

  }, async () => {
  // ---- the older wallet without a password
  const c = await device();
  await connect(c.page);
  await c.page.waitForSelector("#ew-old"); await click(c.page, "#ew-old");
  await c.page.waitForSelector("#ovsec .ck");
  ok(/Older test wallet/.test(await text(c.page, "#ovsec")), "older test wallet still opens, and says so");
  await c.page.evaluate(() => (location.hash = "#/security")); await c.page.waitForSelector("#lkw");
  ok(new RegExp(oldCode).test(await text(c.page, ".ew-row")), `older wallet is the one it always was (${oldCode})`);
  await shot(c.page, "9-older-security");
  await c.page.goto(NODE + "/dashboard", { waitUntil: "networkidle2" });
  await connect(c.page); await c.page.waitForSelector("#ew-p2");
  ok(true, "after the older wallet, connecting again still offers a password wallet");

  },
  // ---- accounts and answers that must not make a wallet
  ...[["decline", /declined/, "declined signature: told so, can try again"], ["random", /signs differently/, "account that signs differently every time is refused"], ["smart", /plain key/, "smart-account signature is refused"]].map(([mode, re, what]) => async () => {
    const x = await device(mode);
    await connect(x.page);
    await waitText(x.page, "#msg", re);
    ok(await x.page.$eval("[data-w]", (e) => !e.disabled), what);
  }),
  ].map((f) => f()));
  ok(!errs.length, errs.length ? "page errors: " + errs.join(" | ") : "no page or CSP errors");
} catch (e) { failed++; console.log("✗", e.stack || e.message); }
finally {
  await browser?.close().catch(() => {});
  node?.kill();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
}
