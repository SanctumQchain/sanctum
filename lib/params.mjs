// SANCTUM testnet consensus parameters. Changing any of these forks the chain.
export const COIN = 100_000_000n; // 1 tSANCQ1 = 10^8 atomic units

// The open AI model the blocks carry, piece by piece (lib/ai/pieces.mjs: 65,536-byte pieces, Merkle fingerprint).
// A block may only carry a piece whose bytes climb to this root; every node refuses any other. Written here as
// constants so the rule lives in the code, not in a file a node reads at startup.
// stories15M by Andrej Karpathy (MIT), int8 (models/stories15m.sanm, tools/ai/convert.mjs; see models/stories15m.json).
export const MODEL_STORIES15M = Object.freeze({
  name: "stories15M",
  root: "28f0d98ca5551b8becae61713242490b59075dfedc5463bd4af713291e9f3dd7",
  size: 17_585_600,
  pieces: 269, // 268 of 65,536 bytes and a last one of 21,952
});
// stories110M by Andrej Karpathy (MIT), int8 (models/stories110m.sanm, rebuilt from his float32 file with
// `node tools/ai/convert.mjs --model stories110M`; see models/stories110m.json). Seven times the parameters of stories15M.
export const MODEL_STORIES110M = Object.freeze({
  name: "stories110M",
  root: "e7a6a1fb89c654670b4bd9b9a440e369b40a8aaed91da3236204d92f0880da7a",
  size: 123_973_440,
  pieces: 1892, // 1,891 of 65,536 bytes and a last one of 44,864
});
// The models the blocks carry, in order. Piece numbers run across them: piece j of model k is piece base_k + j, where
// base_k is the number of pieces of the models before it. The first model keeps the numbers it always had, so blocks
// keep their format and every block already on chain stays valid.
export const MODELS = Object.freeze([MODEL_STORIES15M, MODEL_STORIES110M]);

export const PARAMS = {
  network: "sanctum-testnet-1",
  ticker: "tSANCQ1",
  decimals: 8,
  targetBlockTime: 30, // seconds
  ringSize: 16,
  maturity: 10, // confirmations before an output can sit in a ring
  maxInputs: 16,
  maxOutputs: 16,
  feePerKB: 10_000n, // 0.0001 tSANCQ1 per started 1,000 bytes
  baseReward: 32n * COIN,
  halvingInterval: 1_051_200, // about one year of 30 s blocks
  tailReward: COIN / 2n,
  maxBlockTxs: 200,
  maxBlockBytes: 4_000_000,
  maxTxBytes: 250_000,
  lwmaWindow: 45,
  initialDifficulty: 6_000n,
  minDifficulty: 100n,
  medianWindow: 11,
  futureTimeLimit: 120, // seconds a header may run ahead of the node clock
  argon: { memory: 2048, passes: 1, parallelism: 1, salt: "SANCTUM-POW-v1-t", tagLength: 32 },
  genesisTime: 1796342400, // 2026-12-04 00:00:00 UTC
  genesisNote: "SANCTUM testnet genesis / 4 Dec 2026 / receivers and amounts sealed with ML-KEM-768 from block zero",
  multiAsset: false, // v1 transactions only: one asset, the coin itself
  assets: [{ id: 0, ticker: "tSANCQ1", decimals: 8, feePerKB: 10_000n }],
  model: MODEL_STORIES15M, // networks without `model` accept no pieces; `model` is the first of `models`
  models: MODELS,
};

// ---------- networks ----------
// testnet: the running public testnet (single asset, v1 transactions), unchanged.
// beta: SANCQ1 plus bridged assets. Every output carries a visible asset id; amounts stay sealed. Transactions are
// single-asset (rings, outputs and fee all in one asset), the coinbase pays one output per asset it collected fees
// in, and the reserves the bridge releases from are created in the genesis block.
export const NETWORKS = {
  testnet: {},
  beta: {
    network: "sanctum-beta-1",
    ticker: "SANCQ1",
    multiAsset: true,
    // SANCQ1 keeps 5 decimals here so one output (48-bit amounts) can hold up to 2.8 billion SANCQ1, more than a
    // 1 billion $SANCQ1 supply; the bridge maps an 18-decimal $SANCQ1 with a unit of 10^13. ($SANCQ1 is not launched yet.)
    assets: [
      { id: 0, ticker: "SANCQ1", decimals: 5, feePerKB: 100_000n }, // 1 SANCQ1 per started 1,000 bytes
      { id: 1, ticker: "USDG", decimals: 6, feePerKB: 1_000n }, //    0.001 USDG per started 1,000 bytes
    ],
    // No unbacked SANCQ1: every SANCQ1 on this chain is either in the bridge reserve or backed by $SANCQ1 locked on
    // Robinhood Chain. Blocks pay their fees; a mining fund (SANCQ1 locked for miners on Robinhood Chain and taken out
    // of the reserve) is set by the genesis file, see applyGenesisParams.
    baseReward: 0n,
    tailReward: 0n,
    mining: null,
    initialDifficulty: 2_000n,
    genesisTime: 1796342400, // 2026-12-04 00:00:00 UTC
    genesisNote: "SANCTUM beta genesis / 4 Dec 2026 / SANCQ1 and USDG, receivers and amounts sealed with ML-KEM-768",
    model: MODEL_STORIES15M,
    models: MODELS,
  },
};
const BASE = { ...PARAMS, assets: PARAMS.assets.map((a) => ({ ...a })) };

