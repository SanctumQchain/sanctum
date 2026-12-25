// The Q-Day drill. Every capsule is a real output built by the wallet code (lib/qday.mjs) for a wallet made in this
// tab; "Start Q-Day" tries the elliptic-curve secrets on them one by one. Nothing is sent anywhere.
import { $, $$, api, esc, num, copy, short } from "/js/common.js";
import * as L from "/vendor/sanctum.js";
import * as Q from "/vendor/qday.js";

const rv = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); rv.unobserve(e.target); } }), { threshold: 0.1 });
$$(".sec-head, .vf-tile, .vf-card, .vf-term, .chk-out, .al-try, .dbd").forEach((el) => { el.classList.add("rv"); rv.observe(el); });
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

// ---------- Shor's algorithm, simulated on a toy key ----------
const rnd = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
const sh = { key: null, prob: null, shots: 0, found: false };
const cells = () => $$("#sh-map i");
const unmark = () => cells().forEach((el) => { el.classList.toggle("hit", false); el.classList.toggle("miss", false); });
function shNew() {
  sh.key = Q.toyKey(rnd); sh.prob = Q.shorDistribution(sh.key.h); sh.shots = 0; sh.found = false;
  const map = $("#sh-map");
  if (!map.children.length) map.innerHTML = Array.from({ length: Q.TOY.r * Q.TOY.r }, () => "<i></i>").join("");
  // before the transform every outcome is as likely as any other; after it, only the line is left
  unmark();
  cells().forEach((el) => el.style.setProperty("--v", (1 / 16).toFixed(3)));
  $("#sh-x").textContent = "x = ?"; $("#sh-x").classList.toggle("found", false);
  $("#sh-h").innerHTML = `h = 3<sup>x</sup> mod 17 = ${sh.key.h}`;
  $("#sh-say").textContent = "Press Measure. Each shot is one run of the circuit.";
  setTimeout(() => cells().forEach((el, i) => el.style.setProperty("--v", (sh.prob[i] * Q.TOY.r).toFixed(3))), calm ? 0 : 450);
}
function shMeasure() {
  if (sh.found) shNew();
  sh.shots++;
  const m = Q.measure(sh.prob, rnd), r = Q.solve(m, sh.key.h);
  unmark();
  const el = cells()[m.c * Q.TOY.r + m.d];
  el.classList.toggle("hit", true); el.classList.toggle("miss", r.x === null);
  const head = `Shot ${sh.shots}: measured c = ${m.c}, d = ${m.d}.`;
  if (r.x === null) { $("#sh-say").textContent = `${head} ${r.why[0].toUpperCase() + r.why.slice(1)}. Measure again.`; return; }
  sh.found = true;
  $("#sh-x").textContent = `x = ${r.x}`; $("#sh-x").classList.toggle("found", true);
  $("#sh-say").innerHTML = esc(`${head} ${r.why}. The secret key, found in ${sh.shots} shot${sh.shots === 1 ? "" : "s"}.`).replace(/(\d+)\^(\d+)/g, "$1<sup>$2</sup>");
  $("#sh-go").textContent = "New key and measure";
}
$("#sh-go").onclick = shMeasure;
$("#sh-new").onclick = () => { $("#sh-go").textContent = "Measure"; shNew(); };
shNew();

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
let xpTurn = 0;
function show() {
  const v = $("#addr").value, out = $("#chk-out");
  xpTurn++;
  if (!v.trim()) { out.innerHTML = `<h3>Nothing to check yet</h3><p>Paste an address, or try one of the samples. Samples are made in this tab and belong to nobody.</p>`; return; }
  const r = L.describeAddress(v);
  out.innerHTML = `<h3>${esc(r.title)}</h3>${r.valid ? `<dl>${[["Receiver", r.receiver], ["Amount", r.amount], ["Sender", r.sender]].map(([k, t]) => `<div><dt>${k}</dt><dd class="${tone(t)}">${esc(t[0].toUpperCase() + t.slice(1))}</dd></div>`).join("")}</dl>` : ""}<p>${esc(r.note)}</p>`;
  if (r.kind === "evm") {
    out.insertAdjacentHTML("beforeend", `<div class="xp-go"><button class="btn solid" id="xp-read" type="button">Read it on chain</button></div>
      <p class="xp-small">Your browser asks public endpoints of Robinhood Chain and Ethereum (publicnode.com) how many transactions this account has sent and what it holds. Nothing goes to SANCTUM and nothing is kept.</p>`);
    $("#xp-read").onclick = () => readChain(v.trim());
  }
}

