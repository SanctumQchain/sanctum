import test from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import { evmSeed, evmSeedV1, evmMessage, canonicalSig, passwordIssue, normalPassword, walletCode } from "../lib/evm-wallet.mjs";
import { bytesToHex, keysFromSeed, makeOutput, scanOutput, decodeAddress, sha256 } from "../lib/crypto.mjs";

const w = new ethers.Wallet("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"); // public anvil key
const sig = await w.signMessage(evmMessage(w.address));
const PW = "violet anchor mango drift pencil";
const hex = async (s, p) => bytesToHex(await evmSeed(s, p));

test("the derivation is frozen (a change here would lock every connected wallet out)", async () => {
  assert.equal(await hex(sig, PW), "cf3ac49d36638fc6a51f2c13cca302422b37a5126a7d70d0694f92d3f5f34acc");
});

test("same account + same password opens the same wallet, whatever form the signature comes in", async () => {
  const want = await hex(sig, PW), b = ethers.getBytes(sig);
  const v01 = b.slice(); v01[64] -= 27; // some wallets send v as 0/1
  assert.equal(await hex(ethers.hexlify(v01), PW), want);
  assert.equal(await hex(ethers.Signature.from(sig).compactSerialized, PW), want); // EIP-2098
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const s = N - BigInt(ethers.hexlify(b.slice(32, 64))); // the high-s twin
  assert.equal(await hex(ethers.concat([b.slice(0, 32), ethers.toBeHex(s, 32), new Uint8Array([28])]), PW), want);
  assert.equal(await hex(sig.toUpperCase().replace("0X", "0x"), PW), want);
  assert.equal(await hex(sig, "  violet  anchor mango drift pencil "), want); // stray spaces from a paste
});

test("another password or another account is another wallet", async () => {
  const other = await new ethers.Wallet(ethers.id("other")).signMessage(evmMessage(w.address));
  const all = await Promise.all([hex(sig, PW), hex(sig, "Violet anchor mango drift pencil"), hex(sig, PW + "s"), hex(other, PW)]);
  assert.equal(new Set(all).size, 4);
});

test("holding the EVM key opened the old wallet, and does not open the new one", async () => {
  // what a leaked key (or a key computed from the public key one day) gives: the same signature, bit for bit
  const again = await new ethers.Wallet(w.privateKey).signMessage(evmMessage(w.address));
  assert.equal(again, sig);
  const v1 = keysFromSeed(evmSeedV1(sig)), v2 = keysFromSeed(await evmSeed(sig, PW));
  const pay = (k) => makeOutput(decodeAddress(k.quantum), 5n).out;
  assert.equal(scanOutput(keysFromSeed(evmSeedV1(again)), pay(v1)).v, 5n);
  for (const guess of [evmSeedV1(again), await evmSeed(again, "password"), await evmSeed(again, w.address)]) assert.equal(scanOutput(keysFromSeed(guess), pay(v2)), null);
  assert.equal(scanOutput(v2, pay(v2)).v, 5n);
});

test("signatures no wallet can be rebuilt from are refused", async () => {
  assert.throws(() => canonicalSig("0x" + "ab".repeat(200)), /plain key/);
  assert.throws(() => canonicalSig("0x"), /plain key/);
  assert.throws(() => canonicalSig("0x" + "00".repeat(65)), /invalid signature/);
  assert.throws(() => canonicalSig("0x" + "ff".repeat(65)), /invalid signature/);
  await assert.rejects(evmSeed(sig, "   "), /Enter your SANCTUM password/);
});

test("weak new passwords are refused, sound ones pass", () => {
  for (const p of ["", "short", "123456789012", "2026-12-21 2026", "aaaaaaaaaaaaaa", "password1234", "Sanctum123456", "metamaskwallet", "qwertyuiop123", "abcdefghijklmnop", w.address, w.address.slice(2, 20)]) assert.notEqual(passwordIssue(p, w.address), "", p);
  for (const p of [PW, "kopi susu tetangga 7", "Tr0ub4dor&3-horse", "雨の日は静かな図書館で本を読む"]) assert.equal(passwordIssue(p, w.address), "", p);
  assert.equal(normalPassword("ﬁve  words "), "five words");
});

test("wallet code", () => { assert.equal(walletCode(bytesToHex(sha256(new Uint8Array(1))).slice(0, 16)), "6E34 0B9C"); });
