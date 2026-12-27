// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD issue #43: compositor-style overlay layout editor regression tests.
 *
 * Covers the three layers the issue adds:
 *  1. src/main/overlay-layout.js  - the pure persisted model + editor
 *     geometry (UMD: same code the main process requires and the settings
 *     window loads as a plain script).
 *  2. src/renderer/overlay-editor.js - the demo controller geometry
 *     helpers (canvas sizing, pixel->fraction conversion, scale/size
 *     clamps) plus the CSP rule: the editor source must never carry an
 *     inline style attribute or an innerHTML write.
 *  3. settings-store.js persistence of the overlayLayout block
 *     (defaults, partial patch, reset, garbage recovery) through a real
 *     temp directory.
 *
 * Synthetic fixtures only (SynthPilotA..): no player data, no network.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const overlayLayout = require(path.join(root, "src", "main", "overlay-layout.js"));
const editor = require(path.join(root, "src", "renderer", "overlay-editor.js"));
const { createSettingsStore } = require(path.join(root, "src", "main", "settings-store.js"));

// --- 1. overlay-layout model --------------------------------------------

// UMD: requiring the module yields the factory result (main process), and
// running it in a bare context attaches SentryHudOverlayLayout (settings
// window's plain <script> tag).
{
  assert.strictEqual(typeof overlayLayout.normalizeOverlayLayout, "function");
  const ctx = { module: undefined, exports: undefined };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(root, "src", "main", "overlay-layout.js"), "utf8"), ctx);
  assert.strictEqual(typeof ctx.SentryHudOverlayLayout, "object", "UMD attaches the global in a browser context");
  assert.deepStrictEqual(
    Array.from(ctx.SentryHudOverlayLayout.defaults().lists ? Object.keys(ctx.SentryHudOverlayLayout.defaults().lists) : []),
    [],
    "defaults carry an empty lists book");
  console.log("overlay-layout UMD: ok");
}

// Defaults and junk recovery: never throws, always the documented shape.
{
  const d = overlayLayout.defaults();
  assert.deepStrictEqual(d.tagOffset, { dx: 0, dy: 0 });
  assert.strictEqual(d.tagScalePct, 100);
  assert.deepStrictEqual(d.lists, {});
  assert.deepStrictEqual(overlayLayout.normalizeOverlayLayout(null), d);
  assert.deepStrictEqual(overlayLayout.normalizeOverlayLayout("junk"), d);
  assert.deepStrictEqual(overlayLayout.normalizeOverlayLayout(42), d);
  // Junk fields fall back per field, the good fields survive.
  const n = overlayLayout.normalizeOverlayLayout({
    tagOffset: { dx: "x", dy: 9 },
    tagScalePct: 1e6,
    lists: { "list:a": { wPct: -5, hPct: null }, "list:b": "junk" },
  });
  assert.strictEqual(n.tagOffset.dx, 0);
  assert.strictEqual(n.tagOffset.dy, 0.5, "dy clamps to TAG_OFFSET_MAX");
  assert.strictEqual(n.tagScalePct, 200, "scale clamps to TAG_SCALE_MAX");
  assert.strictEqual(n.lists["list:a"].wPct, overlayLayout.LIST_SIZE_MIN);
  assert.strictEqual(n.lists["list:a"].hPct, overlayLayout.LIST_SIZE_DEFAULT);
  assert.strictEqual(n.lists["list:b"], undefined, "junk list entries are dropped");
  console.log("overlay-layout defaults + junk: ok");
}

// applyPatch is partial: only known keys change.
{
  const base = overlayLayout.defaults();
  const p = overlayLayout.applyPatch(base, { tagScalePct: 150 });
  assert.strictEqual(p.tagScalePct, 150);
  assert.deepStrictEqual(p.tagOffset, { dx: 0, dy: 0 }, "untouched keys keep their values");
  assert.deepStrictEqual(p.lists, {});
  // Garbage patch keys are ignored entirely.
  const q = overlayLayout.applyPatch(p, { nope: 1, tagScalePct: "x" });
  assert.strictEqual(q.tagScalePct, overlayLayout.TAG_SCALE_DEFAULT,
    "a non-finite scale patch falls back to the default, not the previous value");
  assert.strictEqual(q.tagOffset.dx, 0);
  console.log("overlay-layout applyPatch: ok");
}

