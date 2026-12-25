// Model pieces in blocks: a block may carry pieces of the network's AI model, each checked against the fingerprint the
// network fixes (PARAMS.model). This file runs on its own small model of three pieces (an odd count, a short last one).
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PARAMS, NETWORKS, MODEL_STORIES15M, MODEL_STORIES110M, MODELS } from "../lib/params.mjs";
import { Chain, PIECES_PER_BLOCK_BYTES } from "../lib/chain.mjs";
import { merkleRoot, txId, parseTx, blockId } from "../lib/tx.mjs";
import { keysFromSeed } from "../lib/crypto.mjs";
import { PIECE_BYTES, manifestOf, pieceOf, pieceLeaf, proofOf } from "../lib/ai/pieces.mjs";
import { createApi } from "../server/api.mjs";
import { startSync } from "../server/sync.mjs";
import { powHash } from "../server/pow.mjs";

// block 1 of a testnet chain, sealed (real Argon2id work) by the node code from before model pieces existed
const OLD_BLOCK_1 = {"header":{"v":1,"height":1,"prev":"f1bd6257576ef1b03d12342a1ca047779a91405ae1c17e7b77634480857a6765","time":1798009499,"root":"b7daf695e00b58e3a22b307c7c805e28547d58158d475d0996100760ad8234bd","diff":"6000","nonce":970522400950},"txs":[{"v":1,"cb":1,"in":[],"out":[{"P":"da635e2c1e928f1452de8118c4f56572eddcb47bfa2bebe6979d18ebbb87de73","C":"8836ae7a58b311943c5673e20024429a64418f5634788d1096ffc5e7ccea813d","vt":44,"kem":"6ac9ce0b5e287ee14b469a985ebfc95e7265d41415cd3b5e64da0d32c1fb11091a488174198057b55b8ffa800d442e4cc0ecef27fee6e2238583f88b64214a97c8eb1cfef40db9da02a82327c1c5f88ac06dd62786a8bcd9b6bd7c1cc8c8cdef76ea3a258e887730cdc28a00e46a44a762ceeb693dbbcf25da88307aa4a90967a28cca20b849a34e9dafd93dfd866612459675831bf8141dc40ed09479026639b464a9a429a1140516eeca1c3ff8c33b7880f2a3b0e5a9fe0e27e47c9bfbb898ee951858e0b21c2aa55dfbc57493b68656add636499ec5c34ccd7c2d9c9fe3ba8a6afa531f794d1b2f3616d4449bd10620dfe891b34feee52e932192307e990d0a07a320a61fdf0580d96631c9a05f498ca74712d78dd9c1cc1f22911e7f93aaf76e13506bfb4477874032140d4dd2861b59762621c6ee4979e3149fe49805ac14846c7a376ec0d686d0b3e59a4cdad4dfb1e12484c1d8d684ba494280096bd10d5c39ab66761b00fb22a382695e20fb865e01c6632c1ab28337bd7605f05274ea37faa07e8d975c2ce8e72c93f0a169016358576f03410e32d690c2f756396fc505e3373426b49ea4b14f8fe26bb2d6155a400f62046cea6591c2f407355ce9942e9831b914c14d5c8f221843521551cd2fcde95258f56b1ad606d17f0a5f4eda491b53113ea84291c767836612919a9e33dcc9bc01d08c2106cf900b530ee5691256cc285b54a28713f41bcf4376899ed2a716bd26c8c6c1f0ec284b5ea591be9d19ce3e304323ff445a066a10cc9cb966cf7df7b0a6625b565296c77effa2d6f7aa367083ced88bc005fcd7bd96bf3e8ce6506159cd09eb0aebb4b79b7d58d588540e2800f3ef5b11a14163c24f0a31da2028dabfb87cc7505785cdc52fb4b61f9e60bb44cf52d39a317d6d2f9e1eee9da5175845a738fc67f70e7f7c699e342a584e227c2eaead980d8eb8f8017eae21d4a51630df45cfb39a48a673f4ed856c0b32d97a393891298a500eaaf51f2988ff9e0f6c629349318b4a22fccef6c750a3f03c9b26663bda532e93baf4680a2694c9bb2000299394cc8d925db2f91877e92508973e92b753c08e70a62503b2e91285d92e5110b86f4cf83423ed310cd15de7621c34a422fc5132d0d4fbd63d0e3761ea2aeb5d3293db55798f23fc6318033827b97e01a5b92146eaba609636f47b489bc1f5bf400b5b2583043211f8c6d7d0d1ee338a2e142313832341cc75984e62817614c86da85a78011004cd6fc266cb10c39638619a839917e50460a4609375adaf21f3d8e27f6aa6f2107b32d2449759a3eea2039a0db9d888127d3ecd8cb808934250a58d2091f99518f0e1d6134ee850a9788d3a616533b9e7d79e286805c8bcfbc3aa29e46c857667db0409fa6e052305fb13d8a1948e82a725ff272fa3506bcd6e9b235eebe03ad68d0d97d6fa8b8b270eaf038ffa7532ac9a97dc2cda14b8b961d6d3291022a48e0cf5f7cb65af23e9c2c7f75f9614ddfe0d57bab076f92de010d119caa101622c53","amount":"3200000000"}],"fee":"0"}]};
const OLD_GENESIS_ID = "f1bd6257576ef1b03d12342a1ca047779a91405ae1c17e7b77634480857a6765";
const OLD_BLOCK_1_ID = "bc953098f21e846d3ddb30fa8ef5af26013022ec671a51bbb33601a9bb38a2a3";
const NETWORK_MODEL = PARAMS.model; // the testnet's, before this file swaps in its own
const NETWORK_MODELS = PARAMS.models;

