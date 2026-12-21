// Launch day for $SANCQ1: one command takes SANCTUM from the testnet to Mainnet Beta with the bridge open.
//   node tools/launch.mjs <CA>               checks everything and prints the plan; changes nothing
//   node tools/launch.mjs <CA> --go          does it; after a failure run it again: finished steps are skipped
//   node tools/launch.mjs --rollback --go    pauses the bridge and puts the server back on the testnet
//   node tools/launch.mjs rehearse           the whole flow on a local chain (anvil, mock tokens, a local node): no real money
//
// Steps with --go:
//   1. map $SANCQ1 on the bridge contract: asset 0, unit 10^(decimals-5). Permanent, cannot be changed afterwards.
//   2. Mainnet Beta genesis, made on the server (the bridge seed is created there and never leaves it): the SANCQ1
//      reserve is the token's total supply on Robinhood Chain (less any mining fund), plus the USDG reserve.
//   3. the CA into config/site.json (site, /verify, bot, buy tracker), commit with the genesis and bridge config.
//   4. secrets/node.env on the server (NETWORK=beta, BRIDGE=1, contract, tokens, operator key, miner address), deploy.
//   5. checks: the node runs sanctum-beta-1 from exactly this genesis, the bridge service sees both tokens, pages say beta.
//   6. open the bridge (setPaused false), check it reads open.
//
// Before launch day, once (keys and ETH only with the owner's go):
//   node tools/deploy-bridge.mjs --new-keys    creates ~/.config/sanctum/deployer.key + bridge-operator.key, shows the cost
//   (owner sends ETH to the deployer and the operator)
//   node tools/deploy-bridge.mjs --go          contract on Robinhood Chain, USDG mapped, paused; then commit config/bridge-4663.json
//   node tools/verify-source.mjs               its source on Blockscout and Sourcify
//
// Options: --usdg-reserve 10000000 --split 128 --fund <SANCQ1> --fund-days <days> (mining fund; its $SANCQ1 must be locked
// with MINING_FUND_DEST before the network starts) --rpc <url> (this machine) --server-rpc <url> (genesis + bridge service)
// --any-symbol (token symbol other than SANCQ1)
// Rehearsal only: --local <dir> (a local node instead of the server) --config <bridge json> --port <n> --block-time <s> --difficulty <n>
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, openSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ethers } from "ethers";

const HERE = new URL("..", import.meta.url).pathname;
const args = process.argv.slice(2);
const flag = (k) => args.includes(`--${k}`);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const GO = flag("go");
// this machine signs through RPC (the official endpoint can be blocked by a local resolver); the server reads SERVER_RPC
const RPC = opt("rpc", "https://robinhood-rpc.publicnode.com");
const KEYS = process.env.SANCTUM_KEYS_DIR || join(homedir(), ".config", "sanctum");
const LOCAL = opt("local") ? resolve(opt("local")) : null;
const SERVER_RPC = opt("server-rpc", LOCAL ? RPC : "https://rpc.mainnet.chain.robinhood.com");
const PORT = Number(opt("port", 9331));
const SITE_URL = LOCAL ? `http://127.0.0.1:${PORT}` : "https://sanctumchain.network";
const SRV = "/srv/sanctum";
const USDG_MAINNET = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const BRIDGE_ABI = [
  "function owner() view returns (address)", "function operator() view returns (address)", "function paused() view returns (bool)", "function lockCount() view returns (uint256)",
  "function tokenInfo(address) view returns (tuple(bool enabled, uint8 asset, uint64 unit, uint128 cap, uint128 locked, uint128 dailyLimit, uint128 windowReleased, uint64 windowStart))",
];
const ERC20 = ["function symbol() view returns (string)", "function decimals() view returns (uint8)", "function totalSupply() view returns (uint256)"];

