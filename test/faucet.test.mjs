// The faucet's limits on a public node: once per address, and room for the many people behind one internet address.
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
