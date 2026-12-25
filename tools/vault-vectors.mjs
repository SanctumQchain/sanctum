// Test vectors for the Quantum Vault, made with lib/vault.mjs. The Solidity tests (contracts/test/QuantumVault.t.sol)
// read the same file and check the contract accepts every signature in it, so the two stay byte for byte the same.
//   node tools/vault-vectors.mjs           rewrite test/fixtures/vault-vectors.json (only after a deliberate change)
// The secret below is public and holds nothing.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as V from "../lib/vault.mjs";

export const FIXTURE = new URL("../test/fixtures/vault-vectors.json", import.meta.url);

export function makeVectors() {
  const secret = V.keccak("SANCTUM QuantumVault test vector, holds nothing");
  const where = { chainId: 4663, contract: "0x5a0175a0175a0175a0175a0175a0175a0175a017", number: 0 };
  const vault = V.deriveVault(secret, where);
  const token = "0x7070707070707070707070707070707070707070", to = "0xb0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0";
  const keys = [0, 1, 2, 3].map((i) => { const k = V.oneTimeKey(vault.vk, i); return { index: i, seed: V.toHex(k.seed), keyHash: V.toHex(k.keyHash) }; });
  const plan = [
    { nonce: 0, token: V.ETH, amount: 250000000000000000n, to },
    { nonce: 1, token: V.ETH, amount: 0n, to: V.ZERO_ADDRESS }, // key change only
    { nonce: 2, token, amount: 1234567n, to },
  ];
  const withdrawals = plan.map((p) => {
    const w = V.signWithdrawal(vault, p);
    return { nonce: w.nonce, token: w.token, amount: w.amount.toString(), to: w.to, nextKeyHash: w.nextKeyHash, seed: w.seed, keyHash: w.keyHash, digest: w.digest, sig: w.sig, data: w.data };
  });
  // the checksum at both ends: digest 0x00…00 (checksum 960) and 0xff…ff (checksum 0)
  const k0 = V.oneTimeKey(vault.vk, 0);
  const raw = ["0x" + "00".repeat(32), "0x" + "ff".repeat(32), V.toHex(V.keccak("raw vector"))].map((d) => ({ digest: d, seed: V.toHex(k0.seed), keyHash: V.toHex(k0.keyHash), sig: V.wotsSign(V.b32(d), k0).map(V.toHex) }));
  return {
    note: "Public test secret, holds nothing. Made by tools/vault-vectors.mjs with lib/vault.mjs.",
    secret: V.toHex(secret), words: V.secretToWords(secret), ...where,
    withdrawTag: V.toHex(V.WITHDRAW_TAG), salt: vault.salt, firstKeyHash: vault.firstKeyHash, vaultId: vault.vaultId,
    token, to, keys, withdrawals, raw,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(FIXTURE, JSON.stringify(makeVectors(), null, 1) + "\n");
  console.log(`wrote ${fileURLToPath(FIXTURE)}`);
}
