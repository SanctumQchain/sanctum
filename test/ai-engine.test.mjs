// SANCTUM Private AI: the model file, the engine, the receipts. The engine must give the same tokens everywhere, so
// the goldens below are the contract: if one changes, every receipt ever written stops checking.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { manifestOf } from "../lib/ai/pieces.mjs";
import { loadModel } from "../lib/ai/model.mjs";
import { encode, decode, decodePiece, stream, generate, newState, forward, expDet, normalizeOptions } from "../lib/ai/engine.mjs";
import { receiptOf, checkReceipt, outOf } from "../lib/ai/receipt.mjs";

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const manifest = JSON.parse(readFileSync(at("models/stories15m.json"), "utf8"));
const file = new Uint8Array(readFileSync(at(`models/${manifest.file}`)));
const model = loadModel(file);
const ROOT = manifest.root;

const GREEDY = { prompt: "Once upon a time", temperature: 0, steps: 64 };
const GREEDY_TOKENS = [29892, 727, 471, 263, 2217, 7826, 4257, 365, 2354, 29889, 2296, 18012, 304, 1708, 5377, 297, 278, 6575, 845, 457, 29889, 3118, 2462, 29892, 1183, 4446, 263, 4802, 29892, 2654, 8287, 297, 278, 14744, 29889, 739, 471, 278, 6575, 29991, 2296, 2714, 372, 471, 577, 5051, 29889, 13, 29931, 2354, 5131, 304, 1708, 411, 278, 8287, 29892, 541, 372, 471];
const GREEDY_TEXT = ", there was a little girl named Lily. She loved to play outside in the sunshine. One day, she saw a big, red ball in the sky. It was the sun! She thought it was so pretty.\nLily wanted to play with the ball, but it was";
const SAMPLED = { prompt: "Once upon a time", temperature: 0.8, topp: 0.9, seed: 42, steps: 64 };
const SAMPLED_TOKENS = [29892, 727, 471, 263, 2217, 8023, 4257, 7870, 1357, 29889, 7870, 1357, 18012, 304, 1708, 411, 670, 304, 952, 29892, 7148, 670, 534, 2707, 29879, 29889, 3118, 2462, 29892, 7870, 1357, 29915, 29879, 5121, 18299, 2996, 975, 304, 1708, 29889, 18299, 4446, 7870, 1357, 29915, 29879, 534, 2707, 29879, 322, 4433, 565, 540, 1033, 1708, 411, 963, 2086, 29889, 7870];
const SAMPLED_TEXT = ", there was a little boy named Timmy. Timmy loved to play with his toys, especially his trucks. One day, Timmy's friend Billy came over to play. Billy saw Timmy's trucks and asked if he could play with them too. Tim";

test("model file: the fingerprint matches the manifest, the loader refuses damaged files", () => {
  const fp = manifestOf(file);
  assert.equal(fp.root, ROOT);
  assert.equal(fp.size, manifest.size);
  assert.deepEqual(fp.leaves, manifest.leaves);
  assert.equal(manifest.license, "MIT");
  assert.equal(manifest.by, "Andrej Karpathy");
  assert.match(manifest.quantized, /^int8, groups of 32$/);
  assert.ok(file.length > 16e6 && file.length < 18.5e6, `size ${file.length}`);
  const c = model.config;
  assert.deepEqual([c.dim, c.hiddenDim, c.nLayers, c.nHeads, c.nKvHeads, c.vocabSize, c.seqLen, c.groupSize], [288, 768, 6, 6, 6, 32000, 256, 32]);
  assert.equal(model.meta.license, "MIT");
  const broken = (edit) => { const b = file.slice(); edit(b); return b; };
  assert.throws(() => loadModel(broken((b) => { b[0] = 0x47; })), /not a SANCTUM model/);
  assert.throws(() => loadModel(broken((b) => { b[4] = 9; })), /format version 9/);
  assert.throws(() => loadModel(file.subarray(0, file.length - 100)), /section .* out of place|stray bytes/);
  assert.throws(() => loadModel(file.subarray(0, 40)), /too short/);
  assert.throws(() => loadModel([1, 2, 3]), /Uint8Array/);
  // a view at an odd offset still loads (float sections are copied when they are not aligned)
  const shifted = new Uint8Array(file.length + 1); shifted.set(file, 1);
  const m2 = loadModel(shifted.subarray(1));
  assert.deepEqual(generate(m2, { ...GREEDY, steps: 12 }).tokens, GREEDY_TOKENS.slice(0, 8));
});

