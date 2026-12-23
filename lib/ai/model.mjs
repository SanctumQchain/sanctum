// SANCTUM Private AI: the model file (.sanm) and its loader. Isomorphic: no Node APIs, runs in a page, a Web Worker
// and Node alike. tools/ai/convert.mjs writes the file; lib/ai/engine.mjs runs it.
//
// ---- SANM format, version 1 (all integers and floats little-endian) ----
//   offset  size   field
//   0       4      magic "SANM" (53 41 4E 4D)
//   4       4      u32 format version = 1
//   8       4      u32 header bytes H = 64 + 16 * N (header plus section table)
//   12      4      u32 dim                 model width (288 for stories15M)
//   16      4      u32 hidden_dim          feed-forward width (768)
//   20      4      u32 n_layers            (6)
//   24      4      u32 n_heads             (6)
//   28      4      u32 n_kv_heads          (6)
//   32      4      u32 vocab_size          (32000)
//   36      4      u32 seq_len             positions of context (256)
//   40      4      u32 group_size G        weights per int8 group (32)
//   44      4      u32 max_token_length    longest token in bytes (tokenizer)
//   48      4      u32 bos                 begin-of-sequence id, also the stop token (1)
//   52      4      u32 flags               bit 0: the classifier has its own weights ("cls.q"/"cls.s")
//   56      4      u32 N                   number of sections
//   60      4      f32 rms_eps             RMSNorm epsilon (1e-5 as float32)
//   64      16*N   section table, one entry per section: 8-byte ASCII name (NUL padded), u32 offset, u32 byte length
//   ...            sections; each starts at a multiple of 64 bytes, the gaps are zero bytes, the file ends at the end
//                  of the last section.
//
// Sections (kv_dim = dim * n_kv_heads / n_heads, head_size = dim / n_heads, L = n_layers):
//   meta      UTF-8 JSON: name, author, license, training data, source and the sha256 of both source files
//   tok.scr   f32[vocab]            merge score of each token
//   tok.off   u32[vocab + 1]        token i is the bytes tok.str[off[i] .. off[i+1])
//   tok.str   u8[]                  token bytes, concatenated (sentencepiece "▁" already turned into a space)
//   emb.q     i8[vocab * dim]       token embedding, row-major [token][dim]; also the classifier unless flags bit 0
//   emb.s     f32[vocab * dim / G]  one scale per group of G consecutive weights of a row
//   att.nrm   f32[L * dim]          RMSNorm weights before attention
//   wq.q/.s   i8[L * dim * dim]     query projection, per layer [out = dim][in = dim]
//   wk.q/.s   i8[L * kv_dim * dim]  key projection
//   wv.q/.s   i8[L * kv_dim * dim]  value projection
//   wo.q/.s   i8[L * dim * dim]     attention output projection
//   ffn.nrm   f32[L * dim]          RMSNorm weights before the feed-forward
//   w1.q/.s   i8[L * hidden * dim]  gate projection
//   w2.q/.s   i8[L * dim * hidden]  down projection
//   w3.q/.s   i8[L * hidden * dim]  up projection
//   out.nrm   f32[dim]              final RMSNorm weights
//   cls.q/.s  i8[vocab * dim]       classifier, only when flags bit 0 is set
//   rope.cos  f32[seq_len * head_size / 2]   RoPE cos(pos * freq_i), copied from the checkpoint's freq_cis_real
//   rope.sin  f32[seq_len * head_size / 2]   RoPE sin(pos * freq_i), copied from freq_cis_imag
//
// Quantization of a matrix (groups of G along the input dimension, so G must divide every row length):
//   m = max |w| over the group; s = float32(m / 127); q = s > 0 ? clamp(round(w / s), -127, 127) : 0.
//   The engine uses w = q * s. RMSNorm weights and the RoPE tables stay float32.
export const MAGIC = "SANM";
export const VERSION = 1;
export const HEADER_FIXED = 64;
export const SECTION_ENTRY = 16;
export const ALIGN = 64;
export const FLAG_SEPARATE_CLASSIFIER = 1;
export const MATRICES = ["wq", "wk", "wv", "wo", "w1", "w2", "w3"];

const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function fail(msg) { throw new Error(`model file: ${msg}`); }

