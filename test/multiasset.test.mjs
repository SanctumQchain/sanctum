// Multi-asset (beta network): genesis reserve, private USDG transfer, per-asset fees in the coinbase, same-asset rings.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useNetwork, PARAMS, parseAsset, applyGenesisParams, blockReward } from "../lib/params.mjs";

useNetwork("beta");
const C = await import("../lib/crypto.mjs");
const T = await import("../lib/tx.mjs");
const { Chain } = await import("../lib/chain.mjs");
const { NodeWallet } = await import("../server/wallet.mjs");
const { pickRing } = await import("../lib/ring.mjs");

const aliceSeed = new Uint8Array(32).fill(7), bobSeed = new Uint8Array(32).fill(8), minerSeed = new Uint8Array(32).fill(9);
const alice = C.keysFromSeed(aliceSeed), bob = C.keysFromSeed(bobSeed), minerK = C.keysFromSeed(minerSeed);
const USDG = 1, SANCQ1 = 0;

// reserve: 20 outputs of each asset to alice, in the genesis block
function reserve() {
  const out = [];
  for (const [a, each] of [[SANCQ1, parseAsset("1000", SANCQ1)], [USDG, parseAsset("500", USDG)]])
    for (let k = 0; k < 20; k++) out.push({ a, ...C.makeOutput(C.decodeAddress(alice.quantum), each, { coinbase: true }).out });
  return [T.txToJson({ v: 2, asset: 0, cb: 0, in: [], out, fee: 0n, rp: [], sig: [] })];
}

const dir = mkdtempSync(join(tmpdir(), "sanctum-beta-"));
const chain = new Chain({ dataDir: dir, pow: () => new Uint8Array(32), log: () => {}, genesis: reserve() });
let clock = Math.floor(Date.now() / 1000) - 60;
const mine = () => {
  const tpl = chain.buildTemplate(minerK.quantum, { time: ++clock });
  return { tpl, res: chain.addBlock({ header: tpl.header, txs: tpl.txs }, { skipPow: true }) };
};
test.after(() => rmSync(dir, { recursive: true, force: true }));

test("genesis reserve: outputs per asset, each indexed inside its asset", () => {
  const st = chain.stats();
  assert.equal(st.assets.find((a) => a.id === USDG).outputs, 20);
  assert.equal(st.assets.find((a) => a.id === SANCQ1).outputs, 20);
  assert.equal(chain.outputByAidx(USDG, 0).gidx, 20);
  assert.equal(chain.outputByAidx(SANCQ1, 19).gidx, 19);
});

test("private USDG transfer: one asset per tx, fee in USDG, coinbase pays the USDG fee", () => {
  for (let k = 0; k < PARAMS.maturity; k++) mine();
  assert.equal(chain.eligibleCount(undefined, USDG), 20);
  const wa = new NodeWallet(chain, aliceSeed, { log: () => {}, name: "alice" });
  assert.equal(wa.balances(USDG).unlocked, parseAsset("10000", USDG));
  const sent = wa.send(bob.quantum, parseAsset("25.5", USDG), USDG);
  const m = chain.mempool.get(sent.id);
  assert.equal(m.tx.asset, USDG);
  assert.ok(m.tx.out.every((o) => o.a === USDG));
  // every ring member is a USDG output
  for (const i of m.tx.in) for (const g of i.ring) assert.equal(chain.getOutput(g).asset, USDG);
  const { tpl } = mine();
  const cb = T.parseTx(tpl.txs[0]);
  // no mining fund and no SANCQ1 fees in this block: the coinbase pays only the USDG fee
  assert.deepEqual(cb.out.map((o) => o.a), [USDG]);
  assert.equal(cb.out[0].amount, BigInt(sent.fee));
  // bob finds a sealed USDG output of 25.5
  const wb = new NodeWallet(chain, bobSeed, { log: () => {}, name: "bob" });
  wb.catchUp();
  for (let k = 0; k < PARAMS.maturity; k++) mine();
  assert.equal(wb.balances(USDG).unlocked, parseAsset("25.5", USDG));
  assert.equal(wb.balances(SANCQ1).unlocked, 0n);
  // and can pass it on (rings again inside USDG)
  const back = wb.send(alice.quantum, parseAsset("10", USDG), USDG);
  assert.ok(chain.mempool.has(back.id));
  mine();
});

test("SANCQ1 still moves on its own (v2, asset 0)", () => {
  const wa = new NodeWallet(chain, aliceSeed, { log: () => {}, name: "alice" });
  const r = wa.send(bob.quantum, parseAsset("3", SANCQ1), SANCQ1);
  assert.equal(chain.mempool.get(r.id).tx.asset, SANCQ1);
  mine();
});

