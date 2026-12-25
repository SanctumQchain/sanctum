// /ai: the model SANCTUM keeps in its blocks. The page downloads its pieces from the node, hashes every one, rebuilds
// the fingerprint and compares it with the fingerprint compiled into this page (the chain's rules) and with the one
// the node announces. Only an exact match is handed to a worker, which does all the writing. The meter counts every
// request this tab makes while a story is being written.
import { $, $$, api, num, short, esc, copy } from "/js/common.js";
import * as AI from "/vendor/sanctum-ai.js";

// ---------- the privacy meter ----------
// Requests are caught two ways: calls to fetch / XMLHttpRequest / sendBeacon / WebSocket / EventSource are counted as
// they are made, and the browser's own resource timeline (PerformanceObserver) adds anything else the page loads, an
// image or a font say. A request seen both ways counts once. The worker reports its own count the same way.
const meter = { on: false, t0: Infinity, t1: Infinity, page: 0, worker: 0, open: [], log: [] };
const abs = (u) => { try { return new URL(String(u), location.href).href; } catch { return String(u); } };
function noteCall(kind, url) {
  if (!meter.on) return;
  const u = abs(url);
  meter.page++; meter.open.push(u); meter.log.push(`${kind} ${u}`);
  paintMeter();
}
{
  const f = window.fetch;
  window.fetch = function (input, init) { noteCall("fetch", input instanceof Request ? input.url : input); return f.call(this, input, init); };
  const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) { this.__aiUrl = url; return XO.call(this, method, url, ...rest); };
  XMLHttpRequest.prototype.send = function (body) { noteCall("xhr", this.__aiUrl); return XS.call(this, body); };
  if (navigator.sendBeacon) { const B = navigator.sendBeacon.bind(navigator); navigator.sendBeacon = (url, data) => { noteCall("beacon", url); return B(url, data); }; }
  for (const name of ["WebSocket", "EventSource"]) {
    const C = window[name];
    if (C) window[name] = new Proxy(C, { construct(t, a, nt) { noteCall(name.toLowerCase(), a[0]); return Reflect.construct(t, a, nt); } });
  }
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        if (e.startTime < meter.t0 || e.startTime > meter.t1) continue;
        const k = meter.open.indexOf(e.name);
        if (k >= 0) { meter.open.splice(k, 1); continue; } // already counted when it was called
        meter.page++; meter.log.push(`${e.initiatorType} ${e.name}`);
        paintMeter();
      }
    }).observe({ type: "resource" });
  } catch {}
}
function paintMeter() {
  const n = meter.page + meter.worker;
  $("#reqs").textContent = num(n);
  $(".meter").classList.toggle("hit", n > 0);
  const s = $("#meter-s");
  if (meter.on) s.textContent = "Counting while the story is written…";
  else if (n === 0) s.textContent = "Nothing left this tab while it wrote: no fetch, XMLHttpRequest, beacon or socket, and no other resource, in the page or in the worker.";
  else s.textContent = `Requests while writing: ${meter.log.slice(0, 4).join(", ") || `${meter.worker} from the worker`}${meter.log.length > 4 ? ", …" : ""}`;
}
// both font subsets now, so a rare letter in a story cannot make the browser fetch one while it writes
for (const f of ["300 16px Outfit", "500 16px Outfit", "400 13px 'Geist Mono'"]) document.fonts?.load(f, "a\u0100").catch(() => {});

// ---------- state ----------
const st = { info: null, list: [], k: 0, expect: null, saved: null, ready: false, loading: false, writing: false, checking: false, id: 0, last: null, poll: 0 };
try { st.k = Math.max(0, Number(localStorage.getItem("sanctum.ai.model")) || 0); } catch {}
const mb = (b) => `${(b / 1e6).toFixed(1)} MB`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cap = (t) => String(t).charAt(0).toUpperCase() + String(t).slice(1);
const say = (text, cls = "", html = false) => { const el = $("#m-say"); el.className = `m-say ${cls}`; el[html ? "innerHTML" : "textContent"] = text; };
const dot = (cls) => { $("#m-dot").className = `ai-dot ${cls}`; };