let problems = 0;
const ok = (m) => console.log(`  ✓ ${m}`);
const warn = (m) => console.log(`  ! ${m}`);
const bad = (m) => { console.log(`  ✗ ${m}`); problems++; };
const step = (n, m) => console.log(`\n${n}. ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sh(cmd, argv, { env = {}, capture = false } = {}) {
  const r = spawnSync(cmd, argv, { cwd: HERE, env: { ...process.env, ...env }, stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit", encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${argv.slice(0, 3).join(" ")}… failed (exit ${r.status})`);
  return capture ? r.stdout.trim() : "";
}
const node = (argv, o) => sh(process.execPath, argv, o);
// the server, through the local (gitignored) deploy.sh: it holds the host and key, this file does not
const remote = (cmd) => sh("./deploy.sh", ["run", cmd], { capture: true });
const put = (local, path) => sh("./deploy.sh", ["put", local, path]);
const get = (path, local) => sh("./deploy.sh", ["get", path, local]);
async function until(fn, what, ms = 120_000, every = 2000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await sleep(every);
  }
}
const getJson = async (p) => { const r = await fetch(SITE_URL + p, { signal: AbortSignal.timeout(10_000) }); if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`); return r.json(); };
const readKey = (name) => { const f = join(KEYS, name); return existsSync(f) ? readFileSync(f, "utf8").trim() : null; };

const provider = args[0] === "rehearse" ? null : new ethers.JsonRpcProvider(RPC);
const cfgFile = opt("config") ? resolve(opt("config")) : join(HERE, "config", "bridge-4663.json");
const genesisFile = LOCAL ? join(LOCAL, "genesis-beta.json") : join(HERE, "config", "genesis-beta.json");
const siteFile = LOCAL ? join(LOCAL, "site.json") : join(HERE, "config", "site.json");
const bridgeTool = (more) => node(["tools/deploy-bridge.mjs", "--rpc", RPC, "--config", cfgFile, ...more]);

// ------------------------------------------------------------------ launch
async function launch(caArg) {
  const ca = ethers.getAddress(caArg);
  console.log(`SANCTUM launch · $SANCQ1 ${ca} · ${GO ? "GO" : "check only (add --go to launch)"} · ${LOCAL ? `rehearsal, local node in ${LOCAL}` : "server"}`);

  step(0, "checks");
  const net = await provider.getNetwork();
  ok(`Robinhood Chain RPC ${RPC} · chain ${net.chainId}`);
  const token = new ethers.Contract(ca, ERC20, provider);
  if ((await provider.getCode(ca)) === "0x") throw new Error(`${ca} has no contract on chain ${net.chainId}`);
  const [sym, dec, supply] = [await token.symbol(), Number(await token.decimals()), await token.totalSupply()];
  (sym === "SANCQ1" || flag("any-symbol") ? ok : bad)(`token ${sym}, ${dec} decimals, total supply ${ethers.formatUnits(supply, dec)}`);
  if (dec < 5) bad("the token needs at least 5 decimals (SANCQ1 on SANCTUM has 5)");
  if (supply === 0n) bad("total supply is 0");
  const unit = 10n ** BigInt(Math.max(0, dec - 5));

  if (!existsSync(cfgFile)) throw new Error(`no ${cfgFile}: deploy the bridge first (node tools/deploy-bridge.mjs --go)`);
  const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
  const usdg = cfg.tokens[0];
  const bridge = new ethers.Contract(cfg.contract, BRIDGE_ABI, provider);
  if ((await provider.getCode(cfg.contract)) === "0x") throw new Error(`bridge ${cfg.contract} has no code on chain ${net.chainId}`);
  const [owner, operator, paused, usdgInfo, sancInfo] = await Promise.all([bridge.owner(), bridge.operator(), bridge.paused(), bridge.tokenInfo(usdg), bridge.tokenInfo(ca)]);
  ok(`bridge ${cfg.contract} (deployed at block ${cfg.startBlock}) · ${paused ? "paused" : "OPEN"}`);
  (usdgInfo.enabled && usdgInfo.unit === 1n && Number(usdgInfo.asset) === 1 ? ok : bad)(`USDG ${usdg} mapped to asset 1`);
  if (sancInfo.unit === 0n) ok(`$SANCQ1 not mapped yet (step 1 maps it: asset 0, unit ${unit})`);
  else (sancInfo.unit === unit && Number(sancInfo.asset) === 0 ? ok : bad)(`$SANCQ1 already mapped: asset ${sancInfo.asset}, unit ${sancInfo.unit}`);

  const dk = readKey("deployer.key"), okey = readKey("bridge-operator.key");
  if (!dk || !okey) throw new Error(`keys missing in ${KEYS} (deployer.key, bridge-operator.key)`);
  const deployer = new ethers.Wallet(dk), op = new ethers.Wallet(okey);
  (deployer.address === owner ? ok : bad)(`deployer key ${deployer.address} is the bridge owner`);
  (op.address === operator ? ok : bad)(`operator key ${op.address} is the bridge operator`);
  const gas = (await provider.getFeeData()).gasPrice;
  const [dBal, oBal] = await Promise.all([provider.getBalance(deployer.address), provider.getBalance(op.address)]);
  (dBal >= 3n * 160_000n * gas ? ok : bad)(`deployer ${ethers.formatEther(dBal)} ETH (needs ≈ ${ethers.formatEther(3n * 160_000n * gas)} for map + open)`);
  (oBal >= 20n * 100_000n * gas ? ok : warn)(`operator ${ethers.formatEther(oBal)} ETH (≈ ${(oBal / (100_000n * (gas || 1n))).toString()} releases)`);

  if (existsSync(genesisFile)) {
    const g = JSON.parse(readFileSync(genesisFile, "utf8"));
    if (g.supplySource?.token === ca) ok(`genesis already made for this token (${g.genesisId.slice(0, 16)}…)`);
    else bad(`${genesisFile} exists for ${g.supplySource?.token || "no token"}: remove it only if that network never went live`);
  }
  if (!LOCAL) {
    const dirty = sh("git", ["status", "--porcelain"], { capture: true });
    (dirty ? bad : ok)(dirty ? "git tree has uncommitted changes (deploy ships HEAD): commit first" : "git tree clean");
    if (!existsSync(join(HERE, "deploy.sh"))) bad("deploy.sh (local, gitignored) is missing");
    else {
      const r = remote(`test -f ${SRV}/secrets/node.env && grep -c NETWORK=beta ${SRV}/secrets/node.env || echo testnet; test -f ${SRV}/secrets/bridge.seed && echo seed || echo noseed`);
      ok(`server reachable · runs ${r.split("\n")[0] === "1" ? "Mainnet Beta already" : "the testnet"} · bridge seed ${r.includes("noseed") ? "made in step 2" : "exists"}`);
    }
    try {
      const v = await fetch(`https://robinhoodchain.blockscout.com/api/v2/smart-contracts/${cfg.contract}`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json());
      (v?.is_verified ? ok : warn)(v?.is_verified ? "bridge source verified on Blockscout" : "bridge source not verified on Blockscout yet (the docs say it is: verify it before announcing)");
    } catch {
      // Blockscout's API sits behind Cloudflare for scripts; Sourcify answers the same question
      const sc = await fetch(`https://sourcify.dev/server/v2/contract/4663/${cfg.contract}`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).catch(() => null);
      (sc?.match ? ok : warn)(sc?.match ? `bridge source verified (Sourcify: ${sc.match})` : "could not confirm the bridge source is verified (node tools/verify-source.mjs)");
    }
  }
  const fund = opt("fund");
  console.log(`  plan: USDG reserve ${opt("usdg-reserve", "10000000")} · split ${opt("split", "128")} · ${fund ? `mining fund ${fund} SANCQ1 over ${opt("fund-days", "730")} days` : "no mining fund (blocks pay their fees)"}`);
  if (problems) throw new Error(`${problems} problem(s) above: nothing was changed`);
  if (!GO) { console.log("\nAll checks pass. Run again with --go to launch."); return; }

  // 1 ------------------------------------------------------------ map $SANCQ1
  step(1, "map $SANCQ1 on the bridge");
  if ((await bridge.tokenInfo(ca)).unit === 0n) { bridgeTool(["--map-sanc", ca, "--go"]); ok("mapped"); }
  else ok("already mapped");
  const cfg2 = JSON.parse(readFileSync(cfgFile, "utf8"));
  if (!cfg2.tokens.map((t) => t.toLowerCase()).includes(ca.toLowerCase())) { cfg2.tokens.push(ca); cfg2.sanctum = ca; writeFileSync(cfgFile, JSON.stringify(cfg2, null, 1) + "\n"); }

  // 2 ------------------------------------------------------------ genesis
  step(2, "Mainnet Beta genesis");
  if (!existsSync(genesisFile)) {
    const gArgs = ["tools/genesis.mjs", "beta", "--to", "bridge", "--sanc-from", ca, "--rpc", SERVER_RPC, "--usdg", opt("usdg-reserve", "10000000"), "--split", opt("split", "128"),
      ...(fund ? ["--fund", fund, "--fund-days", opt("fund-days", "730")] : []),
      ...(opt("block-time") ? ["--block-time", opt("block-time")] : []), ...(opt("difficulty") ? ["--difficulty", opt("difficulty")] : [])];
    if (LOCAL) node([...gArgs, "--out", genesisFile], { env: { BRIDGE_SEED_FILE: join(LOCAL, "bridge.seed") } });
    else {
      console.log(remote(`cd ${SRV} && BRIDGE_SEED_FILE=${SRV}/secrets/bridge.seed node ${gArgs.join(" ")} --out ${SRV}/secrets/genesis-beta.json && chown sanctum:sanctum ${SRV}/secrets/bridge.seed ${SRV}/secrets/genesis-beta.json && chmod 600 ${SRV}/secrets/bridge.seed`));
      get(`${SRV}/secrets/genesis-beta.json`, genesisFile);
    }
  }
  const genesis = JSON.parse(readFileSync(genesisFile, "utf8"));
  if (genesis.supplySource?.token !== ca) throw new Error("the genesis file is for another token");
  ok(`genesis ${genesis.genesisId} · ${genesis.reserves.map((r) => `${r.display} ${r.ticker}`).join(" + ")}`);

  // 3 ------------------------------------------------------------ CA on the site
  step(3, "CA into the site config");
  const site = JSON.parse(readFileSync(LOCAL ? join(HERE, "config", "site.json") : siteFile, "utf8"));
  Object.assign(site, { ca, buyUrl: `https://ponsfamily.com/launchpad/${ca.toLowerCase()}`, chartUrl: `https://dexscreener.com/robinhood/${ca}` });
  writeFileSync(siteFile, JSON.stringify(site) + "\n");
  ok(`${siteFile}: ca ${ca}`);
  if (!LOCAL) {
    sh("git", ["add", "config/site.json", "config/genesis-beta.json", "config/bridge-4663.json"]);
    if (sh("git", ["status", "--porcelain"], { capture: true })) { sh("git", ["commit", "-q", "-m", `Launch: $SANCQ1 ${ca} on Robinhood Chain, SANCTUM Mainnet Beta genesis`]); ok("committed"); }
    else ok("already committed");
  }

  // 4 ------------------------------------------------------------ the node on Mainnet Beta
  step(4, "the node switches to Mainnet Beta");
  const dir = LOCAL || SRV;
  // nothing was ever locked: the bridge service starts at today's block instead of reading every block since the contract
  // was deployed (millions of them), so the first deposits are paid right away
  const startBlock = (await bridge.lockCount()) === 0n ? (await provider.getBlockNumber()) - 100 : cfg.startBlock;
  const already = await getJson("/api/network").then((n) => n.network === "sanctum-beta-1", () => false);
  const env = {
    NETWORK: "beta", DATA_DIR: join(dir, "data-beta"), GENESIS_FILE: LOCAL ? genesisFile : `${SRV}/config/genesis-beta.json`,
    BRIDGE: "1", BRIDGE_CONTRACT: cfg.contract, BRIDGE_TOKENS: `${usdg},${ca}`, BRIDGE_START_BLOCK: String(Math.max(startBlock, cfg.startBlock)),
    BRIDGE_OPERATOR_KEY_FILE: join(LOCAL ? KEYS : `${SRV}/secrets`, "bridge-operator.key"), BRIDGE_SEED_FILE: join(LOCAL || `${SRV}/secrets`, "bridge.seed"), BRIDGE_RPC: SERVER_RPC,
    BRIDGE_PUBLIC_RPC: RPC, // what the bridge page hands to a wallet that does not know the chain yet: reachable where the official one is blocked
  };
  if (already) {
    ok("the node already runs Mainnet Beta");
  } else if (LOCAL) {
    env.MINER_ADDRESS = node(["tools/seed-address.mjs", join(LOCAL, "miner.seed"), "--create"], { capture: true });
    await startLocalNode(env);
    ok(`local node started, miner pays ${env.MINER_ADDRESS.slice(0, 20)}…`);
  } else {
    env.MINER_ADDRESS = remote(`node ${SRV}/tools/seed-address.mjs ${SRV}/secrets/miner.seed --create && chown sanctum:sanctum ${SRV}/secrets/miner.seed`).split("\n").pop();
    if (remote(`test -f ${SRV}/secrets/bridge-operator.key && echo yes || echo no`) !== "yes") {
      put(join(KEYS, "bridge-operator.key"), `${SRV}/secrets/bridge-operator.key`);
      remote(`chown sanctum:sanctum ${SRV}/secrets/bridge-operator.key && chmod 600 ${SRV}/secrets/bridge-operator.key`);
    }
    const tmp = mkdtempSync(join(tmpdir(), "sanctum-env-"));
    writeFileSync(join(tmp, "node.env"), Object.entries(env).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
    put(join(tmp, "node.env"), `${SRV}/secrets/node.env`);
    rmSync(tmp, { recursive: true, force: true });
    remote(`chown sanctum:sanctum ${SRV}/secrets/node.env && chmod 600 ${SRV}/secrets/node.env && mkdir -p ${SRV}/data-beta && chown sanctum:sanctum ${SRV}/data-beta`);
    sh("./deploy.sh", []);
    ok(`deployed with secrets/node.env, miner pays ${env.MINER_ADDRESS.slice(0, 20)}…`);
  }

  // 5 ------------------------------------------------------------ checks
  step(5, "checks");
  const nw = await until(async () => { const n = await getJson("/api/network"); return n.network === "sanctum-beta-1" ? n : null; }, "the node on sanctum-beta-1", 180_000);
  (nw.multiAsset && !nw.faucet ? ok : bad)(`node runs ${nw.network}: ${nw.assets.map((a) => a.ticker).join(" + ")}, faucet ${nw.faucet ? "ON" : "off"}`);
  const b0 = await getJson("/api/block/0");
  (b0.id === genesis.genesisId ? ok : bad)(`block 0 is the genesis ${b0.id.slice(0, 16)}…`);
  const br = await until(() => getJson("/api/bridge"), "the bridge service", 60_000);
  const sanc = br.tokens.find((t) => t.token.toLowerCase() === ca.toLowerCase()), us = br.tokens.find((t) => t.token.toLowerCase() === usdg.toLowerCase());
  (br.contract.toLowerCase() === cfg.contract.toLowerCase() && sanc && us ? ok : bad)(`bridge service: ${br.tokens.map((t) => `${t.symbol}→${t.ticker}`).join(", ")}`);
  const html = await fetch(SITE_URL + "/").then((r) => r.text());
  (html.includes('data-net="beta"') ? ok : bad)("pages are served as Mainnet Beta");
  const cj = await fetch(SITE_URL + "/config.js").then((r) => r.text());
  (cj.includes(ca) ? ok : bad)("the site carries the CA");
  if (problems) throw new Error(`${problems} problem(s) in the checks: the bridge stays paused. Fix, then run again (or --rollback --go)`);

  // 6 ------------------------------------------------------------ open
  step(6, "open the bridge");
  if (await bridge.paused()) bridgeTool(["--paused", "false", "--go"]);
  await until(async () => (await getJson("/api/bridge")).paused === false, "the bridge to read open", 60_000, 3000);
  ok("the bridge is OPEN");
  console.log(`\nSANCTUM Mainnet Beta is live with the bridge open.${LOCAL ? "" : `
Next: a small test lock from a team wallet (1 USDG + a little $SANCQ1) at ${SITE_URL}/bridge, push to GitHub,
then the announcement on X and Telegram once the owner says go. Emergency: node tools/launch.mjs --rollback --go`}`);
}

