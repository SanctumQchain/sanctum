// Turns the official logos of the chains and coins SANCTUM touches into die-cut stickers for the hero bolt
// (public/img/stickers/<name>.webp, 512 px: the logo untouched, a white edge cut around its outline, a soft shadow).
// SRC=dir node tools/sticker-sheet.mjs   (dir holds btc.svg, eth.png, usdg.png, arb.svg, rh.svg)
// Sources, fetched as published by their owners:
//   btc.svg  Bitcoin logo, public domain        https://upload.wikimedia.org/wikipedia/commons/4/46/Bitcoin.svg
//   eth.png  Ethereum diamond, ethereum.org      https://ethereum.org/en/assets/ (eth-diamond-purple)
//   usdg.png USDG token logo, Global Dollar     https://424565.fs1.hubspotusercontent-na1.net/hubfs/424565/GDN-USDG-Token-512x512.png
//   arb.svg  Arbitrum logomark                   https://docs.arbitrum.io/img/logo.svg
//   rh.svg   Robinhood Chain feather icon, as the Robinhood Chain explorer shows it, in Robinhood green (#00C805)
//            https://raw.githubusercontent.com/blockscout/frontend-configs/main/configs/network-icons/robinhood-light.svg
// The logos stay their owners' trademarks; they mark the coins the vault takes and the chains it lives on.
import puppeteer from "puppeteer-core";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SRC = process.env.SRC;
if (!SRC) throw new Error("SRC=dir with the logo files");
const OUT = new URL("../public/img/stickers/", import.meta.url).pathname;
// name, file, box the logo fits in, backing disc (for a logo that is a glyph on its own), round (cut a logo that
// comes on a square white sheet to its circle), tint (the brand colour for a one-colour mark)
const SHEET = [
  ["btc", "btc.svg", 392],
  ["eth", "eth.png", 380],
  ["usdg", "usdg.png", 392, null, true],
  ["arb", "arb.svg", 392],
  ["rh", "rh.svg", 236, "#ffffff", false, "#00c805"],
];
const root = process.env.HOME + "/.cache/puppeteer/chrome";
const ver = readdirSync(root).sort().pop();
const app = readdirSync(`${root}/${ver}`).find((d) => d.startsWith("chrome-"));
const b = await puppeteer.launch({ executablePath: `${root}/${ver}/${app}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing` });
const p = await b.newPage();
for (const [name, file, box, disc, round, tint] of SHEET) {
  const buf = readFileSync(join(SRC, file));
  const url = `data:${file.endsWith(".svg") ? "image/svg+xml" : "image/png"};base64,${buf.toString("base64")}`;
  const webp = await p.evaluate(async (url, box, disc, round, tint) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const N = 512, c = Object.assign(document.createElement("canvas"), { width: N, height: N }), g = c.getContext("2d");
    // the art: the logo fitted into its box, on a disc when it is a bare glyph
    const art = Object.assign(document.createElement("canvas"), { width: N, height: N }), a = art.getContext("2d");
    const iw = img.naturalWidth || 512, ih = img.naturalHeight || 512, k = box / Math.max(iw, ih), w = iw * k, h = ih * k;
    if (disc) { a.fillStyle = disc; a.beginPath(); a.arc(N / 2, N / 2, 196, 0, Math.PI * 2); a.fill(); }
    if (round) { a.beginPath(); a.arc(N / 2, N / 2, box / 2 - 0.5, 0, Math.PI * 2); a.clip(); }
    if (tint) {
      // the mark's exact shape, filled with its brand colour
      const m = Object.assign(document.createElement("canvas"), { width: N, height: N }), mg = m.getContext("2d");
      mg.drawImage(img, (N - w) / 2, (N - h) / 2, w, h);
      mg.globalCompositeOperation = "source-in"; mg.fillStyle = tint; mg.fillRect(0, 0, N, N);
      a.drawImage(m, 0, 0);
    } else a.drawImage(img, (N - w) / 2, (N - h) / 2, w, h);
    // the white edge: the outline grown by 18 px all round
    const sil = Object.assign(document.createElement("canvas"), { width: N, height: N }), s = sil.getContext("2d");
    s.drawImage(art, 0, 0);
    s.globalCompositeOperation = "source-in"; s.fillStyle = "#fbfbfc"; s.fillRect(0, 0, N, N);
    const edge = Object.assign(document.createElement("canvas"), { width: N, height: N }), e = edge.getContext("2d");
    for (let r = 6; r <= 18; r += 6) for (let i = 0; i < 48; i++) { const t = (i / 48) * Math.PI * 2; e.drawImage(sil, Math.cos(t) * r, Math.sin(t) * r); }
    e.drawImage(sil, 0, 0);
    g.save(); g.shadowColor = "rgba(0,0,0,.42)"; g.shadowBlur = 16; g.shadowOffsetY = 5; g.drawImage(edge, 0, 0); g.restore();
    g.drawImage(art, 0, 0);
    return c.toDataURL("image/webp", 0.92);
  }, url, box, disc || null, !!round, tint || null);
  writeFileSync(join(OUT, name + ".webp"), Buffer.from(webp.split(",")[1], "base64"));
  console.log("wrote", name + ".webp");
}
await b.close();
