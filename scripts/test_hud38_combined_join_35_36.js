// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #38 (v0.1.6): join reviewed #35 (a947984, fast
 * nameplate confirmation) and #36 (11c2e9d, Wayland callouts + overlap fix)
 * onto one combined draft branch.
 *
 * Regression pin for the combined reader-supervisor: BOTH feature sets must
 * be present in the same round() result - per-round stats (the #24 callout
 * hold window) and debug (the #30 fast-confirmation observability) coexist
 * on every return path, the unconfirmed backoff cap and the callout hold
 * window act together, and main.js carries the wiring of both sides.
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
const BASE = new Uint8Array(640 * 360 * 3);
for (let i = 0; i < BASE.length; i += 97) BASE[i] = ((i * 29) & 0xff) ^ 0x7d;

function frameAt(round) {
  const f = new Uint8Array(BASE);
  f[0] = (round + 1) & 0xff;
  return f;
}

function plateReply(handle, px, py) {
  return {
    type: "result",
    items: [{ name: handle, x: px, y: py, w: 220, h: 42, score: 0.9, rows: 1, name_top: py - 10, dist_right: px + 220 }],
  };
}

// --- 1. Every round() result carries BOTH stats and debug (join pin) ---
{
  let nowMs = 10000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
    holdMs: 2000,
  });

  // No-frame path: stats + debug together.
  const r0 = sup.round(null, null, { width: FRAME_W, height: FRAME_H });
  assert.deepStrictEqual(r0.stats, { confirmedRead: 0, heldCount: 0, sentCount: 0 });
  assert.ok(r0.debug && r0.debug.unchanged === true, "no-frame result carries debug");
  assert.strictEqual(r0.debug.candidateCount, 0);

  // Changed-frame path: stats + debug together, unconfirmed plate counted.
  const r1 = sup.round(frameAt(1), plateReply("SYNTHJOINPILOT", 1720, 720), { width: FRAME_W, height: FRAME_H });
  assert.ok(r1.stats && typeof r1.stats.sentCount === "number", "changed-frame result carries stats");
  assert.ok(r1.debug && typeof r1.debug.unconfirmedCount === "number", "changed-frame result carries debug");
  assert.strictEqual(r1.debug.unconfirmedCount, 1, "fresh plate is unconfirmed");
  console.log("join: stats and debug coexist on every round result: ok");
}

// --- 2. Hold window and backoff cap act together ---
{
  let nowMs = 30000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
    holdMs: 2000,
  });

  // Confirm SYNTHJOINALPHA in three changed rounds.
  let r;
  for (let i = 0; i < 3; i += 1) {
    nowMs += 200;
    r = sup.round(frameAt(i), plateReply("SYNTHJOINALPHA", 1720, 720), { width: FRAME_W, height: FRAME_H });
  }
  assert.strictEqual(r.tags.length, 1, "plate confirms on round 3");

  // Missed changed frame: the confirmed callout is still held (hold window)
  // and a NEW unconfirmed read in the same round keeps the backoff capped.
  nowMs += 500;
  const missed = sup.round(frameAt(10), plateReply("SYNTHJOINBETA", 400, 300), { width: FRAME_W, height: FRAME_H });
  assert.ok(missed.tags.some((t) => t.display === "SYNTHJOINALPHA"), "held callout survives the missed round");
  assert.ok(missed.tags.some((t) => t.display === "SYNTHJOINBETA") === false, "single read does not confirm");
  assert.strictEqual(missed.stats.heldCount, 1, "stats report the held plate");
  assert.ok(missed.delayMs <= supervisor.UNCONFIRMED_BACKOFF_CAP_MS,
    "backoff stays capped while SYNTHJOINBETA is unconfirmed: " + missed.delayMs);
  assert.ok(missed.debug.unconfirmedCount >= 1, "debug reports the unconfirmed plate");
  console.log("join: hold window and backoff cap act together: ok");
}

// --- 3. Fast confirmation (unchanged + fresh reply) lands in held output ---
{
  let nowMs = 60000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
    holdMs: 2000,
  });
  const steady = frameAt(99);
  let r1 = sup.round(steady, plateReply("SYNTHJOINFAST", 1500, 600), { width: FRAME_W, height: FRAME_H });
  nowMs += r1.delayMs;
  const r2 = sup.round(steady, plateReply("SYNTHJOINFAST", 1500, 600), { width: FRAME_W, height: FRAME_H });
  assert.ok(r2.delayMs <= supervisor.UNCONFIRMED_BACKOFF_CAP_MS, "capped while unconfirmed on steady frame");
  nowMs += r2.delayMs;
  const r3 = sup.round(steady, plateReply("SYNTHJOINFAST", 1500, 600), { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(r3.tags.length, 1, "steady plate confirms via the unchanged+fresh-reply path");
  assert.strictEqual(r3.tags[0].display, "SYNTHJOINFAST");
  assert.strictEqual(r3.stats.confirmedRead, 1, "stats report the fresh confirmation");
  assert.strictEqual(r3.stats.sentCount, 1, "stats report the sent tag");
  assert.ok(r3.debug.confirmedCount >= 1, "debug reports the confirmed plate");
  console.log("join: fast confirmation lands in the held callout output: ok");
}

// --- 4. Both sides' constants and helpers are exported ---
{
  assert.strictEqual(typeof supervisor.DEFAULT_HOLD_MS, "number");
  assert.strictEqual(typeof supervisor.POSITION_MATCH_RADIUS, "number");
  assert.strictEqual(typeof supervisor.isNearHandle, "function");
  assert.strictEqual(typeof supervisor.UNCONFIRMED_BACKOFF_CAP_MS, "number");
  assert.strictEqual(typeof supervisor.UNCONFIRMED_STALE_MS, "number");
  assert.strictEqual(typeof supervisor.createReaderSupervisor, "function");
  console.log("join: both sides' exports present: ok");
}

// --- 5. main.js carries the wiring of BOTH sides ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // #30 side: keep reading unchanged frames while plates are unconfirmed.
  assert.ok(mainSrc.includes("supervisor.hasUnconfirmedPlates"), "main.js checks supervisor.hasUnconfirmedPlates");
  // #24 side: immediate draw + monotonic sequence guard.
  assert.ok(mainSrc.includes("let tagsPushSeq = 0;"), "main.js declares tagsPushSeq");
  assert.ok(mainSrc.includes("if (seq !== tagsPushSeq) return;"), "main.js discards stale async enrichment");
  assert.ok(mainSrc.includes("pushTagsToOverlay(immediateOverlayTags(tags));"), "main.js draws confirmed tags immediately");
  console.log("join: main.js carries both sides' wiring: ok");
}

console.log("# done test_hud38_combined_join_35_36.js");