test("the same settings give the same tokens; greedy matches the golden", () => {
  const a = generate(model, GREEDY), b = generate(loadModel(file), GREEDY);
  assert.deepEqual(a.tokens, b.tokens);
  assert.deepEqual(a.tokens, GREEDY_TOKENS);
  assert.equal(a.text, GREEDY_TEXT);
  assert.deepEqual(a.promptTokens, [1, 9038, 2501, 263, 931]);
  // greedy draws no random numbers: the seed does not matter
  assert.deepEqual(generate(model, { ...GREEDY, seed: 99, steps: 20 }).tokens, GREEDY_TOKENS.slice(0, 16));
});

test("sampled run (temperature 0.8, top-p 0.9, seed 42) matches the golden; stream and generate agree", () => {
  const got = [];
  let text = "";
  for (const y of stream(model, SAMPLED)) { got.push(y.token); text += y.text; }
  assert.deepEqual(got, SAMPLED_TOKENS);
  assert.equal(text, SAMPLED_TEXT);
  assert.equal(decode(model, got, 931), SAMPLED_TEXT);
  assert.notDeepEqual(generate(model, { ...SAMPLED, seed: 43, steps: 24 }).tokens, SAMPLED_TOKENS.slice(0, 20));
});

test("tokenizer: llama2.c test vectors, round trips, non-ASCII and byte fallback", () => {
  // the expected ids are the ones in karpathy/llama2.c test.c
  assert.deepEqual(encode(model, ""), [1]);
  assert.deepEqual(encode(model, "I believe the meaning of life is"), [1, 306, 4658, 278, 6593, 310, 2834, 338]);
  assert.deepEqual(encode(model, "Simply put, the theory of relativity states that "), [1, 3439, 17632, 1925, 29892, 278, 6368, 310, 14215, 537, 5922, 393, 29871]);
  assert.deepEqual(encode(model, "Translate English to French:\n\n        sea otter => loutre de mer\n        peppermint => menthe poivrée\n        plush girafe => girafe peluche\n        cheese =>"),
    [1, 4103, 9632, 4223, 304, 5176, 29901, 13, 13, 4706, 7205, 4932, 357, 1149, 301, 449, 276, 316, 2778, 13, 4706, 1236, 407, 837, 524, 1149, 6042, 354, 772, 440, 29878, 1318, 13, 4706, 715, 1878, 330, 3055, 1725, 1149, 330, 3055, 1725, 4639, 28754, 13, 4706, 923, 968, 1149]);
  assert.deepEqual(encode(model, "Once upon a time", { bos: false }), [9038, 2501, 263, 931]);
  for (const s of ["Once upon a time, there was a little girl named Lily.", "Hello, world! 123 + 456 = 579", "  two leading spaces and   inner   spaces",
    "line one\nline two\ttab", "café naïve façade", "Selamat pagi, dunia! Apa kabar?", "日本語のテキスト", "emoji 🙂🚀 and ✓", "Ελληνικά и русский", "\uFEFFbom first", ""]) {
    assert.equal(decode(model, encode(model, s)), s, JSON.stringify(s));
  }
  // an emoji has no token: four byte tokens <0xF0><0x9F><0x99><0x82> (id = byte + 3)
  assert.deepEqual(encode(model, "🙂", { bos: false }).slice(1), [0xf0 + 3, 0x9f + 3, 0x99 + 3, 0x82 + 3]);
  assert.equal(decodePiece(model, 1, 9038), "Once"); // no leading space right after BOS
  assert.equal(decodePiece(model, 5, 9038), " Once");
  assert.equal(decodePiece(model, 5, 13), "\n"); // <0x0A>
  assert.throws(() => encode(model, 42), /string/);
  assert.throws(() => decodePiece(model, 1, 32000), /vocabulary/);
});