/** The models this network carries, each with `index` and `base` (its first piece number). */
export function modelList(p = PARAMS) {
  const list = p.models || (p.model ? [p.model] : []);
  let base = 0;
  return list.map((m, index) => { const r = { ...m, index, base }; base += m.pieces; return r; });
}
/** Which model a piece number belongs to: { model, local } or null. */
export function pieceSlot(i, p = PARAMS) {
  for (const m of modelList(p)) if (i >= m.base && i < m.base + m.pieces) return { model: m, local: i - m.base };
  return null;
}
export const totalPieces = (p = PARAMS) => modelList(p).reduce((s, m) => s + m.pieces, 0);
/** Switch the process (or the browser bundle) to a network profile, by profile name or by network id. */
export function useNetwork(name) {
  const key = NETWORKS[name] ? name : Object.keys(NETWORKS).find((k) => (NETWORKS[k].network || BASE.network) === name);
  if (!key) throw new Error(`unknown network ${name}`);
  for (const k of Object.keys(PARAMS)) delete PARAMS[k];
  Object.assign(PARAMS, BASE, NETWORKS[key], { profile: key });
  return PARAMS;
}
PARAMS.profile = "testnet";

/** Consensus values a network fixes at its genesis (written by tools/genesis.mjs next to the reserve). Every node
 *  of the network loads the same file; the genesis note, hashed into block 0, states them in words. */
export function applyGenesisParams(p) {
  if (!p) return PARAMS;
  if (!PARAMS.multiAsset) throw new Error("genesis params are for multi-asset networks");
  if (p.network !== undefined && p.network !== PARAMS.network) throw new Error(`genesis is for ${p.network}, this node runs ${PARAMS.network}`);
  if (p.genesisTime !== undefined) {
    if (!Number.isSafeInteger(p.genesisTime) || p.genesisTime < 1_700_000_000) throw new Error("bad genesisTime");
    PARAMS.genesisTime = p.genesisTime;
  }
  if (p.genesisNote !== undefined) {
    if (typeof p.genesisNote !== "string" || !p.genesisNote || p.genesisNote.length > 400) throw new Error("bad genesisNote");
    PARAMS.genesisNote = p.genesisNote;
  }
  if (p.initialDifficulty !== undefined) PARAMS.initialDifficulty = BigInt(p.initialDifficulty);
  // rehearsals only (a local chain that must finish within minutes); the real networks keep 30 s
  if (p.targetBlockTime !== undefined) {
    if (!Number.isInteger(p.targetBlockTime) || p.targetBlockTime < 1 || p.targetBlockTime > 600) throw new Error("bad targetBlockTime");
    PARAMS.targetBlockTime = p.targetBlockTime;
  }
  if (p.mining !== undefined) {
    if (p.mining === null) PARAMS.mining = null;
    else {
      const perBlock = BigInt(p.mining.perBlock), blocks = Number(p.mining.blocks);
      if (perBlock <= 0n || !Number.isSafeInteger(blocks) || blocks < 1) throw new Error("bad mining fund");
      PARAMS.mining = { perBlock, blocks };
    }
  }
  return PARAMS;
}

export function asset(id = 0) {
  const a = PARAMS.assets.find((x) => x.id === Number(id));
  if (!a) throw new Error(`unknown asset ${id}`);
  return a;
}

export function blockReward(height) {
  if (PARAMS.mining !== undefined) { // multi-asset networks: only a mining fund pays, for its fixed number of blocks
    const m = PARAMS.mining;
    return m && height >= 1 && height <= m.blocks ? m.perBlock : 0n;
  }
  const halvings = Math.floor(height / PARAMS.halvingInterval);
  const r = halvings > 40 ? 0n : PARAMS.baseReward >> BigInt(halvings);
  return r > PARAMS.tailReward ? r : PARAMS.tailReward;
}

export function minFee(bytes, assetId = 0) {
  return BigInt(Math.ceil(bytes / 1000)) * (PARAMS.multiAsset ? asset(assetId).feePerKB : PARAMS.feePerKB);
}

function fmtUnits(atomic, decimals, digits) {
  const v = BigInt(atomic), one = 10n ** BigInt(decimals);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / one;
  const frac = (a % one).toString().padStart(decimals, "0").slice(0, digits).replace(/0+$/, "");
  return (neg ? "-" : "") + whole.toLocaleString("en-US") + (frac ? "." + frac : "");
}
function parseUnits(str, decimals) {
  const s = String(str).trim();
  if (!new RegExp(`^\\d+(\\.\\d{0,${decimals}})?$`).test(s)) throw new Error("bad amount");
  const [w, f = ""] = s.split(".");
  return BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals));
}
export const fmtCoin = (atomic, digits = 8) => fmtUnits(atomic, 8, digits);
export const parseCoin = (str) => parseUnits(str, 8);
/** Amounts of any asset, in that asset's own decimals. */
export const fmtAsset = (atomic, assetId = 0, digits) => { const a = asset(assetId); return fmtUnits(atomic, a.decimals, digits ?? a.decimals); };
export const parseAsset = (str, assetId = 0) => parseUnits(str, asset(assetId).decimals);
