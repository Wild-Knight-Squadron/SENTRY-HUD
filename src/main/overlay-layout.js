// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: overlay layout model (issue #43, compositor-style layout
 * editor).
 *
 * Pure module, no Electron, no network, no DOM: normalizes the persisted
 * overlayLayout block and holds the pure editor geometry helpers (grid
 * snap, move/resize clamping, alignment guides). The settings window's
 * Overlay Layout editor draws a live demonstration of the real overlay
 * from this model; the main process persists it and pushes it to the
 * overlay through the hud:widget-settings payload.
 *
 * Persisted shape (settings.json):
 * {
 *   overlayLayout: {
 *     tagOffset: { dx: 0, dy: 0 },        // fractions of overlay size, -0.5..0.5
 *     tagScalePct: 100,                   // 50..200, integer percent
 *     lists: { "list:<id>": { wPct: 100, hPct: 100 } }  // 50..300 each
 *   }
 * }
 *
 * Missing or garbage values fall back to defaults so existing 0.1.6
 * settings keep working unchanged. Never throws.
 */

"use strict";

// Issue #43: UMD wrapper so the SAME module serves the main process
// (require) and the settings window's Overlay Layout editor (a plain
// <script> tag; the geometry helpers are pure and shared, so the editor
// and its unit tests exercise the exact code the main process persists).
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SentryHudOverlayLayout = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {

const LAYOUT_KEY = "overlayLayout";

const TAG_OFFSET_MIN = -0.5;
const TAG_OFFSET_MAX = 0.5;
const TAG_SCALE_MIN = 50;
const TAG_SCALE_MAX = 200;
const TAG_SCALE_DEFAULT = 100;
const LIST_SIZE_MIN = 50;
const LIST_SIZE_MAX = 300;
const LIST_SIZE_DEFAULT = 100;
// The editor grid (overlay-style, issue #27 lineage): 16 px cells.
const GRID_PX = 16;
// The demo canvas aspect ratio (fallback 16:9; the real overlay follows
// the game window, the settings panel cannot know it).
const ASPECT_FALLBACK = 16 / 9;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// Number(null) is 0, so null/undefined/empty-string entries are skipped
// explicitly before the finite check (same rule as widget-positions.js).
function finiteNumber(raw) {
  if (raw === null || raw === undefined || raw === "") return NaN;
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}

// Normalized tag offset { dx, dy } (fractions of the overlay size,
// clamped -0.5..0.5). Junk falls back to { dx: 0, dy: 0 }.
function normalizeTagOffset(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  let dx = finiteNumber(src.dx);
  let dy = finiteNumber(src.dy);
  if (!Number.isFinite(dx)) dx = 0;
  if (!Number.isFinite(dy)) dy = 0;
  return {
    dx: clamp(dx, TAG_OFFSET_MIN, TAG_OFFSET_MAX),
    dy: clamp(dy, TAG_OFFSET_MIN, TAG_OFFSET_MAX),
  };
}

// Normalized name-tag scale percent (integer, 50..200). Junk -> 100.
function normalizeTagScalePct(raw) {
  const n = finiteNumber(raw);
  if (!Number.isFinite(n)) return TAG_SCALE_DEFAULT;
  return clamp(Math.round(n), TAG_SCALE_MIN, TAG_SCALE_MAX);
}

// Normalized list sizes book: { "list:<id>" -> { wPct, hPct } } with each
// value an integer percent clamped 50..300. Junk entries are dropped; a
// missing book is empty.
function normalizeListSizes(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const key of Object.keys(src)) {
    const id = String(key == null ? "" : key).trim();
    if (!id) continue;
    const entry = src[key];
    if (!entry || typeof entry !== "object") continue;
    const w = finiteNumber(entry.wPct);
    const h = finiteNumber(entry.hPct);
    if (!Number.isFinite(w) && !Number.isFinite(h)) continue;
    out[id] = {
      wPct: clamp(Math.round(Number.isFinite(w) ? w : LIST_SIZE_DEFAULT), LIST_SIZE_MIN, LIST_SIZE_MAX),
      hPct: clamp(Math.round(Number.isFinite(h) ? h : LIST_SIZE_DEFAULT), LIST_SIZE_MIN, LIST_SIZE_MAX),
    };
  }
  return out;
}

