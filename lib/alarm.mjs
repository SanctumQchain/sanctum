// The Q-day alarm: three public keys whose secret nobody holds.
//
// Each alarm key is a point made by hashing a fixed sentence onto a curve (RFC 9380 hash-to-curve), so no secret was
// ever chosen for it and nobody knows one. Signing for it means working out a discrete logarithm, which is exactly what
// a large quantum computer running Shor's algorithm would do. A valid signature is therefore public proof that the
// curve has fallen, and every SANCTUM node checks it the same way, with no one to trust.
//
//   wallets  secp256k1     the curve behind Bitcoin, Ethereum and Robinhood Chain wallet keys
//   spend    ristretto255  the curve behind SANCTUM spend keys and rings
//   supply   ristretto255  H, the second generator of SANCTUM amount commitments (log_G(H) opens them to any value)
//
// Proof: a Schnorr signature over a short note. e = SHA-512(tag || id || point || R || note) mod n, s = k + e·x,
// valid when s·G = R + e·P. A proof never reveals the secret, so firing an alarm hands nothing to anyone else.
//
// A practice key with a published secret lets anyone watch a proof being made and checked; it never changes a real
// alarm. These values are frozen: changing a sentence or a tag would make a different alarm.
import { ristretto255, ristretto255_hasher } from "@noble/curves/ed25519.js";
import { secp256k1, secp256k1_hasher } from "@noble/curves/secp256k1.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { H } from "./crypto.mjs";

const TAG = "SANCTUM q-day alarm v1";
const te = new TextEncoder();
export const NOTE_MAX = 200;

const CURVES = {
  secp256k1: { P: secp256k1.Point, n: secp256k1.Point.Fn.ORDER, enc: (p) => p.toBytes(true), hash: (s) => secp256k1_hasher.hashToCurve(te.encode(s), { DST: "SANCTUM-v1-ALARM-secp256k1" }) },
  ristretto255: { P: ristretto255.Point, n: ristretto255.Point.Fn.ORDER, enc: (p) => p.toBytes(), hash: (s) => ristretto255_hasher.hashToCurve(te.encode(s), { DST: "SANCTUM-v1-ALARM-ristretto255" }) },
};

const be = (b) => b.reduce((n, x) => (n << 8n) | BigInt(x), 0n);
const be32 = (n) => { const o = new Uint8Array(32); for (let i = 31; i >= 0; i--) { o[i] = Number(n & 0xffn); n >>= 8n; } return o; };
const cat = (...a) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const md = (x, n) => ((x % n) + n) % n;

const PRACTICE_SECRET = md(be(sha512(te.encode("SANCTUM q-day alarm practice key: this secret is public on purpose"))), CURVES.secp256k1.n);

export const ALARMS = [
  { id: "wallets", curve: "secp256k1", name: "Wallet keys", sentence: "SANCTUM q-day alarm: the secp256k1 wallet key nobody holds",
    covers: "The curve behind Bitcoin, Ethereum and Robinhood Chain wallets, $SANCQ1 on Robinhood Chain included.",
    fired: "A wallet key can be worked out from its public key. Every account that has ever sent a transaction is open to whoever did it." },
  { id: "spend", curve: "ristretto255", name: "SANCTUM spend keys", sentence: "SANCTUM q-day alarm: the ristretto255 spend key nobody holds",
    covers: "The curve behind SANCTUM spend keys and the ring of 16.",
    fired: "Spends on SANCTUM could be forged and the real member of a ring pointed out, so every node freezes transfers from the block that carries the proof. Receivers on sancq1 addresses and amounts stay sealed." },
  { id: "supply", curve: "ristretto255", name: "SANCTUM supply", generator: true, sentence: "SANCTUM amount generator",
    covers: "H, the second generator of every SANCTUM amount commitment. Knowing log_G(H) would let someone open a commitment to a different amount.",
    fired: "Amount commitments could be forged to make coins from nothing, so every node freezes transfers from the block that carries the proof. Amounts themselves stay hidden." },
].map((a) => Object.freeze({ ...a, point: a.generator ? H : CURVES[a.curve].hash(a.sentence) }));

export const PRACTICE = Object.freeze({ id: "practice", curve: "secp256k1", name: "Practice key", practice: true,
  sentence: "a key whose secret is published", secret: PRACTICE_SECRET, point: CURVES.secp256k1.P.BASE.multiply(PRACTICE_SECRET),
  covers: "Its secret is in the source code, so anyone can sign for it. Firing it changes nothing.", fired: "" });

