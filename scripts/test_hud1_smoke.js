// SPDX-License-Identifier: GPL-3.0-only
/*
 * Smoke test for the pure SENTRY-HUD helpers (HUD-1 scaffold, ticket 1412).
 *
 * Covers: game-window matching/geometry (game-window.js), window mode and
 * click-through policy (window-policy.js), and the drop-in overlay module
 * (packages/sentry-overlay-ui/sentry-overlay-ui.js). Synthetic fixtures only
 * (SynthPilotA/SynthPilotB); no network, no Electron, no Star Citizen data.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const gameWindow = require(path.join(__dirname, "..", "src", "main", "game-window.js"));
const policy = require(path.join(__dirname, "..", "src", "main", "window-policy.js"));
const ui = require(path.join(__dirname, "..", "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));

// --- game window matching ---
assert.strictEqual(gameWindow.isStarCitizenWindow({ processName: "C:/RSI/StarCitizen.exe" }), true);
assert.strictEqual(gameWindow.isStarCitizenWindow({ processName: "StarCitizen" }), true);
assert.strictEqual(gameWindow.isStarCitizenWindow({ windowClass: "SDL_app" }), true);
assert.strictEqual(gameWindow.isStarCitizenWindow({ windowClass: "sdl_app", processName: "" }), true);
// Title alone never matches, even a browser with a game-looking title.
assert.strictEqual(gameWindow.isStarCitizenWindow({ title: "Star Citizen", windowClass: "firefox" }), false);
assert.strictEqual(gameWindow.isStarCitizenWindow({ title: "Star Citizen wiki", processName: "chrome.exe" }), false);
assert.strictEqual(gameWindow.isStarCitizenWindow(null), false);
assert.strictEqual(gameWindow.isStarCitizenWindow({}), false);

// --- geometry ---
assert.deepStrictEqual(
  gameWindow.overlayBoundsForGameRect({ x: 10.4, y: 20.6, width: 1280.2, height: 720.7 }),
  { x: 10, y: 21, width: 1280, height: 721 }
);
assert.strictEqual(gameWindow.overlayBoundsForGameRect(null), null);
assert.strictEqual(gameWindow.overlayBoundsForGameRect({ x: 0, y: 0, width: 0, height: 100 }), null);
assert.strictEqual(
  gameWindow.overlayVisible({ attached: true, bounds: { x: 0, y: 0, width: 800, height: 600 } }),
  true
);
assert.strictEqual(gameWindow.overlayVisible({ attached: false, bounds: { x: 0, y: 0, width: 800, height: 600 } }), false);
assert.strictEqual(gameWindow.overlayVisible({ attached: true, bounds: null }), false);
assert.strictEqual(gameWindow.overlayVisible(null), false);

// --- mode / click-through policy ---
assert.strictEqual(policy.normalizeMode("interact"), "interact");
assert.strictEqual(policy.normalizeMode("play"), "play");
assert.strictEqual(policy.normalizeMode("garbage"), "play");
assert.strictEqual(policy.overlayTakesMouse("interact"), true);
assert.strictEqual(policy.overlayTakesMouse("play"), false);
assert.strictEqual(policy.overlayTakesMouse("yes"), false);
assert.strictEqual(policy.overlayIgnoreMouseOptions("play").ignore, true);
assert.strictEqual(policy.overlayIgnoreMouseOptions("interact").ignore, false);
assert.strictEqual(policy.lookupWindowsVisible("play"), false);
assert.strictEqual(policy.lookupWindowsVisible("interact"), true);

// --- drop-in overlay module ---
assert.strictEqual(typeof ui.create, "function");
assert.strictEqual(typeof ui.normalizeTag, "function");

const synthTag = { id: "t1", display: "SynthPilotA", x: 0.5, y: 0.25, tone: "good", lines: [{ text: "Rep 80", tone: "good" }] };
const norm = ui.normalizeTag(synthTag);
assert.strictEqual(norm.name, "SynthPilotA");
assert.strictEqual(norm.tone, "good");
assert.strictEqual(norm.lines.length, 1);
assert.strictEqual(ui.normalizeTag({ display: "" }), null);
assert.strictEqual(ui.normalizeTag({ display: "X", x: 1.5, y: 0 }), null);
assert.strictEqual(ui.normalizeTag(null), null);
assert.strictEqual(ui.escapeHtml('<a b&c>'), "&lt;a b&amp;c&gt;");

// Stub host: render counts and clamps, never throws.
function makeStage() {
  const layer = { innerHTML: "", parentNode: null, className: "", appendChild() {} };
  const stage = {
    ownerDocument: {
      createElement() {
        const el = { innerHTML: "", parentNode: stage, className: "", appendChild() {} };
        return el;
      },
    },
    appendChild(el) { layer.parentNode = el; },
  };
  return { stage, layer };
}
const inst = ui.create();
const host = { width: 1920, height: 1080 };
const s1 = makeStage();
const drawn = inst.render(s1.stage, { mode: "play", tags: [synthTag, { display: "SynthPilotB", x: 0.1, y: 0.9 }] }, host);
assert.strictEqual(drawn, 2);
const s2 = makeStage();
assert.strictEqual(inst.render(s2.stage, { tags: null }, host), 0);
assert.strictEqual(inst.render(s2.stage, null, null), 0);
inst.clear();

console.log("# done test_hud1_smoke.js");