const plural = (n, w) => `${num(n)} ${w}${n === 1 ? "" : "s"}`;
async function readChain(address) {
  const me = ++xpTurn, out = $("#chk-out");
  out.innerHTML = `<h3>Reading Robinhood Chain and Ethereum…</h3><p class="xp-small">Asking public endpoints directly from this tab.</p>`;
  let x;
  try { x = await Q.readExposure(address); } catch (e) { x = { rows: [], verdict: "unknown", error: e.message }; }
  if (me !== xpTurn) return;
  const rowHtml = (r) => r.error
    ? `<div><dt>${esc(r.name)}</dt><dd>Did not answer just now</dd></div>`
    : `<div><dt>${esc(r.name)}</dt><dd class="${r.kind === "contract" ? "" : r.sent ? "bad" : "good"}">${r.kind === "contract" ? "A contract, no key of its own" : r.sent ? `Sent ${plural(r.sent, "transaction")}` : "Never sent a transaction"}${r.kind === "delegated" ? ", delegates to code (EIP-7702) and its own key still signs" : ""} · holds ${Q.fmtEth(r.balanceWei)} ETH</dd></div>`;
  const dl = `<dl>${x.rows.map(rowHtml).join("")}</dl>`;
  const seal = `<p class="xp-small">Paid to a sancq1 address instead, the receiver and the amount stay sealed, after Q-day too. Who paid is not sealed yet: that waits for Perigee.</p>`;
  const firstSent = x.rows.find((r) => !r.error && r.sent > 0);
  const where = x.rows.filter((r) => !r.error && r.sent > 0).map((r) => r.name).join(" and ");
  if (x.verdict === "unknown") {
    out.innerHTML = `<h3>The chains did not answer.</h3><p>Neither public endpoint answered just now, so there is nothing to show rather than a guess.</p><div class="xp-go"><button class="btn" id="xp-again" type="button">Try again</button></div>`;
    $("#xp-again").onclick = () => readChain(address);
    return;
  }
  if (x.verdict === "contract") {
    out.innerHTML = `<h3 class="xp-v">This is a contract, not a key.</h3>${dl}<p>A contract has no private key of its own. It is as safe as the keys and the code that control it, and everything it ever did is public already.</p>${seal}`;
    return;
  }
  const exposed = x.verdict === "exposed";
  out.innerHTML = (exposed
    ? `<h3 class="xp-v bad">Its public key is on chain.</h3>${dl}
       <p>Every transaction an account sends carries a signature, and anyone can rebuild the account's public key from it, today, in a few milliseconds. That key is all Shor's algorithm needs to work out the private key, and with it whatever the account holds.</p>
       <p>None of this waits for Q-day. The amount, the counterparty and the time of each of those ${plural(x.sent, "transaction")} can be read by anyone now, for as long as the chain exists.</p>
       <div class="xp-key"><label class="xp-small" for="xp-tx">See the key itself: paste the hash of one transaction this account sent. <a href="${esc(firstSent.explorer)}" target="_blank" rel="noopener">Find one on the explorer</a></label>
       <input class="input" id="xp-tx" spellcheck="false" autocomplete="off" placeholder="0x… transaction hash"><div id="xp-key-out"></div></div>`
    : `<h3 class="xp-v">Only a hash of its key is out.</h3>${dl}
       <p>This account has not sent a transaction on Robinhood Chain or Ethereum, so only its address, a hash of the key, is public. The first send puts the key itself on chain, for good.</p>
       <p>Whatever it has received is public already: every amount, every sender, every time.</p>`)
    + `<div class="xp-go"><button class="btn" id="xp-card" type="button">Make a card</button><a class="btn" id="xp-x" target="_blank" rel="noopener">Post on X</a></div><div id="xp-card-out"></div>${seal}`
    + (x.complete ? "" : `<p class="xp-small">One chain did not answer, so its numbers are missing, not zero.</p>`);
  const text = exposed
    ? `My wallet has sent ${plural(x.sent, "transaction")} on ${where}. Its public key is on chain for good, and every amount it moved is public.\n\nWhat would a quantum computer find on yours?\nsanctumchain.network/qday`
    : `My wallet has never sent a transaction, so only a hash of its key is out. Everything it received is public already.\n\nWhat would a quantum computer find on yours?\nsanctumchain.network/qday`;
  $("#xp-x").href = `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
  $("#xp-card").onclick = () => makeCard(x, where);
  const tx = $("#xp-tx");
  if (tx) tx.oninput = () => rebuildKey(tx.value.trim(), address, me);
}

async function rebuildKey(hash, address, turn) {
  const box = $("#xp-key-out");
  if (!hash) { box.innerHTML = ""; return; }
  if (!Q.isTxHash(hash)) { box.innerHTML = `<p class="xp-small">A transaction hash is 0x and 64 hex characters.</p>`; return; }
  box.innerHTML = `<p class="xp-small">Looking for it on Robinhood Chain and Ethereum…</p>`;
  try {
    const f = await Q.findTx(hash);
    if (turn !== xpTurn) return;
    if (!f) { box.innerHTML = `<p class="xp-small">Not found on Robinhood Chain or Ethereum.</p>`; return; }
    const k = Q.publicKeyFromTx(f.tx);
    const mine = k.from.toLowerCase() === address.toLowerCase();
    box.innerHTML = `<p class="xp-small">Rebuilt in this tab from a transaction on ${esc(f.chain.name)}${k.ms ? `, in ${k.ms.toFixed(1)} ms` : ""}. It hashes back to ${esc(short(k.from, 8, 6))}${mine ? ": this is the account's public key." : ", which is not the account above."}</p>
      <div class="xp-pub">${esc(k.publicKey)}</div><p class="xp-small">A quantum computer running Shor's algorithm would start from exactly this.</p>`;
  } catch (e) { if (turn === xpTurn) box.innerHTML = `<p class="xp-small">${esc(e.message)}</p>`; }
}

