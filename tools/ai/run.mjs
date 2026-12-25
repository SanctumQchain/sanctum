#!/usr/bin/env node
// Runs SANCTUM Private AI from the command line, on this machine only.
//   node tools/ai/run.mjs "Once upon a time" [--steps 160] [--temperature 0.8] [--topp 0.9] [--seed 1]
//   node tools/ai/run.mjs --check '<receipt json>'
//   --model stories110M reads models/stories110m.sanm instead (default stories15M)
// Reads models/stories15m.sanm, checks its fingerprint against models/stories15m.json, then writes the text as it
// comes, the speed and the receipt; --check reruns a receipt and says whether the text is genuine (exit 1 if not).
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { manifestOf } from "../../lib/ai/pieces.mjs";
import { loadModel } from "../../lib/ai/model.mjs";
import { stream, encode, normalizeOptions } from "../../lib/ai/engine.mjs";
import { receiptOf, checkReceipt } from "../../lib/ai/receipt.mjs";

const MODELS = resolve(dirname(fileURLToPath(import.meta.url)), "../../models");
const die = (msg) => { process.stderr.write(`run.mjs: ${msg}\n`); process.exit(2); };

const args = process.argv.slice(2);
const opts = {};
let check = null;
const positional = [];
const NUM = { "--steps": "steps", "--temperature": "temperature", "--topp": "topp", "--seed": "seed" };
let modelName = "stories15m";
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--check") { check = args[++i]; if (check === undefined) die("--check needs the receipt JSON"); }
  else if (a === "--model") { modelName = String(args[++i] || "").toLowerCase(); if (!/^stories\d+[mk]$/.test(modelName)) die("--model needs a model name such as stories110M"); }
  else if (a in NUM) {
    const v = args[++i];
    if (v === undefined || v.trim() === "" || !Number.isFinite(Number(v))) die(`${a} needs a number`);
    opts[NUM[a]] = Number(v);
  } else if (a === "-h" || a === "--help") {
    console.log('usage: node tools/ai/run.mjs "prompt" [--steps 160] [--temperature 0.8] [--topp 0.9] [--seed 1]\n       node tools/ai/run.mjs --check \'<receipt json>\'');
    process.exit(0);
  } else if (a.startsWith("--")) die(`unknown option ${a}`);
  else positional.push(a);
}
if (positional.length > 1) die("give the prompt as one argument (put it in quotes)");
if (positional.length) opts.prompt = positional[0];

let manifest, file;
try { manifest = JSON.parse(readFileSync(join(MODELS, `${modelName}.json`), "utf8")); } catch (e) { die(`cannot read models/${modelName}.json (${e.message}); run node tools/ai/convert.mjs`); }
try { file = new Uint8Array(readFileSync(join(MODELS, manifest.file))); } catch (e) { die(`cannot read models/${manifest.file} (${e.message})`); }
const fp = manifestOf(file);
if (fp.size !== manifest.size || fp.root !== manifest.root) die(`models/${manifest.file} does not match its manifest (fingerprint ${fp.root}, expected ${manifest.root})`);
const model = loadModel(file);
const root = manifest.root;

if (check !== null) {
  let receipt;
  try { receipt = JSON.parse(check); } catch { die("the receipt is not JSON"); }
  const t0 = performance.now();
  const r = checkReceipt(model, root, receipt);
  const secs = (performance.now() - t0) / 1000;
  if (r.text) process.stdout.write(`${r.text}\n\n`);
  if (r.ok) console.log(`receipt OK: this is what ${manifest.name} writes for that prompt and those settings (rerun in ${secs.toFixed(2)} s)`);
  else console.log(`receipt FAILED: ${r.reason}`);
  process.exit(r.ok ? 0 : 1);
}

let o;
try { o = normalizeOptions(opts, model.config.seqLen); } catch (e) { die(e.message); }
const promptTokens = encode(model, o.prompt);
process.stdout.write(o.prompt);
const tokens = [];
const t0 = performance.now();
try {
  for (const { token, text } of stream(model, o)) { tokens.push(token); process.stdout.write(text); }
} catch (e) { die(e.message); }
const secs = (performance.now() - t0) / 1000;
process.stdout.write("\n\n");
console.log(`${tokens.length} tokens in ${secs.toFixed(2)} s: ${(tokens.length / secs).toFixed(1)} tokens/s (prompt ${promptTokens.length} positions, model ${manifest.name}, ${root.slice(0, 16)}...)`);
console.log(JSON.stringify(receiptOf({ root, opts: o, tokens })));
