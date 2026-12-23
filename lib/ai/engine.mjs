// SANCTUM Private AI: the inference engine. Runs a .sanm model (lib/ai/model.mjs) entirely on this machine, in a page,
// a Web Worker or Node, with no Node APIs and no network. The forward pass and the tokenizer follow Andrej Karpathy's
// llama2.c run.c: RMSNorm (eps from the file, 1e-5), RoPE on q and k per head pair (tables from the file), multi-head
// attention with a causal mask over the KV cache, SwiGLU feed-forward w2(silu(w1 x) * w3 x), final RMSNorm, then
// logits = classifier . x. Generation stops on token 1 (BOS) or after `steps` positions.
//
// ---- Determinism: the same model, prompt and settings give the same tokens in every engine ----
// V8 (Chrome, Node), SpiderMonkey (Firefox) and JavaScriptCore (Safari) agree bit for bit because the engine uses only
// operations whose result ECMAScript pins down exactly:
//   * + - * / on Numbers (IEEE-754 binary64, round to nearest even; JavaScript never fuses a multiply and an add)
//   * square root (correctly rounded under IEEE-754; every engine compiles it to the hardware instruction)
//   * floor, ceil, round, trunc, abs, max, min, fround, imul and the integer operators | & ^ << >> >>>
//   * typed-array stores (a Float32Array store is the IEEE round-to-nearest-even conversion, an Int16Array store
//     takes an integer that is already in range)
//   * a fixed order for every sum (written out below), so no result depends on how a loop is scheduled.
// It never calls the transcendental functions of the Math object (exp, log, pow, sin, cos, tan, tanh, expm1, log1p,
// hypot, cbrt, atan, ...) nor the ** operator: the specification lets each engine approximate those its own way.
// Instead:
//   * exp(x) is computed here (expDet): k = round(x * INV_LN2); r = (x - k*LN2_HI) - k*LN2_LO (Cody-Waite, fdlibm
//     constants, k*LN2_HI is exact); exp(r) by the degree-11 Taylor polynomial in Horner form (|r| <= 0.347,
//     relative error < 1e-14); times 2^k from a table of exact powers of two. x < -708 gives 0, x > 708 is taken as 708.
//     It serves the attention softmax, the sampling softmax and SiLU.
//   * RoPE cos/sin are float32 tables stored in the model file (the checkpoint's own freq_cis tables).
// The sampler draws from a 32-bit xorshift (13, 17, 5) built from integer operators. The state starts as a
// splitmix-style mix of the 32-bit seed (never 0); each sampled token takes one step and coin = (state >>> 8) / 2^24.
// Greedy (temperature 0) takes the arg-max, the lowest id on a tie, and draws nothing. Top-p sorts the candidates by
// probability, high to low, and by id, low to high, on a tie: a total order, so any correct sort gives one answer.
//
// ---- Arithmetic of one step ----
//   Activations live in Float32Array (each store rounds to float32); sums run in binary64.
//   Matrix x vector, W int8 [d][n] with float32 scales s per group of G (32) along a row:
//     the input vector x is quantized per group g of G: m = max |x_j|; t_g = m / 32767; q_j = round(x_j * (32767 / m))
//     (t_g = 0 and q_j = 0 when m = 0), so |q_j| <= 32767 fits int16;
//     S_ig = sum over the group of w_ij * q_j  -- integers, exact whatever the order (|S| < 2^31), which is why the
//       kernel may split it into eight running sums;
//     out_i = sum over g = 0, 1, ... in that order, starting from 0, of S_ig * (s_ig * t_g); stored as float32.
//   RMSNorm: ss = sum_j x_j*x_j (j ascending); r = 1 / sqrt(ss / n + eps); out_j = w_j * (r * x_j).
//   Attention, per head: score_t = (sum_i q_i * k_ti, i ascending) / sqrt(head_size) for t = 0..pos; softmax by
//     max, then e_t = expDet(score_t - max), sum ascending, e_t / sum; out_i = sum_t e_t * v_ti, t ascending.
//   SiLU gate: h_i = (v * (1 / (1 + expDet(-v)))) * u_i with v = (w1 x)_i, u = w3 x.
//   Sampling: p_i = logit_i / temperature; softmax as above over all ids in ascending order; then llama2.c's
//     sample_mult (top-p 0 or 1) or sample_topp with cutoff (1 - topp) / (vocab - 1).
export const DEFAULTS = Object.freeze({ prompt: "", steps: 160, temperature: 0.8, topp: 0.9, seed: 1 });
export const MAX_PROMPT_CHARS = 1024;
export const MAX_TEMPERATURE = 2;

