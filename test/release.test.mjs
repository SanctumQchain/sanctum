import { test } from "node:test";
import assert from "node:assert/strict";
import { signRelease, verifyRelease, manifestOf, releaseKeys, SEED_BYTES } from "../lib/release.mjs";

const enc = (s) => new TextEncoder().encode(s);
const files = [
  { path: "lib/chain.mjs", bytes: enc("export const x = 1;\n") },
  { path: "README.md", bytes: enc("# SANCTUM\n") },
  { path: "releases/old.json", bytes: enc("{}") },
];
const seed = new Uint8Array(SEED_BYTES).map((_, i) => i);
const commit = "a".repeat(40);

test("release signature: SLH-DSA signs the file tree and checks back; releases/ is not part of it", () => {
  const rec = signRelease({ commit, files, seed });
  const pk = Buffer.from(releaseKeys(seed).publicKey).toString("hex");
  assert.equal(rec.files, 2);
  assert.equal(rec.publicKey, pk);
  assert.equal(Buffer.from(rec.signature, "base64").length, 7856);
  assert.ok(!manifestOf(files).includes("releases/"));
  assert.deepEqual(verifyRelease(rec, { files, publicKey: pk }).ok, true);
  // adding a signature file later changes nothing
  assert.equal(verifyRelease(rec, { files: [...files, { path: "releases/new.json", bytes: enc("x") }], publicKey: pk }).ok, true);
});

test("release signature: a changed file, a changed commit or another key is refused", () => {
  const rec = signRelease({ commit, files, seed });
  const pk = rec.publicKey;
  const changed = files.map((f) => (f.path === "README.md" ? { ...f, bytes: enc("# SANCTUM!\n") } : f));
  assert.equal(verifyRelease(rec, { files: changed, publicKey: pk }).reason, "the files differ from the signed release");
  assert.equal(verifyRelease({ ...rec, commit: "b".repeat(40) }, { files, publicKey: pk }).reason, "the signature does not match");
  const other = Buffer.from(releaseKeys(new Uint8Array(SEED_BYTES).fill(7)).publicKey).toString("hex");
  assert.equal(verifyRelease(rec, { files, publicKey: other }).reason, "signed with a different key than the published one");
  assert.equal(verifyRelease({ ...rec, publicKey: other }, { files, publicKey: other }).reason, "the signature does not match");
});
