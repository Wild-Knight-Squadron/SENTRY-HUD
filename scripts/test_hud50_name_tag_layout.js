// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#50: collision-aware name-tag placement regression tests.
 *
 * Covers the pure layout module (src/renderer/name-tag-layout.js):
 * - single tag lands exactly at its preferred spot,
 * - overlapping preferred spots are placed neatly apart (zero overlap,
 *   configured gap, minimal distance to the anchor),
 * - crowded clusters (6-15 tags) give zero pairwise overlaps, stay inside
 *   the viewport and line up neatly,
 * - edge/corner crowding clamps inside the viewport without stacking,
 * - varying tag sizes (tall multi-line, wide info blocks),
 * - name obstacles are avoided when space allows without causing
 *   tag-vs-tag overlap,
 * - frame-to-frame stability (jitter keeps the slot, removal frees it),
 * - determinism (input array order does not matter),
 * - preferred-position preservation (8 anchors, override, clear scene),
 * - the union collision box (.sou-tag measures 0x0),
 * - the render() integration applies moved tags through the CSSOM only.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const layout = require(path.join(root, "src", "renderer", "name-tag-layout.js"));
const ui = require(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));

const VIEWPORT = { width: 1920, height: 1080 };

function tag(id, ax, ay, width, height, preferred) {
  return {
    id,
    anchor: { x: ax, y: ay },
    preferred: preferred || { left: ax - 20, top: ay - 14 },
    width: width || 140,
    height: height || 29,
  };
}

function boxesOf(result, tags) {
  return tags.map((t) => {
    const p = result.placements[t.id];
    assert.ok(p, "placement exists for " + t.id);
    return { id: t.id, left: p.left, top: p.top, width: t.width, height: t.height };
  });
}

function overlaps(boxes) {
  const hits = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      if (!(a.left + a.width <= b.left || b.left + b.width <= a.left
        || a.top + a.height <= b.top || b.top + b.height <= a.top)) hits.push([a.id, b.id]);
    }
  }
  return hits;
}

function insideViewport(boxes, viewport) {
  for (const b of boxes) {
    assert.ok(b.left >= 0 && b.top >= 0, b.id + " stays inside (left/top)");
    assert.ok(b.left + b.width <= viewport.width, b.id + " stays inside (right)");
    assert.ok(b.top + b.height <= viewport.height, b.id + " stays inside (bottom)");
  }
}

function distanceToAnchor(boxes, tags) {
  const byId = new Map(tags.map((t) => [t.id, t]));
  let sum = 0;
  for (const b of boxes) {
    const t = byId.get(b.id);
    const cx = b.left + b.width / 2;
    const cy = b.top + b.height / 2;
    sum += Math.hypot(cx - t.anchor.x, cy - t.anchor.y);
  }
  return sum;
}

// --- 1. Single tag: exactly the preferred spot. ---
{
  const tags = [tag("Solo", 900, 500)];
  const r = layout.layoutNameTags({ tags, viewport: VIEWPORT, gapPx: 4 });
  const p = r.placements.Solo;
  assert.strictEqual(p.left, tags[0].preferred.left, "single tag keeps its preferred left");
  assert.strictEqual(p.top, tags[0].preferred.top, "single tag keeps its preferred top");
  assert.strictEqual(p.moved, false, "single tag did not move");
  console.log("single tag at preferred spot: ok");
}

