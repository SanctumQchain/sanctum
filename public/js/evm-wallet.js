// Opening the SANCTUM wallet of a connected Robinhood Chain account, shared by the dashboard and the Bridge page:
// one signature of the account plus a password (lib/evm-wallet.mjs). Same account + same password = same wallet, on
// both pages and on any device. Nothing secret is stored: only the wallet's code, to catch a mistyped password.
import { esc, short, copy } from "/js/common.js";
import * as L from "/vendor/sanctum.js";
import { evmMessage, canonicalSig, passwordIssue, walletCode, MIN_PASSWORD } from "/vendor/evm-wallet.js";

export { walletCode };
const get = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch { return null; } };
const set = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const okKey = (a) => `sanctum.evm.ok.${a.toLowerCase()}`, recKey = (a) => `sanctum.evm.v2.${a.toLowerCase()}`;
/** Forget that this account was used in this browser. */
export const forgetEvm = (a) => { try { localStorage.removeItem(okKey(a)); localStorage.removeItem(recKey(a)); } catch {} };

// The signature is the same on every network, but the wallet's window names the one it is on, and another name there only
// confuses. So the wallet moves to Robinhood Chain first when it knows it; if it does not, or the visitor says no, the
// signing goes on as before.
const ROBINHOOD = "0x1237"; // 4663
async function onRobinhood(eth, say) {
  try {
    if (String(await eth.request({ method: "eth_chainId" })).toLowerCase() === ROBINHOOD) return;
    say?.("Switching your wallet to Robinhood Chain…");
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: ROBINHOOD }] });
  } catch { /* any network can sign */ }
}

const sign = async (eth, account) => {
  const sig = String(await eth.request({ method: "personal_sign", params: ["0x" + L.bytesToHex(L.utf8(evmMessage(account))), account] }));
  return { sig, key: L.bytesToHex(canonicalSig(sig)) };
};
export const signOnce = async (eth, account) => { await onRobinhood(eth); return (await sign(eth, account)).sig; };

const eye = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/></svg>';
export const pwField = (id, label, auto) => `<div class="field"><label for="${id}">${label}</label><div class="ew-pw"><input class="input" type="password" id="${id}" autocomplete="${auto}" autocapitalize="off" autocorrect="off" spellcheck="false"><button type="button" class="ew-eye" data-eye="${id}" aria-label="Show or hide the password">${eye}</button></div></div>`;
export const bindEyes = (root) => root.querySelectorAll("[data-eye]").forEach((b) => (b.onclick = () => { const i = root.querySelector("#" + b.dataset.eye); i.type = i.type === "password" ? "text" : "password"; b.classList.toggle("on", i.type === "text"); }));

/** Six words from the 2,048-word list: 66 bits, before the cost of Argon2id. */
function suggestion() {
  const w = L.seedToWords(L.newSeed()).split(" ").slice(0, 6);
  return w.join(" ");
}

/**
 * Asks for the signature and the password; resolves with { seed (hex), tag, old }, or null when the visitor goes back.
 *   eth, account  the connected wallet
 *   say(text)     status line while the wallet window is open
 *   call(msg)     the page's wallet worker
 *   shell(html)   puts a step on the page and returns its element
 *   allowOld      testnet only: wallets made before the password existed can still be opened
 */