// ---------- the model on the chain ----------
async function readChain() {
  clearTimeout(st.poll);
  if (st.loading || st.writing) { st.poll = setTimeout(readChain, 20000); return; }
  let info;
  try { info = await api("/api/model"); }
  catch (e) {
    dot("bad");
    $("#m-name").textContent = "No model here yet";
    say(e.status === 404 ? "This node does not serve the model. It may run older code; the public node at sanctumchain.network does." : "The node did not answer. Trying again in a moment.", "warn");
    st.poll = setTimeout(readChain, 20000);
    return;
  }
  // a node may carry several models (piece numbers run across them); the page shows the one picked, first by default
  st.list = info.models?.length ? info.models : [{ ...info, base: 0 }];
  if (st.k >= st.list.length) st.k = 0;
  const mi = (st.info = { network: info.network, ...st.list[st.k] });
  try { AI.useNetwork(info.network); } catch {}
  const rules = AI.PARAMS.models || (AI.PARAMS.model ? [AI.PARAMS.model] : []);
  st.expect = AI.PARAMS.network === info.network ? rules[st.k]?.root || null : null;
  paintPick();
  paintInfo();
  if (!st.expect) { check("rule", "bad", "none here"); return refuse(`This page does not carry a fingerprint for ${esc(mi.name || "this model")} on the network <code>${esc(info.network)}</code>, so it has nothing to check the model against. Nothing will be loaded.`); }
  if (mi.root !== st.expect) { check("node", "bad", "differs"); return refuse(`The node announces the fingerprint <code>${esc(short(mi.root, 10, 8))}</code>, but the chain's rules compiled into this page say <code>${esc(short(st.expect, 10, 8))}</code>. Nothing will be loaded.`); }
  if (mi.stored < mi.pieces) {
    dot("warn");
    say(`The chain holds ${num(mi.stored)} of ${num(mi.pieces)} pieces of ${esc(mi.name)} so far. Loading opens once every piece is in a block; this page checks again every 20 seconds.`, "warn");
    $("#load").disabled = true;
    st.poll = setTimeout(readChain, 20000);
    return;
  }
  dot("on");
  if (st.ready) return;
  st.saved = await idbGet(st.expect).catch(() => null);
  $("#load").disabled = false;
  $("#load-t").textContent = st.saved ? `Load the saved copy (${mb(mi.size)})` : `Load ${mi.name} from the chain (${mb(mi.size)})`;
  $("#refetch").hidden = !st.saved;
  say(st.saved
    ? "A copy checked on an earlier visit is saved in this browser. It is checked against the fingerprint again before it is used."
    : `Every piece is in a block. Loading downloads ${num(mi.pieces)} pieces from this node and checks them in this tab.${mi.size > 50e6 ? " It is a large download, and it writes more slowly than the small model." : ""}`);
}

// the model buttons: one per model the node carries, with its size
function paintPick() {
  const box = $("#m-pick");
  box.hidden = st.list.length < 2;
  if (box.hidden) return;
  box.innerHTML = st.list.map((m, k) => `<button type="button" data-k="${k}" class="${k === st.k ? "on" : ""}" aria-pressed="${k === st.k}"${st.loading || st.writing ? " disabled" : ""}><b>${esc(m.name)}</b>${mb(m.size)}</button>`).join("");
  $$("button", box).forEach((b) => (b.onclick = () => {
    const k = Number(b.dataset.k);
    if (k === st.k || st.loading || st.writing) return;
    st.k = k;
    try { localStorage.setItem("sanctum.ai.model", String(k)); } catch {}
    // the other model is not loaded yet: the writer forgets the one it held, and its last receipt goes with it
    st.ready = false; st.saved = null; st.last = null;
    worker?.terminate(); worker = null; waits.clear();
    $("#lattice").innerHTML = "";
    $("#story-t").hidden = true; $("#story-ph").hidden = false;
    $("#story-ph").textContent = "Load the model and press Write. The story appears here, written by this device.";
    $("#rc-out").innerHTML = `<p class="rc-empty">Write a story and its receipt appears here.</p>`;
    $("#rc-copy").disabled = true;
    checksReset();
    writerOn();
    readChain();
  }));
}

