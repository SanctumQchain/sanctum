// The agent wallet against a real node in this process: faucet, limits, payments, requests, the MCP protocol.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, statSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chain } from "../lib/chain.mjs";
import * as L from "../lib/client.mjs";
import { NodeWallet } from "../server/wallet.mjs";
import { createApi } from "../server/api.mjs";
import { createMcpEndpoint } from "../server/mcp.mjs";
import { AgentWallet, requestKeys } from "../agent/wallet.mjs";
import { chainTools, walletTools } from "../agent/tools.mjs";
import { createMcp } from "../agent/mcp.mjs";

const root = mkdtempSync(join(tmpdir(), "sanctum-agent-"));
const chain = new Chain({ dataDir: join(root, "chain"), pow: () => new Uint8Array(32), log: () => {} });
const faucet = new NodeWallet(chain, new Uint8Array(32).fill(11), { log: () => {} });
let clock = Math.floor(Date.now() / 1000) - 3000;
const mine = (n = 1) => { for (let k = 0; k < n; k++) { const t = chain.buildTemplate(faucet.address, { time: ++clock }); chain.addBlock({ header: t.header, txs: t.txs }, { skipPow: true }); } };
mine(40);
const api = createApi({ chain, faucet, log: () => {} });
let mcpHttp;
const server = createServer(async (req, res) => { const url = new URL(req.url, "http://x"); if (!(await api(req, res, url)) && !(await mcpHttp(req, res, url))) res.writeHead(404).end(); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const node = `http://127.0.0.1:${server.address().port}`;
mcpHttp = createMcpEndpoint({ base: node });
test.after(() => { server.close(); server.closeAllConnections(); rmSync(root, { recursive: true, force: true }); });

const make = async (name, opt = {}) => {
  const w = new AgentWallet({ dir: join(root, name), node, ...opt });
  const seed = L.randomBytes(32), st = await w.status();
  w.create(seed, { network: st.network, genesis: await w.genesisId(), outputs: st.outputs });
  const tools = Object.fromEntries(walletTools(w).map((t) => [t.name, t.run]));
  return { w, t: tools, seed };
};
const coins = (n) => L.parseAsset(String(n), 0).toString();
const allow = (w, per, day) => w.setLimits((l) => { l.assets[0] = { perPayment: coins(per), perDay: coins(day) }; });
const A = await make("alice"), B = await make("bob");

test("a new wallet: files only its person can read, test coins arrive, sending starts switched off", async () => {
  assert.equal(statSync(join(root, "alice")).mode & 0o777, 0o700);
  assert.equal(statSync(A.w.seedFile).mode & 0o777, 0o600);
  assert.throws(() => A.w.create(L.randomBytes(32)), /already a wallet/);
  const drip = await A.t.get_test_coins({});
  assert.equal(drip.amount, "5 tSANCQ1");
  mine();
  assert.deepEqual((await A.t.balance({})).assets[0], { spendable: "0 tSANCQ1", waiting: "5 tSANCQ1" });
  mine(10);
  assert.deepEqual((await A.t.balance({})).assets[0], { spendable: "5 tSANCQ1", waiting: "0 tSANCQ1" });
  assert.equal((await A.t.limits({})).assets[0].sending, "off");
  await assert.rejects(A.t.pay({ to: B.w.address(), amount: "1" }), /sending tSANCQ1 is off/);
  assert.equal(chain.mempool.size, 0);
});

test("a payment request has its own address; the payer's limits hold; the same key never pays twice", async () => {
  allow(A.w, 2, 3);
  const r = await B.t.request_payment({ amount: "1.5", note: "job 7" });
  assert.equal(r.request, 1);
  assert.notEqual(r.pay_to, B.w.address());
  assert.ok(r.pay_to.startsWith("sancq1"));
  assert.equal((await B.t.payment_status({ request: 1 })).status, "waiting");

  await assert.rejects(A.t.pay({ to: r.pay_to, amount: "2.5" }), /over the limit per payment: 2 tSANCQ1/);
  await assert.rejects(A.t.pay({ to: r.pay_to, amount: "0" }), /above zero/);
  await assert.rejects(A.t.pay({ to: "someone", amount: "1" }), /neither a SANCTUM address/);
  const dry = await A.t.pay({ to: r.pay_to, amount: "1.5", dry_run: true });
  assert.match(dry.status, /dry run/);
  assert.equal(chain.mempool.size, 0);

  const sent = await A.t.pay({ to: r.pay_to, amount: "1.5", payment_key: "job-7" });
  assert.equal(sent.status, "sent");
  assert.ok(chain.mempool.has(sent.transfer));
  const again = await A.t.pay({ to: r.pay_to, amount: "1.5", payment_key: "job-7" });
  assert.equal(again.status, "already sent");
  assert.equal(again.transfer, sent.transfer);
  await assert.rejects(A.t.pay({ to: r.pay_to, amount: "1", payment_key: "job-7" }), /already used for another payment/);
  assert.equal(chain.mempool.size, 1);
  assert.equal((await A.t.payment_status({ transfer: sent.transfer })).status, "waiting for a block");
  assert.deepEqual((await A.t.balance({})).assets[0], { spendable: "0 tSANCQ1", waiting: "0 tSANCQ1" }); // its only coin is on the way

  mine();
  assert.match((await B.t.payment_status({ request: 1 })).status, /paid, confirming \(1 of 10\)/);
  mine(10);
  const paid = await B.t.payment_status({ request: 1 });
  assert.deepEqual([paid.status, paid.received], ["paid", "1.5 tSANCQ1"]);
  await assert.rejects(A.t.pay({ to: r.pay_to, amount: "1.6" }), /over the daily limit: 1\.49\d* tSANCQ1 of 3 tSANCQ1 left/);
});

test("coins of a request address can be spent; the allow list is enforced and works by name", async () => {
  allow(B.w, 5, 5);
  B.w.setLimits((l) => { l.allowOnly = true; l.allow.alice = A.w.address(); });
  const stranger = L.keysFromSeed(L.randomBytes(32)).quantum;
  await assert.rejects(B.t.pay({ to: stranger, amount: "0.1" }), /not on it/);
  await assert.rejects(B.t.pay({ to: "__proto__", amount: "0.1" }), /neither a SANCTUM address/);
  const s = await B.t.pay({ to: "alice", amount: "1" });
  assert.equal(s.to, "alice");
  mine(11);
  const h = await A.t.history({});
  assert.ok(h.received.some((x) => x.amount === "1 tSANCQ1"));
  assert.equal(h.sent[0].payment_key, "job-7");
});

test("two processes at once cannot spend the same day twice", async () => {
  const twin = new AgentWallet({ dir: A.w.dir, node });
  A.w.setLimits((l) => { l.assets[0] = { perPayment: coins(1), perDay: (A.w.spentToday(JSON.parse(readFileSync(A.w.stateFile)), 0) + BigInt(coins("1.1"))).toString() }; });
  const res = await Promise.allSettled([A.w.pay({ to: B.w.address(), amount: "1" }), twin.pay({ to: B.w.address(), amount: "1" })]);
  assert.equal(res.filter((x) => x.status === "fulfilled").length, 1);
  assert.match(res.find((x) => x.status === "rejected").reason.message, /daily limit|not enough spendable/);
  assert.ok(!readdirSync(A.w.dir).includes("lock"));
  writeFileSync(join(A.w.dir, "lock"), "999999"); // a program that died while holding the wallet
  await A.w.sync();
  assert.ok(!readdirSync(A.w.dir).includes("lock"));
  mine(11);
});

test("a payment whose answer is lost still counts, and its key still protects it", async () => {
  const lossy = async (u, o) => { const r = await fetch(u, o); if (o?.method === "POST" && u.endsWith("/api/tx")) throw new Error("connection lost"); return r; };
  const C = await make("carol", { fetchImpl: lossy });
  // the faucet allows one drip per address; loopback has no per-IP wait
  await C.w.api("/api/faucet", { address: C.w.address() });
  mine(11);
  allow(C.w, 2, 2);
  const s = await C.t.pay({ to: B.w.address(), amount: "1.5", payment_key: "k" });
  assert.match(s.status, /did not confirm/);
  assert.ok(chain.mempool.has(s.transfer));
  assert.equal((await C.t.pay({ to: B.w.address(), amount: "1.5", payment_key: "k" })).status, "already sent");
  await assert.rejects(C.t.pay({ to: B.w.address(), amount: "1.5" }), /daily limit/);
  mine(11);
});

test("a refused transfer does not count against the day", async () => {
  const D = await make("dave", { fetchImpl: async (u, o) => (o?.method === "POST" && u.endsWith("/api/tx") ? new Response('{"error":"ring member 1 is not mature"}', { status: 400 }) : fetch(u, o)) });
  await D.w.api("/api/faucet", { address: D.w.address() });
  mine(11);
  allow(D.w, 2, 2);
  await assert.rejects(D.t.pay({ to: B.w.address(), amount: "1" }), /the node refused the transfer/);
  assert.equal((await D.t.limits({})).assets[0].left_today, "2 tSANCQ1");
  assert.equal((await D.t.balance({})).assets[0].spendable, "5 tSANCQ1");
});

test("restored from its words, a wallet finds its coins again, request addresses included", async () => {
  const before = (await B.t.balance({})).assets[0].spendable;
  const w = new AgentWallet({ dir: join(root, "bob2"), node });
  w.create(L.wordsToSeed(L.seedToWords(B.seed)), { requests: 1 });
  const t = Object.fromEntries(walletTools(w).map((x) => [x.name, x.run]));
  assert.equal((await t.balance({})).assets[0].spendable, before);
  assert.equal(w.address(1), requestKeys(B.seed, 1).quantum);
});

test("MCP: handshake, tool list, argument checks, and no tool ever returns the seed", async () => {
  const handle = createMcp({ name: "t", title: "t", version: "0", instructions: "i", tools: [...walletTools(A.w), ...chainTools((p) => A.w.api(p))] });
  const rpc = (method, params, id = 1) => handle({ jsonrpc: "2.0", id, method, params });
  assert.equal((await rpc("initialize", { protocolVersion: "2025-06-18" })).result.protocolVersion, "2025-06-18");
  assert.equal(await handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  const { tools } = (await rpc("tools/list")).result;
  assert.deepEqual(tools.map((t) => t.name), ["my_address", "balance", "limits", "pay", "request_payment", "payment_status", "history", "get_test_coins", "chain_status", "get_transfer", "verify_transfer", "check_address", "qday_alarm"]);
  assert.ok(!/seed|words|set_limit/.test(tools.map((t) => t.name).join()));
  assert.equal((await rpc("nope")).error.code, -32601);
  assert.equal((await rpc("tools/call", { name: "drain" })).error.code, -32602);
  const call = async (name, args) => (await rpc("tools/call", { name, arguments: args })).result;
  assert.match((await call("pay", { to: "x", amount: 5 })).content[0].text, /must be a string/);
  assert.match((await call("pay", { to: "x", amount: "1e9" })).content[0].text, /plain number/);
  assert.match((await call("pay", { to: "x", amount: "1", force: true })).content[0].text, /unknown argument "force"/);
  assert.match((await call("payment_status", {})).content[0].text, /either a request number or a transfer id/);
  const id = (await A.t.history({})).sent[0].transfer;
  const v = JSON.parse((await call("verify_transfer", { id })).content[0].text);
  assert.equal(v.valid, true);
  assert.ok(v.checks.length >= 5);
  const secret = L.bytesToHex(A.seed), words = L.seedToWords(A.seed).split(" ").slice(0, 3).join(" ");
  const all = [];
  for (const [n, a] of [["my_address", {}], ["balance", {}], ["limits", {}], ["history", {}], ["get_transfer", { id }], ["check_address", { address: A.w.address() }], ["pay", { to: B.w.address(), amount: "999" }], ["chain_status", {}]]) all.push((await call(n, a)).content[0].text);
  assert.ok(!all.join("\n").includes(secret) && !all.join("\n").includes(words));
});

test("the public endpoint reads the chain only: no wallet tools, bad input refused, people sent to the page", async () => {
  const post = async (body, h = {}) => { const r = await fetch(node + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...h }, body: typeof body === "string" ? body : JSON.stringify(body) }); return { status: r.status, json: r.status === 202 ? null : await r.json() }; };
  const list = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.deepEqual(list.json.result.tools.map((t) => t.name), ["chain_status", "get_transfer", "verify_transfer", "check_address", "qday_alarm", "how_to_get_a_wallet"]);
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  assert.equal(JSON.parse((await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "chain_status" } })).json.result.content[0].text).network, "sanctum-testnet-1");
  assert.match((await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_transfer", arguments: { id: "../status" } } })).json.result.content[0].text, /64 hex/);
  assert.equal((await post("{nope")).status, 400);
  assert.equal((await post("x".repeat(70_000)).catch(() => ({ status: 413 }))).status, 413);
  assert.equal((await fetch(node + "/mcp")).status, 405);
  assert.equal((await fetch(node + "/mcp", { headers: { accept: "text/html" }, redirect: "manual" })).status, 302);
  let last; for (let k = 0; k < 14; k++) last = await post({ jsonrpc: "2.0", id: k, method: "tools/call", params: { name: "verify_transfer", arguments: { id: "0".repeat(64) } } });
  assert.match(last.json.result.content[0].text, /too many verifications/);
});

