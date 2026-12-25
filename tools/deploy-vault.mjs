// Deploy QuantumVault to Robinhood Chain and set its beta deposit caps. Dry run by default: prints the plan, balance and cost.
//   node tools/deploy-vault.mjs                              plan only (reads the deployer key, sends nothing)
//   node tools/deploy-vault.mjs --go                         deploy, cap ETH and USDG, leave deposits paused
//   node tools/deploy-vault.mjs --go --sanc 0xCA…            … and cap $SANCQ1 too
//   node tools/deploy-vault.mjs --go --open                  … with deposits open from the start
//   node tools/deploy-vault.mjs --caps [--sanc 0xCA…] [--go] the deployed vault: set the caps from the flags again
//   node tools/deploy-vault.mjs --deposits open|paused [--go] the deployed vault: open or pause deposits
//   --rpc <url> --config <file> --usdg <addr>: a rehearsal on a local chain (tools/vault-e2e.mjs runs one on an anvil fork)
// Caps in whole tokens: --eth-cap 5 --usdg-cap 10000 --sanc-cap 50000000; --default-cap (base units) for every other
// token, 0 by default: only the capped tokens can be deposited during the beta.
// The admin is the deployer key, ~/.config/sanctum/deployer.key (or SANCTUM_KEYS_DIR). Its only powers: pause deposits
// and set caps. It can never block, delay or take a withdrawal. Writes config/vault-<chainId>.json.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ethers } from "ethers";

