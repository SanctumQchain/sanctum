// Stickers on the hero bolt. Point at the chrome S and the next sticker shows on its surface; click and it sticks
// there (a decal that wraps over the bevels and turns with the S), lightning strikes it, the S rocks back and the
// liquid metal under it rings. Click beside the S and a bolt jumps from it to the pointer. Decoration only.
import { S_PATH } from "/js/smark.js";

const MAX = 16;          // stickers kept; the oldest peels off past this
const SIZE = 11.5;       // sticker side, in the units of the S path (the S is 40 tall)

// ---------- the sticker sheet: official logos (tools/sticker-sheet.mjs) and quantum marks drawn here ----------
// Coins the vault takes and the chains it lives on (logos as their owners publish them), then SANCTUM's own marks.
const ORDER = ["btc", "rh", "sanc", "eth", "qday", "usdg", "sealed", "arb", "mlkem", "qubit"];
const LOGO = { btc: 1, eth: 1, usdg: 1, arb: 1, rh: 1 };

function rrect(p, x, y, w, h, r) { p.moveTo(x + r, y); p.arcTo(x + w, y, x + w, y + h, r); p.arcTo(x + w, y + h, x, y + h, r); p.arcTo(x, y + h, x, y, r); p.arcTo(x, y, x + w, y, r); p.closePath(); }
function poly(p, pts, r) {
  // a closed polygon with rounded corners
  const n = pts.length, mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const m0 = mid(pts[n - 1], pts[0]);
  p.moveTo(m0[0], m0[1]);
  for (let i = 0; i < n; i++) { const c = pts[i], nx = pts[(i + 1) % n], m = mid(c, nx); p.arcTo(c[0], c[1], m[0], m[1], r); }
  p.closePath();
}
function chromeFill(g, y0, y1) {
  const c = g.createLinearGradient(0, y0, 0, y1);
  c.addColorStop(0, "#ffffff"); c.addColorStop(0.42, "#c3c7cf"); c.addColorStop(0.5, "#8c929c"); c.addColorStop(0.62, "#eef0f3"); c.addColorStop(1, "#a9aeb7");
  return c;
}
const TRI = [[256, 58], [474, 432], [38, 432]];
function shape(kind) {
  const p = new Path2D();
  if (kind === "sealed" || kind === "qubit") p.arc(256, 256, kind === "sealed" ? 206 : 200, 0, Math.PI * 2);
  else if (kind === "sanc") rrect(p, 76, 76, 360, 360, 92);
  else if (kind === "qday") poly(p, TRI, 46);
  else {
    // mlkem: a shield
    p.moveTo(140, 84); p.lineTo(372, 84); p.quadraticCurveTo(410, 84, 410, 122); p.lineTo(410, 272);
    p.bezierCurveTo(410, 362, 330, 420, 256, 452); p.bezierCurveTo(182, 420, 102, 362, 102, 272);
    p.lineTo(102, 122); p.quadraticCurveTo(102, 84, 140, 84); p.closePath();
  }
  return p;
}
// a ket |0> with a drawn angle bracket (the font has no ⟩)
function ket(g, x, y, d, size) {
  g.font = `500 ${size}px 'Geist Mono', monospace`; g.textAlign = "left"; g.textBaseline = "middle";
  const t = "|" + d, w = g.measureText(t).width, x0 = x - (w + size * 0.42) / 2;
  g.fillText(t, x0, y);
  g.lineWidth = size * 0.09; g.lineCap = "round"; g.lineJoin = "round";
  g.beginPath(); g.moveTo(x0 + w + size * 0.08, y - size * 0.42); g.lineTo(x0 + w + size * 0.36, y); g.lineTo(x0 + w + size * 0.08, y + size * 0.42); g.stroke();
}
function paint(g, kind) {
  const P = shape(kind);
  // the die-cut white edge and a soft shadow under it
  g.save();
  g.shadowColor = "rgba(0,0,0,.42)"; g.shadowBlur = 16; g.shadowOffsetY = 5;
  g.lineJoin = "round"; g.lineWidth = 36; g.strokeStyle = g.fillStyle = "#fbfbfc";
  g.fill(P); g.stroke(P);
  g.restore();
  g.save(); g.clip(P);
  if (kind === "sanc") {
    const r = g.createRadialGradient(256, 210, 10, 256, 256, 300);
    r.addColorStop(0, "#2a2d33"); r.addColorStop(1, "#050607");
    g.fillStyle = r; g.fillRect(0, 0, 512, 512);
    g.save(); g.translate(256, 230); g.scale(5.3, 5.3); g.translate(-32, -32);
    const s = new Path2D(S_PATH);
    g.lineJoin = "round"; g.lineWidth = 2.2; g.strokeStyle = "#000"; g.stroke(s);
    const c = g.createLinearGradient(0, 12, 0, 52);
    c.addColorStop(0, "#ffffff"); c.addColorStop(0.45, "#b9bec7"); c.addColorStop(0.55, "#7d838d"); c.addColorStop(1, "#f1f3f6");
    g.fillStyle = c; g.fill(s);
    g.restore();
    g.fillStyle = "#d9dce1"; g.font = "500 40px 'Geist Mono', monospace"; g.textAlign = "center"; g.textBaseline = "alphabetic";
    g.fillText("$SANCQ1", 256, 404);
  } else if (kind === "sealed") {
    g.fillStyle = "#0b0c0e"; g.fillRect(0, 0, 512, 512);
    g.strokeStyle = "#9da2ab"; g.lineWidth = 3;
    for (const R of [188, 128]) { g.beginPath(); g.arc(256, 256, R, 0, Math.PI * 2); g.stroke(); }
    // text around the ring
    const txt = "SEALED AFTER Q-DAY  ·  ML-KEM-768  ·  ";
    g.fillStyle = "#e4e6ea"; g.font = "500 27px 'Geist Mono', monospace"; g.textAlign = "center"; g.textBaseline = "middle";
    const step = (Math.PI * 2) / txt.length;
    for (let i = 0; i < txt.length; i++) {
      g.save(); g.translate(256, 256); g.rotate(-Math.PI / 2 + i * step + step / 2); g.translate(0, -158); g.fillText(txt[i], 0, 0); g.restore();
    }
    // a padlock, drawn
    g.lineWidth = 15; g.strokeStyle = chromeFill(g, 190, 250); g.lineCap = "round";
    g.beginPath(); g.moveTo(222, 258); g.lineTo(222, 228); g.arc(256, 228, 34, Math.PI, 0); g.lineTo(290, 258); g.stroke();
    g.fillStyle = chromeFill(g, 250, 330); const b = new Path2D(); rrect(b, 196, 250, 120, 86, 16); g.fill(b);
    g.fillStyle = "#0b0c0e"; g.beginPath(); g.arc(256, 284, 11, 0, Math.PI * 2); g.fill(); g.fillRect(251, 288, 10, 24);
  } else if (kind === "qubit") {
    // a Bloch sphere: the picture of one qubit
    const r = g.createRadialGradient(220, 190, 10, 256, 256, 230);
    r.addColorStop(0, "#1d2638"); r.addColorStop(1, "#06080c");
    g.fillStyle = r; g.fillRect(0, 0, 512, 512);
    const cx = 256, cy = 262, R = 124;
    const glow = g.createRadialGradient(cx - 40, cy - 50, 10, cx, cy, R);
    glow.addColorStop(0, "rgba(150,190,255,.22)"); glow.addColorStop(1, "rgba(150,190,255,.03)");
    g.fillStyle = glow; g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
    g.strokeStyle = "#7f8aa0"; g.lineWidth = 3; g.setLineDash([7, 9]);
    g.beginPath(); g.ellipse(cx, cy, R, 36, 0, Math.PI, Math.PI * 2); g.stroke();          // back of the equator
    g.beginPath(); g.moveTo(cx, cy - R - 14); g.lineTo(cx, cy + R + 14); g.stroke();       // the z axis
    g.setLineDash([]);
    g.strokeStyle = "#d5dbe6"; g.lineWidth = 5;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
    g.lineWidth = 4; g.beginPath(); g.ellipse(cx, cy, R, 36, 0, 0, Math.PI); g.stroke();    // front of the equator
    // the state: an arrow from the centre to the surface
    const tx = cx + 78, ty = cy - 84, ang = Math.atan2(ty - cy, tx - cx);
    g.save(); g.shadowColor = "rgba(120,180,255,.95)"; g.shadowBlur = 16;
    g.strokeStyle = "#a9d4ff"; g.fillStyle = "#a9d4ff"; g.lineWidth = 7; g.lineCap = "round";
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(tx - Math.cos(ang) * 16, ty - Math.sin(ang) * 16); g.stroke();
    g.beginPath(); g.moveTo(tx, ty); g.lineTo(tx - Math.cos(ang - 0.42) * 30, ty - Math.sin(ang - 0.42) * 30); g.lineTo(tx - Math.cos(ang + 0.42) * 30, ty - Math.sin(ang + 0.42) * 30); g.closePath(); g.fill();
    g.beginPath(); g.arc(cx, cy, 7, 0, Math.PI * 2); g.fill();
    g.restore();
    g.fillStyle = g.strokeStyle = "#e4e6ea";
    ket(g, cx, 96, "0", 32); ket(g, cx, 428, "1", 32);
  } else if (kind === "qday") {
    // a hazard sign
    g.fillStyle = "#ffc531"; g.fillRect(0, 0, 512, 512);
    const inner = new Path2D(); poly(inner, [[256, 104], [432, 406], [80, 406]], 26);
    g.strokeStyle = "#111214"; g.lineWidth = 16; g.lineJoin = "round"; g.stroke(inner);
    g.fillStyle = "#111214"; g.textAlign = "center"; g.textBaseline = "alphabetic";
    g.font = "800 128px Outfit, sans-serif"; g.fillText("!", 256, 296);
    g.font = "700 70px Outfit, sans-serif"; g.fillText("Q-DAY", 256, 382);
  } else {
    // mlkem: the lattice key in a shield
    const r = g.createLinearGradient(0, 84, 0, 452);
    r.addColorStop(0, "#1a1d23"); r.addColorStop(1, "#050607");
    g.fillStyle = r; g.fillRect(0, 0, 512, 512);
    g.fillStyle = "rgba(255,255,255,.09)";
    for (let y = 100; y < 452; y += 24) for (let x = 110 + ((y / 24) % 2) * 12; x < 410; x += 24) { g.beginPath(); g.arc(x, y, 2.4, 0, Math.PI * 2); g.fill(); }
    g.save(); g.translate(256, 268); g.scale(0.88, 0.88); g.translate(-256, -268);
    g.strokeStyle = "rgba(220,225,232,.55)"; g.lineWidth = 3; g.stroke(shape("mlkem")); g.restore();
    g.textAlign = "center"; g.textBaseline = "alphabetic";
    g.fillStyle = chromeFill(g, 170, 240); g.font = "700 62px Outfit, sans-serif"; g.fillText("ML-KEM", 256, 234);
    g.fillStyle = chromeFill(g, 250, 330); g.font = "600 96px Outfit, sans-serif"; g.fillText("768", 256, 328);
    g.fillStyle = "#9da2ab"; g.font = "500 21px 'Geist Mono', monospace"; g.fillText("NIST FIPS 203", 256, 372);
  }
  g.restore();
  // a thin line along the white edge
  g.save(); g.lineWidth = 2; g.strokeStyle = "rgba(0,0,0,.08)"; g.stroke(P); g.restore();
}