function paintInfo() {
  const i = st.info;
  $("#m-name").textContent = i.name || "The model";
  $("#m-net").textContent = i.network;
  $("#m-size").innerHTML = `${mb(i.size)}<span class="kv-x"> · ${num(i.size)} bytes</span>`;
  $("#m-fp").textContent = short(i.root, 10, 8);
  $("#m-fp").title = i.root;
  $("#m-fp-copy").hidden = false;
  const blk = (h) => `<a href="/block/${h}">${num(h)}</a>`;
  $("#m-blocks").innerHTML = i.firstHeight == null ? `<span class="warn">not in a block yet</span>`
    : i.firstHeight === i.lastHeight ? `block ${blk(i.firstHeight)}` : `blocks ${blk(i.firstHeight)} to ${blk(i.lastHeight)}`;
  $("#m-pieces").innerHTML = i.stored < i.pieces ? `<span class="warn">${num(i.stored)} / ${num(i.pieces)}</span>` : `${num(i.stored)} / ${num(i.pieces)}`;
  $("#h-fp").textContent = `fingerprint ${short(i.root, 10, 8)}`;
  $("#h-blocks").textContent = i.firstHeight == null ? "not in a block yet" : `${i.name || "model"} · blocks ${num(i.firstHeight)} to ${num(i.lastHeight)}`;
  const lat = $("#lattice");
  lat.classList.toggle("dense", i.pieces > 600);
  if (lat.children.length !== i.pieces) lat.innerHTML = "<i></i>".repeat(i.pieces);
  [...lat.children].forEach((c, k) => { if (!c.classList.contains("got")) c.classList.toggle("on", k < i.stored); });
  progress(st.ready ? i.pieces : 0);
}
function progress(n) {
  const k = st.info?.pieces || 0;
  $("#m-count").textContent = `${num(n)} / ${num(k)} pieces checked`;
  $("#m-bar").style.width = k ? `${(100 * n) / k}%` : "0";
  if (st.loading) check("hash", n < k ? "busy" : "ok", `${num(n)} / ${num(k)}`);
}
// the four checks under the lattice: waiting, busy, ok or bad
function check(k, state, text) {
  const li = $(`#m-checks [data-k="${k}"]`);
  li.className = state === "wait" ? "" : state;
  $("b", li).textContent = text;
}
const checksReset = () => { for (const k of ["hash", "rule", "node", "run"]) check(k, "wait", "waiting"); };
function refuse(html) {
  dot("bad");
  $("#load").disabled = true;
  $("#refetch").hidden = true;
  say(html, "bad", true);
}
const cell = (i, cls) => { const c = $("#lattice").children[i]; if (!c) return; c.classList.add(cls); if (cls === "got") { c.classList.add("hit"); setTimeout(() => c.classList.remove("hit"), 260); } };
const resetCells = () => [...$("#lattice").children].forEach((c, k) => { c.className = k < (st.info?.stored ?? 0) ? "on" : ""; });
const refused = (msg) => Object.assign(new Error(msg), { bad: true });