const args = process.argv.slice(2);
const flag = (k) => args.includes(`--${k}`);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const RPC = opt("rpc", "https://robinhood-rpc.publicnode.com");
const USDG = opt("usdg", "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
const SANC = opt("sanc");
const CAPS = { eth: opt("eth-cap", "5"), usdg: opt("usdg-cap", "10000"), sanc: opt("sanc-cap", "50000000"), other: BigInt(opt("default-cap", "0")) };
const CFG = process.env.SANCTUM_KEYS_DIR || join(homedir(), ".config", "sanctum");
function key(name) {
  const f = join(CFG, name);
  if (!existsSync(f)) { console.error(`no ${f}: the vault admin is the deployer key`); process.exit(1); }
  return readFileSync(f, "utf8").trim();
}

const provider = new ethers.JsonRpcProvider(RPC);
const net = await provider.getNetwork();
const cfgFile = opt("config") ? resolve(opt("config")) : new URL(`../config/vault-${net.chainId}.json`, import.meta.url).pathname;
// a NonceManager: back-to-back transactions on a fast chain must not reuse a cached nonce
const admin = new ethers.NonceManager(new ethers.Wallet(key("deployer.key"), provider));
const adminAddr = await admin.getAddress();
const art = JSON.parse(readFileSync(new URL("../contracts/out/QuantumVault.sol/QuantumVault.json", import.meta.url), "utf8"));
const erc20 = (a) => new ethers.Contract(a, ["function decimals() view returns (uint8)", "function symbol() view returns (string)"], provider);

// the contract keeps its reentrancy lock in transient storage (EIP-1153): check the chain runs it before paying for a deploy
const tstore = await provider.call({ data: "0x600160005d60005c60005260206000f3" }).catch(() => "0x");
if (BigInt(tstore || "0x0") !== 1n) throw new Error("this chain does not run TSTORE/TLOAD (EIP-1153): QuantumVault would not work here");

async function capList() {
  const list = [{ name: "ETH", token: ethers.ZeroAddress, cap: ethers.parseUnits(CAPS.eth, 18) }];
  const tok = async (name, a, whole) => {
    const t = erc20(a), [dec, sym] = [Number(await t.decimals()), await t.symbol()];
    list.push({ name: `${sym} (${name})`, token: ethers.getAddress(a), cap: ethers.parseUnits(whole, dec), dec });
  };
  await tok("USDG", USDG, CAPS.usdg);
  if (SANC) await tok("$SANCQ1", SANC, CAPS.sanc);
  return list;
}
const show = (c) => `${c.name.padEnd(18)} cap ${ethers.formatUnits(c.cap, c.dec ?? 18)}`;

const gasPrice = (await provider.getFeeData()).gasPrice;
const bal = await provider.getBalance(adminAddr);
console.log(`chain ${net.chainId} · gas price ${ethers.formatUnits(gasPrice, "gwei")} gwei · EIP-1153 ok`);

// ---- the deployed vault: caps or deposits again
if (flag("caps") || opt("deposits")) {
  const saved = JSON.parse(readFileSync(cfgFile, "utf8"));
  const vault = new ethers.Contract(opt("vault", saved.contract), art.abi, admin);
  if ((await vault.admin()).toLowerCase() !== adminAddr.toLowerCase()) throw new Error(`the admin of ${saved.contract} is ${await vault.admin()}, not ${adminAddr}`);
  if (flag("caps")) {
    for (const c of await capList()) {
      console.log(`${show(c)}  (now ${await vault.capOf(c.token)}, held ${await vault.totalHeld(c.token)})`);
      if (flag("go")) await (await vault.setCap(c.token, c.cap)).wait(); else await vault.setCap.staticCall(c.token, c.cap);
    }
    if ((await vault.defaultCap()) !== CAPS.other) { if (flag("go")) await (await vault.setDefaultCap(CAPS.other)).wait(); else await vault.setDefaultCap.staticCall(CAPS.other); }
    console.log(flag("go") ? "✓ caps set" : "caps simulate fine. Run again with --go.");
  }
  if (opt("deposits")) {
    const paused = opt("deposits") === "paused";
    console.log(`deposits paused now: ${await vault.depositsPaused()} → ${paused}`);
    if (!flag("go")) { await vault.setDepositsPaused.staticCall(paused); console.log("  simulates fine. Run again with --go."); }
    else console.log(`✓ deposits ${paused ? "paused" : "open"} · tx ${(await (await vault.setDepositsPaused(paused)).wait()).hash}`);
  }
  process.exit(0);
}

// ---- a new deployment
const caps = await capList();
const initCode = art.bytecode.object + ethers.AbiCoder.defaultAbiCoder().encode(["address"], [adminAddr]).slice(2);
const estDeploy = await provider.estimateGas({ from: adminAddr, data: initCode });
const need = (estDeploy + BigInt(caps.length + 2) * 60_000n) * gasPrice;
console.log(`admin (deployer) ${adminAddr}  balance ${ethers.formatEther(bal)} ETH · needs ≈ ${ethers.formatEther(need)} ETH (+ margin)`);
console.log(`deploy ≈ ${estDeploy} gas · each withdrawal ≈ 175,000 gas on Robinhood Chain plus the L1 data fee (2,340 bytes of calldata)`);
for (const c of caps) console.log("  " + show(c));
console.log(`  other tokens        cap ${CAPS.other} (base units) · deposits ${flag("open") ? "open" : "paused (open later with --deposits open)"}`);
if (!flag("go")) { console.log("\nplan only. Run again with --go."); process.exit(0); }
if (existsSync(cfgFile)) throw new Error(`${cfgFile} exists: the vault is already deployed`);
if (bal < need) throw new Error("admin balance too low");

const factory = new ethers.ContractFactory(art.abi, art.bytecode.object, admin);
const vault = await factory.deploy(adminAddr);
const rc = await vault.deploymentTransaction().wait();
const addr = await vault.getAddress();
console.log(`✓ QuantumVault ${addr} (block ${rc.blockNumber}, tx ${rc.hash})`);
for (const c of caps) { await (await vault.setCap(c.token, c.cap)).wait(); console.log(`✓ ${show(c)}`); }
if (CAPS.other) { await (await vault.setDefaultCap(CAPS.other)).wait(); console.log(`✓ default cap ${CAPS.other}`); }
if (!flag("open")) { await (await vault.setDepositsPaused(true)).wait(); console.log("✓ deposits paused (open with --deposits open)"); }
writeFileSync(cfgFile, JSON.stringify({ chainId: Number(net.chainId), contract: addr, startBlock: rc.blockNumber, admin: adminAddr, tokens: caps.filter((c) => c.token !== ethers.ZeroAddress).map((c) => c.token) }, null, 1) + "\n");
console.log(`✓ ${cfgFile}`);
