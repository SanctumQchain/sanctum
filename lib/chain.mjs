// SANCTUM chain state: SQLite storage, consensus checks, difficulty, mempool.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { sha256, utf8, bytesToHex, hexToBytes, decodeAddress, makeOutput, enc, MAX_AMOUNT } from "./crypto.mjs";
import {
  parseTx, txToJson, txId, txBytes, verifyTxCrypto, checkTxShape, headerBytes, blockId,
  merkleRoot, powOk, hx,
} from "./tx.mjs";
import { PARAMS, blockReward, modelList, pieceSlot, totalPieces } from "./params.mjs";
import { PIECE_BYTES, pieceOf, pieceLeaf, manifestOf, proofOf, proofDepth, verifyProof } from "./ai/pieces.mjs";
import { verifyAlarm, FREEZES } from "./alarm.mjs";

// ---------- the q-day breaker ----------
// A block may carry one fired alarm proof (lib/alarm.mjs) for a key nobody holds on SANCTUM's own curve: block.alarm =
// { alarm, note, R, s }. Its leaf is committed after the txids and model pieces in the header root. From that block on,
// no transfer is valid: whoever can sign for such a key can forge ring signatures or amounts, so every node freezes
// spends instead of letting coins be taken. Blocks keep coming (coinbases open to public amounts, so they cannot be
// forged), and the block that fires carries no transfers itself. Rolling that block back thaws the chain again.
export const alarmLeaf = (proof) => hx(sha256(utf8("sanctum/alarm" + JSON.stringify(proof))));
const ALARM_MAX_BYTES = 1000;

const ZERO32 = "00".repeat(32);
// A node holding the model file fills each new block, after its transfers, with up to this many bytes of missing pieces.
export const PIECES_PER_BLOCK_BYTES = 3_000_000;
// Transfers waiting for a block: at most this many, each for at most this long (then dropped; the sender can resend).
export const MEMPOOL_MAX = 3000, MEMPOOL_TTL = 72 * 3600;

// ---------- model pieces (block.data) ----------
// A block may carry pieces of the network's models: data = [{ i, b: base64 bytes, p: Merkle proof }]. Their leaves are
// committed after the txids in the header root, so the header format is unchanged and a block without data hashes
// exactly as before. Bytes count toward maxBlockBytes like transactions: bytes + 32 per proof hash + 4 for the index.
// Piece numbers run across the models (lib/params.mjs, modelList): i belongs to model k when base_k <= i < base_k +
// pieces_k, and its leaf and proof are those of local piece i - base_k in that model's own Merkle tree.
const pieceLength = (i) => {
  const s = pieceSlot(i);
  return s.local === s.model.pieces - 1 ? s.model.size - (s.model.pieces - 1) * PIECE_BYTES : PIECE_BYTES;
};
const pieceCost = (len, proofLen) => len + 32 * proofLen + 4;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
function decodePiece(b) {
  if (typeof b !== "string" || b.length % 4 || !B64.test(b)) return null;
  const bytes = Buffer.from(b, "base64");
  return bytes.toString("base64") === b ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length) : null;
}
const b64 = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.length).toString("base64");

/** Genesis: the note in the root; on multi-asset networks also the reserve tx (cb 0) the bridge releases from. */
export function genesisBlock(reserve = []) {
  const note = bytesToHex(sha256(utf8(PARAMS.genesisNote)));
  const root = reserve.length ? merkleRoot([note, ...reserve.map((j) => txId(parseTx(j)))]) : note;
  const header = { v: 1, height: 0, prev: ZERO32, time: PARAMS.genesisTime, root, diff: PARAMS.initialDifficulty.toString(), nonce: 0 };
  return { header, txs: reserve };
}

