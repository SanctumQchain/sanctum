// SANCTUM dashboard: one page for the whole wallet. Overview, send, receive, activity, mining, faucet, contacts,
// a profile (name, photo, cover, bio) and security. Keys, profile and contacts never leave this browser.
import { $, $$, api, esc, num, short, ago, hashrate, toast, copy, onChain, net as netInfo } from "/js/common.js";
import { L, W, chain, store, VAULT, seal, unseal, hasVault, openSeed, sync, spendable, sum, maxSendable, send, drip, changePassword, revealWords, onWallet, tk, amt, call } from "/js/wallet-core.js";
import { openEvmWallet, signOnce, forgetEvm, walletCode, pwField, bindEyes } from "/js/evm-wallet.js";
import { DEFS, GL, IC, avatarSvg, coverSvg, COVERS } from "/js/dash-art.js?v=7";
import { qrcode } from "/vendor/qr.js";

const root = $("#root");
document.body.insertAdjacentHTML("afterbegin", DEFS);
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const LOGO = `<img class="mk-img" src="/img/mark.webp?v=9" width="28" height="28" alt="" draggable="false"><span>sanctum</span>`;
let syncState = { text: "syncing", ok: false };
let net = null; // last /api/status, kept fresh by the live events (which carry the chain's numbers, not the faucet's)
let A = 0; // asset on screen
// Mainnet Beta (no faucet, SANCQ1 + USDG through the bridge) or the testnet (tSANCQ1 from the faucet)
const NET0 = await netInfo();
const BETA = NET0.beta && !NET0.faucetOn;

// ---------- per-wallet local data ----------
let P = null, CT = [], PF = {};
const kP = () => `sanctum.profile.${W.tag}`, kC = () => `sanctum.contacts.${W.tag}`, kF = () => `sanctum.prefs.${W.tag}`;
const PROFILE0 = { name: "", user: "", bio: "", x: "", tg: "", avatar: null, cover: null, coverStyle: "lattice" };
function loadLocal() {
  P = { ...PROFILE0, ...(store.get(kP()) || {}) };
  CT = store.get(kC()) || [];
  PF = { autolock: 15, backedUp: false, drips: {}, ...(store.get(kF()) || {}) };
}
const saveP = () => store.set(kP(), P) || toast("Browser storage is full. Try a smaller photo.");
const saveC = () => store.set(kC(), CT);
const saveF = () => store.set(kF(), PF);

const avatarHtml = (p = P, seed = W.tag) => (p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : avatarSvg(seed));
const coverHtml = (p = P, seed = W.tag) => (p.cover ? `<img src="${esc(p.cover)}" alt="">` : coverSvg(p.coverStyle || "lattice", seed));
const displayName = (p = P) => p.name.trim() || "Unnamed wallet";

// ================= gate: create, restore, unlock =================
// One full-screen scene that stays up while the panel inside it changes: the chrome mark over a liquid-metal horizon.
let stop3d = null;
async function mount3d(kind, canvas) {
  stop3d?.(); stop3d = null;
  if (!canvas) return;
  const fallback = () => { if (canvas.isConnected) canvas.replaceWith(Object.assign(document.createElement("div"), { className: `smark ${kind}-fb`, innerHTML: `<img src="/img/mark-512.webp?v=9" alt="" draggable="false">` })); };
  try {
    const m = await import("/js/app3d.js?v=3");
    if (!canvas.isConnected) return;
    if (!m.ok) return fallback();
    stop3d = kind === "gate" ? m.gateScene(canvas) : m.vaultScene(canvas);
  } catch { fallback(); }
}
function gateShell(inner, mode = "") {
  if (!$(".gx")) {
    root.innerHTML = `<div class="gx">
      <canvas class="gx-sea" id="gxsea" aria-hidden="true"></canvas>
      <div class="gx-shade" aria-hidden="true"></div>
      <header class="gx-top"><a class="logo" href="/" title="Back to the SANCTUM site">${LOGO}</a><div class="g-net" id="gnet"><span class="live"></span><span>connecting to the network</span></div></header>
      <div class="gx-mid">
        <div class="gx-copy">
          <span class="cap">SANCTUM App</span>
          <h1>The sealed layer, <em>in your hands.</em></h1>
          <p>Send and receive sealed payments ${NET0.beta ? "in SANCQ1 and USDG on Mainnet Beta" : "on the testnet"}. Keys and profile stay in this browser; the network only ever sees sealed transfers.</p>
        </div>
        <div class="gx-panel" id="gxp"></div>
      </div>
    </div>`;
    mount3d("gate", $("#gxsea"));
  }
  $(".gx").classList.toggle("home", mode === "home");
  const p = $("#gxp");
  p.innerHTML = inner;
  p.classList.remove("in"); void p.offsetWidth; p.classList.add("in");
  if (net) paintGateNet();
}
function paintGateNet() {
  const g = $("#gnet");
  if (g && net) g.innerHTML = `<span class="live"></span><span>Block <b>${num(net.height)}</b></span><span class="sep"></span><span>${hashrate(net.hashrate)}</span><span class="sep"></span><span>ring ${L.PARAMS.ringSize || 16} · ${esc(L.PARAMS.kem || "ML-KEM-768")}</span>`;
}

// ---------- connected browser wallets (EIP-6963, with window.ethereum as fallback) ----------
const LINK = "sanctum.dash.link", LAST = "sanctum.dash.last";
const providers = new Map();
let LINKED = null; // { account, name, icon, rdns, eth } while a connected wallet is open
addEventListener("eip6963:announceProvider", (e) => {
  const d = e.detail;
  if (d?.info?.uuid && d.provider && !providers.has(d.info.uuid)) { providers.set(d.info.uuid, d); paintWallets(); }
});
const askWallets = () => { try { dispatchEvent(new Event("eip6963:requestProvider")); } catch {} };
askWallets();
const safeIcon = (u) => (typeof u === "string" && /^data:image\/(png|svg\+xml|webp|jpeg|gif);/.test(u) ? u : "");
const walletList = () => {
  const list = [...providers.values()].map((d) => ({ eth: d.provider, info: d.info }));
  if (!list.length && window.ethereum) list.push({ eth: window.ethereum, info: { name: window.ethereum.isRabby ? "Rabby" : window.ethereum.isMetaMask ? "MetaMask" : "Browser wallet", rdns: "" } });
  return list;
};
const wIcon = (info) => (safeIcon(info?.icon) ? `<img src="${esc(safeIcon(info.icon))}" alt="">` : GL.wallet);
const walletErr = (e) => (e?.code === 4001 ? "Request declined in the wallet." : e?.code === -32002 ? "The wallet already has a request open. Check its window." : e?.message || String(e));

function gate() {
  const link = store.get(LINK);
  if (link && (store.get(LAST) === "evm" || !hasVault())) return continueScreen(link);
  if (hasVault()) return unlockScreen();
  chooser();
}

function chooser() {
  askWallets();
  const found = walletList();
  gateShell(`<span class="cap">Open your SANCTUM wallet</span>
    <h2>Choose how to get in.</h2>
    <div class="ways">
      <button class="way primary" id="cw"><span class="w-ic">${GL.wallet}</span><span class="w-tx"><b>Connect wallet</b><small>MetaMask, Rabby, OKX and others. A signature and a password, no 24 words.</small></span><span class="w-icons" id="wicons">${found.slice(0, 3).map((w) => safeIcon(w.info.icon) ? `<img src="${esc(safeIcon(w.info.icon))}" alt="">` : "").join("")}</span>${IC.arrow}</button>
      ${hasVault() ? `<button class="way" id="ul"><span class="w-ic">${GL.lock}</span><span class="w-tx"><b>Unlock the wallet saved here</b><small>Made or restored in this browser, opened with its password.</small></span><span></span>${IC.arrow}</button>` : ""}
      <button class="way" id="mk"><span class="w-ic">${GL.key}</span><span class="w-tx"><b>Create a SANCTUM wallet</b><small>24 words made in this browser. The most private way in.</small></span><span></span>${IC.arrow}</button>
      <button class="way" id="rs"><span class="w-ic">${GL.restore}</span><span class="w-tx"><b>Restore</b><small>Bring a wallet back with its 24 words or a backup file.</small></span><span></span>${IC.arrow}</button>
    </div>`, "home");
  $("#cw").onclick = connectScreen;
  $("#mk").onclick = createScreen;
  $("#rs").onclick = restoreScreen;
  $("#ul") && ($("#ul").onclick = () => unlockScreen());
}

let connectOpen = false;
function connectScreen() {
  askWallets();
  gateShell(`<span class="cap">Connect wallet</span>
    <h2>Pick your wallet.</h2>
    <p class="g-p">Your SANCTUM wallet is made from a signature of this account and a password only you know. Signing sends nothing and costs nothing. The same account and password open the same wallet here and on the Bridge.</p>
    <div class="ways" id="wlist"></div>
    <p class="note" id="msg"></p>
    <div class="g-btns"><button class="btn" id="back">Back</button></div>`);
  connectOpen = true;
  $("#back").onclick = () => { connectOpen = false; chooser(); };
  paintWallets();
}
function paintWallets() {
  const icons = $("#wicons");
  if (icons) icons.innerHTML = walletList().slice(0, 3).map((w) => safeIcon(w.info.icon) ? `<img src="${esc(safeIcon(w.info.icon))}" alt="">` : "").join("");
  const box = $("#wlist");
  if (!box || !connectOpen) return;
  const list = walletList();
  if (!list.length) {
    const mobile = matchMedia("(pointer: coarse)").matches;
    box.innerHTML = `<div class="nowallet"><b>No wallet found in this browser.</b><span>Install MetaMask, Rabby or OKX Wallet and reload this page.${mobile ? " On a phone, open this page inside your wallet app's browser." : ""}</span>
      ${mobile ? `<a class="btn sm solid" href="https://metamask.app.link/dapp/${esc(location.host + location.pathname)}">Open in MetaMask</a>` : ""}<button class="btn sm" id="nw-create">Create a SANCTUM wallet instead</button></div>`;
    $("#nw-create").onclick = () => { connectOpen = false; createScreen(); };
    return;
  }
  box.innerHTML = list.map((w, i) => `<button class="way" data-w="${i}"><span class="w-ic">${wIcon(w.info)}</span><span class="w-tx"><b>${esc(w.info.name || "Browser wallet")}</b><small>Detected in this browser</small></span><span></span>${IC.arrow}</button>`).join("");
  $$("[data-w]").forEach((b) => (b.onclick = () => { const w = list[+b.dataset.w]; connectWith(w.eth, w.info); }));
}