test("the networks' model is fixed in the code and is exactly models/stories15m.sanm", { skip: !existsSync(new URL("../models/stories15m.sanm", import.meta.url)) && "no model file" }, () => {
  assert.equal(PARAMS.profile, "testnet");
  assert.equal(NETWORK_MODEL, MODEL_STORIES15M);
  assert.equal(NETWORKS.beta.model, MODEL_STORIES15M);
  const man = manifestOf(readFileSync(new URL("../models/stories15m.sanm", import.meta.url)));
  assert.deepEqual({ root: man.root, size: man.size, pieces: man.pieces }, { root: MODEL_STORIES15M.root, size: MODEL_STORIES15M.size, pieces: MODEL_STORIES15M.pieces });
  assert.deepEqual(NETWORK_MODELS, [MODEL_STORIES15M, MODEL_STORIES110M]);
  assert.equal(NETWORKS.beta.models, MODELS);
  // and a node fills a block with about 3 MB of it: 45 pieces with their proofs
  assert.equal(Math.floor(PIECES_PER_BLOCK_BYTES / (PIECE_BYTES + 32 * 9 + 4)), 45);
});

// ---- the test model: 2 full pieces and a short third one ----
const LAST = 1234;
const file = new Uint8Array(2 * PIECE_BYTES + LAST).map((_, k) => (k * 31 + 7 + (k >> 9)) & 255);
const M = manifestOf(file);
const MODEL = { name: "test model", root: M.root, size: M.size, pieces: M.pieces };
PARAMS.model = MODEL; // the rest of this file runs on its own model, in place of the network's
PARAMS.models = [MODEL];

const root = mkdtempSync(join(tmpdir(), "sanctum-model-"));
test.after(() => rmSync(root, { recursive: true, force: true }));
const open = (name, pow = () => new Uint8Array(32)) => new Chain({ dataDir: join(root, name), pow, log: () => {} });
const miner = keysFromSeed(new Uint8Array(32).fill(21)).quantum;
let clock = Math.floor(Date.now() / 1000) - 3000;

const b64 = (u8) => Buffer.from(u8).toString("base64");
const entry = (i, over = {}) => ({ i, b: b64(pieceOf(file, i)), p: proofOf(M.leaves, i), ...over });
/** A block on `chain` carrying `data`, its root committed over those entries as given (so only the piece checks can refuse it). */
function blockWith(chain, data) {
  const tpl = chain.buildTemplate(miner, { time: ++clock });
  const ids = tpl.txs.map((j) => txId(parseTx(j)));
  const leaves = Array.isArray(data) ? data.map((d) => pieceLeaf(d.i, Buffer.from(String(d.b), "base64"))) : [];
  return { header: { ...tpl.header, root: merkleRoot([...ids, ...leaves]) }, txs: tpl.txs, data };
}
const mine = (chain, n = 1) => { for (let k = 0; k < n; k++) { const t = chain.buildTemplate(miner, { time: ++clock }); chain.addBlock(t, { skipPow: true }); } };
const stored = (chain) => chain.modelStats().stored;