test("a ring may not mix assets", () => {
  const wa = new NodeWallet(chain, aliceSeed, { log: () => {}, name: "alice" });
  const own = wa.q.all.all().find((o) => o.asset === USDG && !chain.keyImageSpent(o.ki));
  const row = chain.getOutput(own.gidx);
  const got = C.scanOutput(alice, { ...row, P: C.hexToBytes(row.P), C: C.hexToBytes(row.C), kem: row.kem ? C.hexToBytes(row.kem) : undefined, R: row.R ? C.hexToBytes(row.R) : undefined, amount: row.amount ?? undefined, ek: row.ek ? C.hexToBytes(row.ek) : undefined });
  // decoys from SANCQ1 instead of USDG
  const ring = pickRing(5, chain.eligibleCount(undefined, SANCQ1)).map((ai) => chain.outputByAidx(SANCQ1, ai));
  ring[0] = row;
  ring.sort((a, b) => a.gidx - b.gidx);
  const members = ring.map((r) => ({ gidx: r.gidx, P: C.hexToBytes(r.P), C: C.hexToBytes(r.C) }));
  const { tx } = T.buildTx({ inputs: [{ gidx: row.gidx, v: got.v, mask: got.mask, x: got.x, P: C.hexToBytes(row.P), C: C.hexToBytes(row.C), ring: members }],
    dests: [{ addr: C.decodeAddress(bob.quantum), v: 1000n }], change: C.decodeAddress(alice.quantum), asset: USDG });
  assert.throws(() => chain.addToMempool(T.txToJson(tx)), /holds another asset/);
});

test("outputs of one transfer must share an asset, v1 is refused, coinbase must pay per-asset fees exactly", () => {
  const { out } = C.makeOutput(C.decodeAddress(bob.quantum), 5n);
  const j = { v: 2, in: [], out: [{ a: 0, ...T.txToJson({ v: 2, asset: 0, cb: 1, in: [], out: [{ a: 0, ...out, amount: 5n }], fee: 0n, rp: [], sig: [] }).out[0] }, { a: 1, ...T.txToJson({ v: 2, asset: 0, cb: 1, in: [], out: [{ a: 1, ...out, amount: 5n }], fee: 0n, rp: [], sig: [] }).out[0] }], fee: "0", rp: [], sig: [] };
  for (const o of j.out) { delete o.amount; o.ek = "00".repeat(8); }
  assert.throws(() => T.parseTx(j), /one asset/);
  assert.throws(() => T.parseTx({ ...j, v: 1 }), /v2/);
  const tpl = chain.buildTemplate(minerK.quantum, { time: ++clock });
  const cb = T.parseTx(tpl.txs[0]);
  const extra = { a: USDG, ...C.makeOutput(C.decodeAddress(minerK.quantum), 1n, { coinbase: true }).out };
  const bad = T.txToJson({ ...cb, out: [...cb.out, extra] });
  const txs = [bad, ...tpl.txs.slice(1)];
  const header = { ...tpl.header, root: T.merkleRoot(txs.map((x) => T.txId(T.parseTx(x)))) };
  assert.throws(() => chain.addBlock({ header, txs }, { skipPow: true }), /coinbase must pay exactly/);
});

test("rollback keeps indices inside each asset consistent", () => {
  const before = chain.stats().assets.find((a) => a.id === USDG).outputs;
  const h = chain.tip().height;
  const wa = new NodeWallet(chain, aliceSeed, { log: () => {}, name: "alice" });
  wa.send(bob.quantum, parseAsset("1", USDG), USDG);
  mine();
  assert.ok(chain.stats().assets.find((a) => a.id === USDG).outputs > before);
  chain.rollbackTo(h);
  assert.equal(chain.stats().assets.find((a) => a.id === USDG).outputs, before);
  mine(); // the transfer returns from the mempool and lands again
  const n = chain.stats().assets.find((a) => a.id === USDG).outputs;
  assert.ok(chain.outputByAidx(USDG, n - 1));
  assert.equal(chain.outputByAidx(USDG, n), undefined);
});

