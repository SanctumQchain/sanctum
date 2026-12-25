import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ristretto255 } from "@noble/curves/ed25519.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ALARMS, PRACTICE, alarmList, signAlarm, verifyAlarm, forgedAlarm, alarmPointHex } from "../lib/alarm.mjs";
import { H } from "../lib/crypto.mjs";
import { startAlarm } from "../server/alarm.mjs";

const quiet = () => {};

test("alarm keys: fixed points made by hashing, the supply alarm is the amount generator H", () => {
  assert.deepEqual(ALARMS.map((a) => a.id), ["wallets", "spend", "supply"]);
  assert.ok(ALARMS.find((a) => a.id === "supply").point.equals(H));
  // frozen values: a change here would be a different alarm for everybody
  assert.equal(alarmPointHex(ALARMS[0]).length, 66);
  assert.equal(alarmPointHex(ALARMS[1]).length, 64);
  const pts = new Set(alarmList().map((a) => a.point));
  assert.equal(pts.size, 4);
  assert.ok(!ALARMS[0].point.equals(secp256k1.Point.BASE) && !ALARMS[1].point.equals(ristretto255.Point.BASE));
});

test("practice proof checks out, with its note bound into the signature", () => {
  const p = signAlarm("practice", PRACTICE.secret, "hello from a test");
  assert.deepEqual(verifyAlarm(p), { ok: true, alarm: "practice", practice: true, note: "hello from a test" });
  assert.equal(verifyAlarm({ ...p, note: "another note" }).ok, false);
  assert.equal(verifyAlarm({ ...p, alarm: "wallets" }).ok, false); // a practice proof never fires a real alarm
  assert.throws(() => signAlarm("wallets", PRACTICE.secret), /does not belong/);
});

test("forged and malformed proofs are refused, never thrown", () => {
  for (const id of ["wallets", "spend", "supply"]) assert.equal(verifyAlarm(forgedAlarm(id)).ok, false);
  const p = signAlarm("practice", PRACTICE.secret);
  for (const bad of [null, {}, { alarm: "nope" }, { ...p, R: "zz" }, { ...p, s: "00".repeat(32) }, { ...p, s: "ff".repeat(32) }, { ...p, R: "02" + "00".repeat(32) }, { ...p, note: "x".repeat(201) }]) {
    const r = verifyAlarm(bad);
    assert.equal(r.ok, false);
    assert.equal(typeof r.reason, "string");
  }
});

test("node alarm: practice answered but never kept, forged refused, state survives a restart and a tampered file", () => {
  const dir = mkdtempSync(join(tmpdir(), "sanctum-alarm-"));
  try {
    const a = startAlarm({ dataDir: dir, log: quiet });
    assert.equal(a.status().anyFired, false);
    assert.equal(a.status().alarms.length, 4);
    const pr = a.offer(signAlarm("practice", PRACTICE.secret, "drill"));
    assert.equal(pr.ok, true); assert.equal(pr.fired, false);
    assert.equal(a.offer(forgedAlarm("wallets")).ok, false);
    assert.equal(a.status().anyFired, false);
    // a file edited by hand to claim a fired alarm is dropped on start: only a valid proof fires
    writeFileSync(join(dir, "alarm.json"), JSON.stringify({ fired: { wallets: { proof: forgedAlarm("wallets"), at: 1 } } }));
    const b = startAlarm({ dataDir: dir, log: quiet });
    assert.equal(b.status().anyFired, false);
    assert.ok(readFileSync(join(dir, "alarm.json"), "utf8").length > 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("node alarm: a valid proof fires once, tells subscribers, is kept on disk and shown with its proof", () => {
  const dir = mkdtempSync(join(tmpdir(), "sanctum-alarm-"));
  // stands in for the day someone can sign for the wallets key: accepts proofs that carry the word "broken"
  const check = (p) => (p?.alarm === "wallets" && p.note === "broken" ? { ok: true, alarm: "wallets", practice: false, note: p.note } : verifyAlarm(p));
  try {
    const a = startAlarm({ dataDir: dir, log: quiet, check });
    const seen = [];
    a.on((ev) => seen.push(ev));
    const proof = { alarm: "wallets", note: "broken", R: "AB".repeat(33), s: "CD".repeat(32) };
    assert.equal(a.offer(proof).fired, true);
    assert.equal(a.offer(proof).already, true);
    assert.equal(seen.length, 1); assert.equal(seen[0].alarm, "wallets");
    const st = a.status();
    assert.equal(st.anyFired, true);
    const w = st.alarms.find((x) => x.id === "wallets");
    assert.equal(w.fired, true); assert.equal(w.proof.R, "ab".repeat(33));
    assert.equal(st.alarms.find((x) => x.id === "spend").fired, false);
    assert.equal(startAlarm({ dataDir: dir, log: quiet, check }).status().anyFired, true);
    // with the real check the stand-in proof does not hold, so a restart drops it
    assert.equal(startAlarm({ dataDir: dir, log: quiet }).status().anyFired, false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
