// Release signatures with SLH-DSA-SHA2-128s (NIST FIPS 205): a hash-based signature, so a quantum computer that
// breaks elliptic curves still cannot forge one. A release is the exact file tree of one git commit: every tracked
// file's SHA-256 goes into a manifest, the manifest's SHA-256 and the commit id are signed.
// releases/ itself is left out of the manifest, so committing a signature does not change what it signs.
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export const ALGORITHM = "SLH-DSA-SHA2-128s (NIST FIPS 205)";
export const SEED_BYTES = 48;
export const EXCLUDED = (path) => path === "releases" || path.startsWith("releases/");

/** files: [{ path, bytes }] → manifest text, one "sha256  path" line per file, sorted by path (byte order). */
export function manifestOf(files) {
  const rows = files.filter((f) => !EXCLUDED(f.path)).map((f) => [f.path, bytesToHex(sha256(f.bytes))]);
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return rows.map(([p, h]) => `${h}  ${p}\n`).join("");
}

export const manifestHash = (manifest) => bytesToHex(sha256(utf8ToBytes(manifest)));

/** The exact bytes that get signed. */
export function releaseMessage(commit, mHash) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("commit must be a 40-character git id");
  if (!/^[0-9a-f]{64}$/.test(mHash)) throw new Error("manifest hash must be 64 hex characters");
  return utf8ToBytes(`SANCTUM release v1\ncommit ${commit}\nfiles ${mHash}\n`);
}

export function releaseKeys(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== SEED_BYTES) throw new Error(`seed must be ${SEED_BYTES} bytes`);
  const { publicKey, secretKey } = slh_dsa_sha2_128s.keygen(seed);
  return { publicKey, secretKey };
}

/** Signs one release. Returns the JSON record stored as releases/<commit>.json. */
export function signRelease({ commit, files, seed }) {
  const manifest = manifestOf(files);
  const mHash = manifestHash(manifest);
  const { publicKey, secretKey } = releaseKeys(seed);
  const signature = slh_dsa_sha2_128s.sign(releaseMessage(commit, mHash), secretKey);
  return {
    algorithm: ALGORITHM, commit, files: manifest.split("\n").filter(Boolean).length, manifestSha256: mHash,
    publicKey: bytesToHex(publicKey), signature: Buffer.from(signature).toString("base64"),
  };
}

const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Checks only the signature of a record (commit + manifest hash) against a public key, in Node or a browser.
 *  It does not look at the files: verifyRelease does that. Never throws. */
export function signatureValid(record, publicKey) {
  try {
    if (!record || record.algorithm !== ALGORITHM || record.publicKey !== publicKey) return false;
    return slh_dsa_sha2_128s.verify(b64(record.signature), releaseMessage(record.commit, record.manifestSha256), hexToBytes(publicKey));
  } catch {
    return false;
  }
}

/** Checks a record against the files of that commit and the published key. Never throws. */
export function verifyRelease(record, { files, publicKey }) {
  try {
    if (!record || record.algorithm !== ALGORITHM) return { ok: false, reason: "unknown algorithm" };
    if (publicKey && record.publicKey !== publicKey) return { ok: false, reason: "signed with a different key than the published one" };
    const manifest = manifestOf(files);
    const mHash = manifestHash(manifest);
    if (mHash !== record.manifestSha256) return { ok: false, reason: "the files differ from the signed release" };
    const sig = new Uint8Array(Buffer.from(record.signature, "base64"));
    const ok = slh_dsa_sha2_128s.verify(sig, releaseMessage(record.commit, mHash), hexToBytes(record.publicKey));
    return ok ? { ok: true, files: record.files, manifestSha256: mHash } : { ok: false, reason: "the signature does not match" };
  } catch (e) {
    return { ok: false, reason: String(e.message || e) };
  }
}
