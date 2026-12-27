// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #36 (v0.1.6): port of reviewed #24 (bed4495) onto
 * the combined v0.1.6 branch (3235ba7).
 *
 * The only merge conflict was in sentry-overlay-ui.js layoutTag(): the
 * combined branch widens the name box by the avatar strip (#26) while #24
 * makes name metrics host-aware for zero-overlap callouts at 3440x1440.
 * This test pins the resolved result: BOTH the avatar strip and the
 * host-aware #24 metrics must hold, or the callouts either overlap
 * (.sou-info on .sou-name) or clip the avatars.
 *
 * SENTRY-HUD-Source#42: the avatar size default moved from the never-applied
 * 18 px to 42 px rendered (25% of the ~167 px intrinsic draw) and the size
 * now comes from the render config (cfg.avatarPx, default 42). The strip
 * and zero-overlap checks below stay meaningful at the new size.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const root = path.join(__dirname, "..");
const ui = require(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));

const AV = "data:image/png;base64,AAAA";

function tag(withAvatars) {
  const t = {
    id: "synthpilotalp",
    display: "SYNTHPILOTALP", // 13-char ALL-CAPS handle (same as the #24 test)
    x: 0.5,
    y: 0.5,
    lines: [{ text: "WILD KNIGHT SQUADRON", tone: "neutral" }],
  };
  if (withAvatars) {
    t.playerAvatar = AV;
    t.orgAvatar = AV;
  }
  return ui.normalizeTag(t);
}

const HOST_1440 = { width: 3440, height: 1440 };
const HOST_1080 = { width: 1920, height: 1080 };

// --- 1. #24 host-aware name metrics preserved on the combined branch ---
{
  const placed = ui.layoutTag(tag(false), HOST_1440, { anchor: "right", layout: "stacked", gapPx: 4 });
  // 1440p -> 18px font: 13 chars * 18 * 0.66 = 154.44 -> ceil 155 + 18 = 173.
  assert.strictEqual(placed.nameWidth, 173, "1440p no-avatar nameWidth is the host-aware #24 value");
  // #24 formula: max(NAME_LINE_HEIGHT, ceil(fontPx * 1.25) + 6) = max(20, 29).
  assert.strictEqual(placed.nameHeight, 29, "1440p nameHeight uses the #24 font-height formula");
  // Same tag at 1080p -> 15.12px font -> 13 * 9.9792 = 129.7 -> ceil 130 + 18 = 148.
  const placed1080 = ui.layoutTag(tag(false), HOST_1080, { anchor: "right", layout: "stacked", gapPx: 4 });
  assert.strictEqual(placed1080.nameWidth, 148, "1080p nameWidth follows the host height (host-aware)");
  assert.ok(placed.nameWidth > placed1080.nameWidth, "wider host gets the wider name box (no fixed width)");
  console.log("confirm: hud36 #24 host-aware name metrics preserved: ok");
}

// --- 2. #26 avatar strip preserved in the same name box ---
{
  const plain = ui.layoutTag(tag(false), HOST_1440, { anchor: "right", layout: "stacked", gapPx: 4 });
  const both = ui.layoutTag(tag(true), HOST_1440, { anchor: "right", layout: "stacked", gapPx: 4 });
  assert.ok(both.hasPlayerAv && both.hasOrgAv, "both avatars flagged in the placed tag");
  assert.strictEqual(both.avatarPx, 42, "#42 default avatar size (42 px rendered)");
  assert.strictEqual(both.avatarGap, 4, "avatar gap kept from the combined branch");
  // Strip = (42 + 4) per avatar; name box = #24 base + strip.
  const STRIP = 2 * (both.avatarPx + both.avatarGap);
  assert.strictEqual(both.nameWidth, plain.nameWidth + STRIP, "avatar strip widens the #24 name box");
  assert.strictEqual(both.nameHeight, plain.nameHeight, "nameHeight is avatar-independent (same #24 formula)");
  // One avatar only: exactly one strip segment.
  const one = ui.normalizeTag({ id: "a", display: "SYNTHPILOTALP", x: 0.5, y: 0.5, lines: [], playerAvatar: AV });
  const placedOne = ui.layoutTag(one, HOST_1440, { anchor: "right", layout: "stacked", gapPx: 4 });
  assert.strictEqual(placedOne.nameWidth, plain.nameWidth + both.avatarPx + both.avatarGap, "one avatar adds one strip");
  assert.ok(!placedOne.hasOrgAv, "no org avatar flag when only player avatar set");
  console.log("confirm: hud36 #26 avatar strip preserved with #24 metrics: ok");
}

// --- 3. Info block still lands clear of the (widened) name box ---
{
  const placed = ui.layoutTag(tag(true), HOST_1440, { anchor: "right", layout: "stacked", gapPx: 4 });
  assert.ok(placed.blockLeft >= placed.left + placed.nameWidth + placed.gap,
    "info box starts past the avatar-widened name box + gap (zero-overlap)");
  // 1440p info line width: 20 chars * 14.4 * 0.58 = 167.04 -> ceil 168 + 18 = 186.
  assert.strictEqual(placed.blockLineWidth, 186, "info block width is host-aware (#24) at 1440p");
  console.log("confirm: hud36 zero-overlap holds with the avatar-widened box: ok");
}

console.log("# done test_hud36_combined_wayland_avatars.js");
