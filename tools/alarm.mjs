#!/usr/bin/env node
// The Q-day alarm from a terminal (lib/alarm.mjs).
//   node tools/alarm.mjs status                       what a node says, every proof re-checked here
//   node tools/alarm.mjs practice ["note"]            sign for the practice key (its secret is public) and send it
//   node tools/alarm.mjs fire <alarm> <secret> ["note"]   sign for a real alarm key and send the proof
// The proof is a signature: the secret itself never leaves this machine. BASE=<node url>, default the public node.
import { ALARMS, PRACTICE, signAlarm, verifyAlarm, alarmList } from "../lib/alarm.mjs";

const BASE = (process.env.BASE || "https://sanctumchain.network").replace(/\/$/, "");
const [cmd = "status", ...args] = process.argv.slice(2);

async function send(proof) {
  const r = await fetch(BASE + "/api/alarm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(proof) });
  const j = await r.json().catch(() => ({}));
  console.log(`${BASE} answered ${r.status}:`, JSON.stringify(j));
}

if (cmd === "status") {
  const st = await (await fetch(BASE + "/api/alarm")).json();
  console.log(`${BASE} · checked ${new Date(st.checkedAt * 1000).toISOString()}`);
  for (const a of st.alarms.filter((x) => !x.practice)) {
    const mine = alarmList().find((x) => x.id === a.id);
    const same = mine && mine.point === a.point ? "key matches lib/alarm.mjs" : "KEY DIFFERS from lib/alarm.mjs";
    const proof = a.fired ? (verifyAlarm(a.proof).ok ? "proof re-checked here: VALID" : "proof re-checked here: INVALID") : "";
    console.log(`  ${a.fired ? "FIRED " : "silent"}  ${a.id.padEnd(8)} ${a.curve.padEnd(13)} ${same}${proof ? " · " + proof : ""}`);
  }
} else if (cmd === "practice") {
  await send(signAlarm("practice", PRACTICE.secret, args[0] || "practice, from tools/alarm.mjs"));
} else if (cmd === "fire") {
  const [id, secret, note = ""] = args;
  if (!ALARMS.some((a) => a.id === id) || !secret) { console.error(`usage: node tools/alarm.mjs fire <${ALARMS.map((a) => a.id).join("|")}> <secret hex> ["note"]`); process.exit(2); }
  await send(signAlarm(id, secret, note));
} else {
  console.error("usage: node tools/alarm.mjs status | practice [note] | fire <alarm> <secret> [note]");
  process.exit(2);
}
