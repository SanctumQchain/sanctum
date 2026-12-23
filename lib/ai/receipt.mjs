// SANCTUM Private AI: receipts. A receipt names the model (its fingerprint), the prompt and every setting, and the
// sha256 of the token ids the model wrote. Because the engine gives the same tokens on every machine
// (lib/ai/engine.mjs), anyone with the same model file can rerun a receipt and see whether the text is genuine.
//   out = sha256( u32le(token_0) || u32le(token_1) || ... ) over the generated ids, prompt excluded, hex
// Isomorphic: runs in a page, a Web Worker and Node.
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { generate, normalizeOptions } from "./engine.mjs";

export const RECEIPT_VERSION = 1;
const HEX64 = /^[0-9a-f]{64}$/;

/** sha256 hex of the token ids as u32 little-endian bytes. */
export function outOf(tokens) {
  const b = new Uint8Array(4 * tokens.length);
  const dv = new DataView(b.buffer);
  tokens.forEach((t, i) => {
    if (!Number.isInteger(t) || t < 0 || t > 0xffffffff) throw new RangeError(`token ${t} is not a u32`);
    dv.setUint32(4 * i, t, true);
  });
  return bytesToHex(sha256(b));
}

/** The receipt for a generation: pass the model fingerprint, the options it ran with and the generated ids. */
export function receiptOf({ root, opts = {}, tokens }) {
  if (typeof root !== "string" || !HEX64.test(root)) throw new TypeError("root must be the model fingerprint (64 hex)");
  if (!Array.isArray(tokens)) throw new TypeError("tokens must be an array of token ids");
  const o = normalizeOptions(opts);
  return { v: RECEIPT_VERSION, model: root, prompt: o.prompt, steps: o.steps, temperature: o.temperature, topp: o.topp, seed: o.seed, out: outOf(tokens) };
}

/** Reruns a receipt on `model` (whose fingerprint the caller has checked is `root`).
 *  { ok, text, reason }: text is what the model writes for these settings; reason says why a receipt fails. A
 *  receipt may carry the claimed `text`; then it must match too. */
export function checkReceipt(model, root, receipt) {
  const no = (reason, text = "") => ({ ok: false, text, reason });
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return no("not a receipt");
  if (receipt.v !== RECEIPT_VERSION) return no(`receipt version ${JSON.stringify(receipt.v)}, expected ${RECEIPT_VERSION}`);
  if (typeof receipt.model !== "string" || !HEX64.test(receipt.model)) return no("the receipt names no model fingerprint");
  if (receipt.model !== root) return no("the receipt is for another model");
  if (typeof receipt.out !== "string" || !HEX64.test(receipt.out)) return no("the receipt has no output hash");
  for (const k of ["prompt", "steps", "temperature", "topp", "seed"]) if (receipt[k] === undefined) return no(`the receipt has no ${k}`);
  if (receipt.text !== undefined && typeof receipt.text !== "string") return no("the receipt text is not a string");
  let res;
  try {
    res = generate(model, { prompt: receipt.prompt, steps: receipt.steps, temperature: receipt.temperature, topp: receipt.topp, seed: receipt.seed });
  } catch (e) {
    return no(`the settings are not valid: ${e.message}`);
  }
  if (outOf(res.tokens) !== receipt.out) return no("the model writes a different text for this prompt and these settings", res.text);
  if (receipt.text !== undefined && receipt.text !== res.text) return no("the text in the receipt is not what the model wrote", res.text);
  return { ok: true, text: res.text, reason: "" };
}