// a 1200x630 card made in this tab: no address on it, nothing uploaded
async function makeCard(x, where) {
  const W = 1200, Hh = 630, c = document.createElement("canvas");
  c.width = W; c.height = Hh;
  const g = c.getContext("2d");
  try { await Promise.all(["600 92px Outfit", "400 30px Outfit", "400 22px 'Geist Mono'"].map((f) => document.fonts.load(f))); } catch {}
  g.fillStyle = "#050608"; g.fillRect(0, 0, W, Hh);
  const glow = g.createRadialGradient(W * 0.82, 40, 10, W * 0.82, 40, 620);
  glow.addColorStop(0, "rgba(236,238,242,.16)"); glow.addColorStop(1, "rgba(236,238,242,0)");
  g.fillStyle = glow; g.fillRect(0, 0, W, Hh);
  g.strokeStyle = "rgba(232,233,237,.04)"; g.lineWidth = 1;
  for (let i = -Hh; i < W; i += 26) { g.beginPath(); g.moveTo(i, Hh); g.lineTo(i + Hh * 0.47, 0); g.stroke(); }
  const chrome = (y0, y1) => { const l = g.createLinearGradient(0, y0, 0, y1); [[0, "#ffffff"], [.2, "#eceef1"], [.47, "#b9bdc4"], [.53, "#868b93"], [.76, "#cfd3d9"], [1, "#f6f7f9"]].forEach(([o, col]) => l.addColorStop(o, col)); return l; };
  g.font = "400 22px 'Geist Mono', monospace"; g.fillStyle = "#95969a"; g.fillText("SANCTUM  ·  Q-DAY CHECK", 72, 96);
  const exposed = x.verdict === "exposed";
  const big = exposed ? plural(x.sent, "transaction") : "0 transactions";
  g.font = "600 104px Outfit, sans-serif"; g.fillStyle = chrome(170, 290); g.fillText(big, 66, 280);
  g.font = "400 34px Outfit, sans-serif"; g.fillStyle = "#e8e9ed";
  const lines = exposed
    ? [`sent from this wallet on ${where}.`, "Its public key is on chain for good,", "and every amount it moved is public."]
    : ["sent from this wallet, so only a hash", "of its key is out. Everything it received", "is public already."];
  lines.forEach((t, i) => g.fillText(t, 72, 350 + i * 48));
  g.fillStyle = "rgba(232,233,237,.14)"; g.fillRect(72, 520, W - 144, 1);
  g.font = "400 24px 'Geist Mono', monospace"; g.fillStyle = "#f4f5f9"; g.fillText("Check yours: sanctumchain.network/qday", 72, 568);
  const url = c.toDataURL("image/png");
  $("#xp-card-out").innerHTML = `<img class="xp-card" src="${url}" alt="A card: ${esc(big)} ${esc(lines.join(" "))}"><div class="xp-go"><a class="btn solid" href="${url}" download="sanctum-qday-card.png">Download the card</a></div><p class="xp-small">The card carries no address. Attach it to your post if you like.</p>`;
}

