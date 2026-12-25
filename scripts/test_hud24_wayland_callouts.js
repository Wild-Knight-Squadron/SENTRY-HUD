// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #24 (v0.1.5): on-screen name + org callouts on
 * KDE Plasma Wayland (3440x1440).
 *
 * Covers:
 * 1. Per-plate callout hold window in reader-supervisor.js: a single missed
 *    or flickered changed frame keeps the confirmed plate at its last known
 *    position until holdMs expires; new reads update its position; 1-char
 *    OCR jitter at the same screen position refreshes the held plate.
 * 2. Per-round stats: { confirmedRead, heldCount, sentCount }.
 * 3. "Show name tags in the overlay" toggle: sentry-overlay-ui.render()
 *    honors cfg.enabled === false (hides positional tags) and overlay.js
 *    wires widgetCfg.enabled through renderCfg() and repaint().
 * 4. Immediate draw + monotonic sequence guard in main.js so slow async
 *    enrichment never overwrites a newer round.
 * 5. Zero-overlap positional callout layout at 3440x1440 (18px Share Tech
 *    Mono): layoutTag and placeTagNode bounding-box checks prove .sou-info
 *    never overlaps .sou-name.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const supervisor = require(path.join(root, "src", "main", "reader-supervisor.js"));
const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
const confirm = require(path.join(root, "src", "renderer", "iris-reader", "confirm.js"));
const ui = require(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));

const FRAME_W = 3440;
const FRAME_H = 1440;
const BASE = new Uint8Array(640 * 360 * 3);
for (let i = 0; i < BASE.length; i += 97) BASE[i] = ((i * 29) & 0xff) ^ 0x3c;

function frameAt(round) {
  const f = new Uint8Array(BASE);
  f[0] = (round + 1) & 0xff;
  return f;
}

function plateReply(handle, px, py) {
  return {
    type: "result",
    items: [{ name: handle, x: px, y: py, w: 220, h: 42, score: 0.92, rows: 1, name_top: py - 10, dist_right: px + 220 }],
  };
}

