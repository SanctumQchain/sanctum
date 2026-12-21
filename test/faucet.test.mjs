// The faucet's limits on a public node: once per address, and room for the many people behind one internet address.
// And a promise that matters to every payment: an accepted transfer survives a restart of the node.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as L from "../lib/client.mjs";
import { Chain } from "../lib/chain.mjs";
import { NodeWallet } from "../server/wallet.mjs";
import { createApi } from "../server/api.mjs";

test("one drip per address, ten wallets per internet connection, other connections untouched", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "sanctum-faucet-"));
  const chain = new Chain({ dataDir: join(root, "chain"), pow: () => new Uint8Array(32), log: () => {} });
  const faucet = new NodeWallet(chain, new Uint8Array(32).fill(12), { log: () => {} });
  let clock = Math.floor(Date.now() / 1000) - 3000;
  for (let k = 0; k < 40; k++) { const b = chain.buildTemplate(faucet.address, { time: ++clock }); chain.addBlock({ header: b.header, txs: b.txs }, { skipPow: true }); }
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() }); // before the API: its per-minute limiter runs on this clock
  const api = createApi({ chain, faucet, trustProxy: true, isPublic: true, log: () => {} });
  const server = createServer((req, res) => api(req, res, new URL(req.url, "http://x")));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); rmSync(root, { recursive: true, force: true }); });
  const fresh = () => L.keysFromSeed(L.randomBytes(32)).quantum;
  const ask = async (address, ip) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/faucet`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ address }) }); return { status: r.status, ...(await r.json()) }; };
  const first = fresh();
  assert.equal((await ask(first, "203.0.113.5")).status, 200);
  const again = await ask(first, "198.51.100.9");
  assert.equal(again.status, 429);
  assert.match(again.error, /this address already took test coins, try again in 12 h/);
  for (let i = 0; i < 9; i++) { t.mock.timers.tick(20_000); const r = await ask(fresh(), "203.0.113.5"); assert.equal(r.status, 200, `wallet ${i + 2}: ${r.error}`); }
  t.mock.timers.tick(20_000);
  const full = await ask(fresh(), "203.0.113.5");
  assert.equal(full.status, 429);
  assert.match(full.error, /10 wallets on this internet connection/);
  assert.equal((await ask(fresh(), "198.51.100.9")).status, 200);
});

test("a transfer waiting for its block survives a restart, and leaves the waiting list once it is in one", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sanctum-restart-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const logs = [], open = () => new Chain({ dataDir: root, pow: () => new Uint8Array(32), log: (...a) => logs.push(a.join(" ")) });
  const purse = (c) => new NodeWallet(c, new Uint8Array(32).fill(13), { log: () => {} });
  let chain = open(), wallet = purse(chain), clock = Math.floor(Date.now() / 1000) - 3000;
  const mine = (n) => { for (let k = 0; k < n; k++) { const b = chain.buildTemplate(wallet.address, { time: ++clock }); chain.addBlock({ header: b.header, txs: b.txs }, { skipPow: true }); } };
  const waiting = () => chain.db.prepare("SELECT id FROM waiting").all().map((r) => r.id);
  mine(40);
  const to = L.keysFromSeed(L.randomBytes(32)).quantum;
  const sent = wallet.send(to, L.parseCoin("5"), 0), since = chain.mempool.get(sent.id).time;
  chain.db.prepare("INSERT INTO waiting VALUES (?,?,?)").run("ff".repeat(32), "{}", 1); // a damaged row must not stop the node
  chain.db.close();

  chain = open(); wallet = purse(chain);
  assert.deepEqual([...chain.mempool.keys()], [sent.id]);
  assert.equal(chain.mempool.get(sent.id).time, since);
  assert.deepEqual(waiting(), [sent.id]);
  assert.ok(logs.some((l) => /1 waiting transfer\(s\) kept/.test(l)) && logs.some((l) => /ffffffffffff dropped/.test(l)));
  assert.ok(chain.pendingKeyImages().size > 0); // its coins stay reserved
  mine(1);
  assert.equal(Number(chain.q.tx.get(sent.id).height), chain.tip().height);
  assert.deepEqual(waiting(), []);
  chain.db.close();
  chain = open();
  assert.equal(chain.mempool.size, 0);
  chain.db.close();
});
