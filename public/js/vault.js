// SANCTUM Quantum Vault page. The vault secret (24 words) lives only in this tab's memory; one-time keys are derived
// and signatures made right here (lib/vault.mjs, bundled as /vendor/vault.js). Robinhood Chain is read through the
// connected wallet, or a public RPC when none is connected. Transactions go through the visitor's own wallet, or a
// signed withdrawal is copied for any other account to send.
import { $, $$, esc, short, copy, units } from "/js/common.js";
import * as V from "/vendor/vault.js";

const SITE = window.SITE || {};
const CHAIN_ID = 4663, CHAIN_HEX = "0x1237";
const EXPLORER = "https://robinhoodchain.blockscout.com";
const PUBLIC_RPC = "https://robinhood-rpc.publicnode.com"; // allowed for this page in the CSP (server.mjs EXTRA_CONNECT)
const WALLET_RPC = "https://rpc.mainnet.chain.robinhood.com";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
// a local node (not PUBLIC) may point the page at a rehearsal contract, e.g. on an anvil fork behind the wallet
const qs = new URLSearchParams(location.search);
const OVERRIDE = SITE.local && /^0x[0-9a-fA-F]{40}$/.test(qs.get("contract") || "") ? qs.get("contract") : "";
const CONTRACT = OVERRIDE || SITE.vault?.contract || "";

const app = $("#app");
const tick = '<span class="tick tl"></span><span class="tick br"></span>';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || "").trim());
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const S = { evm: null, walletOk: false, secret: null, vault: null, st: null, paused: false, tokens: [], bal: new Map(), cap: new Map(), held: new Map(), wbal: new Map(), tab: "deposit", token: V.ETH, timer: 0 };

// ---------- Robinhood Chain ----------
const eth = () => window.ethereum;
async function rpc(method, params) {
  if (S.walletOk || OVERRIDE) {
    if (!eth()) throw new Error("This rehearsal contract is read through the wallet, and this browser has none.");
    return eth().request({ method, params });
  }
  const r = await fetch(PUBLIC_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "the public Robinhood Chain endpoint refused the request");
  return j.result;
}
const ethCall = (to, data) => rpc("eth_call", [{ to, data }, "latest"]);
const word0 = (hex) => V.wordToBig(V.words(hex)[0] || new Uint8Array(32));
async function waitTx(hash) {
  for (let i = 0; i < 400; i++) {
    const r = await eth().request({ method: "eth_getTransactionReceipt", params: [hash] });
    if (r) return r;
    await sleep(1500);
  }
  throw new Error("No receipt yet. Check the transaction on the explorer.");
}
async function ensureChain() {
  if (String(await eth().request({ method: "eth_chainId" })).toLowerCase() === CHAIN_HEX) return;
  try { await eth().request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] }); }
  catch (e) {
    if (e.code !== 4902) throw e;
    await eth().request({ method: "wallet_addEthereumChain", params: [{ chainId: CHAIN_HEX, chainName: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [WALLET_RPC], blockExplorerUrls: [EXPLORER] }] });
  }
}
async function connect() {
  if (!eth()) throw new Error("This browser has no wallet. Install one that supports Robinhood Chain (for example MetaMask or Rabby), then reload.");
  [S.evm] = await eth().request({ method: "eth_requestAccounts" });
  await ensureChain();
  S.walletOk = true;
  eth().on?.("accountsChanged", (a) => { S.evm = a?.[0] || null; S.walletOk = !!S.evm; refresh(); });
  eth().on?.("chainChanged", () => location.reload());
}
const txLink = (h) => `<a class="ac" href="${EXPLORER}/tx/${esc(h)}" target="_blank" rel="noopener">${esc(short(h, 10, 6))}</a>`;
const errText = (e) => (e?.code === 4001 ? "Declined in the wallet." : e?.message || String(e));

