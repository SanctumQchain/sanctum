#!/usr/bin/env node
// Sign or check a SANCTUM release with SLH-DSA (FIPS 205). The files come straight from git's object store, so
// what is checked is the committed tree, not whatever sits in the working folder.
//   node tools/release.mjs sign [commit]     sign (default HEAD), write releases/<commit>.json
//   node tools/release.mjs verify [commit]   check releases/<commit>.json against that commit and releases/KEY.txt
//   node tools/release.mjs verify --all      check every signed release (releases/INDEX.txt lists them oldest first)
// The signing seed lives in ~/.config/sanctum/release-slhdsa.seed (made on first use, chmod 600) and is never printed.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, chmodSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { signRelease, verifyRelease, releaseKeys, EXCLUDED, ALGORITHM, SEED_BYTES } from "../lib/release.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "releases");
const KEY_TXT = join(DIR, "KEY.txt");
const INDEX_TXT = join(DIR, "INDEX.txt");
const SEED_FILE = process.env.RELEASE_SEED_FILE || join(homedir(), ".config/sanctum/release-slhdsa.seed");
const git = (...a) => execFileSync("git", a, { cwd: ROOT, maxBuffer: 1 << 30 });

function filesAt(commit) {
  const rows = git("ls-tree", "-r", "-z", commit).toString("utf8").split("\0").filter(Boolean);
  const files = [];
  for (const row of rows) {
    const [meta, path] = row.split("\t");
    const [, type, sha] = meta.split(" ");
    if (type !== "blob" || EXCLUDED(path)) continue;
    files.push({ path, bytes: new Uint8Array(git("cat-file", "blob", sha)) });
  }
  return files;
}
const resolveCommit = (c) => git("rev-parse", "--verify", `${c || "HEAD"}^{commit}`).toString().trim();
const publishedKey = () => (existsSync(KEY_TXT) ? (readFileSync(KEY_TXT, "utf8").match(/\b[0-9a-f]{64}\b/) || [])[0] : null);

function seed() {
  if (!existsSync(SEED_FILE)) {
    mkdirSync(dirname(SEED_FILE), { recursive: true });
    writeFileSync(SEED_FILE, randomBytes(SEED_BYTES).toString("hex") + "\n", { mode: 0o600 });
    chmodSync(SEED_FILE, 0o600);
    console.log(`new release key made in ${SEED_FILE}`);
  }
  const s = Buffer.from(readFileSync(SEED_FILE, "utf8").trim(), "hex");
  if (s.length !== SEED_BYTES) throw new Error(`${SEED_FILE} is not a ${SEED_BYTES}-byte hex seed`);
  return new Uint8Array(s);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === "sign") {
  const commit = resolveCommit(arg);
  const s = seed();
  const pk = Buffer.from(releaseKeys(s).publicKey).toString("hex");
  const pub = publishedKey();
  if (pub && pub !== pk) { console.error("the key in releases/KEY.txt is not the key in the seed file: refusing to sign"); process.exit(1); }
  mkdirSync(DIR, { recursive: true });
  if (!pub) writeFileSync(KEY_TXT, `SANCTUM release key\nalgorithm ${ALGORITHM}\npublic key ${pk}\n`);
  const t0 = Date.now();
  const rec = signRelease({ commit, files: filesAt(commit), seed: s });
  writeFileSync(join(DIR, `${commit}.json`), JSON.stringify(rec, null, 2) + "\n");
  // INDEX.txt lists signed commits oldest first, so the site can show the newest ones (the server has no git history)
  const idx = existsSync(INDEX_TXT) ? readFileSync(INDEX_TXT, "utf8").split("\n").filter(Boolean) : [];
  if (!idx.includes(commit)) writeFileSync(INDEX_TXT, [...idx, commit].join("\n") + "\n");
  const check = verifyRelease(rec, { files: filesAt(commit), publicKey: pk });
  console.log(`signed ${commit.slice(0, 12)} · ${rec.files} files · manifest ${rec.manifestSha256.slice(0, 16)}… · ` +
    `${Buffer.from(rec.signature, "base64").length} byte signature in ${((Date.now() - t0) / 1000).toFixed(1)} s · check ${check.ok ? "ok" : "FAILED " + check.reason}`);
  process.exit(check.ok ? 0 : 1);
} else if (cmd === "verify") {
  const pub = publishedKey();
  if (!pub) { console.error("no releases/KEY.txt"); process.exit(1); }
  const commits = arg === "--all" ? readdirSync(DIR).filter((f) => /^[0-9a-f]{40}\.json$/.test(f)).map((f) => f.slice(0, 40)) : [resolveCommit(arg)];
  let bad = 0;
  for (const commit of commits) {
    const f = join(DIR, `${commit}.json`);
    if (!existsSync(f)) { console.log(`${commit.slice(0, 12)} not signed`); bad++; continue; }
    const r = verifyRelease(JSON.parse(readFileSync(f, "utf8")), { files: filesAt(commit), publicKey: pub });
    console.log(`${commit.slice(0, 12)} ${r.ok ? `valid · ${r.files} files · ${ALGORITHM}` : "INVALID · " + r.reason}`);
    if (!r.ok) bad++;
  }
  process.exit(bad ? 1 : 0);
} else {
  console.log("usage: node tools/release.mjs sign [commit] | verify [commit|--all]");
  process.exit(2);
}
