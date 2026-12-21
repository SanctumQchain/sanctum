#!/usr/bin/env node
// The person's side of the agent wallet: create it, set its limits, look inside. An agent cannot do any of this
// through its tools.
//   node agent/cli.mjs init                                 a new wallet; shows its 24 words, on a terminal only
//   node agent/cli.mjs restore [--requests N]               bring one back from its 24 words (asked for, never an argument)
//   node agent/cli.mjs status                               address, balance, limits
//   node agent/cli.mjs limits --per-payment 1 --per-day 5 [--asset USDG]     turn sending on, within these limits
//   node agent/cli.mjs limits off [--asset USDG]            turn sending off
//   node agent/cli.mjs allow add <name> <address> | allow remove <name>
//   node agent/cli.mjs allow only | allow anyone            pay only the names on the list, or any address
//   node agent/cli.mjs words                                show the 24 words again (on your own screen only)
import { createInterface } from "node:readline/promises";
import { AgentWallet } from "./wallet.mjs";
import * as L from "../lib/client.mjs";

const [cmd = "help", ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : undefined; };
const w = new AgentWallet();
const say = (...a) => console.log(...a);
const ask = async (q) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); try { return await rl.question(q); } finally { rl.close(); } };
const showWords = (seed) => { const words = L.seedToWords(seed).split(" "); for (let i = 0; i < 24; i += 6) say("  " + words.slice(i, i + 6).map((x, k) => `${String(i + k + 1).padStart(2)} ${x.padEnd(9)}`).join(" ")); };
function showLimits() {
  const l = w.limits();
  for (const a of L.PARAMS.assets) { const c = l.assets[a.id]; say(`  ${a.ticker.padEnd(8)} ${c ? `up to ${w.show(c.perPayment, a.id)} per payment, ${w.show(c.perDay, a.id)} in 24 hours (fees included)` : "sending is off"}`); }
  const names = Object.keys(l.allow);
  say(`  receivers: ${l.allowOnly ? "only the allow list" : "any address"}${names.length ? ` · list: ${names.join(", ")}` : ""}`);
}

const run = {
  async init() {
    const st = await w.status();
    const seed = L.newSeed();
    // a new wallet has no past: it starts reading at today's block
    w.create(seed, { network: st.network, genesis: await w.genesisId(), outputs: st.outputs });
    say(`\nAgent wallet made in ${w.dir}`);
    // read by another program (an agent running this command, a log file), the words stay out of it
    if (process.stdout.isTTY) { say("\nWrite these 24 words down. They are the wallet, and the only way back in:\n"); showWords(seed); }
    else say("\nIts 24 words are not shown here, because this output goes to another program. In your own terminal, run:\n  node agent/cli.mjs words\nand write them down: they are the only way back in.");
    say(`\n  address  ${w.address()}\n  network  ${st.network}\n\nSending is off. Turn it on with limits, for example:\n  node agent/cli.mjs limits --per-payment 1 --per-day 5\n`);
    say("The seed file is not encrypted, so the agent can work without you. Keep only what you would hand it in cash,\nand if your agent can run commands on this machine, run the wallet as another user or on another machine.");
  },
  async restore() {
    if (w.exists()) throw new Error(`there is already a wallet in ${w.dir}`);
    const n = Number(opt("requests") || 0);
    if (!Number.isInteger(n) || n < 0 || n > 200) throw new Error("--requests between 0 and 200");
    const seed = L.wordsToSeed(await ask("24 words: "));
    w.create(seed, n ? { requests: n } : null);
    say(`Restored in ${w.dir}. The first balance reads the whole chain, which takes a while.`);
  },
  async status() {
    const { s, st, behind } = await w.sync(600_000);
    say(`  network  ${st.network}, block ${st.height}${behind ? `, ${behind} outputs still to read` : ""}\n  address  ${w.address()}`);
    for (const a of L.PARAMS.assets) { const f = w.free(s, st, a.id), sum = (x) => w.show(x.reduce((n, o) => n + BigInt(o.v), 0n), a.id); say(`  balance  ${sum(f.ready)} spendable, ${sum(f.waiting)} waiting`); }
    showLimits();
  },
  async limits() {
    w.seed();
    await w.status();
    const a = w.assetId(opt("asset"));
    if (rest[0] === "off") w.setLimits((l) => { delete l.assets[a]; });
    else if (opt("per-payment") || opt("per-day")) {
      const p = L.parseAsset(opt("per-payment") ?? "", a), d = L.parseAsset(opt("per-day") ?? "", a);
      if (p <= 0n || d < p) throw new Error("the daily limit must be at least the limit per payment, both above zero");
      w.setLimits((l) => { l.assets[a] = { perPayment: p.toString(), perDay: d.toString() }; });
    }
    say(`Limits on ${w.network}:`);
    showLimits();
  },
  async allow() {
    w.seed();
    await w.status();
    const [what, name, address] = rest;
    if (what === "add") {
      if (!/^[\w .-]{1,40}$/.test(name || "") || L.isAddress(name)) throw new Error("allow add <name> <address>");
      if (!L.isAddress(address)) throw new Error("that is not a SANCTUM address");
      w.setLimits((l) => { l.allow[name] = address.trim().toLowerCase(); });
    } else if (what === "remove") w.setLimits((l) => { if (!Object.hasOwn(l.allow, name)) throw new Error(`"${name}" is not on the list`); delete l.allow[name]; });
    else if (what === "only") w.setLimits((l) => { l.allowOnly = true; });
    else if (what === "anyone") w.setLimits((l) => { l.allowOnly = false; });
    showLimits();
  },
  async words() {
    if (!process.stdout.isTTY) throw new Error("the words are only shown on a terminal, not to another program");
    showWords(w.seed());
  },
  async help() { say("node agent/cli.mjs init | restore | status | limits | allow | words\nGuide: https://sanctumchain.network/agents"); },
};
if (!Object.hasOwn(run, cmd)) { console.error(`unknown command "${cmd}"`); await run.help(); process.exit(1); }
run[cmd]().then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