// ---------- lightning, drawn on its own canvas over the page ----------
function jag(x0, y0, x1, y1, rough, levels) {
  let pts = [[x0, y0], [x1, y1]];
  for (let l = 0; l < levels; l++) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i], dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
      const off = (Math.random() - 0.5) * rough * len;
      out.push([(ax + bx) / 2 - (dy / len) * off, (ay + by) / 2 + (dx / len) * off], pts[i]);
    }
    pts = out;
    rough *= 0.92;
  }
  return pts;
}
function strike(x0, y0, x1, y1, forks) {
  const main = jag(x0, y0, x1, y1, 0.5, 6), paths = [{ p: main, w: 1 }];
  for (let f = 0; f < forks; f++) {
    const i = Math.floor(main.length * (0.2 + Math.random() * 0.55)), [ax, ay] = main[i];
    const ang = Math.atan2(y1 - y0, x1 - x0) + (Math.random() < 0.5 ? -1 : 1) * (0.35 + Math.random() * 0.6);
    const L = Math.hypot(x1 - ax, y1 - ay) * (0.25 + Math.random() * 0.35);
    paths.push({ p: jag(ax, ay, ax + Math.cos(ang) * L, ay + Math.sin(ang) * L, 0.55, 4), w: 0.5 });
  }
  return paths;
}