// Download every piece (six at a time), hash it as it lands and put it in place.
async function download() {
  const { pieces: K, size } = st.info, P = AI.PIECE_BYTES, base = st.info.base || 0;
  const file = new Uint8Array(size), leaves = new Array(K);
  let next = 0, done = 0, failed = false;
  const one = async (i) => {
    for (let attempt = 0; ; attempt++) {
      let r;
      // the fingerprint in the address keeps a browser cache from mixing pieces of two different models
      try { r = await fetch(`/api/model/piece/${base + i}?fp=${st.expect.slice(0, 16)}`); }
      catch (e) { if (attempt < 3) { await sleep(800 * (attempt + 1)); continue; } throw new Error(`piece ${i} could not be downloaded (${e.message})`); }
      if (!r.ok) { if (attempt < 3 && r.status >= 500) { await sleep(800 * (attempt + 1)); continue; } throw new Error(`the node answered ${r.status} for piece ${i}`); }
      const b = new Uint8Array(await r.arrayBuffer());
      const want = Math.min(P, size - i * P);
      if (b.length !== want) { cell(i, "bad"); throw refused(`piece ${i} has ${num(b.length)} bytes, not ${num(want)}`); }
      const leaf = AI.pieceLeaf(i, b);
      // the node also says which leaf its block records for this piece: a disagreement is caught here, piece by piece
      const said = r.headers.get("x-piece-leaf");
      if (said && said !== leaf) { cell(i, "bad"); throw refused(`piece ${i} does not hash to the leaf its block records`); }
      file.set(b, i * P);
      leaves[i] = leaf;
      return;
    }
  };
  await Promise.all(Array.from({ length: 6 }, async () => {
    try { while (next < K && !failed) { const i = next++; await one(i); done++; cell(i, "got"); progress(done); } }
    catch (e) { failed = true; throw e; }
  }));
  return { file, leaves };
}

// The saved copy is hashed again, piece by piece, before it is trusted.
async function rehash(file) {
  const K = AI.pieceCount(file.length), leaves = new Array(K);
  for (let i = 0; i < K; i++) {
    leaves[i] = AI.pieceLeaf(i, AI.pieceOf(file, i));
    cell(i, "got");
    if (i % 12 === 11) { progress(i + 1); await sleep(0); }
  }
  progress(K);
  return leaves;
}

async function load(fromChain) {
  if (st.loading || st.ready) return;
  st.loading = true;
  $("#load").disabled = true; $("#refetch").hidden = true;
  resetCells(); checksReset(); progress(0);
  dot("on");
  let file, leaves;
  const saved = !fromChain && st.saved;
  $('#m-checks [data-k="hash"] span').textContent = saved ? "Every piece of the saved copy hashed" : "Every piece downloaded and hashed";
  try {
    if (saved) {
      say("Hashing the saved copy, piece by piece…");
      file = (await idbGet(st.expect).catch(() => null))?.bytes;
      if (!file) throw new Error("the saved copy could not be read; download it from the chain instead");
      leaves = await rehash(file);
    } else {
      say(`Downloading ${num(st.info.pieces)} pieces from the node and hashing each one…`);
      ({ file, leaves } = await download());
    }
    const fp = AI.fingerprint(leaves);
    const okRule = fp === st.expect && file.length === st.info.size, okNode = fp === st.info.root;
    check("rule", okRule ? "ok" : "bad", okRule ? "matches" : "differs");
    check("node", okNode ? "ok" : "bad", okNode ? "matches" : "differs");
    if (!okRule || !okNode) {
      $$("#lattice i").forEach((c) => c.classList.add("bad"));
      const why = `The pieces add up to the fingerprint <code>${esc(short(fp, 10, 8))}</code>, but the chain's rules say <code>${esc(short(st.expect, 10, 8))}</code>.`;
      if (saved) {
        await idbDel(st.expect).catch(() => {});
        st.saved = null;
        dot("bad");
        $("#load").disabled = false;
        $("#load-t").textContent = `Load the model from the chain (${mb(st.info.size)})`;
        return say(`Refused the saved copy. ${why} It was deleted and nothing was run. Load the model from the chain instead.`, "bad", true);
      }
      return refuse(`Refused. ${why} Nothing was run.`);
    }
    say("The fingerprint matches the chain's rules. Starting the model in this tab…", "ok");
    check("run", "busy", "starting");
    if (!saved) await idbPut(st.expect, { root: fp, size: file.length, savedAt: Date.now(), bytes: file }).catch(() => {});
    const t = await toWorker(file, fp);
    check("run", "ok", `started in ${num(t.ms)} ms`);
    st.ready = true;
    $("#load").classList.remove("solid");
    $("#load").innerHTML = `<svg class="arr" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M3 8.5l3.2 3L13 4.5"/></svg><span id="load-t">Checked and loaded</span>`;
    say(`Checked: all ${num(leaves.length)} pieces rebuild the fingerprint in the chain's rules${saved ? "" : ", and the node's own figure matches"}. ${saved ? "Loaded from the copy saved in this browser." : "A copy is saved in this browser for next time."}`, "ok");
    writerOn();
    paintNet();
  } catch (e) {
    dot("bad");
    if ($('#m-checks [data-k="hash"]').className !== "ok") check("hash", "bad", e.bad ? "refused" : "stopped");
    else check("run", "bad", "failed");
    say(`${e.bad ? "Refused" : "Stopped"}: ${esc(e.message)}. Nothing was run.`, "bad", true);
    $("#load").disabled = !!e.bad;
    if (saved && !e.bad) { st.saved = null; $("#load-t").textContent = `Load the model from the chain (${mb(st.info.size)})`; }
    else if (!e.bad) $("#load-t").textContent = "Try loading again";
  } finally { st.loading = false; }
}