test("a block without data hashes exactly as before: genesis and a block sealed by the old code keep their ids", () => {
  const chain = open("old", powHash);
  assert.equal(chain.blockAt(0).id, OLD_GENESIS_ID);
  assert.equal(merkleRoot(OLD_BLOCK_1.txs.map((j) => txId(parseTx(j)))), OLD_BLOCK_1.header.root);
  const r = chain.addBlock(structuredClone(OLD_BLOCK_1)); // real proof of work, no skipPow
  assert.equal(r.id, OLD_BLOCK_1_ID);
  assert.equal(blockId(OLD_BLOCK_1.header), OLD_BLOCK_1_ID);
  // stored and served byte for byte as before: no data field, no pieces
  const row = chain.blockAt(1);
  assert.equal(row.json, JSON.stringify(OLD_BLOCK_1));
  assert.deepEqual(chain.blockAt(1, { full: true }).block, OLD_BLOCK_1);
  assert.equal(chain.piecesInBlock(1), null);
  assert.equal(stored(chain), 0);
  // and a template without a model file is a plain block
  const tpl = chain.buildTemplate(miner);
  assert.deepEqual(Object.keys(tpl), ["header", "txs"]);
  assert.equal(tpl.header.root, merkleRoot(tpl.txs.map((j) => txId(parseTx(j)))));
  chain.db.close();
});

const A = open("a");
mine(A, 2);

test("a block carrying pieces is accepted, committed in its root, and stored compactly", () => {
  const b = blockWith(A, [entry(2)]); // the short last piece
  const { height } = A.addBlock(b, { skipPow: true });
  assert.equal(stored(A), 1);
  assert.deepEqual(Buffer.from(A.pieceAt(2).data), Buffer.from(pieceOf(file, 2)));
  assert.equal(A.pieceAt(2).height, height);
  const row = A.blockAt(height);
  assert.deepEqual(row.block.data, [{ i: 2, p: proofOf(M.leaves, 2) }]); // no bytes in the block JSON
  assert.ok(!row.json.includes(entry(2).b.slice(0, 64)));
  assert.deepEqual(A.blockAt(height, { full: true }).block.data, [entry(2)]);
  assert.deepEqual(A.blockById(row.id, { full: true }).block.data, [entry(2)]);
  assert.deepEqual(A.piecesInBlock(height), { from: 2, to: 2, count: 1, bytes: LAST });
  // the piece counts toward the block size: its bytes, 32 per proof hash, 4 for its index
  assert.equal(row.size, A.blockAt(height - 1).size + LAST + 32 * 2 + 4);
  assert.deepEqual(A.stats().model, { stored: 1, pieces: 3 });
});