$("#addr").oninput = show;
$$("[data-try]").forEach((b) => (b.onclick = () => {
  const hex = L.bytesToHex(L.randomBytes(20));
  $("#addr").value = b.dataset.try === "evm" ? `0x${hex}` : L.keysFromSeed(L.newSeed())[b.dataset.try];
  show();
}));
show();

// ---------- the Q-day alarm ----------
const utc = (t) => new Date(t * 1000).toUTCString().replace(/:\d\d GMT$/, " UTC");
async function alarms() {
  let st;
  try { st = await api("/api/alarm"); } catch { $("#al-foot").textContent = "This node did not answer just now. The alarm's state is not shown rather than guessed."; return; }
  $("#al-grid").innerHTML = st.alarms.filter((a) => !a.practice).map((a) => `<article class="al-card${a.fired ? " fired" : ""}">
    <span class="al-st">${a.fired ? "Fired" : "Silent"}</span>
    <h3>${esc(a.name)}</h3>
    <p>${esc(a.covers)}</p>
    <p><b>If it fires:</b> ${esc(a.ifFired)}</p>
    ${a.fired ? `<p><b>Fired ${esc(utc(a.firedAt))}.</b> ${a.proof?.note ? `Note left with the proof: “${esc(a.proof.note)}”` : "No note was left with the proof."}</p>` : ""}
    <div class="al-pt"><span>${esc(a.curve)} · ${esc(a.madeFrom)}</span>${esc(a.point)}</div>
  </article>`).join("");
  $("#al-foot").textContent = `Checked by this node at ${utc(st.checkedAt)}. Silence proves nothing on its own: whoever breaks a curve first may keep quiet and go after the largest wallets. A fired alarm is different: public proof, for everyone at once, that no node has to be trusted for.`;
}
alarms();
setInterval(alarms, 60_000);

const log = (html) => { $("#al-log").innerHTML = html; };
const pretty = (o) => esc(JSON.stringify(o, null, 1).replace(/"(R|s)": "([0-9a-f]{16})[0-9a-f]+([0-9a-f]{8})"/g, '"$1": "$2…$3"'));
async function offer(proof, label) {
  log(`<b>${esc(label)}</b>\n\n→ POST /api/alarm\n${pretty(proof)}\n\n…`);
  try {
    const r = await api("/api/alarm", { method: "POST", body: JSON.stringify(proof) });
    log(`<b>${esc(label)}</b>\n\n→ POST /api/alarm\n${pretty(proof)}\n\n<span class="ok">← 200 valid${r.practice ? ": the practice key. Nothing changes, the real alarms stay as they are." : r.fired ? ": THE ALARM FIRED." : ""}</span>`);
  } catch (e) {
    log(`<b>${esc(label)}</b>\n\n→ POST /api/alarm\n${pretty(proof)}\n\n<span class="no">← refused: ${esc(e.message)}</span>`);
  }
  alarms();
}
$("#al-practice").onclick = () => offer(Q.signAlarm("practice", Q.PRACTICE.secret, "practice, from the Q-Day page"), "A real proof for the practice key, made in this tab");
$("#al-forge").onclick = () => offer(Q.forgedAlarm("wallets", "a forged proof, from the Q-Day page"), "A forged proof for the wallet-keys alarm");

// ---------- day by day: column names on phones ----------
const heads = ["Today", "After Q-day", "After Perigee"];
$$(".dbd-r:not(.dbd-h)").forEach((r) => $$("span", r).forEach((c, i) => (c.dataset.k = heads[i])));