test("options are checked", () => {
  assert.deepEqual(normalizeOptions({}), { prompt: "", steps: 160, temperature: 0.8, topp: 0.9, seed: 1 });
  const bad = [{ steps: 0 }, { steps: 257 }, { steps: 1.5 }, { steps: "160" }, { temperature: -0.1 }, { temperature: NaN }, { temperature: 2.5 },
    { topp: 1.1 }, { topp: -1 }, { seed: -1 }, { seed: 2 ** 32 }, { seed: 0.5 }, { prompt: 7 }, { prompt: "x".repeat(1025) }];
  for (const o of bad) assert.throws(() => generate(model, o), /must|limit/, JSON.stringify(o));
  assert.throws(() => generate(model, null), /object/);
  assert.throws(() => generate(model, { prompt: "Once upon a time", steps: 5 }), /steps \(5\) must be larger/);
  assert.deepEqual(generate(model, { prompt: "Once upon a time", steps: 6, temperature: 0 }).tokens, GREEDY_TOKENS.slice(0, 2));
  assert.ok(generate(model, { seed: 0xffffffff, steps: 3 }).tokens.length <= 3);
});

// comments out (strings kept, so a name hidden in a string still counts)
function code(src) {
  let out = "", q = null;
  for (let i = 0; i < src.length; i++) {
    const c = src[i], d = src[i + 1];
    if (q) { out += c; if (c === "\\") out += src[++i] ?? ""; else if (c === q) q = null; continue; }
    if (c === "/" && d === "/") { while (i < src.length && src[i] !== "\n") i++; out += "\n"; continue; }
    if (c === "/" && d === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? src.length : e + 1; out += " "; continue; }
    if (c === '"' || c === "'" || c === "`") q = c;
    out += c;
  }
  return out;
}
const ALLOWED = new Set(["sqrt", "floor", "ceil", "round", "trunc", "abs", "max", "min", "fround", "imul"]);
function forbidden(src) {
  const c = code(src), bad = [];
  for (const m of c.matchAll(/\bMath\s*\.\s*([A-Za-z_$][\w$]*)/g)) if (!ALLOWED.has(m[1])) bad.push(`Math.${m[1]}`);
  if (/\bMath\b(?!\s*\.)/.test(c)) bad.push("Math used other than Math.name");
  if (c.includes("**")) bad.push("** (exponentiation)");
  return bad;
}

test("static scan: the engine calls no implementation-approximated Math function", () => {
  // the scanner itself catches the patterns
  assert.deepEqual(forbidden("const a = Math.exp(1); // Math.exp\n"), ["Math.exp"]);
  assert.deepEqual(forbidden("const { cos } = Math;"), ["Math used other than Math.name"]);
  assert.deepEqual(forbidden("x = Math['pow'](2, 3)"), ["Math used other than Math.name"]);
  assert.deepEqual(forbidden("y = 2 ** 8;"), ["** (exponentiation)"]);
  assert.deepEqual(forbidden("/* Math.sin */ z = Math.sqrt(2) + Math.imul(3, 4)"), []);
  for (const f of ["lib/ai/engine.mjs", "lib/ai/model.mjs", "lib/ai/receipt.mjs"]) {
    assert.deepEqual(forbidden(readFileSync(at(f), "utf8")), [], f);
  }
});

test("deterministic exp is accurate", () => {
  let worst = 0;
  for (let x = -700; x <= 700; x += 0.01337) { const a = expDet(x), b = Math.exp(x); worst = Math.max(worst, Math.abs(a - b) / b); }
  assert.ok(worst < 1e-13, `relative error ${worst}`);
  assert.equal(expDet(0), 1);
  assert.equal(expDet(-1000), 0);
  assert.ok(Number.isFinite(expDet(1000)));
});