const byId = (id) => (id === PRACTICE.id ? PRACTICE : ALARMS.find((a) => a.id === id));
export const alarmPointHex = (a) => bytesToHex(CURVES[a.curve].enc(a.point));

function challenge(a, Rb, note) {
  const c = CURVES[a.curve];
  return md(be(sha512(cat(te.encode(TAG), new Uint8Array([0]), te.encode(a.id), new Uint8Array([0]), c.enc(a.point), Rb, te.encode(note)))), c.n);
}

/** Make a proof for an alarm from its secret. Only possible for the practice key, or for whoever broke the curve. */
export function signAlarm(id, secret, note = "") {
  const a = byId(id);
  if (!a) throw new Error("unknown alarm");
  note = cleanNote(note);
  const c = CURVES[a.curve];
  const x = md(typeof secret === "bigint" ? secret : be(hexToBytes(String(secret).replace(/^0x/i, ""))), c.n);
  if (x === 0n || !c.P.BASE.multiply(x).equals(a.point)) throw new Error("this secret does not belong to the alarm key");
  let k = 0n;
  while (k === 0n) k = md(be(crypto.getRandomValues(new Uint8Array(64))), c.n);
  const Rb = c.enc(c.P.BASE.multiply(k));
  const s = md(k + challenge(a, Rb, note) * x, c.n);
  return { alarm: a.id, note, R: bytesToHex(Rb), s: bytesToHex(be32(s)) };
}

export function cleanNote(note) {
  const s = String(note ?? "").normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (s.length > NOTE_MAX) throw new Error(`the note is longer than ${NOTE_MAX} characters`);
  return s;
}

/** Check a proof: { ok, alarm, practice, reason }. Never throws. */
// The alarms that freeze SANCTUM spends when a block carries their proof (lib/chain.mjs): a signature for the spend
// key nobody holds means ring signatures can be forged, one for H means amounts can. The wallets alarm (secp256k1)
// concerns wallets on other chains and freezes nothing here.
export const FREEZES = Object.freeze(["spend", "supply"]);

export function verifyAlarm(proof) {
  try {
    const a = byId(proof?.alarm);
    if (!a) return { ok: false, reason: "unknown alarm" };
    const c = CURVES[a.curve];
    const note = cleanNote(proof.note);
    if (!/^[0-9a-f]+$/i.test(proof.R || "") || !/^[0-9a-f]{64}$/i.test(proof.s || "")) return { ok: false, alarm: a.id, reason: "malformed proof" };
    const Rb = hexToBytes(proof.R.toLowerCase());
    const R = c.P.fromBytes(Rb); // throws on bytes that are not a point
    if (R.equals(c.P.ZERO)) return { ok: false, alarm: a.id, reason: "malformed proof" };
    const s = be(hexToBytes(proof.s.toLowerCase()));
    if (s === 0n || s >= c.n) return { ok: false, alarm: a.id, reason: "malformed proof" };
    const e = challenge(a, Rb, note);
    const ok = c.P.BASE.multiply(s).equals(R.add(a.point.multiply(e)));
    return ok ? { ok: true, alarm: a.id, practice: !!a.practice, note } : { ok: false, alarm: a.id, reason: "the signature does not match the alarm key" };
  } catch (e) {
    return { ok: false, alarm: proof?.alarm, reason: /note/.test(e.message) ? e.message : "malformed proof" };
  }
}

/** A proof that looks right and is not: random R and s for a real alarm. For showing that a node refuses it. */
export function forgedAlarm(id = "wallets", note = "") {
  const a = byId(id), c = CURVES[a.curve];
  const r = md(be(crypto.getRandomValues(new Uint8Array(64))), c.n) || 1n;
  return { alarm: a.id, note: cleanNote(note), R: bytesToHex(c.enc(c.P.BASE.multiply(r))), s: bytesToHex(be32(md(be(crypto.getRandomValues(new Uint8Array(64))), c.n) || 1n)) };
}

/** The public description of every alarm (what /api/alarm lists). */
export const alarmList = () => [...ALARMS, PRACTICE].map((a) => ({
  id: a.id, curve: a.curve, name: a.name, practice: !!a.practice, point: alarmPointHex(a),
  madeFrom: a.generator ? `hash-to-curve of "${a.sentence}" (the amount generator H)` : a.practice ? "a secret published in lib/alarm.mjs" : `hash-to-curve of "${a.sentence}"`,
  covers: a.covers, ifFired: a.fired, ...(a.practice ? { secret: bytesToHex(be32(a.secret)) } : {}),
}));