function continueScreen(link) {
  askWallets();
  gateShell(`<span class="cap">Welcome back</span>
    <h2>Continue with your wallet.</h2>
    <p class="g-p">Sign, then type your SANCTUM password, to open the wallet of this account. Neither was kept in this browser.</p>
    <div class="ways"><button class="way primary" id="cont"><span class="w-ic">${link.icon ? `<img src="${esc(link.icon)}" alt="">` : GL.wallet}</span><span class="w-tx"><b>${esc(link.name || "Browser wallet")}</b><small>${esc(short(link.account, 8, 6))}</small></span><span></span>${IC.arrow}</button></div>
    <p class="note" id="msg"></p>
    <div class="g-btns"><button class="btn" id="other">Other ways in</button></div>`);
  $("#other").onclick = chooser;
  $("#cont").onclick = () => {
    const list = walletList();
    const w = list.find((x) => link.rdns && x.info.rdns === link.rdns) || list.find((x) => x.info.name === link.name) || list[0];
    if (!w) { $("#msg").className = "note err"; $("#msg").textContent = "That wallet is not in this browser right now. Open it, or pick another way in."; return; }
    connectWith(w.eth, w.info);
  };
}

async function connectWith(eth, info) {
  const msg = $("#msg");
  const say = (t, cls = "note") => { if (msg) { msg.className = cls; msg.textContent = t; } };
  $$(".way").forEach((b) => (b.disabled = true));
  try {
    say("Waiting for the wallet…");
    const [acct] = await eth.request({ method: "eth_requestAccounts" });
    if (!acct) throw new Error("The wallet shared no account.");
    connectOpen = false;
    const got = await openEvmWallet({ eth, account: acct, call, say, allowOld: !NET0.beta, shell: (html) => { gateShell(html); return $("#gxp"); } });
    if (!got) return chooser();
    const seed = L.hexToBytes(got.seed);
    got.seed = "";
    const name = info?.name || "Browser wallet", icon = safeIcon(info?.icon), rdns = info?.rdns || "";
    LINKED = { account: acct.toLowerCase(), name, icon, rdns, eth, old: got.old };
    store.set(LINK, { account: LINKED.account, name, icon, rdns });
    store.set(LAST, "evm");
    eth.on?.("accountsChanged", (a) => { if (W.open && String(a?.[0] || "").toLowerCase() !== LINKED.account) lock(); });
    await enter(seed);
  } catch (e) {
    if (!msg?.isConnected) { connectScreen(); $("#msg").className = "note err"; $("#msg").textContent = walletErr(e); return; }
    connectOpen = !!$("#wlist");
    say(walletErr(e), "note err");
    $$(".way").forEach((b) => (b.disabled = false));
  }
}

// this browser keeps one wallet made from 24 words: a new one takes its place, so the visitor says so first
const replaceRow = () => `<label class="check" id="okrow" ${hasVault() ? "" : "hidden"}><input type="checkbox" id="okr"> <span>Another wallet is saved in this browser and this one takes its place. I have that wallet's 24 words.</span></label>`;
function mayReplace() {
  if (!hasVault() || $("#okr").checked) return true;
  $("#okrow").hidden = false;
  $("#msg").textContent = "A wallet is already saved in this browser. Confirm you have its 24 words, or go back and unlock it.";
  return false;
}

function createScreen() {
  const seed = L.newSeed();
  const words = L.seedToWords(seed).split(" ");
  gateShell(`<span class="cap">Step 1 of 2 · your 24 words</span>
    <h2>Write these down.</h2>
    <p class="g-p">They are the wallet. Anyone holding them can spend; losing them loses the funds. SANCTUM never sees or stores them.</p>
    <div class="words24">${words.map((w, i) => `<span><i>${i + 1}</i>${esc(w)}</span>`).join("")}</div>
    <label class="check"><input type="checkbox" id="ok1"> I wrote the 24 words down somewhere safe, off this computer.</label>
    <div class="field"><label>Password for this browser</label><input class="input" type="password" id="pw1" placeholder="at least 8 characters" autocomplete="new-password"></div>
    <div class="field"><label>Repeat password</label><input class="input" type="password" id="pw2" autocomplete="new-password"></div>
    ${replaceRow()}
    <p class="note err" id="msg"></p>
    <div class="g-btns"><button class="btn solid" id="go">Create wallet</button><button class="btn" id="back">Back</button></div>`);
  $("#back").onclick = chooser;
  $("#go").onclick = async () => {
    const pw = $("#pw1").value, m = $("#msg");
    if (!$("#ok1").checked) return (m.textContent = "Confirm you wrote the words down first.");
    if (pw.length < 8) return (m.textContent = "The password needs at least 8 characters.");
    if (pw !== $("#pw2").value) return (m.textContent = "The passwords do not match.");
    if (!mayReplace()) return;
    $("#go").disabled = true;
    store.set(VAULT, await seal(seed, pw));
    await enter(seed, { backedUp: true });
  };
}

function restoreScreen() {
  gateShell(`<span class="cap">Restore</span>
    <h2>Bring a wallet back.</h2>
    <div class="seg" role="tablist"><button class="on" data-m="words">24 words</button><button data-m="file">Backup file</button></div>
    <div data-p="words">
      <div class="field"><label>24 words</label><textarea class="input" id="words" rows="4" spellcheck="false" autocomplete="off" placeholder="word1 word2 … word24"></textarea></div>
      <div class="field"><label>New password for this browser</label><input class="input" type="password" id="pw1" autocomplete="new-password"></div>
    </div>
    <div data-p="file" hidden>
      <div class="field"><label>Encrypted backup from a SANCTUM dashboard</label><label class="drop" id="bkdrop"><input type="file" id="bk" accept="application/json,.json" hidden>${IC.up}<span id="bkname">Choose sanctum-wallet-backup.json</span></label></div>
      <p class="g-p">The file is still locked with the password it was made with. You unlock it on the next screen.</p>
    </div>
    ${replaceRow()}
    <p class="note err" id="msg"></p>
    <div class="g-btns"><button class="btn solid" id="go">Restore wallet</button><button class="btn" id="back">Back</button></div>`);
  let mode = "words", file = null;
  $$(".seg button").forEach((b) => (b.onclick = () => {
    mode = b.dataset.m;
    $$(".seg button").forEach((x) => x.classList.toggle("on", x === b));
    $$("[data-p]").forEach((p) => (p.hidden = p.dataset.p !== mode));
  }));
  $("#bk").onchange = (e) => { file = e.target.files[0] || null; $("#bkname").textContent = file ? file.name : "Choose sanctum-wallet-backup.json"; };
  $("#back").onclick = chooser;
  $("#go").onclick = async () => {
    const m = $("#msg");
    try {
      if (mode === "file") {
        if (!file) throw new Error("Choose the backup file first.");
        const j = JSON.parse(await file.text());
        const v = j.vault || j;
        if (!(v && v.salt && v.iv && v.ct)) throw new Error("This is not a SANCTUM wallet backup.");
        if (!mayReplace()) return;
        store.set(VAULT, { v: 1, salt: v.salt, iv: v.iv, ct: v.ct });
        return unlockScreen("Backup loaded. Unlock it with the password it was made with.");
      }
      const seed = L.wordsToSeed($("#words").value);
      const pw = $("#pw1").value;
      if (pw.length < 8) throw new Error("The password needs at least 8 characters.");
      if (!mayReplace()) return;
      store.set(VAULT, await seal(seed, pw));
      await enter(seed, { backedUp: true });
    } catch (e) { m.textContent = e.message; }
  };
}

function unlockScreen(hint = "") {
  gateShell(`<span class="cap">Locked</span>
    <h2>Unlock your wallet.</h2>
    ${hint ? `<p class="g-p ok">${esc(hint)}</p>` : `<p class="g-p">The wallet saved in this browser opens here, the same one as on the wallet page.</p>`}
    <form id="uf" class="field"><label>Password</label><input class="input" type="password" id="pw" autocomplete="current-password" autofocus></form>
    <p class="note err" id="msg"></p>
    <div class="g-btns"><button class="btn solid" id="go">Unlock</button><button class="btn" id="other">Other ways in</button></div>
    <button class="linkbtn" id="forget">Forgot the password? Remove it from this browser</button>`);
  const go = async (e) => {
    e?.preventDefault();
    $("#go").disabled = true;
    try { await enter(await unseal(store.get(VAULT), $("#pw").value)); }
    catch (err) { $("#msg").textContent = err.message; $("#go").disabled = false; }
  };
  $("#uf").onsubmit = go;
  $("#go").onclick = go;
  $("#pw").focus();
  $("#other").onclick = chooser;
  $("#forget").onclick = () => {
    if (!confirm("Remove the encrypted wallet from this browser? Without its 24 words or a backup file the funds cannot be recovered.")) return;
    store.del(VAULT);
    chooser();
  };
}

