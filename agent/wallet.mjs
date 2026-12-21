// The agent wallet: a SANCTUM wallet an AI agent can use without ever holding its keys.
//   - the seed sits in a file of the person who runs it; no tool returns it
//   - sending is off until that person sets limits, and only the command line (agent/cli.mjs) can change them
//   - every payment is checked here, in code, against those limits: a prompt cannot talk its way past them
//   - each payment request gets its own sancq1 address, so two payers cannot tell they paid the same agent
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, renameSync, openSync, closeSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as L from "../lib/client.mjs";

export const DEFAULT_NODE = "https://sanctumchain.network";
export const DEFAULT_DIR = join(homedir(), ".sanctum-agent");
const MAX_REQUESTS = 200;
const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);
const big = (_, v) => (typeof v === "bigint" ? v.toString() : v);

/** Keys of payment request `i`; 0 is the wallet's own address. Everything comes back from the same 24 words. */
export function requestKeys(seed, i) {
  if (i === 0) return L.keysFromSeed(seed);
  return L.keysFromSeed(L.sha256(L.concat(L.utf8("sanctum/agent/request"), seed, L.numToLe(BigInt(i), 4))));
}

function writeJson(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(obj, big, 1) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}
const readJson = (file, or) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : or);

export class AgentWallet {
  constructor({ dir = process.env.SANCTUM_AGENT_DIR || DEFAULT_DIR, node = process.env.SANCTUM_NODE || DEFAULT_NODE, fetchImpl = fetch } = {}) {
    this.dir = dir;
    this.node = node.replace(/\/$/, "");
    this.fetch = fetchImpl;
    this.keys = new Map();
    this.queue = Promise.resolve();
  }

  // ---------- files ----------
  get seedFile() { return join(this.dir, "seed"); }
  get limitsFile() { return join(this.dir, "limits.json"); }
  exists() { return existsSync(this.seedFile); }
  create(seed, birth = null) {
    if (this.exists()) throw new Error(`there is already a wallet in ${this.dir}`);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
    writeFileSync(this.seedFile, L.bytesToHex(seed) + "\n", { mode: 0o600, flag: "wx" });
    if (birth) writeJson(join(this.dir, "birth.json"), birth); // a restored wallet reads the chain from the start instead
  }
  seed() {
    if (!this.exists()) throw new Error("no agent wallet yet: the person running this agent creates it with `node agent/cli.mjs init`");
    return L.hexToBytes(readFileSync(this.seedFile, "utf8").trim());
  }
  keysOf(i) {
    if (!this.keys.has(i)) { const s = this.seed(); this.keys.set(i, requestKeys(s, i)); s.fill(0); }
    return this.keys.get(i);
  }
  address(i = 0) { return this.keysOf(i).quantum; }