// Defaults for a fresh install (and what reset restores).
function defaults() {
  return {
    tagOffset: { dx: 0, dy: 0 },
    tagScalePct: TAG_SCALE_DEFAULT,
    lists: {},
  };
}

// Normalize the whole block. Missing/garbage -> defaults. Never throws.
function normalizeOverlayLayout(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    tagOffset: normalizeTagOffset(src.tagOffset),
    tagScalePct: normalizeTagScalePct(src.tagScalePct),
    lists: normalizeListSizes(src.lists),
  };
}

// Apply a partial patch { tagOffset?, tagScalePct?, lists? } onto an
// existing normalized block and normalize the result. Junk keys are
// ignored. Never throws.
function applyPatch(current, patch) {
  const base = normalizeOverlayLayout(current);
  const p = patch && typeof patch === "object" ? patch : {};
  const next = { ...base };
  if (p.tagOffset && typeof p.tagOffset === "object") {
    next.tagOffset = normalizeTagOffset({ ...base.tagOffset, ...p.tagOffset });
  }
  if (p.tagScalePct !== undefined) {
    next.tagScalePct = normalizeTagScalePct(p.tagScalePct);
  }
  if (p.lists && typeof p.lists === "object") {
    next.lists = normalizeListSizes({ ...base.lists, ...p.lists });
  }
  return next;
}

// Read the block out of a full settings object (missing -> defaults).
function fromSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  return normalizeOverlayLayout(s[LAYOUT_KEY]);
}

// --- Editor geometry helpers (pure; the settings-window editor uses
// these and the unit tests pin them) ---

// Snap one value to the grid (|| 0 so -0 never reaches a style write).
function snapToGrid(value, gridPx) {
  const n = finiteNumber(value);
  if (!Number.isFinite(n)) return 0;
  const g = finiteNumber(gridPx);
  const grid = Number.isFinite(g) && g > 0 ? g : GRID_PX;
  return Math.round(n / grid) * grid || 0;
}

// Move a box to (left, top), snapped when snap is on, clamped inside
// [0, size - boxSize] on both axes (an item larger than the axis stays at
// 0). Returns integer pixel coordinates.
function clampMove(left, top, box, size, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const snap = o.snap !== false;
  const b = box && typeof box === "object" ? box : {};
  const s = size && typeof size === "object" ? size : {};
  const bw = Math.max(0, finiteNumber(b.width) || 0);
  const bh = Math.max(0, finiteNumber(b.height) || 0);
  const sw = Math.max(0, finiteNumber(s.width) || 0);
  const sh = Math.max(0, finiteNumber(s.height) || 0);
  let x = finiteNumber(left) || 0;
  let y = finiteNumber(top) || 0;
  if (snap) {
    x = snapToGrid(x, o.gridPx);
    y = snapToGrid(y, o.gridPx);
  }
  x = clamp(Math.round(x), 0, Math.max(0, sw - bw));
  y = clamp(Math.round(y), 0, Math.max(0, sh - bh));
  return { left: x, top: y };
}

