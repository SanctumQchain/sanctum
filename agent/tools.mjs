// The tools an agent sees. `chainTools` only read public data (the site serves them at /mcp); `walletTools` work on the
// wallet of the person running the program and exist only on their machine.
import * as L from "../lib/client.mjs";

const RO = { readOnlyHint: true, openWorldHint: true };
const TXID = { type: "string", pattern: "^[0-9a-f]{64}$", patternHint: "is a transfer id: 64 hex characters", description: "Transfer id, 64 hex characters" };
const SITE = "https://sanctumchain.network";

export const ABOUT = `SANCTUM is a private proof-of-work chain. Every transfer hides its sender in a ring of 16, its receiver behind a one-time key and its amount in a commitment. On sancq1 addresses the receiver and the amount are built to stay sealed even after quantum computers arrive (ML-KEM-768). The sender is not sealed against a quantum computer yet; the planned Perigee upgrade changes that. The code has had no outside audit.`;

export function chainTools(get, { verified = new Map() } = {}) {
  const status = async () => { const st = await get("/api/status"); if (L.PARAMS.network !== st.network) L.useNetwork(st.network); return st; };
  return [
    {
      name: "chain_status", title: "Chain status", annotations: RO,
      description: "Live numbers of the SANCTUM chain: network, block height, block time, how many outputs are sealed with ML-KEM-768, and the rules every node enforces.",
      input: { properties: {} },
      async run() {
        const st = await status();
        return { network: st.network, test_network: !st.multiAsset, height: st.height, last_block: new Date(st.tipTime * 1000).toISOString(), average_block_seconds: Math.round((st.avgBlockTime || 0) * 10) / 10,
          private_outputs: st.outputs, sealed_with_ml_kem: st.quantumOutputs, transfers: st.transfers, waiting_transfers: st.mempool,
          assets: st.assets.map((a) => a.ticker), ring_size: st.params.ringSize, confirmations_before_spending: st.params.maturity, proof_of_work: st.params.pow, trusted_setup: st.params.trustedSetup };
      },
    },
    {
      name: "get_transfer", title: "What the chain shows of a transfer", annotations: RO,
      description: "Everything the public chain records about one transfer. It shows rings, one-time keys and the fee; the sender, the receiver and the amount are not in it.",
      input: { properties: { id: TXID }, required: ["id"] },
      async run({ id }) {
        await status();
        const d = await get(`/api/tx/${id}`);
        const o = d.tx.out;
        return { id, coinbase: d.coinbase, block: d.block?.height ?? null, confirmations: d.confirmations, bytes: d.size,
          inputs: d.tx.in.length, ring_size: d.tx.in[0]?.ring.length ?? 0, outputs: o.map((x) => ({ one_time_key: x.P, sealed_with: x.kem ? "ML-KEM-768 capsule" : "elliptic-curve key", ...(x.amount !== undefined ? { public_amount: L.fmtAsset(x.amount, x.a || 0) } : {}) })),
          fee: L.fmtAsset(d.fee, d.asset || 0), asset: d.ticker, hidden: d.coinbase ? "receiver" : "which ring member paid, who received it, how much" };
      },
    },
    {
      name: "verify_transfer", title: "Verify a transfer", annotations: RO,
      description: "Re-run the mathematics of one transfer: its id, every ring signature, every range proof and the balance of inputs against outputs plus fee.",
      input: { properties: { id: TXID }, required: ["id"] },
      async run({ id }) {
        await status();
        const key = `${L.PARAMS.network}:${id}`;
        if (verified.has(key)) return verified.get(key);
        const d = await get(`/api/tx/${id}`);
        const tx = L.parseTx(d.tx);
        const members = d.ring.map((r) => r.map((m) => ({ P: L.hexToBytes(m.P), C: L.hexToBytes(m.C) })));
        const idOk = L.txId(tx) === id;
        const res = L.verifyTxCrypto(tx, members);
        const out = { id, valid: idOk && res.ok, checks: [{ check: "the id matches the contents", ok: idOk }, ...res.checks.map((c) => ({ check: c.name, ok: c.ok }))], in_block: d.block?.height ?? null };
        verified.set(key, out);
        if (verified.size > 500) verified.delete(verified.keys().next().value);
        return out;
      },
    },
    {
      name: "check_address", title: "What an address means after Q-day", annotations: { ...RO, openWorldHint: false },
      description: "Say what stays private about payments to an address once large quantum computers exist. Takes a SANCTUM address (sancq1 or sanc1) or an EVM address (0x). Read from the form of the address; nothing is looked up.",
      input: { properties: { address: { type: "string", maxLength: 3000, description: "sancq1…, sanc1… or 0x…" } }, required: ["address"] },
      async run({ address }) { const r = L.describeAddress(address); return { recognised: r.valid, kind: r.title, receiver: r.receiver, amount: r.amount, sender: r.sender, note: r.note }; },
    },
    {
      name: "qday_alarm", title: "Q-day alarm", annotations: RO,
      description: "The Q-day alarm as this node sees it: three public keys whose secret nobody holds (wallet keys of Bitcoin, Ethereum and Robinhood Chain; SANCTUM spend keys; SANCTUM amounts). A valid signature for one is public proof that its curve was broken. Silence proves nothing on its own.",
      input: { properties: {} },
      async run() {
        const st = await get("/api/alarm");
        return { checked: new Date(st.checkedAt * 1000).toISOString(), any_fired: st.anyFired,
          alarms: st.alarms.filter((a) => !a.practice).map((a) => ({ id: a.id, name: a.name, curve: a.curve, fired: a.fired, covers: a.covers, if_fired: a.ifFired, ...(a.fired ? { fired_at: new Date(a.firedAt * 1000).toISOString(), proof: a.proof } : {}) })),
          note: "Anyone can re-check a fired alarm's proof with lib/alarm.mjs or `node tools/alarm.mjs status`." };
      },
    },
  ];
}

