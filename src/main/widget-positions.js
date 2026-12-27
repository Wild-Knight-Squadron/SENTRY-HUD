// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: contacts widget positions (HUD-4 correction, ticket 1415).
 *
 * Pure module, no Electron, no network: the widget positions the player
 * arranged by dragging contacts widgets in interact mode. Outside interact
 * mode the overlay is click-through, so no drag can be started there;
 * inside it the overlay renderer reports a drag with the main process,
 * which validates, stores and persists the new position.
 *
 * Persisted shape (settings.json):
 * {
 *   widgetPositions: {
 *     "tag-id": { x: 0.42, y: 0.3 }   // 0..1 fractions of the game window
 *   }
 * }
 *
 * Issue #43: entries may carry an optional size { wPct, hPct } (integer
 * percents, 50..300, the list-widget scale from the Overlay Layout
 * editor). normalizePositions keeps the size when it is present and
 * well-formed and drops it (never the position) when it is junk, so the
 * normalizer cannot silently drop the editor's sizes.
 *
 * Junk entries (non-finite, out of range) are dropped on every write, so a
 * garbage file or a partial patch can never store an invalid book.
 */

"use strict";

const POSITIONS_KEY = "widgetPositions";

// Issue #43: the list-size range shared with overlay-layout.js (kept as
// local constants so this module stays dependency-free).
const SIZE_MIN = 50;
const SIZE_MAX = 300;

// Keep an optional size entry { wPct, hPct } when well-formed. Missing
// junk -> null (no size key stored). Never throws.
function normalizeEntrySize(raw) {
  if (!raw || typeof raw !== "object") return null;
  const w = Number(raw.wPct);
  const h = Number(raw.hPct);
  const wOk = Number.isFinite(w) && w >= SIZE_MIN && w <= SIZE_MAX;
  const hOk = Number.isFinite(h) && h >= SIZE_MIN && h <= SIZE_MAX;
  if (!wOk && !hOk) return null;
  const clampPct = (v) => Math.min(SIZE_MAX, Math.max(SIZE_MIN, Math.round(Number.isFinite(v) ? v : 100)));
  return { wPct: clampPct(w), hPct: clampPct(h) };
}

// Normalized positions book: { id -> { x, y } }. Missing, garbage or an
// empty book -> an empty book. Never throws. Number(null) is 0, so null /
// undefined / empty-string entries are skipped explicitly before the
// finite check.
function normalizePositions(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const key of Object.keys(src)) {
    const entry = src[key];
    if (!entry || typeof entry !== "object") continue;
    if (entry.x === null || entry.x === undefined || entry.x === "") continue;
    if (entry.y === null || entry.y === undefined || entry.y === "") continue;
    const x = Number(entry.x);
    const y = Number(entry.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < 0 || x > 1 || y < 0 || y > 1) continue;
    const size = normalizeEntrySize(entry);
    out[String(key)] = size ? { x, y, wPct: size.wPct, hPct: size.hPct } : { x, y };
  }
  return out;
}

// Read the positions book out of a full settings object (missing -> {}).
function fromSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  return normalizePositions(s[POSITIONS_KEY]);
}

// Validate one drag payload { id, x, y, wPct?, hPct? }. Returns
// { id, x, y } (plus the optional size keys when well-formed) or null for
// junk. Never throws. null/undefined/empty coordinates are junk (Number
// of them would be 0, a valid fraction).
function normalizePositionEntry(raw) {
  const e = raw && typeof raw === "object" ? raw : {};
  const id = String(e.id == null ? "" : e.id).trim();
  if (!id) return null;
  if (e.x === null || e.x === undefined || e.x === "") return null;
  if (e.y === null || e.y === undefined || e.y === "") return null;
  const x = Number(e.x);
  const y = Number(e.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  const size = normalizeEntrySize(e);
  return size ? { id, x, y, wPct: size.wPct, hPct: size.hPct } : { id, x, y };
}

module.exports = {
  POSITIONS_KEY,
  normalizePositions,
  normalizeEntrySize,
  fromSettings,
  normalizePositionEntry,
};