// ---------- exp from + - * / and an exact table of powers of two ----------
const P2 = new Float64Array(2045); // P2[k + 1022] = 2^k, k = -1022..1022, built by exact doubling and halving
P2[1022] = 1;
for (let i = 1; i <= 1022; i++) { P2[1022 + i] = P2[1021 + i] * 2; P2[1022 - i] = P2[1023 - i] * 0.5; }
const LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10, INV_LN2 = 1.44269504088896338700e+00;
const C2 = 1 / 2, C3 = 1 / 6, C4 = 1 / 24, C5 = 1 / 120, C6 = 1 / 720, C7 = 1 / 5040, C8 = 1 / 40320,
  C9 = 1 / 362880, C10 = 1 / 3628800, C11 = 1 / 39916800;

/** exp(x), the same bits in every JavaScript engine (see the header). */
export function expDet(x) {
  if (x < -708) return 0;
  if (x > 708) x = 708;
  const k = Math.round(x * INV_LN2);
  const r = (x - k * LN2_HI) - k * LN2_LO;
  const p = 1 + r * (1 + r * (C2 + r * (C3 + r * (C4 + r * (C5 + r * (C6 + r * (C7 + r * (C8 + r * (C9 + r * (C10 + r * C11))))))))));
  return p * P2[k + 1022];
}

// ---------- the sampler's random numbers ----------
function seedRng(seed) {
  let z = (seed + 0x9e3779b9) | 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  z ^= z >>> 16;
  return z === 0 ? 0x6d2b79f5 : z;
}
function stepRng(x) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return x; }

// ---------- tokenizer ----------
const UTF8_IN = new TextEncoder();
const UTF8_OUT = new TextDecoder("utf-8", { ignoreBOM: true });
const ONE_BYTE = Array.from({ length: 256 }, (_, b) => new Uint8Array([b]));
const tokCache = new WeakMap();

function hexDigit(c) {
  if (c >= 0x30 && c <= 0x39) return c - 0x30;
  if (c >= 0x41 && c <= 0x46) return c - 0x37;
  if (c >= 0x61 && c <= 0x66) return c - 0x57;
  return -1;
}
function tok(model) {
  let t = tokCache.get(model);
  if (t) return t;
  const { offs, bytes } = model.tokenizer, V = model.config.vocabSize;
  const strs = new Array(V), map = new Map();
  for (let i = 0; i < V; i++) {
    let s = "";
    for (let j = offs[i]; j < offs[i + 1]; j++) s += String.fromCharCode(bytes[j]);
    strs[i] = s;
    if (!map.has(s)) map.set(s, i);
  }
  t = { strs, map, space: map.get(" ") };
  tokCache.set(model, t);
  return t;
}

/** llama2.c encode: BOS (optional), a dummy-prefix space for non-empty text, UTF-8 code points looked up whole or as
 *  <0xXX> byte tokens, then repeatedly merge the adjacent pair whose merged token has the highest score (the leftmost
 *  pair on a tie). */
