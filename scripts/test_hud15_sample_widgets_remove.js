// SPDX-License-Identifier: GPL-3.0-only
/*
 * Regression test for SENTRY-HUD-Source#15: remove the sample widgets
 * shown in interact mode.
 *
 * The drop-in overlay module used to draw two made-up contacts widgets
 * (SynthPilotA "Sample widget" / SynthPilotB "Drag to arrange") on top of
 * the payload tags in interact mode. They are removed: both modes now
 * draw only the payload tags, arrangement uses the real contacts and
 * filter-list widgets.
 *
 * Synthetic fixtures only. No network, no Electron, no Star Citizen data.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const uiPath = path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js");
const ui = require(uiPath);

// --- 1. The module surface no longer carries the sample fixtures ---
{
  assert.strictEqual(ui.SAMPLE_TAGS, undefined, "SAMPLE_TAGS must not be exported anymore");
  const src = fs.readFileSync(uiPath, "utf8");
  assert.ok(src.indexOf("SAMPLE_TAGS") === -1, "no SAMPLE_TAGS reference may remain in the module");
  assert.ok(src.indexOf("sample-synthpilota") === -1, "the sample tag ids must be gone from the module");
  assert.ok(src.indexOf("sample-synthpilotp") === -1, "the sample tag ids must be gone from the module");
  assert.ok(src.indexOf("Sample widget") === -1, "the sample label text must be gone from the module");
  assert.ok(src.indexOf("Drag to arrange") === -1, "the sample label text must be gone from the module");
  console.log("# block 1: module surface carries no sample fixtures: ok");
}

// --- 2. Interact mode draws only the payload tags (the requested change) ---
{
  const live = [
    { id: "t1", display: "SynthPilotA", x: 0.5, y: 0.25 },
    { id: "t2", display: "SynthPilotB", x: 0.7, y: 0.6 },
  ];
  const s = { ownerDocument: { createElement: () => ({ innerHTML: "", parentNode: null, className: "", appendChild() {} }) }, appendChild() {} };
  const inst = ui.create();
  const host = { width: 1920, height: 1080 };
  const drawn = inst.render(s, { mode: "interact", tags: live }, host);
  assert.strictEqual(drawn, live.length, "interact mode must draw exactly the payload tags");
  const sPlay = { ownerDocument: { createElement: () => ({ innerHTML: "", parentNode: null, className: "", appendChild() {} }) }, appendChild() {} };
  const instPlay = ui.create();
  const drawnPlay = instPlay.render(sPlay, { mode: "play", tags: live }, host);
  assert.strictEqual(drawnPlay, live.length, "play mode must draw exactly the payload tags");
  console.log("# block 2: both modes draw only the payload tags: ok");
}

// --- 3. An empty interact-mode render stays empty (nothing fills the stage) ---
{
  const s = { ownerDocument: { createElement: () => ({ innerHTML: "", parentNode: null, className: "", appendChild() {} }) }, appendChild() {} };
  const inst = ui.create();
  const drawn = inst.render(s, { mode: "interact", tags: [] }, { width: 1920, height: 1080 });
  assert.strictEqual(drawn, 0, "an empty interact payload must draw nothing");
  const drawnJunk = inst.render(s, { mode: "interact" }, { width: 1920, height: 1080 });
  assert.strictEqual(drawnJunk, 0, "a missing tags array must draw nothing");
  console.log("# block 3: empty interact-mode render stays empty: ok");
}

// --- 4. The interact drag surface still works on real payload tags ---
{
  const uiMod = require(uiPath);
  const layer = {
    innerHTML: "",
    parentNode: null,
    className: "",
    appendChild() {},
    querySelectorAll() { return []; },
  };
  const stage = { ownerDocument: { createElement: () => layer }, appendChild() {} };
  const tags = [{ id: "t1", display: "SynthPilotA", x: 0.5, y: 0.5 }];
  const drawn = uiMod.create().render(stage, { mode: "interact", tags }, { width: 1000, height: 600 }, {});
  assert.strictEqual(drawn, 1);
  assert.ok(layer.innerHTML.indexOf('data-draggable="1"') !== -1, "interact-mode tags must stay draggable");
  assert.ok(layer.innerHTML.indexOf('data-id="t1"') !== -1, "the payload tag must be drawn");
  // Play mode: no draggable marks (unchanged behavior).
  const layerPlay = { innerHTML: "", parentNode: null, className: "", appendChild() {}, querySelectorAll() { return []; } };
  const stagePlay = { ownerDocument: { createElement: () => layerPlay }, appendChild() {} };
  uiMod.create().render(stagePlay, { mode: "play", tags }, { width: 1000, height: 600 }, {});
  assert.ok(layerPlay.innerHTML.indexOf("data-draggable") === -1, "play-mode tags must stay inert");
  console.log("# block 4: interact drag surface unchanged on real tags: ok");
}

// --- 5. The host comments no longer claim sample widgets are drawn ---
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  assert.ok(overlaySrc.indexOf("draws the sample contacts widgets") === -1, "overlay.js must not claim it draws sample widgets");
  const readme = fs.readFileSync(path.join(root, "packages", "sentry-overlay-ui", "README.md"), "utf8");
  assert.ok(readme.indexOf("draws the sample contacts widgets") === -1, "the module README must not claim sample widgets are drawn");
  console.log("# block 5: host docs/comments retargeted: ok");
}

console.log("# done test_hud15_sample_widgets_remove.js");