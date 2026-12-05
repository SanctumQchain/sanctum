// Genesis of a multi-asset network: the reserve outputs the bridge releases from, and the consensus values fixed at
// the start (genesis time, the mining fund), all in one file every node loads.
//   dev:    node tools/genesis.mjs beta --to faucet --sanc 1000000 --usdg 1000000 --split 64
//   launch: node tools/genesis.mjs beta --to bridge --sanc-from 0xCA… --usdg 10000000 --split 128 [--fund 10000000 --fund-days 730]
// --sanc-from reads $SANCQ1's total supply on Robinhood Chain: the SANCQ1 reserve is that supply (less the mining fund),
// so the SANCTUM chain can never hold more SANCQ1 than exists on Robinhood Chain. --fund is SANCQ1 for miners, paid a fixed
// amount per block for --fund-days; it must be backed by the same amount of $SANCQ1 locked on the bridge with the
// mining-fund destination (server/bridge.mjs MINING_FUND_DEST) before the network starts.
// --to faucet uses the node's faucet seed; bridge uses BRIDGE_SEED_FILE or ~/.config/sanctum/bridge.seed (created when
// missing). Reserve amounts are public (mask 1), like any coinbase. Splitting gives rings same-asset decoys from block 1.
// Writes config/genesis-<network>.json (or --out). Changing it after the network starts forks the chain.
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { useNetwork, PARAMS, parseAsset, fmtAsset, asset as assetInfo, applyGenesisParams } from "../lib/params.mjs";
import { makeOutput, decodeAddress, keysFromSeed, hexToBytes, MAX_AMOUNT } from "../lib/crypto.mjs";
import { txToJson, txId, parseTx, blockId } from "../lib/tx.mjs";
import { genesisBlock } from "../lib/chain.mjs";

const [profile = "beta", ...rest] = process.argv.slice(2);
const arg = (k, d) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : d; };
useNetwork(profile);
if (!PARAMS.multiAsset) throw new Error(`${profile} is not a multi-asset network`);
const BLOCKS_PER_DAY = Math.round(86_400 / 30); // the fund schedule counts real 30 s blocks

// --to faucet | bridge | <address>
let to = arg("to", "faucet");
if (to === "faucet" || to === "bridge") {
  const f = to === "bridge" ? process.env.BRIDGE_SEED_FILE || join(homedir(), ".config", "sanctum", "bridge.seed") : process.env.FAUCET_SEED_FILE || join(homedir(), ".config", "sanctum", "faucet.seed");
  if (!existsSync(f)) {
    if (to === "faucet") throw new Error("no faucet seed yet: start the node once, or pass --to <address>");
    const { loadSeed } = await import("../server/wallet.mjs");
    loadSeed(f);
  }
  to = keysFromSeed(hexToBytes(readFileSync(f, "utf8").trim())).quantum;
}
const addr = decodeAddress(to);
const split = Number(arg("split", 64));
if (!Number.isInteger(split) || split < 16 || split > 2048) throw new Error("--split between 16 and 2048 (rings need 16 same-asset decoys)");

// SANCQ1 amount: --sanc N, or --sanc-from <CA> (its whole supply on Robinhood Chain)
const amounts = new Map();
let supplySource = null;
if (arg("sanc-from")) {
  const { ethers } = await import("ethers");
  const rpc = arg("rpc", "https://rpc.mainnet.chain.robinhood.com");
  const p = new ethers.JsonRpcProvider(rpc, undefined, { staticNetwork: true });
  const t = new ethers.Contract(arg("sanc-from"), ["function totalSupply() view returns (uint256)", "function decimals() view returns (uint8)", "function symbol() view returns (string)"], p);
  const [supply, dec, sym, net] = await Promise.all([t.totalSupply(), t.decimals(), t.symbol(), p.getNetwork()]);
  const unit = 10n ** BigInt(Number(dec) - assetInfo(0).decimals);
  amounts.set(0, supply / unit);
  supplySource = { token: ethers.getAddress(arg("sanc-from")), symbol: sym, chainId: Number(net.chainId), totalSupply: supply.toString(), decimals: Number(dec) };
  console.log(`  ${sym} total supply ${ethers.formatUnits(supply, dec)} on chain ${net.chainId}`);
}
for (const a of PARAMS.assets) {
  const raw = arg(a.ticker.toLowerCase()) ?? (a.id === 0 ? arg("sanc") : undefined); // --sancq1 or --sanc
  if (raw && raw !== "0") { if (amounts.has(a.id)) throw new Error(`give --${a.ticker.toLowerCase()} or --sanc-from, not both`); amounts.set(a.id, parseAsset(raw, a.id)); }
}

