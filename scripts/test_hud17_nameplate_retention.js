// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #17 (v0.1.3): name reader never keeps player names.
 *
 * Regression tests for the two defects:
 * 1. A nameplate that moves between reads started a NEW plate on every read
 *    (exact position key in confirm.js), so a moving plate never accumulated
 *    the 3 agreeing reads needed to confirm.
 * 2. Once confirmed, a plate emitted no event on later reads, so the
 *    supervisor pushed the name for exactly one round and the overlay
 *    cleared it the next round (which also kept Observed Players empty).
 *
 * Covers src/renderer/iris-reader/confirm.js (proximity plate matching,
 * "confirmed-seen" event) and src/main/reader-supervisor.js (confirmed
 * names stay in the per-round overlay output while still being seen).
 *
 * Synthetic fixtures only. Each round uses a distinct frame (byte 0 is
 * always in the fingerprint sample, so a distinct value there is a distinct
 * fingerprint), which is what a live capture of a moving game produces:
 * every round is a changed frame and feeds the confirmation rules.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const confirm = require(path.join(__dirname, "..", "src", "renderer", "iris-reader", "confirm.js"));
const supervisor = require(path.join(__dirname, "..", "src", "main", "reader-supervisor.js"));
const capturePolicy = require(path.join(__dirname, "..", "src", "main", "capture-policy.js"));

const FRAME_W = 1920;
const FRAME_H = 1080;
const BASE = new Uint8Array(FRAME_W * FRAME_H * 3);
for (let i = 0; i < BASE.length; i += 97) BASE[i] = ((i * 31) & 0xff) ^ 0x5a;

// One distinct frame per round.
function frameAt(round) {
  const f = new Uint8Array(BASE);
  f[0] = (round + 1) & 0xff;
  return f;
}

// A single nameplate reply at a pixel position (frame px, like the wasm
// reader output).
function plateReply(handle, px, py) {
  return {
    type: "result",
    items: [{ name: handle, x: px, y: py, w: 150, h: 40, score: 0.9, rows: 1, name_top: py - 10, dist_right: 1110 }],
  };
}

function namesOf(result) {
  return result.tags.map((t) => t.id).sort();
}

function makeSupervisor() {
  let nowMs = 10000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });
  sup.advance = (ms) => { nowMs += (typeof ms === 'number' ? ms : 200); };
  return sup;
}

// --- 1. MOVING plate: drifts 1 px per round (normal in-flight motion) ---
{
  const sup = makeSupervisor();
  const out = [];
  for (let r = 1; r <= 6; r++) {
    sup.advance();
    out.push(sup.round(frameAt(r), plateReply("SynthPilotA", 960 + r, 540 + r), { width: FRAME_W, height: FRAME_H }));
  }
  assert.deepStrictEqual(namesOf(out[0]), [], "round 1: not confirmed yet");
  assert.deepStrictEqual(namesOf(out[1]), [], "round 2: not confirmed yet");
  // Three agreeing reads of the SAME (moving) plate must confirm it.
  assert.deepStrictEqual(namesOf(out[2]), ["synthpilota"], "round 3: moving plate must confirm");
  // ISSUE #17 REGRESSION: while the nameplate is still being seen, the
  // confirmed name must stay in the overlay output on every round.
  for (let r = 3; r <= 5; r++) {
    assert.deepStrictEqual(namesOf(out[r]), ["synthpilota"],
      `round ${r + 1}: confirmed name must stay in the overlay output while still seen`);
  }
  console.log("supervisor: moving plate confirms and stays in output: ok");
}

// --- 2. STILL plate (live stream over a static picture) ---
{
  const sup = makeSupervisor();
  const out = [];
  for (let r = 1; r <= 5; r++) {
    sup.advance();
    out.push(sup.round(frameAt(r), plateReply("SynthPilotB", 800, 400), { width: FRAME_W, height: FRAME_H }));
  }
  assert.deepStrictEqual(namesOf(out[0]), [], "round 1: not confirmed yet");
  assert.deepStrictEqual(namesOf(out[1]), [], "round 2: not confirmed yet");
  for (let r = 2; r <= 4; r++) {
    assert.deepStrictEqual(namesOf(out[r]), ["synthpilotb"],
      `round ${r + 1}: still-plate name must stay in output (was: one round only)`);
  }
  console.log("supervisor: still plate confirms and stays in output: ok");
}