  // ---------- node ----------
  async api(path, body) {
    let r;
    try {
      r = await this.fetch(this.node + path, { signal: AbortSignal.timeout(30_000), ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body, big) } : {}) });
    } catch (e) { throw Object.assign(new Error(`the node at ${this.node} did not answer`), { unknown: true, cause: e }); }
    const j = await r.json().catch(() => null);
    if (!j) throw Object.assign(new Error(`the node answered HTTP ${r.status} without JSON`), { unknown: true });
    if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { status: r.status, unknown: r.status >= 500 });
    return j;
  }
  async status() {
    const st = await this.api("/api/status");
    if (this.network && st.network !== this.network) throw new Error(`the node moved from ${this.network} to ${st.network}: restart the agent wallet`);
    if (!this.network) { L.useNetwork(st.network); this.network = st.network; }
    return st;
  }

  // ---------- state (one file per network: coins, limits and history of one never mix with another) ----------
  get stateFile() { return join(this.dir, `state-${this.network}.json`); }
  async load() {
    const st = await this.status();
    let s = readJson(this.stateFile, null);
    const genesis = (await this.genesisId());
    if (s && s.genesis !== genesis) throw new Error(`${this.network} was started again from another genesis: move ${this.stateFile} away to begin on the new one`);
    if (!s) {
      const birth = readJson(join(this.dir, "birth.json"), null);
      const from = birth?.network === this.network && birth.genesis === genesis ? birth.outputs : 0;
      s = { network: this.network, genesis, birth: from, scanned: from, tip: null, kiFrom: 0, outs: [], requests: [], sent: [] };
      // brought back from its words: the request addresses are made again, their old notes and amounts are not known
      for (let i = 1; i <= (birth?.requests || 0); i++) s.requests.push({ i, v: "0", a: 0, note: "restored", t: now(), h: 0 });
    }
    return { st, s };
  }
  async genesisId() { return (this._genesis ||= (await this.api("/api/sync/ids?from=0")).ids[0][1]); }
  save(s) { writeJson(this.stateFile, s); }

  /** One writer at a time, across processes: two agents sharing a wallet must not both spend the same day's limit. */
  async locked(fn) {
    const run = this.queue.then(async () => {
      if (!this.exists()) this.seed();
      const file = join(this.dir, "lock");
      for (let k = 0; ; k++) {
        try { const fd = openSync(file, "wx", 0o600); writeSync(fd, String(process.pid)); closeSync(fd); break; } catch (e) {
          if (e.code !== "EEXIST") throw e;
          const pid = Number(readFileSync(file, "utf8") || 0);
          let alive = pid > 0;
          if (alive) try { process.kill(pid, 0); } catch (x) { alive = x.code === "EPERM"; }
          if (!alive && k > 2) { try { unlinkSync(file); } catch {} continue; } // its process is gone
          if (k > 300) throw new Error("another program is using this agent wallet right now, try again in a moment");
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      try { return await fn(); } finally { try { unlinkSync(file); } catch {} }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  // ---------- reading the chain ----------
  /** Scan new outputs for the wallet and its open requests. Stops after `ms`; the next call goes on from there. */
  async scan(s, st, ms) {
    const until = Date.now() + ms;
    if (s.tip) { // the chain may have dropped blocks since the last look: step back and read them again
      const seen = (await this.api(`/api/sync/ids?from=${s.tip.height}`)).ids[0];
      if (!seen || seen[1] !== s.tip.id) {
        s.scanned = Math.max(s.birth, s.scanned - 400);
        s.outs = s.outs.filter((o) => o.g < s.scanned);
        for (const o of s.outs) o.spentAt = null;
        s.kiFrom = 0;
      }
    }
    const count = s.requests.length + 1;
    let oldest = Infinity; // block of the oldest coin found this time: it may have been spent long before the last look
    while (s.scanned < st.outputs && Date.now() < until) {
      const { outputs } = await this.api(`/api/outputs?from=${s.scanned}&limit=${count > 4 ? 100 : 400}`);
      if (!outputs.length) break;
      for (let i = 0; i < count; i++) {
        for (const f of L.scanBatch(this.keysOf(i), outputs)) if (!s.outs.some((o) => o.g === f.g)) { s.outs.push({ ...f, k: i, spentAt: null }); oldest = Math.min(oldest, f.h); }
      }
      s.scanned = outputs.at(-1).g + 1;
    }
    const from = Math.max(0, Math.min(s.kiFrom - 30, oldest));
    const { spent, pending } = await L.allKeyImages((p) => this.api(p), from);
    for (const o of s.outs) { if (spent.has(o.ki)) { o.spentAt = spent.get(o.ki); o.pend = null; } else if (o.spentAt !== null && o.spentAt >= from) o.spentAt = null; }
    this.pendingKi = new Set(pending);
    s.kiFrom = st.height;
    s.tip = { height: st.height, id: st.tip };
    return { behind: Math.max(0, st.outputs - s.scanned) };
  }
  async sync(ms = 20_000) {
    return this.locked(async () => {
      const { st, s } = await this.load();
      const r = await this.scan(s, st, ms);
      this.save(s);
      return { st, s, ...r };
    });
  }

  free(s, st, asset) {
    const cutoff = st.height + 1 - L.PARAMS.maturity;
    const t = now(), ready = [], waiting = [];
    for (const o of s.outs) {
      if (o.a !== asset || o.spentAt !== null) continue;
      if (this.pendingKi?.has(o.ki) || (o.pend && t - o.pend < 1800)) continue; // spent by a transfer that is not in a block yet
      (o.h <= cutoff ? ready : waiting).push(o);
    }
    return { ready: ready.sort((x, y) => (BigInt(y.v) > BigInt(x.v) ? 1 : -1)), waiting };
  }

  // ---------- limits ----------
  limits() { return readJson(this.limitsFile, {})[this.network] || { assets: {}, allowOnly: false, allow: {} }; }
  setLimits(fn) {
    if (!this.network) throw new Error("connect to a node first");
    const all = readJson(this.limitsFile, {});
    const mine = all[this.network] || { assets: {}, allowOnly: false, allow: {} };
    fn(mine);
    all[this.network] = mine;
    writeJson(this.limitsFile, all);
    return mine;
  }
  spentToday(s, asset) { return s.sent.filter((x) => x.a === asset && now() - x.t < DAY).reduce((n, x) => n + BigInt(x.v) + BigInt(x.fee), 0n); }
  assetId(name) {
    if (name === undefined) return 0;
    const a = L.PARAMS.assets.find((x) => x.ticker.toLowerCase() === String(name).toLowerCase());
    if (!a) throw new Error(`this network has ${L.PARAMS.assets.map((x) => x.ticker).join(" and ")}, not ${name}`);
    return a.id;
  }
  show(v, a) { return `${L.fmtAsset(v, a).replace(/,/g, "")} ${L.asset(a).ticker}`; }

  // ---------- paying ----------
  /** `to` is a sancq1/sanc1 address or a name from the allow list. The same `paymentKey` never pays twice. */
  async pay({ to, amount, asset, paymentKey, dryRun = false }) {
    return this.locked(async () => {
      const { st, s } = await this.load();
      const lim = this.limits();
      const a = this.assetId(asset);
      const v = L.parseAsset(amount, a);
      if (v <= 0n) throw new Error("the amount must be above zero");
      const named = Object.hasOwn(lim.allow, to) ? to : Object.keys(lim.allow).find((n) => lim.allow[n] === String(to).trim().toLowerCase()) || null;
      const address = named ? lim.allow[named] : String(to).trim().toLowerCase();
      if (!L.isAddress(address)) throw new Error("the receiver is neither a SANCTUM address nor a name on the allow list");

      if (paymentKey) {
        const before = s.sent.find((x) => x.key === paymentKey);
        if (before) {
          if (before.to !== address || before.v !== v.toString() || before.a !== a) throw new Error(`payment key "${paymentKey}" was already used for another payment`);
          return { status: "already sent", transfer: before.id, amount: this.show(before.v, a), fee: this.show(before.fee, a), note: "This payment key was used before; nothing was sent a second time." };
        }
      }
      // the person's limits, checked before anything is built
      const cap = lim.assets[a];
      if (!cap) throw new Error(`sending ${L.asset(a).ticker} is off: the person running this agent sets limits with \`node agent/cli.mjs limits\``);
      if (lim.allowOnly && !named) throw new Error("this wallet only pays receivers on its allow list, and this address is not on it");
      if (v > BigInt(cap.perPayment)) throw new Error(`over the limit per payment: ${this.show(cap.perPayment, a)}`);
      const used = this.spentToday(s, a);
      const left = BigInt(cap.perDay) - used;
      if (v > left) throw new Error(`over the daily limit: ${this.show(left > 0n ? left : 0n, a)} of ${this.show(cap.perDay, a)} left for now`);
      if (L.PARAMS.multiAsset) {
        const br = await this.api("/api/bridge").catch(() => null);
        if (br?.bridgeAddress?.toLowerCase() === address) throw new Error("that is the bridge: coins sent there without a Robinhood address do not come back out. Use the Bridge page");
      }

      const { behind } = await this.scan(s, st, 60_000);
      this.save(s);
      const { ready, waiting } = this.free(s, st, a);
      const picked = [];
      let sum = 0n;
      const room = L.minFee(40_000, a);
      for (const o of ready) { picked.push(o); sum += BigInt(o.v); if (sum >= v + room || picked.length >= L.PARAMS.maxInputs) break; }
      if (sum < v) {
        const more = waiting.length ? ` (${this.show(waiting.reduce((n, o) => n + BigInt(o.v), 0n), a)} more is waiting for ${L.PARAMS.maturity} confirmations)` : "";
        throw new Error(`not enough spendable ${L.asset(a).ticker}: ${this.show(sum, a)}${more}${behind ? `; the wallet is still reading the chain, ${behind} outputs to go` : ""}`);
      }
      const eligible = st.assets?.find((x) => x.id === a)?.eligible ?? st.eligibleOutputs;
      const inputs = [];
      for (const o of picked) {
        const ids = L.pickRing(o.ai ?? o.g, eligible);
        const { members } = await this.api(`/api/ring?full=1&${L.PARAMS.multiAsset ? `asset=${a}&ai` : "ids"}=${ids.join(",")}`);
        const row = members.find((m) => m?.g === o.g);
        const got = row && L.scanOutput(this.keysOf(o.k), L.outFromApi(row));
        if (!got || members.some((m) => !m)) throw new Error("the node answered with the wrong ring members");
        inputs.push({ gidx: o.g, v: got.v, mask: got.mask, x: got.x, P: L.hexToBytes(row.P), C: L.hexToBytes(row.C), ring: members.map((m) => ({ gidx: m.g, P: L.hexToBytes(m.P), C: L.hexToBytes(m.C) })) });
      }
      const { tx, fee, size } = L.buildTx({ inputs, dests: [{ addr: L.decodeAddress(address), v }], change: L.decodeAddress(this.address()), asset: a });
      if (v + fee > left) throw new Error(`over the daily limit once the ${this.show(fee, a)} network fee is added: ${this.show(left, a)} left for now`);
      const id = L.txId(tx);
      const quantum = address.startsWith("sancq1");
      const about = { amount: this.show(v, a), fee: this.show(fee, a), to: named || `${address.slice(0, 14)}…${address.slice(-6)}`, bytes: size,
        sealed: quantum ? "receiver and amount stay sealed after Q-day" : "classic address: the receiver is found with elliptic curves, ask for a sancq1 address instead" };
      if (dryRun) return { status: "dry run, nothing sent", ...about, left_today_after: this.show(left - v - fee, a) };

      // written down before it is sent: a payment whose answer never arrives still counts against the day
      const row = { id, to: address, name: named || undefined, v: v.toString(), fee: fee.toString(), a, t: now(), key: paymentKey };
      s.sent.push(row);
      for (const o of picked) o.pend = now();
      this.save(s);
      try { await this.api("/api/tx", { tx: L.txToJson(tx) }); } catch (e) {
        if (!e.unknown) { s.sent.pop(); for (const o of picked) o.pend = null; this.save(s); throw new Error(`the node refused the transfer: ${e.message}`); }
        return { status: "sent, but the node did not confirm it", transfer: id, ...about, note: "Check it with payment_status before paying again. It already counts against today's limit." };
      }
      return { status: "sent", transfer: id, ...about, explorer: `${this.node}/tx/${id}`, left_today: this.show(left - v - fee, a) };
    });
  }

  // ---------- getting paid ----------
  async request({ amount, asset, note }) {
    return this.locked(async () => {
      const { st, s } = await this.load();
      const a = this.assetId(asset);
      const v = L.parseAsset(amount, a);
      if (v <= 0n) throw new Error("the amount must be above zero");
      if (s.requests.length >= MAX_REQUESTS) throw new Error(`a wallet holds up to ${MAX_REQUESTS} payment requests`);
      await this.scan(s, st, 60_000);
      // outputs before now cannot belong to an address that did not exist: only new ones are tried with its keys
      if (s.scanned < st.outputs) { this.save(s); throw new Error("the wallet is still reading the chain, try again in a moment"); }
      const i = s.requests.length + 1;
      s.requests.push({ i, v: v.toString(), a, note: note || undefined, t: now(), h: st.height });
      this.save(s);
      return { request: i, pay_to: this.address(i), amount: this.show(v, a), note, about: "This address was made for this request alone. Give it to one payer." };
    });
  }
  requestState(s, st, r) {
    const got = s.outs.filter((o) => o.k === r.i && o.a === r.a);
    const sum = got.reduce((n, o) => n + BigInt(o.v), 0n);
    const conf = got.length ? Math.min(...got.map((o) => st.height - o.h + 1)) : 0;
    return { request: r.i, amount: this.show(r.v, r.a), received: this.show(sum, r.a), note: r.note, confirmations: conf,
      status: sum >= BigInt(r.v) ? (conf >= L.PARAMS.maturity ? "paid" : `paid, confirming (${conf} of ${L.PARAMS.maturity})`) : sum > 0n ? "partly paid" : "waiting" };
  }
}
