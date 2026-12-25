// SANCTUM Quantum Vault: the one-time hash-based keys of contracts/src/QuantumVault.sol, byte for byte.
//
// A vault on Robinhood Chain gives up its funds only to a Winternitz one-time signature (W-OTS+, keccak256, w = 16).
// Its keys come from a vault secret written down as 24 words; nothing else is needed to bring a vault back.
//
//   vaultKey = keccak256("sanctum/vault/v1/vault" || secret || u256 chainId || address contract || u256 number)
//   salt     = keccak256("sanctum/vault/v1/salt" || vaultKey)
//   key i:   ks = keccak256("sanctum/vault/v1/key" || vaultKey || u256 i)
//            seed = keccak256("sanctum/vault/v1/pub" || ks),  sk[c] = keccak256("sanctum/vault/v1/sk" || ks || u256 c)
//   F(seed, c, j, x) = keccak256(seed with its last two bytes set to c, j || x)       chain c, step j -> j + 1
//   pk[c] = F^15(sk[c]),  keyHash = keccak256(seed || pk[0] || … || pk[66])
//   vaultId  = keccak256(abi.encode(chainId, contract, keyHash of key 0, salt))
//   digest   = keccak256(abi.encode(WITHDRAW_TAG, chainId, contract, vaultId, nonce, token, amount, to, nextKeyHash))
//   digits   = 64 nibbles of digest (high first) + 3 nibbles of the checksum sum(15 - d);  sig[c] = F^digit[c](sk[c])
//
// The chain id and the contract are part of the vault key, so the same 24 words never sign with the same one-time key
// on two deployments (a local fork, a second contract): a one-time key that signs twice gets weaker.
// These values are frozen: changing any of them would open a different vault for everybody.
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes, concatBytes, utf8ToBytes, randomBytes } from "@noble/hashes/utils.js";
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

export const W = 16, LEN1 = 64, LEN2 = 3, CHAINS = 67;
/** Bytes of one signature (67 chain values) and of a whole withdraw call. */
export const SIG_BYTES = CHAINS * 32, WITHDRAW_CALLDATA_BYTES = 4 + 6 * 32 + SIG_BYTES;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const ETH = ZERO_ADDRESS;

const te = utf8ToBytes;
const H = (...parts) => keccak_256(concatBytes(...parts));
export const keccak = (b) => keccak_256(typeof b === "string" ? te(b) : b);
export const WITHDRAW_TAG = keccak("SANCTUM QuantumVault v1: withdraw");
const TAG = { vault: te("sanctum/vault/v1/vault"), salt: te("sanctum/vault/v1/salt"), key: te("sanctum/vault/v1/key"), pub: te("sanctum/vault/v1/pub"), sk: te("sanctum/vault/v1/sk") };

// ---------- bytes and ABI words ----------
export const toHex = (b) => "0x" + bytesToHex(b);
export function u256(n) {
  let v = BigInt(n);
  if (v < 0n || v >> 256n) throw new Error("number out of range");
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0 && v; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  return out;
}
export function addrBytes(a) {
  const s = String(a ?? "").replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{40}$/.test(s)) throw new Error(`not an address: ${a}`);
  return hexToBytes(s.toLowerCase());
}
const addrWord = (a) => { const w = new Uint8Array(32); w.set(addrBytes(a), 12); return w; };
export function b32(x) {
  const b = typeof x === "string" ? hexToBytes(x.replace(/^0x/i, "").toLowerCase()) : x;
  if (!(b instanceof Uint8Array) || b.length !== 32) throw new Error("expected 32 bytes");
  return b;
}
const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------- the vault secret as 24 words (same list and checksum as SANCTUM wallets) ----------
export const newVaultSecret = () => randomBytes(32);
export const secretToWords = (secret) => entropyToMnemonic(b32(secret), wordlist);
export function wordsToSecret(words) {
  const w = String(words).trim().toLowerCase().split(/\s+/).join(" ");
  if (w.split(" ").length !== 24) throw new Error("a vault secret is 24 words");
  if (!validateMnemonic(w, wordlist)) throw new Error("those 24 words do not form a valid vault secret");
  return mnemonicToEntropy(w, wordlist);
}

// ---------- keys ----------
export const vaultKey = (secret, { chainId, contract, number = 0 }) => H(TAG.vault, b32(secret), u256(chainId), addrBytes(contract), u256(number));
export const vaultSalt = (vk) => H(TAG.salt, b32(vk));

/** chain `c` from step `from` to step `to`, starting at value x */
function chain(seed, c, from, to, x) {
  const buf = new Uint8Array(64);
  buf.set(seed, 0);
  buf[30] = c;
  let v = x;
  for (let j = from; j < to; j++) { buf[31] = j; buf.set(v, 32); v = keccak_256(buf); }
  return v;
}