// --- 3. Nameplate leaves the screen: name must leave the output ---
{
  const sup = makeSupervisor();
  const out = [];
  for (let r = 1; r <= 4; r++) {
    sup.advance();
    out.push(sup.round(frameAt(r), plateReply("SynthPilotC", 700, 300), { width: FRAME_W, height: FRAME_H }));
  }
  assert.deepStrictEqual(namesOf(out[3]), ["synthpilotc"], "confirmed before it leaves");
  // Retention must not leak: a single missed frame holds briefly (#24),
  // and once the hold window elapses without seeing the plate, it clears.
  sup.advance();
  const held = sup.round(frameAt(9), { type: "result", items: [] }, { width: FRAME_W, height: FRAME_H });
  assert.deepStrictEqual(namesOf(held), ["synthpilotc"], "single missed frame holds callout (#24)");
  sup.advance(supervisor.DEFAULT_HOLD_MS + 500);
  const gone = sup.round(frameAt(10), { type: "result", items: [] }, { width: FRAME_W, height: FRAME_H });
  assert.deepStrictEqual(namesOf(gone), [], "plate that left the screen must clear from output");
  console.log("supervisor: plate that leaves is cleared from output: ok");
}

// --- 4. TWO nameplates at once (the multi-player screenshot case) ---
{
  const sup = makeSupervisor();
  const out = [];
  for (let r = 1; r <= 4; r++) {
    sup.advance();
    const reply = {
      type: "result",
      items: [
        { name: "SynthPilotD", x: 500 + r, y: 300, w: 150, h: 40, score: 0.9, rows: 1, name_top: 290, dist_right: 1110 },
        { name: "SynthPilotE", x: 1200, y: 600 + r, w: 120, h: 30, score: 0.8, rows: 1, name_top: 590, dist_right: 1110 },
      ],
    };
    out.push(sup.round(frameAt(r), reply, { width: FRAME_W, height: FRAME_H }));
  }
  assert.deepStrictEqual(namesOf(out[0]), [], "round 1: nothing confirmed yet");
  assert.deepStrictEqual(namesOf(out[2]), ["synthpilotd", "synthpilote"], "round 3: both plates confirm");
  assert.deepStrictEqual(namesOf(out[3]), ["synthpilotd", "synthpilote"], "round 4: both stay in output");
  console.log("supervisor: two nameplates confirm and both stay: ok");
}

// --- 5. confirm.js: confirmed plate reports "confirmed-seen" afterwards ---
{
  const states = new Map();
  const policy = new confirm.ReadPolicy();
  const events = [];
  for (let i = 0; i < 4; i++) {
    const results = confirm.confirmFromTags(
      [{ handle: "SynthPilotF", x: 0.5, y: 0.5, w: 0.08, h: 0.02, frameMs: 50000 + i * 100 }],
      states, policy, 50000 + i * 100
    );
    events.push(results[0].event);
  }
  assert.deepStrictEqual(events, ["none", "none", "confirmed", "confirmed-seen"],
    "reads after confirmation must keep reporting the confirmed plate");
  assert.strictEqual(states.size, 1, "one plate for one nameplate");
  const last = confirm.confirmFromTags(
    [{ handle: "SynthPilotF", x: 0.51, y: 0.5, w: 0.08, h: 0.02, frameMs: 50500 }],
    states, policy, 50500
  );
  assert.strictEqual(last[0].event, "confirmed-seen");
  assert.strictEqual(last[0].output.name, "SynthPilotF", "confirmed name stays stable");
  assert.strictEqual(last[0].output.confidence, "confirmed");
  console.log("confirm: confirmed-seen event keeps the name flowing: ok");
}

// --- 6. confirm.js: proximity matching by handle + distance ---
{
  const states = new Map();
  const policy = new confirm.ReadPolicy();
  // A 2% drift of the frame (the plate moves in flight) is the same plate...
  confirm.confirmFromTags([{ handle: "SynthPilotG", x: 0.50, y: 0.50, w: 0.08, h: 0.02, frameMs: 60000 }], states, policy, 60000);
  confirm.confirmFromTags([{ handle: "SynthPilotG", x: 0.52, y: 0.51, w: 0.08, h: 0.02, frameMs: 60100 }], states, policy, 60100);
  assert.strictEqual(states.size, 1, "a small drift must stay the same plate");
  // ...but a 40% jump must not merge into it.
  confirm.confirmFromTags([{ handle: "SynthPilotG", x: 0.9, y: 0.5, w: 0.08, h: 0.02, frameMs: 60200 }], states, policy, 60200);
  assert.strictEqual(states.size, 2, "a far jump must not merge into the same plate");
  // Different handles never share a plate, even at the same position.
  confirm.confirmFromTags([{ handle: "SynthPilotH", x: 0.50, y: 0.50, w: 0.08, h: 0.02, frameMs: 60300 }], states, policy, 60300);
  assert.strictEqual(states.size, 3, "different handles never share a plate");
  console.log("confirm: proximity matching by handle and distance: ok");
}

