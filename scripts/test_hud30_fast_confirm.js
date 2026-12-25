// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #30 (v0.1.5): fast confirmation of steady nameplates
 * at 3440x1440 on KDE Plasma Wayland with single-character OCR flicker tolerance.
 *
 * Synthetic fixtures only (no real player handles).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const confirm = require(path.join(root, "src", "renderer", "iris-reader", "confirm.js"));
const supervisor = require(path.join(root, "src", "main", "reader-supervisor.js"));
const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));

const FRAME_W = 3440;
const FRAME_H = 1440;
const STEADY_FRAME = new Uint8Array(640 * 360 * 3);
for (let i = 0; i < STEADY_FRAME.length; i += 61) STEADY_FRAME[i] = (i * 19) & 0xff;

function plateReply(handle, px, py) {
  return {
    type: "result",
    items: [{ name: handle, x: px, y: py, w: 220, h: 42, score: 0.91, rows: 1, name_top: py - 10, dist_right: px + 220 }],
  };
}

// --- 1. Steady (identical) 3440x1440 frames confirm in under 5 seconds ---
{
  let nowMs = 10000;
  const startMs = nowMs;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });

  // Round 1: first read -> unconfirmed, hasUnconfirmedPlates === true.
  const r1 = sup.round(STEADY_FRAME, plateReply("SYNTHPILOTALP", 1720, 720), { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(r1.tags.length, 0);
  assert.strictEqual(sup.hasUnconfirmedPlates, true, "plate is pending confirmation");
  assert.strictEqual(r1.debug.frameW, FRAME_W);
  assert.strictEqual(r1.debug.frameH, FRAME_H);
  assert.strictEqual(r1.debug.unconfirmedCount, 1);

  // Round 2: IDENTICAL steady frame after r1.delayMs -> still read, backoff capped!
  nowMs += r1.delayMs;
  const r2 = sup.round(STEADY_FRAME, plateReply("SYNTHPILOTALP", 1720, 720), { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(r2.tags.length, 0);
  assert.strictEqual(r2.debug.unchanged, true);
  assert.ok(r2.delayMs <= supervisor.UNCONFIRMED_BACKOFF_CAP_MS, "backoff capped while unconfirmed: " + r2.delayMs);

  // Round 3: IDENTICAL steady frame after r2.delayMs -> CONFIRMED!
  nowMs += r2.delayMs;
  const r3 = sup.round(STEADY_FRAME, plateReply("SYNTHPILOTALP", 1720, 720), { width: FRAME_W, height: FRAME_H });
  const elapsedMs = nowMs - startMs;
  assert.strictEqual(r3.tags.length, 1, "steady nameplate confirms on round 3");
  assert.strictEqual(r3.tags[0].display, "SYNTHPILOTALP");
  assert.ok(elapsedMs < 5000, "steady nameplate confirmed in " + elapsedMs + "ms (< 5000ms target)");
  assert.strictEqual(sup.hasUnconfirmedPlates, false, "no unconfirmed plates left after confirm");
  console.log("confirm: steady 3440x1440 nameplate confirms in " + elapsedMs + "ms: ok");
}

// --- 2. Single-character OCR flicker on 13-char handle does not restart confirmation ---
{
  let nowMs = 30000;
  const startMs = nowMs;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });

  // Read 1: true 13-char handle
  const r1 = sup.round(STEADY_FRAME, plateReply("SYNTHPILOTALP", 1720, 720), { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(r1.tags.length, 0);

  // Read 2: 1-character OCR flicker ('A' -> 'X') at the same position
  nowMs += r1.delayMs;
  const r2 = sup.round(STEADY_FRAME, plateReply("SYNTHPILOTXLP", 1722, 720), { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(r2.tags.length, 0);

  // Read 3: true handle again -> consensus confirms SYNTHPILOTALP (NOT the typo!)
  nowMs += r2.delayMs;
  const r3 = sup.round(STEADY_FRAME, plateReply("SYNTHPILOTALP", 1720, 721), { width: FRAME_W, height: FRAME_H });
  const elapsedMs = nowMs - startMs;
  assert.strictEqual(r3.tags.length, 1, "single-char flicker still confirms on round 3 via consensus");
  assert.strictEqual(r3.tags[0].display, "SYNTHPILOTALP", "majority reading confirmed, not flickered typo");
  assert.ok(elapsedMs < 5000, "flickering nameplate confirmed in " + elapsedMs + "ms (< 5000ms target)");
  console.log("confirm: single-char OCR flicker consensus (" + elapsedMs + "ms): ok");
}

// --- 3. Anti-false-positive guards ---
{
  let nowMs = 50000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });

  // 3 completely different handles at the same position must NEVER confirm.
  sup.round(STEADY_FRAME, plateReply("SYNTHPILOTAAA", 1000, 500), { width: FRAME_W, height: FRAME_H });
  nowMs += 1000;
  sup.round(STEADY_FRAME, plateReply("SYNTHPILOTBBB", 1000, 500), { width: FRAME_W, height: FRAME_H });
  nowMs += 1000;
  const r3 = sup.round(STEADY_FRAME, plateReply("SYNTHPILOTCCC", 1000, 500), { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(r3.tags.length, 0, "unrelated handles must not confirm");

  // Short handles (< 6 chars) differing by 1 char must NOT near-match merge.
  assert.strictEqual(confirm.editDistanceAtMostOne("AB12", "AB13"), false, "short handles stay strict");
  assert.strictEqual(confirm.editDistanceAtMostOne("SYNTHPILOTALP", "SYNTHPILOTXLP"), true, "long handles allow 1-char edit");
  assert.strictEqual(confirm.editDistanceAtMostOne("SYNTHPILOTALP", "SYNTHPILOTXXP"), false, "2-char diff rejected");
  console.log("confirm: anti-false-positive guards: ok");
}

// --- 4. Optional cached SENTRY-API handle validation fast-confirms ---
{
  let nowMs = 70000;
  const knownSet = new Set(["synthknown01"]);
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
    isKnownCitizen: (h) => knownSet.has(String(h || "").toLowerCase()),
  });

  const r1 = sup.round(STEADY_FRAME, plateReply("SYNTHKNOWN01", 1500, 600), { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(r1.tags.length, 1, "known cached citizen handle fast-confirms on read 1");
  assert.strictEqual(r1.tags[0].display, "SYNTHKNOWN01");

  const r2 = sup.round(STEADY_FRAME, plateReply("SYNTHUNKNOWN", 1200, 600), { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(r2.tags.some((t) => t.display === "SYNTHUNKNOWN"), false, "unknown handle still needs full confirmation");
  console.log("confirm: optional cached SENTRY-API fast-confirm: ok");
}

// --- 5. main.js keeps reading unchanged frames while plates are unconfirmed ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  assert.ok(mainSrc.includes("supervisor.hasUnconfirmedPlates"), "main.js checks supervisor.hasUnconfirmedPlates before skipping IRIS");
  console.log("confirm: main.js steady-frame read wiring: ok");
}

console.log("# done test_hud30_fast_confirm.js");