// ---------- the worker ----------
let worker = null;
const waits = new Map();
function getWorker() {
  if (worker) return worker;
  worker = new Worker("/js/ai-worker.js?v=1", { type: "module" });
  worker.onmessage = (e) => onWorker(e.data);
  worker.onerror = (e) => {
    e.preventDefault?.();
    const w = waits.get("load");
    if (w) { waits.delete("load"); w.rej(new Error("the writer could not start in this browser")); }
    if (st.writing) finish({ error: "the writer stopped unexpectedly" });
  };
  return worker;
}
function toWorker(file, root) {
  return new Promise((res, rej) => {
    waits.set("load", { res, rej });
    if (file.byteOffset || file.byteLength !== file.buffer.byteLength) file = file.slice();
    getWorker().postMessage({ type: "load", root, bytes: file.buffer }, [file.buffer]);
  });
}
function onWorker(m) {
  if (m.type === "ready") { const w = waits.get("load"); waits.delete("load"); w?.res(m); return; }
  if (m.type === "error") {
    if (m.where === "load") { const w = waits.get("load"); waits.delete("load"); w?.rej(new Error(m.message)); return; }
    if (m.where === "write" && m.id === st.id) return finish({ error: m.message });
    if (m.where === "check") return checked({ ok: false, reason: m.message });
    return;
  }
  if (m.id !== st.id && m.type !== "checked") return;
  if (m.type === "start") {
    st.promptTokens = m.promptTokens;
    $("#w-speed").textContent = `prompt ${num(m.promptTokens)} tokens`;
  } else if (m.type === "tokens") {
    meter.worker = m.net || 0; paintMeter();
    const out = $("#story-o"), box = $("#story");
    const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
    out.textContent += m.text;
    if (stick) box.scrollTop = box.scrollHeight;
    $("#w-speed").textContent = `prompt ${num(st.promptTokens)} · written ${num(m.n)} tokens`;
  } else if (m.type === "done") finish(m);
  else if (m.type === "checked") checked(m);
}

// ---------- writing ----------
const ui = { prompt: $("#prompt"), steps: $("#steps"), temp: $("#temp"), seed: $("#seed") };
function paintCtl() {
  $("#steps-v").textContent = ui.steps.value;
  $("#temp-v").textContent = Number(ui.temp.value).toFixed(2);
}
ui.steps.oninput = ui.temp.oninput = paintCtl;
paintCtl();
ui.seed.oninput = () => { ui.seed.value = ui.seed.value.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 10); };
$("#reseed").onclick = () => { ui.seed.value = String(1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 999999999)); };
$$("[data-start]").forEach((b) => (b.onclick = () => { ui.prompt.value = b.dataset.start; ui.prompt.focus(); }));

function seedOf() {
  const v = Number(ui.seed.value || "0");
  return Number.isSafeInteger(v) && v >= 0 && v <= 4294967295 ? v : 1;
}
function writerOn() {
  const busy = st.writing || st.checking;
  $("#write").disabled = !st.ready || busy;
  $("#stop").disabled = !st.writing;
  $("#rc-check").disabled = !st.ready || busy;
  $("#rc-last").disabled = !st.last;
  for (const el of [ui.prompt, ui.steps, ui.temp, ui.seed, $("#reseed"), ...$$("[data-start]")]) el.disabled = st.writing;
  $("#story").setAttribute("aria-busy", String(st.writing));
  const s = $("#w-state");
  s.className = `ai-pill ${st.writing ? "busy" : st.ready ? "on" : ""}`;
  s.textContent = st.writing ? "Writing in this tab" : st.checking ? "Checking a receipt" : st.ready ? "Ready · checked against the chain" : "Model not loaded";
  if (st.ready) $("#story-ph").textContent = "Press Write. The story appears here, written by this device.";
}