test("pieces that do not match the model, or break the block rules, are refused", () => {
  const tip = A.tip(), before = stored(A);
  const refuse = (data, re, edit) => {
    const b = blockWith(A, data);
    if (edit) edit(b);
    assert.throws(() => A.addBlock(b, { skipPow: true }), re);
    clock--; // the refused block's timestamp may be used again
  };
  const flipped = Buffer.from(pieceOf(file, 0)); flipped[100] ^= 1;
  refuse([entry(0, { b: b64(flipped) })], /piece 0 does not match the model fingerprint/); // wrong bytes
  refuse([entry(0, { p: proofOf(M.leaves, 1) })], /piece 0 does not match the model fingerprint/); // a proof for another piece
  refuse([entry(0, { p: proofOf(M.leaves, 0).slice(1) })], /piece 0 does not match/); // a proof of the wrong depth
  refuse([entry(0, { p: [...proofOf(M.leaves, 0).slice(0, -1), "zz".repeat(32)] })], /piece 0 does not match/);
  refuse([entry(0, { p: "00" })], /proof must be an array/);
  refuse([{ ...entry(0), i: 3 }], /piece 3 is out of range/);
  refuse([{ ...entry(0), i: -1 }], /out of range/);
  refuse([{ ...entry(0), i: 0.5 }], /out of range/);
  refuse([entry(0), entry(0)], /piece 0 appears twice/);
  refuse([entry(2)], /piece 2 is already on chain/);
  refuse([entry(1), entry(2)], /piece 2 is already on chain/);
  // the last piece must be exactly size - 2 * PIECE_BYTES; the others exactly PIECE_BYTES
  refuse([entry(2, { b: b64(new Uint8Array(LAST - 1)) })], /piece 2 must be 1234 bytes, not 1233/);
  refuse([entry(2, { b: b64(new Uint8Array(PIECE_BYTES)) })], /piece 2 must be 1234 bytes, not 65536/);
  refuse([entry(1, { b: b64(pieceOf(file, 1).subarray(0, PIECE_BYTES - 1)) })], /piece 1 must be 65536 bytes/);
  // one encoding only
  refuse([entry(0, { b: entry(0).b.replace(/=+$/, "") + "\n" })], /canonical base64/);
  refuse([entry(0, { b: entry(0).b.slice(0, 40) + " " + entry(0).b.slice(40) })], /canonical base64/);
  refuse([entry(0, { b: entry(0).b.replace(/=+$/, "") })], /canonical base64/);
  const ABC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", e0 = entry(0).b, k = e0.length - 3;
  const loose = e0.slice(0, k) + ABC[ABC.indexOf(e0[k]) ^ 1] + "=="; // same bytes once decoded, unused bits set
  assert.deepEqual(Buffer.from(loose, "base64"), Buffer.from(e0, "base64"));
  refuse([entry(0, { b: loose })], /canonical base64/);
  refuse([entry(0, { b: 12 })], /canonical base64/);
  refuse([{ i: 0, b: entry(0).b }], /a model piece is \{ i, b, p \}/);
  refuse([{ ...entry(0), x: 1 }], /a model piece is \{ i, b, p \}/);
  refuse({ 0: entry(0) }, /block data must be an array/);
  refuse("pieces", /block data must be an array/);
  // pieces swapped, dropped or added after the header was sealed: the root no longer matches
  refuse([entry(0)], /merkle root mismatch/, (b) => { b.data = [entry(1)]; });
  refuse([entry(0)], /merkle root mismatch/, (b) => { delete b.data; });
  refuse([entry(0)], /merkle root mismatch/, (b) => { b.data = [entry(0), entry(1)]; });
  refuse([], /merkle root mismatch/, (b) => { b.data = [entry(0)]; });
  // pieces count toward the block size
  const max = PARAMS.maxBlockBytes;
  PARAMS.maxBlockBytes = 100_000;
  try { refuse([entry(0), entry(1)], /block too large/); } finally { PARAMS.maxBlockBytes = max; }
  // a network without a model takes no pieces at all
  delete PARAMS.model; delete PARAMS.models;
  try { refuse([entry(0)], /this network carries no model pieces/); } finally { PARAMS.model = MODEL; PARAMS.models = [MODEL]; }
  assert.equal(A.tip().id, tip.id);
  assert.equal(stored(A), before);
  // an empty list is the same block as no list
  const { height } = A.addBlock(blockWith(A, []), { skipPow: true });
  assert.equal(A.blockAt(height).block.data, undefined);
});

test("a rollback takes the pieces of the removed blocks away, and they can be carried again", () => {
  const h = A.tip().height;
  const { height } = A.addBlock(blockWith(A, [entry(1), entry(0)]), { skipPow: true });
  assert.equal(stored(A), 3);
  mine(A);
  A.rollbackTo(h);
  assert.equal(stored(A), 1);
  assert.equal(A.pieceAt(0), null);
  assert.equal(A.pieceAt(1), null);
  assert.equal(A.piecesInBlock(height), null);
  A.addBlock(blockWith(A, [entry(0), entry(1)]), { skipPow: true });
  assert.equal(stored(A), 3);
  const { models, ...top } = A.modelStats();
  assert.deepEqual(top, { stored: 3, firstHeight: A.pieceAt(2).height, lastHeight: A.tip().height });
  assert.deepEqual(models, [{ name: MODEL.name, root: M.root, size: M.size, pieces: 3, base: 0, ...top }]);
});

const B = open("b");
let noPieces; // the last height of B without pieces

