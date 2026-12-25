// The q-day breaker: a block carrying a fired spend or supply alarm freezes every transfer from that block on.
// Nobody can sign for a real alarm key, so the chain here gets a stand-in proof check (as test/alarm.test.mjs does).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Chain, alarmLeaf } from "../lib/chain.mjs";
import { merkleRoot, txId, parseTx, buildTx, txToJson } from "../lib/tx.mjs";
import { keysFromSeed, decodeAddress, scanOutput } from "../lib/crypto.mjs";
import { PARAMS, COIN } from "../lib/params.mjs";

PARAMS.models = []; PARAMS.model = undefined; // no model pieces in these blocks
const root = mkdtempSync(join(tmpdir(), "sanctum-breaker-"));
test.after(() => rmSync(root, { recursive: true, force: true }));

// stand-in check: s === "good" signs, anything else does not
const check = (p) => (p?.s === "good" ? { ok: true, alarm: p.alarm, practice: p.alarm === "practice", note: p.note } : { ok: false, reason: "the signature does not match the alarm key" });
const proof = (alarm, s = "good") => ({ alarm, note: `test ${alarm}`, R: "02".padEnd(66, "1"), s });
const open = (name) => new Chain({ dataDir: join(root, name), pow: () => new Uint8Array(32), log: () => {}, alarmCheck: check });

const alice = keysFromSeed(new Uint8Array(32).fill(3));
const bob = keysFromSeed(new Uint8Array(32).fill(4));
let clock = Math.floor(Date.now() / 1000) - 5000;
const mine = (chain, n = 1) => { for (let k = 0; k < n; k++) chain.addBlock(chain.buildTemplate(alice.quantum, { time: ++clock }), { skipPow: true }); };

/** A real transfer: alice spends the coinbase of block 1 inside a ring of 16 mature coinbase outputs. */
function transfer(chain) {
  const outs = [];
  for (let h = 1; h <= 20; h++) {
    const cb = parseTx(chain.blockAt(h).block.txs[0]);
    const out = cb.out[0];
    const g = chain.outputsOfTx(txId(cb))[0].gidx;
    outs.push({ gidx: g, out });
  }
  const mineOut = outs[0];
  const ring = outs.slice(0, 16).map(({ gidx, out }) => ({ gidx, P: out.P, C: out.C }));
  const input = { gidx: mineOut.gidx, ...scanOutput(alice, mineOut.out), P: mineOut.out.P, C: mineOut.out.C, ring };
  const { tx } = buildTx({ inputs: [input], dests: [{ addr: decodeAddress(bob.quantum), v: 1n * COIN }], change: decodeAddress(alice.quantum) });
  return JSON.parse(JSON.stringify(txToJson(tx)));
}
/** A block on `chain` with the given transfers and alarm, its root committed over exactly those. */
function blockWith(chain, { txs = [], alarm } = {}) {
  const tpl = chain.buildTemplate(alice.quantum, { time: ++clock });
  const all = [tpl.txs[0], ...txs];
  const leaves = [...all.map((j) => txId(parseTx(j))), ...(alarm ? [alarmLeaf(alarm)] : [])];
  const b = { header: { ...tpl.header, root: merkleRoot(leaves) }, txs: all };
  if (alarm) b.alarm = alarm;
  return b;
}

const A = open("a");
let spend, frozenAt;

test("before the alarm: a transfer is taken as usual", () => {
  mine(A, 30);
  spend = transfer(A);
  A.addToMempool(spend);
  assert.equal(A.mempool.size, 1);
  assert.equal(A.frozenSince(), null);
  assert.equal(A.stats().frozen, undefined);
});

test("blocks with a bad alarm are refused, and nothing freezes", () => {
  const refuse = (alarm, re, txs) => { assert.throws(() => A.addBlock(blockWith(A, { alarm, txs }), { skipPow: true }), re); clock--; };
  refuse(proof("spend", "bad"), /block alarm: the signature does not match the alarm key/);
  refuse(proof("practice"), /a practice proof cannot freeze the chain/);
  refuse(proof("wallets"), /the wallets alarm does not freeze SANCTUM spends/);
  refuse({ ...proof("spend"), extra: 1 }, /a block alarm is \{ alarm, note, R, s \}/);
  refuse({ ...proof("spend"), note: "x".repeat(2000) }, /block alarm too large/);
  refuse(proof("spend"), /a block that fires the q-day alarm carries no transfers/, [spend]);
  // an alarm added after the header was sealed, or taken away, breaks the root
  const b = blockWith(A); b.alarm = proof("spend");
  assert.throws(() => A.addBlock(b, { skipPow: true }), /merkle root mismatch/); clock--;
  const c = blockWith(A, { alarm: proof("spend") }); delete c.alarm;
  assert.throws(() => A.addBlock(c, { skipPow: true }), /merkle root mismatch/); clock--;
  assert.equal(A.frozenSince(), null);
  assert.equal(A.mempool.size, 1);
});

test("a node holding a fired spend alarm puts it in its next block, without transfers, and spends freeze everywhere", () => {
  A.pendingAlarm = proof("spend");
  const tpl = A.buildTemplate(alice.quantum, { time: ++clock });
  assert.deepEqual(tpl.alarm, proof("spend"));
  assert.equal(tpl.txs.length, 1); // the waiting transfer stays out
  const { height } = A.addBlock(tpl, { skipPow: true });
  frozenAt = height;
  assert.deepEqual(A.frozenSince(), { height, alarm: "spend", proof: proof("spend") });
  assert.deepEqual(A.stats().frozen, { height, alarm: "spend" });
  assert.equal(A.pendingAlarm, null);
  assert.equal(A.mempool.size, 0); // waiting transfers are dropped
  assert.deepEqual(A.blockAt(height).block.alarm, proof("spend"));
  // the coinbase still pays: blocks keep coming
  mine(A, 2);
  assert.equal(A.tip().height, height + 2);
});

test("after the alarm: no transfer enters the mempool or a block, and a second alarm is refused", () => {
  assert.throws(() => A.addToMempool(spend), new RegExp(`spends are frozen: the q-day spend alarm fired in block ${frozenAt}`));
  assert.throws(() => A.addBlock(blockWith(A, { txs: [spend] }), { skipPow: true }), /spends are frozen/); clock--;
  assert.throws(() => A.addBlock(blockWith(A, { alarm: proof("supply") }), { skipPow: true }), new RegExp(`already froze spends in block ${frozenAt}`)); clock--;
  A.pendingAlarm = proof("supply");
  assert.equal(A.buildTemplate(alice.quantum, { time: clock + 1 }).alarm, undefined); // a node does not repeat it
  A.pendingAlarm = null;
});

test("a restart keeps the freeze; rolling the alarm block back thaws the chain", () => {
  A.db.close();
  const again = open("a");
  assert.equal(again.frozenSince().height, frozenAt);
  again.rollbackTo(frozenAt - 1);
  assert.equal(again.frozenSince(), null);
  again.addToMempool(spend);
  assert.equal(again.mempool.size, 1);
  // and the supply alarm freezes the same way
  again.pendingAlarm = proof("supply");
  const { height } = again.addBlock(again.buildTemplate(alice.quantum, { time: ++clock }), { skipPow: true });
  assert.deepEqual(again.stats().frozen, { height, alarm: "supply" });
  assert.throws(() => again.addToMempool(spend), /the q-day supply alarm fired/);
  again.db.close();
});