export function encode(model, text, { bos = true } = {}) {
  if (typeof text !== "string") throw new TypeError("encode: text must be a string");
  const t = tok(model), scores = model.tokenizer.scores;
  const b = UTF8_IN.encode(text);
  const ids = [];
  if (bos) ids.push(model.config.bos);
  if (b.length) {
    if (t.space === undefined) throw new Error("encode: the vocabulary has no space token");
    ids.push(t.space);
  }
  for (let i = 0; i < b.length;) {
    let j = i + 1;
    while (j < b.length && (b[j] & 0xc0) === 0x80 && j - i < 4) j++;
    let s = "";
    for (let k = i; k < j; k++) s += String.fromCharCode(b[k]);
    const id = t.map.get(s);
    if (id !== undefined) ids.push(id);
    else for (let k = i; k < j; k++) ids.push(b[k] + 3);
    i = j;
  }
  // merges: pair[i] is the token for ids[i] + ids[i+1] (or -1); only the pairs next to a merge change
  const pairOf = (a, c) => { const id = t.map.get(t.strs[a] + t.strs[c]); return id === undefined ? -1 : id; };
  const pair = [];
  for (let i = 0; i + 1 < ids.length; i++) pair.push(pairOf(ids[i], ids[i + 1]));
  for (;;) {
    let best = -1e10, at = -1;
    for (let i = 0; i < pair.length; i++) {
      const id = pair[i];
      if (id !== -1 && scores[id] > best) { best = scores[id]; at = i; }
    }
    if (at === -1) break;
    ids[at] = pair[at];
    ids.splice(at + 1, 1);
    pair.splice(at, 1);
    if (at > 0) pair[at - 1] = pairOf(ids[at - 1], ids[at]);
    if (at < pair.length) pair[at] = pairOf(ids[at], ids[at + 1]);
  }
  return ids;
}

/** The bytes token `token` stands for after `prevToken` (llama2.c decode: no leading space right after BOS, and an
 *  <0xXX> token is that raw byte). */
export function pieceBytes(model, prevToken, token) {
  const V = model.config.vocabSize;
  if (!Number.isInteger(token) || token < 0 || token >= V) throw new RangeError(`token ${token} is not in the vocabulary`);
  const { offs, bytes } = model.tokenizer;
  let a = offs[token];
  const e = offs[token + 1];
  if (prevToken === model.config.bos && a < e && bytes[a] === 0x20) a++;
  // sscanf(piece, "<0x%02hhX>"): "<0x" then one or two hex digits
  if (e - a >= 4 && bytes[a] === 0x3c && bytes[a + 1] === 0x30 && bytes[a + 2] === 0x78) {
    const h1 = hexDigit(bytes[a + 3]), h2 = e - a > 4 ? hexDigit(bytes[a + 4]) : -1;
    if (h1 >= 0) return ONE_BYTE[h2 >= 0 ? h1 * 16 + h2 : h1];
  }
  return bytes.subarray(a, e);
}

/** One token as text. A lone byte of a multi-byte character comes out as U+FFFD here; stream() and decode() join
 *  the bytes first, so they give the character. */
export function decodePiece(model, prevToken, token) {
  return UTF8_OUT.decode(pieceBytes(model, prevToken, token));
}

/** Text of a whole token list (the first token gives no text itself, it is the "previous" of the second). */
export function decode(model, tokens, prevToken = null) {
  const parts = [];
  let n = 0, prev = prevToken;
  for (let i = 0; i < tokens.length; i++) {
    if (prev !== null) { const p = pieceBytes(model, prev, tokens[i]); parts.push(p); n += p.length; }
    prev = tokens[i];
  }
  const all = new Uint8Array(n);
  for (let i = 0, o = 0; i < parts.length; o += parts[i].length, i++) all.set(parts[i], o);
  return UTF8_OUT.decode(all);
}

// ---------- the forward pass ----------
/** Buffers for one generation (KV cache included). Reuse across positions; make a new one per generation. */
export function newState(model) {
  const c = model.config;
  const maxIn = Math.max(c.dim, c.hiddenDim);
  const kv = c.nLayers * c.seqLen * c.kvDim;
  return {
    x: new Float32Array(c.dim), xb: new Float32Array(c.dim), xb2: new Float32Array(c.dim), q: new Float32Array(c.dim),
    hb: new Float32Array(c.hiddenDim), hb2: new Float32Array(c.hiddenDim),
    att: new Float64Array(c.seqLen), head: new Float64Array(c.headSize),
    keyCache: new Float32Array(kv), valueCache: new Float32Array(kv),
    xq: new Int16Array(maxIn), xs: new Float64Array(maxIn / c.groupSize),
    logits: new Float32Array(c.vocabSize), probs: new Float64Array(c.vocabSize), order: new Int32Array(c.vocabSize),
  };
}

