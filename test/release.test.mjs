import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { signRelease, verifyRelease, manifestOf, releaseKeys, signatureValid, SEED_BYTES } from "../lib/release.mjs";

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

test("release signature: signatureValid checks commit + manifest against the key, and refuses any change", () => {
  const rec = signRelease({ commit, files, seed });
  const pk = rec.publicKey;
  assert.equal(signatureValid(rec, pk), true);
  assert.equal(signatureValid({ ...rec, commit: "b".repeat(40) }, pk), false);
  assert.equal(signatureValid({ ...rec, manifestSha256: "0".repeat(64) }, pk), false);
  assert.equal(signatureValid(rec, "00".repeat(32)), false);
  assert.equal(signatureValid({ ...rec, signature: "AAAA" }, pk), false);
  assert.equal(signatureValid(null, pk), false);
});

test("release signature: every published release in releases/ is listed in INDEX.txt and signed by KEY.txt", () => {
  const dir = new URL("../releases/", import.meta.url);
  const key = /public key ([0-9a-f]{64})/.exec(readFileSync(new URL("KEY.txt", dir), "utf8"))[1];
  const signed = readdirSync(dir).filter((f) => /^[0-9a-f]{40}\.json$/.test(f)).map((f) => f.slice(0, 40)).sort();
  const idx = readFileSync(new URL("INDEX.txt", dir), "utf8").split("\n").filter(Boolean);
  assert.deepEqual([...idx].sort(), signed);
  for (const c of idx) assert.equal(signatureValid(JSON.parse(readFileSync(new URL(`${c}.json`, dir), "utf8")), key), true, c);
});