export async function openEvmWallet({ eth, account, say, call, shell, allowOld = false }) {
  await onRobinhood(eth, say);
  say("Sign to open your SANCTUM wallet. It sends nothing and costs nothing.");
  const first = await sign(eth, account);
  // smart and passkey accounts sign differently every time; a wallet made from such a signature could never be opened
  // again, so the first time in this browser the signature is asked twice and compared
  const usedBefore = !!get(okKey(account));
  if (!usedBefore) {
    say("Sign once more: this checks that the wallet signs the same way every time.");
    if ((await sign(eth, account)).key !== first.key) throw new Error("This wallet signs differently each time (smart and passkey accounts do), so it cannot open a SANCTUM wallet. Use MetaMask, Rabby or OKX, or create a SANCTUM wallet with 24 words.");
    set(okKey(account), true);
  }
  const rec = get(recKey(account));
  const derive = (pw) => call({ type: "evm-seed", sig: first.sig, pw });
  const older = () => call({ type: "evm-seed", sig: first.sig, old: true }).then((r) => ({ seed: r.seed, tag: r.tag, old: true }));
  const user = `<input type="text" name="username" autocomplete="username" value="${esc(account.toLowerCase())}" hidden>`;
  const oldLink = allowOld ? `<button type="button" class="ew-link" id="ew-old">Open the older test wallet made without a password</button>` : "";

  return new Promise((resolve) => {
    const step = (html) => { const el = shell(html); bindEyes(el); const q = (s) => el.querySelector(s); q("#ew-back") && (q("#ew-back").onclick = () => resolve(null)); q("#ew-old") && (q("#ew-old").onclick = async () => resolve(await older())); return q; };
    const err = (q, t) => { q("#ew-msg").textContent = t; };
    const finish = (r) => { set(recKey(account), { tag: r.tag }); resolve({ seed: r.seed, tag: r.tag, old: false }); };
    const run = async (q, pw) => {
      const b = q("#ew-go"), label = b.textContent;
      b.disabled = true; b.textContent = "Opening…"; err(q, "");
      try { return await derive(pw); } catch (e) { err(q, e.message || String(e)); return null; } finally { b.disabled = false; b.textContent = label; }
    };

    const known = () => {
      const q = step(`<span class="cap">Wallet ${esc(walletCode(rec.tag))}</span><h2 class="h-m">Your SANCTUM password.</h2>
        <p class="g-p body">The second half of the key to this wallet, next to the signature of <span class="ew-nb">${esc(short(account, 6, 4))}</span>.</p>
        <form id="ew-f">${user}${pwField("ew-p", "SANCTUM password", "current-password")}</form>
        <p class="note err" id="ew-msg" role="alert"></p>
        <div class="g-btns btns"><button class="btn solid" id="ew-go" type="submit" form="ew-f">Open wallet</button><button class="btn" id="ew-back">Back</button></div>
        <button type="button" class="ew-link" id="ew-any" hidden>Open that other wallet instead</button>${oldLink}`);
      let other = null;
      const go = async (e) => {
        e?.preventDefault();
        q("#ew-any").hidden = true;
        const r = await run(q, q("#ew-p").value);
        if (!r) return;
        if (r.tag === rec.tag) return finish(r);
        other = r;
        err(q, `Not the password of wallet ${walletCode(rec.tag)}. It would open another wallet, ${walletCode(r.tag)}.`);
        q("#ew-any").hidden = false;
      };
      q("#ew-f").onsubmit = go; q("#ew-any").onclick = () => finish(other);
      q("#ew-p").focus();
    };

    const fresh = () => {
      const q = step(`<span class="cap">Second lock</span><h2 class="h-m">Add a password only you know.</h2>
        <p class="g-p body">${usedBefore && allowOld ? "Connected wallets now need a password too. " : ""}Your wallet is made from this account <b>and</b> this password. If the account key ever leaks, or is broken one day, the wallet still stays closed.</p>
        <form id="ew-f">${user}${pwField("ew-p", `New SANCTUM password · ${MIN_PASSWORD}+ characters`, "new-password")}${pwField("ew-p2", "Repeat it", "new-password")}</form>
        <div class="ew-sug"><button type="button" class="btn sm" id="ew-sg">Suggest a strong one</button><code id="ew-sv" hidden></code><button type="button" class="btn sm" id="ew-cp" hidden>Copy</button></div>
        <label class="check"><input type="checkbox" id="ew-ok"> I saved this password somewhere safe. Nobody can reset it, and without it the coins cannot be reached.</label>
        <p class="note err" id="ew-msg" role="alert"></p>
        <div class="g-btns btns"><button class="btn solid" id="ew-go" type="submit" form="ew-f">Continue</button><button class="btn" id="ew-back">Back</button></div>
        <button type="button" class="ew-link" id="ew-have">I already have a SANCTUM password for this account</button>${oldLink}`);
      q("#ew-sg").onclick = () => { const s = suggestion(); q("#ew-p").value = q("#ew-p2").value = s; q("#ew-sv").textContent = s; q("#ew-sv").hidden = q("#ew-cp").hidden = false; q("#ew-ok").checked = false; err(q, ""); };
      q("#ew-cp").onclick = () => copy(q("#ew-sv").textContent, "Password copied. Save it, then clear the clipboard");
      q("#ew-have").onclick = have;
      const go = async (e) => {
        e?.preventDefault();
        const pw = q("#ew-p").value, bad = passwordIssue(pw, account);
        if (bad) return err(q, bad);
        if (pw !== q("#ew-p2").value) return err(q, "The two passwords do not match.");
        if (!q("#ew-ok").checked) return err(q, "Confirm that you saved the password first.");
        const r = await run(q, pw);
        if (r) confirmCode(r, true);
      };
      q("#ew-f").onsubmit = go;
      q("#ew-p").focus();
    };

    const have = () => {
      const q = step(`<span class="cap">New browser</span><h2 class="h-m">Your SANCTUM password.</h2>
        <p class="g-p body">Type the password you chose for this account. The same account and password open the same wallet on any device.</p>
        <form id="ew-f">${user}${pwField("ew-p", "SANCTUM password", "current-password")}</form>
        <p class="note err" id="ew-msg" role="alert"></p>
        <div class="g-btns btns"><button class="btn solid" id="ew-go" type="submit" form="ew-f">Continue</button><button class="btn" id="ew-new">I have none yet</button></div>`);
      q("#ew-new").onclick = fresh;
      const go = async (e) => { e?.preventDefault(); const r = await run(q, q("#ew-p").value); if (r) confirmCode(r, false); };
      q("#ew-f").onsubmit = go;
      q("#ew-p").focus();
    };

    const confirmCode = (r, made) => {
      const q = step(`<span class="cap">Wallet code</span><div class="ew-code">${esc(walletCode(r.tag))}</div>
        <p class="g-p body">${made ? "Keep this code next to your password. On another device the same code means the password was typed right; a different code means it was not." : "Compare it with the code on your other device (Security, in the app). A different code means the password was mistyped, and this would be another, empty wallet."}</p>
        <div class="g-btns btns"><button class="btn solid" id="ew-go">${made ? "Open wallet" : "Same code, open"}</button><button class="btn" id="ew-again">${made ? "Change the password" : "Try the password again"}</button></div>`);
      q("#ew-go").onclick = () => finish(r);
      q("#ew-again").onclick = made ? fresh : have;
      q("#ew-go").focus();
    };

    rec?.tag ? known() : fresh();
  });
}