function write() {
  if (!st.ready || st.writing) return;
  const opts = { prompt: ui.prompt.value, steps: Number(ui.steps.value), temperature: Number(ui.temp.value), topp: 0.9, seed: seedOf() };
  ui.seed.value = String(opts.seed);
  st.id++; st.writing = true; st.opts = opts;
  // start counting before the message goes out
  meter.on = true; meter.t0 = performance.now(); meter.t1 = Infinity; meter.page = 0; meter.worker = 0; meter.open = []; meter.log = [];
  paintMeter();
  $("#story-ph").hidden = true;
  $("#story-t").hidden = false;
  $("#story").classList.remove("stopped");
  $("#story-p").textContent = opts.prompt;
  $("#story-o").textContent = "";
  $("#caret").hidden = false;
  $("#w-speed").textContent = "";
  writerOn();
  getWorker().postMessage({ type: "write", id: st.id, opts });
}
function finish(m) {
  meter.on = false; meter.t1 = performance.now();
  if (m.net != null) meter.worker = m.net;
  paintMeter();
  // anything the browser reports a little later, but started while writing, is still added by the observer
  st.writing = false;
  $("#caret").hidden = true;
  if (m.error) {
    const room = /prompt takes (\d+) positions/.exec(m.error);
    const why = room ? `the prompt alone takes ${room[1]} tokens. Set Length above ${room[1]} or shorten the prompt.` : m.error;
    $("#story-o").textContent += `${$("#story-o").textContent ? "\n\n" : ""}[Could not write: ${why}]`;
    $("#w-speed").textContent = "";
    return writerOn();
  }
  // the worker's text is the whole story; show it as written
  $("#story-o").textContent = m.text;
  if (m.stopped) $("#story").classList.add("stopped");
  const sec = m.ms / 1000, rate = m.n && sec > 0 ? m.n / sec : 0;
  $("#w-speed").textContent = `${num(m.n)} tokens in ${sec.toFixed(1)} s · ${rate.toFixed(0)} per second on this device`;
  if (m.receipt) showReceipt(m.receipt);
  else if (m.stopped) { $("#rc-out").innerHTML = `<p class="rc-empty">Stopped before the end, so this story has no receipt. Let a story finish to get one.</p>`; $("#rc-copy").disabled = true; }
  writerOn();
}
$("#write").onclick = write;
$("#stop").onclick = () => { if (st.writing) { getWorker().postMessage({ type: "stop", id: st.id }); $("#stop").disabled = true; } };
ui.prompt.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); write(); } };

