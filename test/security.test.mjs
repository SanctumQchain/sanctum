// Attacks found in the internal audit of 23 December 2026, each kept as a test so it cannot come back unnoticed:
// a fee that balances only modulo the group order, a coinbase that spends key images, two outputs with one one-time key,
// a waiting transfer that spoils every block template, crypto checks remembered across a rollback, and timestamps
// pulled back and forth to lower the difficulty.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useNetwork, PARAMS, parseAsset, minFee } from "../lib/params.mjs";
import * as C from "../lib/crypto.mjs";
import * as T from "../lib/tx.mjs";
import { Chain, MEMPOOL_TTL } from "../lib/chain.mjs";
import { rowToOut } from "../server/wallet.mjs";
import { pickRing } from "../lib/ring.mjs";

const L_ORDER = 2n ** 252n + 27742317777372353535851937790883648493n;
const alice = C.keysFromSeed(new Uint8Array(32).fill(7)), miner = C.keysFromSeed(new Uint8Array(32).fill(9));

// a small beta chain: twenty reserve outputs for alice in block 0, then `blocks` empty blocks to mature them
function world(t, blocks = 12) {
  useNetwork("beta");
  const out = [];
  for (let k = 0; k < 20; k++) out.push({ a: 0, ...C.makeOutput(C.decodeAddress(alice.quantum), parseAsset("1000", 0), { coinbase: true }).out });
  const root = mkdtempSync(join(tmpdir(), "sanctum-sec-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const chain = new Chain({ dataDir: root, pow: () => new Uint8Array(32), log: () => {}, genesis: [T.txToJson({ v: 2, asset: 0, cb: 0, in: [], out, fee: 0n, rp: [], sig: [] })] });
  let clock = Math.floor(Date.now() / 1000) - 7200;
  const mine = (extra = []) => {
    const tpl = chain.buildTemplate(miner.quantum, { time: ++clock });
    if (!extra.length) return chain.addBlock(tpl, { skipPow: true });
    const txs = [...tpl.txs, ...extra];
    const header = { ...tpl.header, root: T.merkleRoot(txs.map((j) => T.txId(T.parseTx(j)))) };
    return chain.addBlock({ header, txs }, { skipPow: true });
  };
  for (let k = 0; k < blocks; k++) mine();
  return { chain, mine };
}

// alice spends reserve output `g`, paying `outs` (prepared outputs) plus change; `fee` is the one stated in the tx
function spend(chain, g, outs, { fee } = {}) {
  const row = chain.getOutput(g), got = C.scanOutput(alice, rowToOut(row));
  const ring = pickRing(row.aidx ?? g, chain.eligibleCount(undefined, 0)).map((ai) => { const r = chain.outputByAidx(0, ai); return { gidx: r.gidx, P: C.hexToBytes(r.P), C: C.hexToBytes(r.C) }; });
  const real = minFee(40000, 0);
  const made = [...outs, C.makeOutput(C.decodeAddress(alice.quantum), got.v - outs.reduce((s, o) => s + o.v, 0n) - real)];
  const pm = made.reduce((s, o) => C.mod(s + o.mask), 0n);
  const pc = C.commit(pm, got.v), ki = C.keyImage(got.x, C.hexToBytes(row.P));
  const tx = { v: 2, asset: 0, in: [{ ring: ring.map((r) => r.gidx), ki, kib: C.enc(ki), pc, pcb: C.enc(pc) }], out: made.map((o) => ({ a: 0, ...o.out })), fee: fee ?? real, rp: [], sig: [] };
  tx.rp = made.map((o) => C.rangeProve(o.out.C, o.v, o.mask));
  const m = T.txMessage(tx), pi = ring.findIndex((r) => r.gidx === g);
  tx.sig = [C.mlsagSign(m, ring.map((r) => ({ Pb: r.P, P: C.pt(r.P), Cd: C.pt(r.C).subtract(pc) })), pi, got.x, C.mod(got.mask - pm))];
  return T.txToJson(tx);
}

test("a fee that balances only modulo the group order is refused, and blocks keep coming", (t) => {
  const { chain, mine } = world(t);
  const json = spend(chain, 0, [], { fee: L_ORDER + minFee(40000, 0) }); // balances, pays only the real fee
  assert.throws(() => chain.addToMempool(json), /fee out of range/);
  assert.equal(chain.mempool.size, 0);
  assert.doesNotThrow(() => mine());
});

test("a coinbase cannot spend key images or pay a fee", (t) => {
  const { chain } = world(t, 2);
  const tpl = chain.buildTemplate(miner.quantum);
  const cb = tpl.txs[0];
  assert.throws(() => T.parseTx({ ...cb, in: [{ ring: [0], ki: "11".repeat(32), pc: "22".repeat(32) }] }), /a coinbase spends nothing/);
  assert.throws(() => T.parseTx({ ...cb, fee: "1" }), /a coinbase pays no fee/);
});

test("one one-time key cannot be paid twice: not in one tx, not in the mempool, not on the chain", (t) => {
  const { chain, mine } = world(t);
  const bob = C.keysFromSeed(new Uint8Array(32).fill(5));
  const o = C.makeOutput(C.decodeAddress(bob.quantum), parseAsset("400", 0));
  chain.addToMempool(spend(chain, 0, [o]));
  assert.throws(() => chain.addToMempool(spend(chain, 1, [o])), /one-time key already pending in mempool/);
  const o2 = C.makeOutput(C.decodeAddress(bob.quantum), parseAsset("100", 0));
  assert.throws(() => chain.addToMempool(spend(chain, 2, [o2, o2])), /one-time key repeated/);
  mine();
  assert.equal(chain.mempool.size, 0);
  const again = spend(chain, 3, [o]);
  assert.throws(() => chain.addToMempool(again), /one-time key already on the chain/);
  assert.throws(() => mine([again]), /one-time key already on the chain/); // the same tx slipped into a block directly
});

test("a waiting transfer that no longer fits the chain is dropped instead of spoiling every template", (t) => {
  const { chain, mine } = world(t, 30);
  const json = spend(chain, 5, []);
  chain.addToMempool(json);
  chain.mempool.get(T.txId(T.parseTx(json))).kis.push("ab".repeat(32)); // pretend: one of its key images is spent now
  chain.q.insKi.run("ab".repeat(32), 1, "00".repeat(32));
  assert.doesNotThrow(() => mine());
  assert.equal(chain.mempool.size, 0);
});

test("transfers that waited longer than the limit are dropped", (t) => {
  const { chain, mine } = world(t);
  chain.addToMempool(spend(chain, 0, []), { time: Math.floor(Date.now() / 1000) - MEMPOOL_TTL - 60 });
  assert.equal(chain.mempool.size, 1);
  mine();
  assert.equal(chain.mempool.size, 0);
  assert.equal(chain.q.waiting.all().length, 0);
});

test("a rollback forgets earlier crypto passes (ring indices may name other outputs now)", (t) => {
  const { chain } = world(t, 30);
  chain.addToMempool(spend(chain, 2, []));
  assert.ok(chain.verified.size > 0);
  chain.rollbackTo(20);
  for (const id of chain.verified) assert.ok(chain.mempool.has(id), "only transfers checked again after the rollback stay remembered");
});

test("nodes stop at the first failed check; the verifier page still lists every check", (t) => {
  const { chain } = world(t);
  const tx = T.parseTx(spend(chain, 0, []));
  tx.sig[0].c0 = C.mod(tx.sig[0].c0 + 1n);
  const members = chain.ringMembers(tx, chain.tip().height + 1);
  const fast = T.verifyTxCrypto(tx, members, { failFast: true });
  assert.equal(fast.ok, false);
  assert.equal(fast.checks.length, 1);
  assert.match(fast.checks[0].name, /MLSAG/);
  const full = T.verifyTxCrypto(tx, members);
  assert.equal(full.ok, false);
  assert.ok(full.checks.length > 2);
});

test("difficulty: same as before on forward-moving timestamps, no discount for timestamps pulled back and forth", (t) => {
  const { chain } = world(t, 1);
  const Tt = PARAMS.targetBlockTime, N = PARAMS.lwmaWindow;
  const old = (hs) => { // the formula before the audit, for the regression half
    const n = Math.min(N, hs.length - 1);
    let w = 0n, sumD = 0n;
    for (let i = 1; i <= n; i++) { const cur = hs[hs.length - n - 1 + i], prev = hs[hs.length - n - 2 + i]; let st = cur.time - prev.time; if (st < 1) st = 1; if (st > 6 * Tt) st = 6 * Tt; w += BigInt(i * st); sumD += cur.diff; }
    let next = (sumD * BigInt(Tt) * BigInt((n * (n + 1)) / 2)) / (BigInt(n) * w);
    const last = hs.at(-1).diff; if (next > last * 2n) next = last * 2n; if (next < last / 2n) next = last / 2n; if (next < PARAMS.minDifficulty) next = PARAMS.minDifficulty;
    return next;
  };
  let now = 1_800_000_000;
  const honest = [], warped = [];
  for (let i = 0; i < 120; i++) {
    now += 20 + ((i * 7919) % 25); // forward only, uneven
    honest.push({ height: i, time: now, diff: 50_000n + BigInt(i * 37) });
    warped.push({ height: i, time: i % 2 ? now + 120 : now - 200, diff: 50_000n + BigInt(i * 37) });
  }
  chain.headers = honest;
  assert.equal(chain.nextDifficulty(), old(honest));
  chain.headers = warped;
  const fixed = chain.nextDifficulty();
  assert.ok(fixed >= old(honest) * 9n / 10n, `warped timestamps must not lower the difficulty much (${fixed} vs ${old(honest)})`);
  assert.ok(old(warped) < fixed, "the old formula gave the warped chain a discount");
});