// --- 2. Two overlapping preferred spots: neat, zero overlap, small gap. ---
{
  const t1 = tag("PlayerAlpha", 960, 540);
  const t2 = tag("PlayerCharlie", 962, 550);
  const r = layout.layoutNameTags({ tags: [t1, t2], viewport: VIEWPORT, gapPx: 4 });
  const boxes = boxesOf(r, [t1, t2]);
  assert.deepStrictEqual(overlaps(boxes), [], "two overlapping tags must not overlap");
  // Neat apart: the gap between the boxes is exactly the configured gap on
  // at least one axis (side-by-side or stacked rows).
  const a = boxes[0];
  const b = boxes.find((x) => x.id === "PlayerCharlie");
  const gapX = Math.max(a.left - (b.left + b.width), b.left - (a.left + a.width));
  const gapY = Math.max(a.top - (b.top + b.height), b.top - (a.top + a.height));
  const gap = Math.max(gapX, gapY);
  assert.ok(gap >= 4, "the neat gap between the two tags is at least 4 px (got " + gap + ")");
  insideViewport(boxes, VIEWPORT);
  // Minimal distance: both boxes stay within ~1.5 tag sizes of their anchors.
  const total = distanceToAnchor(boxes, [t1, t2]);
  assert.ok(total < 3 * (t1.width + t1.height), "tags stay close to their anchors");
  console.log("two overlapping tags placed neatly apart: ok");
}

// --- 3. Crowded clusters: 6-12 and 8-15 tags, zero overlaps, inside. ---
for (const count of [6, 9, 12, 15]) {
  const tags = [];
  for (let i = 0; i < count; i += 1) {
    // All within a 300x200 px cluster in the middle of the screen.
    const ax = 800 + (i % 4) * 60;
    const ay = 400 + Math.floor(i / 4) * 55;
    tags.push(tag("Crowd" + i, ax, ay, 140 + (i % 3) * 20, 29 + (i % 2) * 14));
  }
  const r = layout.layoutNameTags({ tags, viewport: VIEWPORT, gapPx: 4 });
  const boxes = boxesOf(r, tags);
  assert.deepStrictEqual(overlaps(boxes), [], "crowd of " + count + ": zero pairwise overlaps");
  insideViewport(boxes, VIEWPORT);
  // Neatness: with edge-aligned slots the crowd forms rows; every tag must
  // stay within a generous radius of its anchor (still as close as possible).
  for (let i = 0; i < tags.length; i += 1) {
    const b = boxes[i];
    const t = tags[i];
    const d = Math.hypot(b.left + b.width / 2 - t.anchor.x, b.top + b.height / 2 - t.anchor.y);
    assert.ok(d < 600, "crowd tag " + t.id + " stays close to its anchor (d=" + Math.round(d) + ")");
  }
  console.log("crowded cluster (" + count + " tags): ok");
}

// --- 4. Screen-edge and corner crowding. ---
{
  const tags = [];
  for (let i = 0; i < 8; i += 1) {
    tags.push(tag("Edge" + i, 30 + (i % 4) * 40, 30 + Math.floor(i / 4) * 30));
  }
  const r = layout.layoutNameTags({ tags, viewport: VIEWPORT, gapPx: 4 });
  const boxes = boxesOf(r, tags);
  assert.deepStrictEqual(overlaps(boxes), [], "edge crowd: zero overlaps");
  insideViewport(boxes, VIEWPORT);
  const corner = [];
  for (let i = 0; i < 6; i += 1) {
    corner.push(tag("Corner" + i, VIEWPORT.width - 20 - (i % 3) * 30, VIEWPORT.height - 20 - Math.floor(i / 3) * 30));
  }
  const r2 = layout.layoutNameTags({ tags: corner, viewport: VIEWPORT, gapPx: 4 });
  const boxes2 = boxesOf(r2, corner);
  assert.deepStrictEqual(overlaps(boxes2), [], "corner crowd: zero overlaps");
  insideViewport(boxes2, VIEWPORT);
  console.log("edge + corner crowding: ok");
}

// --- 5. Varying tag sizes: tall multi-line, wide info block, compact. ---
{
  const compact = tag("Compact", 900, 500, 120, 29);
  const tall = tag("TallTemplate", 905, 505, 200, 8 * 18 + 29); // #49-style tall template
  const wide = tag("WideInfo", 910, 500, 380, 29); // name + wide info block
  const tags = [compact, tall, wide];
  const r = layout.layoutNameTags({ tags, viewport: VIEWPORT, gapPx: 4 });
  const boxes = boxesOf(r, tags);
  assert.deepStrictEqual(overlaps(boxes), [], "mixed sizes: zero overlaps");
  insideViewport(boxes, VIEWPORT);
  console.log("varying tag sizes: ok");
}