function quantizeInput(x, n, G, xq, xs) {
  for (let g = 0, b = 0; b < n; g++, b += G) {
    const e = b + G;
    let m = 0;
    for (let j = b; j < e; j++) { const a = Math.abs(x[j]); if (a > m) m = a; }
    if (m > 0) {
      const inv = 32767 / m;
      xs[g] = m / 32767;
      for (let j = b; j < e; j++) xq[j] = Math.round(x[j] * inv);
    } else {
      xs[g] = 0;
      for (let j = b; j < e; j++) xq[j] = 0;
    }
  }
}

// out[outAt + i] = (W rows row0 .. row0+d-1) . x, x already quantized into xq/xs; n = row length, G | n, 8 | G
function matmul(out, outAt, xq, xs, W, row0, d, n, G) {
  const wq = W.q, ws = W.s, ng = n / G;
  let b = row0 * n, so = row0 * ng;
  for (let i = 0; i < d; i++) {
    let acc = 0;
    for (let g = 0, xb = 0; g < ng; g++, so++) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, s5 = 0, s6 = 0, s7 = 0;
      for (const e = xb + G; xb < e; xb += 8, b += 8) {
        s0 += wq[b] * xq[xb]; s1 += wq[b + 1] * xq[xb + 1]; s2 += wq[b + 2] * xq[xb + 2]; s3 += wq[b + 3] * xq[xb + 3];
        s4 += wq[b + 4] * xq[xb + 4]; s5 += wq[b + 5] * xq[xb + 5]; s6 += wq[b + 6] * xq[xb + 6]; s7 += wq[b + 7] * xq[xb + 7];
      }
      acc += (((s0 + s1) + (s2 + s3)) + ((s4 + s5) + (s6 + s7))) * (ws[so] * xs[g]);
    }
    out[outAt + i] = acc;
  }
}

function rmsnorm(o, x, w, wAt, n, eps) {
  let ss = 0;
  for (let j = 0; j < n; j++) ss += x[j] * x[j];
  const r = 1 / Math.sqrt(ss / n + eps);
  for (let j = 0; j < n; j++) o[j] = w[wAt + j] * (r * x[j]);
}

/** Runs token `token` at position `pos` through the model. With `wantLogits` the classifier fills st.logits (skip it
 *  for prompt tokens whose next token is known). Positions must be fed 0, 1, 2, ... into the same state. */