// ---------- amounts and tokens ----------
function parseUnits(s, dec) {
  const v = String(s ?? "").trim().replace(/,/g, "");
  if (!/^\d*(\.\d*)?$/.test(v) || v === "" || v === ".") throw new Error("Enter an amount.");
  const [w, f = ""] = v.split(".");
  if (f.length > dec) throw new Error(`At most ${dec} decimals.`);
  return BigInt(w || "0") * 10n ** BigInt(dec) + BigInt((f + "0".repeat(dec)).slice(0, dec) || "0");
}
const plain = (v, dec) => units(v, dec).replace(/,/g, "");
const customKey = () => `sanctum.vault.tokens.${CONTRACT.toLowerCase()}`;
function tokenList() {
  const list = [{ token: V.ETH, symbol: "ETH", decimals: 18 }, { token: USDG, symbol: "USDG", decimals: 6 }];
  if (isAddr(SITE.ca)) list.push({ token: SITE.ca, symbol: SITE.ticker || "SANCQ1", decimals: 18, read: true });
  for (const t of store.get(customKey()) || []) if (isAddr(t.token) && !list.some((x) => same(x.token, t.token))) list.push(t);
  return list;
}
const tok = () => S.tokens.find((t) => same(t.token, S.token)) || S.tokens[0];
async function tokenMeta(addr) {
  const [d, s] = await Promise.all([ethCall(addr, V.encode.decimals()), ethCall(addr, V.encode.symbol()).catch(() => "0x")]);
  const decimals = Number(word0(d));
  if (!(decimals >= 0 && decimals <= 36)) throw new Error("That contract does not answer like a token.");
  return { token: addr, symbol: (V.decodeString(s) || short(addr, 6, 4)).replace(/[^\w.$-]/g, "").slice(0, 12) || "TOKEN", decimals };
}

// ---------- signed withdrawals this tab has made (public once sent, so not secret) ----------
const recKey = () => `sanctum.vault.signed.${CONTRACT.toLowerCase()}.${S.vault.vaultId}`;
/** the signed withdrawal for the vault's current key, if this browser made one: the only one that key may ever sign */
function pending() {
  const r = store.get(recKey());
  if (!r) return null;
  if (S.st && r.nonce < S.st.nonce) { store.del(recKey()); return null; } // it landed, or a later key moved on
  return r;
}

// ---------- reading the vault ----------
async function refresh() {
  if (!S.vault) return;
  try {
    const id = S.vault.vaultId;
    const [paused, st] = await Promise.all([ethCall(CONTRACT, V.encode.depositsPaused()), ethCall(CONTRACT, V.encode.vaults(id))]);
    S.paused = word0(paused) === 1n;
    S.st = V.decodeVault(st);
    await Promise.all(S.tokens.map(async (t) => {
      const [b, c, h] = await Promise.all([ethCall(CONTRACT, V.encode.balanceOf(id, t.token)), ethCall(CONTRACT, V.encode.capOf(t.token)), ethCall(CONTRACT, V.encode.totalHeld(t.token))]);
      S.bal.set(t.token, word0(b)); S.cap.set(t.token, word0(c)); S.held.set(t.token, word0(h));
      if (S.evm) S.wbal.set(t.token, t.token === V.ETH ? BigInt(await rpc("eth_getBalance", [S.evm, "latest"])) : word0(await ethCall(t.token, V.encode.erc20Balance(S.evm)).catch(() => "0x")));
    }));
    $("#netpill").textContent = S.paused ? "deposits paused" : "deposits open";
    info();
    bals();
    paneState();
  } catch (e) { const m = $("#gomsg"); if (m) { m.className = "note err"; m.textContent = "Could not read the vault: " + errText(e); } }
}

