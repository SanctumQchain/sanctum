// SANCTUM — node + explorer + wallet + miner in one program.
//   npm start                → http://127.0.0.1:9350
//   PUBLIC=1                 → hides local work pages (/_ref, /_fonts, /_concepts, /_pilihan …)
//   MINER=0 | MINER_THREADS=2 | MINER_DUTY=0.5
//   PEER=<url of a public node>  → follow it and verify everything locally
//   MODEL_FILE=models/stories15m.sanm | MODEL_PIECES=0  → add the AI model's missing pieces to new blocks (or not)
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { extname, join, normalize, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { Chain } from "./lib/chain.mjs";
import { powHash } from "./server/pow.mjs";
import { startMiner } from "./server/miner.mjs";
import { NodeWallet, loadSeed } from "./server/wallet.mjs";
import { createApi } from "./server/api.mjs";
import { startSync } from "./server/sync.mjs";
import { createMcpEndpoint } from "./server/mcp.mjs";
import { startBridge } from "./server/bridge.mjs";
import { startAlarm } from "./server/alarm.mjs";
import { FREEZES } from "./lib/alarm.mjs";
import { siteConfig } from "./server/config.mjs";
import { PARAMS, useNetwork, applyGenesisParams, modelList } from "./lib/params.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(HERE, "public");
const REF = join(HERE, "_ref");
const PORT = +(process.env.PORT || 9350);
const HOST = process.env.HOST || "127.0.0.1";
const PUBLIC = process.env.PUBLIC === "1";
const PEER = process.env.PEER || "";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// NETWORK=testnet (default, the public testnet) | beta (SANCQ1 + USDG). Each network keeps its own data folder.
useNetwork(process.env.NETWORK || "testnet");
const genesisFile = process.env.GENESIS_FILE || join(HERE, "config", `genesis-${PARAMS.profile}.json`);
const genesisJson = PARAMS.multiAsset && existsSync(genesisFile) ? JSON.parse(readFileSync(genesisFile, "utf8")) : null;
if (genesisJson?.params) applyGenesisParams({ network: genesisJson.network, ...genesisJson.params }); // time, note, mining fund
const genesis = genesisJson?.txs || [];
const DATA = process.env.DATA_DIR || join(HERE, PARAMS.profile === "testnet" ? "data" : `data-${PARAMS.profile}`);
const chain = new Chain({ dataDir: DATA, pow: powHash, log, genesis });
// The network's AI models ride in the blocks, piece by piece. Every node checks and stores the pieces it receives; a
// node with a model's file (models/<name>.sanm; MODEL_FILE overrides the first model's path) also adds the missing ones
// to the blocks it builds, after the transfers, first model first. MODEL_PIECES=0: check and store only.
for (const m of modelList()) {
  const file = (m.index === 0 && process.env.MODEL_FILE) || join(HERE, "models", `${m.name.toLowerCase()}.sanm`);
  const want = m.root.slice(0, 16);
  if (process.env.MODEL_PIECES === "0") { log(`[model] MODEL_PIECES=0: this node checks and stores the pieces of ${m.name} it receives, it adds none`); continue; }
  if (!existsSync(file)) { log(`[model] no file for ${m.name} at ${file}: this node checks and stores its pieces, it adds none`); continue; }
  const r = chain.useModelFile(readFileSync(file));
  if (r.ok && r.index === m.index) log(`[model] ${file} matches ${m.name} ${want}…: ${r.stored}/${m.pieces} pieces on chain, new blocks carry the missing ones`);
  else log(`[model] ${file} does NOT match ${m.name} (file ${String(r.root).slice(0, 16)}…, network ${want}…): it adds no pieces`);
}
let faucet = null, miner = null, peer = null;
// the testnet runs a faucet unless FAUCET=0; a multi-asset network only with FAUCET=1 (never on Mainnet Beta)
const faucetOn = PARAMS.multiAsset ? process.env.FAUCET === "1" : process.env.FAUCET !== "0";
if (!PEER && faucetOn) {
  const seed = loadSeed(process.env.FAUCET_SEED_FILE || join(homedir(), ".config", "sanctum", "faucet.seed"));
  faucet = new NodeWallet(chain, seed, { log });
}
const minerOn = process.env.MINER ? process.env.MINER !== "0" : !PEER;
if (minerOn) {
  const address = process.env.MINER_ADDRESS || faucet?.address;
  if (!address) log("[miner] off: set MINER_ADDRESS (no faucet wallet to pay)");
  if (address) miner = startMiner(chain, { address, threads: +(process.env.MINER_THREADS || 1), duty: +(process.env.MINER_DUTY || 1), log });
}
if (PEER) peer = startSync(chain, PEER, { log });
// the Q-day alarm: three keys nobody holds; a valid signature for one is public proof that its curve fell
const alarm = startAlarm({ dataDir: DATA, peer: PEER, log });
// The q-day breaker (lib/chain.mjs): a fired spend or supply alarm goes into this node's next block, and from that block
// on every node refuses transfers. An alarm that arrives inside a block is kept by this node's alarm as well.
const armBreaker = () => {
  if (chain.frozenSince()) { chain.pendingAlarm = null; return; }
  const a = alarm.status().alarms.find((x) => x.fired && x.proof && FREEZES.includes(x.id));
  chain.pendingAlarm = a ? a.proof : null;
};
armBreaker();
alarm.on(armBreaker);
chain.on((ev) => { if (ev.type === "block" && ev.alarm) alarm.offer(ev.alarm, "block"); if (ev.type === "rollback") armBreaker(); });
{ const f = chain.frozenSince(); if (f) log(`[q-day] spends are frozen since block ${f.height} (${f.alarm} alarm)`); }
const api = createApi({ chain, miner, faucet, peer, alarm, trustProxy: process.env.TRUST_PROXY === "1", isPublic: PUBLIC, log });
// /mcp: read-only tools for AI agents, answered from this node's own API
const mcp = createMcpEndpoint({ base: `http://127.0.0.1:${PORT}`, trustProxy: process.env.TRUST_PROXY === "1" });
// BRIDGE=1 (multi-asset networks): the Robinhood Chain bridge, see server/bridge.mjs
let bridge = null;
if (process.env.BRIDGE === "1") {
  const env = process.env, cfg = join(homedir(), ".config", "sanctum");
  bridge = await startBridge({
    chain, log, dataDir: env.DATA_DIR || join(HERE, `data-${PARAMS.profile}`),
    rpc: env.BRIDGE_RPC || "https://robinhood-rpc.publicnode.com", publicRpc: env.BRIDGE_PUBLIC_RPC,
    contract: env.BRIDGE_CONTRACT, startBlock: +(env.BRIDGE_START_BLOCK || 0),
    operatorKey: readFileSync(env.BRIDGE_OPERATOR_KEY_FILE || join(cfg, "bridge-operator.key"), "utf8").trim(),
    seedFile: env.BRIDGE_SEED_FILE || join(cfg, "bridge.seed"),
    tokens: (env.BRIDGE_TOKENS || "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168").split(",").map((s) => s.trim()).filter(Boolean),
    rhConfirmations: +(env.BRIDGE_RH_CONFIRMATIONS || 3), pollMs: +(env.BRIDGE_POLL_MS || 4000),
  });
}

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
  ".mp4": "video/mp4", ".glb": "model/gltf-binary", ".ico": "image/x-icon", ".md": "text/plain; charset=utf-8", ".wasm": "application/wasm",
};
const ROUTES = {
  "/": "/index.html", "/explorer": "/explorer.html", "/wallet": "/wallet.html", "/mine": "/mine.html",
  "/docs": "/docs.html", "/verify": "/verify.html", "/whitepaper": "/whitepaper.html", "/faucet": "/wallet.html", "/bridge": "/bridge.html",
  "/dashboard": "/dashboard.html", "/qday": "/qday.html", "/agents": "/agents.html", "/letter": "/letter.html", "/ai": "/ai.html",
  "/vault": "/vault.html",
};

