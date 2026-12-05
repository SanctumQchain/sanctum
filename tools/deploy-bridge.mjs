// Deploy SanctumBridge to Robinhood Chain and map its tokens. Dry run by default: prints the plan, balances and cost.
//   node tools/deploy-bridge.mjs                         plan only (needs the keys; --new-keys creates any that are missing)
//   node tools/deploy-bridge.mjs --go                    deploy + map USDG, then pause (tools/launch.mjs opens it at launch)
//   node tools/deploy-bridge.mjs --go --sanc 0xCA…      … and map $SANCQ1 too
//   node tools/deploy-bridge.mjs --map-sanc 0xCA… [--go]          the deployed bridge: map $SANCQ1 (simulates without --go).
//                                                                  The mapping (asset 0, unit) can never change afterwards.
//   node tools/deploy-bridge.mjs --paused false|true [--go]        open or pause the bridge
//   --rpc <url> --config <file> --usdg <addr>: a rehearsal on a local chain, without touching config/bridge-4663.json
// Keys live in ~/.config/sanctum (or SANCTUM_KEYS_DIR, chmod 600): deployer.key (contract owner) and bridge-operator.key
// (releases; tools/launch.mjs copies it to the server). Writes config/bridge-<chainId>.json with the address and start
// block for the node.
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolve } from "node:path";
import { ethers } from "ethers";
import { useNetwork, asset } from "../lib/params.mjs";

useNetwork("beta"); // the network the bridge pays out on: its asset decimals fix each token's unit