export class Chain {
  constructor({ dataDir, pow, log = console.log, genesis = [], alarmCheck = verifyAlarm }) {
    mkdirSync(dataDir, { recursive: true });
    this.pow = pow; // (headerBytes:Uint8Array) => Uint8Array(32)
    this.log = log;
    this.genesisTxs = genesis;
    this.alarmCheck = alarmCheck; // tests swap it: nobody can sign for a real alarm key
    this.pendingAlarm = null; // a fired proof this node puts in its next block (server.mjs sets it from the alarm)
    this.db = new DatabaseSync(join(dataDir, "chain.db"));
    this.db.exec(`
      PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS blocks (height INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, prev TEXT NOT NULL,
        time INTEGER NOT NULL, diff TEXT NOT NULL, work TEXT NOT NULL, ntx INTEGER NOT NULL, size INTEGER NOT NULL,
        reward TEXT NOT NULL, fees TEXT NOT NULL, pow TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS txs (id TEXT PRIMARY KEY, height INTEGER NOT NULL, pos INTEGER NOT NULL, size INTEGER NOT NULL,
        fee TEXT NOT NULL, nin INTEGER NOT NULL, nout INTEGER NOT NULL, cb INTEGER NOT NULL, quantum INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS txs_h ON txs(height);
      CREATE TABLE IF NOT EXISTS outputs (gidx INTEGER PRIMARY KEY, height INTEGER NOT NULL, txid TEXT NOT NULL, pos INTEGER NOT NULL,
        P TEXT NOT NULL, C TEXT NOT NULL, vt INTEGER NOT NULL, R TEXT, kem TEXT, ek TEXT, amount TEXT, cb INTEGER NOT NULL,
        asset INTEGER NOT NULL DEFAULT 0, aidx INTEGER, m TEXT);
      CREATE INDEX IF NOT EXISTS outputs_h ON outputs(height);
      CREATE INDEX IF NOT EXISTS outputs_tx ON outputs(txid);
      CREATE INDEX IF NOT EXISTS outputs_p ON outputs(P);
      CREATE TABLE IF NOT EXISTS keyimages (ki TEXT PRIMARY KEY, height INTEGER NOT NULL, txid TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS ki_h ON keyimages(height);
      CREATE TABLE IF NOT EXISTS waiting (id TEXT PRIMARY KEY, json TEXT NOT NULL, time INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pieces (i INTEGER PRIMARY KEY, height INTEGER NOT NULL, data BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS pieces_h ON pieces(height);
      CREATE TABLE IF NOT EXISTS alarms (height INTEGER PRIMARY KEY, alarm TEXT NOT NULL, json TEXT NOT NULL);
    `);
    // chains created before multi-asset support: every output is asset 0 and its index within the asset is its gidx
    const cols = this.db.prepare("PRAGMA table_info(outputs)").all().map((c) => c.name);
    if (!cols.includes("asset")) this.db.exec("ALTER TABLE outputs ADD COLUMN asset INTEGER NOT NULL DEFAULT 0; ALTER TABLE outputs ADD COLUMN aidx INTEGER;");
    if (!cols.includes("m")) this.db.exec("ALTER TABLE outputs ADD COLUMN m TEXT;");
    this.db.exec(`UPDATE outputs SET aidx = gidx WHERE aidx IS NULL AND asset = 0;
      CREATE UNIQUE INDEX IF NOT EXISTS outputs_aa ON outputs(asset, aidx);
      CREATE INDEX IF NOT EXISTS outputs_ah ON outputs(asset, height);`);
    this.q = {
      tip: this.db.prepare("SELECT * FROM blocks ORDER BY height DESC LIMIT 1"),
      recent: this.db.prepare("SELECT height,time,diff FROM blocks WHERE height > ? ORDER BY height ASC"),
      byHeight: this.db.prepare("SELECT * FROM blocks WHERE height = ?"),
      byId: this.db.prepare("SELECT * FROM blocks WHERE id = ?"),
      blocksDesc: this.db.prepare("SELECT height,id,time,diff,ntx,size,reward,fees FROM blocks WHERE height <= ? ORDER BY height DESC LIMIT ?"),
      out: this.db.prepare("SELECT * FROM outputs WHERE gidx = ?"),
      outRange: this.db.prepare("SELECT * FROM outputs WHERE gidx >= ? ORDER BY gidx ASC LIMIT ?"),
      outCount: this.db.prepare("SELECT COUNT(*) n FROM outputs"),
      outMature: this.db.prepare("SELECT COUNT(*) n FROM outputs WHERE asset = ? AND height <= ?"),
      outCountAsset: this.db.prepare("SELECT COUNT(*) n FROM outputs WHERE asset = ?"),
      outUpTo: this.db.prepare("SELECT COUNT(*) n FROM outputs WHERE height <= ?"),
      byAidx: this.db.prepare("SELECT * FROM outputs WHERE asset = ? AND aidx = ?"),
      outQuantum: this.db.prepare("SELECT COUNT(*) n FROM outputs WHERE kem IS NOT NULL"),
      outByTx: this.db.prepare("SELECT gidx,pos FROM outputs WHERE txid = ? ORDER BY pos"),
      ki: this.db.prepare("SELECT * FROM keyimages WHERE ki = ?"),
      kiSince: this.db.prepare("SELECT ki,height FROM keyimages WHERE height >= ? ORDER BY height ASC LIMIT ?"),
      kiCount: this.db.prepare("SELECT COUNT(*) n FROM keyimages"),
      tx: this.db.prepare("SELECT * FROM txs WHERE id = ?"),
      txCount: this.db.prepare("SELECT COUNT(*) n, SUM(quantum) q FROM txs WHERE cb = 0"),
      recentTxs: this.db.prepare("SELECT t.*, b.time FROM txs t JOIN blocks b ON b.height = t.height WHERE t.cb = 0 ORDER BY t.height DESC, t.pos DESC LIMIT ?"),
      insBlock: this.db.prepare("INSERT INTO blocks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"),
      insTx: this.db.prepare("INSERT INTO txs VALUES (?,?,?,?,?,?,?,?,?)"),
      insOut: this.db.prepare("INSERT INTO outputs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"),
      insKi: this.db.prepare("INSERT INTO keyimages VALUES (?,?,?)"),
      waiting: this.db.prepare("SELECT * FROM waiting ORDER BY time, rowid"),
      insWait: this.db.prepare("INSERT OR REPLACE INTO waiting VALUES (?,?,?)"),
      delWait: this.db.prepare("DELETE FROM waiting WHERE id = ?"),
      piece: this.db.prepare("SELECT * FROM pieces WHERE i = ?"),
      pieceHas: this.db.prepare("SELECT 1 FROM pieces WHERE i = ?"),
      pieceIds: this.db.prepare("SELECT i FROM pieces ORDER BY i"),
      pieceStats: this.db.prepare("SELECT COUNT(*) n, MIN(height) first, MAX(height) last FROM pieces"),
      alarmFirst: this.db.prepare("SELECT height, alarm, json FROM alarms ORDER BY height LIMIT 1"),
      insAlarm: this.db.prepare("INSERT INTO alarms (height, alarm, json) VALUES (?, ?, ?)"),
      pieceStatsRange: this.db.prepare("SELECT COUNT(*) n, MIN(height) first, MAX(height) last FROM pieces WHERE i >= ? AND i < ?"),
      piecesAt: this.db.prepare("SELECT COUNT(*) n, MIN(i) lo, MAX(i) hi, SUM(LENGTH(data)) bytes FROM pieces WHERE height = ?"),
      insPiece: this.db.prepare("INSERT INTO pieces VALUES (?,?,?)"),
      outByP: this.db.prepare("SELECT gidx FROM outputs WHERE P = ?"),
    };
    this.model = null; // the first model's { file, leaves, cache } once useModelFile() accepted its file
    this.models = new Map(); // model index -> { file, leaves, cache }, one per accepted model file
    this.mempool = new Map(); // txid -> { tx, json, size, fee, time, kis:[hex], keys:[hex] }; its copy on disk is the table `waiting`
    this.verified = new Set(); // txids whose crypto already passed
    this.listeners = new Set();
    if (!this.q.tip.get()) this._insertGenesis();
    else { // a data folder from another genesis (an old beta, another reserve) must not run under this one
      const want = blockId(genesisBlock(this.genesisTxs).header), have = this.q.byHeight.get(0)?.id;
      if (have && have !== want) throw new Error(`data folder ${dataDir} holds genesis ${have.slice(0, 12)}…, this network's genesis is ${want.slice(0, 12)}…: use a new DATA_DIR`);
    }
    this._loadTip();
    // transfers that were waiting for a block when the node stopped: checked again like new ones, then back in line
    for (const w of this.q.waiting.all()) {
      try { this.addToMempool(JSON.parse(w.json), { time: w.time }); }
      catch (e) { this.q.delWait.run(w.id); this.log(`[mempool] ${w.id.slice(0, 12)} dropped after the restart: ${e.message}`); }
    }
    if (this.mempool.size) this.log(`[mempool] ${this.mempool.size} waiting transfer(s) kept across the restart`);
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _emit(ev) { for (const fn of this.listeners) { try { fn(ev); } catch (e) { this.log("[listener]", e.message); } } }

  _insertGenesis() {
    const g = genesisBlock(this.genesisTxs);
    const id = blockId(g.header);
    const txs = g.txs.map((j) => parseTx(j));
    this.db.exec("BEGIN");
    try {
      this.q.insBlock.run(0, id, g.header.prev, g.header.time, g.header.diff, g.header.diff, txs.length, headerBytes(g.header).length,
        "0", "0", ZERO32, JSON.stringify(g));
      this._insertTxs(0, txs, txs.map((t) => txId(t)));
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }

  /** Rows for a block's txs, outputs (with their index inside their asset) and key images. */
  _insertTxs(height, txs, ids) {
    let gidx = Number(this.q.outCount.get().n);
    const next = new Map();
    const aidxOf = (a) => {
      if (!next.has(a)) next.set(a, Number(this.q.outCountAsset.get(a).n));
      const v = next.get(a);
      next.set(a, v + 1);
      return v;
    };
    txs.forEach((t, pos) => {
      const isCb = t.cb !== undefined;
      const quantum = t.out.some((o) => o.kem) ? 1 : 0;
      this.q.insTx.run(ids[pos], height, pos, txBytes(t).length, t.fee.toString(), t.in.length, t.out.length, isCb ? 1 : 0, quantum);
      t.out.forEach((o, i) => {
        this.q.insOut.run(gidx++, height, ids[pos], i, hx(o.P), hx(o.C), o.vt, o.R ? hx(o.R) : null,
          o.kem ? hx(o.kem) : null, o.ek ? hx(o.ek) : null, isCb ? o.amount.toString() : null, isCb ? 1 : 0, o.a || 0, aidxOf(o.a || 0), o.m ? hx(o.m) : null);
      });
      for (const inp of t.in) this.q.insKi.run(hx(inp.kib), height, ids[pos]);
    });
  }

  _loadTip() {
    const t = this.q.tip.get();
    this.tipRow = t;
    this.headers = this.q.recent.all(Math.max(-1, t.height - 200)).map((r) => ({ height: r.height, time: r.time, diff: BigInt(r.diff) }));
  }

  tip() {
    const t = this.tipRow;
    return { height: t.height, id: t.id, time: t.time, diff: t.diff, work: t.work };
  }

  // ---------- consensus helpers ----------
  nextDifficulty() {
    const T = PARAMS.targetBlockTime;
    const hs = this.headers;
    const n = Math.min(PARAMS.lwmaWindow, hs.length - 1);
    if (n < 3) return PARAMS.initialDifficulty;
    let weighted = 0n, sumD = 0n;
    // each solve time is measured from the latest earlier timestamp, not the previous block's: a miner who alternates
    // timestamps back and forth (within the median and future limits) then cannot pull the difficulty down. With
    // timestamps that only move forward, as on every chain so far, this is the same number as before.
    let latest = -Infinity;
    for (let j = 0; j <= hs.length - n - 1; j++) latest = Math.max(latest, hs[j].time);
    for (let i = 1; i <= n; i++) {
      const cur = hs[hs.length - n - 1 + i];
      let st = cur.time - latest;
      latest = Math.max(latest, cur.time);
      if (st < 1) st = 1;
      if (st > 6 * T) st = 6 * T;
      weighted += BigInt(i * st);
      sumD += cur.diff;
    }
    const k = BigInt((n * (n + 1)) / 2);
    let next = (sumD * BigInt(T) * k) / (BigInt(n) * weighted);
    const last = hs[hs.length - 1].diff;
    if (next > last * 2n) next = last * 2n;
    if (next < last / 2n) next = last / 2n;
    if (next < PARAMS.minDifficulty) next = PARAMS.minDifficulty;
    return next;
  }

  medianTime() {
    const ts = this.headers.slice(-PARAMS.medianWindow).map((h) => h.time).sort((a, b) => a - b);
    return ts[Math.floor(ts.length / 2)];
  }

  /** Outputs created at height <= this are usable in rings of a block at `height`. */
  matureCutoff(height) { return height - PARAMS.maturity; }
  eligibleCount(height = this.tipRow.height + 1, asset = 0) { return Number(this.q.outMature.get(asset, this.matureCutoff(height)).n); }
  outputByAidx(asset, aidx) { return this.q.byAidx.get(asset, aidx); }
  /** Number of outputs created at or below `height` (= the gidx right after that block). */
  outputsUpTo(height) { return Number(this.q.outUpTo.get(height).n); }

  // ---------- lookups ----------
  getOutput(gidx) { return this.q.out.get(gidx); }
  outputsFrom(gidx, limit) { return this.q.outRange.all(gidx, limit); }
  keyImageSpent(kiHex) { return this.q.ki.get(kiHex); }
  keyImagesSince(height, limit) { return this.q.kiSince.all(height, limit); }
  /** A stored block. Its JSON keeps only { i, p } of the pieces it carried (the bytes live in the pieces table); with
   *  full: true the bytes come back as `b`, the complete block a peer re-verifies (sync, forwarding). */
  blockAt(height, { full = false } = {}) { const r = this.q.byHeight.get(height); return r ? { ...r, block: this._block(r, full) } : null; }
  blockById(id, { full = false } = {}) { const r = this.q.byId.get(id); return r ? { ...r, block: this._block(r, full) } : null; }
  _block(r, full) {
    const block = JSON.parse(r.json);
    if (full && block.data) block.data = block.data.map((d) => ({ i: d.i, b: b64(this.q.piece.get(d.i).data), p: d.p }));
    return block;
  }
  blocksDesc(fromHeight, limit) { return this.q.blocksDesc.all(fromHeight, limit); }
  txRow(id) { return this.q.tx.get(id); }
  outputsOfTx(id) { return this.q.outByTx.all(id); }
  recentTxs(limit) { return this.q.recentTxs.all(limit); }

  // ---------- model pieces ----------
  /** One stored piece: { i, height, data: Uint8Array }. */
  pieceAt(i) { return this.q.piece.get(i) || null; }
  /** How much of the models the chain holds: the first model's counts at the top level (as before), every model in
   *  `models`. */
  modelStats() {
    const models = modelList().map((m) => {
      const r = this.q.pieceStatsRange.get(m.base, m.base + m.pieces);
      return { name: m.name, root: m.root, size: m.size, pieces: m.pieces, base: m.base, stored: Number(r.n), firstHeight: r.first ?? null, lastHeight: r.last ?? null };
    });
    const first = models[0] || { stored: 0, firstHeight: null, lastHeight: null };
    return { stored: first.stored, firstHeight: first.firstHeight, lastHeight: first.lastHeight, models };
  }
  /** The pieces a block carried, without their bytes: { from, to, count, bytes } or null. */
  piecesInBlock(height) {
    const r = this.q.piecesAt.get(height);
    return r && r.n ? { from: r.lo, to: r.hi, count: Number(r.n), bytes: Number(r.bytes) } : null;
  }
  /** Let this node add pieces to its templates. The file must be exactly one of the network's models (same
   *  fingerprint). */
  useModelFile(file) {
    const list = modelList();
    if (!list.length) return { ok: false, reason: "this network carries no model" };
    const man = manifestOf(file);
    const m = list.find((x) => man.root === x.root && man.size === x.size && man.pieces === x.pieces);
    if (!m) return { ok: false, root: man.root, size: man.size, reason: "fingerprint mismatch" };
    const md = { file, leaves: man.leaves, cache: new Map() };
    this.models.set(m.index, md);
    if (m.index === 0) this.model = md;
    const st = this.modelStats().models[m.index];
    return { ok: true, root: man.root, name: m.name, index: m.index, stored: st.stored, pieces: m.pieces, firstHeight: st.firstHeight, lastHeight: st.lastHeight };
  }
  /** The leaf of piece i, from the accepted file of its model. */
  _leafOf(i) {
    const s = pieceSlot(i);
    return this.models.get(s.model.index).leaves[s.local];
  }
  /** Lowest-index pieces the chain still lacks, as block data, within `budget` bytes. The entries are shared between
   *  templates (a remote miner's job holds a reference, not a copy). */
  _missingPieces(budget) {
    if (!this.models.size) return [];
    const stored = new Set(this.q.pieceIds.all().map((r) => r.i));
    const out = [];
    let used = 0;
    // models in order, lowest numbers first: a later model starts once the earlier ones are complete or have no file here
    for (const m of modelList()) {
      const md = this.models.get(m.index);
      if (!md) continue;
      for (const i of md.cache.keys()) if (stored.has(i)) md.cache.delete(i);
      const depth = proofDepth(m.pieces);
      for (let j = 0; j < m.pieces; j++) {
        const i = m.base + j;
        if (stored.has(i)) continue;
        const cost = pieceCost(pieceLength(i), depth);
        if (used + cost > budget) return out;
        let d = md.cache.get(i);
        if (!d) md.cache.set(i, (d = { i, b: b64(pieceOf(md.file, j)), p: proofOf(md.leaves, j) }));
        out.push(d);
        used += cost;
      }
    }
    return out;
  }
  /** Checks block.data against the network's model: [{ i, bytes, leaf, p }] and the bytes they count. */
  _checkPieces(data) {
    if (data === undefined) return { pieces: [], size: 0 };
    if (!Array.isArray(data)) throw new Error("block data must be an array of model pieces");
    if (!data.length) return { pieces: [], size: 0 };
    if (!modelList().length) throw new Error("this network carries no model pieces");
    const total = totalPieces();
    const seen = new Set(), pieces = [];
    let size = 0;
    for (const d of data) {
      if (!d || typeof d !== "object" || Array.isArray(d) || Object.keys(d).sort().join() !== "b,i,p") throw new Error("a model piece is { i, b, p }");
      const { i, b, p } = d;
      if (!Number.isInteger(i) || i < 0 || i >= total) throw new Error(`model piece ${i} is out of range (the network's models have ${total} pieces)`);
      const slot = pieceSlot(i);
      if (seen.has(i)) throw new Error(`model piece ${i} appears twice in the block`);
      seen.add(i);
      const bytes = decodePiece(b);
      if (!bytes) throw new Error(`model piece ${i}: bytes are not canonical base64`);
      if (bytes.length !== pieceLength(i)) throw new Error(`model piece ${i} must be ${pieceLength(i)} bytes, not ${bytes.length}`);
      if (!Array.isArray(p)) throw new Error(`model piece ${i}: proof must be an array`);
      size += pieceCost(bytes.length, p.length);
      if (size > PARAMS.maxBlockBytes) throw new Error("block too large");
      const leaf = pieceLeaf(slot.local, bytes);
      if (!verifyProof(slot.local, leaf, p, slot.model.root, slot.model.pieces)) throw new Error(`model piece ${i} does not match the model fingerprint (${slot.model.name})`);
      if (this.q.pieceHas.get(i)) throw new Error(`model piece ${i} is already on chain`);
      pieces.push({ i, bytes, leaf, p });
    }
    return { pieces, size };
  }

  /** The block whose alarm froze spends: { height, alarm, proof } or null. */
  frozenSince() {
    const r = this.q.alarmFirst.get();
    return r ? { height: r.height, alarm: r.alarm, proof: JSON.parse(r.json) } : null;
  }
  /** Checks block.alarm: null when absent, else { proof, alarm, size }. */
  _checkAlarm(a) {
    if (a === undefined) return null;
    const frozen = this.frozenSince();
    if (frozen) throw new Error(`the q-day alarm already froze spends in block ${frozen.height}`);
    if (!a || typeof a !== "object" || Array.isArray(a) || Object.keys(a).sort().join() !== "R,alarm,note,s") throw new Error("a block alarm is { alarm, note, R, s }");
    const size = JSON.stringify(a).length;
    if (size > ALARM_MAX_BYTES) throw new Error("block alarm too large");
    const r = this.alarmCheck(a);
    if (!r.ok) throw new Error(`block alarm: ${r.reason || "the proof does not check out"}`);
    if (r.practice) throw new Error("a practice proof cannot freeze the chain");
    if (!FREEZES.includes(r.alarm)) throw new Error(`the ${r.alarm} alarm does not freeze SANCTUM spends`);
    return { proof: a, alarm: r.alarm, size };
  }

  stats() {
    // the counts scan whole tables (seconds on a long chain): computed once per tip, then served from memory
    if (this._stats && this._stats.tip === this.tipRow.id) return { ...this._stats, mempool: this.mempool.size };
    this._stats = this._computeStats();
    return { ...this._stats, mempool: this.mempool.size };
  }
  _computeStats() {
    const t = this.tipRow;
    const tx = this.q.txCount.get();
    const window = this.headers.filter((h) => h.height >= 1).slice(-(PARAMS.lwmaWindow + 1));
    let avg = null, hashrate = null;
    if (window.length > 2) {
      const span = window.at(-1).time - window[0].time;
      avg = span / (window.length - 1);
      const work = window.slice(1).reduce((s, h) => s + h.diff, 0n);
      hashrate = span > 0 ? Number(work) / span : null;
    }
    return {
      height: t.height, tip: t.id, tipTime: t.time, difficulty: this.nextDifficulty().toString(),
      outputs: Number(this.q.outCount.get().n), quantumOutputs: Number(this.q.outQuantum.get().n),
      transfers: Number(tx.n || 0), quantumTransfers: Number(tx.q || 0), keyImages: Number(this.q.kiCount.get().n),
      eligibleOutputs: this.eligibleCount(), avgBlockTime: avg, hashrate, mempool: this.mempool.size,
      reward: blockReward(t.height + 1).toString(), cumulativeWork: t.work,
      assets: PARAMS.assets.map((a) => ({ id: a.id, ticker: a.ticker, decimals: a.decimals, feePerKB: (a.feePerKB ?? PARAMS.feePerKB).toString(), outputs: Number(this.q.outCountAsset.get(a.id).n), eligible: this.eligibleCount(undefined, a.id) })),
      ...(PARAMS.mining !== undefined ? { mining: PARAMS.mining ? { perBlock: PARAMS.mining.perBlock.toString(), blocks: PARAMS.mining.blocks } : null } : {}),
      ...(PARAMS.model ? (() => { const ms = this.modelStats(); return { model: { stored: ms.stored, pieces: PARAMS.model.pieces }, models: ms.models.map((m) => ({ name: m.name, stored: m.stored, pieces: m.pieces })) }; })() : {}),
      genesisTime: PARAMS.genesisTime,
      ...(() => { const f = this.frozenSince(); return f ? { frozen: { height: f.height, alarm: f.alarm } } : {}; })(),
    };
  }

  // ---------- transaction validation ----------
  ringMembers(tx, height) {
    const cutoff = this.matureCutoff(height);
    return tx.in.map((inp) => inp.ring.map((g) => {
      const o = this.q.out.get(g);
      if (!o) throw new Error(`ring member ${g} does not exist`);
      if (o.height > cutoff) throw new Error(`ring member ${g} is not mature`);
      if ((o.asset || 0) !== tx.asset) throw new Error(`ring member ${g} holds another asset`);
      return { P: hexToBytes(o.P), C: hexToBytes(o.C) };
    }));
  }

  validateTx(tx, { height, spentInBlock, keysInBlock } = {}) {
    height ??= this.tipRow.height + 1;
    const frozen = this.frozenSince();
    if (frozen) throw new Error(`spends are frozen: the q-day ${frozen.alarm} alarm fired in block ${frozen.height}`);
    const size = checkTxShape(tx);
    for (const i of tx.in) {
      const h = hx(i.kib);
      if (this.q.ki.get(h)) throw new Error("key image already spent (double spend)");
      if (spentInBlock?.has(h)) throw new Error("key image spent twice in block");
    }
    this.checkFreshKeys(tx, keysInBlock);
    const members = this.ringMembers(tx, height);
    const id = txId(tx);
    if (!this.verified.has(id)) {
      const res = verifyTxCrypto(tx, members, { failFast: true });
      if (!res.ok) throw new Error("crypto check failed: " + res.checks.filter((c) => !c.ok).map((c) => c.name).join(", "));
      this.verified.add(id);
      if (this.verified.size > 5000) this.verified.delete(this.verified.values().next().value);
    }
    return { id, size };
  }

  /** Every output of a transfer needs a one-time key never used before: the same key twice would be two outputs that
   *  can be spent only once (a balance that is not there, and a bridge withdrawal paid twice). */
  checkFreshKeys(tx, keysInBlock) {
    const mine = new Set();
    for (const o of tx.out) {
      const p = hx(o.P);
      if (mine.has(p) || keysInBlock?.has(p)) throw new Error("one-time key repeated");
      if (this.q.outByP.get(p)) throw new Error("one-time key already on the chain");
      mine.add(p);
    }
    return mine;
  }

  addToMempool(json, { time = Math.floor(Date.now() / 1000) } = {}) {
    const tx = parseTx(json);
    const id = txId(tx);
    if (this.mempool.has(id)) return { id, known: true };
    if (this.q.tx.get(id)) throw new Error("already in chain");
    this._expire();
    if (this.mempool.size >= MEMPOOL_MAX) throw new Error("too many transfers waiting: try again in a few minutes");
    const kis = tx.in.map((i) => hx(i.kib));
    const keys = tx.out.map((o) => hx(o.P));
    for (const m of this.mempool.values()) {
      for (const k of m.kis) if (kis.includes(k)) throw new Error("key image already pending in mempool");
      for (const k of m.keys) if (keys.includes(k)) throw new Error("one-time key already pending in mempool");
    }
    const { size } = this.validateTx(tx);
    const plain = txToJson(tx);
    this.q.insWait.run(id, JSON.stringify(plain), time); // on disk first: whoever hears "accepted" can count on it
    this.mempool.set(id, { tx, json: plain, size, fee: tx.fee, time, kis, keys });
    this._emit({ type: "mempool", id });
    return { id, size, fee: tx.fee.toString() };
  }

  _drop(id, why) {
    this.mempool.delete(id);
    this.q.delWait.run(id);
    if (why) this.log(`[mempool] ${id.slice(0, 12)} dropped: ${why}`);
  }
  _expire(now = Math.floor(Date.now() / 1000)) {
    for (const [id, m] of this.mempool) if (now - m.time > MEMPOOL_TTL) this._drop(id, "waited too long");
  }

  pendingKeyImages() {
    const s = new Set();
    for (const m of this.mempool.values()) for (const k of m.kis) s.add(k);
    return s;
  }

  // ---------- block templates ----------
  buildTemplate(minerAddress, { time } = {}) {
    const addr = typeof minerAddress === "string" ? decodeAddress(minerAddress) : minerAddress;
    const height = this.tipRow.height + 1;
    const picked = [];
    let bytes = 0;
    const fees = new Map();
    this._expire();
    const sorted = [...this.mempool.entries()].sort((a, b) => Number(b[1].fee * 1000n / BigInt(b[1].size) - a[1].fee * 1000n / BigInt(a[1].size)));
    const spent = new Set(), keys = new Set(), pickedIds = [];
    for (const [id, m] of sorted) {
      if (picked.length >= PARAMS.maxBlockTxs - 1) break;
      if (bytes + m.size > PARAMS.maxBlockBytes - 20_000) continue;
      // the coinbase must stay within the amount range: leave a transfer for a later block rather than spoil this one
      const cap = MAX_AMOUNT - (m.tx.asset === 0 ? blockReward(height) : 0n);
      if ((fees.get(m.tx.asset) || 0n) + m.fee > cap) continue;
      // waiting transfers are checked again against the chain as it is now (blocks, rollbacks): one that no longer
      // fits is dropped, so it can never make every template invalid
      try {
        for (const k of m.kis) if (this.q.ki.get(k) || spent.has(k)) throw new Error("key image already spent");
        this.checkFreshKeys(m.tx, keys);
        this.ringMembers(m.tx, height);
      } catch (e) { this._drop(id, e.message); continue; }
      for (const k of m.kis) spent.add(k);
      for (const k of m.keys || m.tx.out.map((o) => hx(o.P))) keys.add(k);
      picked.push(m.json);
      pickedIds.push(id);
      bytes += m.size;
      fees.set(m.tx.asset, (fees.get(m.tx.asset) || 0n) + m.fee);
    }
    // a fired alarm this node holds goes in the block, which then carries no transfers (lib/chain.mjs, the q-day breaker)
    let fire = null;
    if (this.pendingAlarm) { try { fire = this._checkAlarm(this.pendingAlarm); } catch { fire = null; } }
    if (fire) { picked.length = 0; pickedIds.length = 0; fees.clear(); bytes = 0; }
    const cbTx = { v: PARAMS.multiAsset ? 2 : 1, asset: 0, cb: height, in: [], out: [], fee: 0n, rp: [], sig: [] };
    for (const [a, amount] of coinbasePays(height, fees)) {
      const { out } = makeOutput(addr, amount, { coinbase: true });
      cbTx.out.push(PARAMS.multiAsset ? { a, ...out } : out);
    }
    const cbJson = txToJson(cbTx);
    const txs = [cbJson, ...picked];
    const ids = [txId(cbTx), ...pickedIds]; // mempool entries are keyed by their txid: no need to parse them again
    // then pieces of the model, if this node has its file and the chain still lacks some
    const data = this._missingPieces(Math.min(PIECES_PER_BLOCK_BYTES, PARAMS.maxBlockBytes - 20_000 - bytes));
    const header = {
      v: 1, height, prev: this.tipRow.id, time: Math.max(time ?? Math.floor(Date.now() / 1000), this.medianTime() + 1),
      root: merkleRoot([...ids, ...data.map((d) => this._leafOf(d.i)), ...(fire ? [alarmLeaf(fire.proof)] : [])]), diff: this.nextDifficulty().toString(), nonce: 0,
    };
    const tpl = data.length ? { header, txs, data } : { header, txs };
    if (fire) tpl.alarm = fire.proof;
    return tpl;
  }

  // ---------- block acceptance ----------
  addBlock(block, { skipPow = false, source = "local" } = {}) {
    const h = block?.header;
    if (!h || h.v !== 1) throw new Error("bad header");
    const tip = this.tipRow;
    if (h.height !== tip.height + 1) throw new Error(h.height <= tip.height ? "stale block" : "block from the future (missing parents)");
    if (h.prev !== tip.id) throw new Error("block does not extend the tip");
    if (!Number.isInteger(h.time) || h.time <= this.medianTime()) throw new Error("timestamp below median of last 11");
    if (h.time > Math.floor(Date.now() / 1000) + PARAMS.futureTimeLimit) throw new Error("timestamp too far in the future");
    const want = this.nextDifficulty();
    if (BigInt(h.diff) !== want) throw new Error(`wrong difficulty (want ${want})`);
    if (!Number.isSafeInteger(h.nonce) || h.nonce < 0) throw new Error("bad nonce");
    const hb = headerBytes(h);
    const powHash = this.pow(hb);
    if (!skipPow && !powOk(powHash, want)) throw new Error("proof of work does not meet difficulty");
    if (!Array.isArray(block.txs) || block.txs.length < 1 || block.txs.length > PARAMS.maxBlockTxs) throw new Error("tx count");

    const txs = block.txs.map((j) => parseTx(j));
    const cb = txs[0];
    if (cb.cb !== h.height) throw new Error("first tx must be the coinbase for this height");
    const ids = txs.map((t) => txId(t));
    if (new Set(ids).size !== ids.length) throw new Error("duplicate tx in block");
    const { pieces, size: dataSize } = this._checkPieces(block.data);
    const fire = this._checkAlarm(block.alarm);
    if (fire && txs.length > 1) throw new Error("a block that fires the q-day alarm carries no transfers");
    if (merkleRoot([...ids, ...pieces.map((d) => d.leaf), ...(fire ? [alarmLeaf(fire.proof)] : [])]) !== h.root) throw new Error("merkle root mismatch");
    let size = hb.length + dataSize + (fire ? fire.size : 0);
    const fees = new Map();
    const spent = new Set();
    const keys = this.checkFreshKeys(cb);
    for (let k = 1; k < txs.length; k++) {
      if (txs[k].cb !== undefined) throw new Error("extra coinbase");
      if (this.q.tx.get(ids[k])) throw new Error("tx already in chain");
      const { size: s } = this.validateTx(txs[k], { height: h.height, spentInBlock: spent, keysInBlock: keys });
      for (const i of txs[k].in) spent.add(hx(i.kib));
      for (const o of txs[k].out) keys.add(hx(o.P));
      size += s;
      fees.set(txs[k].asset, (fees.get(txs[k].asset) || 0n) + txs[k].fee);
    }
    const cbRes = verifyTxCrypto(cb, []);
    if (!cbRes.ok) throw new Error("coinbase invalid");
    const reward = blockReward(h.height);
    const pays = coinbasePays(h.height, fees);
    if (cb.out.length !== pays.length || pays.some(([a, amount], k) => (cb.out[k].a || 0) !== a || cb.out[k].amount !== amount)) {
      throw new Error(`coinbase must pay exactly ${pays.map(([a, v]) => `${v} of asset ${a}`).join(", ")}`);
    }
    size += txBytes(cb).length;
    if (size > PARAMS.maxBlockBytes) throw new Error("block too large");

    // ---- apply ----
    const id = blockId(h);
    const work = (BigInt(tip.work) + BigInt(h.diff)).toString();
    this.db.exec("BEGIN");
    try {
      const stored = { header: h, txs: block.txs };
      if (pieces.length) stored.data = pieces.map((d) => ({ i: d.i, p: d.p })); // bytes: in the pieces table only
      if (fire) stored.alarm = fire.proof;
      this.q.insBlock.run(h.height, id, h.prev, h.time, h.diff, work, txs.length, size, reward.toString(), (fees.get(0) || 0n).toString(),
        bytesToHex(powHash), JSON.stringify(stored));
      this._insertTxs(h.height, txs, ids);
      for (const d of pieces) this.q.insPiece.run(d.i, h.height, d.bytes);
      if (fire) this.q.insAlarm.run(h.height, fire.alarm, JSON.stringify(fire.proof));
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    this._loadTip();
    // drop included or conflicting mempool txs
    for (const [mid, m] of this.mempool) {
      if (fire || ids.includes(mid) || m.kis.some((k) => spent.has(k)) || (m.keys || []).some((k) => keys.has(k))) { this.mempool.delete(mid); this.q.delWait.run(mid); }
    }
    if (fire) { this.pendingAlarm = null; this.log(`[q-day] the ${fire.alarm} alarm fired in block ${h.height}: spends are frozen from here on`); }
    this._emit({ type: "block", height: h.height, id, source, txs: ids, ...(pieces.length ? { pieces: pieces.length } : {}), ...(fire ? { alarm: fire.proof } : {}) });
    return { id, height: h.height };
  }

  /** Remove every block above `height`; their non-coinbase txs go back to the mempool when still valid. */
  rollbackTo(height) {
    if (height < 0) throw new Error("cannot roll back genesis");
    const removed = [];
    for (let hgt = this.tipRow.height; hgt > height; hgt--) {
      const b = this.blockAt(hgt);
      if (b) removed.push(...b.block.txs.slice(1));
    }
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM outputs WHERE height > ?").run(height);
      this.db.prepare("DELETE FROM keyimages WHERE height > ?").run(height);
      this.db.prepare("DELETE FROM txs WHERE height > ?").run(height);
      this.db.prepare("DELETE FROM blocks WHERE height > ?").run(height);
      this.db.prepare("DELETE FROM pieces WHERE height > ?").run(height);
      this.db.prepare("DELETE FROM alarms WHERE height > ?").run(height);
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    this._loadTip();
    this.verified.clear(); // a txid names ring members by index only: after a rollback they may be other outputs
    for (const j of removed) { try { this.addToMempool(j); } catch {} }
    this._emit({ type: "rollback", height });
    return removed.length;
  }
}

/** What the coinbase of `height` pays: [asset, amount] pairs in asset order. Single-asset networks: one pair, the
 *  reward plus fees. Multi-asset networks: one pair per asset with something to pay, so a block with no fees and no
 *  mining fund pays nothing (no zero outputs, which would be useless ring decoys). */
export function coinbasePays(height, fees) {
  if (!PARAMS.multiAsset) return [[0, blockReward(height) + (fees.get(0) || 0n)]];
  const pays = [];
  for (const a of PARAMS.assets) {
    const v = (a.id === 0 ? blockReward(height) : 0n) + (fees.get(a.id) || 0n);
    if (v > 0n) pays.push([a.id, v]);
  }
  return pays;
}

export { headerBytes, blockId, powOk, txToJson, parseTx, txId };
