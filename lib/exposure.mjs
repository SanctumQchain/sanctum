// What a public-chain account already shows, read live from public endpoints (Robinhood Chain and Ethereum).
//
// An account's address is a hash of its public key; the key itself goes on chain with the first transaction it
// sends, because every signature lets anyone rebuild it. That key is what Shor's algorithm needs. Everything the
// account ever did (amounts, counterparties, times) is public already, with or without a quantum computer.
//
// Runs in the browser: the page asks the endpoints directly, SANCTUM's node sees nothing. `fetchFn` is swappable
// so tests run offline.
import { Transaction, SigningKey, Signature, getAddress } from "ethers";

export const CHAINS = [
  { id: 4663, key: "robinhood", name: "Robinhood Chain", rpc: "https://robinhood-rpc.publicnode.com", explorer: "https://robinhoodchain.blockscout.com", coin: "ETH" },
  { id: 1, key: "ethereum", name: "Ethereum", rpc: "https://ethereum-rpc.publicnode.com", explorer: "https://eth.blockscout.com", coin: "ETH" },
];

export const isEvmAddress = (s) => /^0x[0-9a-fA-F]{40}$/.test(String(s ?? "").trim());
export const isTxHash = (s) => /^0x[0-9a-fA-F]{64}$/.test(String(s ?? "").trim());

async function rpc(chain, method, params, fetchFn = fetch) {
  const r = await fetchFn(chain.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  if (!r.ok) throw new Error(`${chain.name} did not answer (${r.status})`);
  const j = await r.json();
  if (j.error) throw new Error(`${chain.name}: ${j.error.message || "error"}`);
  return j.result;
}

/** One account on one chain: how many transactions it sent, its balance, and what kind of account it is. */
export async function readAccount(address, chain, fetchFn = fetch) {
  const a = getAddress(String(address).trim());
  const [nonce, bal, code] = await Promise.all([
    rpc(chain, "eth_getTransactionCount", [a, "latest"], fetchFn),
    rpc(chain, "eth_getBalance", [a, "latest"], fetchFn),
    rpc(chain, "eth_getCode", [a, "latest"], fetchFn),
  ]);
  const c = String(code || "0x").toLowerCase();
  // EIP-7702: an account that delegates to code still has, and still signs with, its own key
  const kind = c === "0x" ? "key" : c.startsWith("0xef0100") && c.length === 48 ? "delegated" : "contract";
  return { chain: chain.key, name: chain.name, address: a, sent: Number(BigInt(nonce)), balanceWei: BigInt(bal), kind, explorer: `${chain.explorer}/address/${a}` };
}

/** Read every chain; a chain that does not answer is reported, not guessed. */
export async function readExposure(address, fetchFn = fetch) {
  const rows = await Promise.all(CHAINS.map((c) => readAccount(address, c, fetchFn).catch((e) => ({ chain: c.key, name: c.name, error: e.message }))));
  return { address: getAddress(String(address).trim()), rows, ...summarize(rows) };
}

/** The verdict from the per-chain readings. */
export function summarize(rows) {
  const ok = rows.filter((r) => !r.error);
  const sent = ok.reduce((n, r) => n + r.sent, 0);
  const contract = ok.some((r) => r.kind === "contract");
  const keyExposed = !contract && sent > 0;
  const verdict = !ok.length ? "unknown" : contract ? "contract" : keyExposed ? "exposed" : "hidden";
  return { sent, keyExposed, verdict, complete: ok.length === rows.length };
}

const fmtEth = (wei) => {
  const s = (Number(wei) / 1e18);
  return s === 0 ? "0" : s < 0.0001 ? "< 0.0001" : s.toLocaleString("en-US", { maximumFractionDigits: 4 });
};
export { fmtEth };

/** Find a transaction by hash on any of the chains. */
export async function findTx(hash, fetchFn = fetch) {
  const h = String(hash).trim();
  for (const c of CHAINS) {
    const tx = await rpc(c, "eth_getTransactionByHash", [h], fetchFn).catch(() => null);
    if (tx) return { chain: c, tx };
  }
  return null;
}

/** Rebuild the sender's public key from a transaction as an RPC returns it. Checks the key hashes to the sender. */
export function publicKeyFromTx(t) {
  if (t.r == null || t.s == null || BigInt(t.r) === 0n) throw new Error("This transaction carries no user signature (a system or bridge transaction). Try one the account sent itself.");
  const type = Number(t.type ?? 0);
  if (![0, 1, 2, 3, 4].includes(type)) throw new Error("This kind of transaction is not signed by a user key. Try one the account sent itself.");
  const sig = type === 0 ? Signature.from({ r: t.r, s: t.s, v: BigInt(t.v) }) : Signature.from({ r: t.r, s: t.s, yParity: Number(BigInt(t.yParity ?? t.v)) });
  const like = {
    type, nonce: Number(BigInt(t.nonce)), gasLimit: BigInt(t.gas), to: t.to || null, value: BigInt(t.value), data: t.input || "0x", signature: sig,
  };
  if (type === 0) {
    like.gasPrice = BigInt(t.gasPrice);
    const v = BigInt(t.v);
    if (v !== 27n && v !== 28n) like.chainId = t.chainId != null ? BigInt(t.chainId) : (v - 35n) / 2n;
  } else {
    like.chainId = BigInt(t.chainId);
    like.accessList = t.accessList || [];
    if (type === 1) like.gasPrice = BigInt(t.gasPrice);
    else { like.maxFeePerGas = BigInt(t.maxFeePerGas); like.maxPriorityFeePerGas = BigInt(t.maxPriorityFeePerGas); }
    if (type === 3) { like.maxFeePerBlobGas = BigInt(t.maxFeePerBlobGas); like.blobVersionedHashes = t.blobVersionedHashes || []; }
    if (type === 4) like.authorizationList = (t.authorizationList || []).map((a) => ({ chainId: BigInt(a.chainId), address: a.address, nonce: BigInt(a.nonce), signature: Signature.from({ r: a.r, s: a.s, yParity: Number(BigInt(a.yParity ?? a.v)) }) }));
  }
  const tx = Transaction.from(like);
  const t0 = typeof performance !== "undefined" ? performance.now() : 0;
  const pub = SigningKey.recoverPublicKey(tx.unsignedHash, sig);
  const ms = typeof performance !== "undefined" ? performance.now() - t0 : 0;
  const from = getAddress(tx.from);
  if (t.from && from !== getAddress(t.from)) throw new Error("The key rebuilt from this transaction does not match its sender, so nothing is shown.");
  return { from, publicKey: SigningKey.computePublicKey(pub, true), uncompressed: pub, unsignedHash: tx.unsignedHash, ms };
}
