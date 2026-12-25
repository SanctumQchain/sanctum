import test from "node:test";
import assert from "node:assert/strict";
import { TOY, toyKey, shorDistribution, measure, solve, powmod } from "../lib/shor.mjs";

test("Shor simulation: probabilities sum to 1 and every possible outcome lies on d = c·x (mod 16)", () => {
  for (let x = 1; x < TOY.r; x++) {
    const h = powmod(TOY.g, x, TOY.p), prob = shorDistribution(h);
    const sum = prob.reduce((s, v) => s + v, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `sum ${sum}`);
    for (let c = 0; c < TOY.r; c++) for (let d = 0; d < TOY.r; d++) {
      const v = prob[c * TOY.r + d];
      if (d === (c * x) % TOY.r) assert.ok(Math.abs(v - 1 / TOY.r) < 1e-9);
      else assert.ok(v < 1e-12);
    }
  }
});

test("Shor simulation: measuring and solving finds the secret of a toy key", () => {
  let seed = 0.4242;
  const rand = () => (seed = (seed * 9301 + 0.49297) % 1);
  for (let k = 0; k < 20; k++) {
    const key = toyKey(rand), prob = shorDistribution(key.h);
    let found = null, shots = 0;
    while (found === null && shots < 60) { shots++; found = solve(measure(prob, rand), key.h).x; }
    assert.equal(found, key.x);
  }
  assert.equal(TOY.qubits, 13);
  assert.equal(solve({ c: 2, d: 4 }, 13).x, null);
  assert.match(solve({ c: 0, d: 0 }, 13).why, /says nothing/);
});