let localNode = null;
async function startLocalNode(env) {
  mkdirSync(env.DATA_DIR, { recursive: true });
  const log = openSync(join(LOCAL, "node.log"), "a");
  localNode = spawn(process.execPath, ["server.mjs"], {
    cwd: HERE, detached: true, stdio: ["ignore", log, log],
    env: { ...process.env, ...env, PORT: String(PORT), SITE_CONFIG_FILE: siteFile, FAUCET: "0", MINER_DUTY: "1", MINER_THREADS: "1", BRIDGE_RH_CONFIRMATIONS: "1", BRIDGE_POLL_MS: "1500" },
  });
  writeFileSync(join(LOCAL, "node.pid"), String(localNode.pid));
  localNode.unref();
}

// ------------------------------------------------------------------ rollback
async function rollback() {
  console.log(`SANCTUM rollback · ${GO ? "GO" : "check only (add --go)"}`);
  if (existsSync(cfgFile)) {
    const cfg = JSON.parse(readFileSync(cfgFile, "utf8"));
    const paused = await new ethers.Contract(cfg.contract, BRIDGE_ABI, provider).paused();
    if (paused) ok("bridge already paused");
    else if (GO) { bridgeTool(["--paused", "true", "--go"]); ok("bridge paused"); }
    else console.log("  would pause the bridge");
  }
  if (LOCAL) {
    const pf = join(LOCAL, "node.pid");
    if (existsSync(pf) && GO) { try { process.kill(Number(readFileSync(pf, "utf8"))); } catch {} ok("local node stopped"); }
    return;
  }
  if (!GO) { console.log("  would move secrets/node.env aside and restart the node on the testnet"); return; }
  const ts = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  remote(`f=${SRV}/secrets/node.env; [ -f $f ] && mv $f $f.off-${ts}; systemctl restart sanctum sanctum-bot`);
  const n = await until(async () => { const v = await getJson("/api/network"); return v.network === "sanctum-testnet-1" ? v : null; }, "the testnet back", 120_000);
  ok(`node back on ${n.network} (Mainnet Beta data kept in ${SRV}/data-beta, env in secrets/node.env.off-${ts})`);
}

