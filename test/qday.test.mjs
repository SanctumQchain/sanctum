import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../lib/crypto.mjs";
import { makeDrill, afterQday, readPayments, describeAddress } from "../lib/qday.mjs";

test("Q-Day drill: elliptic-curve secrets open every classic payment and no quantum one; the owner opens all", () => {
  const { keys, payments } = makeDrill({ n: 8, decimals: 2 });
  const owner = readPayments(keys, payments), later = readPayments(afterQday(keys), payments);
  assert.deepEqual(owner, payments.map((p) => p.v));
  payments.forEach((p, i) => assert.equal(later[i], p.kind === "classic" ? p.v : null));
  assert.equal(later.filter((v) => v !== null).length, 8);
  assert.ok(payments.every((p) => p.v > 0n && (p.kind === "quantum" ? p.out.kem.length === 1088 : p.out.R.length === 32)));
});

test("address check: quantum, classic, public chain, nonsense", () => {
  const k = C.keysFromSeed(new Uint8Array(32).fill(5));
  assert.equal(describeAddress(k.quantum).sealed, true);
  assert.equal(describeAddress(` ${k.quantum.toUpperCase()} `).kind, "quantum");
  assert.equal(describeAddress(k.classic).sealed, false);
  assert.match(describeAddress(k.classic).note, /sancq1/);
  assert.equal(describeAddress("0x31b816c95f255b9560a414A7c2b8A1521101867d").kind, "evm");
  for (const bad of ["", null, "sancq1zzzz", "0x12", k.quantum.slice(0, -1), "hello"]) assert.equal(describeAddress(bad).valid, false);
  // the sender is never described as safe: that waits for Perigee
  for (const a of [k.quantum, k.classic]) assert.match(describeAddress(a).sender, /not sealed yet/);
});
