// /ai in a real browser. The model is downloaded from the node's blocks, checked against the fingerprint and run in
// a worker; the story must be exactly the one Node writes with the same settings (two JavaScript engines, one
// answer), nothing may leave the tab while it is written, a receipt must check and a tampered one must not, Stop
// must stop, a corrupted piece or a wrong fingerprint must be refused, and phones must not scroll sideways.
//   node tools/ai-ui-test.mjs                                  starts its own node (port 9361, a fresh data folder) and
//                                                              waits until it has mined every piece of the model
//   BASE=http://127.0.0.1:9361 node tools/ai-ui-test.mjs       uses a node that already holds the model
//   SHOTS=/some/dir                                            also saves screenshots there
//   AI_TEST_DIR=/some/dir                                      where the started node keeps its data (default: the OS temp folder)
import puppeteer from "puppeteer-core";
import { spawn } from "node:child_process";
import { readFileSync, readdirSync, mkdirSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadModel } from "../lib/ai/model.mjs";
import { generate } from "../lib/ai/engine.mjs";
import { checkReceipt } from "../lib/ai/receipt.mjs";

const HERE = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const is = (ok, what, got = "") => { console.log(`${ok ? "✓" : "✗"} ${what}${ok ? "" : `  got: ${String(got).slice(0, 400)}`}`); if (!ok) bad++; };

// ---------- the node ----------
let node = null, BASE = process.env.BASE;
if (!BASE) {
  const port = +(process.env.AI_TEST_PORT || 9361);
  const dir = mkdtempSync(join(process.env.AI_TEST_DIR || tmpdir(), "sanctum-ai-ui-"));
  BASE = `http://127.0.0.1:${port}`;
  node = spawn(process.execPath, ["server.mjs"], {
    cwd: HERE, stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, NETWORK: "testnet", PORT: String(port), DATA_DIR: join(dir, "data"), FAUCET_SEED_FILE: join(dir, "faucet.seed"), MINER: "1", MINER_THREADS: process.env.MINER_THREADS || "4", MODEL_FILE: join(HERE, "models", "stories15m.sanm") },
  });
  process.on("exit", () => node?.kill());
  console.log(`node on ${BASE}, data in ${dir}; mining the model into blocks…`);
}
let info = null;
for (const t0 = Date.now(); ;) {
  info = await fetch(BASE + "/api/model").then((r) => r.json()).catch(() => null);
  if (info && info.stored === info.pieces) break;
  if (Date.now() - t0 > 15 * 60_000) { console.log("✗ the node did not hold every piece within 15 minutes", info); process.exit(1); }
  await sleep(3000);
}
console.log(`${info.name}: ${info.pieces} pieces in blocks ${info.firstHeight} to ${info.lastHeight}, fingerprint ${info.root.slice(0, 16)}…`);

// ---------- what Node writes with the same settings ----------
const model = loadModel(new Uint8Array(readFileSync(join(HERE, "models", "stories15m.sanm"))));
const OPTS = { prompt: "Lily found a tiny key in the garden. She", steps: 96, temperature: 0, topp: 0.9, seed: 1 };
const want = generate(model, OPTS);