function info() {
  const el = $("#info");
  if (!el) return;
  const st = S.st;
  const rows = [
    ["Vault id", `<span class="mono">${esc(short(S.vault.vaultId, 12, 10))}</span> <button class="btn sm" id="cpid" style="margin-left:6px">Copy</button>`],
    ["Status", !st ? "reading…" : st.exists ? "open on Robinhood Chain" : "not on chain yet: a deposit opens it"],
    ["Key in use", `#${st?.exists ? st.nonce : 0}`],
    ["Vault number", String(S.vault.number)],
    ["Contract", `<a class="ac" href="${EXPLORER}/address/${esc(CONTRACT)}" target="_blank" rel="noopener">${esc(short(CONTRACT, 10, 8))}</a>`],
    ["Deposits", S.paused ? "paused by the admin (withdrawals work)" : "open, within the caps"],
    ["Wallet", S.evm ? `<span class="mono">${esc(short(S.evm, 10, 8))}</span>` : `not connected <button class="btn sm" id="cnw" style="margin-left:6px">Connect</button>`],
  ];
  el.innerHTML = rows.map(([k, v]) => `<div>${k}</div><div>${v}</div>`).join("");
  $("#cpid").onclick = () => copy(S.vault.vaultId, "Vault id copied");
  const c = $("#cnw");
  if (c) c.onclick = () => connect().then(refresh).catch((e) => say(errText(e), "err"));
}

function bals() {
  const el = $("#bals");
  if (!el) return;
  el.innerHTML = S.tokens.map((t) => `<div><span>${esc(t.symbol)}</span><b>${S.bal.has(t.token) ? units(S.bal.get(t.token), t.decimals, 6) : "…"}</b></div>`).join("");
}

// ---------- screens ----------
const shell = (html) => { app.innerHTML = `<div class="gate">${tick}${html}</div>`; };
const say = (t, cls = "") => { const m = $("#gomsg") || $("#msg"); if (m) { m.className = `note ${cls}`; m.innerHTML = t; } };

function notDeployed() {
  $("#netpill").textContent = "not deployed";
  shell(`<span class="cap">Not on Robinhood Chain yet</span><h2 class="h-m">The vault contract is not deployed yet.</h2>
    <p class="body">The contract, its tests and the signing in this page are ready. Deposits open once it is on Robinhood Chain, with a cap per token. The docs describe how it works and what it does not cover.</p>
    <div class="btns"><a class="btn solid" href="/docs#vault">Read the docs</a><a class="btn" href="/qday">Q-Day drill</a></div>`);
}

function gate() {
  clearInterval(S.timer);
  shell(`<span class="cap">Start</span><h2 class="h-m">Make a vault, or open yours.</h2>
    <p class="body">A vault is held by 24 words made in this browser. They never leave this tab and are not stored: you type them again on every visit. Without them nobody can withdraw, the SANCTUM team included.</p>
    <div class="btns"><button class="btn solid" id="mk">Create a vault</button><button class="btn" id="rs">Open with 24 words</button></div>
    ${OVERRIDE ? `<p class="note">Rehearsal contract ${esc(short(OVERRIDE, 10, 8))}: connect the wallet that runs on that chain.</p>` : ""}`);
  $("#mk").onclick = createScreen;
  $("#rs").onclick = restoreScreen;
}

