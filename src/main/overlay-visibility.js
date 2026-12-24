// SPDX-License-Identifier: GPL-3.0-only
/*
 * Pure helpers for SENTRY-HUD overlay visibility (HUD-13, issue #13).
 *
 * Electron-free. The rule in one sentence: the overlay shows only when
 * Star Citizen is actually detected, when interact mode is on, or when the
 * persisted "Keep overlay visible even when Star Citizen is not detected"
 * option is on. Keeping the overlay visible is a persisted setting (it
 * survives restarts); game detection is never persisted.
 *
 * Before this module the visibility rule lived inline in main.js three
 * times with a stale-state hazard at startup (the window loaded before the
 * first game check and a process-only detection could attach it to the
 * whole display while the game was still booting) and the keep-visible
 * option was in-memory only (unchecked every launch).
 */

"use strict";

const KEEP_VISIBLE_KEY = "***";

// Only a real boolean persists; anything else is off (never guess).
function normalizeKeepOverlayVisible(value) {
  return value === true;
}

// Pure visibility rule shared by every call site:
//   show = gameDetected || interactMode || keepOverlayVisible
// A missing gameDetected is false (never show on unknown state).
function overlayShouldShow(options) {
  const o = options && typeof options === "object" ? options : {};
  const gameDetected = o.gameDetected === true;
  const interact = o.interact === true;
  const keep = normalizeKeepOverlayVisible(o.keepVisible);
  return gameDetected || interact || keep;
}

// Whether a detected game window row counts as "game running". A real game
// window (wmctrl/xprop matched) is on screen unless it explicitly reports
// hidden (minimized/withdrawn): a hidden window is not on screen, so the
// overlay stays hidden unless the keep-visible option is on. A row with no
// state information is treated as on screen (unknown is not hidden).
function gameRowIsOnScreen(row) {
  if (!row || typeof row !== "object") return false;
  const hidden = row.hidden === true || String(row.state || "") === "hidden";
  if (hidden) return false;
  return true;
}

module.exports = {
  KEEP_VISIBLE_KEY,
  normalizeKeepOverlayVisible,
  overlayShouldShow,
  gameRowIsOnScreen,
};
