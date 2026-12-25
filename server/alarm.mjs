// The node's Q-day alarm (lib/alarm.mjs): keeps the first valid proof for each alarm, on disk, and shows it to
// everyone. A node that follows a peer also reads the peer's alarms and checks each proof itself before keeping it,
// so no node has to be trusted: a fired alarm is a proof anyone can re-check.
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ALARMS, alarmList, verifyAlarm } from "../lib/alarm.mjs";

// `check` is the proof check; tests swap it to walk through a firing, since nobody can sign for a real alarm key
export function startAlarm({ dataDir, peer = "", log = console.log, check = verifyAlarm }) {
  const file = join(dataDir, "alarm.json");
  const startedAt = Math.floor(Date.now() / 1000);
  let fired = {}; // id -> { proof, at, from }
  try { if (existsSync(file)) fired = JSON.parse(readFileSync(file, "utf8")).fired || {}; } catch (e) { log("[alarm] could not read", file, e.message); }
  // keep only what still checks out (a hand-edited file must not fire an alarm)
  for (const [id, f] of Object.entries(fired)) if (!ALARMS.some((a) => a.id === id) || !check(f.proof).ok) delete fired[id];
  const subs = new Set();
  let lastPeerCheck = 0;

  const save = () => { const tmp = file + ".tmp"; writeFileSync(tmp, JSON.stringify({ fired }, null, 1)); renameSync(tmp, file); };

  /** Offer a proof. Returns the check; a valid proof for a real alarm that is still silent fires it. */
  function offer(proof, from = "api") {
    const r = check(proof);
    if (!r.ok || r.practice) return { ...r, fired: false };
    if (fired[r.alarm]) return { ...r, fired: false, already: true };
    fired[r.alarm] = { proof: { alarm: r.alarm, note: r.note, R: proof.R.toLowerCase(), s: proof.s.toLowerCase() }, at: Math.floor(Date.now() / 1000), from };
    try { save(); } catch (e) { log("[alarm] could not save", e.message); }
    log(`[alarm] FIRED: ${r.alarm} (from ${from}) note: ${JSON.stringify(r.note).slice(0, 120)}`);
    for (const fn of subs) { try { fn({ type: "alarm", alarm: r.alarm, at: fired[r.alarm].at }); } catch {} }
    return { ...r, fired: true };
  }

  function status() {
    return {
      checkedAt: Math.floor(Date.now() / 1000), watchingSince: startedAt, peerCheckedAt: peer ? lastPeerCheck || null : undefined,
      anyFired: Object.keys(fired).length > 0,
      alarms: alarmList().map((a) => ({ ...a, fired: a.practice ? false : !!fired[a.id], ...(fired[a.id] ? { proof: fired[a.id].proof, firedAt: fired[a.id].at } : {}) })),
    };
  }

  if (peer) {
    const base = peer.replace(/\/$/, "");
    const pull = async () => {
      try {
        const r = await fetch(base + "/api/alarm"); if (!r.ok) return;
        const st = await r.json();
        for (const a of st.alarms || []) if (a.fired && a.proof) offer(a.proof, "peer");
        lastPeerCheck = Math.floor(Date.now() / 1000);
      } catch { /* the peer is away: try again next round */ }
    };
    setInterval(pull, 60_000).unref();
    pull();
  }
  const n = Object.keys(fired).length;
  log(`[alarm] watching ${ALARMS.length} keys nobody holds${n ? `: ${n} ALREADY FIRED (${Object.keys(fired).join(", ")})` : ", all silent"}`);
  return { offer, status, on: (fn) => (subs.add(fn), () => subs.delete(fn)) };
}