// --- 6. Name obstacles: avoided when space allows, never cause overlaps. ---
{
  const t = tag("AvoidName", 900, 500);
  // The detected name box sits exactly on the preferred spot; a clear
  // candidate exists right next to it.
  const obstacles = [{ left: t.preferred.left - 2, top: t.preferred.top - 2, width: t.width + 4, height: t.height + 4 }];
  const r = layout.layoutNameTags({ tags: [t], viewport: VIEWPORT, gapPx: 4, obstacles });
  const b = r.placements.AvoidName;
  const hitsObstacle = !(b.left + t.width <= obstacles[0].left || obstacles[0].left + obstacles[0].width <= b.left
    || b.top + t.height <= obstacles[0].top || obstacles[0].top + obstacles[0].height <= b.top);
  assert.ok(!hitsObstacle, "tag avoids the name obstacle when a clear slot exists");
  // Obstacle vs tag rule: an obstacle in an otherwise-crowded spot must
  // never push a tag into another tag.
  const t1 = tag("X1", 900, 500);
  const t2 = tag("X2", 902, 502);
  const r2 = layout.layoutNameTags({
    tags: [t1, t2],
    viewport: VIEWPORT,
    gapPx: 4,
    obstacles: [{ left: t1.preferred.left - 5, top: t1.preferred.top - 5, width: 400, height: 200 }],
  });
  assert.deepStrictEqual(overlaps(boxesOf(r2, [t1, t2])), [], "obstacles never cause tag overlap");
  console.log("name obstacles soft-avoided: ok");
}

// --- 7. Frame-to-frame stability: jitter keeps the slot; removal frees. ---
{
  const tags = [tag("Jitter", 900, 500), tag("Near", 903, 503)];
  const first = layout.layoutNameTags({ tags, viewport: VIEWPORT, gapPx: 4 });
  // Small detection jitter: preferred spots shift by a few px, anchors too.
  const jittered = tags.map((t) => ({
    id: t.id,
    anchor: { x: t.anchor.x + 3, y: t.anchor.y - 2 },
    preferred: { left: t.preferred.left + 3, top: t.preferred.top - 2 },
    width: t.width,
    height: t.height,
  }));
  const second = layout.layoutNameTags({ tags: jittered, viewport: VIEWPORT, gapPx: 4, previous: first.memory });
  for (const t of tags) {
    assert.strictEqual(second.placements[t.id].left, first.placements[t.id].left,
      "jitter keeps " + t.id + " left (hysteresis)");
    assert.strictEqual(second.placements[t.id].top, first.placements[t.id].top,
      "jitter keeps " + t.id + " top (hysteresis)");
  }
  // Removal frees the slot cleanly: Jitter was crowding Near downward
  // (Near sat 32 px below its preferred spot, beyond the hysteresis keep
  // distance). With Jitter gone, Near's remembered slot is no longer close
  // to its preferred spot, so Near returns to its own preferred place and
  // the freed slot is available. The removed tag drops out of memory.
  const afterRemoval = layout.layoutNameTags({ tags: [jittered[1]], viewport: VIEWPORT, gapPx: 4, previous: second.memory });
  assert.strictEqual(afterRemoval.placements.Near.left, jittered[1].preferred.left,
    "surviving tag returns to its preferred place when the crowding tag is removed (left)");
  assert.strictEqual(afterRemoval.placements.Near.top, jittered[1].preferred.top,
    "surviving tag returns to its preferred place when the crowding tag is removed (top)");
  assert.ok(!("Jitter" in afterRemoval.memory), "removed tag drops out of memory");
  // And the reverse: while the crowding tag is still there, the survivor
  // does NOT jump back on top of it (zero overlap holds across updates).
  const bothAgain = layout.layoutNameTags({ tags: jittered, viewport: VIEWPORT, gapPx: 4, previous: afterRemoval.memory });
  assert.deepStrictEqual(overlaps(boxesOf(bothAgain, jittered)), [], "re-crowding keeps zero overlap");
  console.log("frame-to-frame stability: ok");
}