/** One-time key number `index` of a vault: secret chain starts, public seed and the hash the contract stores. */
export function oneTimeKey(vk, index) {
  const ks = H(TAG.key, b32(vk), u256(index));
  const seed = H(TAG.pub, ks);
  const sk = [], pk = [];
  for (let c = 0; c < CHAINS; c++) { sk.push(H(TAG.sk, ks, u256(c))); pk.push(chain(seed, c, 0, W - 1, sk[c])); }
  return { index: Number(index), seed, sk, keyHash: H(seed, ...pk) };
}

/** 64 message digits (high nibble first) and 3 checksum digits. */
export function digits(digest) {
  const m = b32(digest), d = new Array(CHAINS);
  let cs = 0;
  for (let i = 0; i < 32; i++) { d[2 * i] = m[i] >> 4; d[2 * i + 1] = m[i] & 15; }
  for (let i = 0; i < LEN1; i++) cs += W - 1 - d[i];
  d[64] = (cs >> 8) & 15; d[65] = (cs >> 4) & 15; d[66] = cs & 15;
  return d;
}

export function wotsSign(digest, key) {
  const d = digits(digest);
  return key.sk.map((s, c) => chain(key.seed, c, 0, d[c], s));
}

/** The key hash a signature signs `digest` with (QuantumVault.wotsKeyHash). */
export function wotsKeyHash(digest, seed, sig) {
  if (sig.length !== CHAINS) throw new Error(`a signature has ${CHAINS} parts`);
  const d = digits(digest), s = b32(seed);
  return H(s, ...sig.map((x, c) => chain(s, c, d[c], W - 1, b32(x))));
}
export const wotsVerify = (digest, seed, sig, keyHash) => eq(wotsKeyHash(digest, seed, sig), b32(keyHash));

// ---------- vault and withdrawal ----------
export const vaultIdOf = ({ chainId, contract, firstKeyHash, salt }) => H(u256(chainId), addrWord(contract), b32(firstKeyHash), b32(salt));

export const withdrawDigest = ({ chainId, contract, vaultId, nonce, token = ETH, amount, to = ZERO_ADDRESS, nextKeyHash }) =>
  H(WITHDRAW_TAG, u256(chainId), addrWord(contract), b32(vaultId), u256(nonce), addrWord(token), u256(amount), addrWord(to), b32(nextKeyHash));

/** Everything public about vault `number` of a secret on one deployment, plus its vault key (secret: keep in memory). */
export function deriveVault(secret, { chainId, contract, number = 0 }) {
  const vk = vaultKey(secret, { chainId, contract, number });
  const salt = vaultSalt(vk), firstKeyHash = oneTimeKey(vk, 0).keyHash;
  return { vk, chainId: Number(chainId), contract: String(contract), number: Number(number), salt: toHex(salt), firstKeyHash: toHex(firstKeyHash), vaultId: toHex(vaultIdOf({ chainId, contract, firstKeyHash, salt })) };
}

/**
 * Sign a withdrawal with key number `nonce` (the vault's nonce on chain) and name key nonce + 1 as the next one.
 * amount 0 only changes the key. Returns every field of the call plus its calldata.
 * One key signs ONE message: if it does not land, send this same result again, never a different one.
 */
export function signWithdrawal(vault, { nonce, token = ETH, amount = 0n, to = ZERO_ADDRESS, keyHash }) {
  const n = Number(nonce);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("bad key number");
  const value = BigInt(amount);
  if (value < 0n) throw new Error("bad amount");
  if (value > 0n && BigInt(toHex(addrBytes(to))) === 0n) throw new Error("no receiver");
  addrBytes(token);
  const key = oneTimeKey(vault.vk, n), next = oneTimeKey(vault.vk, n + 1);
  // the words must hold the key the contract expects, or the signature would only reveal chain values for nothing
  if (keyHash != null && !eq(key.keyHash, b32(keyHash))) throw new Error("these words do not hold this vault's current key");
  const fields = { vaultId: vault.vaultId, token: toHex(addrBytes(token)), amount: value, to: toHex(addrBytes(to)), nextKeyHash: toHex(next.keyHash), seed: toHex(key.seed) };
  const digest = withdrawDigest({ chainId: vault.chainId, contract: vault.contract, nonce: n, ...fields });
  const sig = wotsSign(digest, key).map(toHex);
  return { ...fields, nonce: n, digest: toHex(digest), sig, keyHash: toHex(key.keyHash), data: encode.withdraw({ ...fields, sig }) };
}

