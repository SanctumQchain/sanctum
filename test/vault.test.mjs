// Quantum Vault keys (lib/vault.mjs) against the contract's rules. The same vectors are checked inside the EVM by
// contracts/test/QuantumVault.t.sol (test_vectors*), so a change on either side breaks one of the two.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ethers } from "ethers";
import * as V from "../lib/vault.mjs";
import { makeVectors, FIXTURE } from "../tools/vault-vectors.mjs";

const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));
const where = { chainId: 4663, contract: "0x00000000000000000000000000000000000c0de1" };
const secret = V.keccak("vault.test.mjs secret");
const vault = V.deriveVault(secret, where);
const abi = ethers.AbiCoder.defaultAbiCoder();
const iface = new ethers.Interface([
  "function withdraw(bytes32 vaultId, address token, uint256 amount, address to, bytes32 nextKeyHash, bytes32 seed, bytes32[67] sig) returns (bool)",
  "function open(bytes32,bytes32) returns (bytes32)",
  "function deposit(bytes32,address,uint256) payable returns (uint256)",
  "function openAndDeposit(bytes32,bytes32,address,uint256) payable returns (bytes32,uint256)",
  "function withdrawDigest(bytes32,address,uint256,address,bytes32) view returns (bytes32)",
  "function vaults(bytes32) view returns (bytes32,uint64,bool)",
  "function balanceOf(bytes32,address) view returns (uint256)",
]);
const bob = "0x000000000000000000000000000000000000b0b0";

test("the derivation is frozen: the vectors the Solidity tests read are what lib/vault.mjs makes today", () => {
  assert.deepEqual(makeVectors(), fixture);
  assert.equal(fixture.withdrawals[0].data.length, 2 + 2 * V.WITHDRAW_CALLDATA_BYTES);
});

test("constants match the contract", () => {
  assert.equal(V.toHex(V.WITHDRAW_TAG), ethers.id("SANCTUM QuantumVault v1: withdraw"));
  assert.equal(V.CHAINS, 67);
  assert.equal(V.SIG_BYTES, 2144);
  for (const [name, sig] of Object.entries({ Opened: "Opened(bytes32,bytes32,bytes32)", Deposited: "Deposited(bytes32,address,address,uint256)", KeyUsed: "KeyUsed(bytes32,uint64,bytes32)", Withdrawn: "Withdrawn(bytes32,uint64,address,address,uint256)", WithdrawFailed: "WithdrawFailed(bytes32,uint64,address,address,uint256)" }))
    assert.equal(V.EVENTS[name], ethers.id(sig));
});

test("vault id and digest are abi.encode + keccak256, as in the contract", () => {
  const first = V.oneTimeKey(vault.vk, 0).keyHash;
  assert.equal(vault.vaultId, ethers.keccak256(abi.encode(["uint256", "address", "bytes32", "bytes32"], [4663, where.contract, first, vault.salt])));
  const next = V.toHex(V.oneTimeKey(vault.vk, 1).keyHash);
  const d = V.withdrawDigest({ ...where, vaultId: vault.vaultId, nonce: 5, token: V.ETH, amount: 12345n, to: bob, nextKeyHash: next });
  const want = ethers.keccak256(abi.encode(["bytes32", "uint256", "address", "bytes32", "uint256", "address", "uint256", "address", "bytes32"],
    [ethers.id("SANCTUM QuantumVault v1: withdraw"), 4663, where.contract, vault.vaultId, 5, ethers.ZeroAddress, 12345n, bob, next]));
  assert.equal(V.toHex(d), want);
});

test("calldata is the contract's ABI, byte for byte", () => {
  const w = V.signWithdrawal(vault, { nonce: 0, token: V.ETH, amount: 10n ** 18n, to: bob });
  assert.equal(w.data, iface.encodeFunctionData("withdraw", [w.vaultId, w.token, w.amount, w.to, w.nextKeyHash, w.seed, w.sig]));
  assert.equal((w.data.length - 2) / 2, V.WITHDRAW_CALLDATA_BYTES);
  assert.equal(V.encode.open(vault.firstKeyHash, vault.salt), iface.encodeFunctionData("open", [vault.firstKeyHash, vault.salt]));
  assert.equal(V.encode.deposit(vault.vaultId, bob, 7n), iface.encodeFunctionData("deposit", [vault.vaultId, bob, 7n]));
  assert.equal(V.encode.openAndDeposit(vault.firstKeyHash, vault.salt, V.ETH, 9n), iface.encodeFunctionData("openAndDeposit", [vault.firstKeyHash, vault.salt, V.ETH, 9n]));
  assert.equal(V.encode.withdrawDigest(vault.vaultId, V.ETH, 1n, bob, w.nextKeyHash), iface.encodeFunctionData("withdrawDigest", [vault.vaultId, V.ETH, 1n, bob, w.nextKeyHash]));
  assert.equal(V.encode.balanceOf(vault.vaultId, bob), iface.encodeFunctionData("balanceOf", [vault.vaultId, bob]));
  const ans = iface.encodeFunctionResult("vaults", [w.keyHash, 3, true]);
  assert.deepEqual(V.decodeVault(ans), { keyHash: w.keyHash, nonce: 3, exists: true });
  assert.equal(V.decodeString(abi.encode(["string"], ["USDG"])), "USDG");
});