test("the stdio program speaks JSON-RPC and nothing else on stdout", async () => {
  const p = spawn(process.execPath, ["agent/stdio.mjs"], { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, SANCTUM_NODE: node, SANCTUM_AGENT_DIR: A.w.dir } });
  let out = ""; p.stdout.on("data", (d) => (out += d));
  p.stdin.end([{ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "my_address" } }].map((m) => JSON.stringify(m)).join("\n") + "\nnot json\n");
  await new Promise((r) => p.on("exit", r));
  const msgs = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(msgs.length, 3);
  assert.equal(JSON.parse(msgs.find((m) => m.id === 2).result.content[0].text).address, A.w.address());
  assert.equal(msgs.find((m) => m.id === null).error.code, -32700);
});

test("init keeps the 24 words out of a program's output; spent coins are read past the first page", async () => {
  const dir = join(root, "cli");
  const run = (...a) => new Promise((res) => { const p = spawn(process.execPath, ["agent/cli.mjs", ...a], { cwd: new URL("..", import.meta.url).pathname, env: { ...process.env, SANCTUM_NODE: node, SANCTUM_AGENT_DIR: dir } }); let o = ""; p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (o += d)); p.on("exit", (code) => res({ code, o })); });
  const made = await run("init");
  assert.equal(made.code, 0);
  const seed = L.hexToBytes(readFileSync(join(dir, "seed"), "utf8").trim());
  const words = L.seedToWords(seed).split(" ");
  assert.ok(!made.o.includes(words.slice(0, 2).join(" ")) && !new RegExp(`\\b1 +${words[0]}\\b`).test(made.o));
  assert.match(made.o, /cli\.mjs words/);
  assert.equal((await run("words")).code, 1);

  // 12,000 spent coins, 40 per block, handed out 5,000 at a time as the node does
  const all = Array.from({ length: 12_000 }, (_, i) => [`k${i}`, Math.floor(i / 40)]);
  const get = async (path) => { const from = Number(path.split("=")[1]); return { keyImages: all.filter(([, h]) => h >= from).slice(0, 5000), pending: ["p"] }; };
  const r = await L.allKeyImages(get);
  assert.equal(r.spent.size, 12_000);
  assert.deepEqual(r.pending, ["p"]);
});
