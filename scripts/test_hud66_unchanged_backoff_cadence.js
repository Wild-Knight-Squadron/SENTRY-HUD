// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #66: initial name detection takes about 5-10 s on
 * v0.1.7-dev / v0.1.8-dev — the reader loop slept through the unchanged-frame
 * backoff (up to 10 s), so a nameplate that appeared during that sleep was not
 * looked at until the sleep ended.
 *
 * Root cause: main.js scheduleNextReaderRound() scheduled the next round at
 * Math.max(READER_POLL_MS, readerDelayMs), where readerDelayMs is the
 * supervisor's unchanged-frame backoff (up to 10 s). The cheap change check
 * (grab the frame + frameFingerprint) therefore only ran every ~10 s while
 * backed off, and nothing watched frames between rounds.
 *
 * Fix: keep the reader loop on a FIXED short cadence (READER_POLL_MS, ~1 s)
 * even while the supervisor's backoff has grown. Each round still does the
 * cheap change check; the expensive IRIS read stays gated by needRead
 * (picture changed, or a plate is still unconfirmed, or a detected-but-unread
 * candidate is retrying). The supervisor's backoff delayMs is still computed
 * and reported (stats + reader:state) but no longer stretches the loop.
 *
 * This test drives the scheduling loop with a fake clock over the REAL
 * supervisor (confirm rules + backoff), comparing:
 *   - the fixed cadence (the fix): the nameplate, appearing during the backoff
 *     window, is caught within the target window;
 *   - the backoff cadence (current main): the nameplate is missed for the
 *     backoff window (demonstrates the bug; proves the test discriminates).
 *
 * Target (issue #66): first read within about 1 s of the nameplate appearing,
 * confirmed within about 3-4 s.
 *
 * Synthetic fixtures only (no real player handles, no Star Citizen data).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const confirm = require(path.join(root, "src", "renderer", "iris-reader", "confirm.js"));
const supervisorMod = require(path.join(root, "src", "main", "reader-supervisor.js"));
const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));

const READER_POLL_MS = 1000;
const FRAME_W = 640;
const FRAME_H = 360;

// A steady "empty" scene (no nameplate) with deterministic content.
function emptyFrame() {
  const f = new Uint8Array(FRAME_W * FRAME_H * 3);
  for (let i = 0; i < f.length; i += 53) f[i] = (i * 17) & 0xff;
  return f;
}

// The same scene with a nameplate-sized patch (a nameplate has appeared).
function nameplateFrame() {
  const f = emptyFrame();
  const x0 = 250, y0 = 160, w = 90, h = 18;
  for (let y = y0; y < y0 + h; y += 1) {
    for (let x = x0; x < x0 + w; x += 1) {
      const i = (y * FRAME_W + x) * 3;
      f[i] = 0xff; f[i + 1] = 0xff; f[i + 2] = 0xff;
    }
  }
  return f;
}

function namedReply(handle, px, py) {
  return {
    type: "result",
    items: [{ name: handle, x: px, y: py, w: 90, h: 18, score: 0.92, rows: 1, name_top: py - 6, dist_right: px + 90 }],
  };
}

const EMPTY_REPLY = { type: "result", items: [] };

// Drive the scheduling loop with a fake clock over the REAL supervisor.
// cadence: "fixed" (READER_POLL_MS, the fix) | "backoff" (current main).
// The nameplate appears at nameplateAppearsAt, BETWEEN two backoff rounds
// (i.e. during the backoff sleep). Returns { firstReadAt, confirmedAt, rounds }.
function driveLoop({ cadence, nameplateAppearsAt, totalMs }) {
  let nowMs = 0;
  // The supervisor's d.now closes over the mutable nowMs, so every round and
  // the hasUnconfirmed/hasUnread getters see the current fake time.
  const sup = supervisorMod.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });

  let lastFp = "";
  let firstReadAt = null;
  let confirmedAt = null;
  let rounds = 0;

  while (nowMs < totalMs && confirmedAt === null) {
    const hasNameplate = nowMs >= nameplateAppearsAt;
    const frame = hasNameplate ? nameplateFrame() : emptyFrame();
    const fp = supervisorMod.frameFingerprint(frame, FRAME_W, FRAME_H);
    const unchanged = Boolean(fp) && fp === lastFp;
    // main.js needRead gate: picture changed, or a plate is still unconfirmed,
    // or a detected-but-unread candidate is retrying.
    const needRead = !unchanged
      || sup.hasUnconfirmedPlates
      || sup.hasUnreadCandidates;
    let reply = null;
    if (needRead) {
      if (fp) lastFp = fp;
      reply = hasNameplate ? namedReply("SYNTHPILOTDELTA", 250, 160) : EMPTY_REPLY;
      if (hasNameplate && firstReadAt === null) firstReadAt = nowMs;
    }
    const result = sup.round(frame, reply, { width: FRAME_W, height: FRAME_H });
    rounds += 1;
    if (result.tags.length > 0 && confirmedAt === null) confirmedAt = nowMs;
    // Advance the fake clock by the loop cadence.
    const delay = (cadence === "fixed")
      ? READER_POLL_MS
      : Math.max(READER_POLL_MS, Number(result.delayMs) || READER_POLL_MS);
    nowMs += delay;
  }
  return { firstReadAt, confirmedAt, rounds };
}