export function forward(model, st, token, pos, wantLogits = true) {
  const c = model.config, w = model.weights;
  const D = c.dim, Hd = c.hiddenDim, KV = c.kvDim, hs = c.headSize, G = c.groupSize, S = c.seqLen, eps = c.eps;
  const nH = c.nHeads, kvMul = c.kvMul;
  if (!Number.isInteger(pos) || pos < 0 || pos >= S) throw new RangeError(`position ${pos} is outside 0..${S - 1}`);
  if (!Number.isInteger(token) || token < 0 || token >= c.vocabSize) throw new RangeError(`token ${token} is not in the vocabulary`);
  const { x, xb, xb2, q, hb, hb2, att, head, keyCache, valueCache, xq, xs } = st;
  const sqrtHs = Math.sqrt(hs);

  // token embedding (int8 row times its group scales)
  const eq = w.emb.q, es = w.emb.s, e0 = token * D;
  for (let j = 0; j < D; j++) x[j] = eq[e0 + j] * es[Math.floor((e0 + j) / G)];

  const cosRow = pos * (hs / 2);
  for (let l = 0; l < c.nLayers; l++) {
    rmsnorm(xb, x, w.attNorm, l * D, D, eps);
    quantizeInput(xb, D, G, xq, xs);
    const loff = l * S * KV, kAt = loff + pos * KV;
    matmul(q, 0, xq, xs, w.wq, l * D, D, D, G);
    matmul(keyCache, kAt, xq, xs, w.wk, l * KV, KV, D, G);
    matmul(valueCache, kAt, xq, xs, w.wv, l * KV, KV, D, G);

    // RoPE: rotate each pair (i, i+1) of q, and of k while i < kv_dim
    const rc = w.ropeCos, rs = w.ropeSin;
    for (let i = 0; i < D; i += 2) {
      const f = cosRow + ((i % hs) >> 1), fr = rc[f], fi = rs[f];
      const q0 = q[i], q1 = q[i + 1];
      q[i] = q0 * fr - q1 * fi; q[i + 1] = q0 * fi + q1 * fr;
      if (i < KV) {
        const k0 = keyCache[kAt + i], k1 = keyCache[kAt + i + 1];
        keyCache[kAt + i] = k0 * fr - k1 * fi; keyCache[kAt + i + 1] = k0 * fi + k1 * fr;
      }
    }

    // causal multi-head attention over positions 0..pos
    for (let h = 0; h < nH; h++) {
      const qo = h * hs, kvo = loff + Math.floor(h / kvMul) * hs;
      let max = -Infinity;
      for (let t = 0; t <= pos; t++) {
        const ko = kvo + t * KV;
        let s = 0;
        for (let i = 0; i < hs; i++) s += q[qo + i] * keyCache[ko + i];
        s = s / sqrtHs;
        att[t] = s;
        if (s > max) max = s;
      }
      let sum = 0;
      for (let t = 0; t <= pos; t++) { const e = expDet(att[t] - max); att[t] = e; sum += e; }
      for (let t = 0; t <= pos; t++) att[t] = att[t] / sum;
      for (let i = 0; i < hs; i++) head[i] = 0;
      for (let t = 0; t <= pos; t++) {
        const a = att[t], vo = kvo + t * KV;
        for (let i = 0; i < hs; i++) head[i] += a * valueCache[vo + i];
      }
      for (let i = 0; i < hs; i++) xb[qo + i] = head[i];
    }
    quantizeInput(xb, D, G, xq, xs);
    matmul(xb2, 0, xq, xs, w.wo, l * D, D, D, G);
    for (let i = 0; i < D; i++) x[i] += xb2[i];

    // SwiGLU feed-forward
    rmsnorm(xb, x, w.ffnNorm, l * D, D, eps);
    quantizeInput(xb, D, G, xq, xs);
    matmul(hb, 0, xq, xs, w.w1, l * Hd, Hd, D, G);
    matmul(hb2, 0, xq, xs, w.w3, l * Hd, Hd, D, G);
    for (let i = 0; i < Hd; i++) { const v = hb[i]; hb[i] = (v * (1 / (1 + expDet(-v)))) * hb2[i]; }
    quantizeInput(hb, Hd, G, xq, xs);
    matmul(xb, 0, xq, xs, w.w2, l * D, D, Hd, G);
    for (let i = 0; i < D; i++) x[i] += xb[i];
  }
  rmsnorm(x, x, w.outNorm, 0, D, eps);
  if (wantLogits) {
    quantizeInput(x, D, G, xq, xs);
    matmul(st.logits, 0, xq, xs, w.cls, 0, c.vocabSize, D, G);
  }
  return st.logits;
}

// ---------- sampling ----------
function argmax(a, n) {
  let best = 0, v = a[0];
  for (let i = 1; i < n; i++) if (a[i] > v) { v = a[i]; best = i; }
  return best;
}

function sampleProbs(st, n, temperature, topp, coin) {
  const { logits, probs, order } = st;
  let max = -Infinity;
  for (let i = 0; i < n; i++) { const v = logits[i] / temperature; probs[i] = v; if (v > max) max = v; }
  let sum = 0;
  for (let i = 0; i < n; i++) { const e = expDet(probs[i] - max); probs[i] = e; sum += e; }
  for (let i = 0; i < n; i++) probs[i] = probs[i] / sum;
  if (topp <= 0 || topp >= 1) { // llama2.c sample_mult
    let cdf = 0;
    for (let i = 0; i < n; i++) { cdf += probs[i]; if (coin < cdf) return i; }
    return n - 1;
  }
  // llama2.c sample_topp
  const cutoff = (1 - topp) / (n - 1);
  let n0 = 0;
  for (let i = 0; i < n; i++) if (probs[i] >= cutoff) order[n0++] = i;
  if (n0 === 0) return argmax(probs, n);
  order.subarray(0, n0).sort((a, b) => (probs[b] - probs[a]) || (a - b));
  let cum = 0, last = n0 - 1;
  for (let i = 0; i < n0; i++) { cum += probs[order[i]]; if (cum > topp) { last = i; break; } }
  const r = coin * cum;
  let cdf = 0;
  for (let i = 0; i <= last; i++) { cdf += probs[order[i]]; if (r < cdf) return order[i]; }
  return order[last];
}

