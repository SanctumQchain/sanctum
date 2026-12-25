// Shor's algorithm for the discrete logarithm, simulated on a toy key small enough for a laptop.
//
// The key: a secret x and a public h = g^x mod p, in the group of p = 17 (16 elements, g = 3 generates it). Wallet keys
// rest on the same problem, in an elliptic-curve group of about 2^256 elements.
//
// The circuit: two 4-qubit registers a and b in equal superposition, a 5-qubit register that receives f(a, b) =
// g^a · h^b mod p, then a quantum Fourier transform on a and b, then a measurement of (c, d). Every outcome that can
// occur satisfies d ≡ c·x (mod 16), so an outcome with c odd gives x = d · c⁻¹ (mod 16).
//
// The simulation is exact: the 13-qubit state has 2^13 = 8,192 amplitudes; after f, it splits into one block per
// value of the third register, and each block is Fourier-transformed separately. Probabilities add over the blocks.
export const TOY = Object.freeze({ p: 17, g: 3, r: 16, bits: 4, qubits: 4 + 4 + 5 });

const powmod = (b, e, m) => { let r = 1; b %= m; while (e > 0) { if (e & 1) r = (r * b) % m; b = (b * b) % m; e >>= 1; } return r; };
const inv = (a, m) => { for (let i = 1; i < m; i++) if ((a * i) % m === 1) return i; return null; };
export { powmod };

/** A fresh toy key. `rand()` gives a float in [0, 1). */
export function toyKey(rand = Math.random, t = TOY) {
  const x = 1 + Math.floor(rand() * (t.r - 1));
  return { x, h: powmod(t.g, x, t.p) };
}

/** The probability of every measurement (c, d), as a flat array: index c * r + d. */
export function shorDistribution(h, t = TOY) {
  const { p, g, r } = t;
  const hi = []; // h^b
  for (let b = 0; b < r; b++) hi.push(powmod(h, b, p));
  const blocks = new Map(); // f value -> list of (a, b)
  for (let a = 0; a < r; a++) {
    const ga = powmod(g, a, p);
    for (let b = 0; b < r; b++) {
      const w = (ga * hi[b]) % p;
      if (!blocks.has(w)) blocks.set(w, []);
      blocks.get(w).push([a, b]);
    }
  }
  const prob = new Float64Array(r * r);
  const k = (2 * Math.PI) / r;
  for (const pts of blocks.values()) {
    for (let c = 0; c < r; c++) for (let d = 0; d < r; d++) {
      let re = 0, im = 0;
      for (const [a, b] of pts) { const th = k * ((a * c + b * d) % r); re += Math.cos(th); im += Math.sin(th); }
      // 1/r from the uniform start (r·r states), 1/r from the two r-point transforms
      prob[c * r + d] += (re * re + im * im) / (r * r * r * r);
    }
  }
  return prob;
}

/** Draw one measurement from a distribution. */
export function measure(prob, rand = Math.random, t = TOY) {
  let u = rand(), i = 0;
  for (; i < prob.length - 1; i++) { u -= prob[i]; if (u < 0) break; }
  return { c: Math.floor(i / t.r), d: i % t.r };
}

/** What one measurement says about the secret: x, or why this shot does not pin it down. */
export function solve({ c, d }, h, t = TOY) {
  const ci = inv(c % t.r, t.r);
  if (ci === null) return { x: null, why: c === 0 ? "c = 0 says nothing about the key" : `c = ${c} is even, so it has no inverse mod ${t.r}` };
  const x = (d * ci) % t.r;
  return powmod(t.g, x, t.p) === h ? { x, why: `x = d · c⁻¹ = ${d} · ${ci} mod ${t.r} = ${x}, and ${t.g}^${x} mod ${t.p} = ${h}` } : { x: null, why: "the candidate does not match the public key" };
}
