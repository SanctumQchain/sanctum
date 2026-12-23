// How a model file is cut into pieces and fingerprinted. Shared by the converter (tools/ai), the chain (lib/chain.mjs),
// the node API and the browser, so all of them agree on what "the model on SANCTUM" is.
//   piece i     = bytes [i*PIECE_BYTES, (i+1)*PIECE_BYTES) of the model file (the last one may be shorter)
//   leaf i      = sha256("sanctum/piece" || u32le(i) || piece i)          (hex)
//   fingerprint = merkleRoot(leaves), the same tree the block header uses (lib/tx.mjs)
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { merkleRoot } from "../tx.mjs";

export const PIECE_BYTES = 65536;
const TAG = utf8ToBytes("sanctum/piece");

export function pieceCount(size) { return Math.ceil(size / PIECE_BYTES); }
export function pieceOf(file, i) { return file.subarray(i * PIECE_BYTES, Math.min(file.length, (i + 1) * PIECE_BYTES)); }
export function pieceLeaf(i, bytes) {
  const buf = new Uint8Array(TAG.length + 4 + bytes.length);
  buf.set(TAG, 0);
  new DataView(buf.buffer).setUint32(TAG.length, i, true);
  buf.set(bytes, TAG.length + 4);
  return bytesToHex(sha256(buf));
}
export const fingerprint = (leaves) => merkleRoot(leaves);

/** Leaves and fingerprint of a whole model file. */
export function manifestOf(file) {
  const n = pieceCount(file.length);
  const leaves = Array.from({ length: n }, (_, i) => pieceLeaf(i, pieceOf(file, i)));
  return { size: file.length, pieceBytes: PIECE_BYTES, pieces: n, leaves, root: fingerprint(leaves) };
}

// ---- Merkle proofs: a node checks a piece against the fingerprint alone, without the other pieces ----
const NODE = utf8ToBytes("sanctum/node");
const hexToBytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
function node(a, b) {
  const buf = new Uint8Array(NODE.length + 64);
  buf.set(NODE, 0); buf.set(a, NODE.length); buf.set(b, NODE.length + 32);
  return sha256(buf);
}
/** Depth of the tree over `count` leaves (number of hashes in every proof). */
export function proofDepth(count) { let d = 0; for (let n = count; n > 1; n = Math.ceil(n / 2)) d++; return d; }
/** Sibling hashes from leaf i up to the root, in the same tree as merkleRoot (an odd last node pairs with itself). */
export function proofOf(leaves, i) {
  let level = leaves.map(hexToBytes), j = i;
  const out = [];
  while (level.length > 1) {
    const sib = j % 2 ? level[j - 1] : (level[j + 1] || level[j]);
    out.push(bytesToHex(sib));
    const next = [];
    for (let k = 0; k < level.length; k += 2) next.push(node(level[k], level[k + 1] || level[k]));
    level = next; j = Math.floor(j / 2);
  }
  return out;
}
/** True when leaf i with this proof climbs to `root` in a tree of `count` leaves. */
export function verifyProof(i, leaf, proof, root, count) {
  if (!Number.isInteger(i) || i < 0 || i >= count || !Array.isArray(proof) || proof.length !== proofDepth(count)) return false;
  let h = hexToBytes(leaf), j = i, n = count;
  for (const s of proof) {
    if (typeof s !== "string" || !/^[0-9a-f]{64}$/.test(s)) return false;
    const sib = hexToBytes(s);
    // the last node of an odd level has no partner: its proof entry must be itself
    if (j % 2 === 0 && j === n - 1 && bytesToHex(sib) !== bytesToHex(h)) return false;
    h = j % 2 ? node(sib, h) : node(h, sib);
    j = Math.floor(j / 2); n = Math.ceil(n / 2);
  }
  return bytesToHex(h) === root;
}
