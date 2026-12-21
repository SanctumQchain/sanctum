// The Q-Day drill: what stays sealed when elliptic-curve secrets are no longer secret.
// Everything here runs on throwaway wallets made on the spot; nothing touches the chain or a real address.
import { keysFromSeed, randomBytes, decodeAddress, makeOutput, scanOutput, ml_kem768 } from "./crypto.mjs";

/** A throwaway wallet with `n` payments to its classic address and `n` to its quantum address, built by the same code
 *  that builds real transfers. Amounts are random, in atomic units of a coin with `decimals`. */
export function makeDrill({ n = 8, decimals = 2 } = {}) {
  const keys = keysFromSeed(randomBytes(32));
  const one = 10n ** BigInt(decimals);
  const pay = (kind) => Array.from({ length: n }, () => {
    const r = randomBytes(4);
    const v = (BigInt(r[0] | (r[1] << 8)) % 900n + 1n) * one + ((BigInt(r[2]) * 100n) / 256n) * (one / 100n);
    return { kind, v, out: makeOutput(decodeAddress(keys[kind]), v).out };
  });
  return { keys, payments: [...pay("classic"), ...pay("quantum")] };
}

/** What Q-day hands to someone who knows the address: every elliptic-curve secret of the wallet. The lattice key is
 *  not among them, so that place holds an unrelated one. */
export function afterQday(keys) {
  return { a: keys.a, b: keys.b, A: keys.A, B: keys.B, kemSk: ml_kem768.keygen(randomBytes(64)).secretKey };
}

/** Try a set of keys on every payment of a drill: the amount where it opens, null where it stays sealed. */
export const readPayments = (keys, payments) => payments.map((p) => scanOutput(keys, p.out)?.v ?? null);

/** What an address means for the day after Q-day. Pure text work: nothing leaves the caller. */
export function describeAddress(input) {
  const s = String(input ?? "").trim().replace(/\s+/g, "");
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) {
    return { kind: "evm", valid: true, sealed: false, title: "A public-chain address",
      receiver: "public already", amount: "public already", sender: "public already",
      note: "Balance and history can be read by anyone today, without a quantum computer. Once the account has sent a transaction its public key is on chain too, so after Q-day the account itself could be taken over." };
  }
  let d = null;
  try { d = decodeAddress(s); } catch {}
  if (d?.kind === "quantum") {
    return { kind: "quantum", valid: true, sealed: true, title: "A SANCTUM quantum address",
      receiver: "sealed (ML-KEM-768)", amount: "sealed", sender: "not sealed yet (needs Perigee)",
      note: "Who received a payment to this address, and how much, stays sealed after Q-day. Which ring member paid can be worked out by a quantum computer until Perigee replaces the ring." };
  }
  if (d?.kind === "classic") {
    return { kind: "classic", valid: true, sealed: false, title: "A SANCTUM classic address",
      receiver: "exposed to anyone who knows the address", amount: "exposed to anyone who knows the address", sender: "not sealed yet (needs Perigee)",
      note: "Private today, but payments to it are found with elliptic curves. Use the sancq1 address of the same wallet: it opens with the same 24 words." };
  }
  return { kind: "unknown", valid: false, sealed: false, title: "Not an address we recognise", receiver: "", amount: "", sender: "",
    note: "Paste a SANCTUM address (sancq1 or sanc1) or an EVM address (0x)." };
}