// The nameplate appears at 26.5 s: by then the unchanged-frame backoff has
// reached its 10 s cap (steady empty scene), and 26.5 s falls BETWEEN two
// backoff rounds (the rounds land on 0/1/3/7/15/25/35 s). So on current main
// the nameplate appears during the 25 s -> 35 s backoff sleep.
const NAMEPLATE_APPEARS_AT = 26500;

// --- 1. Fixed cadence (the fix): the nameplate is caught promptly. ---
{
  const r = driveLoop({ cadence: "fixed", nameplateAppearsAt: NAMEPLATE_APPEARS_AT, totalMs: 45000 });
  assert.ok(r.firstReadAt !== null, "fixed cadence: the nameplate must be read");
  const firstReadLatency = r.firstReadAt - NAMEPLATE_APPEARS_AT;
  assert.ok(firstReadLatency >= 0 && firstReadLatency <= READER_POLL_MS,
    "fixed cadence: first read within ~1 s of the nameplate appearing (got " + firstReadLatency + " ms)");
  assert.ok(r.confirmedAt !== null, "fixed cadence: the nameplate must confirm");
  const confirmLatency = r.confirmedAt - NAMEPLATE_APPEARS_AT;
  assert.ok(confirmLatency <= 4000,
    "fixed cadence: confirmed within ~3-4 s of appearing (got " + confirmLatency + " ms)");
  console.log("fixed cadence: first read +" + firstReadLatency + " ms, confirmed +" + confirmLatency + " ms after appearance: ok");
}

// --- 2. Backoff cadence (current main): the nameplate is missed for the
// backoff window (demonstrates the bug; proves the test discriminates). ---
{
  const r = driveLoop({ cadence: "backoff", nameplateAppearsAt: NAMEPLATE_APPEARS_AT, totalMs: 60000 });
  if (r.firstReadAt !== null) {
    const firstReadLatency = r.firstReadAt - NAMEPLATE_APPEARS_AT;
    assert.ok(firstReadLatency > READER_POLL_MS,
      "backoff cadence (current main): first read should be delayed past ~1 s by the backoff (got " + firstReadLatency + " ms)");
  } else {
    assert.fail("backoff cadence: the nameplate should eventually be read (test setup error)");
  }
  console.log("backoff cadence: first read +" + (r.firstReadAt - NAMEPLATE_APPEARS_AT) + " ms after appearance (the #66 gap): ok");
}

// --- 3. Source gate: main.js scheduleNextReaderRound keeps the loop on the
// fixed READER_POLL_MS cadence (does not stretch it with the backoff). ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const fnStart = mainSrc.indexOf("function scheduleNextReaderRound()");
  assert.ok(fnStart > 0, "scheduleNextReaderRound must be found in main.js");
  const fnEnd = mainSrc.indexOf("function startReaderRounds()");
  assert.ok(fnEnd > fnStart, "scheduleNextReaderRound block must be found");
  const fn = mainSrc.slice(fnStart, fnEnd);
  // The fix: the loop delay is the fixed READER_POLL_MS, not the supervisor
  // backoff (readerDelayMs).
  assert.ok(/const\s+delay\s*=\s*READER_POLL_MS\s*;/.test(fn),
    "scheduleNextReaderRound must schedule at the fixed READER_POLL_MS (the #66 fix)");
  assert.ok(!/Math\.max\(\s*READER_POLL_MS\s*,\s*Number\(readerDelayMs\)/.test(fn),
    "scheduleNextReaderRound must NOT stretch the loop with the supervisor backoff (readerDelayMs)");
  // The supervisor's delayMs is still computed/reported (stats + reader:state).
  const roundStart = mainSrc.indexOf("function readerRound(");
  const roundEnd = mainSrc.indexOf("// --- real window capture");
  const roundFn = mainSrc.slice(roundStart, roundEnd);
  assert.ok(roundFn.includes("readerDelayMs = result.delayMs"),
    "readerRound must still record the supervisor delayMs (stats/reader:state)");
  console.log("source gate: main.js loop is fixed-cadence, delayMs still reported: ok");
}

console.log("# done test_hud66_unchanged_backoff_cadence.js");
