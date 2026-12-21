// /mcp: the read-only half of the agent tools over HTTP (MCP Streamable HTTP, without sessions). It holds no keys.
//   claude mcp add --transport http sanctum https://sanctumchain.network/mcp
import { createMcp } from "../agent/mcp.mjs";
import { ABOUT, chainTools, connectTool } from "../agent/tools.mjs";

export function createMcpEndpoint({ base, trustProxy = false }) {
  const get = async (p) => {
    const r = await fetch(base + p, { signal: AbortSignal.timeout(15_000) });
    const j = await r.json();
    if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status });
    return j;
  };
  const handle = createMcp({ name: "sanctum", title: "SANCTUM", version: "0.1.0", tools: [...chainTools(get), connectTool],
    instructions: `${ABOUT}\n\nThese tools read the public chain. To pay or be paid, the person running the agent sets up a wallet on their own machine: see how_to_get_a_wallet.` });
  const hits = new Map(), heavy = new Map();
  setInterval(() => { hits.clear(); heavy.clear(); }, 60_000).unref();
  const over = (m, ip, max) => { const n = (m.get(ip) || 0) + 1; m.set(ip, n); return n > max; };
  const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, accept, mcp-protocol-version, mcp-session-id", "access-control-allow-methods": "POST, OPTIONS" };
  const send = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...CORS }); res.end(obj === null ? undefined : JSON.stringify(obj)); };
  const rpcErr = (code, message) => ({ jsonrpc: "2.0", id: null, error: { code, message } });

  return async function (req, res, url) {
    if (url.pathname !== "/mcp") return false;
    if (req.method === "OPTIONS") { res.writeHead(204, CORS).end(); return true; }
    if (req.method === "GET" && /text\/html/.test(req.headers.accept || "")) { res.writeHead(302, { location: "/agents" }).end(); return true; } // a person opened it
    if (req.method !== "POST") { res.writeHead(405, { allow: "POST, OPTIONS", ...CORS }).end(); return true; }
    const ip = (trustProxy && req.headers["x-forwarded-for"]?.split(",")[0].trim()) || req.socket.remoteAddress || "?";
    if (over(hits, ip, 120)) return send(res, 429, rpcErr(-32000, "slow down")), true;
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > 64_000) { send(res, 413, rpcErr(-32600, "message too large")); req.destroy(); return true; } chunks.push(c); }
    let msg;
    try { msg = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send(res, 400, rpcErr(-32700, "not JSON")), true; }
    if (Array.isArray(msg)) return send(res, 400, rpcErr(-32600, "one message per request")), true;
    if (msg?.params?.name === "verify_transfer" && over(heavy, ip, 12)) return send(res, 200, { jsonrpc: "2.0", id: msg.id ?? null, result: { content: [{ type: "text", text: "Error: too many verifications this minute, try again shortly" }], isError: true } }), true;
    const r = await handle(msg);
    if (r) send(res, 200, r); else { res.writeHead(202, CORS).end(); }
    return true;
  };
}
