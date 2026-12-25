// The Quantum Vault page in a real browser, no real money: anvil (chain id 4663) with QuantumVault, the page from a
// local node (any node serving public/, not PUBLIC=1: it reads ?contract=) and an injected EIP-1193 wallet backed by
// anvil's public development keys.
//   (cd contracts && forge build) && node tools/vault-ui-test.mjs [shotsDir]      NODE_URL=http://127.0.0.1:9350 by default
// Flow: create a vault (24 words, three of them typed back) → deposit 1 ETH (opens it) → withdraw 0.4 ETH → sign a key
// change only, sent by another account → the page clears it and moves on → forget the words, open again from them.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { readFileSync, readdirSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ethers } from "ethers";
import puppeteer from "puppeteer-core";
import * as V from "../lib/vault.mjs";

const HERE = new URL("..", import.meta.url).pathname;
const NODE = process.env.NODE_URL || "http://127.0.0.1:9350";
// a port nobody listens on: never talk to another program's anvil
const freePort = () => new Promise((res, rej) => { const s = createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const EVM_PORT = +(process.env.VAULT_UI_PORT || (await freePort())), EVM = `http://127.0.0.1:${EVM_PORT}`;
const KEYS = {
  admin: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  user: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  relayer: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
};
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
let failed = 0, browser, anvil;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = (page) => page.$eval("#gomsg", (e) => ({ t: e.textContent, err: e.className.includes("err") }));
const waitMsg = (page, re) => page.waitForFunction((src) => { const e = document.querySelector("#gomsg"); return e && (new RegExp(src).test(e.textContent) || e.className.includes("err")); }, { timeout: 120_000 }, re.source);

try {
  anvil = spawn("anvil", ["--port", String(EVM_PORT), "--chain-id", "4663", "--silent"], { stdio: "ignore" });
  let exited = false;
  anvil.on("exit", () => (exited = true));
  const provider = new ethers.JsonRpcProvider(EVM, 4663, { staticNetwork: true, cacheTimeout: -1 });
  for (let i = 0; ; i++) { if (exited) throw new Error(`anvil exited (port ${EVM_PORT} taken?)`); try { await provider.getBlockNumber(); break; } catch { if (i > 60) throw new Error("anvil did not start"); await sleep(300); } }
  if (exited) throw new Error("anvil exited");
  const admin = new ethers.NonceManager(new ethers.Wallet(KEYS.admin, provider));
  const userW = new ethers.Wallet(KEYS.user, provider), user = new ethers.NonceManager(userW);
  const relayer = new ethers.NonceManager(new ethers.Wallet(KEYS.relayer, provider));
  const art = JSON.parse(readFileSync(join(HERE, "contracts/out/QuantumVault.sol/QuantumVault.json"), "utf8"));
  const c = await new ethers.ContractFactory(art.abi, art.bytecode.object, admin).deploy(await admin.getAddress());
  await c.waitForDeployment();
  const addr = await c.getAddress();
  await (await c.setCap(ethers.ZeroAddress, ethers.parseEther("10"))).wait();
  ok(true, `anvil ${EVM} with QuantumVault ${addr} (ETH cap 10)`);
  const st = await fetch(NODE + "/config.js").then((r) => r.text()).catch(() => "");
  if (!/"local":true/.test(st)) throw new Error(`${NODE} is not a local node serving the site (start one with npm start)`);

  const d = `${homedir()}/.cache/puppeteer/chrome`;
  const exe = `${d}/${readdirSync(d).sort().pop()}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
  browser = await puppeteer.launch({ executablePath: exe, headless: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 1366, height: 1000 });
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|404|api\/(alarm|events)/i.test(m.text())) errs.push(m.text()); });
  await page.exposeFunction("__eth", async (method, params = []) => {
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [userW.address];
    if (method === "eth_chainId") return "0x1237";
    if (method === "wallet_switchEthereumChain") return null;
    if (method === "eth_sendTransaction") { const t = params[0]; return (await user.sendTransaction({ to: t.to, data: t.data, value: t.value ? BigInt(t.value) : 0n })).hash; }
    return provider.send(method, params);
  });
  await page.evaluateOnNewDocument(() => { window.ethereum = { isMetaMask: true, request: ({ method, params }) => window.__eth(method, params), on() {} }; });
  await page.goto(`${NODE}/vault.html?contract=${addr}`, { waitUntil: "networkidle2" });

  // ---- create: words, then three of them typed back
  await page.waitForSelector("#mk");
  await page.click("#mk");
  await page.waitForSelector(".words24");
  const words = await page.$$eval(".words24 span", (s) => s.map((x) => x.lastChild.textContent.trim()));
  ok(words.length === 24, "24 words shown");
  if (shots) await page.screenshot({ path: `${shots}/vault-words.png`, fullPage: true });
  await page.click("#next");
  ok((await page.$eval("#msg", (e) => e.textContent)).includes("Confirm"), "cannot go on without ticking that the words are written down");
  await page.click("#ok1");
  await page.click("#next");
  await page.waitForSelector(".vt-confirm");
  for (const f of await page.$$(".vt-confirm .field")) {
    const n = Number((await f.$eval("label", (l) => l.textContent)).replace(/\D/g, ""));
    await (await f.$("input")).type(words[n - 1]);
  }
  await page.click("#go");
  await page.waitForSelector("#tabs");
  const vault = V.deriveVault(V.wordsToSecret(words.join(" ")), { chainId: 4663, contract: addr });
  await page.waitForFunction(() => /not on chain yet/.test(document.querySelector("#info")?.textContent || ""), { timeout: 30_000 });
  ok(true, "vault shown, not on chain yet");

  // ---- deposit 1 ETH: connects the wallet, opens the vault
  await page.type("#amt", "1");
  await page.click("#go");
  await waitMsg(page, /^Deposited/);
  let m = await msg(page);
  ok(!m.err && (await c.balanceOf(vault.vaultId, ethers.ZeroAddress)) === ethers.parseEther("1"), "deposit: " + m.t.slice(0, 80));
  if (shots) await page.screenshot({ path: `${shots}/vault-deposited.png`, fullPage: true });

  // ---- withdraw 0.4 ETH to a fresh address, signed in the tab, sent by the connected wallet
  const dest = ethers.Wallet.createRandom().address;
  await page.$eval('#tabs button[data-t="withdraw"]', (b) => b.click());
  await page.waitForSelector("#to");
  await page.type("#amt", "0.4");
  await page.$eval("#to", (e) => (e.value = ""));
  await page.type("#to", dest);
  await page.click("#go");
  await waitMsg(page, /^Done in/);
  m = await msg(page);
  ok(!m.err && (await provider.getBalance(dest)) === ethers.parseEther("0.4"), "withdraw: " + m.t.slice(0, 90));

  // ---- a key change signed only, then sent by another account
  await page.$eval('#tabs button[data-t="rotate"]', (b) => b.click());
  await page.waitForSelector("#only");
  await page.click("#only");
  await page.waitForSelector("textarea.vt-data");
  const data = await page.$eval("textarea.vt-data", (e) => e.value);
  ok(data.length === 2 + 2 * V.WITHDRAW_CALLDATA_BYTES, `signed only: ${V.WITHDRAW_CALLDATA_BYTES} bytes of calldata for any account to send`);
  await page.click("#back");
  await page.waitForSelector("#pend .vt-pending");
  ok(await page.$eval("#go", (b) => b.disabled), "while it has not landed, the page refuses to sign anything else with that key");
  await (await relayer.sendTransaction({ to: addr, data })).wait();
  ok((await c.vaults(vault.vaultId))[1] === 2n, "another account sent it: the vault is on key #2");
  await page.click("#rf");
  await page.waitForFunction(() => !document.querySelector("#pend .vt-pending") && /Key in use#2/.test(document.querySelector("#info")?.textContent || ""), { timeout: 30_000 });
  ok(true, "after it landed the page clears it and shows key #2");

  // ---- forget the words, open again from them
  await page.click("#lock");
  await page.waitForSelector("#rs");
  await page.click("#rs");
  await page.type("#words", words.join(" "));
  await page.click("#go");
  await page.waitForFunction((id) => document.querySelector("#cpid") && /Key in use#2/.test(document.querySelector("#info")?.textContent || ""), { timeout: 30_000 }, vault.vaultId);
  const bal = await page.$eval("#bals", (e) => e.textContent);
  ok(/ETH0\.6/.test(bal.replace(/\s/g, "")), `opened again from the 24 words: key #2, 0.6 ETH in the vault`);
  if (shots) await page.screenshot({ path: `${shots}/vault-reopened.png`, fullPage: true });
  ok(!errs.length, errs.length ? "page errors: " + errs.join(" | ") : "no page errors");
} catch (e) {
  failed++;
  console.log("✗", e.stack || e.message);
} finally {
  await browser?.close().catch(() => {});
  anvil?.kill();
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
}