test("a node with the model file fills its blocks with the lowest missing pieces, and stops when all are on chain", () => {
  const wrong = Uint8Array.from(file); wrong[5] ^= 1;
  assert.equal(B.useModelFile(wrong).ok, false);
  assert.equal(B.buildTemplate(miner).data, undefined);
  assert.equal(B.useModelFile(file.subarray(0, file.length - 1)).ok, false);
  assert.deepEqual(B.useModelFile(file), { ok: true, root: M.root, name: MODEL.name, index: 0, stored: 0, pieces: 3, firstHeight: null, lastHeight: null });
  mine(B, 1);
  noPieces = B.tip().height - 1;
  // that block took all three: a 3 MB allowance holds them easily
  assert.equal(stored(B), 3);
  assert.deepEqual(B.blockAt(B.tip().height).block.data.map((d) => d.i), [0, 1, 2]);
  assert.equal(B.buildTemplate(miner).data, undefined); // nothing left to carry
  // with piece 1 already on chain, the next template takes 0 and 2
  B.rollbackTo(noPieces);
  B.addBlock(blockWith(B, [entry(1)]), { skipPow: true });
  const t1 = B.buildTemplate(miner, { time: ++clock }), t2 = B.buildTemplate(miner, { time: clock });
  assert.deepEqual(t1.data.map((d) => d.i), [0, 2]);
  assert.equal(t1.data[0], t2.data[0]); // the same entry, not a copy per template (remote miners' jobs keep templates)
  assert.deepEqual(t1.data, [entry(0), entry(2)]);
  assert.equal(t1.header.root, merkleRoot([...t1.txs.map((j) => txId(parseTx(j))), M.leaves[0], M.leaves[2]]));
  B.addBlock(t1, { skipPow: true });
  assert.equal(stored(B), 3);
  // a block holds pieces only up to its size allowance: two pieces of this model per block here
  B.rollbackTo(noPieces);
  const max = PARAMS.maxBlockBytes;
  PARAMS.maxBlockBytes = 152_000; // room for two full pieces (131,208 bytes with proofs), not the third
  try {
    const a = B.buildTemplate(miner, { time: ++clock });
    assert.deepEqual(a.data.map((d) => d.i), [0, 1]);
    B.addBlock(a, { skipPow: true });
    const b = B.buildTemplate(miner, { time: ++clock });
    assert.deepEqual(b.data.map((d) => d.i), [2]);
    B.addBlock(b, { skipPow: true });
    assert.equal(B.buildTemplate(miner, { time: ++clock }).data, undefined);
  } finally { PARAMS.maxBlockBytes = max; }
  assert.equal(stored(B), 3);
  assert.ok(PIECES_PER_BLOCK_BYTES <= PARAMS.maxBlockBytes - 20_000);
  mine(B, 2);
});

test("a restart keeps the pieces", () => {
  const tip = B.tip(), full = B.blockAt(noPieces + 1, { full: true }).block;
  B.db.close();
  const again = open("b");
  assert.equal(again.tip().id, tip.id);
  assert.equal(stored(again), 3);
  for (let i = 0; i < 3; i++) assert.deepEqual(Buffer.from(again.pieceAt(i).data), Buffer.from(pieceOf(file, i)));
  assert.deepEqual(again.blockAt(noPieces + 1, { full: true }).block, full);
  again.db.close();
});