// ---------- receipts ----------
function showReceipt(r) {
  st.last = r;
  const row = (k, v, cls = "", note = "") => `<div><dt>${k}</dt><dd class="${cls}">${v}${note ? `<small>${note}</small>` : ""}</dd></div>`;
  $("#rc-out").innerHTML = `<dl class="rc-kv">
    ${row("model", esc(r.model), "h", "the fingerprint of the model that wrote it")}
    ${row("prompt", esc(r.prompt) || "<i>(empty)</i>", "p")}
    ${row("settings", `<span class="rc-set"><span>steps <b>${num(r.steps)}</b></span><span>temperature <b>${esc(r.temperature)}</b></span><span>topp <b>${esc(r.topp)}</b></span><span>seed <b>${esc(r.seed)}</b></span></span>`)}
    ${row("out", esc(r.out), "h", "sha256 of the token ids the model wrote")}
  </dl><details class="rc-json"><summary>The receipt as JSON (receipt v${esc(r.v)})</summary><pre>${esc(JSON.stringify(r, null, 2))}</pre></details>`;
  $("#rc-copy").disabled = false;
  $("#rc-last").disabled = false;
}
$("#rc-copy").onclick = () => st.last && copy(JSON.stringify(st.last), "Receipt copied. It contains your prompt.");
$("#rc-last").onclick = () => { if (st.last) { $("#rc-in").value = JSON.stringify(st.last); $("#rc-res").hidden = true; } };
$("#rc-check").onclick = () => {
  const raw = $("#rc-in").value.trim();
  let r;
  try { r = JSON.parse(raw); if (!r || typeof r !== "object" || Array.isArray(r)) throw 0; }
  catch { return checked({ ok: false, title: raw ? "That is not a receipt." : "Nothing to check yet.", reason: raw ? "A receipt is a JSON object like the one above, starting with {\"v\":1" : "Paste a receipt first, or use the last one" }); }
  st.checking = true; writerOn();
  const res = $("#rc-res"); res.hidden = false; res.className = "rc-res";
  res.innerHTML = `<b>Rewriting the story in this tab…</b><p>The worker runs the model with the receipt's prompt and settings and compares every token.</p>`;
  st.checkPrompt = typeof r.prompt === "string" ? r.prompt : "";
  getWorker().postMessage({ type: "check", id: ++st.checkId, receipt: r });
};
st.checkId = 0;
function checked(m) {
  st.checking = false; writerOn();
  const res = $("#rc-res"); res.hidden = false;
  res.className = `rc-res ${m.ok ? "yes" : "no"}`;
  res.innerHTML = m.ok
    ? `<b>It matches.</b><p>This model, with the receipt's prompt and settings, writes exactly this story${m.ms != null ? ` (rewritten in ${(m.ms / 1000).toFixed(1)} s)` : ""}:</p><p class="st"><b>${esc(st.checkPrompt)}</b><span>${esc(m.text)}</span></p>`
    : `<b>${esc(m.title || "It does not match.")}</b><p>${esc(cap(m.reason || "the story in the receipt is not what this model writes with these settings"))}.</p>`;
}

// ---------- network state ----------
function paintNet() {
  const on = navigator.onLine, p = $("#netstate");
  p.className = `ai-pill net ${on ? "" : "off"}`;
  p.textContent = on ? "Network on" : st.ready ? "Network off · still writing" : "Network off";
}
addEventListener("online", paintNet);
addEventListener("offline", paintNet);
paintNet();

// ---------- the rest of the page ----------
$("#load").onclick = () => load(false);
$("#refetch").onclick = () => load(true);
$("#m-fp-copy").onclick = () => st.info && copy(st.info.root, "Fingerprint copied");
$$("[data-cp]").forEach((b) => (b.onclick = () => copy(b.dataset.cp, "Commands copied")));
const rv = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); rv.unobserve(e.target); } }), { threshold: 0.1 });
$$(".sec-head, .vf-card, .steps li, .rc-card, .vf-term").forEach((el) => { el.classList.add("rv"); rv.observe(el); });
writerOn();
readChain();

// ---------- a saved copy, keyed by its fingerprint (IndexedDB) ----------
function idb() {
  return new Promise((res, rej) => {
    if (!self.indexedDB) return rej(new Error("no IndexedDB"));
    const r = indexedDB.open("sanctum-ai", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("models");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction("models", mode), s = t.objectStore("models");
    let out;
    Promise.resolve(fn(s)).then((v) => (out = v));
    t.oncomplete = () => { db.close(); res(out); };
    t.onerror = t.onabort = () => { db.close(); rej(t.error); };
  });
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function idbGet(root) {
  const v = await tx("readonly", (s) => req(s.get(root)));
  return v && v.root === root && v.bytes instanceof Uint8Array ? v : null;
}
// keep only the model the chain holds now
function idbPut(root, v) { return tx("readwrite", (s) => { s.clear(); s.put(v, root); }); }
function idbDel(root) { return tx("readwrite", (s) => { s.delete(root); }); }
// exposed for the page test (tools/ai-ui-test.mjs)
window.__ai = { st, meter };
