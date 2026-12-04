// SANCTUM verify page: the shared nav, then live numbers from the node every 20 seconds, the links and the $SANC
// contract once config/site.json names them, and copy buttons.
import { $, $$, api, esc, num, copy } from "/js/common.js";

const S = window.SITE || {};
const EXPLORER = "https://robinhoodchain.blockscout.com";

// ---------- nav (same behaviour as the landing) ----------
$$(".dd").forEach((dd) => {
  const btn = $(".dd-btn", dd);
  btn.onclick = (e) => {
    e.stopPropagation();
    const open = !dd.classList.contains("open");
    $$(".dd").forEach((x) => { x.classList.remove("open"); $(".dd-btn", x).setAttribute("aria-expanded", "false"); });
    dd.classList.toggle("open", open);
    btn.setAttribute("aria-expanded", String(open));
  };
});
document.addEventListener("click", (e) => { if (!e.target.closest(".dd")) $$(".dd").forEach((x) => x.classList.remove("open")); });
addEventListener("keydown", (e) => { if (e.key === "Escape") { $$(".dd").forEach((x) => x.classList.remove("open")); document.body.classList.remove("menu"); } });
$("#burger").onclick = () => { const on = document.body.classList.toggle("menu"); $("#burger").setAttribute("aria-expanded", String(on)); };
$$(".links a").forEach((a) => a.addEventListener("click", () => document.body.classList.remove("menu")));
// social links stay hidden until config/site.json names them
for (const [id, url] of [["gh", S.github], ["xl", S.x], ["tgl", S.telegram], ["f-gh", S.github], ["f-x", S.x], ["f-tg", S.telegram]]) { const a = document.getElementById(id); if (a && url) { a.href = url; a.hidden = false; } }

// ---------- reveal ----------
const rv = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); rv.unobserve(e.target); } }), { threshold: 0.1 });
$$(".sec-head, .vf-tile, .vf-proof, .vf-card, .vf-term").forEach((el) => { el.classList.add("rv"); rv.observe(el); });

// ---------- live numbers ----------
const set = (sel, text, cls) => { const el = $(sel); if (!el) return; el.textContent = text; if (cls !== undefined) el.className = cls; };
let lastRead = 0, failing = false;

