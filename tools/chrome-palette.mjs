// One-off palette move: every green / green-tinted colour in the site's own CSS, JS and HTML becomes a neutral,
// slightly cool grey of the same perceived lightness (bright accents a touch brighter, so they read as silver).
// Non-green hues (error pink, warning gold) are left alone. Run: node tools/chrome-palette.mjs [--dry]
import { readFileSync, writeFileSync, readdirSync } from "node:fs";

const DRY = process.argv.includes("--dry");
const files = [
  ...readdirSync("public/css").filter((f) => f.endsWith(".css")).map((f) => "public/css/" + f),
  ...["landing", "dash-art", "dash", "bridge", "lattice", "calm", "common", "explorer", "docs", "mine", "wallet", "verify", "smark"].map((f) => `public/js/${f}.js`),
  ...readdirSync("public").filter((f) => f.endsWith(".html")).map((f) => "public/" + f),
];

const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
const Lstar = (r, g, b) => { const Y = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); return Y > 0.008856 ? 116 * Math.cbrt(Y) - 16 : 903.3 * Y; };
const fromL = (L) => { const Y = L > 8 ? ((L + 16) / 116) ** 3 : L / 903.3; return Math.max(0, Math.min(1, Y)); };
function hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}
const greenish = (r, g, b) => { const [h, s] = hsl(r, g, b); return s > 0.04 && h >= 50 && h <= 185 && !(r === g && g === b); };
function chrome(r, g, b) {
  const [, s] = hsl(r, g, b);
  let L = Lstar(r, g, b);
  if (s > 0.45 && L > 40) L = Math.min(97, L + 9); // vivid green accents become bright silver
  const v = gam(fromL(L));
  const c = (x) => Math.max(0, Math.min(255, x));
  return [c(v - 1), c(v), c(v + (L > 30 ? 4 : 2))]; // a whisper of cool blue: chrome, not flat grey
}
const hex2 = (n) => n.toString(16).padStart(2, "0");

let total = 0;
for (const f of files) {
  let src;
  try { src = readFileSync(f, "utf8"); } catch { continue; }
  let n = 0;
  let out = src
    .replace(/#([0-9a-fA-F]{6})\b/g, (m, h) => {
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
      if (!greenish(r, g, b)) return m;
      n++; return "#" + chrome(r, g, b).map(hex2).join("");
    })
    .replace(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(,\s*[\d.]+\s*)?\)/g, (m, r, g, b, a) => {
      [r, g, b] = [+r, +g, +b];
      if (!greenish(r, g, b)) return m;
      n++; const [R, G, B] = chrome(r, g, b);
      return a ? `rgba(${R}, ${G}, ${B}${a.replace(/\s+/g, " ")})` : `rgb(${R}, ${G}, ${B})`;
    })
    .replace(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,/g, (m, r, g, b) => { // rgba(r,g,b, any alpha: ${...} or calc(...))
      [r, g, b] = [+r, +g, +b];
      if (!greenish(r, g, b)) return m;
      n++; const [R, G, B] = chrome(r, g, b);
      return `rgba(${R}, ${G}, ${B},`;
    })
    .replace(/vec3\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/g, (m, r, g, b) => { // colour constants in shaders
      const c = [r, g, b].map((x) => Math.round(+x * 255));
      if (c.some((x) => x > 255) || !greenish(...c)) return m;
      n++; return "vec3(" + chrome(...c).map((x) => (x / 255).toFixed(2)).join(", ") + ")";
    })
    .replace(/\b0x([0-9a-fA-F]{6})\b/g, (m, h) => {
      const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
      if (!greenish(r, g, b)) return m;
      n++; return "0x" + chrome(r, g, b).map(hex2).join("");
    });
  if (n) { total += n; console.log(String(n).padStart(4), f); if (!DRY) writeFileSync(f, out); }
}
console.log(total, "colours moved", DRY ? "(dry run)" : "");