function createScreen() {
  const secret = V.newVaultSecret(), words = V.secretToWords(secret).split(" ");
  const show = () => {
    shell(`<span class="cap">Step 1 of 2 · your 24 words</span><h2 class="h-m">Write these 24 words down.</h2>
      <p class="body">They are the vault. Anyone holding them can withdraw everything in it; without them nobody can. They are never sent anywhere, and this page does not keep them.</p>
      <div class="words24">${words.map((w, i) => `<span><i>${i + 1}</i>${esc(w)}</span>`).join("")}</div>
      <label class="check"><input type="checkbox" id="ok1"> <span>I wrote the 24 words down, in order, somewhere safe off this computer.</span></label>
      <p class="note" id="msg"></p>
      <div class="btns"><button class="btn solid" id="next">Next</button><button class="btn" id="back">Back</button></div>`);
    $("#back").onclick = () => { secret.fill(0); gate(); };
    $("#next").onclick = () => ($("#ok1").checked ? confirmWords() : say("Confirm you wrote the words down before going on.", "err"));
  };
  const confirmWords = () => {
    const idx = [];
    while (idx.length < 3) { const i = crypto.getRandomValues(new Uint8Array(1))[0] % 24; if (!idx.includes(i)) idx.push(i); }
    idx.sort((a, b) => a - b);
    shell(`<span class="cap">Step 2 of 2 · check</span><h2 class="h-m">Type three of the words.</h2>
      <p class="body">From the paper, not from memory of the screen: this is the copy you will open the vault with.</p>
      <div class="vt-confirm">${idx.map((i) => `<div class="field"><label for="w${i}">Word ${i + 1}</label><input class="input" id="w${i}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></div>`).join("")}</div>
      <p class="note" id="msg"></p>
      <div class="btns"><button class="btn solid" id="go">Open the vault</button><button class="btn" id="again">Show the words again</button></div>`);
    $("#again").onclick = show;
    $("#go").onclick = () => {
      if (!idx.every((i) => $(`#w${i}`).value.trim().toLowerCase() === words[i])) return say("Those words do not match. Check the paper, or show the words again.", "err");
      openVault(secret, 0);
    };
  };
  show();
}

function restoreScreen() {
  shell(`<span class="cap">Open</span><h2 class="h-m">Open a vault with its 24 words.</h2>
    <div class="field"><label for="words">24 words</label><textarea class="input" id="words" rows="4" spellcheck="false" autocomplete="off" autocapitalize="off" autocorrect="off" placeholder="word1 word2 … word24"></textarea></div>
    <div class="field"><label for="num">Vault number</label><input class="input" id="num" inputmode="numeric" value="0" autocomplete="off"></div>
    <p class="note">The vault number is 0 unless you opened more than one vault with the same words.</p>
    <p class="note" id="msg"></p>
    <div class="btns"><button class="btn solid" id="go">Open</button><button class="btn" id="back">Back</button></div>`);
  $("#back").onclick = gate;
  $("#go").onclick = () => {
    try {
      const n = Number($("#num").value.trim() || "0");
      if (!Number.isSafeInteger(n) || n < 0) throw new Error("The vault number is a whole number, 0 or more.");
      const secret = V.wordsToSecret($("#words").value);
      $("#words").value = "";
      openVault(secret, n);
    } catch (e) { say(esc(errText(e)), "err"); }
  };
}

function openVault(secret, number) {
  S.secret = secret;
  S.vault = V.deriveVault(secret, { chainId: CHAIN_ID, contract: CONTRACT, number });
  S.st = null;
  S.bal.clear();
  dashboard();
  refresh();
  clearInterval(S.timer);
  S.timer = setInterval(refresh, 15_000);
}

function lock() {
  clearInterval(S.timer);
  S.secret?.fill(0);
  if (S.vault?.vk) S.vault.vk.fill(0);
  S.secret = null; S.vault = null; S.st = null;
  gate();
}

// ---------- dashboard ----------
function dashboard() {
  app.innerHTML = `<div class="wl">
    <section class="vt-panel">
      <div class="tabs" id="tabs"><button data-t="deposit">Deposit</button><button data-t="withdraw">Withdraw</button><button data-t="rotate">New key</button></div>
      <div class="vt-panel" id="pane"></div>
      <p class="note" id="gomsg"></p>
    </section>
    <section class="vt-panel">
      <span class="cap">Your vault</span>
      <div class="kv" id="info" style="grid-template-columns:auto 1fr"></div>
      <span class="cap">In the vault</span>
      <div class="vt-bals" id="bals"></div>
      <div class="vt-row"><button class="btn sm" id="rf">Refresh</button><button class="btn sm" id="lock">Forget the words</button></div>
      <p class="note">The 24 words stay in this tab's memory only. Closing or reloading the tab forgets them.</p>
    </section>
  </div>`;
  $$("#tabs button").forEach((b) => (b.onclick = () => { S.tab = b.dataset.t; pane(); }));
  $("#rf").onclick = refresh;
  $("#lock").onclick = lock;
  info();
  bals();
  pane();
}