// ================= the app =================
const VIEWS = [
  ["overview", "Overview", "Pay"], ["send", "Send", "Pay"], ["receive", "Receive", "Pay"], ["activity", "Activity", "Pay"], ["faucet", "Test coins", "Pay"],
  ["contacts", "Contacts", "You"], ["profile", "Profile", "You"], ["security", "Security", "You"],
];
if (BETA) VIEWS.find((v) => v[0] === "faucet")[1] = "Bridge";
const SOON_IDS = new Set();
const TITLES = {
  overview: () => { const h = new Date().getHours(); const g = h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; return P.name.trim() ? `${g}, <em>${esc(P.name.trim().split(/\s+/)[0])}</em>` : `${g}, <em>welcome back</em>`; },
  send: () => "Send <em>privately</em>", receive: () => "Receive <em>sealed</em>", activity: () => "Every <em>movement</em>",
  faucet: () => (BETA ? "Bring it <em>over</em>" : "Free <em>test coins</em>"), contacts: () => "People you <em>pay</em>",
  profile: () => "Your <em>profile</em>", security: () => "Keys and <em>locks</em>",
};
let view = "overview", sendTo = "";

async function enter(seed, opts = {}) {
  if (!LINKED) store.set(LAST, "vault");
  await openSeed(seed);
  loadLocal();
  if (opts.backedUp && !PF.backedUp) { PF.backedUp = true; saveF(); }
  syncState = { text: "syncing", ok: false };
  shell();
  route();
  addEventListener("hashchange", route);
  startIdle();
  sync();
  readStatus();
}

function shell() {
  stop3d?.(); stop3d = null;
  root.innerHTML = `<div class="vx">
    <header class="vx-top">
      <a class="logo" href="/" title="Back to the SANCTUM site">${LOGO}</a>
      <nav class="dock" id="dock" aria-label="App">${VIEWS.map(([id, label], i) => `${i && VIEWS[i - 1][2] !== VIEWS[i][2] ? `<span class="dk-sep" aria-hidden="true"></span>` : ""}<a href="#/${id}" data-v="${id}" title="${label}">${GL[id]}<span>${label}</span></a>`).join("")}</nav>
      <div class="vx-r">
        <form class="b-search" id="search" role="search">${IC.search}<input id="q" placeholder="Block or transfer id" autocomplete="off" spellcheck="false" aria-label="Find a block or transfer"></form>
        <a class="b-chip" href="#/profile" id="bchip"></a>
        <button class="vx-lock" id="lockbtn" title="Lock" aria-label="Lock">${GL.lock}</button>
      </div>
    </header>
    <div class="syncline" id="syncline"><i></i></div>
    <div class="vx-head"><span class="cap" id="vnum"></span><h1 id="vtitle"></h1></div>
    <main class="view" id="view"></main>
    <footer class="vx-status"><span class="live"></span><span>Block <b id="rblock">—</b></span><span class="sep"></span><span id="rhash">connecting</span><span class="sep"></span><span>ring ${L.PARAMS.ringSize || 16} · ${esc(L.PARAMS.kem || "ML-KEM-768")}</span><span class="vx-st-r">${BETA ? "Mainnet Beta" : "Testnet · coins have no value"}</span></footer>
  </div>`;
  $("#lockbtn").onclick = lock;
  $("#search").onsubmit = (e) => {
    e.preventDefault();
    const q = $("#q").value.trim().toLowerCase();
    if (/^\d+$/.test(q)) open(`/block/${q}`, "_blank", "noopener");
    else if (/^[0-9a-f]{64}$/.test(q)) open(`/tx/${q}`, "_blank", "noopener");
    else return toast("Type a block height or a 64-character transfer id");
    $("#q").value = "";
  };
  paintChip();
  paintNet();
}
function paintChip() {
  const c = $("#bchip");
  if (!c) return;
  const named = !!P.name.trim();
  c.title = named ? "Edit your profile" : "Give this wallet a name";
  c.innerHTML = `<span class="avatar s">${avatarHtml()}</span><span class="c-id">${named ? `<b>${esc(displayName())}</b>` : `<b class="unnamed">Name your wallet${IC.edit}</b>`}<small>${esc(P.user ? "@" + P.user : short(W.quantum, 10, 6))}</small></span>`;
}
function lock() { location.hash = ""; location.reload(); }

