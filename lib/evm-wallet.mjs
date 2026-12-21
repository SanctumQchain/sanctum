// SANCTUM wallet of a connected Robinhood Chain (EVM) account: signature + password.
//
// A wallet made from the signature alone is only as strong as the EVM key: the signature is deterministic (RFC 6979),
// so whoever holds that key, or computes it one day from the account's public key, can make the same signature and
// with it the whole SANCTUM seed, ML-KEM key included. The password closes that: it never leaves the browser, it is
// on no chain, and each guess costs a full Argon2id run.
//
//   sig64 = r || low-s            (the recovery byte is dropped: wallets encode it differently)
//   salt  = sha256("sanctum/evm-wallet/v2/salt" || sig64)
//   k     = Argon2id(password, salt, 64 MiB, 3 passes, 4 lanes, 32 bytes)     (RFC 9106, second recommended option)
//   seed  = sha256("sanctum/evm-wallet/v2/seed" || k || sig64)
//
// These values are frozen: changing any of them would open a different wallet for everybody.
import { argon2id } from "hash-wasm";
import { sha256 } from "@noble/hashes/sha2.js";
import { hexToBytes, concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export const EVM_KDF = { memorySize: 65_536, iterations: 3, parallelism: 4, hashLength: 32 };
export const MIN_PASSWORD = 12;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n; // secp256k1 order

export const evmMessage = (account) => `SANCTUM wallet\n\nSign to open the SANCTUM wallet that belongs to this Robinhood Chain account. Signing sends nothing and costs nothing.\n\nAccount: ${String(account).toLowerCase()}`;

/** r || low-s of an ECDSA signature, from the 65-byte form or the 64-byte compact form (EIP-2098). */
export function canonicalSig(sigHex) {
  const b = hexToBytes(String(sigHex).replace(/^0x/i, "").toLowerCase());
  // smart accounts answer with a longer, contract-specific blob: nothing a wallet can be rebuilt from
  if (b.length !== 65 && b.length !== 64) throw new Error("This account does not sign with a plain key (smart and passkey accounts do not), so it cannot open a SANCTUM wallet. Use another account, or create a SANCTUM wallet with 24 words.");
  const out = b.slice(0, 64);
  if (b.length === 64) out[32] &= 0x7f;
  let s = 0n, r = 0n;
  for (let i = 0; i < 32; i++) { r = (r << 8n) | BigInt(out[i]); s = (s << 8n) | BigInt(out[32 + i]); }
  if (r === 0n || r >= N || s === 0n || s >= N) throw new Error("The wallet returned an invalid signature.");
  if (s > N / 2n) { s = N - s; for (let i = 63; i >= 32; i--) { out[i] = Number(s & 0xffn); s >>= 8n; } }
  return out;
}

/** One spelling per password: same characters on every keyboard, no stray spaces from a paste. */
export const normalPassword = (pw) => String(pw ?? "").normalize("NFKC").trim().replace(/\s+/gu, " ");

/** Why a new password is too weak, or "" when it will do. */
export function passwordIssue(pw, account = "") {
  const p = normalPassword(pw), low = p.toLowerCase();
  if (p.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  const acct = String(account).toLowerCase().replace(/^0x/, "");
  if (acct && low.replace(/^0x/, "").length >= 6 && acct.includes(low.replace(/^0x/, ""))) return "Do not use your account address.";
  if (/^[\d\s.\-/]+$/.test(p)) return "Digits alone are easy to guess. Add words or letters.";
  if (new Set(low.replace(/\s/g, "")).size < 6) return "Too repetitive. Use more different characters.";
  let rest = low.replace(/pass ?word|sanctum|metamask|rabby|robinhood|qwerty(uiop)?|asdf(ghjkl)?|letmein|iloveyou|admin|welcome|bitcoin|ethereum|crypto|wallet/g, "");
  const seq = "abcdefghijklmnopqrstuvwxyz 01234567890 zyxwvutsrqponmlkjihgfedcba 09876543210";
  for (let i = 0; i + 4 <= rest.length;) { let n = 4; if (!seq.includes(rest.slice(i, i + 4))) { i++; continue; } while (i + n < rest.length && seq.includes(rest.slice(i, i + n + 1))) n++; rest = rest.slice(0, i) + rest.slice(i + n); }
  if (rest.replace(/[^\p{L}\p{N}]/gu, "").length < 8) return "Too easy to guess. Take the suggested one, or mix a few unrelated words.";
  return "";
}

/** Seed of the wallet that belongs to (account signature, password). */
export async function evmSeed(sigHex, password) {
  const sig = canonicalSig(sigHex), pw = normalPassword(password);
  if (!pw) throw new Error("Enter your SANCTUM password.");
  const salt = sha256(concatBytes(utf8ToBytes("sanctum/evm-wallet/v2/salt"), sig));
  const k = await argon2id({ password: pw, salt, ...EVM_KDF, outputType: "binary" });
  const seed = sha256(concatBytes(utf8ToBytes("sanctum/evm-wallet/v2/seed"), k, sig));
  k.fill(0);
  return seed;
}

/** The first form (testnet, December 2026): signature only. Kept so old test wallets still open; never made again. */
export const evmSeedV1 = (sigHex) => sha256(concatBytes(utf8ToBytes("sanctum/evm-wallet/v1"), hexToBytes(String(sigHex).replace(/^0x/i, ""))));

/** Short code people compare between devices: a mistyped password opens another, empty wallet with another code. */
export const walletCode = (tag) => String(tag).slice(0, 8).toUpperCase().replace(/^(.{4})/, "$1 ");