// ---------- the browser ----------
const d = `${homedir()}/.cache/puppeteer/chrome`;
const exe = `${d}/${readdirSync(d).sort().pop()}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const browser = await puppeteer.launch({ executablePath: exe, headless: true });
async function open(path, w = 1440, h = 900, phone = false) {
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: h, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone });
  page.errs = []; page.reqs = [];
  page.on("pageerror", (e) => page.errs.push("JS " + e.message));
  page.on("console", (m) => { if (m.type() === "error") page.errs.push(m.text().slice(0, 200)); });
  page.on("request", (r) => page.reqs.push(r.url()));
  await page.goto(BASE + path, { waitUntil: "networkidle2", timeout: 30000 });
  return page;
}
const t = (page, sel) => page.$eval(sel, (e) => e.textContent.trim());
const click = (page, sel) => page.$eval(sel, (e) => e.click());
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const state = (page) => page.evaluate(() => ({ ready: __ai.st.ready, writing: __ai.st.writing, checking: __ai.st.checking }));
const canLoad = (page) => page.waitForFunction(() => !document.querySelector("#load").disabled, { timeout: 30000 });
const loaded = (page) => page.waitForFunction(() => __ai.st.ready, { timeout: 180000 });
async function settings(page, o) {
  await page.evaluate((o) => {
    const set = (id, v) => { const el = document.getElementById(id); el.value = String(v); el.dispatchEvent(new Event("input")); };
    set("prompt", o.prompt); set("steps", o.steps); set("temp", o.temperature); set("seed", o.seed);
  }, o);
}
async function write(page) {
  await click(page, "#write");
  await page.waitForFunction(() => !__ai.st.writing && !document.querySelector("#write").disabled, { timeout: 120000 });
  await sleep(300); // a late resource entry would still be counted
}
const reveal = (page) => page.evaluate(() => document.querySelectorAll(".rv").forEach((e) => e.classList.add("in")));
async function shot(page, name, full = false) {
  if (!SHOTS) return;
  await reveal(page);
  await sleep(250);
  if (!full) return page.screenshot({ path: join(SHOTS, name) });
  // the whole page in one viewport as tall as the page, at 1x: Chrome repeats tiles past 16,384 device pixels
  const vp = page.viewport(), y = await page.evaluate(() => scrollY);
  await page.evaluate(() => scrollTo(0, 0));
  await page.setViewport({ ...vp, deviceScaleFactor: 1, height: await page.evaluate(() => document.documentElement.scrollHeight) });
  await sleep(400);
  await page.screenshot({ path: join(SHOTS, name) });
  await page.setViewport(vp);
  await page.evaluate((y) => scrollTo(0, y), y);
}

// ---------- desktop: load from the chain, write, receipts, stop, offline ----------
{
  const p = await open("/ai"), tag = "/ai 1440";
  await canLoad(p);
  is((await t(p, "#m-pieces")) === `${info.pieces} / ${info.pieces}`, `${tag}: every piece is on chain`, await t(p, "#m-pieces"));
  is((await t(p, "#m-fp")).startsWith(info.root.slice(0, 10)), `${tag}: the fingerprint is shown`, await t(p, "#m-fp"));
  is(await p.$(`#m-blocks a[href="/block/${info.firstHeight}"]`) !== null, `${tag}: the blocks link to the explorer`);
  is(/Load stories15M from the chain \(17\.6 MB\)/.test(await t(p, "#load")), `${tag}: the load button says what it downloads`, await t(p, "#load"));
  is(await p.$eval("#write", (e) => e.disabled), `${tag}: nothing can be written before the model is checked`);
  await shot(p, "ai-desktop-before.png");

  await click(p, "#load");
  await loaded(p);
  const say = await t(p, "#m-say");
  is(/^Checked: all 269 pieces rebuild the fingerprint/.test(say), `${tag}: loaded and checked`, say);
  is((await p.$$("#lattice i.got")).length === info.pieces && (await t(p, "#m-count")) === `${info.pieces} / ${info.pieces} pieces checked`, `${tag}: every piece checked`, await t(p, "#m-count"));
  is(p.reqs.filter((u) => u.includes("/api/model/piece/")).length === info.pieces, `${tag}: one request per piece`);

  await settings(p, OPTS);
  let before = p.reqs.length;
  await write(p);
  const story = await p.$eval("#story-o", (e) => e.textContent);
  is(story === want.text, `${tag}: the browser writes exactly what Node writes (temperature 0, seed 1)`, `${JSON.stringify(story.slice(0, 120))} vs ${JSON.stringify(want.text.slice(0, 120))}`);
  is((await t(p, "#story-p")) === OPTS.prompt, `${tag}: the prompt leads the story`);
  is((await t(p, "#reqs")) === "0", `${tag}: requests while writing: 0`, await t(p, "#reqs"));
  is(p.reqs.length === before, `${tag}: the browser saw no request either`, p.reqs.slice(before).join(" "));
  const receipt = await p.evaluate(() => __ai.st.last);
  is(receipt && receipt.model === info.root, `${tag}: a receipt names the model's fingerprint`, JSON.stringify(receipt));
  const node1 = checkReceipt(model, info.root, receipt);
  is(node1.ok && node1.text === want.text, `${tag}: Node accepts the page's receipt`, JSON.stringify(node1).slice(0, 200));
  await shot(p, "ai-desktop-story.png");

  await click(p, "#rc-last");
  await click(p, "#rc-check");
  await p.waitForFunction(() => /yes|no/.test(document.querySelector("#rc-res").className), { timeout: 60000 });
  is((await p.$eval("#rc-res", (e) => e.className)).includes("yes") && (await p.$eval("#rc-res .st span", (e) => e.textContent)) === want.text, `${tag}: the receipt checks in the page`, await t(p, "#rc-res"));
  for (const [what, bent] of [["prompt", { ...receipt, prompt: receipt.prompt + " big" }], ["story", { ...receipt, out: tamper(receipt.out) }]]) {
    await p.$eval("#rc-in", (e, v) => { e.value = v; }, JSON.stringify(bent));
    await click(p, "#rc-check");
    await p.waitForFunction(() => /yes|no/.test(document.querySelector("#rc-res").className) && !__ai.st.checking, { timeout: 60000 });
    is((await p.$eval("#rc-res", (e) => e.className)).includes("no"), `${tag}: a receipt with a changed ${what} does not check`, await t(p, "#rc-res"));
  }
  await p.$eval("#rc-in", (e) => { e.value = "{not json"; });
  await click(p, "#rc-check");
  is(/That is not a receipt/.test(await t(p, "#rc-res")), `${tag}: nonsense is not a receipt`, await t(p, "#rc-res"));

  // Stop, part way through a long story
  await settings(p, { prompt: "The old robot liked to sit by the sea and", steps: 256, temperature: 0.8, seed: 7 });
  await click(p, "#write");
  await p.waitForFunction(() => document.querySelector("#story-o").textContent.length > 20, { timeout: 60000 });
  await click(p, "#stop");
  await p.waitForFunction(() => !__ai.st.writing, { timeout: 30000 });
  const words = (await p.$eval("#story-o", (e) => e.textContent)).length;
  const full = generate(model, { prompt: "The old robot liked to sit by the sea and", steps: 256, temperature: 0.8, topp: 0.9, seed: 7 }).text.length;
  is(await p.$eval("#story", (e) => e.classList.contains("stopped")) && words < full, `${tag}: Stop ends the story early (${words} of ${full} characters)`);
  is(/Stopped before the end/.test(await t(p, "#rc-out")), `${tag}: a stopped story gets no receipt`);

  // the network off: it still writes
  await p.setOfflineMode(true);
  await sleep(200);
  is((await t(p, "#netstate")) === "Network off · still writing", `${tag}: the page sees the network go`, await t(p, "#netstate"));
  await settings(p, OPTS);
  await write(p);
  is((await p.$eval("#story-o", (e) => e.textContent)) === want.text && (await t(p, "#reqs")) === "0", `${tag}: with the network off it writes the same story`);
  await p.setOfflineMode(false);
  await shot(p, "ai-desktop-full.png", true);
  is((await wide(p)) <= 0, `${tag}: no sideways scroll`);
  is(!p.errs.length, `${tag}: no errors`, p.errs.join(" | "));
  await p.close();
}