// ---------- options ----------
/** Fills in defaults and checks every setting; throws a RangeError/TypeError that says what is wrong. */
export function normalizeOptions(opts = {}, seqLen = Infinity) {
  if (opts === null || typeof opts !== "object") throw new TypeError("options must be an object");
  const pick = (k) => (opts[k] === undefined ? DEFAULTS[k] : opts[k]);
  const prompt = pick("prompt"), steps = pick("steps"), temperature = pick("temperature"), topp = pick("topp"), seed = pick("seed");
  if (typeof prompt !== "string") throw new TypeError("prompt must be a string");
  if (prompt.length > MAX_PROMPT_CHARS) throw new RangeError(`prompt is ${prompt.length} characters, the limit is ${MAX_PROMPT_CHARS}`);
  const top = Number.isFinite(seqLen) ? seqLen : 65536;
  if (!Number.isInteger(steps) || steps < 1 || steps > top) throw new RangeError(`steps must be an integer from 1 to ${top}`);
  if (typeof temperature !== "number" || !(temperature >= 0 && temperature <= MAX_TEMPERATURE)) throw new RangeError(`temperature must be a number from 0 to ${MAX_TEMPERATURE}`);
  if (typeof topp !== "number" || !(topp >= 0 && topp <= 1)) throw new RangeError("topp must be a number from 0 to 1");
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError("seed must be an integer from 0 to 4294967295");
  return { prompt, steps, temperature: temperature === 0 ? 0 : temperature, topp: topp === 0 ? 0 : topp, seed };
}

// ---------- generation ----------
/** Yields { token, text } for each generated token (the prompt's own tokens are not yielded). `steps` counts every
 *  position, prompt included, as in llama2.c; it must be 1..seq_len (a larger value is refused, not clamped, so a
 *  receipt has one spelling) and larger than the prompt's positions. `text` is the UTF-8 text the token completes
 *  (a byte that starts a multi-byte character gives "" and the byte that ends it gives the character). */
export function* stream(model, opts = {}) {
  const c = model.config, V = c.vocabSize;
  const o = normalizeOptions(opts, c.seqLen);
  const prompt = encode(model, o.prompt);
  if (prompt.length >= o.steps) throw new RangeError(`the prompt takes ${prompt.length} positions; steps (${o.steps}) must be larger to leave room for an answer`);
  const st = newState(model);
  const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
  let rng = seedRng(o.seed);
  let token = prompt[0];
  for (let pos = 0; pos < o.steps; pos++) {
    const forced = pos < prompt.length - 1;
    forward(model, st, token, pos, !forced);
    let next;
    if (forced) next = prompt[pos + 1];
    else if (o.temperature === 0) next = argmax(st.logits, V);
    else { rng = stepRng(rng); next = sampleProbs(st, V, o.temperature, o.topp, (rng >>> 8) / 16777216); }
    if (next === c.bos) break;
    if (!forced) yield { token: next, text: utf8.decode(pieceBytes(model, token, next), { stream: true }) };
    token = next;
  }
}

/** Runs stream() to the end: { text, tokens (generated ids), promptTokens (BOS included), opts (as used) }. */
export function generate(model, opts = {}) {
  const o = normalizeOptions(opts, model.config.seqLen);
  const tokens = [];
  for (const { token } of stream(model, o)) tokens.push(token);
  const promptTokens = encode(model, o.prompt);
  return { text: decode(model, tokens, promptTokens[promptTokens.length - 1]), tokens, promptTokens, opts: o };
}