// --- 7. REVIEW GAP: an UNCHANGED frame must keep the last confirmed names.
// When the captured picture is identical to the previous frame the reader is
// skipped (no new reads), but the picture has NOT changed: every plate that
// was seen is still on screen, so the confirmed names must stay in the
// overlay output instead of being cleared (issue #17 review, 2026-12-24).
{
  const sup = makeSupervisor();
  const out = [];
  let lastFrame = null;
  for (let r = 1; r <= 3; r++) {
    sup.advance();
    // Changed frames while the confirmation window fills up.
    lastFrame = frameAt(r);
    out.push(sup.round(lastFrame, plateReply("SynthPilotI", 600, 350), { width: FRAME_W, height: FRAME_H }));
  }
  assert.deepStrictEqual(namesOf(out[2]), ["synthpiloti"], "confirmed on the changed frames");
  // Now the picture freezes: the SAME frame bytes again, the reader is
  // skipped (reply null, like main.js does on an unchanged fingerprint).
  // The names must stay, not blink off.
  sup.advance();
  const u1 = sup.round(lastFrame, null, { width: FRAME_W, height: FRAME_H });
  assert.deepStrictEqual(namesOf(u1), ["synthpiloti"],
    "unchanged frame must keep the last confirmed names (was: cleared)");
  sup.advance();
  const u2 = sup.round(lastFrame, null, { width: FRAME_W, height: FRAME_H });
  assert.deepStrictEqual(namesOf(u2), ["synthpiloti"],
    "unchanged frame keeps the names on every round of a still picture");
  // The backoff still applies on unchanged frames (reading pauses).
  assert.ok(u2.delayMs > u1.delayMs || u2.delayMs >= 1000, "backoff still applies on unchanged frames");
  // When the picture changes again, the normal rounds resume and the name
  // is still there (the plate is still on screen).
  sup.advance();
  const back = sup.round(frameAt(20), plateReply("SynthPilotI", 600, 350), { width: FRAME_W, height: FRAME_H });
  assert.deepStrictEqual(namesOf(back), ["synthpiloti"], "name survives the picture changing again");
  // Issue #24: a single missed changed frame within the hold window keeps the callout;
  // once the hold window elapses without seeing the plate, it clears cleanly.
  sup.advance();
  const held = sup.round(frameAt(21), { type: "result", items: [] }, { width: FRAME_W, height: FRAME_H });
  assert.deepStrictEqual(namesOf(held), ["synthpiloti"], "single missed frame holds confirmed callout");
  sup.advance(supervisor.DEFAULT_HOLD_MS + 500);
  const gone = sup.round(frameAt(22), { type: "result", items: [] }, { width: FRAME_W, height: FRAME_H });
  assert.deepStrictEqual(namesOf(gone), [], "a changed frame without the plate clears it after hold window");
  console.log("supervisor: unchanged frame keeps confirmed names: ok");
}

// --- 8. Stopped plates still drop out (stop rule unchanged) ---
{
  const states = new Map();
  const policy = new confirm.ReadPolicy(
    confirm.defaultPipelineSettings(),
    (name) => (name === "BADNAME" ? confirm.NameClass.Excluded : confirm.NameClass.Valid)
  );
  let stopped = false;
  for (let i = 0; i < 3; i++) {
    const results = confirm.confirmFromTags(
      [{ handle: "BADNAME", x: 0.3 + i * 0.001, y: 0.3, w: 0.08, h: 0.02, frameMs: 70000 + i * 100 }],
      states, policy, 70000 + i * 100
    );
    if (results[0].event === "stopped") stopped = true;
  }
  assert.strictEqual(stopped, true, "excluded reads still stop the plate");
  console.log("confirm: stop rule still works: ok");
}

console.log("# done test_hud17_nameplate_retention.js");
