#!/usr/bin/env node
// Converts one of Andrej Karpathy's story models (llama2.c legacy checkpoint, float32: stories15M, stories110M) and the
// llama2.c tokenizer into one SANCTUM model file: models/<name>.sanm (format: lib/ai/model.mjs) plus its manifest
// models/<name>.json, <name> in lower case.
//   node tools/ai/convert.mjs [--model stories15M]
//   node tools/ai/convert.mjs [--src models/src] [--out models]
// Reproducible: the same inputs give byte-identical output (no timestamps, no randomness, fixed key order), so the
// fingerprint in the manifest is the same on every machine. The written file is loaded back and checked before
// anything is saved.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { manifestOf } from "../../lib/ai/pieces.mjs";
import { loadModel, MAGIC, VERSION, HEADER_FIXED, SECTION_ENTRY, ALIGN, FLAG_SEPARATE_CLASSIFIER } from "../../lib/ai/model.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const SRC = resolve(ROOT, arg("--src", "models/src"));
const OUT = resolve(ROOT, arg("--out", "models"));
const GROUP = 32;
const EPS = 1e-5;

const sha256hex = (b) => createHash("sha256").update(b).digest("hex");

// ---- read the llama2.c checkpoint ----
const MODEL = arg("--model", "stories15M");
if (!/^stories\d+[MK]$/.test(MODEL)) throw new Error(`unknown model ${MODEL}`);
const BASE = MODEL.toLowerCase();
const ckptBytes = readFileSync(join(SRC, `${MODEL}.bin`));
const tokBytes = readFileSync(join(SRC, "tokenizer.bin"));
const hdr = new DataView(ckptBytes.buffer, ckptBytes.byteOffset, 28);
const [dim, hidden, L, nHeads, nKv, vocabRaw, seqLen] = Array.from({ length: 7 }, (_, i) => hdr.getInt32(4 * i, true));
const shared = vocabRaw > 0;
const V = Math.abs(vocabRaw);
const hs = dim / nHeads, kvDim = dim * nKv / nHeads;
const floats = new Float32Array(ckptBytes.buffer.slice(ckptBytes.byteOffset + 28, ckptBytes.byteOffset + ckptBytes.length));
let at = 0;
const take = (n) => { const a = floats.subarray(at, at + n); if (a.length !== n) throw new Error("checkpoint is truncated"); at += n; return a; };
const W = {
  emb: take(V * dim), attNorm: take(L * dim),
  wq: take(L * dim * dim), wk: take(L * kvDim * dim), wv: take(L * kvDim * dim), wo: take(L * dim * dim),
  ffnNorm: take(L * dim), w1: take(L * hidden * dim), w2: take(L * dim * hidden), w3: take(L * hidden * dim),
  outNorm: take(dim), ropeCos: take(seqLen * hs / 2), ropeSin: take(seqLen * hs / 2),
};
if (!shared) W.cls = take(V * dim);
if (at !== floats.length) throw new Error(`checkpoint has ${floats.length - at} floats left over`);
if (dim % GROUP || hidden % GROUP) throw new Error(`group ${GROUP} does not divide ${dim} / ${hidden}`);

// ---- read the llama2.c tokenizer ----
const tdv = new DataView(tokBytes.buffer, tokBytes.byteOffset, tokBytes.byteLength);
const maxTokenLength = tdv.getInt32(0, true);
const scores = new Float32Array(V), offs = new Uint32Array(V + 1), pieces = [];
let tp = 4, total = 0;
for (let i = 0; i < V; i++) {
  scores[i] = tdv.getFloat32(tp, true); const len = tdv.getInt32(tp + 4, true); tp += 8;
  pieces.push(tokBytes.subarray(tp, tp + len)); tp += len;
  offs[i] = total; total += len;
}
offs[V] = total;
if (tp !== tokBytes.length) throw new Error("tokenizer.bin has trailing bytes");
const tokStr = new Uint8Array(total);
pieces.forEach((p, i) => tokStr.set(p, offs[i]));

// ---- int8 quantization, groups of GROUP along each row ----
function quantize(w) {
  const q = new Int8Array(w.length), s = new Float32Array(w.length / GROUP);
  const s32 = new Float32Array(1);
  for (let g = 0; g < s.length; g++) {
    const b = g * GROUP;
    let m = 0;
    for (let j = 0; j < GROUP; j++) { const a = Math.abs(w[b + j]); if (a > m) m = a; }
    s32[0] = m / 127; const sc = s32[0];
    s[g] = sc;
    if (sc > 0) for (let j = 0; j < GROUP; j++) q[b + j] = Math.max(-127, Math.min(127, Math.round(w[b + j] / sc)));
  }
  return { q, s };
}