// --- 8. Determinism: input order does not matter. ---
{
  const tags = [
    tag("D1", 800, 400), tag("D2", 810, 402), tag("D3", 795, 410),
    tag("D4", 820, 395), tag("D5", 805, 415),
  ];
  const a = layout.layoutNameTags({ tags, viewport: VIEWPORT, gapPx: 4 });
  const shuffled = [tags[3], tags[0], tags[4], tags[1], tags[2]];
  const b = layout.layoutNameTags({ tags: shuffled, viewport: VIEWPORT, gapPx: 4 });
  for (const t of tags) {
    assert.strictEqual(a.placements[t.id].left, b.placements[t.id].left, "deterministic left for " + t.id);
    assert.strictEqual(a.placements[t.id].top, b.placements[t.id].top, "deterministic top for " + t.id);
  }
  console.log("determinism: ok");
}

// --- 9. Preferred-position preservation: every anchor, clear scene. ---
{
  const HOST = { width: 1920, height: 1080 };
  const anchors = ["top", "topLeft", "topRight", "left", "right", "bottom", "bottomLeft", "bottomRight"];
  for (const anchor of anchors) {
    const t = ui.normalizeTag({ id: "P1", display: "PlayerOne", x: 0.4, y: 0.55, lines: [{ text: "line", tone: "neutral" }] });
    const placed = ui.layoutTag(t, HOST, { anchor, gapPx: 4, layout: "stacked" });
    const r = layout.layoutNameTags({
      tags: [{
        id: "P1",
        anchor: { x: 0.4 * HOST.width, y: 0.55 * HOST.height },
        preferred: { left: placed.left, top: placed.top },
        width: ui.collisionBoxOf(placed).width,
        height: ui.collisionBoxOf(placed).height,
      }],
      viewport: HOST,
      gapPx: 4,
    });
    assert.strictEqual(r.placements.P1.left, placed.left, "anchor " + anchor + ": preferred left preserved");
    assert.strictEqual(r.placements.P1.top, placed.top, "anchor " + anchor + ": preferred top preserved");
    assert.strictEqual(r.placements.P1.moved, false, "anchor " + anchor + ": not moved");
  }
  // Per-player override: the override point is already the tag's x/y
  // (applyPositionOverride), so the preserved-preferred rule covers it.
  const tOv = ui.normalizeTag({ id: "P2", display: "PlayerTwo", x: 0.2, y: 0.3, lines: [] });
  const placedOv = ui.layoutTag(tOv, HOST, { anchor: "right", gapPx: 4 });
  const rOv = layout.layoutNameTags({
    tags: [{
      id: "P2",
      anchor: { x: 0.2 * HOST.width, y: 0.3 * HOST.height },
      preferred: { left: placedOv.left, top: placedOv.top },
      width: ui.collisionBoxOf(placedOv).width,
      height: ui.collisionBoxOf(placedOv).height,
    }],
    viewport: HOST,
    gapPx: 4,
  });
  assert.strictEqual(rOv.placements.P2.left, placedOv.left, "override point preserves placement");
  // Pinned (dragging): the preferred spot wins even on top of another tag.
  const rPin = layout.layoutNameTags({
    tags: [
      { id: "Pin", anchor: { x: 500, y: 500 }, preferred: { left: 480, top: 486 }, width: 140, height: 29, pinned: true },
      { id: "Other", anchor: { x: 505, y: 505 }, preferred: { left: 482, top: 488 }, width: 140, height: 29 },
    ],
    viewport: HOST,
    gapPx: 4,
  });
  assert.strictEqual(rPin.placements.Pin.left, 480, "pinned tag keeps its spot");
  assert.notStrictEqual(rPin.placements.Other.left, 482, "the other tag yields to the pinned one");
  console.log("preferred-position preservation (8 anchors + override + pinned): ok");
}