// --- 1. Per-plate hold window & position-based jitter tracking ---
{
  let nowMs = 20000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
    holdMs: 3000,
  });

  // Confirm SynthPilotAlpha in 3 changed rounds.
  let r;
  for (let i = 0; i < 3; i += 1) {
    nowMs += 200;
    r = sup.round(frameAt(i), plateReply("SYNTHPILOTALP", 1720, 720), { width: FRAME_W, height: FRAME_H });
  }
  assert.strictEqual(r.tags.length, 1, "plate confirms on round 3");
  assert.strictEqual(r.tags[0].display, "SYNTHPILOTALP");
  assert.strictEqual(r.stats.confirmedRead, 1);
  assert.strictEqual(r.stats.heldCount, 0);
  assert.strictEqual(r.stats.sentCount, 1);

  // Missed changed frame 500ms later: held at last known position (NOT wiped!).
  nowMs += 500;
  const missed = sup.round(frameAt(10), { type: "result", items: [] }, { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(missed.tags.length, 1, "missed changed frame keeps held callout");
  assert.strictEqual(missed.tags[0].display, "SYNTHPILOTALP");
  assert.strictEqual(missed.stats.confirmedRead, 0);
  assert.strictEqual(missed.stats.heldCount, 1);
  assert.strictEqual(missed.stats.sentCount, 1);

  // 1-char OCR jitter at nearby position 1000ms later refreshes the held plate & updates position.
  nowMs += 1000;
  const jittered = sup.round(frameAt(11), plateReply("SYNTHPILOTXLP", 1760, 730), { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(jittered.tags.length, 1, "1-char jitter keeps same held plate without duplication");
  assert.strictEqual(jittered.tags[0].display, "SYNTHPILOTALP");
  assert.ok(Math.abs(jittered.tags[0].x - 1760 / FRAME_W) < 0.001, "held plate follows latest position");

  // 2500ms after jitter refresh (within 3000ms holdMs): still held!
  nowMs += 2500;
  const stillHeld = sup.round(frameAt(12), { type: "result", items: [] }, { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(stillHeld.tags.length, 1, "still held within hold window after refresh");

  // 1000ms later (3500ms since last seen > 3000ms holdMs): expired cleanly.
  nowMs += 1000;
  const expired = sup.round(frameAt(13), { type: "result", items: [] }, { width: FRAME_W, height: FRAME_H });
  assert.strictEqual(expired.tags.length, 0, "callout clears cleanly after hold window expires");
  assert.strictEqual(expired.stats.sentCount, 0);
  console.log("confirm: per-plate hold window & jitter tracking: ok");
}

// --- 2. Name-tag toggle (enabled: false hides positional tags) ---
{
  const layer = { className: "", innerHTML: "", querySelectorAll: () => [] };
  const stage = {
    ownerDocument: { createElement: () => layer },
    querySelector: () => layer,
    appendChild: () => {},
  };
  const renderer = ui.create();
  const payload = {
    mode: "play",
    tags: [{ id: "synthpilotalp", display: "SYNTHPILOTALP", x: 0.5, y: 0.5, lines: [{ text: "WKS", tone: "neutral" }] }],
  };
  const shown = renderer.render(stage, payload, { width: 3440, height: 1440 }, { enabled: true });
  assert.strictEqual(shown, 1, "enabled:true renders the positional tag");
  assert.ok(layer.innerHTML.includes("SYNTHPILOTALP"));

  const hidden = renderer.render(stage, payload, { width: 3440, height: 1440 }, { enabled: false });
  assert.strictEqual(hidden, 0, "enabled:false renders zero positional tags");
  assert.strictEqual(layer.innerHTML, "", "enabled:false clears the tag layer");

  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  assert.ok(overlaySrc.includes("enabled: widgetCfg.enabled"), "overlay.js passes enabled in renderCfg");
  assert.ok(overlaySrc.includes("widgetCfg.enabled === false ? [] : tags"), "overlay.js gates repaint tags on enabled");
  console.log("confirm: name-tag toggle wiring: ok");
}

// --- 3. Async enrichment sequence guard & immediate draw in main.js ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  assert.ok(mainSrc.includes("let tagsPushSeq = 0;"), "main.js declares tagsPushSeq");
  assert.ok(mainSrc.includes("if (seq !== tagsPushSeq) return;"), "main.js discards stale async enrichment");
  assert.ok(mainSrc.includes("pushTagsToOverlay(immediateOverlayTags(tags));"), "main.js draws confirmed tags immediately");
  console.log("confirm: async enrichment sequence guard & immediate draw: ok");
}

// --- 4. Zero-overlap positional callout layout at 3440x1440 ---
{
  const HOST_UW = { width: 3440, height: 1440 };
  const t = ui.normalizeTag({
    id: "synthpilotalp",
    display: "SYNTHPILOTALP", // 13-char ALL-CAPS handle
    x: 0.5,
    y: 0.5,
    lines: [{ text: "WILD KNIGHT SQUADRON", tone: "neutral" }],
  });
  const placed = ui.layoutTag(t, HOST_UW, { anchor: "right", layout: "stacked", gapPx: 4 });
  // At 3440x1440, 18px Share Tech Mono 13-char handle needs >= 150px width.
  assert.ok(placed.nameWidth >= 150, "nameWidth accounts for 18px font at 3440x1440: got " + placed.nameWidth);
  assert.ok(placed.blockLeft >= placed.left + placed.nameWidth + placed.gap, "info box starts past name box + gap");

  // Verify placeTagNode DOM bounding-box zero-overlap guard even if font renders wider than estimate.
  const infoAttrs = {
    "data-left": String(placed.blockLeft - placed.left),
    "data-top": "0",
    "data-max-width": String(placed.blockLineWidth),
  };
  const nameNode = {
    getBoundingClientRect: () => ({ left: placed.left, top: placed.top, width: 210, height: 28 }),
  };
  const infoNode = {
    style: {},
    getAttribute: (k) => infoAttrs[k],
    getBoundingClientRect: () => ({ left: placed.left, top: placed.top, width: 170, height: 22 }),
  };
  const tagNode = {
    style: {},
    querySelectorAll: (sel) => (sel === ".sou-name" ? [nameNode] : sel === ".sou-info" ? [infoNode] : []),
  };
  ui.placeTagNode(tagNode, placed, HOST_UW);
  const appliedLeft = parseFloat(infoNode.style.left);
  assert.ok(appliedLeft >= 210 + placed.gap, "placeTagNode pushes .sou-info past actual rendered .sou-name width (" + appliedLeft + " >= " + (210 + placed.gap) + ")");

  // Verify CSS has box-sizing: border-box so padding/border never spill outside max-width.
  const cssSrc = fs.readFileSync(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.css"), "utf8");
  assert.ok(cssSrc.includes("box-sizing: border-box;"), "CSS uses border-box on .sou-name/.sou-info");
  console.log("confirm: zero-overlap callout layout at 3440x1440: ok");
}

console.log("# done test_hud24_wayland_callouts.js");
