// Print the quantum (sancq1) address of a node wallet seed file. With --create, a missing file is made first (32 random
// bytes, chmod 600). Used on the server at launch for the miner wallet; the seed never leaves that machine.
//   node tools/seed-address.mjs /srv/sanctum/secrets/miner.seed [--create]
import { existsSync, readFileSync } from "node:fs";
import { keysFromSeed, hexToBytes } from "../lib/crypto.mjs";
import { loadSeed } from "../server/wallet.mjs";

const [file, ...rest] = process.argv.slice(2);
if (!file) { console.error("usage: node tools/seed-address.mjs <seed file> [--create]"); process.exit(2); }
if (!existsSync(file) && !rest.includes("--create")) { console.error(`no ${file} (pass --create to make it)`); process.exit(1); }
const seed = existsSync(file) ? hexToBytes(readFileSync(file, "utf8").trim()) : loadSeed(file);
console.log(keysFromSeed(seed).quantum);