// Editor geometry: grid snap, move clamp, resize clamp, alignment guides.
{
  assert.strictEqual(overlayLayout.snapToGrid(20, 16), 16);
  assert.strictEqual(overlayLayout.snapToGrid(24, 16), 32);
  const size = { width: 640, height: 360 };
  const m = overlayLayout.clampMove(-50, 9999, { width: 100, height: 50 }, size, { snap: false });
  assert.strictEqual(m.left, 0, "move clamps left inside the canvas");
  assert.strictEqual(m.top, 310, "move clamps the bottom inside the canvas");
  const ms = overlayLayout.clampMove(20, 20, { width: 100, height: 50 }, size, {});
  assert.strictEqual(ms.left, 16, "snap on rounds to the grid");
  assert.strictEqual(ms.top, 16);
  const r = overlayLayout.clampResize({ left: 10, top: 10, width: 100, height: 50 }, "se", 1000, 1000, size, { minPx: 24 });
  assert.ok(r.left + r.width <= 640 + 1, "resize clamps the right edge inside the canvas");
  assert.ok(r.top + r.height <= 360 + 1, "resize clamps the bottom edge inside the canvas");
  const rmin = overlayLayout.clampResize({ left: 10, top: 10, width: 100, height: 50 }, "se", -1000, -1000, size, { minPx: 24 });
  assert.ok(rmin.width >= 24 && rmin.height >= 24, "resize keeps the minimum size");
  const guides = overlayLayout.alignmentGuides({ left: 300, top: 180, width: 40, height: 20 }, [], 6);
  assert.ok(guides && typeof guides === "object", "alignmentGuides returns a block");
  console.log("overlay-layout editor geometry: ok");
}

// --- 2. editor controller geometry + CSP rule ----------------------------

{
  // Canvas sizing: 16:9 aspect, floor at 1 px, never throws on junk.
  const c = editor.canvasSizeFor(720, 400);
  assert.strictEqual(c.width, 720);
  assert.ok(c.height > 0 && c.height <= 400, "height follows the aspect within the panel");
  assert.deepStrictEqual(editor.canvasSizeFor("junk", "junk"), editor.canvasSizeFor(1, 1) && editor.canvasSizeFor(1, 1));
  const tiny = editor.canvasSizeFor(0, 0);
  assert.ok(tiny.width >= 1 && tiny.height >= 1, "degenerate panel collapses to a 1 px floor");
  console.log("editor canvasSizeFor: ok");
}

{
  // Pixel -> overlay-fraction conversion (tagOffset), clamped -0.5..0.5.
  const off = editor.tagOffsetFromPixels(360, 202.5, { width: 720, height: 405 });
  assert.strictEqual(off.dx, 0.5, "half the canvas width = +0.5");
  assert.strictEqual(off.dy, 0.5, "half the canvas height = +0.5");
  const neg = editor.tagOffsetFromPixels(-10000, -10000, { width: 720, height: 405 });
  assert.strictEqual(neg.dx, -0.5, "beyond the canvas clamps to -0.5");
  assert.strictEqual(neg.dy, -0.5);
  const junk = editor.tagOffsetFromPixels("x", null, { width: 0, height: 0 });
  assert.strictEqual(junk.dx, 0, "junk offsets fall back to 0");
  console.log("editor tagOffsetFromPixels: ok");
}

{
  // List sizes from a resized canvas-pixel box: percent of natural size,
  // clamped 50..300.
  const s = editor.listSizesFromPixels({ width: 130, height: 60 }, { width: 260, height: 120 });
  assert.strictEqual(s.wPct, 50);
  assert.strictEqual(s.hPct, 50);
  const big = editor.listSizesFromPixels({ width: 10000, height: 10000 }, { width: 100, height: 100 });
  assert.strictEqual(big.wPct, overlayLayout.LIST_SIZE_MAX);
  assert.strictEqual(big.hPct, overlayLayout.LIST_SIZE_MAX);
  console.log("editor listSizesFromPixels: ok");
}

{
  // Canvas-pixel box -> persisted fraction place, clamped 0..1.
  const f = editor.boxToFractions({ left: 360, top: 202.5 }, { width: 720, height: 405 });
  assert.strictEqual(f.x, 0.5);
  assert.strictEqual(f.y, 0.5);
  const c = editor.boxToFractions({ left: -100, top: 10000 }, { width: 720, height: 405 });
  assert.strictEqual(c.x, 0);
  assert.strictEqual(c.y, 1);
  console.log("editor boxToFractions: ok");
}

{
  // Tag scale from a resize: area-proportional percent, clamped 50..200.
  assert.strictEqual(editor.tagScaleFromResize(100, 50, 200, 100), 200, "4x area = 200%");
  assert.strictEqual(editor.tagScaleFromResize(100, 50, 50, 25), 50, "quarter area = 50%");
  assert.strictEqual(editor.tagScaleFromResize(100, 50, 1000, 1000), 200, "beyond the cap clamps");
  assert.strictEqual(editor.tagScaleFromResize(0, 0, 0, 0), 100, "junk falls back to 100%, never NaN");
  console.log("editor tagScaleFromResize: ok");
}