test("API: the model, its pieces as raw bytes, block summaries, status, full blocks for sync, small mining jobs", async (t) => {
  const node = open("b");
  node.useModelFile(file);
  const api = createApi({ chain: node, log: () => {} });
  const server = createServer((req, res) => api(req, res, new URL(req.url, "http://x")));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, headers: r.headers, body: await r.json() }; };

  const m = await get("/api/model");
  assert.equal(m.status, 200);
  assert.deepEqual(m.body, { network: PARAMS.network, name: "test model", root: M.root, size: M.size, pieceBytes: PIECE_BYTES, pieces: 3, stored: 3,
    firstHeight: noPieces + 1, lastHeight: noPieces + 2,
    models: [{ name: "test model", root: M.root, size: M.size, pieces: 3, base: 0, stored: 3, firstHeight: noPieces + 1, lastHeight: noPieces + 2 }] });

  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${base}/api/model/piece/${i}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "application/octet-stream");
    assert.equal(r.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(r.headers.get("access-control-allow-origin"), "*");
    assert.equal(r.headers.get("x-piece-leaf"), M.leaves[i]);
    assert.equal(r.headers.get("x-piece-height"), String(node.pieceAt(i).height));
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), Buffer.from(pieceOf(file, i)));
  }
  for (const bad of ["3", "abc", "-1", "1.0", ""]) {
    const r = await get(`/api/model/piece/${bad}`);
    assert.equal(r.status, 404, bad);
    assert.match(r.body.error, /not on chain/);
  }

  // the explorer's block: which pieces, never their bytes
  const withPieces = await get(`/api/block/${noPieces + 1}`);
  assert.deepEqual(withPieces.body.pieces, { from: 0, to: 1, count: 2, bytes: 2 * PIECE_BYTES });
  assert.ok(JSON.stringify(withPieces.body).length < 20_000);
  assert.equal((await get(`/api/block/${noPieces}`)).body.pieces, undefined);
  assert.deepEqual((await get("/api/status")).body.model, { stored: 3, pieces: 3 });

  // sync: complete blocks, which another node checks piece by piece
  const sync = await get("/api/sync/blocks?from=1&limit=50");
  const carried = sync.body.blocks.find((b) => b.header.height === noPieces + 1);
  assert.deepEqual(carried.data, [entry(0), entry(1)]);
  const copy = open("copy");
  for (const b of sync.body.blocks) copy.addBlock(b);
  assert.equal(copy.tip().id, node.tip().id);
  assert.equal(stored(copy), 3);
  copy.db.close();

  // a remote miner's job is the header blob only; the node keeps the pieces and puts them in the block it seals
  node.rollbackTo(noPieces);
  const job = await get(`/api/mining/job?address=${encodeURIComponent(miner)}`);
  assert.equal(job.status, 200);
  assert.ok(JSON.stringify(job.body).length < 1500, "a job carries no piece bytes");
  assert.equal(job.body.blob.length, 2 * 98); // the 98-byte header: version, height, prev, time, root, difficulty, nonce
  const sub = await fetch(`${base}/api/mining/submit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ job: job.body.job, nonce: 7 }) });
  assert.equal(sub.status, 200, await sub.clone().text());
  assert.equal(stored(node), 3);
  assert.deepEqual(node.blockAt(node.tip().height).block.data.map((d) => d.i), [0, 1, 2]);
  node.db.close();
});

test("a follower re-checks pieces it syncs from a peer, and forwards complete blocks it seals itself", async (t) => {
  const pub = open("pub");
  mine(pub, 3);
  pub.addBlock(blockWith(pub, [entry(2)]), { skipPow: true });
  mine(pub, 1);
  const pubApi = createApi({ chain: pub, log: () => {} });
  const server = createServer((req, res) => pubApi(req, res, new URL(req.url, "http://x")));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const follower = open("follower");
  const peer = startSync(follower, `http://127.0.0.1:${server.address().port}`, { log: () => {} });
  createApi({ chain: follower, peer, log: () => {} }); // its block listener forwards what this node seals
  t.after(() => { peer.stop(); server.close(); server.closeAllConnections(); pub.db.close(); follower.db.close(); });
  const until = async (ok, what) => { for (let k = 0; k < 200 && !ok(); k++) await new Promise((r) => setTimeout(r, 25)); assert.ok(ok(), what); };

  await until(() => follower.tip().id === pub.tip().id, "the follower catches up");
  assert.equal(stored(follower), 1);
  assert.deepEqual(Buffer.from(follower.pieceAt(2).data), Buffer.from(pieceOf(file, 2)));

  // the follower holds the model file and seals a block with pieces 0 and 1: the peer receives all of it
  follower.useModelFile(file);
  const tpl = follower.buildTemplate(miner, { time: ++clock });
  assert.deepEqual(tpl.data.map((d) => d.i), [0, 1]);
  follower.addBlock(tpl, { skipPow: true });
  await until(() => pub.tip().id === follower.tip().id, "the peer takes the forwarded block");
  assert.equal(stored(pub), 3);
  assert.deepEqual(Buffer.from(pub.pieceAt(1).data), Buffer.from(pieceOf(file, 1)));
});