test("sealed memo: only the receiver reads it, it is bound to the signature, and v1 refuses it", () => {
  const memo = new Uint8Array(32); memo[0] = 1; memo.set(C.hexToBytes("00112233445566778899aabbccddeeff00112233"), 1);
  for (const kind of ["quantum", "classic"]) {
    const { out } = C.makeOutput(C.decodeAddress(bob[kind]), 77n, { memo });
    assert.deepEqual(C.scanOutput(bob, out).memo, memo);
    assert.equal(C.scanOutput(alice, out), null);
    assert.notDeepEqual(out.m, memo); // on chain it is sealed
  }
  const wa = new NodeWallet(chain, aliceSeed, { log: () => {}, name: "alice" });
  const r = wa.send(bob.quantum, parseAsset("2", USDG), USDG, { memo });
  const m = chain.mempool.get(r.id);
  const withMemo = m.tx.out.filter((o) => o.m);
  assert.equal(withMemo.length, 1);
  // flipping one memo byte changes what was signed: the ring signature no longer verifies
  const j = T.txToJson(m.tx);
  const k = j.out.findIndex((o) => o.m);
  j.out[k].m = (j.out[k].m[0] === "0" ? "1" : "0") + j.out[k].m.slice(1);
  const forged = T.parseTx(j);
  const members = chain.ringMembers(forged, chain.tip().height + 1);
  assert.equal(T.verifyTxCrypto(forged, members).ok, false);
  // bob's wallet records the memo once the transfer lands
  const got = [];
  mine();
  // a fresh wallet of bob's (its own cursor) scans from the start and hears every receive, memo included
  const wb = new NodeWallet(chain, bobSeed, { log: () => {}, name: "bobmemo" });
  wb.onReceive = (o) => got.push(o);
  wb.q.setMeta.run(wb.scanKey, "0");
  wb.catchUp();
  assert.ok(got.some((o) => o.asset === USDG && o.memo && C.bytesToHex(o.memo) === C.bytesToHex(memo)));
});

test("a block with no fees and no mining fund pays nothing, and no unbacked SANCQ1 is ever created", () => {
  const { tpl } = mine();
  assert.equal(T.parseTx(tpl.txs[0]).out.length, 0);
  assert.equal(blockReward(chain.tip().height + 1), 0n);
  // the old 32 SANCQ1 reward is refused
  const bad = chain.buildTemplate(minerK.quantum, { time: ++clock });
  const cb = T.parseTx(bad.txs[0]);
  cb.out = [{ a: SANCQ1, ...C.makeOutput(C.decodeAddress(minerK.quantum), parseAsset("32", SANCQ1), { coinbase: true }).out }];
  const txs = [T.txToJson(cb), ...bad.txs.slice(1)];
  const header = { ...bad.header, root: T.merkleRoot(txs.map((x) => T.txId(T.parseTx(x)))) };
  assert.throws(() => chain.addBlock({ header, txs }, { skipPow: true }), /coinbase must pay exactly/);
});

test("mining fund from the genesis params: a fixed amount per block, then nothing", () => {
  const h = chain.tip().height;
  applyGenesisParams({ mining: { perBlock: "250000", blocks: h + 2 } });
  try {
    const a = mine(), b = mine(), c = mine();
    assert.deepEqual(T.parseTx(a.tpl.txs[0]).out.map((o) => [o.a, o.amount]), [[SANCQ1, 250000n]]);
    assert.deepEqual(T.parseTx(b.tpl.txs[0]).out.map((o) => [o.a, o.amount]), [[SANCQ1, 250000n]]);
    assert.equal(T.parseTx(c.tpl.txs[0]).out.length, 0);
  } finally { PARAMS.mining = null; }
  assert.throws(() => applyGenesisParams({ mining: { perBlock: "0", blocks: 5 } }), /mining fund/);
  assert.throws(() => applyGenesisParams({ network: "sanctum-testnet-1" }), /genesis is for/);
});

test("bridge-style payout: the receiver gets the amount less the network fee, the reserve pays no fee", () => {
  for (let k = 0; k < PARAMS.maturity; k++) mine();
  const wa = new NodeWallet(chain, aliceSeed, { log: () => {}, name: "alice" });
  const before = wa.balances(USDG);
  const amount = parseAsset("40", USDG);
  const r = wa.send(bob.quantum, amount, USDG, { feeFromAmount: true });
  assert.equal(BigInt(r.paid) + BigInt(r.fee), amount);
  assert.ok(BigInt(r.fee) > 0n);
  mine();
  for (let k = 0; k < PARAMS.maturity; k++) mine();
  const after = wa.balances(USDG);
  assert.equal(before.unlocked + before.locked - (after.unlocked + after.locked), amount); // exactly the amount left the reserve
  assert.throws(() => wa.send(bob.quantum, 5n, USDG, { feeFromAmount: true }), /does not cover the network fee/);
});

test("a data folder from another genesis is refused", () => {
  assert.throws(() => new Chain({ dataDir: dir, pow: () => new Uint8Array(32), log: () => {}, genesis: [] }), /holds genesis/);
});