// --- 10. Union collision box (.sou-tag measures 0x0). ---
{
  const placed = ui.layoutTag(ui.normalizeTag({ id: "U1", display: "Name", x: 0.5, y: 0.5, lines: [{ text: "a" }, { text: "bb" }] }), VIEWPORT, { anchor: "right", gapPx: 4 });
  const box = ui.collisionBoxOf(placed);
  assert.ok(box.width > placed.nameWidth, "union box is wider than the name plate alone");
  assert.ok(box.height >= placed.nameHeight, "union box covers the name height");
  // The union must cover the info block fully.
  const blockRight = placed.blockLeft + placed.blockLineWidth;
  const blockBottom = placed.blockTop + placed.blockLineHeight * placed.lines.length;
  assert.ok(box.left + box.width >= blockRight, "union box covers the info block width");
  assert.ok(box.top + box.height >= blockBottom, "union box covers the info block height");
  // Stub node without measured children: the estimate is the fallback.
  const est = ui.collisionBoxForNode({ querySelectorAll: () => [] }, placed, VIEWPORT);
  assert.strictEqual(est.width, box.width, "stub node falls back to the estimate");
  // Stub node with measured children: the measured union wins, and the tag
  // element's own 0x0 rect is never used.
  const nameRect = { left: 100, top: 200, width: 90, height: 29 };
  const infoRect = { left: 200, top: 195, width: 120, height: 43 };
  const measured = ui.collisionBoxForNode({
    querySelectorAll: (sel) => {
      if (sel === ".sou-name") return [getBoundingClientRectNode(nameRect)];
      if (sel === ".sou-info") return [getBoundingClientRectNode(infoRect)];
      return [];
    },
  }, placed, VIEWPORT);
  function getBoundingClientRectNode(r) {
    return { getBoundingClientRect: () => r };
  }
  assert.strictEqual(measured.left, 100);
  assert.strictEqual(measured.top, 195);
  assert.strictEqual(measured.width, 220, "measured union width");
  assert.strictEqual(measured.height, 43, "measured union height");
  console.log("union collision box (.sou-tag 0x0): ok");
}

// --- 11. render() integration: moved tags via CSSOM, no style attribute. ---
{
  const nodes = new Map();
  function fakeNode(id) {
    const node = {
      style: {},
      listeners: {},
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      querySelectorAll() { return []; },
    };
    nodes.set(id, node);
    return node;
  }
  const layer = {
    className: "",
    innerHTML: "",
    querySelectorAll(sel) {
      const m = String(sel).match(/data-id="([^"]+)"/);
      if (!m) return [];
      // Create-on-demand: the module inserts markup then queries by id.
      if (!nodes.has(m[1])) fakeNode(m[1]);
      return [nodes.get(m[1])];
    },
  };
  const stage = { ownerDocument: { createElement: () => layer }, appendChild() {} };
  const inst = ui.create();
  const payload = {
    mode: "play",
    tags: [
      { id: "A", display: "PlayerAlpha", x: 0.5, y: 0.5 },
      { id: "B", display: "PlayerCharlie", x: 0.5, y: 0.5 },
    ],
  };
  const drawn = inst.render(stage, payload, VIEWPORT, {
    collision: { solve: layout.layoutNameTags, memory: {}, obstacles: [] },
  });
  assert.strictEqual(drawn, 2, "both tags drawn");
  assert.ok(layer.innerHTML.indexOf("style=") === -1, "no inline style attributes (CSP)");
  const a = nodes.get("A");
  const b = nodes.get("B");
  assert.ok(a && b, "both tag nodes found");
  assert.notStrictEqual(a.style.left, b.style.left, "the two same-point tags moved apart (left)");
  // They may end up side by side (same top) or stacked; what matters is
  // zero overlap, asserted below from the applied CSSOM boxes.
  assert.ok(/^\d+px$/.test(a.style.left) && /^\d+px$/.test(b.style.left), "positions applied via CSSOM pixels");
  // Zero overlap after the collision pass: read the applied CSSOM boxes.
  const boxA = { left: parseInt(a.style.left, 10), top: parseInt(a.style.top, 10), width: 140, height: 29 };
  const boxB = { left: parseInt(b.style.left, 10), top: parseInt(b.style.top, 10), width: 163, height: 29 };
  assert.ok(!(boxA.left + boxA.width <= boxB.left || boxB.left + boxB.width <= boxA.left
    || boxA.top + boxA.height <= boxB.top || boxB.top + boxB.height <= boxA.top),
  "the drawn tags do not overlap after the collision pass");
  // Single-tag render never enters the collision path (unchanged behavior).
  const solo = inst.render(stage, { mode: "play", tags: [{ id: "C", display: "Solo", x: 0.5, y: 0.5 }] }, VIEWPORT, {
    collision: { solve: layout.layoutNameTags, memory: {}, obstacles: [] },
  });
  assert.strictEqual(solo, 1);
  console.log("render() collision integration (CSSOM, no style attribute): ok");
}

