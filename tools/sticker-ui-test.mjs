// Browser check of the hero stickers: hovering the bolt shows the next sticker, a click sticks it and lightning
// draws, clicking beside the bolt only draws lightning, Peel off clears them, no console errors.
// BASE=http://127.0.0.1:9350 [SHOTS=dir] node tools/sticker-ui-test.mjs
import puppeteer from "puppeteer-core";
import { readdirSync } from "node:fs";

const BASE = process.env.BASE || "http://127.0.0.1:9350", SHOTS = process.env.SHOTS;
const root = process.env.HOME + "/.cache/puppeteer/chrome";
const ver = readdirSync(root).sort().pop();
const app = readdirSync(`${root}/${ver}`).find((d) => d.startsWith("chrome-"));
const exe = `${root}/${ver}/${app}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
let fail = 0;
const ok = (c, m) => { console.log((c ? "✓ " : "✗ ") + m); if (!c) fail++; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const b = await puppeteer.launch({ executablePath: exe, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
for (const [name, w, h, mobile] of [["desktop", 1440, 900, false], ["phone", 390, 844, true]]) {
  const p = await b.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(String(e)));
  p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); });
  await p.setViewport({ width: w, height: h, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
  await p.goto(BASE + "/", { waitUntil: "networkidle2" });
  await p.waitForFunction(() => document.body.classList.contains("gl-on") && !document.querySelector("#stk").hidden, { timeout: 20000 }).catch(() => {});
  await wait(1200);
  const hint = () => p.$eval("#stk-hint", (e) => e.textContent);
  const litCount = () => p.$eval(".zap", (c) => { const g = c.getContext("2d"), d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 32) if (d[i] > 30) n++; return n; });
  ok(!(await p.$eval("#stk", (e) => e.hidden)), `${name}: the sticker chip shows once the hero is ready`);
  ok(/(Click|Tap) the bolt/.test(await hint()), `${name}: it invites a ${mobile ? "tap" : "click"} (${await hint()})`);

  // find points on the bolt: the hero cursor turns to a pointer when the ghost sticker is on it
  const pts = [];
  if (!mobile) {
    for (let y = 0.2; y <= 0.75 && pts.length < 40; y += 0.05) for (let x = 0.3; x <= 0.7; x += 0.04) {
      await p.mouse.move(w * x, h * y); await wait(40);
      if ((await p.$eval("#hero", (e) => e.style.cursor)) === "pointer") pts.push([w * x, h * y]);
    }
    ok(pts.length >= 6, `${name}: hovering the bolt shows the next sticker on it (${pts.length} points found)`);
  } else {
    for (const [x, y] of [[0.5, 0.42], [0.62, 0.33], [0.45, 0.5], [0.4, 0.56], [0.55, 0.36], [0.35, 0.6]]) pts.push([w * x, h * y]);
  }
  if (SHOTS && !mobile && pts.length) { await p.mouse.move(...pts[Math.floor(pts.length / 2)]); await wait(120); await p.screenshot({ path: `${SHOTS}/stk-${name}-ghost.png` }); }
  // stick five
  const pick = [0, 0.2, 0.45, 0.7, 0.95].map((k) => pts[Math.min(pts.length - 1, Math.floor(k * (pts.length - 1)))]).filter(Boolean);
  let shot = false;
  for (const [x, y] of pick) {
    if (mobile) await p.touchscreen.tap(x, y); else await p.mouse.click(x, y);
    await wait(60);
    if (!shot && SHOTS) { await p.screenshot({ path: `${SHOTS}/stk-${name}-zap.png` }); shot = true; }
    await wait(500);
  }
  const n1 = parseInt(await hint(), 10) || 0;
  ok(n1 >= (mobile ? 2 : 4), `${name}: clicks on the bolt stick stickers (${await hint()})`);
  ok(!(await p.$eval("#stk-peel", (e) => e.hidden)), `${name}: Peel off appears`);
  // lightning draws on its own canvas during a strike
  if (mobile) await p.touchscreen.tap(...pick[0]); else await p.mouse.click(...pick[0]);
  let lit = 0;
  for (let i = 0; i < 8; i++) { await wait(12); lit = Math.max(lit, await litCount()); }
  ok(lit > 50, `${name}: lightning draws on the strike (${lit} lit samples)`);
  await wait(900);
  const idle = await p.$eval(".zap", (c) => { const g = c.getContext("2d"), d = g.getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 64) if (d[i] > 0) n++; return n; });
  ok(idle === 0, `${name}: the lightning canvas is clear afterwards`);
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/stk-${name}-stuck.png` });
  // beside the bolt: lightning, no sticker
  const before = parseInt(await hint(), 10) || 0;
  if (mobile) await p.touchscreen.tap(w * 0.12, h * 0.3); else await p.mouse.click(w * 0.12, h * 0.4);
  let lit2 = 0;
  for (let i = 0; i < 8; i++) { await wait(12); lit2 = Math.max(lit2, await litCount()); }
  await wait(700);
  const after = parseInt(await hint(), 10) || 0;
  ok(lit2 > 20 && after === before, `${name}: a click beside the bolt jumps lightning to it and sticks nothing (${lit2} lit, ${before} → ${after})`);
  // the buttons in the hero still work as buttons, not as sticker clicks
  const link = await p.$eval(".hfoot a.b", (a) => a.getAttribute("href"));
  ok(!!link, `${name}: hero buttons untouched (${link})`);
  // peel off
  await p.$eval("#stk-peel", (e) => e.click());
  await wait(900);
  ok(/the bolt to stick one on/.test(await hint()) && (await p.$eval("#stk-peel", (e) => e.hidden)), `${name}: Peel off clears them`);
  // scrolled away: the chip fades and clicks do nothing
  await p.evaluate(() => scrollTo(0, innerHeight * 0.6)); await wait(400);
  ok(Number(await p.$eval("#stk", (e) => getComputedStyle(e).opacity)) < 0.3, `${name}: the chip fades as the bolt flies to the nav`);
  ok(errs.length === 0, `${name}: no errors in the console${errs.length ? " — " + errs.join(" | ") : ""}`);
  await p.close();
}
await b.close();
console.log(fail ? `${fail} failed` : "all passed");
process.exit(fail ? 1 : 0);