// Resize a box dragged by handle from its base box. handle is one of
// "n", "s", "e", "w", "ne", "nw", "se", "sw". Delta is the pointer
// movement in pixels. Minimum size minPx applies; everything stays inside
// the canvas (clamped after resize). Returns { left, top, width, height }.
function clampResize(base, handle, dx, dy, size, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const b = base && typeof base === "object" ? base : {};
  const s = size && typeof size === "object" ? size : {};
  const h = typeof handle === "string" ? handle : "";
  const sw = Math.max(0, finiteNumber(s.width) || 0);
  const sh = Math.max(0, finiteNumber(s.height) || 0);
  const min = Math.max(1, finiteNumber(o.minPx) || 24);
  let left = finiteNumber(b.left) || 0;
  let top = finiteNumber(b.top) || 0;
  let width = Math.max(min, finiteNumber(b.width) || 0);
  let height = Math.max(min, finiteNumber(b.height) || 0);
  const ddx = finiteNumber(dx) || 0;
  const ddy = finiteNumber(dy) || 0;
  if (h.indexOf("e") !== -1) width = width + ddx;
  if (h.indexOf("w") !== -1) {
    left = left + ddx;
    width = width - ddx;
  }
  if (h.indexOf("s") !== -1) height = height + ddy;
  if (h.indexOf("n") !== -1) {
    top = top + ddy;
    height = height - ddy;
  }
  // Clamp inside the canvas: keep the moved edge inside, keep the size
  // above the minimum.
  if (width < min) {
    if (h.indexOf("w") !== -1) left = left + width - min;
    width = min;
  }
  if (height < min) {
    if (h.indexOf("n") !== -1) top = top + height - min;
    height = min;
  }
  if (left < 0) {
    if (h.indexOf("w") !== -1) width = width + left;
    left = 0;
  }
  if (top < 0) {
    if (h.indexOf("n") !== -1) height = height + top;
    top = 0;
  }
  if (left + width > sw) {
    if (h.indexOf("w") !== -1) {
      width = sw - left;
    } else {
      width = sw - left;
    }
  }
  if (top + height > sh) {
    if (h.indexOf("n") !== -1) {
      height = sh - top;
    } else {
      height = sh - top;
    }
  }
  if (width < min) width = Math.min(width, min);
  if (height < min) height = Math.min(height, min);
  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(width),
    height: Math.round(height),
  };
}

// Alignment guides: when the moving box's edge or center lines up with
// another item's edge/center or the canvas center (within tolerance),
// report the matching guide lines for the editor to draw. Pure; returns
// { x: [...], y: [...] } of pixel positions (may be empty).
function alignmentGuides(box, others, size, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const b = box && typeof box === "object" ? box : {};
  const tol = Math.max(1, finiteNumber(o.tolerance) || 4);
  const bw = Math.max(0, finiteNumber(b.width) || 0);
  const bh = Math.max(0, finiteNumber(b.height) || 0);
  const bl = finiteNumber(b.left) || 0;
  const bt = finiteNumber(b.top) || 0;
  const sw = Math.max(0, finiteNumber(size && size.width) || 0);
  const sh = Math.max(0, finiteNumber(size && size.height) || 0);
  const moving = {
    x: [bl, bl + bw / 2, bl + bw],
    y: [bt, bt + bh / 2, bt + bh],
  };
  const targets = { x: [sw / 2], y: [sh / 2] };
  const list = Array.isArray(others) ? others : [];
  for (const item of list) {
    const it = item && typeof item === "object" ? item : {};
    const il = finiteNumber(it.left);
    const itop = finiteNumber(it.top);
    const iw = Math.max(0, finiteNumber(it.width) || 0);
    const ih = Math.max(0, finiteNumber(it.height) || 0);
    if (Number.isFinite(il)) targets.x.push(il, il + iw / 2, il + iw);
    if (Number.isFinite(itop)) targets.y.push(itop, itop + ih / 2, itop + ih);
  }
  const snap = (values, keys) => {
    const out = [];
    for (const v of values) {
      for (const t of keys) {
        if (Math.abs(v - t) <= tol && out.indexOf(t) === -1) out.push(t);
      }
    }
    return out;
  };
  return { x: snap(moving.x, targets.x), y: snap(moving.y, targets.y) };
}

return {
  LAYOUT_KEY,
  GRID_PX,
  TAG_OFFSET_MIN,
  TAG_OFFSET_MAX,
  TAG_SCALE_MIN,
  TAG_SCALE_MAX,
  TAG_SCALE_DEFAULT,
  LIST_SIZE_MIN,
  LIST_SIZE_MAX,
  LIST_SIZE_DEFAULT,
  ASPECT_FALLBACK,
  clamp,
  finiteNumber,
  normalizeTagOffset,
  normalizeTagScalePct,
  normalizeListSizes,
  normalizeOverlayLayout,
  applyPatch,
  fromSettings,
  defaults,
  snapToGrid,
  clampMove,
  clampResize,
  alignmentGuides,
};

});