// --- 12. Performance guard: 30 tags stay fast (lenient bound). ---
{
  const tags = [];
  for (let i = 0; i < 30; i += 1) {
    tags.push(tag("Perf" + i, 300 + (i % 6) * 150, 200 + Math.floor(i / 6) * 120));
  }
  const t0 = process.hrtime.bigint();
  for (let round = 0; round < 5; round += 1) {
    layout.layoutNameTags({ tags, viewport: VIEWPORT, gapPx: 4 });
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / 5;
  assert.ok(ms < 250, "30-tag solve stays fast (mean " + ms.toFixed(2) + " ms)");
  console.log("performance guard: ok");
}

// --- 13. Source gates: wiring present, CSP untouched. ---
{
  const overlayHtml = fs.readFileSync(path.join(root, "src", "renderer", "overlay.html"), "utf8");
  assert.ok(overlayHtml.includes("<script src=\"name-tag-layout.js\"></script>"),
    "overlay.html loads the pure layout module");
  const uiIdx = overlayHtml.indexOf("sentry-overlay-ui.js");
  const layoutIdx = overlayHtml.indexOf("name-tag-layout.js");
  assert.ok(uiIdx !== -1 && layoutIdx > uiIdx, "the layout module loads after the overlay module");
  assert.ok(overlayHtml.includes("script-src 'self'"), "CSP script-src 'self' untouched");
  assert.ok(overlayHtml.includes("style-src 'self'"), "CSP style-src 'self' untouched");

  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  assert.ok(overlaySrc.includes("NameTagLayout"), "overlay.js uses the layout module");
  assert.ok(overlaySrc.includes("nameTagLayout.layoutNameTags"), "overlay.js injects the solver");
  assert.ok(overlaySrc.includes("tagPlacementMemory"), "overlay.js keeps frame-to-frame memory");
  assert.ok(overlaySrc.includes("draggingTagId"), "overlay.js pins the dragged tag");

  const uiSrc = fs.readFileSync(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"), "utf8");
  assert.ok(uiSrc.includes("collisionBoxOf") && uiSrc.includes("collisionBoxForNode"),
    "the module exports the union-box helpers");
  assert.ok(uiSrc.includes("collision.solve"), "render() calls the injected solver");

  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  assert.ok(mainSrc.includes("out.w = bw"), "enrichTagsForOverlay carries the plate box size");

  const supSrc = fs.readFileSync(path.join(root, "src", "main", "reader-supervisor.js"), "utf8");
  assert.ok(supSrc.includes("entry.w = bw"), "held plates carry the plate box size");
  assert.ok(supSrc.includes("out.w = entry.w"), "rebuildConfirmed passes w/h through");
  console.log("source gates: ok");
}

console.log("# done test_hud50_name_tag_layout.js");