test("a signature verifies for its message and key only", () => {
  const w = V.signWithdrawal(vault, { nonce: 2, token: bob, amount: 99n, to: bob });
  assert.ok(V.wotsVerify(w.digest, w.seed, w.sig, w.keyHash));
  assert.equal(w.keyHash, V.toHex(V.oneTimeKey(vault.vk, 2).keyHash));
  assert.equal(w.nextKeyHash, V.toHex(V.oneTimeKey(vault.vk, 3).keyHash));
  // another message, another key, another seed, one part changed
  const other = V.withdrawDigest({ ...where, vaultId: vault.vaultId, nonce: 2, token: bob, amount: 100n, to: bob, nextKeyHash: w.nextKeyHash });
  assert.ok(!V.wotsVerify(other, w.seed, w.sig, w.keyHash));
  assert.ok(!V.wotsVerify(w.digest, w.seed, w.sig, V.oneTimeKey(vault.vk, 3).keyHash));
  assert.ok(!V.wotsVerify(w.digest, V.toHex(V.keccak("x")), w.sig, w.keyHash));
  for (const c of [0, 31, 63, 64, 66]) {
    const bad = w.sig.slice();
    bad[c] = V.toHex(V.keccak(bad[c].slice(2)));
    assert.ok(!V.wotsVerify(w.digest, w.seed, bad, w.keyHash), `part ${c}`);
  }
});

test("the checksum: no other digest can be signed by moving parts forward along their chains", () => {
  // a forger without preimages can only hash a part further, i.e. raise its digit. Raising any message digit lowers
  // the checksum, so some checksum digit must fall, which would need a preimage.
  for (let t = 0; t < 300; t++) {
    const a = V.digits(V.keccak(`a${t}`)), b = V.digits(V.keccak(`b${t}`));
    const allUp = b.every((x, i) => x >= a[i]);
    assert.ok(!allUp || b.every((x, i) => x === a[i]), "a different digest dominated another one");
  }
  const lo = V.digits(V.b32("0x" + "00".repeat(32))), hi = V.digits(V.b32("0x" + "ff".repeat(32)));
  assert.deepEqual(lo.slice(64), [3, 12, 0]); // 960 = 0x3c0
  assert.deepEqual(hi.slice(64), [0, 0, 0]);
});

test("the same words never reuse a one-time key on another chain, contract or vault number", () => {
  const ids = new Set(), keys = new Set();
  for (const w of [where, { ...where, chainId: 1 }, { ...where, contract: bob }, { ...where, number: 1 }]) {
    const v = V.deriveVault(secret, w);
    ids.add(v.vaultId);
    keys.add(V.toHex(V.oneTimeKey(v.vk, 0).keyHash));
  }
  assert.equal(ids.size, 4);
  assert.equal(keys.size, 4);
});

test("signing refuses what could only waste a key", () => {
  assert.throws(() => V.signWithdrawal(vault, { nonce: 0, token: V.ETH, amount: 1n, to: V.ZERO_ADDRESS }), /no receiver/);
  assert.throws(() => V.signWithdrawal(vault, { nonce: 1, token: V.ETH, amount: 1n, to: bob, keyHash: vault.firstKeyHash }), /current key/);
  assert.throws(() => V.signWithdrawal(vault, { nonce: -1, amount: 0n }), /key number/);
  assert.ok(V.signWithdrawal(vault, { nonce: 0, amount: 0n, keyHash: vault.firstKeyHash })); // a key change only
  // signing the same message twice gives the same signature: resending never reveals anything new
  const a = V.signWithdrawal(vault, { nonce: 4, token: V.ETH, amount: 5n, to: bob }), b = V.signWithdrawal(vault, { nonce: 4, token: V.ETH, amount: 5n, to: bob });
  assert.deepEqual(a.sig, b.sig);
});

test("24 words in, the same secret out", () => {
  const words = V.secretToWords(secret);
  assert.equal(words.split(" ").length, 24);
  assert.deepEqual(V.wordsToSecret(`  ${words.toUpperCase().replace(/ /g, "   ")} `), secret);
  assert.throws(() => V.wordsToSecret(words.split(" ").slice(0, 12).join(" ")), /24 words/);
  const swapped = words.split(" "); [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  if (swapped[0] !== swapped[1]) assert.throws(() => V.wordsToSecret(swapped.join(" ")), /valid/);
  assert.equal(V.deriveVault(V.wordsToSecret(fixture.words), fixture).vaultId, fixture.vaultId);
});
