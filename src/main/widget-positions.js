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
 * Junk entries (non-finite, out of range) are dropped on every write, so a
 * garbage file or a partial patch can never store an invalid book.
 */

"use strict";

const POSITIONS_KEY = "widgetPositions";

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
    out[String(key)] = { x, y };
  }
  return out;
}

// Read the positions book out of a full settings object (missing -> {}).
function fromSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  return normalizePositions(s[POSITIONS_KEY]);
}

// Validate one drag payload { id, x, y }. Returns { id, x, y } or null for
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
  return { id, x, y };
}

module.exports = {
  POSITIONS_KEY,
  normalizePositions,
  fromSettings,
  normalizePositionEntry,
};
