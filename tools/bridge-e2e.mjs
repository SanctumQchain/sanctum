// Bridge end to end, no real money: a local Robinhood-like chain (anvil) with the bridge contract and two mock
// tokens (USDG 6 decimals, SANCQ1 18 decimals), and a fresh beta SANCTUM node running the bridge service.
//   (cd contracts && forge build) && node tools/bridge-e2e.mjs
// Checks: lock USDG and SANCQ1 → sealed outputs arrive on SANCTUM, less the SANCTUM network fee (the reserve never pays
// fees); a payout still in the mempool when the node stops is sent again after the restart, byte for byte; a mining-
// fund lock pays nothing; send back with a memo → released on the EVM side; a restart pays nothing twice.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ethers } from "ethers";
import * as L from "../lib/client.mjs";
import { evmMemo } from "../server/bridge.mjs";

L.useNetwork("beta");
const HERE = new URL("..", import.meta.url).pathname;
const EVM_PORT = 8547, NODE_PORT = 9330;
const EVM = `http://127.0.0.1:${EVM_PORT}`, NODE = `http://127.0.0.1:${NODE_PORT}`;
// anvil's well-known development keys (no value anywhere)
const KEYS = {
  owner: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  operator: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  user: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
};
const tmp = mkdtempSync(join(tmpdir(), "sanctum-bridge-"));
const procs = [];
let failed = 0;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 15 * 60_000, every = 2000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await sleep(every);
  }
}
const api = async (p, opts) => { const r = await fetch(NODE + p, opts); const b = await r.json(); if (!r.ok) throw new Error(b.error || r.status); return b; };
const artifact = (file, name) => JSON.parse(readFileSync(join(HERE, "contracts/out", file, `${name}.json`), "utf8"));

function startNode({ miner = true } = {}) {
  const env = {
    ...process.env, NETWORK: "beta", PORT: String(NODE_PORT), DATA_DIR: join(tmp, "data"), GENESIS_FILE: join(tmp, "genesis.json"),
    FAUCET: "0", MINER: miner ? "1" : "0", MINER_ADDRESS: L.keysFromSeed(new Uint8Array(32).fill(3)).quantum, MINER_DUTY: "1",
    BRIDGE: "1", BRIDGE_RPC: EVM, BRIDGE_CONTRACT: process.env.BRIDGE_ADDR, BRIDGE_TOKENS: process.env.BRIDGE_TOKENS,
    BRIDGE_OPERATOR_KEY_FILE: join(tmp, "operator.key"), BRIDGE_SEED_FILE: join(tmp, "bridge.seed"), BRIDGE_RH_CONFIRMATIONS: "0", BRIDGE_POLL_MS: "1500",
  };
  const p = spawn(process.execPath, ["server.mjs"], { cwd: HERE, env, stdio: ["ignore", "pipe", "pipe"] });
  p.stdout.on("data", (d) => { const s = String(d); if (/\[bridge\]/.test(s)) process.stdout.write("    node: " + s.trim().split("\n").filter((x) => /bridge/.test(x)).join("\n    node: ") + "\n"); });
  p.stderr.on("data", (d) => process.stdout.write("    node!: " + String(d)));
  procs.push(p);
  return p;
}

