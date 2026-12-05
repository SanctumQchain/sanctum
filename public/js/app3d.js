// SANCTUM App in 3D: the chrome mark hovering over a liquid-metal horizon (the gate) and the mark alone, turning
// slowly inside the vault (overview). Same kit, studios and materials as the landing page. Each scene draws only
// while its canvas is in the page and the tab is visible, compiles its shaders before it shows, and stops itself
// when its canvas leaves the page.
import * as THREE from "/vendor/three.js";
import { kit } from "/js/smark.js";

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
let K = null;
export const ok = (() => { try { const c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); } catch { return false; } })();

function stage(canvas, fov, { aa = true, maxDpr = 1.75, env } = {}) {
  const r = new THREE.WebGLRenderer({ canvas, antialias: aa, alpha: true, powerPreference: "high-performance" });
  r.setPixelRatio(Math.min(maxDpr, devicePixelRatio));
  r.toneMapping = THREE.ACESFilmicToneMapping;
  r.toneMappingExposure = 1.12;
  K ||= kit(THREE);
  const scene = new THREE.Scene();
  scene.environment = (env || K.studio)(r);
  const cam = new THREE.PerspectiveCamera(fov, 1, 0.1, 100);
  const fit = () => { const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return; r.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); };
  const ro = new ResizeObserver(fit);
  ro.observe(canvas);
  fit();
  return { canvas, r, scene, cam, fit, ro };
}

// frame(t, dt) moves things; the loop renders. Returns stop().
function run(st, frame) {
  let raf = 0, alive = true, last = 0, vis = true;
  const t0 = performance.now();
  const io = new IntersectionObserver((e) => { vis = e[0].isIntersecting; wake(); });
  io.observe(st.canvas);
  const draw = (now) => {
    const t = (now - t0) / 1000, dt = Math.min(0.05, last ? t - last : 0);
    last = t;
    frame(t, dt);
    st.r.render(st.scene, st.cam);
  };
  const loop = (now) => {
    raf = 0;
    if (!alive) return;
    if (!st.canvas.isConnected) return stop();
    if (document.hidden || !vis) { last = 0; return; }
    draw(now);
    raf = requestAnimationFrame(loop);
  };
  const wake = () => { if (alive && !raf && !reduce && st.ready) raf = requestAnimationFrame(loop); };
  const onVis = () => wake();
  document.addEventListener("visibilitychange", onVis);
  function stop() {
    if (!alive) return;
    alive = false;
    cancelAnimationFrame(raf);
    io.disconnect(); st.ro.disconnect();
    document.removeEventListener("visibilitychange", onVis);
    st.r.dispose();
  }
  st.r.compileAsync(st.scene, st.cam).catch(() => {}).then(() => {
    if (!alive) return;
    st.ready = true;
    st.fit();
    draw(performance.now());
    st.canvas.classList.add("on");
    wake();
  });
  return stop;
}

// the gate: a horizon of liquid metal, the mark hovering where the ripples start, leaning toward the pointer
export function gateScene(canvas) {
  const st = stage(canvas, 34, { aa: false, maxDpr: 1.5 });
  const small = () => st.canvas.clientWidth < 760;
  st.cam.position.set(0, 1.2, 10);
  st.cam.lookAt(0, 1.4, -6);
  st.scene.fog = new THREE.Fog(0x040507, 14, 36);
  const sea = K.liquid(st.r, { w: 70, h: 50, segX: 300, segY: 220, k: 1.9, env: K.horizon(st.r) });
  sea.mat.envMapIntensity = 0.9;
  sea.mat.color.set(0xafb0b4);
  sea.mesh.rotation.x = -Math.PI / 2;
  sea.mesh.position.set(0, -0.6, -8);
  sea.sync();
  sea.u.uC.value.set(0, 0);
  st.scene.add(sea.mesh);
  const m = K.mark();
  st.scene.add(m);
  const mouse = { x: 0, y: 0 };
  const onMove = (e) => { mouse.x = e.clientX / innerWidth - 0.5; mouse.y = e.clientY / innerHeight - 0.5; };
  addEventListener("pointermove", onMove, { passive: true });
  let lx = 0, ly = 0;
  const stop = run(st, (t, dt) => {
    sea.u.uTime.value = t;
    const k = 1 - Math.exp(-(dt || 0.016) / 0.5);
    lx += (mouse.x - lx) * k; ly += (mouse.y - ly) * k;
    const s = small() ? 0.32 : 0.42;
    m.scale.setScalar(s);
    m.position.set(0, (small() ? 3.75 : 3.3) + Math.sin(t * 0.8) * 0.1, -8);
    m.rotation.set(0.08 + ly * 0.25, Math.sin(t * 0.35) * 0.35 + lx * 0.6, 0);
  });
  return () => { removeEventListener("pointermove", onMove); stop(); };
}

// the vault: the mark alone in the studio, turning slowly, a soft sweep of light across it
export function vaultScene(canvas) {
  const st = stage(canvas, 26, { maxDpr: 2 });
  st.cam.position.set(0, 0, 13);
  const m = K.mark();
  st.scene.add(m);
  return run(st, (t) => {
    m.scale.setScalar(1.0);
    m.position.y = 0.3 + Math.sin(t * 0.9) * 0.12;
    m.rotation.set(0.1 + Math.sin(t * 0.5) * 0.05, -0.38 + Math.sin(t * 0.32) * 0.55, 0);
  });
}