// ---------- the saved copy: no download, checked again ----------
{
  const p = await open("/ai"), tag = "/ai again";
  await canLoad(p);
  is(/Load the saved copy/.test(await t(p, "#load")), `${tag}: the saved copy is offered`, await t(p, "#load"));
  const before = p.reqs.length;
  await click(p, "#load");
  await loaded(p);
  is(/Loaded from the copy saved in this browser/.test(await t(p, "#m-say")), `${tag}: loaded from the saved copy`, await t(p, "#m-say"));
  is(!p.reqs.slice(before).some((u) => u.includes("/api/model/piece/")), `${tag}: no piece was downloaded`);
  is(!p.errs.length, `${tag}: no errors`, p.errs.join(" | "));
  await p.close();
}

// ---------- refusals ----------
async function refused(tag, intercept, expect, how = "#refetch") {
  const p = await open("/ai");
  await p.setRequestInterception(true);
  p.on("request", (r) => intercept(r) || r.continue());
  await p.reload({ waitUntil: "networkidle2" });
  if (how) { await p.waitForSelector(`${how}:not([hidden])`, { timeout: 30000 }); await click(p, how); }
  await p.waitForFunction(() => document.querySelector("#m-say").classList.contains("bad"), { timeout: 120000 });
  const say = await t(p, "#m-say");
  is(expect.test(say) && !(await state(p)).ready && (await p.$eval("#write", (e) => e.disabled)), `${tag}`, say);
  await p.close();
}
const corrupt = (keepLeaf) => (r) => {
  if (!r.url().includes("/api/model/piece/7?")) return false;
  fetch(r.url()).then(async (res) => {
    const b = Buffer.from(await res.arrayBuffer());
    b[100] ^= 1;
    const headers = { "content-type": "application/octet-stream" };
    if (keepLeaf) headers["x-piece-leaf"] = res.headers.get("x-piece-leaf");
    r.respond({ status: 200, headers, body: b });
  });
  return true;
};
await refused("refused: a piece that does not hash to its block's record", corrupt(true), /Refused: piece 7 does not hash to the leaf its block records/);
await refused("refused: a corrupted piece breaks the fingerprint", corrupt(false), /Refused\. The pieces add up to the fingerprint .* but the chain's rules say/);
await refused("refused: a node announcing another fingerprint", (r) => {
  if (!r.url().endsWith("/api/model")) return false;
  fetch(r.url()).then((res) => res.json()).then((j) => r.respond({ status: 200, contentType: "application/json", body: JSON.stringify(first(j, { root: "ab".repeat(32) })) }));
  return true;
}, /Nothing will be loaded/, null);

// ---------- a chain that does not hold every piece yet ----------
{
  const p = await open("/ai"), tag = "/ai, pieces missing";
  await p.setRequestInterception(true);
  p.on("request", (r) => {
    if (!r.url().endsWith("/api/model")) return r.continue();
    fetch(r.url()).then((res) => res.json()).then((j) => r.respond({ status: 200, contentType: "application/json", body: JSON.stringify(first(j, { stored: 100, lastHeight: j.firstHeight + 1 })) }));
  });
  await p.reload({ waitUntil: "networkidle2" });
  await p.waitForFunction(() => document.querySelector("#m-say").classList.contains("warn"), { timeout: 30000 });
  is(/^The chain holds 100 of 269 pieces of stories15M so far/.test(await t(p, "#m-say")) && (await p.$eval("#load", (e) => e.disabled)) && (await t(p, "#m-pieces")) === "100 / 269", `${tag}: says so and does not load`, await t(p, "#m-say"));
  is((await p.$$("#lattice i.on")).length === 100, `${tag}: the lattice shows what is on chain`);
  await p.close();
}

// ---------- phones ----------
for (const [w, h] of [[390, 844], [360, 780]]) {
  const p = await open("/ai", w, h, true), tag = `/ai ${w}`;
  await canLoad(p);
  await shot(p, `ai-${w}-top.png`);
  await click(p, "#load");
  await loaded(p);
  await settings(p, { ...OPTS, steps: 64 });
  await write(p);
  is((await t(p, "#reqs")) === "0" && (await p.$eval("#story-o", (e) => e.textContent)).length > 10, `${tag}: writes, nothing sent`);
  await p.$eval("#desk", (e) => scrollTo(0, e.getBoundingClientRect().top + scrollY - 96));
  await shot(p, `ai-${w}-desk.png`);
  await shot(p, `ai-${w}-full.png`, true);
  is((await wide(p)) <= 0, `${tag}: no sideways scroll`, await wide(p));
  // anything wider than the screen, unless a box that scrolls sideways on its own (the terminal) holds it
  const over = await p.evaluate(() => [...document.querySelectorAll("main *")].filter((e) => {
    if (e.getBoundingClientRect().right <= innerWidth + 1) return false;
    for (let a = e.parentElement; a && a !== document.body; a = a.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(a).overflowX) && a.getBoundingClientRect().right <= innerWidth + 1) return false;
    return true;
  }).map((e) => e.className || e.tagName).slice(0, 5));
  is(!over.length, `${tag}: nothing pokes out on the right`, over.join(", "));
  is(!p.errs.length, `${tag}: no errors`, p.errs.join(" | "));
  await p.close();
}