/** Reads a .sanm file into a model the engine can run. `bytes` is a Uint8Array (a view is fine). Throws on any defect. */
export function loadModel(bytes) {
  if (!(bytes instanceof Uint8Array)) fail("expected a Uint8Array");
  if (bytes.length < HEADER_FIXED) fail(`only ${bytes.length} bytes, too short for a header`);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== MAGIC) fail(`not a SANCTUM model (magic "${magic.replace(/[^\x20-\x7e]/g, "?")}", expected "SANM")`);
  const version = dv.getUint32(4, true);
  if (version !== VERSION) fail(`format version ${version}, this engine reads version ${VERSION}`);
  const u = (o) => dv.getUint32(o, true);
  const headerBytes = u(8);
  const config = {
    dim: u(12), hiddenDim: u(16), nLayers: u(20), nHeads: u(24), nKvHeads: u(28), vocabSize: u(32), seqLen: u(36),
    groupSize: u(40), maxTokenLength: u(44), bos: u(48), flags: u(52), eps: dv.getFloat32(60, true),
  };
  const n = u(56);
  const c = config;
  if (headerBytes !== HEADER_FIXED + SECTION_ENTRY * n || headerBytes > bytes.length) fail(`bad header size ${headerBytes}`);
  if (!c.dim || !c.hiddenDim || !c.nLayers || !c.nHeads || !c.nKvHeads || !c.vocabSize || !c.seqLen || !c.groupSize) fail("zero in the config");
  if (c.dim % c.nHeads || c.nHeads % c.nKvHeads || (c.dim / c.nHeads) % 2) fail("heads do not divide the width");
  if (c.dim % c.groupSize || c.hiddenDim % c.groupSize) fail(`group size ${c.groupSize} does not divide the rows`);
  if (c.groupSize % 8) fail(`group size ${c.groupSize} is not a multiple of 8`);
  if (c.vocabSize < 259 || c.bos >= c.vocabSize || c.seqLen > 65536 || c.dim > 65536 || c.hiddenDim > 262144) fail("config out of range");
  if (!(c.eps > 0 && c.eps < 1)) fail("bad RMSNorm epsilon");
  c.headSize = c.dim / c.nHeads;
  c.kvDim = c.dim * c.nKvHeads / c.nHeads;
  c.kvMul = c.nHeads / c.nKvHeads;
  c.sharedClassifier = (c.flags & FLAG_SEPARATE_CLASSIFIER) === 0;

  // section table
  const sections = new Map();
  let end = headerBytes;
  for (let i = 0; i < n; i++) {
    const o = HEADER_FIXED + SECTION_ENTRY * i;
    let name = "";
    for (let j = 0; j < 8 && bytes[o + j]; j++) name += String.fromCharCode(bytes[o + j]);
    const off = u(o + 8), len = u(o + 12);
    if (sections.has(name)) fail(`section "${name}" twice`);
    if (off % ALIGN || off < end || off + len > bytes.length) fail(`section "${name}" out of place`);
    sections.set(name, { off, len });
    end = off + len;
  }
  if (end !== bytes.length) fail(`${bytes.length - end} stray bytes after the last section`);

  const L = c.nLayers, V = c.vocabSize, D = c.dim, Hd = c.hiddenDim, KV = c.kvDim, G = c.groupSize;
  const section = (name, len) => {
    const s = sections.get(name);
    if (!s) fail(`section "${name}" missing`);
    if (len !== undefined && s.len !== len) fail(`section "${name}" is ${s.len} bytes, expected ${len}`);
    return s;
  };
  const f32 = (name, count) => {
    const s = section(name, count * 4);
    if (LITTLE && (bytes.byteOffset + s.off) % 4 === 0) return new Float32Array(bytes.buffer, bytes.byteOffset + s.off, count);
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = dv.getFloat32(s.off + 4 * i, true);
    return out;
  };
  const u32 = (name, count) => {
    const s = section(name, count * 4);
    const out = new Uint32Array(count);
    for (let i = 0; i < count; i++) out[i] = dv.getUint32(s.off + 4 * i, true);
    return out;
  };
  const i8 = (name, count) => {
    const s = section(name, count);
    return new Int8Array(bytes.buffer, bytes.byteOffset + s.off, count);
  };
  const mat = (name, rows, cols) => {
    const count = rows * cols;
    return { q: i8(`${name}.q`, count), s: f32(`${name}.s`, count / G), rows, cols };
  };

  // tokenizer
  const scores = f32("tok.scr", V);
  const offs = u32("tok.off", V + 1);
  const str = section("tok.str");
  if (offs[0] !== 0 || offs[V] !== str.len) fail("token offsets do not cover tok.str");
  for (let i = 0; i < V; i++) {
    if (offs[i + 1] < offs[i] || offs[i + 1] - offs[i] > c.maxTokenLength) fail(`token ${i} has a bad length`);
  }
  const tokBytes = bytes.subarray(str.off, str.off + str.len);

  let meta = {};
  if (sections.has("meta")) {
    const m = sections.get("meta");
    try { meta = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(m.off, m.off + m.len))); } catch { fail("meta is not UTF-8 JSON"); }
  }

  const weights = {
    emb: mat("emb", V, D),
    attNorm: f32("att.nrm", L * D),
    wq: mat("wq", L * D, D), wk: mat("wk", L * KV, D), wv: mat("wv", L * KV, D), wo: mat("wo", L * D, D),
    ffnNorm: f32("ffn.nrm", L * D),
    w1: mat("w1", L * Hd, D), w2: mat("w2", L * D, Hd), w3: mat("w3", L * Hd, D),
    outNorm: f32("out.nrm", D),
    ropeCos: f32("rope.cos", c.seqLen * c.headSize / 2),
    ropeSin: f32("rope.sin", c.seqLen * c.headSize / 2),
  };
  weights.cls = c.sharedClassifier ? weights.emb : mat("cls", V, D);
  for (const name of ["emb", ...MATRICES, ...(c.sharedClassifier ? [] : ["cls"])]) {
    const s = weights[name].s;
    for (let i = 0; i < s.length; i++) if (!(s[i] >= 0 && s[i] < Infinity)) fail(`${name} has a bad scale at group ${i}`);
  }
  for (const name of ["attNorm", "ffnNorm", "outNorm", "ropeCos", "ropeSin"]) {
    const a = weights[name];
    for (let i = 0; i < a.length; i++) if (!(a[i] > -Infinity && a[i] < Infinity)) fail(`${name} is not finite at ${i}`);
  }

  return { format: VERSION, config, meta, tokenizer: { scores, offs, bytes: tokBytes }, weights, sizeBytes: bytes.length };
}
