// A small MCP (Model Context Protocol) core: JSON-RPC in, JSON-RPC out, no transport of its own.
// agent/stdio.mjs runs it for a local wallet, server/mcp.mjs serves the read-only tools over HTTP.
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/** The subset of JSON Schema the tools use. Returns a message, or null when the arguments fit. */
export function argError(schema, args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return "arguments must be an object";
  const props = schema.properties || {};
  for (const k of Object.keys(args)) if (!Object.hasOwn(props, k)) return `unknown argument "${k}"`;
  for (const k of schema.required || []) if (args[k] === undefined) return `"${k}" is required`;
  for (const [k, v] of Object.entries(args)) {
    const p = props[k];
    if (p.type === "integer" ? !Number.isSafeInteger(v) : typeof v !== p.type) return `"${k}" must be ${p.type === "integer" ? "a whole number" : `a ${p.type}`}`;
    if (p.enum && !p.enum.includes(v)) return `"${k}" must be one of ${p.enum.join(", ")}`;
    if (p.maxLength && v.length > p.maxLength) return `"${k}" is too long`;
    if (p.minimum !== undefined && v < p.minimum) return `"${k}" must be at least ${p.minimum}`;
    if (p.pattern && !new RegExp(p.pattern).test(v)) return `"${k}" ${p.patternHint || "has the wrong form"}`;
  }
  return null;
}

export function createMcp({ name, title, version, instructions, tools }) {
  const byName = new Map(tools.map((t) => [t.name, t]));
  const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
  const err = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  const text = (v) => (typeof v === "string" ? v : JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 1));

  /** One JSON-RPC message; resolves to the reply, or null when none is due (a notification). */
  return async function handle(msg, ctx = {}) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0") return err(null, -32600, "not a JSON-RPC 2.0 message");
    const { id, method, params = {} } = msg;
    if (typeof method !== "string") return "result" in msg || "error" in msg ? null : err(id, -32600, "method missing");
    if (id === undefined) return null; // notifications/initialized, notifications/cancelled, …
    if (id !== null && typeof id !== "string" && typeof id !== "number") return err(null, -32600, "bad id");
    if (method === "initialize") {
      const want = params?.protocolVersion;
      return ok(id, { protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[1], capabilities: { tools: {} }, serverInfo: { name, title, version }, instructions });
    }
    if (method === "ping") return ok(id, {});
    if (method === "tools/list") {
      return ok(id, { tools: tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: { type: "object", additionalProperties: false, properties: {}, ...t.input }, annotations: t.annotations })) });
    }
    if (method === "tools/call") {
      const t = byName.get(params?.name);
      if (!t) return err(id, -32602, `unknown tool "${String(params?.name).slice(0, 60)}"`);
      const args = params.arguments ?? {};
      const bad = argError(t.input || {}, args);
      if (bad) return ok(id, { content: [{ type: "text", text: `Error: ${bad}` }], isError: true });
      try {
        const out = await t.run(args, ctx);
        return ok(id, { content: [{ type: "text", text: text(out) }] });
      } catch (e) {
        return ok(id, { content: [{ type: "text", text: `Error: ${e?.message || "the tool failed"}` }], isError: true });
      }
    }
    return err(id, -32601, `method "${method.slice(0, 60)}" is not supported`);
  };
}