export function stickers(THREE, { D, s1, sMesh, pool, hero, dockCv, home, reduced, ui }) {
  // ---------- textures ----------
  const blank = (() => { const c = document.createElement("canvas"); c.width = c.height = 2; const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; })();
  const tex = new Map();
  const fonts = Promise.race([
    Promise.all(["700 100px Outfit", "600 100px Outfit", "500 30px 'Geist Mono'"].map((f) => document.fonts.load(f))),
    new Promise((r) => setTimeout(r, 1800)),
  ]).catch(() => {});
  const load = (k) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = `/img/stickers/${k}.webp?v=2`; });
  const ready = Promise.all([fonts, ...ORDER.filter((k) => LOGO[k]).map(load)]).then(([, ...imgs]) => {
    const byName = Object.fromEntries(ORDER.filter((k) => LOGO[k]).map((k, i) => [k, imgs[i]]));
    for (const k of ORDER) {
      if (LOGO[k] && !byName[k]) continue;           // a logo that did not load is left out, not faked
      const c = document.createElement("canvas"); c.width = c.height = 512;
      const g = c.getContext("2d");
      if (LOGO[k]) g.drawImage(byName[k], 0, 0, 512, 512); else paint(g, k);
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
      tex.set(k, t);
    }
  });
  // one material recipe for every sticker so they share one shader: vinyl, a clear coat, a touch of foil
  const vinyl = (map, opacity = 1) => new THREE.MeshPhysicalMaterial({
    map, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    roughness: 0.55, metalness: 0, clearcoat: 0.35, clearcoatRoughness: 0.3, iridescence: 0.1, iridescenceIOR: 1.4, envMapIntensity: 0.6,
  });

  // ---------- picking the S ----------
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hits = [];
  function pick(cx, cy) {
    if (!home()) return null;
    const r = dockCv.getBoundingClientRect();
    if (!r.width || cx < r.left || cx > r.right || cy < r.top || cy > r.bottom) return null;
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, D.cam);
    hits.length = 0;
    ray.intersectObject(sMesh, false, hits);
    // only the faces and their bevels take a sticker; the side walls are too steep to show one
    const h = hits[0];
    return h && Math.abs(h.face.normal.z) > 0.3 ? h : null;
  }
  // a decal at a hit point, built in world space then moved into the S's own space so it turns with it
  const up = new THREE.Vector3(0, 1, 0), mLook = new THREE.Matrix4(), qLook = new THREE.Quaternion(), qRoll = new THREE.Quaternion(), zAx = new THREE.Vector3(0, 0, 1), eu = new THREE.Euler(), inv = new THREE.Matrix4(), nW = new THREE.Vector3(), tgt = new THREE.Vector3();
  function decal(hit, roll, k) {
    sMesh.updateWorldMatrix(true, false);
    // pressed on straight from the face it landed on, so it lies flat and folds over the bevel like vinyl
    nW.set(0, 0, Math.sign(hit.face.normal.z) || 1).transformDirection(sMesh.matrixWorld);
    mLook.lookAt(tgt.copy(hit.point).add(nW), hit.point, up);
    qLook.setFromRotationMatrix(mLook).multiply(qRoll.setFromAxisAngle(zAx, roll));
    eu.setFromQuaternion(qLook);
    const ws = sMesh.matrixWorld.getMaxScaleOnAxis(), side = SIZE * ws * k;
    const geo = new THREE.DecalGeometry(sMesh, hit.point, eu, new THREE.Vector3(side, side, side * 0.31));
    geo.applyMatrix4(inv.copy(sMesh.matrixWorld).invert());
    const local = sMesh.worldToLocal(hit.point.clone());
    geo.translate(-local.x, -local.y, -local.z);
    return { geo, local };
  }

  // the ghost: the next sticker, half-clear, wherever the pointer is on the S. It starts with a stand-in
  // triangle so its shader compiles with the rest of the hero, not on the first hover
  const ghostMat = vinyl(blank, 0);
  const ghost = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0.01, 0, 0), new THREE.Vector3(0, 0.01, 0)]), ghostMat);
  ghost.renderOrder = 9.5;
  sMesh.add(ghost);
  let next = 0, ghostRoll = 0, pend = null, overS = false, touch = false, ghostHold = 0, order = 0;
  const kindAt = (i) => { const ks = ORDER.filter((k) => tex.has(k)); return ks[i % ks.length]; };
  const nextRoll = () => (ghostRoll = (Math.random() - 0.5) * 0.7);
  nextRoll();
  function showGhost(hit) {
    if (!hit || touch || !tex.size) { ghostMat.opacity = 0; hero.style.cursor = ""; return; }
    const { geo, local } = decal(hit, ghostRoll, 1);
    ghost.geometry.dispose();
    ghost.geometry = geo;
    ghost.position.copy(local);
    ghostMat.map = tex.get(kindAt(next));
    ghostMat.opacity = 1;
    hero.style.cursor = "pointer";
  }

  // ---------- stuck stickers ----------
  const stuck = [];
  function stick(hit) {
    const k = 0.9 + Math.random() * 0.28;
    const { geo, local } = decal(hit, ghostRoll, k);
    const m = new THREE.Mesh(geo, vinyl(tex.get(kindAt(next)), 0));
    m.position.copy(local);
    // newer on top, all under the hero vignette (renderOrder 10)
    m.renderOrder = 1 + ((order++ % 800) / 800) * 8;
    sMesh.add(m);
    stuck.push({ m, t: 0, out: false, pt: 0 });
    next++; nextRoll();
    while (live() > MAX) { const s = stuck.find((x) => !x.out); s.out = true; s.pt = 0; }
    showCount();
  }
  function peelAll() { let i = 0; for (const s of stuck) if (!s.out) { s.out = true; s.pt = -0.04 * i++; } showCount(); }

  // ---------- the hint / count chip ----------
  const live = () => stuck.filter((s) => !s.out).length;
  function showCount() {
    if (!ui) return;
    const n = live();
    ui.hint.textContent = n ? `${n} stuck on the bolt` : (matchMedia("(hover: none)").matches ? "Tap the bolt to stick one on" : "Click the bolt to stick one on");
    ui.peel.hidden = !n;
  }
  if (ui) { ui.peel.addEventListener("click", (e) => { e.stopPropagation(); peelAll(); }); ready.then(() => { showCount(); ui.box.hidden = false; }); }

  // ---------- lightning ----------
  const zap = document.createElement("canvas");
  zap.className = "zap"; zap.setAttribute("aria-hidden", "true");
  document.body.append(zap);
  const zg = zap.getContext("2d");
  let zw = 0, zh = 0, zdpr = 1, zRaf = 0, lastFlash = -1e9;
  const fx = [];
  function zfit() { zdpr = Math.min(2, devicePixelRatio || 1); zw = innerWidth; zh = innerHeight; zap.width = Math.round(zw * zdpr); zap.height = Math.round(zh * zdpr); }
  zfit(); addEventListener("resize", zfit);
  function draw(paths, a, scale) {
    for (const [w, col, blur, al] of [[9 * scale, "rgba(150,185,255,1)", 26, 0.22], [3.2 * scale, "rgba(214,228,255,1)", 10, 0.75], [1.3 * scale, "#ffffff", 0, 1]]) {
      zg.lineWidth = w; zg.strokeStyle = col; zg.shadowColor = "rgba(150,190,255,.95)"; zg.shadowBlur = blur;
      for (const { p, w: pw } of paths) {
        zg.globalAlpha = a * al * (pw < 1 ? 0.7 : 1);
        zg.lineWidth = w * (pw < 1 ? 0.6 : 1);
        zg.beginPath(); zg.moveTo(p[0][0], p[0][1]);
        for (let i = 1; i < p.length; i++) zg.lineTo(p[i][0], p[i][1]);
        zg.stroke();
      }
    }
    zg.shadowBlur = 0; zg.globalAlpha = 1;
  }
  // flicker of a real stroke: on, dim, on again (a fresh path), then gone
  const FLICK = [[0, 1], [0.06, 0.25], [0.1, 1], [0.17, 0.85], [0.24, 0.35], [0.32, 0]];
  const flickAt = (t) => { for (let i = FLICK.length - 1; i >= 0; i--) if (t >= FLICK[i][0]) { const n = FLICK[i + 1]; return n ? FLICK[i][1] + (n[1] - FLICK[i][1]) * ((t - FLICK[i][0]) / (n[0] - FLICK[i][0])) : FLICK[i][1]; } return 0; };
  function zframe(now) {
    zg.setTransform(zdpr, 0, 0, zdpr, 0, 0);
    zg.clearRect(0, 0, zw, zh);
    zg.globalCompositeOperation = "lighter"; zg.lineCap = "round"; zg.lineJoin = "round";
    for (let i = fx.length - 1; i >= 0; i--) {
      const e = fx[i], t = (now - e.t0) / 1000;
      if (t > e.life) { fx.splice(i, 1); continue; }
      if (e.flash && t < 0.16) { zg.fillStyle = `rgba(220,230,255,${0.1 * (1 - t / 0.16)})`; zg.fillRect(0, 0, zw, zh); }
      if (e.bolt) {
        if (!e.re && t > 0.1) { e.re = 1; e.paths = e.make(); }
        const a = reduced ? Math.max(0, 1 - t / 0.25) : flickAt(t);
        if (a > 0.01) draw(e.paths, a, e.scale);
        // the crackle over the S lasts a little longer than the stroke
        if (e.crack) { const ca = Math.max(0, 1 - t / 0.42) * (0.55 + 0.45 * Math.sin(t * 90)); if (ca > 0.02) { if ((t * 30 | 0) !== e.cf) { e.cf = t * 30 | 0; e.cp = e.crackMake(); } draw(e.cp, ca, 0.6); } }
      }
      if (e.sparks) {
        const dt = Math.min(0.05, t - (e.st || 0)); e.st = t;
        zg.lineWidth = 1.6; zg.strokeStyle = "#e9f0ff"; zg.shadowColor = "rgba(150,190,255,.9)"; zg.shadowBlur = 8;
        for (const s of e.sparks) {
          s.vy += 900 * dt; s.x += s.vx * dt; s.y += s.vy * dt;
          const a = Math.max(0, 1 - t / s.life); if (a <= 0) continue;
          zg.globalAlpha = a; zg.beginPath(); zg.moveTo(s.x, s.y); zg.lineTo(s.x - s.vx * 0.028, s.y - s.vy * 0.028); zg.stroke();
        }
        zg.globalAlpha = 1; zg.shadowBlur = 0;
      }
    }
    zg.globalCompositeOperation = "source-over";
    zRaf = fx.length ? requestAnimationFrame(zframe) : 0;
    if (!zRaf) zg.clearRect(0, 0, zw, zh);
  }
  function sparks(x, y, n) {
    return Array.from({ length: n }, () => { const a = Math.random() * Math.PI * 2, v = 140 + Math.random() * 360; return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120, life: 0.3 + Math.random() * 0.4 }; });
  }
  function bolt(x0, y0, x1, y1, { forks = 3, scale = 1, crack = false, flash = false } = {}) {
    const now = performance.now();
    const fl = flash && !reduced && now - lastFlash > 450;
    if (fl) lastFlash = now;
    const make = () => strike(x0, y0, x1, y1, forks);
    const crackMake = () => Array.from({ length: 4 }, () => { const a = Math.random() * Math.PI * 2, L = 30 + Math.random() * 70; return { p: jag(x1, y1, x1 + Math.cos(a) * L, y1 + Math.sin(a) * L, 0.6, 3), w: 0.5 }; });
    fx.push({ t0: now, life: 0.5, bolt: 1, paths: make(), make, scale, flash: fl, crack, crackMake, cf: -1 });
    if (!reduced) fx.push({ t0: now, life: 0.75, sparks: sparks(x1, y1, crack ? 18 : 10) });
    if (!zRaf) zRaf = requestAnimationFrame(zframe);
  }

  // ---------- the S answers: it lights up, rocks back, the pool rings ----------
  const kick = { glow: 0, pool: 0, wx: 0, wy: 0, vx: 0, vy: 0 };
  const mats = [].concat(sMesh.material);
  const center = new THREE.Vector3();
  function sScreen() {
    const r = dockCv.getBoundingClientRect();
    center.setFromMatrixPosition(s1.matrixWorld).project(D.cam);
    return [r.left + ((center.x + 1) / 2) * r.width, r.top + ((1 - center.y) / 2) * r.height, r];
  }
  function answer(cx, cy, strong) {
    const [sx, sy, r] = sScreen(), R = r.width * 0.3;
    kick.glow = Math.max(kick.glow, strong ? 1 : 0.55);
    kick.pool = Math.min(1.4, kick.pool + (strong ? 0.9 : 0.45));
    if (!reduced) {
      const dx = (cx - sx) / R, dy = (cy - sy) / R;
      kick.vy += 2.4 * Math.max(-1, Math.min(1, dx)) * (strong ? 1 : 0.4);
      kick.vx += -2.4 * Math.max(-1, Math.min(1, dy)) * (strong ? 1 : 0.4);
    }
    return [sx, sy, R];
  }

  // ---------- input ----------
  let px = 0, py = 0;
  const skip = (e) => e.target.closest?.("a, button, input, .hca, .stk, header");
  hero.addEventListener("pointermove", (e) => {
    touch = e.pointerType === "touch";
    if (skip(e)) { pend = null; overS = false; ghostMat.opacity = 0; hero.style.cursor = ""; return; }
    px = e.clientX; py = e.clientY; pend = true;
  }, { passive: true });
  hero.addEventListener("pointerleave", () => { pend = null; overS = false; ghostMat.opacity = 0; hero.style.cursor = ""; });
  hero.addEventListener("click", (e) => {
    if (skip(e) || !home() || !tex.size) return;
    const hit = pick(e.clientX, e.clientY);
    if (hit) {
      stick(hit);
      ghostMat.opacity = 0;
      answer(e.clientX, e.clientY, true);
      const x0 = e.clientX + (Math.random() - 0.5) * innerWidth * 0.35;
      bolt(x0, -12, e.clientX, e.clientY, { forks: 3, scale: 1, crack: true, flash: true });
      pend = true; // the ghost of the next sticker comes back after the strike
      ghostHold = performance.now() + 420;
    } else {
      // beside the S: a bolt jumps from its edge to the pointer
      const [sx, sy, R] = answer(e.clientX, e.clientY, false);
      const a = Math.atan2(e.clientY - sy, e.clientX - sx), d = Math.hypot(e.clientX - sx, e.clientY - sy);
      if (d < R * 0.6) return;
      bolt(sx + Math.cos(a) * R * 0.55, sy + Math.sin(a) * R * 0.55, e.clientX, e.clientY, { forks: 2, scale: 0.95 });
    }
  });

  // ---------- per frame, from the hero loop ----------
  function tick(dt, now) {
    // the ghost hovers a hair above the surface until it is pressed on
    if (ghostMat.opacity) ghost.scale.setScalar(1.06 + 0.014 * Math.sin(now * 0.006));
    if (pend && now > ghostHold) {
      pend = null;
      const hit = pick(px, py);
      overS = !!hit;
      showGhost(hit);
    }
    if (!home() && ghostMat.opacity) { ghostMat.opacity = 0; hero.style.cursor = ""; }
    // springs: the rock settles in about a second
    kick.vx += (-80 * kick.wx - 7 * kick.vx) * dt; kick.wx += kick.vx * dt;
    kick.vy += (-80 * kick.wy - 7 * kick.vy) * dt; kick.wy += kick.vy * dt;
    kick.glow *= Math.exp(-dt / 0.16);
    kick.pool *= Math.exp(-dt / 0.7);
    for (const m of mats) { m.emissive.setRGB(0.72, 0.82, 1); m.emissiveIntensity = kick.glow * 0.85; }
    for (let i = stuck.length - 1; i >= 0; i--) {
      const s = stuck[i], mat = s.m.material;
      if (!s.out) {
        // the slap: lands a little large and settles flat
        s.t += dt;
        const k = Math.min(1, s.t / 0.3), e = reduced ? 1 : 1 + 0.2 * Math.pow(1 - k, 3) * Math.cos(k * 7);
        s.m.scale.setScalar(e);
        mat.opacity = Math.min(1, s.t / 0.06);
      } else {
        s.pt += dt;
        if (s.pt < 0) continue;
        const k = Math.min(1, s.pt / 0.32);
        s.m.scale.setScalar(Math.max(0.001, 1 - k * k));
        mat.opacity = 1 - k;
        if (k >= 1) { sMesh.remove(s.m); s.m.geometry.dispose(); mat.dispose(); stuck.splice(i, 1); }
      }
    }
  }
  return { tick, kick, ready };
}