test("receipts: a genuine one checks; an edited prompt, seed, output or text does not", () => {
  const opts = { prompt: "The little robot", temperature: 0.8, topp: 0.9, seed: 7, steps: 24 };
  const r = generate(model, opts);
  const receipt = receiptOf({ root: ROOT, opts: r.opts, tokens: r.tokens });
  assert.deepEqual(Object.keys(receipt), ["v", "model", "prompt", "steps", "temperature", "topp", "seed", "out"]);
  assert.equal(receipt.out, outOf(r.tokens));
  const json = JSON.parse(JSON.stringify(receipt));
  const ok = checkReceipt(model, ROOT, json);
  assert.deepEqual(ok, { ok: true, text: r.text, reason: "" });
  assert.equal(checkReceipt(model, ROOT, { ...json, text: r.text }).ok, true);
  const fails = (rec, why) => { const v = checkReceipt(model, ROOT, rec); assert.equal(v.ok, false, why); assert.ok(v.reason, why); return v; };
  fails({ ...json, prompt: "The little robots" }, "prompt");
  fails({ ...json, seed: 8 }, "seed");
  fails({ ...json, temperature: 1.5 }, "temperature");
  fails({ ...json, out: json.out.replace(/^./, (ch) => (ch === "0" ? "1" : "0")) }, "out");
  assert.match(fails({ ...json, text: r.text + "!" }, "text").reason, /not what the model wrote/);
  assert.match(fails({ ...json, model: "ab".repeat(32) }, "model").reason, /another model/);
  assert.match(checkReceipt(model, ROOT, { ...json, steps: 999 }).reason, /not valid/);
  assert.equal(checkReceipt(model, ROOT, null).ok, false);
  assert.equal(checkReceipt(model, ROOT, { ...json, v: 2 }).ok, false);
  assert.throws(() => receiptOf({ root: "nope", opts, tokens: [] }), /fingerprint/);
});

// ---- quality: the int8 engine against a float32 reference (llama2.c run.c, written plainly, Math.exp allowed) ----
const SRC = at("models/src/stories15M.bin");
const STORY = `Once upon a time, in a small town near the sea, there lived a girl named Mia. Mia had a red kite that her grandpa made for her. Every morning she ran to the beach with her kite and her dog, Max. One windy day, the kite flew very high, higher than the birds. Mia laughed and held the string tight. But then the wind pulled hard and the string slipped from her hands. The kite flew away over the water. Mia was very sad and started to cry. Max barked and ran along the sand.
A kind fisherman saw the kite land on his boat. He rowed back to the shore and gave the kite to Mia. "Thank you!" said Mia with a big smile. The fisherman said, "Hold on tight next time, little one." Mia nodded and hugged her kite. From that day on, she tied the string around her wrist.`;