function assetPick() {
  return `<div class="field"><label>Asset</label><div class="assetpick" id="tok" style="margin:0;flex-wrap:wrap">${S.tokens.map((t) => `<button data-t="${esc(t.token)}" class="${same(t.token, S.token) ? "on" : ""}">${esc(t.symbol)}</button>`).join("")}<button data-add="1">Other token</button></div></div>
    <div class="vt-row" id="addrow" hidden><input class="input" id="newtok" placeholder="0x… token contract on Robinhood Chain" autocomplete="off" spellcheck="false"><button class="btn sm" id="addtok">Add</button></div>`;
}
function bindAssetPick() {
  $$("#tok button[data-t]").forEach((b) => (b.onclick = () => { S.token = b.dataset.t; pane(); }));
  $("#tok button[data-add]").onclick = () => { $("#addrow").hidden = !$("#addrow").hidden; };
  $("#addtok").onclick = async () => {
    const a = $("#newtok").value.trim();
    try {
      if (!isAddr(a)) throw new Error("Paste a token contract address (0x and 40 hex characters).");
      const t = await tokenMeta(a);
      const list = (store.get(customKey()) || []).filter((x) => !same(x.token, a));
      store.set(customKey(), [...list, t]);
      S.tokens = tokenList();
      S.token = t.token;
      pane();
      refresh();
    } catch (e) { say(esc(errText(e)), "err"); }
  };
}