// ---- two models: piece numbers run across them (model 2's piece j is piece 3 + j) ----
const file2 = new Uint8Array(PIECE_BYTES + 777).map((_, k) => (k * 13 + 5 + (k >> 7)) & 255);
const M2 = manifestOf(file2);
const MODEL2 = { name: "second test model", root: M2.root, size: M2.size, pieces: M2.pieces };
const entry2 = (j, over = {}) => ({ i: 3 + j, b: b64(pieceOf(file2, j)), p: proofOf(M2.leaves, j), ...over });
/** Like blockWith, with each leaf taken from the right model's own tree. */
function blockWith2(chain, data) {
  const tpl = chain.buildTemplate(miner, { time: ++clock });
  const ids = tpl.txs.map((j) => txId(parseTx(j)));
  const leaves = data.map((d) => pieceLeaf(d.i < 3 ? d.i : d.i - 3, Buffer.from(String(d.b), "base64")));
  return { header: { ...tpl.header, root: merkleRoot([...ids, ...leaves]) }, txs: tpl.txs, data };
}

test("two models: a later model's pieces carry on the numbering, are checked against their own fingerprint, and old numbers keep their meaning", async (t) => {
  PARAMS.models = [MODEL, MODEL2];
  t.after(() => { PARAMS.models = [MODEL]; });
  const C = open("two");
  mine(C, 1);
  const refuse = (data, re) => { assert.throws(() => C.addBlock(blockWith2(C, data), { skipPow: true }), re); clock--; };
  refuse([entry2(0, { p: proofOf(M.leaves, 0) })], /piece 3 does not match the model fingerprint \(second test model\)/); // first model's proof
  refuse([{ ...entry(0), i: 3 }], /piece 3/); // first model's bytes under a second-model number
  refuse([entry2(1, { b: b64(new Uint8Array(PIECE_BYTES)) })], /piece 4 must be 777 bytes, not 65536/);
  refuse([{ ...entry2(1), i: 5 }], /piece 5 is out of range \(the network's models have 5 pieces\)/);
  C.addBlock(blockWith2(C, [entry2(1), entry(1)]), { skipPow: true });
  assert.deepEqual(Buffer.from(C.pieceAt(4).data), Buffer.from(pieceOf(file2, 1)));
  const st = C.modelStats();
  assert.equal(st.stored, 1); // the first model's count at the top level, as before
  assert.deepEqual(st.models.map((m) => [m.name, m.base, m.stored]), [[MODEL.name, 0, 1], [MODEL2.name, 3, 1]]);

  // a node with both files fills the first model before the second, lowest numbers first
  assert.equal(C.useModelFile(file2).index, 1);
  assert.equal(C.useModelFile(file).index, 0);
  assert.deepEqual(C.buildTemplate(miner, { time: clock + 1 }).data.map((d) => d.i), [0, 2, 3]);
  mine(C, 1);
  assert.deepEqual(C.modelStats().models.map((m) => m.stored), [3, 2]);
  assert.equal(C.buildTemplate(miner, { time: clock + 1 }).data, undefined);

  // the API serves each piece with the leaf of its own model's tree, and lists both models
  const api = createApi({ chain: C, log: () => {} });
  const server = createServer((req, res) => api(req, res, new URL(req.url, "http://x")));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/api/model/piece/3`);
  assert.equal(r.headers.get("x-piece-leaf"), M2.leaves[0]);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), Buffer.from(pieceOf(file2, 0)));
  const m = await (await fetch(`${base}/api/model`)).json();
  assert.deepEqual(m.models.map((x) => [x.name, x.base, x.pieces, x.stored]), [[MODEL.name, 0, 3, 3], [MODEL2.name, 3, 2, 2]]);
  C.db.close();
});

test("the second network model is exactly models/stories110m.sanm, rebuilt from Karpathy's file", { skip: !existsSync(new URL("../models/stories110m.sanm", import.meta.url)) && "no stories110M file (node tools/ai/convert.mjs --model stories110M)" }, () => {
  const man = manifestOf(readFileSync(new URL("../models/stories110m.sanm", import.meta.url)));
  assert.deepEqual({ root: man.root, size: man.size, pieces: man.pieces }, { root: MODEL_STORIES110M.root, size: MODEL_STORIES110M.size, pieces: MODEL_STORIES110M.pieces });
  const manifest = JSON.parse(readFileSync(new URL("../models/stories110m.json", import.meta.url), "utf8"));
  assert.equal(manifest.root, MODEL_STORIES110M.root);
});