const meta = {
  name: MODEL, by: "Andrej Karpathy", license: "MIT",
  trainedOn: "TinyStories (Ronen Eldan and Yuanzhi Li, Microsoft Research, 2023)",
  source: "https://huggingface.co/karpathy/tinyllamas",
  tokenizer: "https://github.com/karpathy/llama2.c (tokenizer.bin, MIT)",
  quantized: `int8, groups of ${GROUP}`,
  sourceSha256: { [`${MODEL}.bin`]: sha256hex(ckptBytes), "tokenizer.bin": sha256hex(tokBytes) },
};

const sections = [["meta", new TextEncoder().encode(JSON.stringify(meta))], ["tok.scr", scores], ["tok.off", offs], ["tok.str", tokStr]];
const addMat = (name, w) => { const { q, s } = quantize(w); sections.push([`${name}.q`, q], [`${name}.s`, s]); };
addMat("emb", W.emb);
sections.push(["att.nrm", W.attNorm]);
for (const m of ["wq", "wk", "wv", "wo"]) addMat(m, W[m]);
sections.push(["ffn.nrm", W.ffnNorm]);
for (const m of ["w1", "w2", "w3"]) addMat(m, W[m]);
sections.push(["out.nrm", W.outNorm]);
if (!shared) addMat("cls", W.cls);
sections.push(["rope.cos", W.ropeCos], ["rope.sin", W.ropeSin]);

// ---- lay out the file ----
const asBytes = (a) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength); // this host is little-endian (checked below)
if (new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1) throw new Error("convert.mjs needs a little-endian host");
const headerBytes = HEADER_FIXED + SECTION_ENTRY * sections.length;
let off = headerBytes;
const placed = sections.map(([name, a]) => {
  off = Math.ceil(off / ALIGN) * ALIGN;
  const b = asBytes(a), at = off; off += b.length;
  return { name, b, at };
});
const file = new Uint8Array(off);
const dv = new DataView(file.buffer);
for (let i = 0; i < 4; i++) file[i] = MAGIC.charCodeAt(i);
const head = [VERSION, headerBytes, dim, hidden, L, nHeads, nKv, V, seqLen, GROUP, maxTokenLength, 1, shared ? 0 : FLAG_SEPARATE_CLASSIFIER, sections.length];
head.forEach((x, i) => dv.setUint32(4 + 4 * i, x, true));
dv.setFloat32(60, EPS, true);
placed.forEach(({ name, b, at }, i) => {
  const o = HEADER_FIXED + SECTION_ENTRY * i;
  if (name.length > 8) throw new Error(`section name ${name} too long`);
  for (let j = 0; j < name.length; j++) file[o + j] = name.charCodeAt(j);
  dv.setUint32(o + 8, at, true); dv.setUint32(o + 12, b.length, true);
  file.set(b, at);
});

// ---- check by loading it back, then write ----
const model = loadModel(file);
for (const m of ["wq", "w2"]) {
  const src = W[m], { q, s } = model.weights[m];
  let worst = 0;
  for (let i = 0; i < src.length; i++) worst = Math.max(worst, Math.abs(src[i] - q[i] * s[Math.floor(i / GROUP)]) / (s[Math.floor(i / GROUP)] || 1));
  if (worst > 0.5 + 1e-6) throw new Error(`${m}: dequantized weight off by ${worst} steps`);
}
const manifest = {
  name: MODEL, file: `${BASE}.sanm`, by: meta.by, license: meta.license, trainedOn: meta.trainedOn,
  source: meta.source, quantized: meta.quantized, format: `SANM v${VERSION}`,
  config: { dim, hiddenDim: hidden, nLayers: L, nHeads, nKvHeads: nKv, vocabSize: V, seqLen, groupSize: GROUP },
  ...manifestOf(file),
};
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, `${BASE}.sanm`), file);
writeFileSync(join(OUT, `${BASE}.json`), JSON.stringify(manifest, null, 2) + "\n");
console.log(`wrote ${join(OUT, `${BASE}.sanm`)}: ${file.length} bytes, ${manifest.pieces} pieces`);
console.log(`fingerprint ${manifest.root}`);