function route() {
  const id = (location.hash.match(/^#\/([a-z]+)/) || [])[1];
  view = VIEWS.some((v) => v[0] === id) ? id : "overview";
  if (view !== "overview") { stop3d?.(); stop3d = null; }
  document.body.dataset.view = view;
  $$("[data-v]").forEach((a) => a.classList.toggle("on", a.dataset.v === view));
  const i = VIEWS.findIndex((v) => v[0] === view);
  $("#vnum").textContent = `${String(i + 1).padStart(2, "0")} / ${VIEWS[i][1]}`;
  $("#vtitle").innerHTML = TITLES[view]();
  // a fresh #view per visit: a page still loading keeps writing into the old, detached one
  const old = $("#view"), v = old.cloneNode(false);
  old.replaceWith(v);
  v.classList.remove("in");
  RENDER[view](v);
  void v.offsetWidth;
  v.classList.add("in");
  $(`.dock [data-v="${view}"]`)?.scrollIntoView?.({ block: "nearest", inline: "center" });
  scrollTo(0, 0);
}
const rerender = () => { if (RENDER[view] && W.open) { RENDER[view]($("#view"), true); } };

// ---------- shared bits ----------
function countTo(el, text) {
  if (!el) return;
  const target = parseFloat(String(text).replace(/,/g, ""));
  const prev = parseFloat(el.dataset.v ?? "NaN");
  el.dataset.v = String(target);
  if (reduce || !isFinite(target) || prev === target) { el.textContent = text; return; }
  const dec = (String(text).split(".")[1] || "").length;
  const from = isFinite(prev) ? prev : 0, t0 = performance.now(), dur = 800;
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = k < 1 ? (from + (target - from) * e).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }) : text;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function ring(frac, inner, cls = "") {
  const r = 44, c = 2 * Math.PI * r, f = Math.max(0, Math.min(1, frac || 0));
  return `<div class="ring ${cls}"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="${r}" class="r0"/><circle cx="50" cy="50" r="${r}" class="r1" style="stroke-dasharray:${c};stroke-dashoffset:${c * (1 - f)}"/></svg><div class="ring-in">${inner}</div></div>`;
}
function card(head, body, cls = "", right = "") {
  return `<section class="card ${cls}"><header class="c-head"><h3>${head}</h3>${right}</header>${body}</section>`;
}
const blockLink = (h) => `<a class="ac" href="/block/${h}" target="_blank" rel="noopener">${num(h)}</a>`;
const txLink = (id) => `<a class="ac" href="/tx/${id}" target="_blank" rel="noopener">${short(id, 8, 6)}</a>`;

// balance by block height: + when an output lands, − when it is spent (exact: key images give the spend height)
function balanceLine(a = A) {
  const ev = [];
  for (const o of W.cache.outs) {
    if ((o.a ?? 0) !== a) continue;
    ev.push([o.h, BigInt(o.v)]);
    const s = chain.spent.get(o.ki);
    if (s != null) ev.push([s, -BigInt(o.v)]);
  }
  ev.sort((x, y) => x[0] - y[0]);
  const pts = [];
  let b = 0n;
  for (const [h, d] of ev) { b += d; if (pts.length && pts.at(-1)[0] === h) pts.at(-1)[1] = b; else pts.push([h, b]); }
  if (pts.length) pts.push([Math.max(chain.tip, pts.at(-1)[0]), b]);
  return pts.map(([h, v]) => [h, Number(v) / 10 ** L.asset(a).decimals]);
}
function sparkSvg(pts) {
  if (new Set(pts.map((p) => p[0])).size < 2) return `<div class="spark-empty">${pts.length ? "Balance history draws as new blocks arrive." : "Your balance line starts with the first coin."}</div>`;
  const W0 = 320, H0 = 84, xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs) || 1, y1 = Math.max(...ys) || 1;
  const X = (x) => ((x - x0) / (x1 - x0 || 1)) * W0, Y = (y) => H0 - 6 - (y / y1) * (H0 - 14);
  let d = `M${X(pts[0][0]).toFixed(1)} ${Y(pts[0][1]).toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) d += `H${X(pts[i][0]).toFixed(1)}V${Y(pts[i][1]).toFixed(1)}`;
  return `<svg viewBox="0 0 ${W0} ${H0}" preserveAspectRatio="none" class="spark-svg"><defs><linearGradient id="spk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e6e7eb" stop-opacity=".32"/><stop offset="1" stop-color="#e6e7eb" stop-opacity="0"/></linearGradient></defs><path d="${d}V${H0}H0Z" fill="url(#spk)"/><path d="${d}" fill="none" stroke="#f5f6fa" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>`;
}

// change outputs: landed in a block where this wallet spent one of its own outputs (our transfer paying itself back)
function rowsFor(filter = "all") {
  const spentAt = new Set(W.cache.outs.map((o) => chain.spent.get(o.ki)).filter((h) => h != null));
  const changes = new Set(W.cache.outs.filter((o) => !o.cb && spentAt.has(o.h)).map((o) => o.g));
  const out = [];
  for (const o of W.cache.outs) {
    const kind = o.cb ? (o.h === 0 ? "reserve" : "reward") : changes.has(o.g) ? "change" : "received";
    out.push({ kind, h: o.h, v: BigInt(o.v), a: o.a ?? 0, q: !!o.q, spentAt: chain.spent.get(o.ki) ?? null, confirming: o.h > chain.tip + 1 - L.PARAMS.maturity, sort: o.h });
  }
  // sent transfers carry a time, not a height: place them by the block that was the tip when they were sent
  const tipT = net?.tipTime || Math.floor(Date.now() / 1000), bt = net?.avgBlockTime || L.PARAMS.targetBlockTime || 30;
  for (const s of W.cache.sent) out.push({ kind: "sent", id: s.id, to: s.to, v: BigInt(s.v), a: s.a ?? 0, t: s.t, sort: chain.tip - (tipT - s.t) / bt + 0.5 });
  out.sort((x, y) => y.sort - x.sort);
  return filter === "all" ? out : out.filter((r) => (filter === "rewards" ? r.kind === "reward" || r.kind === "reserve" : r.kind === filter));
}
const KIND = {
  received: ["Received", GL.inbox, "+"], reward: ["Mining reward", GL.reward, "+"], reserve: ["Genesis reserve", GL.reward, "+"],
  change: ["Change", GL.seal, "+"], sent: ["Sent", GL.outbox, "−"],
};
function rowHtml(r) {
  const [label, icon, sign] = KIND[r.kind];
  const meta = r.kind === "sent"
    ? `to ${esc(short(r.to, 12, 6))} · ${txLink(r.id)} · ${ago(r.t)}`
    : `block ${blockLink(r.h)} · ${r.q ? "ML-KEM capsule" : "classic"}`;
  const status = r.kind === "sent" ? `<span class="st">broadcast</span>`
    : r.spentAt != null ? `<span class="st dim">spent at ${num(r.spentAt)}</span>`
    : r.confirming ? `<span class="st warn">confirming</span>` : `<span class="st ok">spendable</span>`;
  return `<div class="tx ${r.kind}"><span class="tx-ic">${icon}</span><span class="tx-main"><b>${label}</b><small>${meta}</small></span>${status}<span class="tx-amt ${sign === "−" ? "out" : ""}">${sign}${amt(r.v, r.a)}<small>${esc(tk(r.a))}</small></span></div>`;
}

// ================= views =================
const RENDER = {};

RENDER.overview = (v, refresh) => {
  const sp = spendable(A);
  const first = W.cache.outs.length ? Math.min(...W.cache.outs.map((o) => o.h)) : null;
  if (!refresh) {
    const chips = `<span class="chip2">${GL.seal}Quantum sealed</span>${LINKED ? `<span class="chip2 lk" title="Opened with ${esc(LINKED.name)}">${LINKED.icon ? `<img src="${esc(LINKED.icon)}" alt="">` : GL.wallet}${esc(short(LINKED.account, 6, 4))}</span>` : ""}${P.x ? `<a class="chip2" href="https://x.com/${esc(P.x)}" target="_blank" rel="noopener">${IC.x}@${esc(P.x)}</a>` : ""}${P.tg ? `<a class="chip2" href="https://t.me/${esc(P.tg)}" target="_blank" rel="noopener">${IC.tg}@${esc(P.tg)}</a>` : ""}`;
    v.innerHTML = `<div class="ovx">
      <section class="vault">
        <canvas class="vault-gl" id="vaultgl" aria-hidden="true"></canvas>
        <div class="vault-in">
          <div class="v-hi"><span class="avatar s">${avatarHtml()}</span><span>${TITLES.overview()}</span></div>
          <div class="v-label"><span class="cap">Spendable</span><span class="pill ${syncState.ok ? "ok" : ""}" id="ovstate">${syncState.text}</span></div>
          <div class="v-num"><b id="ovbal">0</b><small>${esc(tk(A))}</small></div>
          <div class="b-sub" id="ovsub"></div>
          <div class="v-act">
            <a class="btn solid" href="#/send">${IC.up}Send</a>
            <a class="btn" href="#/receive">${IC.down}Receive</a>
            <a class="btn" href="#/faucet">${GL.faucet}${BETA ? "Bridge" : "Test coins"}</a>
          </div>
        </div>
        <div class="v-addr"><span class="cap">Quantum address</span><code>${esc(short(W.quantum, 14, 10))}</code><button class="ib" data-cp="q" title="Copy quantum address">${IC.copy}</button></div>
      </section>
      <div class="bento">
        ${card("Balance over blocks", `<div class="spark" id="spark"></div>`, "b-hist", `<span class="pill" id="ovsince">${first != null ? `Since block ${num(first)}` : "No coins yet"}</span>`)}
        ${card("Network", `<div id="ovnet"></div>`, "net", `<span class="pill live-p"><span class="live"></span>live</span>`)}
        ${card("Recent activity", `<div class="txs" id="ovtx"></div>`, "act", `<a class="more" href="#/activity">See all ${IC.arrow}</a>`)}
        ${card("Identity", `<div class="idc-cover">${coverHtml()}<span class="cover-sweep"></span></div>
          <div class="idc-body">
            <span class="avatar m">${avatarHtml()}</span>
            <div class="idc-id">${P.name.trim() ? `<b>${esc(displayName())}</b>` : `<a class="h-name" href="#/profile">Name this wallet${IC.edit}</a>`}<small>${P.user ? "@" + esc(P.user) : "stays in this browser"}</small></div>
          </div>
          <p class="h-bio">${P.bio.trim() ? esc(P.bio) : `<span class="dim2">Add a name, a photo and a line about you. Nobody but you sees it.</span>`}</p>
          <div class="h-chips">${chips}</div>`, "idc", `<a class="more" href="#/profile">Edit ${IC.arrow}</a>`)}
        ${card("Security", `<div id="ovsec"></div>`, "sec", `<a class="more" href="#/security">Manage ${IC.arrow}</a>`)}
      </div>
    </div>`;
    mount3d("vault", $("#vaultgl"));
    v.querySelector("[data-cp=q]").onclick = () => copy(W.quantum, "Quantum address copied");
  }
  countTo($("#ovbal"), amt(sum(sp.list), A));
  $("#ovsub").innerHTML = `<span><i class="d ok"></i>${amt(sum(sp.locked), A)} confirming</span><span><i class="d"></i>${amt(sum(sp.pend), A)} leaving</span>`;
  $("#spark").innerHTML = sparkSvg(balanceLine(A));
  if (first != null && $("#ovsince")) $("#ovsince").textContent = `Since block ${num(first)}`;
  const rows = rowsFor().slice(0, 6);
  $("#ovtx").innerHTML = rows.length ? rows.map(rowHtml).join("") : `<div class="empty2">${GL.faucet}<p>${BETA ? `Nothing yet. Bring SANCQ1 or USDG over the <a class="ac" href="#/faucet">bridge</a>, or share your address.` : `Nothing yet. Take free test coins from the <a class="ac" href="#/faucet">faucet</a> and send your first sealed payment.`}</p></div>`;
  paintOvNet();
  const checks = LINKED ? [
    [true, `Opens with ${LINKED.name}`, short(LINKED.account, 6, 4)],
    LINKED.old ? [false, "Older test wallet", "no password, see Security"] : [true, "Signature + password", `wallet code ${walletCode(W.tag)}`],
  ] : [
    [PF.backedUp, "24 words written down", PF.backedUp ? "confirmed" : "not confirmed yet"],
    [true, "Password locks this browser", "PBKDF2 + AES-GCM"],
  ];
  checks.push(
    [!!PF.autolock, "Auto-lock", PF.autolock ? `after ${PF.autolock} min idle` : "off"],
    [true, "Profile stays local", "never sent to the node"]);
  $("#ovsec").innerHTML = `<div class="checks">${checks.map(([ok, t, s]) => `<div class="ck ${ok ? "ok" : "warn"}"><span class="ck-i">${ok ? IC.check : "!"}</span><span><b>${t}</b><small>${s}</small></span></div>`).join("")}</div>`;
};
function paintOvNet() {
  const el = $("#ovnet");
  if (!el || !net) return;
  const target = L.PARAMS.targetBlockTime || 30, bt = Number(net.avgBlockTime) || target;
  const qShare = net.outputs ? net.quantumOutputs / net.outputs : 0;
  el.innerHTML = `<div class="n-top">${ring(Math.min(1, target / Math.max(1, bt)), `<b>${bt.toFixed(1)}s</b><small>block time</small>`)}<div class="n-h"><span class="cap">Height</span><b id="ovh">${num(net.height)}</b><small>target ${target}s · difficulty ${num(net.difficulty)}</small></div></div>
    <div class="n-grid">
      <div><span>Hashrate</span><b>${hashrate(net.hashrate)}</b></div><div><span>Mempool</span><b>${num(net.mempool)}</b></div>
      <div><span>Ring size</span><b>${L.PARAMS.ringSize || 16}</b></div><div><span>Quantum outputs</span><b>${(qShare * 100).toFixed(1)}%</b></div>
      <div><span>Private transfers</span><b>${num(net.transfers)}</b></div>${BETA ? `<div><span>Block reward</span><b>${net.reward && net.reward !== "0" ? amt(net.reward, 0, 2) : "fees only"}</b></div>` : `<div><span>Faucet reserve</span><b>${net.faucet ? amt(net.faucet.unlocked, 0, 0) : "…"}</b></div>`}
    </div>`;
}

// what can be sent now; painted again after every sync, also while the visitor stays on the page after sending
const spendNote = () => {
  const { list, locked } = spendable(A), t = esc(tk(A));
  return `Spendable ${amt(sum(list), A)} ${t}${locked.length ? ` · ${amt(sum(locked), A)} confirming` : ""} · fee ${amt(L.minFee(1, A), A, 6)} ${t} per started kilobyte`;
};
RENDER.send = (v) => {
  const recent = [...new Map([...W.cache.sent].reverse().map((s) => [s.to, s])).values()].slice(0, 4);
  v.innerHTML = `<div class="grid two">
    ${card("New transfer", `
      ${CT.length ? `<div class="picks"><span class="cap">Contacts</span><div class="pick-row">${CT.slice(0, 8).map((c, i) => `<button class="pk" data-ct="${i}"><span class="avatar xs">${avatarSvg(c.address)}</span>${esc(c.name)}</button>`).join("")}</div></div>` : ""}
      <div class="field"><label>To address</label><textarea class="input" id="to" rows="3" spellcheck="false" placeholder="sancq1… or sanc1…">${esc(sendTo)}</textarea><span class="note" id="tonote"></span></div>
      <div class="field"><label>Amount</label><div class="amt-in"><input class="input" id="amt" inputmode="decimal" placeholder="0.00" autocomplete="off"><span class="unit">${esc(tk(A))}</span><button class="btn sm" id="max" type="button">Max</button></div>
        <span class="note" id="spnote">${spendNote()}</span></div>
      <div class="send-go"><button class="btn solid" id="send">${IC.up}Sign and send</button></div>
      <div class="steps" id="steps"></div>`, "sendc")}
    <div class="col">
      ${card("How this transfer is sealed", `<div class="seal3">
        <div><span class="s-ic">${GL.receive}</span><b>Receiver sealed</b><small>A sancq1 address gets an ML-KEM-768 capsule: who was paid stays hidden even from a quantum computer.</small></div>
        <div><span class="s-ic">${GL.seal}</span><b>Amount hidden</b><small>A Pedersen commitment and a ${L.PARAMS.rangeBits || 48}-bit range proof. Only you and the receiver see the number.</small></div>
        <div><span class="s-ic">${GL.contacts}</span><b>Sender in a ring of ${L.PARAMS.ringSize || 16}</b><small>Your input is signed together with ${(L.PARAMS.ringSize || 16) - 1} other outputs from the chain.</small></div>
      </div>`)}
      ${recent.length ? card("Sent recently", `<div class="rec">${recent.map((s) => `<button class="rc" data-to="${esc(s.to)}"><span class="avatar xs">${avatarSvg(s.to)}</span><span><b>${esc(contactName(s.to) || short(s.to, 10, 6))}</b><small>${amt(s.v, s.a ?? 0)} ${esc(tk(s.a ?? 0))} · ${ago(s.t)}</small></span>${IC.arrow}</button>`).join("")}</div>`) : ""}
    </div>
  </div>`;
  sendTo = "";
  const toEl = $("#to");
  const check = () => {
    const a = toEl.value.trim().replace(/\s+/g, ""), n = $("#tonote");
    if (!a) { n.textContent = ""; n.className = "note"; return; }
    const ok = L.isAddress(a), name = contactName(a);
    n.textContent = ok ? `${a.startsWith("sancq1") ? "Quantum address: receiver sealed with ML-KEM-768." : "Classic address: receiver found with elliptic curves."}${name ? ` Contact: ${name}.` : ""}` : "Not a SANCTUM address yet.";
    n.className = ok ? "note ok" : "note err";
  };
  toEl.oninput = check; check();
  $$("[data-ct]").forEach((b) => (b.onclick = () => { toEl.value = CT[+b.dataset.ct].address; check(); }));
  $$("[data-to]").forEach((b) => (b.onclick = () => { toEl.value = b.dataset.to; check(); }));
  $("#max").onclick = () => { const m = maxSendable(A); if (!m) return toast("Nothing spendable yet"); $("#amt").value = L.fmtAsset(m, A).replace(/,/g, ""); };
  $("#send").onclick = async () => {
    const st = $("#steps"), btn = $("#send");
    btn.disabled = true;
    st.innerHTML = "";
    const step = (t, cls = "") => st.insertAdjacentHTML("beforeend", `<div class="sp ${cls}"><i></i><span>${t}</span></div>`);
    try {
      const r = await send(toEl.value, $("#amt").value, A, (t) => step(esc(t)));
      step(`Sent ${amt(r.amount, A)} ${esc(tk(A))}. Transfer ${txLink(r.id)} is in the mempool and confirms with the next block.`, "ok");
      toEl.value = ""; $("#amt").value = ""; check();
    } catch (e) { step(esc(e.message), "err"); }
    finally { btn.disabled = false; }
  };
};
const contactName = (addr) => CT.find((c) => c.address === addr)?.name || "";

let rxMode = "q";
RENDER.receive = (v) => {
  const addr = rxMode === "q" ? W.quantum : W.classic;
  const got = rowsFor("received").slice(0, 5);
  v.innerHTML = `<div class="grid two rx">
    ${card("Your address", `
      <div class="seg" role="tablist"><button data-m="q" class="${rxMode === "q" ? "on" : ""}">Quantum · sancq1</button><button data-m="c" class="${rxMode === "c" ? "on" : ""}">Classic · sanc1</button></div>
      <div class="qr-wrap"><div class="qr-frame"><canvas id="qr"></canvas></div>
        <div class="qr-side">
          <span class="tag ${rxMode === "q" ? "q" : ""}">${rxMode === "q" ? "recommended" : "shorter"}</span>
          <p class="body">${rxMode === "q" ? "Payments here carry an ML-KEM-768 capsule, so who received them stays sealed even against a future quantum computer. The address is long because it holds a 1,184-byte lattice public key." : "Found with elliptic-curve key exchange. Fine today and easy to read out, but not sealed against Q-day."}</p>
          <div class="btn-row"><button class="btn solid sm" id="cpaddr">${IC.copy}Copy address</button><button class="btn sm" id="dlqr">${IC.down}Save QR</button></div>
        </div></div>
      <div class="addrbox2" id="addrtxt">${esc(addr)}</div>`, "rxc")}
    <div class="col">
      ${card("Received lately", got.length ? `<div class="txs">${got.map(rowHtml).join("")}</div>` : `<div class="empty2">${GL.receive}<p>No payments yet. Share the address, or take tSANCQ1 from the <a class="ac" href="#/faucet">faucet</a>.</p></div>`)}
      ${card("Good to know", `<ul class="tips"><li>Each payment lands on a fresh one-time key. Nobody can list what this address received.</li><li>New coins spend after ${L.PARAMS.maturity} confirmations, about ${Math.round((L.PARAMS.maturity * (L.PARAMS.targetBlockTime || 30)) / 60)} minutes.</li><li>Both addresses belong to the same 24 words.</li></ul>`)}
    </div>
  </div>`;
  drawQr($("#qr"), addr);
  $$(".rx .seg button").forEach((b) => (b.onclick = () => { rxMode = b.dataset.m; RENDER.receive(v); }));
  $("#cpaddr").onclick = () => copy(addr, "Address copied");
  $("#dlqr").onclick = () => $("#qr").toBlob((b) => download(b, `sanctum-${rxMode === "q" ? "quantum" : "classic"}-address.png`));
};
function drawQr(cv, text) {
  const q = qrcode(0, "L");
  q.addData(text);
  q.make();
  const n = q.getModuleCount(), margin = 3, cell = Math.max(3, Math.floor(620 / (n + margin * 2)));
  const size = (n + margin * 2) * cell;
  cv.width = cv.height = size;
  const g = cv.getContext("2d");
  g.fillStyle = "#f5f6fa"; g.fillRect(0, 0, size, size);
  g.fillStyle = "#0c0d0f";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) g.fillRect((c + margin) * cell, (r + margin) * cell, cell, cell);
}
function download(blob, name) {
  const u = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = u; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 2000);
}

let actFilter = "all";
RENDER.activity = (v) => {
  const all = rowsFor();
  const counts = { all: all.length, received: 0, rewards: 0, sent: 0, change: 0 };
  for (const r of all) { if (r.kind === "reward" || r.kind === "reserve") counts.rewards++; else counts[r.kind]++; }
  const rows = rowsFor(actFilter);
  v.innerHTML = card("Activity", `
    <div class="filters">${[["all", "All"], ["received", "Received"], ["rewards", "Rewards"], ["sent", "Sent"], ["change", "Change"]].map(([k, t]) => `<button data-f="${k}" class="${actFilter === k ? "on" : ""}">${t}<i>${counts[k]}</i></button>`).join("")}</div>
    <div class="txs big">${rows.length ? rows.map(rowHtml).join("") : `<div class="empty2">${GL.activity}<p>Nothing here yet.</p></div>`}</div>`, "actc", `<button class="btn sm" id="csv" ${all.length ? "" : "disabled"}>${IC.down}Export CSV</button>`);
  $$("[data-f]").forEach((b) => (b.onclick = () => { actFilter = b.dataset.f; RENDER.activity(v); }));
  $("#csv").onclick = () => {
    const lines = [["type", "amount", "asset", "block", "time_utc", "transfer", "to"].join(",")];
    for (const r of all) lines.push([r.kind, L.fmtAsset(r.v, r.a).replace(/,/g, ""), tk(r.a), r.h ?? "", r.t ? new Date(r.t * 1000).toISOString() : "", r.id || "", r.to || ""].join(","));
    download(new Blob([lines.join("\n")], { type: "text/csv" }), "sanctum-activity.csv");
  };
};

// amounts in any token's own decimals (bridge figures from Robinhood Chain)
const units = (v, d, show = 6) => { const x = BigInt(v), one = 10n ** BigInt(d), fr = (x % one).toString().padStart(d, "0").slice(0, show).replace(/0+$/, ""); return (x / one).toLocaleString("en-US") + (fr ? "." + fr : ""); };

// Mainnet Beta: the bridge in place of the faucet. Everything shown comes from /api/bridge (the node's bridge service
// and the contract on Robinhood Chain); the moves themselves happen on /bridge.
async function renderBridge(v) {
  v.innerHTML = `<div class="grid two">${card("Bridge", `<p class="body">Loading the bridge…</p>`, "fzc")}</div>`;
  let b = null;
  try { b = await api("/api/bridge"); } catch {}
  if (view !== "faucet") return;
  const rows = (b?.tokens || []).map((t) => {
    const lk = t.locked != null ? units(t.locked, t.decimals, 2) : "—", cap = t.cap != null ? units(t.cap, t.decimals, 0) : "—";
    return `<div><span>${esc(t.symbol)} locked on Robinhood Chain</span><b>${lk}</b></div><div><span>${esc(t.symbol)} cap</span><b>${cap}</b></div>`;
  }).join("");
  const state = !b ? "The bridge service is not reachable right now." : b.paused ? "The bridge is paused on Robinhood Chain. Nothing can be locked or released until it opens." : "Open. Locks arrive here after a few Robinhood confirmations; transfers back are released after " + num(b.sanctumConfirmations) + " SANCTUM blocks.";
  v.innerHTML = `<div class="grid two">
    ${card("Bridge", `<div class="fz">
      <div class="fz-art">${GL.faucet}<span class="fz-glow"></span></div>
      <p class="body">Lock $SANCQ1 or USDG on Robinhood Chain and receive the same amount here as sealed SANCQ1 or USDG, less the SANCTUM network fee. Send it back to the bridge and it is released on Robinhood Chain, 1:1.</p>
      <a class="btn solid big" href="/bridge">Open the bridge</a>
      <p class="note">${esc(state)}</p>
    </div>`, "fzc")}
    <div class="col">
      ${card("On chain now", rows ? `<div class="n-grid one">${rows}</div>` : `<p class="body">No bridged tokens yet.</p>`)}
      ${card("Good to know", `<ul class="tips"><li>Mainnet Beta, not yet audited by an outside firm. Caps and a daily release limit apply.</li><li>The bridge opens with the wallet you connect on Robinhood Chain: the same account opens the same SANCTUM wallet here.</li><li>Bridged coins spend after ${L.PARAMS.maturity} confirmations.</li></ul>`)}
    </div>
  </div>`;
}

RENDER.faucet = (v) => {
  if (BETA) return renderBridge(v);
  const a = 0, took = PF.drips?.[a], wait = (took?.t || 0) + 12 * 3600e3 - Date.now(); // { t, id }
  const amount = net?.faucet?.amount || "500000000";
  v.innerHTML = `<div class="grid two">
    ${card("Faucet", `<div class="fz">
      <div class="fz-art">${GL.faucet}<span class="fz-glow"></span></div>
      <div class="fz-amt"><b>${amt(amount, a, 2)}</b><small>${esc(tk(a))} per request</small></div>
      <button class="btn solid big" id="drip" ${wait > 0 ? "disabled" : ""}>${wait > 0 ? `Next request in ${fmtWait(wait)}` : `Request ${amt(amount, a, 2)} ${esc(tk(a))}`}</button>
      <p class="note" id="dripmsg">${wait > 0 ? "This browser asked recently. The faucet allows one request per address every 12 hours." : "Paid to your quantum address from coins the node mined itself."}</p>
    </div>`, "fzc")}
    <div class="col">
      ${card("Reserve", `<div class="n-grid one"><div><span>Faucet balance</span><b id="fzfree">…</b></div><div><span>Still maturing</span><b id="fzlock">…</b></div><div><span>Limit</span><b>1 per address / 12 h</b></div></div>`)}
      ${card("What tSANCQ1 is", `<ul class="tips"><li>Test coins on the SANCTUM testnet. They have no value and never become $SANCQ1.</li><li>Use them to try sealed transfers, contacts and the explorer's in-browser verification.</li><li>Coins from the faucet spend after ${L.PARAMS.maturity} confirmations.</li></ul>`)}
    </div>
  </div>`;
  paintFaucet();
  readStatus();
  // a request the chain does not know was never paid: it must not keep the button closed
  if (wait > 0 && took.id) api(`/api/tx/${took.id}`).catch((e) => { if (/not found/i.test(e.message)) { delete PF.drips[a]; saveF(); if (view === "faucet") rerender(); } });
  $("#drip").onclick = async () => {
    const b = $("#drip"), m = $("#dripmsg");
    b.disabled = true;
    try {
      const r = await drip(a);
      PF.drips = { ...(PF.drips || {}), [a]: { t: Date.now(), id: r.id } }; saveF();
      m.innerHTML = `On its way: ${amt(r.amount, a, 2)} ${esc(tk(a))} in ${txLink(r.id)}. It shows up after the next block.`;
      m.className = "note ok";
      b.textContent = "Requested";
    } catch (e) {
      m.textContent = e.message; m.className = "note err";
      const h = /this address already/i.test(e.message) && Number(/in (\d+) h/.exec(e.message)?.[1] || 12);
      if (h) { PF.drips = { ...(PF.drips || {}), [a]: { t: Date.now() - (12 - h) * 3600e3 } }; saveF(); } else b.disabled = false;
    }
  };
};
// the reserve comes with /api/status only: asked for when a view shows it, painted when it arrives
const readStatus = () => api("/api/status").then((st) => { net = { ...net, ...st }; paintNet(); if (view === "overview") paintOvNet(); }).catch(() => {});
function paintFaucet() {
  const f = net?.faucet, el = $("#fzfree");
  if (!f || !el) return;
  el.textContent = `${amt(f.unlocked, 0, 0)} ${tk(0)}`;
  $("#fzlock").textContent = `${amt(f.locked, 0, 0)} ${tk(0)}`;
}
const fmtWait = (ms) => { const m = Math.ceil(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };

let ctEdit = -1, ctQuery = "";
RENDER.contacts = (v) => {
  const list = CT.map((c, i) => ({ ...c, i })).filter((c) => !ctQuery || (c.name + " " + c.address + " " + (c.note || "")).toLowerCase().includes(ctQuery));
  const editing = ctEdit >= 0 ? CT[ctEdit] : ctEdit === -2 ? { name: "", address: "", note: "" } : null;
  v.innerHTML = `<div class="grid ${editing ? "two" : ""}">
    ${card(`Contacts <i class="cnt">${CT.length}</i>`, `
      <div class="ct-tools"><label class="sbox">${IC.search}<input id="ctq" placeholder="Search names or addresses" value="${esc(ctQuery)}"></label></div>
      <div class="cts">${list.length ? list.map((c) => `<div class="ct"><span class="avatar m">${avatarSvg(c.address)}</span><span class="ct-id"><b>${esc(c.name)}</b><code>${esc(short(c.address, 12, 6))}</code>${c.note ? `<small>${esc(c.note)}</small>` : ""}</span>
        <span class="ct-act"><button class="btn sm solid" data-pay="${c.i}">${IC.up}Pay</button><button class="ib" data-cpy="${c.i}" title="Copy address">${IC.copy}</button><button class="ib" data-ed="${c.i}" title="Edit">${IC.edit}</button><button class="ib" data-del="${c.i}" title="Delete">${IC.trash}</button></span></div>`).join("")
        : `<div class="empty2">${GL.contacts}<p>${CT.length ? "No match." : "Save the people you pay. Names stay in this browser and are never attached to a transfer."}</p></div>`}</div>`, "ctc", `<button class="btn sm solid" id="ctadd">${IC.plus}Add contact</button>`)}
    ${editing ? card(ctEdit >= 0 ? "Edit contact" : "New contact", `
      <div class="field"><label>Name</label><input class="input" id="cn" maxlength="40" value="${esc(editing.name)}" placeholder="Who is this"></div>
      <div class="field"><label>Address</label><textarea class="input" id="ca" rows="4" spellcheck="false" placeholder="sancq1… or sanc1…">${esc(editing.address)}</textarea></div>
      <div class="field"><label>Note · optional</label><input class="input" id="cno" maxlength="80" value="${esc(editing.note || "")}" placeholder="what you pay them for"></div>
      <p class="note err" id="cmsg"></p>
      <div class="btn-row"><button class="btn solid sm" id="csave">${IC.check}Save contact</button><button class="btn sm" id="ccancel">Cancel</button></div>`, "cform") : ""}
  </div>`;
  $("#ctq").oninput = (e) => { ctQuery = e.target.value.trim().toLowerCase(); const pos = e.target.selectionStart; RENDER.contacts(v); const q = $("#ctq"); q.focus(); q.setSelectionRange(pos, pos); };
  $("#ctadd").onclick = () => { ctEdit = -2; RENDER.contacts(v); $("#cn").focus(); };
  $$("[data-pay]").forEach((b) => (b.onclick = () => { sendTo = CT[+b.dataset.pay].address; location.hash = "#/send"; }));
  $$("[data-cpy]").forEach((b) => (b.onclick = () => copy(CT[+b.dataset.cpy].address, "Address copied")));
  $$("[data-ed]").forEach((b) => (b.onclick = () => { ctEdit = +b.dataset.ed; RENDER.contacts(v); }));
  $$("[data-del]").forEach((b) => (b.onclick = () => { const c = CT[+b.dataset.del]; if (!confirm(`Delete ${c.name}?`)) return; CT.splice(+b.dataset.del, 1); saveC(); ctEdit = -1; RENDER.contacts(v); }));
  if (editing) {
    $("#ccancel").onclick = () => { ctEdit = -1; RENDER.contacts(v); };
    $("#csave").onclick = () => {
      const name = $("#cn").value.trim(), address = $("#ca").value.trim().replace(/\s+/g, ""), note = $("#cno").value.trim();
      if (!name) return ($("#cmsg").textContent = "Give the contact a name.");
      if (!L.isAddress(address)) return ($("#cmsg").textContent = "That is not a SANCTUM address.");
      if (address === W.quantum || address === W.classic) return ($("#cmsg").textContent = "That is this wallet's own address.");
      const dup = CT.findIndex((c) => c.address === address);
      if (dup >= 0 && dup !== ctEdit) return ($("#cmsg").textContent = `Already saved as ${CT[dup].name}.`);
      const row = { name, address, note, at: Date.now() };
      if (ctEdit >= 0) CT[ctEdit] = row; else CT.unshift(row);
      saveC(); ctEdit = -1; toast("Contact saved"); RENDER.contacts(v);
    };
  }
};

let draft = null;
RENDER.profile = (v) => {
  draft = { ...P };
  v.innerHTML = `<div class="grid two pf">
    ${card("Edit profile", `
      <div class="pf-media">
        <label class="pf-av drop" id="avdrop" title="Upload a photo"><span class="avatar xl" id="avprev"></span><span class="pf-cam">${IC.camera}</span><input type="file" id="avfile" accept="image/*" hidden></label>
        <div class="pf-mt"><b>Profile photo</b><small>Square crop, 320 px. Drop an image here or pick one.</small>
          <div class="btn-row"><button class="btn sm" id="avpick">${IC.up}Upload photo</button><button class="btn sm" id="avrm">${IC.trash}Remove</button></div></div>
      </div>
      <div class="field"><label>Cover</label>
        <div class="covers">${COVERS.map(([id, t]) => `<button class="cv" data-cv="${id}" title="${t}">${coverSvg(id, W.tag)}<span>${t}</span></button>`).join("")}<label class="cv up" title="Upload a cover">${IC.camera}<span>Photo</span><input type="file" id="cvfile" accept="image/*" hidden></label></div></div>
      <div class="f2">
        <div class="field"><label>Display name</label><input class="input" id="pn" maxlength="32" placeholder="Your name"></div>
        <div class="field"><label>Username</label><div class="pre"><span>@</span><input class="input" id="pu" maxlength="20" placeholder="handle"></div></div>
      </div>
      <div class="field"><label>Bio <i class="cnt" id="pbn">0/160</i></label><textarea class="input" id="pb" rows="3" maxlength="160" placeholder="A line about you"></textarea></div>
      <div class="f2">
        <div class="field"><label>X</label><div class="pre"><span>${IC.x}</span><input class="input" id="px" maxlength="15" placeholder="handle"></div></div>
        <div class="field"><label>Telegram</label><div class="pre"><span>${IC.tg}</span><input class="input" id="pt" maxlength="32" placeholder="handle"></div></div>
      </div>
      <p class="note err" id="pmsg"></p>
      <div class="btn-row pf-save"><button class="btn solid" id="psave">${IC.check}Save profile</button><span class="note" id="pdirty">Saved in this browser only.</span></div>`, "pfc")}
    <div class="col">
      <section class="card hero mini" id="pfprev"></section>
      ${card("Private by design", `<ul class="tips"><li>Your name, photo and contacts live in this browser's storage, next to the encrypted wallet.</li><li>Nothing here is sent to the node, so no one can tie this profile to your address.</li><li>Moving to another browser? Export the profile and import it there.</li></ul>
        <div class="btn-row"><button class="btn sm" id="pexp">${IC.down}Export profile</button><label class="btn sm">${IC.up}Import profile<input type="file" id="pimp" accept="application/json,.json" hidden></label></div>`)}
    </div>
  </div>`;
  const F = { pn: "name", pu: "user", pb: "bio", px: "x", pt: "tg" };
  for (const [id, k] of Object.entries(F)) {
    const el = $("#" + id);
    el.value = draft[k] || "";
    el.oninput = () => {
      let val = el.value;
      if (k === "user" || k === "x" || k === "tg") { val = val.replace(/^@+/, "").replace(/[^A-Za-z0-9_]/g, ""); if (val !== el.value) el.value = val; }
      draft[k] = val; dirty();
    };
  }
  const pick = (input, w, h, key) => async (file) => {
    if (!file) return;
    try { draft[key] = await toDataUrl(file, w, h); if (key === "cover") draft.coverStyle = "photo"; dirty(); }
    catch (e) { toast(e.message); }
    input.value = "";
  };
  const setAv = pick($("#avfile"), 320, 320, "avatar"), setCv = pick($("#cvfile"), 1500, 500, "cover");
  $("#avfile").onchange = (e) => setAv(e.target.files[0]);
  $("#cvfile").onchange = (e) => setCv(e.target.files[0]);
  $("#avpick").onclick = () => $("#avfile").click();
  $("#avrm").onclick = () => { draft.avatar = null; dirty(); };
  $$("[data-cv]").forEach((b) => (b.onclick = () => { draft.cover = null; draft.coverStyle = b.dataset.cv; dirty(); }));
  for (const [el, fn] of [[$("#avdrop"), setAv]]) {
    el.ondragover = (e) => { e.preventDefault(); el.classList.add("over"); };
    el.ondragleave = () => el.classList.remove("over");
    el.ondrop = (e) => { e.preventDefault(); el.classList.remove("over"); fn(e.dataTransfer.files[0]); };
  }
  $("#psave").onclick = () => {
    draft.name = draft.name.trim(); draft.bio = draft.bio.trim();
    P = { ...draft };
    if (!store.set(kP(), P)) return ($("#pmsg").textContent = "Browser storage is full. Try a smaller photo.");
    paintChip(); toast("Profile saved"); dirty(false);
  };
  $("#pexp").onclick = () => download(new Blob([JSON.stringify({ app: "sanctum-dashboard", type: "profile", v: 1, profile: P, contacts: CT }, null, 1)], { type: "application/json" }), "sanctum-profile.json");
  $("#pimp").onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (j.type !== "profile" || !j.profile) throw new Error("This is not a SANCTUM profile file.");
      P = { ...PROFILE0, ...j.profile };
      if (Array.isArray(j.contacts)) { const seen = new Set(CT.map((c) => c.address)); for (const c of j.contacts) if (c && L.isAddress(c.address) && !seen.has(c.address)) { CT.push({ name: String(c.name || "").slice(0, 40), address: c.address, note: String(c.note || "").slice(0, 80), at: Date.now() }); seen.add(c.address); } saveC(); }
      saveP(); paintChip(); toast("Profile imported"); RENDER.profile(v);
    } catch (err) { toast(err.message); }
  };
  dirty(false);
};
function dirty(on = true) {
  if (!draft) return;
  $("#avprev").innerHTML = avatarHtml(draft);
  $$("[data-cv]").forEach((b) => b.classList.toggle("on", !draft.cover && draft.coverStyle === b.dataset.cv));
  $(".cv.up")?.classList.toggle("on", !!draft.cover);
  $("#pbn").textContent = `${(draft.bio || "").length}/160`;
  $("#pfprev").innerHTML = `<div class="cover">${coverHtml(draft)}<span class="cover-sweep"></span></div>
    <div class="h-body"><span class="avatar xl">${avatarHtml(draft)}</span><div class="h-id"><h2>${esc(displayName(draft))}</h2>
    <span class="h-user">${draft.user ? "@" + esc(draft.user) + " · " : ""}<code>${esc(short(W.quantum, 10, 6))}</code></span>
    <p class="h-bio">${draft.bio?.trim() ? esc(draft.bio) : `<span class="dim2">Your bio shows here.</span>`}</p>
    <div class="h-chips"><span class="chip2">${GL.seal}Quantum sealed</span>${draft.x ? `<span class="chip2">${IC.x}@${esc(draft.x)}</span>` : ""}${draft.tg ? `<span class="chip2">${IC.tg}@${esc(draft.tg)}</span>` : ""}</div></div></div>`;
  const d = $("#pdirty");
  if (d) { d.textContent = on ? "Unsaved changes" : "Saved in this browser only."; d.className = on ? "note warn" : "note"; }
}
async function toDataUrl(file, w, h) {
  if (!/^image\//.test(file.type)) throw new Error("Pick an image file.");
  if (file.size > 20e6) throw new Error("That image is over 20 MB.");
  const bmp = await createImageBitmap(file);
  const s = Math.max(w / bmp.width, h / bmp.height), sw = w / s, sh = h / s;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, 0, 0, w, h);
  bmp.close?.();
  let url = c.toDataURL("image/webp", 0.86);
  if (!url.startsWith("data:image/webp")) url = c.toDataURL("image/jpeg", 0.86);
  return url;
}

RENDER.security = (v) => {
  if (LINKED) return securityLinked(v);
  v.innerHTML = `<div class="grid two sc">
    <div class="col">
      ${card("Recovery words", `<p class="body">The 24 words are the wallet. They are stored here encrypted with your password; type it to see them.</p>
        <form class="pw-row" id="wf"><input class="input" type="password" id="wpw" placeholder="Password" autocomplete="current-password"><button class="btn sm solid" id="wshow">${IC.eye}Show words</button></form>
        <div id="wout"></div>
        <div class="ck ${PF.backedUp ? "ok" : "warn"} solo"><span class="ck-i">${PF.backedUp ? IC.check : "!"}</span><span><b>${PF.backedUp ? "Written down" : "Not confirmed yet"}</b><small>${PF.backedUp ? "You confirmed the 24 words are stored off this computer." : "Show the words, write them on paper, then confirm."}</small></span></div>`)}
      ${card("Change password", `<div class="field"><label>Current password</label><input class="input" type="password" id="op" autocomplete="current-password"></div>
        <div class="f2"><div class="field"><label>New password</label><input class="input" type="password" id="np" autocomplete="new-password" placeholder="at least 8 characters"></div><div class="field"><label>Repeat</label><input class="input" type="password" id="np2" autocomplete="new-password"></div></div>
        <p class="note" id="cpmsg"></p><div><button class="btn sm solid" id="cpgo">${IC.check}Change password</button></div>`)}
    </div>
    <div class="col">
      ${card("Auto-lock", `<p class="body">Lock the app after a quiet spell.</p>
        <div class="seg wide">${[0, 5, 15, 30, 60].map((m) => `<button data-al="${m}" class="${(PF.autolock || 0) === m ? "on" : ""}">${m ? m + " min" : "Off"}</button>`).join("")}</div>`)}
      ${card("Backup file", `<p class="body">A JSON file with the wallet still encrypted by your password. Handy for a second browser; the 24 words remain the real backup.</p>
        <div class="btn-row"><button class="btn sm" id="bkdl">${IC.down}Download encrypted backup</button></div>`)}
      ${card("This browser", `<p class="body">Remove the encrypted wallet from this browser. The coins stay on chain; only the 24 words or a backup bring them back.</p>
        <label class="check"><input type="checkbox" id="rmall"> Also remove the profile, contacts and settings</label>
        <div class="btn-row"><button class="btn sm danger" id="rmw">${IC.trash}Remove wallet from this browser</button><button class="btn sm" id="lk2">${GL.lock}Lock now</button></div>`, "danger-c")}
    </div>
  </div>`;
  $("#wf").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const w = await revealWords($("#wpw").value);
      $("#wpw").value = "";
      $("#wout").innerHTML = `<div class="words24 sc-words">${w.map((x, i) => `<span><i>${i + 1}</i>${esc(x)}</span>`).join("")}</div>
        <div class="btn-row">${PF.backedUp ? "" : `<button class="btn sm solid" id="wok">${IC.check}I wrote them down</button>`}<button class="btn sm" id="whide">Hide</button></div>`;
      $("#whide").onclick = () => ($("#wout").innerHTML = "");
      $("#wok") && ($("#wok").onclick = () => { PF.backedUp = true; saveF(); toast("Marked as written down"); RENDER.security(v); });
    } catch (err) { toast(err.message); }
  };
  $("#cpgo").onclick = async () => {
    const m = $("#cpmsg"), np = $("#np").value;
    m.className = "note err";
    if (np.length < 8) return (m.textContent = "The new password needs at least 8 characters.");
    if (np !== $("#np2").value) return (m.textContent = "The new passwords do not match.");
    try { await changePassword($("#op").value, np); m.textContent = "Password changed."; m.className = "note ok"; $("#op").value = $("#np").value = $("#np2").value = ""; }
    catch (e) { m.textContent = e.message; }
  };
  $$("[data-al]").forEach((b) => (b.onclick = () => { PF.autolock = +b.dataset.al; saveF(); $$("[data-al]").forEach((x) => x.classList.toggle("on", x === b)); toast(PF.autolock ? `Auto-lock after ${PF.autolock} min` : "Auto-lock off"); }));
  $("#bkdl").onclick = () => download(new Blob([JSON.stringify({ app: "sanctum-dashboard", type: "encrypted-vault", v: 1, network: net?.network || "", created: new Date().toISOString(), vault: store.get(VAULT) }, null, 1)], { type: "application/json" }), "sanctum-wallet-backup.json");
  $("#lk2").onclick = lock;
  $("#rmw").onclick = () => {
    if (!confirm("Remove this wallet from the browser? Without the 24 words or a backup file the coins cannot be recovered.")) return;
    store.del(VAULT);
    if ($("#rmall").checked) { store.del(kP()); store.del(kC()); store.del(kF()); store.del(W.ckey); }
    location.hash = ""; location.reload();
  };
};

function securityLinked(v) {
  const old = LINKED.old, name = esc(LINKED.name);
  v.innerHTML = `<div class="grid two sc">
    <div class="col">
      ${card("Connected wallet", `<div class="lk-card"><span class="w-ic">${LINKED.icon ? `<img src="${esc(LINKED.icon)}" alt="">` : GL.wallet}</span><span><b>${name}</b><code>${esc(LINKED.account)}</code></span></div>
        <div class="ew-row"><span>Wallet code</span><b>${esc(walletCode(W.tag))}</b></div>
        ${old ? `<p class="note warn">This is an older test wallet, made from the signature alone. Anyone holding that account's key, today or after it is broken, can open it. Lock the app, connect again and choose a password: you get a new wallet, and you can send these coins to it.</p>`
        : `<ul class="tips"><li>This SANCTUM wallet is made from a signature of that account and your SANCTUM password. Neither is stored in this browser, and nobody can reset the password.</li><li>The same account and password open the same wallet on any device, here and on the Bridge. The same wallet code means the password was typed right.</li><li>Sign the SANCTUM message and type this password only on the official SANCTUM site.</li></ul>`}`)}
      ${card("Recovery words", `<p class="body">You can also write this wallet down as 24 words, for example to open it without ${name}. The words alone open the wallet, so keep them off this computer.</p>
        ${old ? "" : `<form id="lkf" style="margin-top:14px"><input type="text" name="username" autocomplete="username" value="${esc(LINKED.account)}" hidden>${pwField("lkp", "SANCTUM password", "current-password")}</form>`}
        <div class="btn-row"><button class="btn sm solid" id="lkw"${old ? "" : ` type="submit" form="lkf"`}>${IC.eye}Sign to show 24 words</button></div><div id="wout"></div>`)}
    </div>
    <div class="col">
      ${card("Auto-lock", `<p class="body">Lock the app after a quiet spell.</p>
        <div class="seg wide">${[0, 5, 15, 30, 60].map((m) => `<button data-al="${m}" class="${(PF.autolock || 0) === m ? "on" : ""}">${m ? m + " min" : "Off"}</button>`).join("")}</div>`)}
      ${card("This browser", `<p class="body">Disconnect forgets which account you used here. The coins stay on chain; the same account${old ? "" : " and password"} open them again.</p>
        <label class="check"><input type="checkbox" id="rmall"> Also remove the profile, contacts and settings</label>
        <div class="btn-row"><button class="btn sm danger" id="dc">${IC.close}Disconnect</button><button class="btn sm" id="lk2">${GL.lock}Lock now</button></div>`, "danger-c")}
    </div>
  </div>`;
  bindEyes(v);
  const show = async (e) => {
    e?.preventDefault();
    const b = $("#lkw");
    if (!old && !$("#lkp").value) { toast("Type your SANCTUM password first."); return $("#lkp").focus(); }
    b.disabled = true;
    try {
      const sig = await signOnce(LINKED.eth, LINKED.account);
      const r = await call({ type: "evm-seed", sig, ...(old ? { old: true } : { pw: $("#lkp").value }) });
      if (r.tag !== W.tag) throw new Error("Wrong password.");
      const seed = L.hexToBytes(r.seed), w = L.seedToWords(seed).split(" ");
      seed.fill(0); r.seed = "";
      if (!old) $("#lkp").value = "";
      $("#wout").innerHTML = `<div class="words24 sc-words">${w.map((x, i) => `<span><i>${i + 1}</i>${esc(x)}</span>`).join("")}</div><div class="btn-row"><button class="btn sm" id="whide">Hide</button></div>`;
      $("#whide").onclick = () => ($("#wout").innerHTML = "");
    } catch (err) { toast(walletErr(err)); }
    b.disabled = false;
  };
  if (old) $("#lkw").onclick = show;
  else $("#lkf").onsubmit = show;
  $$("[data-al]").forEach((b) => (b.onclick = () => { PF.autolock = +b.dataset.al; saveF(); $$("[data-al]").forEach((x) => x.classList.toggle("on", x === b)); toast(PF.autolock ? `Auto-lock after ${PF.autolock} min` : "Auto-lock off"); }));
  $("#lk2").onclick = lock;
  $("#dc").onclick = () => {
    store.del(LINK); store.del(LAST); forgetEvm(LINKED.account);
    if ($("#rmall").checked) { store.del(kP()); store.del(kC()); store.del(kF()); store.del(W.ckey); }
    location.hash = ""; location.reload();
  };
}

// ---------- idle auto-lock ----------
let lastAct = Date.now();
function startIdle() {
  for (const ev of ["pointerdown", "keydown", "wheel", "touchstart", "mousemove"]) addEventListener(ev, () => (lastAct = Date.now()), { passive: true });
  setInterval(() => {
    if (!PF.autolock) return;
    if (Date.now() - lastAct > PF.autolock * 60e3) lock();
  }, 10000);
}

// ---------- live data ----------
function paintNet() {
  if (!net) return;
  const rb = $("#rblock");
  if (rb) { countTo(rb, num(net.height)); $("#rhash").textContent = `${hashrate(net.hashrate)} · ${(Number(net.avgBlockTime) || 30).toFixed(0)}s blocks`; }
  paintFaucet();
}
onChain((ev) => {
  if (ev.stats) { net = { ...net, ...ev.stats }; if (!W.open) paintGateNet(); else { paintNet(); if (view === "overview") paintOvNet(); } }
  if ((ev.type === "block" || ev.type === "rollback") && W.open) sync();
});
// kept outside the page: the overview is drawn again after every sync and must not fall back to "syncing"
function paintSync(text, ok = false) {
  syncState = { text, ok };
  const s = $("#ovstate");
  if (s) { s.textContent = text; s.classList.toggle("ok", ok); }
}
onWallet((ev) => {
  const line = $("#syncline");
  if (ev.type === "progress" && line) {
    const k = ev.total ? ev.from / ev.total : 1;
    line.classList.toggle("on", k < 1);
    line.firstElementChild.style.width = `${Math.round(k * 100)}%`;
    if (k < 1) paintSync(`scanning ${Math.round(k * 100)}%`);
  }
  if (ev.type === "synced") {
    line?.classList.remove("on");
    if (chain.stats) { net = { ...net, ...chain.stats }; paintNet(); }
    paintSync(`in sync · ${num(chain.tip)}`, true);
    if (!ev.firstSync) for (const o of ev.fresh.slice(-3)) toast(`${o.cb ? "Mining reward" : "Received"} +${amt(o.v, o.a ?? 0)} ${tk(o.a ?? 0)}`);
    if (["overview", "activity", "receive"].includes(view)) rerender();
    else if (view === "send" && $("#spnote")) $("#spnote").innerHTML = spendNote();
  }
  if (ev.type === "error") { paintSync("sync paused"); }
});

gate();