// ---------- calls (static ABI only: everything here is fixed size) ----------
export const SIGS = {
  withdraw: "withdraw(bytes32,address,uint256,address,bytes32,bytes32,bytes32[67])",
  open: "open(bytes32,bytes32)",
  deposit: "deposit(bytes32,address,uint256)",
  openAndDeposit: "openAndDeposit(bytes32,bytes32,address,uint256)",
  vaults: "vaults(bytes32)",
  balanceOf: "balanceOf(bytes32,address)",
  totalHeld: "totalHeld(address)",
  capOf: "capOf(address)",
  depositsPaused: "depositsPaused()",
  withdrawDigest: "withdrawDigest(bytes32,address,uint256,address,bytes32)",
  erc20Balance: "balanceOf(address)",
  allowance: "allowance(address,address)",
  approve: "approve(address,uint256)",
  decimals: "decimals()",
  symbol: "symbol()",
};
export const selector = (sig) => keccak(sig).slice(0, 4);
const call = (sig, ...words) => toHex(concatBytes(selector(sig), ...words));
export const encode = {
  withdraw: ({ vaultId, token, amount, to, nextKeyHash, seed, sig }) => {
    if (sig.length !== CHAINS) throw new Error(`a signature has ${CHAINS} parts`);
    return call(SIGS.withdraw, b32(vaultId), addrWord(token), u256(amount), addrWord(to), b32(nextKeyHash), b32(seed), ...sig.map(b32));
  },
  open: (firstKeyHash, salt) => call(SIGS.open, b32(firstKeyHash), b32(salt)),
  deposit: (vaultId, token, amount) => call(SIGS.deposit, b32(vaultId), addrWord(token), u256(amount)),
  openAndDeposit: (firstKeyHash, salt, token, amount) => call(SIGS.openAndDeposit, b32(firstKeyHash), b32(salt), addrWord(token), u256(amount)),
  vaults: (vaultId) => call(SIGS.vaults, b32(vaultId)),
  balanceOf: (vaultId, token) => call(SIGS.balanceOf, b32(vaultId), addrWord(token)),
  totalHeld: (token) => call(SIGS.totalHeld, addrWord(token)),
  capOf: (token) => call(SIGS.capOf, addrWord(token)),
  depositsPaused: () => call(SIGS.depositsPaused),
  withdrawDigest: (vaultId, token, amount, to, nextKeyHash) => call(SIGS.withdrawDigest, b32(vaultId), addrWord(token), u256(amount), addrWord(to), b32(nextKeyHash)),
  erc20Balance: (who) => call(SIGS.erc20Balance, addrWord(who)),
  allowance: (owner, spender) => call(SIGS.allowance, addrWord(owner), addrWord(spender)),
  approve: (spender, amount) => call(SIGS.approve, addrWord(spender), u256(amount)),
  decimals: () => call(SIGS.decimals),
  symbol: () => call(SIGS.symbol),
};

/** Words of an eth_call answer. */
export function words(hex) {
  const b = hexToBytes(String(hex).replace(/^0x/i, ""));
  const out = [];
  for (let i = 0; i + 32 <= b.length; i += 32) out.push(b.slice(i, i + 32));
  return out;
}
export const wordToBig = (w) => BigInt(toHex(w));
/** vaults(id) → { keyHash, nonce, exists } */
export function decodeVault(hex) {
  const [k, n, e] = words(hex);
  if (!e) throw new Error("short answer");
  return { keyHash: toHex(k), nonce: Number(wordToBig(n)), exists: wordToBig(e) === 1n };
}
/** symbol() answers a string, or bytes32 on some old tokens. */
export function decodeString(hex) {
  const b = hexToBytes(String(hex).replace(/^0x/i, ""));
  if (b.length === 32) return new TextDecoder().decode(b).replace(/\0+$/, "");
  if (b.length < 64) return "";
  const len = Number(wordToBig(b.slice(32, 64)));
  return new TextDecoder().decode(b.slice(64, 64 + Math.min(len, 64)));
}

export const EVENTS = {
  Opened: toHex(keccak("Opened(bytes32,bytes32,bytes32)")),
  Deposited: toHex(keccak("Deposited(bytes32,address,address,uint256)")),
  KeyUsed: toHex(keccak("KeyUsed(bytes32,uint64,bytes32)")),
  Withdrawn: toHex(keccak("Withdrawn(bytes32,uint64,address,address,uint256)")),
  WithdrawFailed: toHex(keccak("WithdrawFailed(bytes32,uint64,address,address,uint256)")),
};
/** What a withdraw receipt says: "paid", "failed" (key used, funds stayed) or "rotated" (amount 0). */
export function withdrawOutcome(receipt, contract) {
  const mine = (receipt?.logs || []).filter((l) => String(l.address).toLowerCase() === String(contract).toLowerCase());
  const has = (t) => mine.some((l) => l.topics?.[0] === t);
  if (has(EVENTS.Withdrawn)) return "paid";
  if (has(EVENTS.WithdrawFailed)) return "failed";
  if (has(EVENTS.KeyUsed)) return "rotated";
  return "none";
}