const args = process.argv.slice(2);
const flag = (k) => args.includes(`--${k}`);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const RPC = opt("rpc", "https://robinhood-rpc.publicnode.com");
const USDG = opt("usdg", "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
// launch limits (raise later with setToken): USDG cap and daily release limit, $SANCQ1 cap = 1 billion
const LIMITS = {
  usdg: { cap: BigInt(opt("usdg-cap", "50000")) * 10n ** 6n, daily: BigInt(opt("usdg-daily", "10000")) * 10n ** 6n },
  sanc: { cap: BigInt(opt("sanc-cap", "1000000000")) * 10n ** 18n, daily: BigInt(opt("sanc-daily", "50000000")) * 10n ** 18n },
};
const CFG = process.env.SANCTUM_KEYS_DIR || join(homedir(), ".config", "sanctum");
function key(name) {
  const f = join(CFG, name);
  if (!existsSync(f)) {
    if (!flag("new-keys")) { console.error(`no ${f}: run once with --new-keys to create the deployer and operator keys`); process.exit(1); }
    mkdirSync(CFG, { recursive: true, mode: 0o700 });
    writeFileSync(f, ethers.Wallet.createRandom().privateKey + "\n", { mode: 0o600 }); chmodSync(f, 0o600);
    console.log(`created ${f}`);
  }
  return readFileSync(f, "utf8").trim();
}

const provider = new ethers.JsonRpcProvider(RPC);
const net = await provider.getNetwork();
const cfgFile = opt("config") ? resolve(opt("config")) : new URL(`../config/bridge-${net.chainId}.json`, import.meta.url).pathname;
const deployer = new ethers.Wallet(key("deployer.key"), provider);
const operator = new ethers.Wallet(key("bridge-operator.key"));
const art = JSON.parse(readFileSync(new URL("../contracts/out/SanctumBridge.sol/SanctumBridge.json", import.meta.url), "utf8"));
const gasPrice = (await provider.getFeeData()).gasPrice;
const [bal, opBal] = await Promise.all([provider.getBalance(deployer.address), provider.getBalance(operator.address)]);
const initCode = art.bytecode.object + ethers.AbiCoder.defaultAbiCoder().encode(["address"], [operator.address]).slice(2);
const estDeploy = await provider.estimateGas({ from: deployer.address, data: initCode });
const need = (estDeploy + 3n * 130_000n) * gasPrice; // deploy, map USDG, pause
console.log(`chain ${net.chainId} · gas price ${ethers.formatUnits(gasPrice, "gwei")} gwei`);
console.log(`deployer (owner)  ${deployer.address}  balance ${ethers.formatEther(bal)} ETH  · needs ≈ ${ethers.formatEther(need)} ETH (+ margin)`);
console.log(`operator          ${operator.address}  balance ${ethers.formatEther(opBal)} ETH  · each release ≈ ${ethers.formatEther(95_000n * gasPrice)} ETH`);
console.log(`limits: USDG cap ${ethers.formatUnits(LIMITS.usdg.cap, 6)} / day ${ethers.formatUnits(LIMITS.usdg.daily, 6)} · SANCQ1 cap ${ethers.formatUnits(LIMITS.sanc.cap, 18)} / day ${ethers.formatUnits(LIMITS.sanc.daily, 18)}`);

const sancCa = opt("sanc") || opt("map-sanc");
const SANC_DEC = asset(0).decimals;
async function mapSanc(bridge, { simulate = false } = {}) {
  const t = new ethers.Contract(sancCa, ["function decimals() view returns (uint8)", "function symbol() view returns (string)", "function totalSupply() view returns (uint256)"], provider);
  const [dec, sym, supply] = [Number(await t.decimals()), await t.symbol(), await t.totalSupply()];
  if (dec < SANC_DEC) throw new Error(`$SANCQ1 has ${dec} decimals, the SANCTUM chain uses ${SANC_DEC}`);
  const unit = 10n ** BigInt(dec - SANC_DEC);
  const cap = opt("sanc-cap") ? LIMITS.sanc.cap : supply; // default: the whole supply may be bridged
  const have = await bridge.tokenInfo(sancCa);
  if (have.unit !== 0n && (have.unit !== unit || Number(have.asset) !== 0)) throw new Error(`already mapped to asset ${have.asset} unit ${have.unit}`);
  console.log(`${sym} ${sancCa}: ${dec} decimals, supply ${ethers.formatUnits(supply, dec)} → SANCQ1, asset 0 (${SANC_DEC} decimals), unit ${unit}`);
  console.log(`  cap ${ethers.formatUnits(cap, dec)} · daily release limit ${ethers.formatUnits(LIMITS.sanc.daily, dec)}`);
  if (simulate) { await bridge.setToken.staticCall(sancCa, true, 0, unit, cap, LIMITS.sanc.daily); console.log("  setToken simulates fine (from the owner key). Run again with --go."); return; }
  const rc = await (await bridge.setToken(sancCa, true, 0, unit, cap, LIMITS.sanc.daily)).wait();
  console.log(`✓ mapped ${sym} → asset 0 (unit ${unit}) · tx ${rc.hash}`);
}

if (opt("map-sanc") || opt("paused")) {
  const saved = JSON.parse(readFileSync(cfgFile, "utf8"));
  const bridge = new ethers.Contract(opt("bridge", saved.contract), art.abi, deployer);
  if (opt("map-sanc")) {
    await mapSanc(bridge, { simulate: !flag("go") });
    if (flag("go")) { saved.tokens = [...new Set([...saved.tokens, ethers.getAddress(sancCa)])]; saved.sanctum = ethers.getAddress(sancCa); writeFileSync(cfgFile, JSON.stringify(saved, null, 1) + "\n"); console.log(`✓ ${cfgFile}`); }
  }
  if (opt("paused")) {
    const want = opt("paused") === "true";
    console.log(`bridge ${await bridge.getAddress()} paused now: ${await bridge.paused()} → ${want}`);
    if (!flag("go")) { await bridge.setPaused.staticCall(want); console.log("  setPaused simulates fine. Run again with --go."); }
    else console.log(`✓ paused = ${want} · tx ${(await (await bridge.setPaused(want)).wait()).hash}`);
  }
  process.exit(0);
}
if (!flag("go")) { console.log("\nplan only. Fund the deployer, then run again with --go."); process.exit(0); }
if (bal < need) throw new Error("deployer balance too low");
const out = cfgFile;
if (existsSync(out)) throw new Error(`${out} exists: the bridge is already deployed`);
const factory = new ethers.ContractFactory(art.abi, art.bytecode.object, deployer);
const bridge = await factory.deploy(operator.address);
const rc = await bridge.deploymentTransaction().wait();
const addr = await bridge.getAddress();
console.log(`✓ SanctumBridge ${addr} (block ${rc.blockNumber}, tx ${rc.hash})`);
await (await bridge.setToken(USDG, true, 1, 1, LIMITS.usdg.cap, LIMITS.usdg.daily)).wait();
console.log("✓ mapped USDG → asset 1");
const tokens = [ethers.getAddress(USDG)];
if (opt("sanc")) { await mapSanc(bridge); tokens.push(ethers.getAddress(sancCa)); }
// closed until launch day: nobody can lock before the Mainnet Beta node is there to pay out
if (!flag("open")) { await (await bridge.setPaused(true)).wait(); console.log("✓ paused (tools/launch.mjs opens it)"); }
writeFileSync(out, JSON.stringify({ chainId: Number(net.chainId), contract: addr, startBlock: rc.blockNumber, owner: deployer.address, operator: operator.address, tokens }, null, 1) + "\n");
console.log(`✓ ${out}`);
