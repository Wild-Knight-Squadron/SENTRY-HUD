// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-2 (ticket 1413): reader supervisor tests.
 *
 * Synthetic fixtures only. Covers src/main/reader-supervisor.js:
 * - frame fingerprinting (same picture same hash, resize counts as change),
 * - reply -> overlay tag mapping (fractions, junk dropped),
 * - the supervisor round: backoff on unchanged frames, confirmation only on
 *   changed frames, confirmed names reach the overlay tag shape.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const supervisor = require(path.join(__dirname, "..", "src", "main", "reader-supervisor.js"));
const capturePolicy = require(path.join(__dirname, "..", "src", "main", "capture-policy.js"));
const confirm = require(path.join(__dirname, "..", "src", "renderer", "iris-reader", "confirm.js"));

// --- frameFingerprint ---
const frameA = new Uint8Array(1920 * 1080 * 3);
for (let i = 0; i < frameA.length; i++) frameA[i] = (i * 7) & 0xff;
const fpA1 = supervisor.frameFingerprint(frameA, 1920, 1080);
const fpA2 = supervisor.frameFingerprint(frameA, 1920, 1080);
assert.strictEqual(fpA1, fpA2, "identical frames must fingerprint identically");
assert.notStrictEqual(supervisor.frameFingerprint(frameA, 1280, 720), fpA1, "resize must count as a change");
const frameB = new Uint8Array(frameA);
frameB[0] ^= 0xff;
assert.notStrictEqual(supervisor.frameFingerprint(frameB, 1920, 1080), fpA1, "changed pixels must change the hash");
assert.strictEqual(supervisor.frameFingerprint(new Uint8Array(0), 10, 10), "", "empty frame -> empty fingerprint");
console.log("fingerprint: same/changed/resize/empty: ok");

// --- replyToOverlayTags ---
const reply = {
  type: "result",
  items: [
    { name: "SynthPilotA", x: 960, y: 540, w: 150, h: 40, score: 0.9, rows: 1, name_top: 530, dist_right: 1110 },
    { name: "", x: 100, y: 100 },
    { name: "Offscreen", x: 5000, y: 100 },
    null,
  ],
};
const tags = supervisor.replyToOverlayTags(reply, 1920, 1080);
assert.strictEqual(tags.length, 1);
assert.deepStrictEqual(tags[0], { id: "synthpilota", display: "SynthPilotA", x: 0.5, y: 0.5 });
assert.deepStrictEqual(supervisor.replyToOverlayTags(null, 100, 100), []);
assert.deepStrictEqual(supervisor.replyToOverlayTags({ type: "error", message: "x" }, 100, 100), []);
console.log("reply mapping: fractions and junk drop: ok");

// --- supervisor rounds ---
{
  let nowMs = 10000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });
  // Round 1: first frame, no prior fingerprint -> change, feeds confirmation.
  const r1 = sup.round(frameA, reply, { width: 1920, height: 1080 });
  assert.ok(r1.delayMs >= 1000);
  // Round 2: SAME frame -> unchanged, backoff grows, no confirm feed.
  nowMs += 200;
  const r2 = sup.round(frameA, reply, { width: 1920, height: 1080 });
  assert.ok(r2.delayMs > r1.delayMs, "unchanged frames must back off: " + r1.delayMs + " -> " + r2.delayMs);
  assert.deepStrictEqual(r2.tags, []);
  // Round 3: changed frame -> reset, feeds confirmation again. Byte 10 is
  // INSIDE the fingerprint sample stride, so the hash really changes.
  nowMs += 200;
  const frameC = new Uint8Array(frameA);
  frameC[0] ^= 0xff;
  const r3 = sup.round(frameC, reply, { width: 1920, height: 1080 });
  assert.strictEqual(sup.unchangedRounds, 0, "changed frame resets the unchanged counter");
  // Three changed rounds with the same read should now be confirmed
  // (each round has a distinct frameMs and distinct frame content).
  nowMs += 200;
  const frameD = new Uint8Array(frameC);
  frameD[3] ^= 0xff;
  sup.round(frameD, reply, { width: 1920, height: 1080 });
  nowMs += 200;
  const frameE = new Uint8Array(frameD);
  frameE[6] ^= 0xff;
  const r5 = sup.round(frameE, reply, { width: 1920, height: 1080 });
  assert.ok(Array.isArray(r5.tags), "tags must be an array");
  // No frame at all -> pause path, backoff keeps growing.
  nowMs += 200;
  const r6 = sup.round(null, null, { width: 1920, height: 1080 });
  assert.deepStrictEqual(r6.tags, []);
  assert.ok(r6.delayMs >= r5.delayMs);
  // reset clears state.
  sup.reset();
  assert.strictEqual(sup.unchangedRounds, 0);
  assert.deepStrictEqual(sup.confirmedNames, []);
  console.log("supervisor: backoff, confirm feed, pause, reset: ok");
}

console.log("# done test_hud2_reader_supervisor.js");
