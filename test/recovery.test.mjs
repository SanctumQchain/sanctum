import test from "node:test";
import assert from "node:assert/strict";
import { claimCommitment, checkClaim } from "../lib/recovery.mjs";
import { keysFromSeed, makeOutput, decodeAddress } from "../lib/crypto.mjs";
import { COIN } from "../lib/params.mjs";

const seedA = new Uint8Array(32).fill(3), seedB = new Uint8Array(32).fill(4);
const alice = keysFromSeed(seedA), bob = keysFromSeed(seedB), fresh = keysFromSeed(new Uint8Array(32).fill(9));
const outs = [
  { gidx: 5, out: makeOutput(decodeAddress(alice.quantum), 3n * COIN).out },
  { gidx: 9, out: makeOutput(decodeAddress(alice.classic), 2n * COIN).out },
  { gidx: 12, out: makeOutput(decodeAddress(alice.quantum), 7n, { coinbase: true }).out },
];

test("recovery: the 24 words alone prove which frozen outputs are yours, quantum and classic addresses alike", () => {
  const r = checkClaim({ seed: seedA, outputs: outs });
  assert.equal(r.ok, true);
  assert.equal(r.total, 5n * COIN + 7n);
  assert.equal(r.keyImages.length, 3);
  assert.equal(new Set(r.keyImages).size, 3);
});

test("recovery: someone else's words, an output spent before the freeze, or a tampered output are refused", () => {
  assert.equal(checkClaim({ seed: seedB, outputs: outs }).reason, "output 5 does not belong to these words");
  const spentKi = checkClaim({ seed: seedA, outputs: [outs[1]] }).keyImages[0];
  assert.equal(checkClaim({ seed: seedA, outputs: outs, isSpent: (k) => k === spentKi }).reason, "output 9 was spent before the freeze");
  const bent = { gidx: 5, out: { ...outs[0].out, C: makeOutput(decodeAddress(alice.quantum), 1n).out.C } };
  assert.match(checkClaim({ seed: seedA, outputs: [bent] }).reason, /output 5 does not open|output 5 does not belong/);
  assert.equal(checkClaim({ seed: seedA, outputs: [] }).reason, "no outputs claimed");
});

test("recovery: the commitment binds the words, the new address and the outputs, in any order", () => {
  const c = claimCommitment({ seed: seedA, dest: fresh.quantum, gidx: [12, 5, 9] });
  assert.match(c, /^[0-9a-f]{64}$/);
  assert.equal(claimCommitment({ seed: seedA, dest: fresh.quantum, gidx: [5, 9, 12] }), c);
  assert.notEqual(claimCommitment({ seed: seedA, dest: bob.quantum, gidx: [5, 9, 12] }), c); // redirected
  assert.notEqual(claimCommitment({ seed: seedB, dest: fresh.quantum, gidx: [5, 9, 12] }), c);
  assert.notEqual(claimCommitment({ seed: seedA, dest: fresh.quantum, gidx: [5, 9] }), c);
  assert.throws(() => claimCommitment({ seed: seedA, dest: fresh.quantum, gidx: [5, 5] }), /distinct/);
  assert.throws(() => claimCommitment({ seed: seedA, dest: "nope", gidx: [5] }));
});