// ---------- the second model: picked, loaded from the chain, writes what Node writes ----------
const big = info.models?.[1];
if (!big) console.log("- this node carries one model; the picker is not tested");
else if (big.stored < big.pieces) console.log(`- ${big.name}: ${big.stored} of ${big.pieces} pieces on chain so far; run again once every piece is in a block (BASE=…)`);
else {
  const p = await open("/ai"), tag = `/ai ${big.name}`;
  await canLoad(p);
  is((await p.$$("#m-pick button")).length === info.models.length, `${tag}: one button per model`);
  await click(p, '#m-pick button[data-k="1"]');
  await p.waitForFunction((n) => document.querySelector("#m-name").textContent === n && !document.querySelector("#load").disabled, { timeout: 30000 }, big.name);
  const n = big.pieces.toLocaleString("en-US");
  is((await t(p, "#m-pieces")) === `${n} / ${n}` && (await p.$$("#lattice i")).length === big.pieces && (await p.$("#lattice.dense")) !== null, `${tag}: every piece is on chain, drawn small`, await t(p, "#m-pieces"));
  is((await t(p, "#m-fp")).startsWith(big.root.slice(0, 10)), `${tag}: its own fingerprint is shown`, await t(p, "#m-fp"));
  is(new RegExp(`Load ${big.name} from the chain \\(${(big.size / 1e6).toFixed(1)} MB\\)`).test(await t(p, "#load")), `${tag}: the load button names it and its size`, await t(p, "#load"));
  is(/large download/.test(await t(p, "#m-say")), `${tag}: it warns of the large download`, await t(p, "#m-say"));
  const t0 = Date.now();
  await click(p, "#load");
  await p.waitForFunction(() => __ai.st.ready, { timeout: 900000 });
  const say = await t(p, "#m-say");
  is(say.startsWith(`Checked: all ${n} pieces rebuild the fingerprint`), `${tag}: loaded and checked in ${((Date.now() - t0) / 1000).toFixed(0)} s`, say);
  const asked = p.reqs.filter((u) => u.includes("/api/model/piece/")).map((u) => +u.split("/api/model/piece/")[1].split("?")[0]);
  is(asked.length === big.pieces && Math.min(...asked) === big.base && Math.max(...asked) === big.base + big.pieces - 1, `${tag}: pieces ${big.base} to ${big.base + big.pieces - 1}, one request each`, `${asked.length} from ${Math.min(...asked)} to ${Math.max(...asked)}`);
  const m110 = loadModel(new Uint8Array(readFileSync(join(HERE, "models", `${big.name.toLowerCase()}.sanm`))));
  const o = { ...OPTS, steps: 40 };
  const want110 = generate(m110, o);
  await settings(p, o);
  const before = p.reqs.length;
  await write(p);
  const story = await p.$eval("#story-o", (e) => e.textContent);
  is(story === want110.text, `${tag}: the browser writes exactly what Node writes`, `${JSON.stringify(story.slice(0, 120))} vs ${JSON.stringify(want110.text.slice(0, 120))}`);
  is((await t(p, "#reqs")) === "0" && p.reqs.length === before, `${tag}: nothing sent while writing`, await t(p, "#reqs"));
  const r = await p.evaluate(() => __ai.st.last);
  is(r && r.model === big.root && checkReceipt(m110, big.root, r).ok, `${tag}: Node accepts its receipt`, JSON.stringify(r).slice(0, 200));
  await shot(p, `ai-desktop-${big.name}.png`);
  // back to the first model: the page forgets the big one and offers the small one again
  await click(p, '#m-pick button[data-k="0"]');
  await p.waitForFunction(() => document.querySelector("#m-name").textContent === "stories15M" && !document.querySelector("#load").disabled, { timeout: 30000 });
  is(!(await state(p)).ready && /stories15M/.test(await t(p, "#load")) && (await p.$eval("#write", (e) => e.disabled)), `${tag}: switching back asks to load the small model`, await t(p, "#load"));
  is((await wide(p)) <= 0 && !p.errs.length, `${tag}: no sideways scroll, no errors`, p.errs.join(" | "));
  await p.close();
  // a phone shows the picker without scrolling sideways
  const q = await open("/ai", 360, 780, true);
  await canLoad(q);
  await shot(q, "ai-360-pick.png");
  const pick = await q.$eval("#m-pick", (e) => { const r = e.getBoundingClientRect(); return { right: r.right, w: innerWidth, hidden: e.hidden }; });
  is(!pick.hidden && pick.right <= pick.w + 1 && (await wide(q)) <= 0 && !q.errs.length, `/ai 360: the picker fits`, JSON.stringify(pick));
  await q.close();
}

await browser.close();
node?.kill();
console.log(bad ? `${bad} failed` : "all passed");
process.exit(bad ? 1 : 0);

// the node's answer with the first model changed, at the top and in the list of models
function first(j, change) {
  return { ...j, ...change, models: j.models?.map((m, k) => (k ? m : { ...m, ...change })) };
}

function tamper(out) {
  if (typeof out === "string") return out.length ? out.slice(0, -1) + (out.at(-1) === "a" ? "b" : "a") : "x";
  if (Array.isArray(out)) return out.length ? [...out.slice(0, -1), (out.at(-1) + 1) % 32000] : [5];
  return "x";
}