/** Only on the public endpoint: how to get a wallet of one's own. */
export const connectTool = {
  name: "how_to_get_a_wallet", title: "Set up an agent wallet", annotations: { readOnlyHint: true, openWorldHint: false },
  description: "How the person running this agent gives it a SANCTUM wallet with spending limits. This public endpoint only reads the chain and holds no keys.",
  input: { properties: {} },
  async run() {
    return `${ABOUT}

This endpoint reads the chain. A wallet runs on the person's own machine (Node 22 or newer):

git clone https://github.com/SanctumQchain/sanctum && cd sanctum && npm install
node agent/cli.mjs init
node agent/cli.mjs limits --per-payment 1 --per-day 5
claude mcp add sanctum-wallet -- node "$PWD/agent/stdio.mjs"

Any MCP client can start the last command. Sending stays off until the person sets limits, and an agent cannot change them. Guide: ${SITE}/agents`;
  },
};

export function walletTools(w) {
  const WR = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
  const AMOUNT = { type: "string", pattern: "^\\d{1,15}(\\.\\d{1,8})?$", patternHint: "is a plain number, for example 1.5", description: "Amount in whole coins, for example 1.5" };
  const ASSET = { type: "string", maxLength: 12, description: "Ticker. Left out: the chain's own coin" };
  const asleep = (b) => (b ? { still_reading: `${b} outputs to go, call again` } : {});
  return [
    {
      name: "my_address", title: "This agent's address", annotations: { readOnlyHint: true, openWorldHint: false },
      description: "The wallet's own sancq1 address. To be paid for one job, use request_payment instead: it makes an address for that payer alone.",
      input: { properties: {} },
      async run() { return { address: w.address(), sealed: "receiver and amount stay sealed after Q-day" }; },
    },
    {
      name: "balance", title: "Balance", annotations: RO,
      description: "What the wallet can spend now, and what still waits for confirmations.",
      input: { properties: {} },
      async run() {
        const { s, st, behind } = await w.sync();
        return { network: st.network, height: st.height, assets: L.PARAMS.assets.map((a) => { const f = w.free(s, st, a.id), sum = (x) => w.show(x.reduce((n, o) => n + BigInt(o.v), 0n), a.id); return { spendable: sum(f.ready), waiting: sum(f.waiting) }; }), ...asleep(behind) };
      },
    },
    {
      name: "limits", title: "Spending limits", annotations: RO,
      description: "The limits the person set for this wallet and what is left of today's. An agent can read them but not change them.",
      input: { properties: {} },
      async run() {
        const { s } = await w.sync(2000);
        const lim = w.limits();
        return { network: w.network, assets: L.PARAMS.assets.map((a) => {
          const c = lim.assets[a.id];
          if (!c) return { asset: a.ticker, sending: "off" };
          const left = BigInt(c.perDay) - w.spentToday(s, a.id);
          return { asset: a.ticker, sending: "on", per_payment: w.show(c.perPayment, a.id), per_day: w.show(c.perDay, a.id), left_today: w.show(left > 0n ? left : 0n, a.id) };
        }), only_allow_list: lim.allowOnly, allow_list: Object.keys(lim.allow), changed_by: "the person running this agent, with `node agent/cli.mjs limits`" };
      },
    },
    {
      name: "pay", title: "Send a payment", annotations: WR,
      description: "Send a sealed payment. It is checked against the person's limits first and refused above them. Pass a payment_key (an order number, for example) so a retry never pays twice. With dry_run it shows the fee and sends nothing. A payment cannot be taken back.",
      input: { properties: { to: { type: "string", maxLength: 3000, description: "A sancq1 or sanc1 address, or a name from the allow list" }, amount: AMOUNT, asset: ASSET, payment_key: { type: "string", maxLength: 80, description: "Your own id for this payment. The same key never pays twice" }, dry_run: { type: "boolean", description: "Only show what would happen" } }, required: ["to", "amount"] },
      run: ({ to, amount, asset, payment_key, dry_run }) => w.pay({ to, amount, asset, paymentKey: payment_key, dryRun: !!dry_run }),
    },
    {
      name: "request_payment", title: "Ask to be paid", annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description: "Make a fresh sancq1 address for one payment. Two payers with two requests cannot tell they paid the same agent. Follow it with payment_status.",
      input: { properties: { amount: AMOUNT, asset: ASSET, note: { type: "string", maxLength: 120, description: "Your own note, kept on this machine" } }, required: ["amount"] },
      run: (a) => w.request(a),
    },
    {
      name: "payment_status", title: "Has it arrived?", annotations: RO,
      description: "State of a payment request (by its number) or of a transfer that was sent (by its id).",
      input: { properties: { request: { type: "integer", minimum: 1, description: "Number from request_payment" }, transfer: TXID } },
      async run({ request, transfer }) {
        if ((request === undefined) === (transfer === undefined)) throw new Error("give either a request number or a transfer id");
        if (transfer) {
          const d = await w.api(`/api/tx/${transfer}`).catch((e) => { if (e.status === 404) return null; throw e; });
          return d ? { transfer, block: d.block?.height ?? null, confirmations: d.confirmations, status: d.inMempool ? "waiting for a block" : "in the chain" } : { transfer, status: "the node does not know this transfer" };
        }
        const { s, st, behind } = await w.sync();
        const r = s.requests.find((x) => x.i === request);
        if (!r) throw new Error(`there is no payment request ${request}`);
        return { ...w.requestState(s, st, r), ...asleep(behind) };
      },
    },
    {
      name: "history", title: "Past payments", annotations: RO,
      description: "The last payments this wallet sent and received, newest first. Read from this machine; the chain itself does not show them.",
      input: { properties: {} },
      async run() {
        const { s, st, behind } = await w.sync();
        return { sent: s.sent.slice(-20).reverse().map((x) => ({ transfer: x.id, amount: w.show(x.v, x.a), fee: w.show(x.fee, x.a), to: x.name || `${x.to.slice(0, 14)}…${x.to.slice(-6)}`, at: new Date(x.t * 1000).toISOString(), payment_key: x.key })),
          received: s.outs.slice(-20).reverse().map((o) => ({ amount: w.show(o.v, o.a), block: o.h, confirmations: st.height - o.h + 1, request: o.k || undefined })),
          requests: s.requests.slice(-20).reverse().map((r) => w.requestState(s, st, r)), note: "Change from your own payments shows up under received.", ...asleep(behind) };
      },
    },
    {
      name: "get_test_coins", title: "Test coins", annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      description: "Ask the faucet for test coins. Works on the test network only, once every 12 hours. Test coins have no value.",
      input: { properties: {} },
      async run() {
        await w.status();
        if (L.PARAMS.multiAsset) throw new Error("there is no faucet on this network");
        const r = await w.api("/api/faucet", { address: w.address() });
        return { status: "on the way", transfer: r.id, amount: w.show(r.amount, 0), note: `Spendable after ${L.PARAMS.maturity} confirmations, about ${Math.round((L.PARAMS.maturity * L.PARAMS.targetBlockTime) / 60)} minutes.` };
      },
    },
  ];
}