try {
  // ---- EVM side
  const anvil = spawn("anvil", ["--port", String(EVM_PORT), "--chain-id", "4663", "--silent"], { stdio: "ignore" });
  procs.push(anvil);
  const provider = new ethers.JsonRpcProvider(EVM, undefined, { staticNetwork: true });
  await until(() => provider.getBlockNumber().then(() => true), "anvil", 20_000, 300);
  const owner = new ethers.NonceManager(new ethers.Wallet(KEYS.owner, provider));
  const operator = new ethers.Wallet(KEYS.operator, provider);
  const user = new ethers.NonceManager(new ethers.Wallet(KEYS.user, provider));
  const userAddr = await user.getAddress();
  process.env.E2E_USER = userAddr;
  const mock = artifact("SanctumBridge.t.sol", "MockToken"), br = artifact("SanctumBridge.sol", "SanctumBridge");
  const deploy = async (a, ...args) => { const c = await new ethers.ContractFactory(a.abi, a.bytecode.object, owner).deploy(...args); await c.waitForDeployment(); return c; };
  const usdg = await deploy(mock, "USDG", 6, 0), stoken = await deploy(mock, "SANCQ1", 18, 0);
  const bridge = await deploy(br, operator.address);
  await (await bridge.setToken(await usdg.getAddress(), true, 1, 1, 1_000_000n * 10n ** 6n, 100_000n * 10n ** 6n)).wait();
  await (await bridge.setToken(await stoken.getAddress(), true, 0, 10n ** BigInt(18 - L.asset(0).decimals), 10n ** 27n, 10n ** 25n)).wait();
  await (await usdg.mint(userAddr, 5_000n * 10n ** 6n)).wait();
  await (await stoken.mint(userAddr, 10_000n * 10n ** 18n)).wait();
  process.env.BRIDGE_ADDR = await bridge.getAddress();
  process.env.BRIDGE_TOKENS = `${await usdg.getAddress()},${await stoken.getAddress()}`;
  ok(true, `EVM: bridge ${process.env.BRIDGE_ADDR.slice(0, 10)}… with mock USDG + SANCQ1, operator ${operator.address.slice(0, 10)}…`);

  // ---- SANCTUM side: reserve for the bridge wallet in genesis, then the node with BRIDGE=1
  writeFileSync(join(tmp, "operator.key"), KEYS.operator);
  await new Promise((res, rej) => {
    const g = spawn(process.execPath, ["tools/genesis.mjs", "beta", "--to", "bridge", "--sanc", "1000000", "--usdg", "1000000", "--split", "32", "--block-time", "3", "--difficulty", "600", "--out", join(tmp, "genesis.json")],
      { cwd: HERE, env: { ...process.env, BRIDGE_SEED_FILE: join(tmp, "bridge.seed") }, stdio: "inherit" });
    g.on("exit", (c) => (c ? rej(new Error("genesis failed")) : res()));
  });
  let node = startNode();
  await until(() => api("/api/bridge"), "node + bridge up", 60_000, 500);
  const cfg = await api("/api/bridge");
  ok(cfg.tokens.length === 2 && cfg.tokens.map((t) => t.symbol).sort().join() === "SANCQ1,USDG", `bridge config: ${cfg.tokens.map((t) => `${t.symbol}→${t.ticker} (reserve ${L.fmtAsset(t.reserve, t.asset)})`).join(", ")}`);

  // the user's SANCTUM wallet and its registered destination
  const me = L.keysFromSeed(L.randomBytes(32));
  const { dest } = await api("/api/bridge/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: me.quantum }) });
  await until(async () => (await api("/api/status")).height >= L.PARAMS.maturity, "reserve maturity");

  // ---- Robinhood → SANCTUM
  const uUsdg = usdg.connect(user), uS = stoken.connect(user), uB = bridge.connect(user);
  await (await uUsdg.approve(process.env.BRIDGE_ADDR, ethers.MaxUint256)).wait();
  await (await uS.approve(process.env.BRIDGE_ADDR, ethers.MaxUint256)).wait();
  // the node stops mining, takes both locks into its mempool, and is stopped before any block: after the restart
  // (mining again) the same payouts must go out
  node.kill(); await sleep(1500);
  node = startNode({ miner: false });
  await until(() => api("/api/bridge"), "node back without miner", 60_000, 500);
  await (await uB.lock(await usdg.getAddress(), 250n * 10n ** 6n, dest)).wait();
  await (await uB.lock(await stoken.getAddress(), ethers.parseUnits("1234.5", 18), dest)).wait();
  const { MINING_FUND_DEST } = await import("../server/bridge.mjs");
  await (await uB.lock(await stoken.getAddress(), ethers.parseUnits("500", 18), MINING_FUND_DEST)).wait();
  const pend = await until(async () => { const a = await api(`/api/bridge/activity?evm=${userAddr}`); return a.deposits.filter((d) => d.status === "sent").length === 2 ? a : null; }, "payouts in the mempool", 60_000, 1000);
  ok((await api("/api/status")).mempool === 2, "two payouts waiting in the mempool, no block yet");
  const firstIds = pend.deposits.map((d) => d.sanctumTx).filter(Boolean).sort().join();
  node.kill(); await sleep(1500);
  node = startNode();
  await until(() => api("/api/bridge"), "node back with miner", 60_000, 500);
  const mine = async () => {
    const st = await api("/api/status");
    const r = await api(`/api/outputs?from=0&limit=2000`);
    return { st, outs: L.scanBatch(me, r.outputs) };
  };
  const got = await until(async () => { const { outs } = await mine(); return outs.length >= 2 ? outs : null; }, "bridged outputs to arrive");
  const usdgOut = got.find((o) => o.a === 1), selOut = got.find((o) => o.a === 0);
  const act = await until(async () => { const a = await api(`/api/bridge/activity?evm=${userAddr}`); return a.deposits.filter((d) => d.status === "done").length === 2 ? a : null; }, "deposits done", 120_000, 1500);
  ok(act.deposits.map((d) => d.sanctumTx).filter(Boolean).sort().join() === firstIds, "after the restart the same payout txs landed (sent again byte for byte)");
  const dU = act.deposits.find((d) => d.symbol === "USDG"), dS = act.deposits.find((d) => d.symbol === "SANCQ1" && d.status === "done");
  ok(usdgOut && BigInt(usdgOut.v) === BigInt(dU.paid) && BigInt(dU.paid) + BigInt(dU.fee) === 250n * 10n ** 6n, `250 USDG locked → ${usdgOut && L.fmtAsset(usdgOut.v, 1)} USDG arrived + ${L.fmtAsset(dU.fee, 1)} network fee`);
  ok(selOut && BigInt(selOut.v) === BigInt(dS.paid) && BigInt(dS.paid) + BigInt(dS.fee) === 123_450_000n, `1,234.5 SANCQ1 locked → ${selOut && L.fmtAsset(selOut.v, 0)} SANCQ1 arrived (${L.asset(0).decimals} decimals) + ${L.fmtAsset(dS.fee, 0)} network fee`);
  const fundRow = (await api(`/api/bridge/activity?evm=${userAddr}`)).deposits.find((d) => d.status === "mining-fund");
  ok(fundRow && !fundRow.sanctumTx, "the mining-fund lock paid nothing out");
  ok((await api("/api/bridge")).tokens.find((t) => t.symbol === "SANCQ1").miningFund === ethers.parseUnits("500", 18).toString(), "the bridge reports 500 SANCQ1 locked for mining");

  // ---- SANCTUM → Robinhood: spend the USDG output to the bridge address with a memo naming the EVM address
  await until(async () => (await api("/api/status")).height >= usdgOut.h + L.PARAMS.maturity, "USDG output maturity");
  const st = await api("/api/status");
  const eligible = st.assets.find((a) => a.id === 1).eligible;
  const ids = L.pickRing(usdgOut.ai, eligible);
  const { members } = await api(`/api/ring?full=1&asset=1&ai=${ids.join(",")}`);
  const row = members.find((m) => m.g === usdgOut.g);
  const own = L.scanOutput(me, L.outFromApi(row));
  const { tx } = L.buildTx({
    inputs: [{ gidx: row.g, v: own.v, mask: own.mask, x: own.x, P: L.hexToBytes(row.P), C: L.hexToBytes(row.C), ring: members.map((m) => ({ gidx: m.g, P: L.hexToBytes(m.P), C: L.hexToBytes(m.C) })) }],
    dests: [{ addr: L.decodeAddress(cfg.bridgeAddress), v: 100n * 10n ** 6n, memo: evmMemo(userAddr) }], change: L.decodeAddress(me.quantum), asset: 1,
  });
  const sent = await api("/api/tx", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx: L.txToJson(tx) }) });
  ok(!!sent.id, `sent 100 USDG to the bridge on SANCTUM with a sealed memo (${sent.id.slice(0, 12)}…)`);
  const before = await usdg.balanceOf(userAddr);
  const rel = await until(async () => { const a = await api(`/api/bridge/activity?evm=${userAddr}`); const w = a.withdrawals[0]; return w && w.status === "released" ? w : null; }, "release on the EVM side");
  const after = await usdg.balanceOf(userAddr);
  ok(after - before === 100n * 10n ** 6n, `released on Robinhood side: +${ethers.formatUnits(after - before, 6)} USDG (tx ${rel.rhTx?.slice(0, 12)}…)`);
  const info = await bridge.tokenInfo(await usdg.getAddress());
  ok(info.locked === 150n * 10n ** 6n, `contract still owes exactly 150 USDG (${ethers.formatUnits(info.locked, 6)})`);

  // ---- restart: nothing paid twice
  node.kill(); await sleep(1500);
  node = startNode();
  await until(() => api("/api/bridge"), "node back", 60_000, 500);
  await sleep(8000);
  const again = await mine();
  ok(again.outs.filter((o) => o.cb === false && (o.a === 1 ? BigInt(o.v) === BigInt(dU.paid) : BigInt(o.v) === BigInt(dS.paid))).length === 2, "after restart: no second payout on SANCTUM");
  ok((await usdg.balanceOf(userAddr)) === after, "after restart: no second release on the EVM side");
} catch (e) {
  failed++;
  console.log("✗", e.message);
  try { const a = await api(`/api/bridge/activity?evm=${process.env.E2E_USER || ""}`); console.log("  deposits:", JSON.stringify(a.deposits.map((d) => [d.id, d.status, d.error]))); } catch {}
} finally {
  for (const p of procs) p.kill();
  rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : "all passed");
  process.exit(failed ? 1 : 0);
}