function refModel(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, 28);
  const [dim, hidden, L, nH, nKv, vraw, S] = Array.from({ length: 7 }, (_, i) => dv.getInt32(4 * i, true));
  const V = Math.abs(vraw), hs = dim / nH, kv = dim * nKv / nH;
  const f = new Float32Array(buf.buffer.slice(buf.byteOffset + 28, buf.byteOffset + buf.length));
  let p = 0; const take = (n) => f.subarray(p, (p += n));
  const w = { emb: take(V * dim), att: take(L * dim), wq: take(L * dim * dim), wk: take(L * kv * dim), wv: take(L * kv * dim), wo: take(L * dim * dim),
    ffn: take(L * dim), w1: take(L * hidden * dim), w2: take(L * dim * hidden), w3: take(L * hidden * dim), out: take(dim), cos: take(S * hs / 2), sin: take(S * hs / 2) };
  w.cls = vraw > 0 ? w.emb : take(V * dim);
  const F = (n) => new Float32Array(n);
  const s = { x: F(dim), xb: F(dim), xb2: F(dim), q: F(dim), hb: F(hidden), hb2: F(hidden), att: F(S), logits: F(V), kc: F(L * S * kv), vc: F(L * S * kv) };
  return { dim, hidden, L, nH, nKv, V, S, hs, kv, w, s };
}
function refMatmul(o, oo, x, w, wo, n, d) {
  for (let i = 0; i < d; i++) {
    const r = wo + i * n; let a = 0, b = 0, c = 0, e = 0;
    for (let j = 0; j < n; j += 4) { a += w[r + j] * x[j]; b += w[r + j + 1] * x[j + 1]; c += w[r + j + 2] * x[j + 2]; e += w[r + j + 3] * x[j + 3]; }
    o[oo + i] = (a + b) + (c + e);
  }
}
function refRms(o, x, w, wo, n) { let ss = 0; for (let j = 0; j < n; j++) ss += x[j] * x[j]; ss = 1 / Math.sqrt(ss / n + 1e-5); for (let j = 0; j < n; j++) o[j] = w[wo + j] * (ss * x[j]); }
function refForward(m, token, pos) {
  const { dim: D, hidden: H, hs, kv: KV, S, w, s } = m;
  s.x.set(w.emb.subarray(token * D, token * D + D));
  for (let l = 0; l < m.L; l++) {
    refRms(s.xb, s.x, w.att, l * D, D);
    const lo = l * S * KV, ka = lo + pos * KV;
    refMatmul(s.q, 0, s.xb, w.wq, l * D * D, D, D); refMatmul(s.kc, ka, s.xb, w.wk, l * KV * D, D, KV); refMatmul(s.vc, ka, s.xb, w.wv, l * KV * D, D, KV);
    for (let i = 0; i < D; i += 2) {
      const f = pos * hs / 2 + (i % hs) / 2, fr = w.cos[f], fi = w.sin[f];
      const q0 = s.q[i], q1 = s.q[i + 1]; s.q[i] = q0 * fr - q1 * fi; s.q[i + 1] = q0 * fi + q1 * fr;
      if (i < KV) { const k0 = s.kc[ka + i], k1 = s.kc[ka + i + 1]; s.kc[ka + i] = k0 * fr - k1 * fi; s.kc[ka + i + 1] = k0 * fi + k1 * fr; }
    }
    for (let h = 0; h < m.nH; h++) {
      const qo = h * hs, ko = lo + Math.floor(h / (m.nH / m.nKv)) * hs;
      let mx = -Infinity;
      for (let t = 0; t <= pos; t++) { let sc = 0; for (let i = 0; i < hs; i++) sc += s.q[qo + i] * s.kc[ko + t * KV + i]; sc /= Math.sqrt(hs); s.att[t] = sc; if (sc > mx) mx = sc; }
      let sum = 0; for (let t = 0; t <= pos; t++) { s.att[t] = Math.exp(s.att[t] - mx); sum += s.att[t]; }
      for (let t = 0; t <= pos; t++) s.att[t] /= sum;
      for (let i = 0; i < hs; i++) { let v = 0; for (let t = 0; t <= pos; t++) v += s.att[t] * s.vc[ko + t * KV + i]; s.xb[qo + i] = v; }
    }
    refMatmul(s.xb2, 0, s.xb, w.wo, l * D * D, D, D);
    for (let i = 0; i < D; i++) s.x[i] += s.xb2[i];
    refRms(s.xb, s.x, w.ffn, l * D, D);
    refMatmul(s.hb, 0, s.xb, w.w1, l * H * D, D, H); refMatmul(s.hb2, 0, s.xb, w.w3, l * H * D, D, H);
    for (let i = 0; i < H; i++) { const v = s.hb[i]; s.hb[i] = (v / (1 + Math.exp(-v))) * s.hb2[i]; }
    refMatmul(s.xb, 0, s.hb, w.w2, l * D * H, H, D);
    for (let i = 0; i < D; i++) s.x[i] += s.xb[i];
  }
  refRms(s.x, s.x, w.out, 0, D);
  refMatmul(s.logits, 0, s.x, w.cls, 0, D, m.V);
  return s.logits;
}
const argmax = (a) => { let b = 0; for (let i = 1; i < a.length; i++) if (a[i] > a[b]) b = i; return b; };

test("quality: int8 engine vs float32 reference, teacher-forced over 200 positions (top-1 agreement >= 0.9)", { skip: !existsSync(SRC) && "models/src/stories15M.bin is not here (it is gitignored)" }, (t) => {
  const ref = refModel(new Uint8Array(readFileSync(SRC)));
  const ids = encode(model, STORY);
  assert.ok(ids.length >= 201, `story is ${ids.length} tokens`);
  const st = newState(model);
  let agree = 0;
  const N = 200;
  for (let pos = 0; pos < N; pos++) {
    const r = argmax(refForward(ref, ids[pos], pos));
    const e = argmax(forward(model, st, ids[pos], pos, true));
    if (r === e) agree++;
  }
  const rate = agree / N;
  t.diagnostic(`top-1 agreement int8 vs float32: ${agree}/${N} = ${rate.toFixed(3)}`);
  assert.ok(rate >= 0.9, `agreement ${rate}`);
});