// ------------------------------------------------------------------ rehearsal
async function rehearse() {
  const tmp = mkdtempSync(join(tmpdir(), "sanctum-launch-"));
  const keys = join(tmp, "keys"), nodeDir = join(tmp, "node");
  mkdirSync(keys, { mode: 0o700 }); mkdirSync(nodeDir);
  const EVM_PORT = 8549, EVM = `http://127.0.0.1:${EVM_PORT}`, NPORT = 9332;
  // anvil's well-known development keys (no value anywhere)
  const K = { owner: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", operator: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d", user: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" };
  writeFileSync(join(keys, "deployer.key"), K.owner + "\n", { mode: 0o600 });
  writeFileSync(join(keys, "bridge-operator.key"), K.operator + "\n", { mode: 0o600 });
  const anvil = spawn("anvil", ["--port", String(EVM_PORT), "--chain-id", "4663", "--block-time", "1", "--silent"], { stdio: "ignore" });
  let failed = 0;
  const check = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) failed++; };
  const self = (more) => node(["tools/launch.mjs", ...more, "--local", nodeDir, "--rpc", EVM, "--config", join(tmp, "bridge.json"), "--port", String(NPORT)], { env: { SANCTUM_KEYS_DIR: keys } });
  const api = async (p, o) => { const r = await fetch(`http://127.0.0.1:${NPORT}${p}`, o); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; };
  try {
    const p = new ethers.JsonRpcProvider(EVM, ethers.Network.from(4663), { staticNetwork: true, cacheTimeout: -1 });
    await until(() => p.getBlockNumber().then(() => true), "anvil", 20_000, 300);
    // plain wallets: the deployer key also signs in the child processes, so each tx asks the chain for its nonce
    const owner = new ethers.Wallet(K.owner, p), user = new ethers.NonceManager(new ethers.Wallet(K.user, p));
    const art = (f, n) => JSON.parse(readFileSync(join(HERE, "contracts/out", f, `${n}.json`), "utf8"));
    const mock = art("SanctumBridge.t.sol", "MockToken");
    const deploy = async (...a) => { const c = await new ethers.ContractFactory(mock.abi, mock.bytecode.object, owner).deploy(...a); await c.waitForDeployment(); return c; };
    const usdg = await deploy("USDG", 6, 0);
    console.log("— before launch day: deploy the bridge (USDG mapped, paused)");
    node(["tools/deploy-bridge.mjs", "--rpc", EVM, "--config", join(tmp, "bridge.json"), "--usdg", await usdg.getAddress(), "--go"], { env: { SANCTUM_KEYS_DIR: keys } });
    const cfg = JSON.parse(readFileSync(join(tmp, "bridge.json"), "utf8"));
    const bridge = new ethers.Contract(cfg.contract, [...BRIDGE_ABI, "function lock(address token, uint256 amount, bytes32 dest) returns (uint256)"], user);
    check(await bridge.paused(), "the bridge waits paused before launch");

    console.log("— the token launches: 1,000,000,000 $SANCQ1, 18 decimals");
    const sanc = await deploy("SANCQ1", 18, 0);
    await (await sanc.mint(await owner.getAddress(), ethers.parseUnits("1000000000", 18))).wait();
    const CA = await sanc.getAddress();

    console.log("— launch.mjs, check only");
    self([CA]);
    console.log("— launch.mjs --go");
    self([CA, "--go", "--block-time", "3", "--difficulty", "600"]);
    check(!(await bridge.paused()), "the bridge is open on chain");
    const g = JSON.parse(readFileSync(join(nodeDir, "genesis-beta.json"), "utf8"));
    check(g.reserves.find((r) => r.ticker === "SANCQ1")?.amount === (10n ** 9n * 10n ** 5n).toString(), `SANCQ1 reserve = the whole supply (${g.reserves.map((r) => `${r.display} ${r.ticker}`).join(" + ")})`);
    console.log("— launch.mjs --go again: everything already done");
    self([CA, "--go"]);

    console.log("— a holder bridges in");
    const { keysFromSeed, randomBytes } = await import("../lib/crypto.mjs");
    const me = keysFromSeed(randomBytes(32));
    await (await usdg.connect(owner).mint(await user.getAddress(), 500n * 10n ** 6n)).wait();
    await (await sanc.connect(owner).transfer(await user.getAddress(), ethers.parseUnits("5000", 18))).wait();
    const { dest } = await api("/api/bridge/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: me.quantum }) });
    await (await usdg.connect(user).approve(cfg.contract, ethers.MaxUint256)).wait();
    await (await sanc.connect(user).approve(cfg.contract, ethers.MaxUint256)).wait();
    await until(async () => (await api("/api/status")).height >= 10, "reserve maturity", 300_000);
    await (await bridge.lock(await usdg.getAddress(), 100n * 10n ** 6n, dest)).wait();
    await (await bridge.lock(CA, ethers.parseUnits("1234", 18), dest)).wait();
    const act = await until(async () => { const a = await api(`/api/bridge/activity?evm=${await user.getAddress()}`); return a.deposits.filter((d) => d.status === "done").length === 2 ? a : null; }, "both deposits paid out", 300_000);
    check(true, `paid out on SANCTUM: ${act.deposits.map((d) => `${d.symbol} ${d.status}`).join(", ")}`);

    console.log("— the bot reads Mainnet Beta");
    const facts = node(["-e", `import("./bot/facts.mjs").then(async (f) => { await f.chain(); const { makeTools } = await import("./bot/tools.mjs"); const run = makeTools({ facts: f }); console.log(f.beta(), "|", await f.factsBlock(), "|get_ca", JSON.stringify(await run("get_ca"))); })`],
      { env: { NODE_URL: `http://127.0.0.1:${NPORT}`, SITE_CONFIG_FILE: join(nodeDir, "site.json") }, capture: true });
    check(facts.startsWith("true"), "bot sees Mainnet Beta");
    check(facts.includes("HAS LAUNCHED") && facts.split("|get_ca")[1]?.includes(CA), "bot knows it launched and get_ca gives the CA");
    check(/BRIDGE \(read from the contract just now\): OPEN/.test(facts), "bot reads the bridge as open");
    check(!/tSANCQ1 is the testnet coin/.test(facts), "bot FAQ is the Mainnet Beta one");

    console.log("— rollback");
    self(["--rollback", "--go"]);
    check(await bridge.paused(), "rollback paused the bridge");
  } catch (e) {
    failed++;
    console.log("✗", e.message);
    try { console.log(readFileSync(join(nodeDir, "node.log"), "utf8").split("\n").slice(-15).join("\n")); } catch {}
  } finally {
    try { process.kill(Number(readFileSync(join(nodeDir, "node.pid"), "utf8"))); } catch {}
    anvil.kill();
    rmSync(tmp, { recursive: true, force: true });
    console.log(failed ? `\nrehearsal: ${failed} failed` : "\nrehearsal: all passed");
    process.exit(failed ? 1 : 0);
  }
}

// ------------------------------------------------------------------
try {
  if (args[0] === "rehearse") await rehearse();
  else if (flag("rollback")) await rollback();
  else {
    const ca = args.find((a) => /^0x[0-9a-fA-F]{40}$/.test(a));
    if (!ca) { console.log("usage: node tools/launch.mjs <CA> [--go] · --rollback [--go] · rehearse"); process.exit(2); }
    await launch(ca);
  }
} catch (e) {
  console.log(`\n✗ ${e.message}`);
  process.exit(1);
}
