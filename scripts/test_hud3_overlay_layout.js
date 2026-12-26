// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-3 (ticket 1414): overlay package placement tests.
 *
 * Tests packages/sentry-overlay-ui/sentry-overlay-ui.js: anchor placement
 * of the name plate, info block on the right with left fallback, gapPx
 * clamping, stacked vs inline layout, normalizeTag junk handling. Same
 * layout semantics as SENTRY Overlay name tags (reference only).
 */

"use strict";

const assert = require("assert");
const path = require("path");

const ui = require(path.join(__dirname, "..", "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));

const HOST = { width: 1000, height: 600 };

function tag(name, x, y, lines) {
  return ui.normalizeTag({ id: name, display: name, x, y, lines: lines || [] });
}

// Anchors: the name box is placed around the detected point.
{
  const t = tag("SynthPilotA", 0.5, 0.5);
  const r = ui.layoutTag(t, HOST, { anchor: "right", gapPx: 4 });
  // right anchor: name sits left of the point, vertically centered.
  assert.ok(r.left + r.nameWidth + 4 <= 500 + 1, "right anchor places name left of point");
  const l = ui.layoutTag(t, HOST, { anchor: "left", gapPx: 4 });
  assert.ok(l.left >= 500 - 1, "left anchor places name right of point");
  const top = ui.layoutTag(t, HOST, { anchor: "top", gapPx: 4 });
  assert.ok(top.top + r.nameHeight <= 300 + 1, "top anchor places name above point");
  const bottom = ui.layoutTag(t, HOST, { anchor: "bottom", gapPx: 4 });
  assert.ok(bottom.top >= 300 - 1, "bottom anchor places name below point");
  console.log("anchor placement: ok");
}

// Info block on the right at gapPx; falls back to the left near the edge.
{
  const t = tag("SynthPilotA", 0.2, 0.5, [{ text: "SYNTHORG" }]);
  const r = ui.layoutTag(t, HOST, { anchor: "left", gapPx: 4 });
  assert.ok(r.blockLeft >= r.left + r.nameWidth, "block on the right of the name");
  const nearRight = tag("SynthPilotA", 0.95, 0.5, [{ text: "SYNTHORG-LONG-NAME" }]);
  const rr = ui.layoutTag(nearRight, HOST, { anchor: "left", gapPx: 4 });
  assert.ok(rr.blockLeft < rr.left, "block falls back to the left near the right edge");
  console.log("info block placement: ok");
}

// gapPx clamped to 0..24; unknown anchor falls back to right.
{
  const t = tag("SynthPilotA", 0.5, 0.5);
  assert.strictEqual(ui.layoutTag(t, HOST, { gapPx: 999 }).gap, 24);
  assert.strictEqual(ui.layoutTag(t, HOST, { gapPx: -5 }).gap, 0);
  assert.strictEqual(ui.layoutTag(t, HOST, { anchor: "middle" }).anchor, "right");
  console.log("gap + anchor fallback: ok");
}

// Inline layout joins lines with " · "; stacked keeps one line each.
{
  const t = tag("SynthPilotA", 0.5, 0.5, [{ text: "A" }, { text: "B" }]);
  const stacked = ui.layoutTag(t, HOST, { layout: "stacked" });
  assert.strictEqual(stacked.lines.length, 2);
  const inline = ui.layoutTag(t, HOST, { layout: "inline" });
  assert.strictEqual(inline.lines.length, 1);
  assert.strictEqual(inline.lines[0].text, "A \u00b7 B");
  console.log("layout modes: ok");
}

// normalizeTag: junk rejected, lines capped, tones normalized.
{
  assert.strictEqual(ui.normalizeTag(null), null);
  assert.strictEqual(ui.normalizeTag({ display: "  ", x: 0.5, y: 0.5 }), null);
  assert.strictEqual(ui.normalizeTag({ display: "X", x: 1.5, y: 0.5 }), null);
  assert.strictEqual(ui.normalizeTag({ display: "X", x: 0.5, y: -0.1 }), null);
  const many = { display: "X", x: 0.5, y: 0.5, lines: Array.from({ length: 10 }, (_, i) => ({ text: "L" + i })) };
  assert.strictEqual(ui.normalizeTag(many).lines.length, 8); // issue #26: raised modestly from 6
  const odd = ui.normalizeTag({ display: "X", x: 0.5, y: 0.5, lines: [{ text: "A", tone: "weird" }, null, { text: "  " }] });
  assert.strictEqual(odd.lines.length, 1);
  assert.strictEqual(odd.lines[0].tone, "neutral");
  console.log("normalizeTag: ok");
}

// escapeHtml covers the injection surface.
{
  assert.strictEqual(ui.escapeHtml("<b>&\"'"), "&lt;b&gt;&amp;&quot;&#39;");
  assert.strictEqual(ui.escapeHtml(null), "");
  console.log("escapeHtml: ok");
}

// render() draws into a fake stage and returns the tag count.
{
  const created = [];
  const stage = {
    ownerDocument: null,
    appendChild(el) { created.push(el); },
  };
  // No document available in plain node: render returns 0, never throws.
  const inst = ui.create();
  assert.strictEqual(inst.render(stage, { tags: [{ display: "X", x: 0.5, y: 0.5 }] }, HOST, {}), 0);
  console.log("render without document: ok");
}

console.log("# done test_hud3_overlay_layout.js");