// pages that read other chains straight from the browser (the node never sees what they ask)
const EXTRA_CONNECT = { "/index.html": ["https://robinhood-rpc.publicnode.com", "https://raw.githubusercontent.com"], "/qday.html": ["https://robinhood-rpc.publicnode.com", "https://ethereum-rpc.publicnode.com"], "/vault.html": ["https://robinhood-rpc.publicnode.com"] };
function csp(path, data) {
  if (!path.endsWith(".html")) return "frame-ancestors 'self'";
  const hashes = [...data.toString("utf8").matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((m) => `'sha256-${createHash("sha256").update(m[1]).digest("base64")}'`);
  return [
    "default-src 'self'", `script-src 'self' 'wasm-unsafe-eval' ${hashes.join(" ")}`.trim(), "worker-src 'self' blob:",
    `connect-src 'self' blob:${EXTRA_CONNECT[path] ? " " + EXTRA_CONNECT[path].join(" ") : ""}`, "img-src 'self' data: blob:", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", PUBLIC ? "frame-ancestors 'none'" : "frame-ancestors 'self'",
  ].join("; ");
}
const headers = (type, path, data) => ({
  "content-type": type,
  "cache-control": /\.html$/.test(path) ? "no-cache, no-transform" : /\.(js|mjs|css|json)$/.test(path) ? "no-cache" : "public, max-age=3600",
  "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin",
  ...(PUBLIC ? { "x-frame-options": "DENY" } : {}),
  "content-security-policy": csp(path, data),
});

// every page is told which network this node runs, before any script: <html data-net="testnet|beta">. Text written for
// one network only carries class only-t / only-b (site.css hides the other), so switching NETWORK switches the copy.
const NET = PARAMS.multiAsset ? "beta" : "testnet";
const tagNet = (data) => Buffer.from(data.toString("utf8").replace(/<html\b(?![^>]*data-net)/i, `<html data-net="${NET}"`));

async function notFound(req, res) {
  const raw = await readFile(join(ROOT, "404.html")).catch(() => null);
  const page = raw && tagNet(raw);
  if (page) { res.writeHead(404, headers(TYPES[".html"], "/404.html", page)); res.end(req.method === "HEAD" ? undefined : page); }
  else res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
}
async function sendFile(req, res, file, path) {
  try {
    if (!(await stat(file)).isFile()) throw 0;
    let data = await readFile(file);
    if (extname(file) === ".html") data = tagNet(data);
    res.writeHead(200, headers(TYPES[extname(file)] || "application/octet-stream", path, data));
    res.end(req.method === "HEAD" ? undefined : data);
  } catch { await notFound(req, res); }
}

async function serve(req, res) {
  const url = new URL(req.url, "http://x");
  if (bridge && (await bridge.handle(req, res, url))) return;
  if (await api(req, res, url)) return;
  if (await mcp(req, res, url)) return;
  let path;
  try { path = decodeURIComponent(url.pathname); } catch { res.writeHead(400).end("Bad request"); return; }
  if (path === "/config.js") {
    const body = `window.SITE=${JSON.stringify(siteConfig(!PUBLIC))};`;
    res.writeHead(200, { "content-type": TYPES[".js"], "cache-control": "no-cache", "x-content-type-options": "nosniff" });
    return res.end(req.method === "HEAD" ? undefined : body);
  }
  const isWork = path.split("/").some((seg) => seg.startsWith("_"));
  if (PUBLIC && isWork) return notFound(req, res);
  if (path === "/_ref" || path.startsWith("/_ref/")) {
    const rel = path.slice(5) || "/";
    if (rel === "/") return sendFile(req, res, join(REF, "index.html"), "/_ref/index.html");
    const file = normalize(join(REF, rel));
    if (!file.startsWith(REF + sep)) { res.writeHead(403).end(); return; }
    return sendFile(req, res, file, rel);
  }
  if (path.length > 1 && path.endsWith("/") && ROUTES[path.slice(0, -1)]) path = path.slice(0, -1);
  if (/^\/(block|tx)\/[0-9a-f]{1,64}$|^\/block\/\d+$/.test(path)) path = "/explorer.html";
  path = ROUTES[path] || path;
  if (path.endsWith("/")) path += "index.html";
  const file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT + sep)) { res.writeHead(403).end(); return; }
  return sendFile(req, res, file, path);
}

createServer((req, res) => {
  serve(req, res).catch((e) => {
    log("[serve]", e);
    if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "internal" }));
  });
}).listen(PORT, HOST, () => log(`SANCTUM node → http://${HOST}:${PORT}${PUBLIC ? " (public)" : ""} · height ${chain.tip().height}`));
