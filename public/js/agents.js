// /agents: the newest real transfer next to an example of a public ledger, a model of the spending rules, and a
// console that calls the site's own MCP endpoint.
import { $, $$, api, esc, copy, net } from "/js/common.js";

const rv = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); rv.unobserve(e.target); } }), { threshold: 0.08 });
$$(".sec-head, .ldg, .sim, .con, .vf-term, .vf-card, .lb-tools").forEach((el) => { el.classList.add("rv"); rv.observe(el); });
$$("[data-cp]").forEach((b) => (b.onclick = () => copy(b.dataset.cp, "Command copied")));
$("#cp-wallet").onclick = () => copy($("#wallet-cmds").innerText.replace(/^#.*\n/gm, "").replace(/\n{2,}/g, "\n").trim(), "Commands copied");

// ---------- MCP over HTTP ----------
let seq = 0;
async function rpc(method, params) {
  const r = await fetch("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

// ---------- the newest transfer, as the chain records it ----------
let latest = null;
const found = api("/api/txs").then(async (t) => {
  latest = (t.recent || []).find((x) => x.nin > 0) || null;
  if (!latest) { $("#lx-src").textContent = "no transfer on this chain yet"; $("#lx-f").textContent = "The first transfer shows up here as the chain records it."; return; }
  const d = JSON.parse((await rpc("tools/call", { name: "get_transfer", arguments: { id: latest.id } })).content[0].text);
  const o = d.outputs[0];
  $("#lx-src").innerHTML = `<a class="link" href="/tx/${latest.id}">block ${Number(d.block).toLocaleString("en-US")}</a>`;
  $("#lx").innerHTML = [["from", `<span class="bar" style="--w:42%"></span> one of ${d.ring_size}`], ["to", `${esc(o.one_time_key.slice(0, 26))}…<br><span>a key used once</span>`], ["amount", '<span class="bar" style="--w:46%"></span>'], ["sealed with", esc(o.sealed_with)], ["fee", `${esc(d.fee)} ${esc(d.asset)}`]]
    .map(([k, v]) => `<div><span>${k}</span><code>${v}</code></div>`).join("");
}).catch(() => { $("#lx-src").textContent = "the node is not answering"; });

// ---------- the rules, as a model ----------
const S = { used: 0, last: null, order: 0 };
let coin = "coins";
const lim = () => ({ per: +$("#s-per").value, day: +$("#s-day").value });
function paint() {
  const l = lim();
  $("#s-per-v").textContent = `${l.per} ${coin}`;
  $("#s-day-v").textContent = `${l.day} ${coin}`;
  $("#s-used").textContent = `${S.used} of ${l.day}`;
  $("#s-bar").style.width = `${Math.min(100, (S.used / l.day) * 100)}%`;
}
const tell = (text, cls) => { const o = $("#s-out"); o.textContent = text; o.className = `sim-out ${cls || ""}`; };
$("#s-per").oninput = () => { if (lim().day < lim().per) $("#s-day").value = lim().per; paint(); };
$("#s-day").oninput = () => { if (lim().day < lim().per) $("#s-per").value = lim().day; paint(); };
$$("[data-ask]").forEach((b) => (b.onclick = () => {
  const a = b.dataset.ask, l = lim();
  if (a === "stranger") return tell("Refused: this wallet only pays receivers on its allow list, and this address is not on it.", "no");
  if (a === "again") return S.last ? tell(`Already sent: order ${S.last.order} was paid once, ${S.last.v} ${coin}. Nothing was sent a second time.`, "") : tell("No order has been paid yet. Let the agent pay one first.", "");
  const v = +a;
  if (v > l.per) return tell(`Refused: over the limit per payment, ${l.per} ${coin}.`, "no");
  if (S.used + v > l.day) return tell(`Refused: over the daily limit, ${l.day - S.used > 0 ? l.day - S.used : 0} of ${l.day} ${coin} left.`, "no");
  S.used += v; S.last = { v, order: ++S.order };
  paint();
  tell(`Sent: order ${S.order}, ${v} ${coin}, to a receiver on the allow list. Sealed on the chain.`, "yes");
}));
tell("The agent has not asked for anything yet.");
net().then((n) => { coin = n.ticker; paint(); });
paint();

// ---------- live console ----------
const TOOLS = [
  ["chain_status", "Height, sealed outputs, rules", () => ({})],
  ["verify_transfer", "Re-run the latest transfer's proofs", () => latest && { id: latest.id }],
  ["get_transfer", "What the chain records about it", () => latest && { id: latest.id }],
  ["check_address", "An EVM address after Q-Day", () => ({ address: window.SITE?.bridge?.contract || "0x31b816c95f255b9560a414A7c2b8A1521101867d" })],
  ["how_to_get_a_wallet", "What the agent tells its person", () => ({})],
];
$("#con-l").innerHTML = TOOLS.map(([n, t]) => `<button type="button" data-tool="${n}"><code>${n}</code><span>${t}</span></button>`).join("");
const paintJson = (s) => esc(s).replace(/^(\s*)&quot;([^&]+)&quot;:/gm, '$1<span class="k">$2</span>:').replace(/: (&quot;.*?&quot;)(,?)$/gm, ': <span class="s">$1</span>$2').replace(/: (true)(,?)$/gm, ': <span class="t">$1</span>$2').replace(/: (false)(,?)$/gm, ': <span class="f">$1</span>$2').replace(/: (-?[\d.]+)(,?)$/gm, ': <span class="n">$1</span>$2');
let pick = 0;
async function call(name) {
  const me = ++pick, t = TOOLS.find((x) => x[0] === name);
  $$("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === name));
  await found;
  const args = t[2]();
  const q = $("#con-q"), a = $("#con-a");
  if (!args) { q.textContent = "POST /mcp"; a.textContent = "There is no transfer on this chain yet, so there is nothing to look at."; return; }
  q.innerHTML = `POST /mcp · tools/call <b>${esc(name)}</b> ${esc(JSON.stringify(args))}`;
  a.textContent = "…";
  const t0 = performance.now();
  try {
    const r = await rpc("tools/call", { name, arguments: args });
    if (me !== pick) return;
    const text = r.content[0].text;
    a.innerHTML = /^[[{]/.test(text) ? paintJson(text) : esc(text);
    q.insertAdjacentHTML("beforeend", ` · answered in ${Math.round(performance.now() - t0)} ms`);
  } catch (e) { if (me === pick) a.textContent = `The node did not answer: ${e.message}`; }
  a.scrollTop = 0;
}
$("#con-l").onclick = (e) => { const b = e.target.closest("[data-tool]"); if (b) call(b.dataset.tool); };
call("chain_status");
