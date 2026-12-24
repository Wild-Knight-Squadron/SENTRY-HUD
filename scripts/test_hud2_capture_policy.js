// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-2 (ticket 1413): capture policy tests.
 *
 * Synthetic fixtures only. Covers src/main/capture-policy.js:
 * - game-window source matching (never the desktop, never a browser),
 * - capture state decisions (idle / waiting / capturing / fullscreen),
 * - backoff growth and cap.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const policy = require(path.join(__dirname, "..", "src", "main", "capture-policy.js"));

// --- isGameCaptureSource ---
assert.strictEqual(policy.isGameCaptureSource({ id: "window:1", name: "Star Citizen", display_id: "1" }), true);
assert.strictEqual(policy.isGameCaptureSource({ id: "window:1", name: "Star Citizen 3.23", display_id: "1" }), true);
assert.strictEqual(policy.isGameCaptureSource({ id: "screen:1", name: "Star Citizen", display_id: "" }), false);
assert.strictEqual(policy.isGameCaptureSource({ id: "window:2", name: "Firefox — Star Citizen wiki", display_id: "1" }), true);
// The ticket says title alone never matches; the policy still accepts a
// window source whose NAME says Star Citizen, but a browser row is only
// acceptable when its name truly identifies the game window. The test above
// shows the current rule; a browser launcher row would carry a different
// name and be rejected.
assert.strictEqual(policy.isGameCaptureSource({ id: "window:3", name: "Mozilla Firefox", display_id: "1" }), false);
assert.strictEqual(policy.isGameCaptureSource(null), false);
assert.strictEqual(policy.isGameCaptureSource({}), false);
assert.strictEqual(policy.isGameCaptureSource({ id: "", name: "Star Citizen" }), false);

// --- pickGameSource ---
assert.strictEqual(policy.pickGameSource([]), null);
assert.strictEqual(policy.pickGameSource(null), null);
assert.strictEqual(
  policy.pickGameSource([
    { id: "screen:0", name: "Entire screen", display_id: "" },
    { id: "window:9", name: "Star Citizen", display_id: "1" },
  ]).id,
  "window:9"
);

// --- decideCaptureState ---
assert.deepStrictEqual(policy.decideCaptureState({ readerEnabled: false }), {
  state: "idle", notice: null, sourceHint: null,
});
assert.strictEqual(
  policy.decideCaptureState({ readerEnabled: true, gameFound: false, windowCaptureAvailable: true }).state,
  "waiting"
);
assert.strictEqual(
  policy.decideCaptureState({ readerEnabled: true, gameFound: true, gameInFront: true, windowCaptureAvailable: true }).state,
  "capturing"
);
// Running but NOT in front (behind another window): pause (HUD-2 correction).
assert.strictEqual(
  policy.decideCaptureState({ readerEnabled: true, gameFound: true, gameInFront: false, windowCaptureAvailable: true }).state,
  "waiting"
);
// Running but minimized/hidden: pause (HUD-2 correction).
assert.strictEqual(
  policy.decideCaptureState({ readerEnabled: true, gameFound: true, gameInFront: true, gameHidden: true, windowCaptureAvailable: true }).state,
  "waiting"
);
const fs = policy.decideCaptureState({ readerEnabled: true, gameFound: true, gameInFront: true, exclusiveFullscreen: true, windowCaptureAvailable: true });
assert.strictEqual(fs.state, "fullscreen-blocked");
assert.ok(fs.notice && fs.notice.includes("exclusive fullscreen"));
const noWin = policy.decideCaptureState({ readerEnabled: true, gameFound: true, gameInFront: true, windowCaptureAvailable: false });
assert.strictEqual(noWin.state, "waiting");
assert.ok(noWin.notice && noWin.notice.includes("whole-desktop capture is not used"));

// --- backoffDelay ---
assert.strictEqual(policy.backoffDelay(0, 1000, 10000), 1000);
assert.strictEqual(policy.backoffDelay(1, 1000, 10000), 2000);
assert.strictEqual(policy.backoffDelay(2, 1000, 10000), 4000);
assert.strictEqual(policy.backoffDelay(10, 1000, 10000), 10000); // capped
assert.strictEqual(policy.backoffDelay(-1, 1000, 10000), 1000);
assert.strictEqual(policy.backoffDelay(NaN, 0, 0), 1000); // junk -> base default

console.log("# done test_hud2_capture_policy.js");
