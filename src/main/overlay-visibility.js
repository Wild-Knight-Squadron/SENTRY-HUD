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
 *
 * Review correction 2 (issue #13): a process-only detection row must not be
 * rejected outright either. On KDE Wayland the window list (wmctrl) cannot
 * see the game window, so a RUNNING Star Citizen session is detected only
 * as the process-only row. The row is judged by positive on-screen signals:
 * a live capture of the game window source (a window being captured right
 * now is mapped and on screen). A leftover process with no game window
 * produces no capture frames, so it stays hidden. Row geometry alone is
 * NOT a signal: the process-only row carries the primary-display bounds by
 * construction, so it looks "real" whether the game window exists or not.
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

// Whether a detection row names a process-only fallback rather than a real
// matched game window. On Wayland the window list cannot see the game
// window, so the poll falls back to the StarCitizen.exe process existing
// (/proc). Those rows carry via "proc"/"proc-wayland" and the marker id
// "wayland-proc".
function isProcessOnlyRow(row) {
  if (!row || typeof row !== "object") return false;
  const via = String(row.via || "");
  if (via === "proc" || via === "proc-wayland") return true;
  return String(row.id || "") === "wayland-proc";
}

// Positive on-screen verdict for a process-only row. The process existing
// is NOT proof (a game can be booting, shutting down, or a leftover process
// with no window). The signal that proves the window is on screen is a live
// capture: the capture round grabbed a frame of the game window source, and
// a window that is being captured right now is mapped. Row geometry is not
// used here: the process-only row carries the primary-display bounds by
// construction (findGameWindow fills them from the primary display), so it
// reports finite geometry whether or not the game window exists.
function processRowIsOnScreen(row, liveFrame) {
  if (!row || typeof row !== "object") return false;
  return liveFrame === true;
}

// Whether a detected game window row counts as "game running" (and the
// overlay may show for it).
// - A real matched window (wmctrl/xprop) is on screen unless it explicitly
//   reports hidden (minimized/withdrawn).
// - A process-only row (Wayland /proc fallback) is judged by the positive
//   capture signal only: on-screen when the last capture round grabbed a
//   frame of the game window source, hidden otherwise (booting, shutting
//   down, or a leftover process with no game window).
function gameRowIsOnScreen(row, liveFrame) {
  if (!row || typeof row !== "object") return false;
  if (isProcessOnlyRow(row)) {
    return processRowIsOnScreen(row, liveFrame);
  }
  const hidden = row.hidden === true || String(row.state || "") === "hidden";
  if (hidden) return false;
  return true;
}

module.exports = {
  KEEP_VISIBLE_KEY,
  normalizeKeepOverlayVisible,
  overlayShouldShow,
  isProcessOnlyRow,
  processRowIsOnScreen,
  gameRowIsOnScreen,
};