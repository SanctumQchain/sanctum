// The Q-Day drill. Every capsule is a real output built by the wallet code (lib/qday.mjs) for a wallet made in this
// tab; "Start Q-Day" tries the elliptic-curve secrets on them one by one. Nothing is sent anywhere.
import { $, $$, api, esc, num, copy } from "/js/common.js";
import * as L from "/vendor/sanctum.js";

const rv = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); rv.unobserve(e.target); } }), { threshold: 0.1 });
$$(".sec-head, .vf-tile, .vf-card, .vf-term, .chk-out").forEach((el) => { el.classList.add("rv"); rv.observe(el); });
$$("[data-cp]").forEach((b) => (b.onclick = () => copy(b.dataset.cp, "Commands copied")));

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const nap = (ms) => new Promise((r) => setTimeout(r, calm ? 0 : ms));
const wall = $("#wall"), beam = $("#beam"), say = (t) => { $("#say").textContent = t; };
const rows = { classic: $("#row-c"), quantum: $("#row-q") };
const money = (v) => (Number(v) / 100).toFixed(2);
let drill = null, turn = 0;

const lock = (go, own, again) => { $("#go").disabled = go; $("#own").disabled = own; $("#again").disabled = again; };
function counts(c, q) { $("#n-c").textContent = c; $("#n-q").textContent = q; }

async function fresh() {
  const me = ++turn;
  lock(true, true, true);
  wall.classList.remove("run", "owner");
  for (const r of Object.values(rows)) r.classList.remove("leak", "held");
  counts(0, 0);
  say("Making sixteen payments in this tab…");
  await nap(30);
  drill = L.makeDrill({ n: 8, decimals: 2 });
  for (const kind of ["classic", "quantum"]) {
    $(".pods", rows[kind]).innerHTML = drill.payments.filter((p) => p.kind === kind).map((p, i) => `<div class="pod ${kind === "classic" ? "c" : "q"} new" style="--i:${i}"><em></em><i class="t"></i><i class="b"></i></div>`).join("");
  }
  $("#caplen").textContent = num(drill.payments.at(-1).out.kem.length);
  await nap(500);
  if (me !== turn) return;
  $$(".pod", wall).forEach((p) => p.classList.remove("new"));
  say("Sixteen payments, one owner. From the outside, none of them shows who was paid or how much.");
  lock(false, false, false);
}

const pods = () => [...$$(".pod", rows.classic), ...$$(".pod", rows.quantum)];
function open(el, v) { $("em", el).textContent = money(v); el.classList.add("open"); }

async function qday() {
  const me = ++turn;
  lock(true, true, true);
  wall.classList.remove("owner");
  for (const r of Object.values(rows)) r.classList.remove("leak", "held");
  counts(0, 0);
  const ps = pods();
  ps.forEach((p) => p.classList.remove("open", "shut"));
  const spy = L.afterQday(drill.keys);
  const got = { classic: 0, quantum: 0 };
  const box = wall.getBoundingClientRect();
  await nap(250);
  wall.classList.add("run");
  // both rows are crossed together, column by column
  for (let k = 0; k < 8; k++) {
    for (const i of [k, k + 8]) {
      const el = ps[i], r = el.getBoundingClientRect();
      beam.style.left = `${r.left - box.left + r.width / 2 - 65}px`;
      el.classList.add("try");
    }
    say(`Trying the secrets on payments ${k * 2 + 1} and ${k * 2 + 2} of 16`);
    await nap(210);
    if (me !== turn) return;
    for (const i of [k, k + 8]) {
      const p = drill.payments[i], [v] = L.readPayments(spy, [p]);
      ps[i].classList.remove("try");
      if (v !== null) { open(ps[i], v); got[p.kind]++; } else ps[i].classList.add("shut");
    }
    counts(got.classic, got.quantum);
    await nap(150);
  }
  wall.classList.remove("run");
  rows.classic.classList.toggle("leak", got.classic > 0);
  rows.quantum.classList.toggle("held", got.quantum === 0);
  say(`Q-Day read ${got.classic} of 8 classic payments, amounts included, and ${got.quantum} of 8 quantum ones.`);
  lock(false, false, false);
  $("#go").textContent = "Run it again";
}

async function owner() {
  const me = ++turn;
  lock(true, true, true);
  wall.classList.remove("run");
  for (const r of Object.values(rows)) r.classList.remove("leak", "held");
  const ps = pods();
  ps.forEach((p) => p.classList.remove("open", "shut"));
  wall.classList.add("owner");
  const got = L.readPayments(drill.keys, drill.payments);
  const n = { classic: 0, quantum: 0 };
  for (let i = 0; i < 16; i++) {
    if (got[i] !== null) { open(ps[i], got[i]); n[drill.payments[i].kind]++; }
    counts(n.classic, n.quantum);
    await nap(45);
    if (me !== turn) return;
  }
  say("The owner holds the whole wallet, lattice key included, and opens all sixteen. They are real payments, sealed from everyone else.");
  lock(false, false, false);
}
$("#go").onclick = qday; $("#own").onclick = owner; $("#again").onclick = () => { $("#go").textContent = "Start Q-Day"; fresh(); };
fresh();

// ---------- this chain ----------
api("/api/status").then((st) => {
  const s = Number(st.keyImages);
  $("#x-q").textContent = num(st.quantumOutputs);
  $("#x-c").textContent = num(st.outputs - st.quantumOutputs);
  $("#x-s").textContent = num(s);
  if (st.tipTime) $("#x-h-sub").textContent = new Date(st.tipTime * 1000).toUTCString().replace(":00 GMT", " UTC").replace(" GMT", " UTC");
  $("#x-h").textContent = `block ${num(st.height)}`;
}).catch(() => { for (const id of ["#x-q", "#x-c", "#x-s", "#x-h"]) $(id).textContent = "–"; $("#x-h-sub").textContent = "The node is not answering right now"; });

// ---------- address check ----------
const tone = (t) => (/^sealed/.test(t) ? "good" : /^(exposed|public)/.test(t) ? "bad" : "");
function show() {
  const v = $("#addr").value, out = $("#chk-out");
  if (!v.trim()) { out.innerHTML = `<h3>Nothing to check yet</h3><p>Paste an address, or try one of the samples. Samples are made in this tab and belong to nobody.</p>`; return; }
  const r = L.describeAddress(v);
  out.innerHTML = `<h3>${esc(r.title)}</h3>${r.valid ? `<dl>${[["Receiver", r.receiver], ["Amount", r.amount], ["Sender", r.sender]].map(([k, t]) => `<div><dt>${k}</dt><dd class="${tone(t)}">${esc(t[0].toUpperCase() + t.slice(1))}</dd></div>`).join("")}</dl>` : ""}<p>${esc(r.note)}</p>`;
}
$("#addr").oninput = show;
$$("[data-try]").forEach((b) => (b.onclick = () => {
  const hex = L.bytesToHex(L.randomBytes(20));
  $("#addr").value = b.dataset.try === "evm" ? `0x${hex}` : L.keysFromSeed(L.newSeed())[b.dataset.try];
  show();
}));
show();
