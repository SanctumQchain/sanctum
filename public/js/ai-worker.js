// The writer behind /ai. It holds the model the page has already checked against the chain's fingerprint and runs
// every step of inference, so the page itself never computes a token. Nothing here touches the network; it counts
// its own requests anyway and reports them with every batch, so the page's meter covers both threads.
import * as AI from "/vendor/sanctum-ai.js";

// ---- this worker's own requests, counted while a story is being written ----
let counting = false, calls = 0;
const note = () => { if (counting) calls++; };
if (self.fetch) { const f = self.fetch; self.fetch = function (...a) { note(); return f.apply(this, a); }; }
if (self.XMLHttpRequest) { const s = XMLHttpRequest.prototype.send; XMLHttpRequest.prototype.send = function (...a) { note(); return s.apply(this, a); }; }
for (const name of ["WebSocket", "EventSource"]) {
  const C = self[name];
  if (C) self[name] = new Proxy(C, { construct(t, a, nt) { note(); return Reflect.construct(t, a, nt); } });
}
const loaded = () => (self.performance?.getEntriesByType ? performance.getEntriesByType("resource").length : 0);

let model = null, root = null, stopFor = -1;
const nap = () => new Promise((r) => setTimeout(r, 0));

onmessage = async (e) => {
  const m = e.data || {};
  try {
    if (m.type === "load") {
      const t = performance.now();
      model = AI.loadModel(new Uint8Array(m.bytes));
      root = m.root;
      postMessage({ type: "ready", ms: Math.round(performance.now() - t), info: describe(model) });
    } else if (m.type === "stop") {
      stopFor = m.id;
    } else if (m.type === "write") {
      await write(m);
    } else if (m.type === "check") {
      if (!model) throw new Error("the model is not loaded yet");
      const t = performance.now();
      const r = AI.checkReceipt(model, root, m.receipt);
      postMessage({ type: "checked", id: m.id, ok: !!r.ok, text: r.text ?? "", reason: r.reason ?? "", ms: Math.round(performance.now() - t) });
    }
  } catch (err) {
    counting = false;
    postMessage({ type: "error", id: m.id, where: m.type, message: String(err?.message || err) });
  }
};

function describe(m) {
  const c = m?.config || m?.cfg || m?.header || {};
  const pick = (...k) => { for (const x of k) if (c[x] != null) return c[x]; return null; };
  return { dim: pick("dim"), layers: pick("nLayers", "n_layers", "layers"), heads: pick("nHeads", "n_heads", "heads"), vocab: pick("vocabSize", "vocab_size", "vocab"), seqLen: pick("seqLen", "seq_len", "maxSeqLen") };
}

// Tokens go back in small batches. Between batches the worker yields to its event loop, which is when a "stop"
// from the page is read; the story then ends at the next batch boundary.
async function write(m) {
  if (!model) throw new Error("the model is not loaded yet");
  const opts = m.opts;
  calls = 0; counting = true;
  const r0 = loaded(), t0 = performance.now();
  const tokens = [];
  let text = "", batch = "", stopped = false, last = t0;
  const promptTokens = AI.encode(model, String(opts.prompt ?? "")).length;
  postMessage({ type: "start", id: m.id, promptTokens });
  const it = AI.stream(model, opts);
  const send = () => { postMessage({ type: "tokens", id: m.id, text: batch, n: tokens.length, net: calls + loaded() - r0 }); batch = ""; };
  for (;;) {
    const { value, done } = it.next();
    if (done) break;
    tokens.push(value.token);
    text += value.text;
    batch += value.text;
    if (performance.now() - last > 40) {
      send();
      await nap();
      last = performance.now();
      if (stopFor === m.id) { stopped = true; it.return?.(); break; }
    }
  }
  if (batch) send();
  counting = false;
  const ms = performance.now() - t0;
  const receipt = stopped ? null : AI.receiptOf({ root, opts, tokens });
  postMessage({ type: "done", id: m.id, stopped, n: tokens.length, text, ms: Math.round(ms), receipt, net: calls + loaded() - r0 });
}
