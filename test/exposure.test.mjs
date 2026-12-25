import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { computeAddress } from "ethers";
import { publicKeyFromTx, readExposure, summarize, CHAINS } from "../lib/exposure.mjs";

// real transactions copied from Robinhood Chain and Ethereum blocks (25 Dec 2026), one of each type found
const FIX = JSON.parse(readFileSync(new URL("./fixtures/evm-txs.json", import.meta.url), "utf8"));

test("public key rebuilt from real signed transactions, and it hashes to the sender", () => {
  let n = 0;
  for (const [chain, txs] of Object.entries(FIX)) {
    for (const t of txs) {
      const type = Number(t.type);
      if (type > 4) { assert.throws(() => publicKeyFromTx(t), /not signed by a user key|no user signature/, `${chain} type ${type}`); continue; }
      const r = publicKeyFromTx(t);
      assert.equal(r.from.toLowerCase(), t.from.toLowerCase(), `${chain} type ${type}`);
      assert.equal(computeAddress(r.publicKey).toLowerCase(), t.from.toLowerCase());
      assert.match(r.publicKey, /^0x0[23][0-9a-f]{64}$/);
      n++;
    }
  }
  assert.ok(n >= 3);
});

test("a transaction whose fields were changed does not give a key", () => {
  const t = FIX.ethereum.find((x) => Number(x.type) === 2);
  assert.throws(() => publicKeyFromTx({ ...t, value: "0x" + (BigInt(t.value) + 1n).toString(16) }), /does not match/);
});

test("exposure verdict: sent means exposed, never sent means hidden, contracts are their own case, silence is unknown", () => {
  const row = (sent, kind = "key") => ({ chain: "x", sent, kind, balanceWei: 0n });
  assert.equal(summarize([row(3), row(0)]).verdict, "exposed");
  assert.equal(summarize([row(0), row(0)]).verdict, "hidden");
  assert.equal(summarize([row(5, "delegated")]).verdict, "exposed");
  assert.equal(summarize([row(0, "contract"), row(1)]).verdict, "contract");
  assert.equal(summarize([{ error: "down" }, { error: "down" }]).verdict, "unknown");
  assert.equal(summarize([row(0), { error: "down" }]).complete, false);
});

test("readExposure asks every chain and reports one that does not answer", async () => {
  const fake = async (url, opt) => {
    const { method } = JSON.parse(opt.body);
    if (url === CHAINS[1].rpc) return { ok: false, status: 503 };
    const result = { eth_getTransactionCount: "0x2a", eth_getBalance: "0xde0b6b3a7640000", eth_getCode: "0x" }[method];
    return { ok: true, json: async () => ({ result }) };
  };
  const r = await readExposure("0x31b816c95f255b9560a414a7c2b8a1521101867d", fake);
  assert.equal(r.rows[0].sent, 42);
  assert.equal(r.rows[0].balanceWei, 10n ** 18n);
  assert.match(r.rows[1].error, /did not answer/);
  assert.equal(r.verdict, "exposed");
  assert.equal(r.complete, false);
});
