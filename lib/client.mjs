// Browser entry: everything the wallet, explorer verifier and miner need, bundled into /vendor/sanctum.js.
export * from "./crypto.mjs";
export * from "./tx.mjs";
export * from "./params.mjs";
export { pickRing } from "./ring.mjs";
export * from "./qday.mjs";
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { hexToBytes, bytesToHex, randomBytes, scanOutput, keyImage } from "./crypto.mjs";

export const seedToWords = (seed) => entropyToMnemonic(seed, wordlist);
export function wordsToSeed(words) {
  const w = String(words).trim().toLowerCase().split(/\s+/).join(" ");
  if (!validateMnemonic(w, wordlist)) throw new Error("those 24 words do not form a valid seed");
  return mnemonicToEntropy(w, wordlist);
}
export const newSeed = () => randomBytes(32);

/** API output row → bytes form understood by scanOutput */
export function outFromApi(o) {
  return {
    P: hexToBytes(o.P), C: hexToBytes(o.C), vt: o.vt,
    R: o.R ? hexToBytes(o.R) : undefined, kem: o.kem ? hexToBytes(o.kem) : undefined,
    ek: o.ek ? hexToBytes(o.ek) : undefined, amount: o.amount ?? undefined, a: o.a ?? 0, m: o.m ? hexToBytes(o.m) : undefined,
  };
}

export function scanBatch(keys, rows) {
  const found = [];
  for (const o of rows) {
    const got = scanOutput(keys, outFromApi(o));
    if (got) found.push({ g: o.g, h: o.h, a: o.a ?? 0, ai: o.ai ?? o.g, v: got.v.toString(), ki: bytesToHex(keyImage(got.x, hexToBytes(o.P)).toBytes()), q: !!o.kem, cb: o.amount !== undefined, ...(got.memo ? { memo: bytesToHex(got.memo) } : {}) });
  }
  return found;
}

/** Every spent key image since height `from`, as [Map(ki -> height), pending list]. The node answers 5,000 at a time;
 *  stopping at the first page would show long-spent coins as spendable on a busy chain. */
export async function allKeyImages(get, from = 0) {
  const spent = new Map();
  let pending = [], h = from;
  for (;;) {
    const r = await get(`/api/keyimages?from=${h}`);
    for (const [ki, at] of r.keyImages) spent.set(ki, at);
    pending = r.pending || [];
    if (r.keyImages.length < 5000) return { spent, pending };
    const last = r.keyImages.at(-1)[1];
    h = last > h ? last : h + 1;
  }
}