// CSP rule: the editor never writes inline style attributes or innerHTML
// (settings.html ships style-src 'self'; every placed box goes through the
// CSSOM). The source is the contract.
{
  const src = fs.readFileSync(path.join(root, "src", "renderer", "overlay-editor.js"), "utf8");
  assert.ok(!/innerHTML\s*=/.test(src), "the editor must not write innerHTML");
  assert.ok(!/style\s*=\s*["']/.test(src), "the editor must not write a style attribute");
  assert.ok(!/style="/.test(src), "the editor source must not carry an inline style attribute");
  // And the markup it depends on: settings.html's editor section carries
  // no style attributes either.
  const html = fs.readFileSync(path.join(root, "src", "renderer", "settings.html"), "utf8");
  assert.ok(!/<[^>]*\sstyle\s*=/i.test(html), "settings.html must not carry inline style attributes");
  console.log("editor CSP rule: ok");
}

// The editor draws the real name tags through SentryOverlayUi: sample data
// only, and the render path applies the offset/scale from the model.
{
  assert.ok(Array.isArray(editor.SAMPLE_TAGS) && editor.SAMPLE_TAGS.length > 0);
  for (const t of editor.SAMPLE_TAGS) {
    assert.ok(String(t.display).startsWith("SynthPilot"), "sample handles are synthetic only");
    assert.ok(t.x >= 0 && t.x <= 1 && t.y >= 0 && t.y <= 1, "sample points are fractions");
  }
  // The real module applies the persisted offset before placement.
  const ui = require(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));
  const t = ui.normalizeTag({ id: "a", display: "SynthPilotA", x: 0.5, y: 0.5, lines: [] });
  const moved = ui.applyTagOffset(t, { dx: 0.1, dy: -0.2 });
  assert.ok(Math.abs(moved.x - 0.6) < 1e-9 && Math.abs(moved.y - 0.3) < 1e-9, "offset moves the detected point");
  assert.strictEqual(ui.normalizeTagScalePct(150), 150);
  assert.strictEqual(ui.normalizeTagScalePct("junk"), 100);
  console.log("editor sample data + tag offset/scale: ok");
}

// --- 3. settings-store persistence ---------------------------------------

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud43-"));
try {
  const store = createSettingsStore({ userDataPath: dir });

  // Fresh store: defaults.
  {
    const l = store.loadOverlayLayout();
    assert.deepStrictEqual(l.tagOffset, { dx: 0, dy: 0 });
    assert.strictEqual(l.tagScalePct, 100);
    assert.deepStrictEqual(l.lists, {});
    console.log("store fresh defaults: ok");
  }

  // Partial patch persists and normalizes; reload from disk matches.
  {
    const p = store.patchOverlayLayout({
      tagOffset: { dx: 0.25, dy: -0.25 },
      tagScalePct: 150,
      lists: { "list:wing-watch": { wPct: 120, hPct: 90 } },
    });
    assert.strictEqual(p.tagOffset.dx, 0.25);
    assert.strictEqual(p.tagScalePct, 150);
    assert.strictEqual(p.lists["list:wing-watch"].wPct, 120);
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "sentry-hud-settings.json"), "utf8"));
    assert.strictEqual(disk.overlayLayout.tagOffset.dx, 0.25);
    assert.strictEqual(disk.overlayLayout.tagScalePct, 150);
    const reloaded = store.loadOverlayLayout();
    assert.strictEqual(reloaded.tagOffset.dy, -0.25);
    assert.strictEqual(reloaded.lists["list:wing-watch"].hPct, 90);
    // Untouched keys survive the patch.
    assert.strictEqual(reloaded.tagOffset.dx, 0.25);
    console.log("store patch persists: ok");
  }

  // Junk patch values fall back to the model defaults (same semantics as
  // overlay-layout.applyPatch); never throws.
  {
    const after = store.patchOverlayLayout({ tagScalePct: "x", tagOffset: { dx: null }, lists: { "list:a": "junk" } });
    assert.strictEqual(after.tagScalePct, overlayLayout.TAG_SCALE_DEFAULT,
      "a non-finite scale patch falls back to the default, not the previous value");
    assert.strictEqual(after.tagOffset.dx, 0, "junk offset falls back to 0");
    assert.strictEqual(after.lists["list:a"], undefined, "junk list entries are dropped");
    console.log("store junk patch: ok");
  }

  // Reset restores the defaults on disk and in a reload.
  {
    store.resetOverlayLayout();
    const l = store.loadOverlayLayout();
    assert.deepStrictEqual(l.tagOffset, { dx: 0, dy: 0 });
    assert.strictEqual(l.tagScalePct, 100);
    assert.deepStrictEqual(l.lists, {});
    const disk = JSON.parse(fs.readFileSync(path.join(dir, "sentry-hud-settings.json"), "utf8"));
    assert.strictEqual(disk.overlayLayout.tagScalePct, 100);
    console.log("store reset: ok");
  }

  // Garbage file recovery: the layout block falls back to defaults.
  {
    fs.writeFileSync(path.join(dir, "sentry-hud-settings.json"), "{ not json", "utf8");
    const l = store.loadOverlayLayout();
    assert.deepStrictEqual(l, overlayLayout.defaults());
    console.log("store garbage recovery: ok");
  }

  // Existing settings keep working: a pre-#43 file (no overlayLayout key)
  // loads with the defaults, unchanged.
  {
    fs.writeFileSync(path.join(dir, "sentry-hud-settings.json"), JSON.stringify({
      contactsWidgets: { enabled: true, fields: ["title"], layout: "inline", anchor: "right", gapPx: 4 },
    }), "utf8");
    const s = store.load();
    assert.deepStrictEqual(s.overlayLayout, overlayLayout.defaults());
    assert.strictEqual(s.contactsWidgets.layout, "inline", "other blocks are untouched");
    console.log("store pre-#43 settings: ok");
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("# done test_hud43_overlay_layout_editor.js");