function pane() {
  $$("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === S.tab));
  const p = $("#pane"), t = tok();
  say("");
  if (S.tab === "deposit") {
    p.innerHTML = `${assetPick()}
      <div class="field"><label for="amt">Amount (${esc(t.symbol)})</label><div class="vt-amt"><input class="input" id="amt" inputmode="decimal" placeholder="0.00" autocomplete="off"><button class="btn" id="max" type="button">Max</button></div></div>
      <p class="note" id="have"></p>
      <p class="note">Any account can deposit into this vault. Once in, only this vault's one-time key moves it out: the wallet that deposited cannot take it back.</p>
      <div class="vt-row"><button class="btn acc" id="go">${S.evm ? "Deposit" : "Connect wallet and deposit"}</button></div>`;
    bindAssetPick();
    $("#max").onclick = () => { const b = S.wbal.get(t.token); if (b != null) $("#amt").value = plain(t.token === V.ETH && b > 10n ** 15n ? b - 10n ** 15n : b, t.decimals); };
    $("#go").onclick = () => run(depositFlow);
  } else if (S.tab === "withdraw") {
    p.innerHTML = `<div id="pend"></div>${assetPick()}
      <div class="field"><label for="amt">Amount (${esc(t.symbol)})</label><div class="vt-amt"><input class="input" id="amt" inputmode="decimal" placeholder="0.00" autocomplete="off"><button class="btn" id="max" type="button">Max</button></div></div>
      <div class="field"><label for="to">Receiver on Robinhood Chain</label><input class="input" id="to" placeholder="0x…" autocomplete="off" spellcheck="false" value="${esc(S.evm || "")}"></div>
      <p class="note" id="have"></p>
      <p class="note" id="explain"></p>
      <div class="vt-row"><button class="btn acc" id="go">Sign and send</button><button class="btn" id="only">Sign only, send from another account</button></div>`;
    bindAssetPick();
    $("#max").onclick = () => { const b = S.bal.get(t.token); if (b != null) $("#amt").value = plain(b, t.decimals); };
    $("#go").onclick = () => run(() => signFlow({ rotate: false, sendIt: true }));
    $("#only").onclick = () => run(() => signFlow({ rotate: false, sendIt: false }));
  } else {
    p.innerHTML = `<div id="pend"></div>
      <p class="body">Sign a key change and nothing else: the vault moves on to its next one-time key and no funds move. It is a cheap way to prove these words hold the vault before putting more in.</p>
      <p class="note" id="explain"></p>
      <div class="vt-row"><button class="btn acc" id="go">Sign and send</button><button class="btn" id="only">Sign only, send from another account</button></div>`;
    $("#go").onclick = () => run(() => signFlow({ rotate: true, sendIt: true }));
    $("#only").onclick = () => run(() => signFlow({ rotate: true, sendIt: false }));
  }
  paneState();
}

/** the parts of the open pane that follow the chain */
function paneState() {
  const t = tok(), st = S.st;
  const have = $("#have"), explain = $("#explain"), pend = $("#pend");
  if (S.tab === "deposit" && have) {
    const go = $("#go");
    if (go) go.textContent = S.evm ? "Deposit" : "Connect wallet and deposit";
    const cap = S.cap.get(t.token), held = S.held.get(t.token), w = S.wbal.get(t.token);
    const room = cap != null && held != null ? (cap > held ? cap - held : 0n) : null;
    have.textContent = [w != null ? `In your wallet: ${units(w, t.decimals, 6)} ${t.symbol}` : "", room != null ? `Room under the cap: ${units(room, t.decimals, 4)} ${t.symbol}` : "", S.paused ? "Deposits are paused right now" : ""].filter(Boolean).join(" · ");
  }
  if (S.tab === "withdraw" && have) {
    const b = S.bal.get(t.token);
    have.textContent = b != null ? `In the vault: ${units(b, t.decimals, 6)} ${t.symbol}` : "";
  }
  if (explain) {
    explain.textContent = st?.exists
      ? `Signed in this tab with one-time key #${st.nonce}, which names key #${st.nonce + 1} as the next one. Whoever sends it pays the gas, about 180,000 on Robinhood Chain plus its L1 data fee; the signature fixes everything else.`
      : "This vault is not on Robinhood Chain yet: a deposit opens it.";
  }
  if (pend) {
    const r = S.vault && pending();
    if (!r) { pend.innerHTML = ""; return; }
    const what = BigInt(r.amount) === 0n ? "a key change" : `${units(r.amount, r.decimals, 6)} ${esc(r.symbol)} to ${esc(short(r.to, 10, 8))}`;
    pend.innerHTML = `<div class="vt-pending"><span>Key #${r.nonce} has already signed <b>${what}</b>, and it has not landed on Robinhood Chain yet.${r.tx ? ` Last sent in ${txLink(r.tx)}.` : ""} A one-time key signs one withdrawal only: send this same one again, do not sign a different one.</span>
      <div class="vt-row"><button class="btn sm solid" id="resend">Send it again</button><button class="btn sm" id="cpdata">Copy the signed data</button></div></div>`;
    $("#resend").onclick = () => run(() => sendSigned(r));
    $("#cpdata").onclick = () => copy(r.data, "Signed withdrawal copied");
    $$("#go, #only").forEach((b) => (b.disabled = true));
  } else $$("#go, #only").forEach((b) => (b.disabled = false));
}

let busy = false;
async function run(fn) {
  if (busy) return;
  busy = true;
  $$("#pane button").forEach((b) => (b.disabled = true));
  try { await fn(); } catch (e) { say(esc(errText(e)), "err"); }
  finally { busy = false; $$("#pane button").forEach((b) => (b.disabled = false)); paneState(); }
}

// ---------- deposit ----------
async function depositFlow() {
  if (!S.evm) await connect();
  await ensureChain();
  await refresh();
  if (S.paused) throw new Error("Deposits are paused right now. Withdrawals are not affected.");
  const t = tok(), amount = parseUnits($("#amt").value, t.decimals);
  if (amount <= 0n) throw new Error("Enter an amount.");
  const cap = S.cap.get(t.token) ?? 0n, held = S.held.get(t.token) ?? 0n;
  if (held + amount > cap) throw new Error(cap === 0n ? `${t.symbol} is not open for deposits in this beta.` : `Above the beta cap: at most ${units(cap > held ? cap - held : 0n, t.decimals, 4)} ${t.symbol} more can go in now.`);
  if ((S.wbal.get(t.token) ?? 0n) < amount) throw new Error(`Not enough ${t.symbol} in the connected wallet.`);
  const v = S.vault, eth_ = t.token === V.ETH;
  if (!eth_) {
    const allowance = word0(await ethCall(t.token, V.encode.allowance(S.evm, CONTRACT)));
    if (allowance < amount) {
      say(`Approve ${esc(t.symbol)} in your wallet…`);
      const rc = await waitTx(await eth().request({ method: "eth_sendTransaction", params: [{ from: S.evm, to: t.token, data: V.encode.approve(CONTRACT, amount) }] }));
      if (rc.status !== "0x1") throw new Error("The approval reverted on Robinhood Chain.");
    }
  }
  const data = S.st?.exists ? V.encode.deposit(v.vaultId, t.token, amount) : V.encode.openAndDeposit(v.firstKeyHash, v.salt, t.token, amount);
  say(S.st?.exists ? "Confirm the deposit in your wallet…" : "Confirm in your wallet: this deposit also opens the vault on Robinhood Chain…");
  const h = await eth().request({ method: "eth_sendTransaction", params: [{ from: S.evm, to: CONTRACT, data, ...(eth_ ? { value: "0x" + amount.toString(16) } : {}) }] });
  say(`Depositing in ${txLink(h)}…`);
  const rc = await waitTx(h);
  if (rc.status !== "0x1") throw new Error("The deposit reverted on Robinhood Chain: nothing moved.");
  await refresh();
  say(`Deposited in ${txLink(h)}. The vault now holds ${units(S.bal.get(t.token) ?? 0n, t.decimals, 6)} ${esc(t.symbol)}${t.token !== V.ETH ? " (what arrived: a token that takes a fee is credited after its fee)" : ""}.`, "ok");
  $("#amt").value = "";
}

// ---------- withdraw / key change ----------
async function signFlow({ rotate, sendIt }) {
  if (sendIt && !S.evm) await connect();
  await refresh();
  const st = S.st, v = S.vault;
  if (!st?.exists) throw new Error("This vault is not on Robinhood Chain yet: a deposit opens it.");
  if (pending()) throw new Error("This vault's current key has already signed a withdrawal: send that one again.");
  const t = tok();
  let token = V.ETH, amount = 0n, to = V.ZERO_ADDRESS;
  if (!rotate) {
    token = t.token;
    amount = parseUnits($("#amt").value, t.decimals);
    to = $("#to").value.trim();
    if (amount <= 0n) throw new Error("Enter an amount, or use New key to change the key only.");
    if (!isAddr(to) || BigInt(to) === 0n) throw new Error("Enter the receiver's Robinhood Chain address (0x and 40 hex characters).");
    if (same(to, CONTRACT)) throw new Error("The receiver cannot be the vault contract itself.");
    const b = S.bal.get(token) ?? 0n;
    if (amount > b) throw new Error(`The vault holds ${units(b, t.decimals, 6)} ${t.symbol}.`);
  }
  // the contract must compute the same message before anything is signed (a view call, no signature in it)
  const next = V.toHex(V.oneTimeKey(v.vk, st.nonce + 1).keyHash);
  const digest = V.toHex(V.withdrawDigest({ chainId: CHAIN_ID, contract: CONTRACT, vaultId: v.vaultId, nonce: st.nonce, token, amount, to, nextKeyHash: next }));
  if (!same(await ethCall(CONTRACT, V.encode.withdrawDigest(v.vaultId, token, amount, to, next)), digest)) throw new Error("The contract computes a different message for this withdrawal: nothing was signed.");
  const w = V.signWithdrawal(v, { nonce: st.nonce, token, amount, to, keyHash: st.keyHash });
  const rec = { nonce: w.nonce, token: w.token, amount: w.amount.toString(), to: w.to, nextKeyHash: w.nextKeyHash, digest: w.digest, data: w.data, symbol: rotate ? "" : t.symbol, decimals: rotate ? 18 : t.decimals, at: Date.now() };
  // kept before it leaves the tab: if it does not land, the same withdrawal is sent again, never a different one
  const kept = store.set(recKey(), rec);
  if (sendIt) return sendSigned(rec, kept);
  showSigned(rec, kept);
}

function showSigned(rec, kept) {
  const p = $("#pane");
  p.innerHTML = `<div class="vt-pending"><span>Signed with key #${rec.nonce}. Any Robinhood Chain account can send it: a transaction to <span class="mono">${esc(CONTRACT)}</span> with no ETH attached and this data. It moves ${BigInt(rec.amount) === 0n ? "nothing (a key change)" : `${units(rec.amount, rec.decimals, 6)} ${esc(rec.symbol)} to ${esc(rec.to)}`}, whoever sends it.${kept ? "" : " <b>This browser did not keep a copy: keep this data until it has landed.</b>"}</span>
    <textarea class="input vt-data" readonly spellcheck="false">${esc(rec.data)}</textarea>
    <div class="vt-row"><button class="btn sm solid" id="cpdata">Copy the signed data</button><button class="btn sm" id="back">Done</button></div></div>`;
  $("#cpdata").onclick = () => copy(rec.data, "Signed withdrawal copied");
  $("#back").onclick = pane;
}

async function sendSigned(rec, kept = true) {
  if (!S.evm) await connect();
  await ensureChain();
  say("Confirm in your wallet. It sends the signed withdrawal and pays its gas…");
  const h = await eth().request({ method: "eth_sendTransaction", params: [{ from: S.evm, to: CONTRACT, data: rec.data }] });
  if (kept) store.set(recKey(), { ...rec, tx: h });
  say(`Sent in ${txLink(h)}, waiting for Robinhood Chain…`);
  const rc = await waitTx(h);
  if (rc.status !== "0x1") throw new Error(`The transaction reverted (often too little gas): nothing changed and key #${rec.nonce} is still the vault's key. Send the same signed withdrawal again.`);
  const out = V.withdrawOutcome(rc, CONTRACT);
  await refresh();
  pane();
  if (out === "paid") say(`Done in ${txLink(h)}: ${units(rec.amount, rec.decimals, 6)} ${esc(rec.symbol)} went to ${esc(short(rec.to, 10, 8))}. The vault now uses key #${rec.nonce + 1}.`, "ok");
  else if (out === "rotated") say(`Done in ${txLink(h)}: the vault now uses key #${rec.nonce + 1}. Nothing moved.`, "ok");
  else say(`The signature was valid and key #${rec.nonce} is used up, but the payout did not go through (the token or the receiver refused it). The funds are still in the vault; sign again with key #${rec.nonce + 1}, to another receiver if needed. ${txLink(h)}`, "err");
}

// ---------- start ----------
async function boot() {
  if (!CONTRACT) return notDeployed();
  $("#netinfo").textContent = `Robinhood Chain ${CHAIN_ID} · ${short(CONTRACT, 8, 6)}${OVERRIDE ? " · rehearsal" : ""}`;
  S.tokens = tokenList();
  if (OVERRIDE) { $("#netpill").textContent = "rehearsal"; return gate(); }
  try {
    S.paused = word0(await ethCall(CONTRACT, V.encode.depositsPaused())) === 1n;
    $("#netpill").textContent = S.paused ? "deposits paused" : "deposits open";
    const sanc = S.tokens.find((t) => t.read);
    if (sanc) Object.assign(sanc, await tokenMeta(sanc.token).catch(() => ({})), { read: false });
  } catch { $("#netpill").textContent = "Robinhood Chain not answering"; }
  gate();
}
boot();
