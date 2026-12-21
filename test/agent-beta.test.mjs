// The agent wallet on a multi-asset network (Mainnet Beta): USDG and SANCQ1 with limits of their own, and the bridge address refused.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useNetwork, parseAsset } from "../lib/params.mjs";

useNetwork("beta");
const L = await import("../lib/client.mjs");
const { Chain } = await import("../lib/chain.mjs");
const { createApi } = await import("../server/api.mjs");
const { AgentWallet } = await import("../agent/wallet.mjs");
const { walletTools } = await import("../agent/tools.mjs");

const USDG = 1, seed = new Uint8Array(32).fill(21), miner = L.keysFromSeed(new Uint8Array(32).fill(22)), bridge = L.keysFromSeed(new Uint8Array(32).fill(23));
const out = [];
for (const [a, each] of [[0, "1000"], [USDG, "50"]]) for (let k = 0; k < 20; k++) out.push({ a, ...L.makeOutput(L.decodeAddress(L.keysFromSeed(seed).quantum), parseAsset(each, a), { coinbase: true }).out });
const root = mkdtempSync(join(tmpdir(), "sanctum-agent-beta-"));
const chain = new Chain({ dataDir: join(root, "chain"), pow: () => new Uint8Array(32), log: () => {}, genesis: [L.txToJson({ v: 2, asset: 0, cb: 0, in: [], out, fee: 0n, rp: [], sig: [] })] });
let clock = Math.floor(Date.now() / 1000) - 3000;
const mine = (n = 1) => { for (let k = 0; k < n; k++) { const t = chain.buildTemplate(miner.quantum, { time: ++clock }); chain.addBlock({ header: t.header, txs: t.txs }, { skipPow: true }); } };
mine(11);
const api = createApi({ chain, log: () => {} });
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/bridge") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ bridgeAddress: bridge.quantum }));
  if (!(await api(req, res, url))) res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const node = `http://127.0.0.1:${server.address().port}`;
test.after(() => { server.close(); server.closeAllConnections(); rmSync(root, { recursive: true, force: true }); });
const make = (name, s) => { const w = new AgentWallet({ dir: join(root, name), node }); w.create(s); return { w, t: Object.fromEntries(walletTools(w).map((x) => [x.name, x.run])) }; };

test("two assets: separate balances and limits, sealed USDG payment, no faucet, the bridge address refused", async () => {
  const A = make("a", seed), B = make("b", L.randomBytes(32));
  assert.deepEqual((await A.t.balance({})).assets.map((a) => a.spendable), ["20000 SANCQ1", "1000 USDG"]);
  assert.ok(existsSync(join(root, "a", "state-sanctum-beta-1.json")));
  A.w.setLimits((l) => { l.assets[USDG] = { perPayment: parseAsset("30", USDG).toString(), perDay: parseAsset("40", USDG).toString() }; });
  const r = await B.t.request_payment({ amount: "25.5", asset: "usdg" });
  await assert.rejects(A.t.pay({ to: r.pay_to, amount: "25.5" }), /sending SANCQ1 is off/);
  await assert.rejects(A.t.pay({ to: r.pay_to, amount: "1", asset: "ETH" }), /SANCQ1 and USDG, not ETH/);
  await assert.rejects(A.t.pay({ to: bridge.quantum, amount: "1", asset: "USDG" }), /that is the bridge/);
  await assert.rejects(A.t.get_test_coins({}), /no faucet/);
  const s = await A.t.pay({ to: r.pay_to, amount: "25.5", asset: "USDG", payment_key: "inv-1" });
  assert.equal(s.status, "sent");
  assert.match(s.fee, /USDG$/);
  mine(11);
  assert.equal((await B.t.payment_status({ request: 1 })).status, "paid");
  assert.equal((await B.t.balance({})).assets[1].spendable, "25.5 USDG");
  assert.equal((await A.t.limits({})).assets[0].sending, "off");
  await assert.rejects(A.t.pay({ to: r.pay_to, amount: "20", asset: "USDG" }), /daily limit/);
});
