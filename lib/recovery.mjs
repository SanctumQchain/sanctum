// Recovery after the q-day breaker: how an owner proves, with the 24 words alone, which frozen outputs are theirs.
// STATUS: the check below is implemented and tested; the claim transactions that would use it are specified in
// docs/PERIGEE.md and are not a consensus rule yet.
//
// Why the words work when elliptic curves do not: every SANCTUM key comes from the 32-byte seed through hashes
// (lib/crypto.mjs keysFromSeed: spend and view scalars are Hs(domain, seed), the ML-KEM key is derived from
// SHA-512(domain, seed)). A quantum computer that can take discrete logs learns the spend and view scalars from the
// public keys, but it cannot run a hash backwards to the seed. So "show the seed" is a proof of ownership that such a
// machine cannot fake. Showing it gives away the wallet's privacy, which is why recovery moves the coins to a new
// wallet in one step, and why the seed is only shown after a commitment to the claim is already in a block.
import { sha256 } from "@noble/hashes/sha2.js";
import { keysFromSeed, scanOutput, keyImage, enc, commit, utf8, concat, numToLe, equalBytes, decodeAddress, bytesToHex } from "./crypto.mjs";

/** Blocks between a claim's commitment and the block that may reveal it. */
export const RECOVERY_DELAY = 10;
const TAG = utf8("sanctum/claim v1");

/** The commitment that goes in a block first: it binds the seed, the new address and the outputs claimed, so whoever
 *  sees the seed revealed later cannot redirect the claim (their own commitment would be later). */
export function claimCommitment({ seed, dest, gidx }) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error("seed must be 32 bytes");
  decodeAddress(dest); // throws on a bad address
  const ids = [...gidx].sort((a, b) => a - b);
  if (new Set(ids).size !== ids.length || ids.some((g) => !Number.isSafeInteger(g) || g < 0)) throw new Error("output numbers must be distinct, whole and not negative");
  return bytesToHex(sha256(concat(TAG, seed, utf8(String(dest).trim().toLowerCase()), ...ids.map((g) => numToLe(BigInt(g), 8)))));
}

/**
 * Checks a revealed claim: every output must belong to the wallet of `seed`, must not have been spent before the freeze,
 * and must open to the amount the wallet reads. outputs: [{ gidx, out }] with `out` a parsed output (lib/tx.mjs parseTx).
 * isSpent(keyImageHex) says whether that key image is already on chain. Never throws.
 */
export function checkClaim({ seed, outputs, isSpent = () => false }) {
  try {
    if (!(seed instanceof Uint8Array) || seed.length !== 32) return { ok: false, reason: "seed must be 32 bytes" };
    if (!outputs.length) return { ok: false, reason: "no outputs claimed" };
    const keys = keysFromSeed(seed);
    let total = 0n;
    const keyImages = [];
    for (const { gidx, out } of outputs) {
      const s = scanOutput(keys, out);
      if (!s) return { ok: false, reason: `output ${gidx} does not belong to these words` };
      if (!equalBytes(enc(commit(s.mask, s.v)), out.C)) return { ok: false, reason: `output ${gidx} does not open to the amount it carries` };
      const ki = bytesToHex(enc(keyImage(s.x, out.P)));
      if (isSpent(ki)) return { ok: false, reason: `output ${gidx} was spent before the freeze` };
      keyImages.push(ki);
      total += s.v;
    }
    return { ok: true, total, keyImages };
  } catch (e) {
    return { ok: false, reason: String(e.message || e) };
  }
}