// mining fund: perBlock × blocks, taken out of the SANCQ1 reserve
let mining = null;
if (arg("fund") && arg("fund") !== "0") {
  const days = Number(arg("fund-days", 730));
  const blocks = days * BLOCKS_PER_DAY;
  const perBlock = parseAsset(arg("fund"), 0) / BigInt(blocks);
  if (perBlock < 1n) throw new Error("mining fund too small for that many days");
  mining = { perBlock, blocks };
  const total = perBlock * BigInt(blocks);
  if (!amounts.has(0) || amounts.get(0) <= total) throw new Error("the mining fund must be smaller than the SANCQ1 amount");
  amounts.set(0, amounts.get(0) - total);
}

const out = [], reserves = [];
for (const a of PARAMS.assets) {
  const total = amounts.get(a.id);
  if (!total) continue;
  const each = total / BigInt(split);
  if (each < 1n) throw new Error(`${a.ticker}: amount too small to split ${split} ways`);
  if (each + (total % BigInt(split)) > MAX_AMOUNT) throw new Error(`${a.ticker}: raise --split, one output can hold at most ${fmtAsset(MAX_AMOUNT, a.id)}`);
  for (let k = 0; k < split; k++) {
    const v = k === split - 1 ? each + (total % BigInt(split)) : each;
    out.push({ a: a.id, ...makeOutput(addr, v, { coinbase: true }).out });
  }
  reserves.push({ asset: a.id, ticker: a.ticker, amount: total.toString(), display: fmtAsset(total, a.id), outputs: split });
}
if (!out.length) throw new Error("give at least one amount, e.g. --usdg 1000000");

// genesis time: --time <unix> | now (default, rounded down to the minute)
const tArg = arg("time", "now");
const genesisTime = tArg === "now" ? Math.floor(Date.now() / 60_000) * 60 : Number(tArg);
const day = new Date(genesisTime * 1000).toISOString().slice(0, 16).replace("T", " ");
const words = [
  `SANCTUM ${PARAMS.network} genesis`, `${day} UTC`,
  `reserve ${reserves.map((r) => `${r.display} ${r.ticker}`).join(" + ")}`,
  mining ? `mining fund ${fmtAsset(mining.perBlock * BigInt(mining.blocks), 0)} SANCQ1, ${fmtAsset(mining.perBlock, 0)} per block for ${mining.blocks} blocks` : "no mining fund, blocks pay their fees",
  "receivers and amounts sealed with ML-KEM-768",
];
const params = { genesisTime, genesisNote: words.join(" / "), mining: mining ? { perBlock: mining.perBlock.toString(), blocks: mining.blocks } : null };
// rehearsal knobs: a fast local chain (never for a real network)
if (arg("block-time")) { params.targetBlockTime = Number(arg("block-time")); console.log(`  REHEARSAL: ${params.targetBlockTime} s blocks`); }
if (arg("difficulty")) params.initialDifficulty = String(BigInt(arg("difficulty")));

const tx = { v: 2, asset: 0, cb: 0, in: [], out, fee: 0n, rp: [], sig: [] };
const json = txToJson(tx);
parseTx(json); // round-trip check
applyGenesisParams(params);
const g = genesisBlock([json]);
const file = arg("out") ? resolve(arg("out")) : new URL(`../config/genesis-${profile}.json`, import.meta.url).pathname;
writeFileSync(file, JSON.stringify({ network: PARAMS.network, genesisId: blockId(g.header), to, supplySource, reserves, params, txs: [json] }, null, 1) + "\n");
console.log(`✓ ${file}\n  genesis block ${blockId(g.header).slice(0, 16)}…  reserve tx ${txId(parseTx(json)).slice(0, 16)}…  →  ${to.slice(0, 22)}…`);
for (const r of reserves) console.log(`  ${r.display} ${r.ticker} in ${r.outputs} outputs`);
console.log(`  note: ${params.genesisNote}`);