function paintStatus(st) {
  const p = st.params || {};
  set("#lv-height", `block ${num(st.height)}`);
  set("#lv-chain", `${(Number(st.avgBlockTime) || p.targetBlockTime || 30).toFixed(0)} s blocks on average · ${num(st.transfers)} private transfers so far`);
  const share = st.outputs ? Math.round((st.quantumOutputs / st.outputs) * 1000) / 10 : 0;
  set("#lv-sealed", `${num(st.quantumOutputs)} of ${num(st.outputs)}`);
  set("#lv-sealed-sub", `${share}% of all outputs carry an ML-KEM-768 capsule; amounts are hidden in every one`);
  if (st.genesisTime) {
    const d = new Date(st.genesisTime * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    set("#pv-genesis", `Block 0 of ${st.network || "this network"} was made on ${d}. No balance or history from any other chain is carried over, and a node refuses a data folder that comes from another genesis.`);
  }
  const kv = $("#pv-params");
  if (kv) kv.innerHTML = [
    ["Receivers", `${p.kem || "ML-KEM-768"} capsules`],
    ["Senders", `ring of ${p.ringSize || 16} (MLSAG)`],
    ["Amounts", "Pedersen commitments + range proofs"],
    ["Proof of work", `${p.pow || "Argon2id"}, ${Math.round((p.argonMemoryKiB || 2048) / 1024)} MiB`],
    ["Trusted setup", String(p.trustedSetup ?? "none")],
    ["Block time", `target ${p.targetBlockTime || 30} s · now ${(Number(st.avgBlockTime) || 0).toFixed(1)} s`],
  ].map(([k, v]) => `<span>${esc(k)}</span><code>${esc(v)}</code>`).join("");
}


// the bridge, once a node runs it (Mainnet Beta): what the contract holds against what the reserve paid out
function paintBridge(b) {
  const el = $("#lv-bridge");
  if (!el || !b?.tokens?.length) return;
  const u = (v, d, k = 2) => { const x = BigInt(v ?? 0), one = 10n ** BigInt(d), fr = (x % one).toString().padStart(d, "0").slice(0, k).replace(/0+$/, ""); return (x / one).toLocaleString("en-US") + (fr ? "." + fr : ""); };
  el.innerHTML = `Read just now: ${b.tokens.map((t) => `<b class="vf-live-v">${esc(u(t.locked, t.decimals))} ${esc(t.symbol)}</b> locked on Robinhood Chain${t.miningFund && t.miningFund !== "0" ? ` (${esc(u(t.miningFund, t.decimals, 0))} of it the mining fund)` : ""}`).join(", ")}. The bridge is <b class="vf-live-v">${b.paused ? "paused" : "open"}</b>.`;
}


async function read() {
  const [st, tx] = await Promise.allSettled([api("/api/status"), api("/api/txs")]);
  if (st.status === "fulfilled") paintStatus(st.value);
  const recent = tx.status === "fulfilled" ? (tx.value.recent || []).find((t) => t.nin > 0) : null;
  if (recent) { const a = $("#pv-tx"); a.href = `/tx/${recent.id}`; a.textContent = "Verify the latest transfer"; }
  if ($("#lv-bridge")) api("/api/bridge").then(paintBridge, () => {});
  const ok = st.status === "fulfilled";
  failing = !ok;
  if (ok) lastRead = Date.now();
  tick();
}
function tick() {
  const dot = $("#lv-dot");
  if (failing && !lastRead) { set("#lv-age", "The node is not answering right now"); dot.className = "vf-dot off"; return; }
  const s = Math.max(0, Math.round((Date.now() - lastRead) / 1000));
  set("#lv-age", `Live · read ${s < 2 ? "just now" : `${s} s ago`}`);
  dot.className = failing ? "vf-dot off" : "vf-dot on";
}
read();
setInterval(read, 20000);
setInterval(tick, 1000);

// ---------- the $SANC contract, once it is set ----------
if (S.ca && /^0x[0-9a-fA-F]{40}$/.test(S.ca)) {
  const short = `${S.ca.slice(0, 6)}…${S.ca.slice(-4)}`;
  set("#lv-token", short, "ok");
  set("#lv-token-sub", "The official $SANC contract on Robinhood Chain. Tap to open it on Blockscout.");
  set("#lv-token-go", "Open on Blockscout");
  const a = $("#lv-token-link"); a.href = `${EXPLORER}/token/${S.ca}`;
  $("#pv-ca").innerHTML = `The official contract is <button class="vf-addr" data-copy="${esc(S.ca)}" title="Copy the address">${esc(S.ca)}</button>. Any other address is fake.`;
  const go = $("#pv-ca-go"); go.hidden = false;
  go.innerHTML = `<a class="link" href="${EXPLORER}/token/${esc(S.ca)}" target="_blank" rel="noopener">Blockscout</a>${S.x ? `<a class="link" href="${esc(S.x)}" target="_blank" rel="noopener">X</a>` : ""}`;
}

// ---------- the public repository and the report channel, once they exist ----------
if (S.github) {
  set("#pv-code", "The chain, the wallet, the explorer, the miner and the bridge contract are one public repository under the BSD-3 license. Clone it and run the tests below.");
  const go = $("#pv-code-go"); go.hidden = false;
  go.innerHTML = `<a class="link" href="${esc(S.github)}" target="_blank" rel="noopener">${esc(S.github.replace(/^https?:\/\//, ""))}</a>`;
  set("#pv-code-chip", "open code", "vf-chip");
  set("#vf-report", "For anything public, open an issue on GitHub.");
  $("#vf-report-cta").innerHTML = `<a class="pill dark lg" href="${esc(S.github)}/issues" target="_blank" rel="noopener">Open an issue</a>`;
}

// ---------- copy ----------
// addresses: common.js copies every [data-copy] element
$("#copy-run").onclick = () => copy($("#run-cmds").innerText.replace(/^#.*\n/gm, "").trim(), "Commands copied");
