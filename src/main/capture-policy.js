// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: Star Citizen window capture policy (HUD-2, ticket 1413).
 *
 * Pure helpers, no Electron, so plain node can unit-test them.
 *
 * Rules (ticket 1413):
 * - Capture ONLY the Star Citizen window when window capture is available
 *   (never the whole desktop).
 * - When the game window cannot be found or the game is not running, reading
 *   pauses (this module returns a pause decision; the caller stops capture).
 * - Star Citizen must run borderless or windowed; exclusive fullscreen gets
 *   a clear notice instead of a silent capture failure.
 *
 * Series hard rules: no telemetry, no game memory reads, no injection, no
 * input into the game. This module only decides WHEN and WHAT to capture.
 */

"use strict";

const { isStarCitizenWindow } = require("./game-window");

// Read states the capture/reader supervisor can be in.
const CaptureState = Object.freeze({
  Idle: "idle",               // reader off
  WaitingForGame: "waiting",  // game not running/found; capture stopped
  Capturing: "capturing",     // live capture of the game window
  FullscreenBlocked: "fullscreen-blocked", // exclusive fullscreen: notice only
  Error: "error",
});

// True when a desktop-capturer source row names the Star Citizen window.
// Sources carry { id, name, display_id }; the name is the window title.
// The same process/class rule as game-window.js applies: a source is only
// acceptable when its name identifies Star Citizen AND it is not a browser
// tab or launcher. display_id "" is the whole desktop - never acceptable
// as a window source (the ticket forbids whole-desktop capture).
function isGameCaptureSource(row) {
  if (!row || typeof row !== "object") return false;
  const id = String(row.id || "");
  const displayId = String(row.display_id == null ? "" : row.display_id);
  if (!id) return false;
  // Whole-desktop sources have no display id in some Electron versions, or a
  // non-empty one in others; the safest rule: only window sources whose name
  // matches the game are acceptable. "screen:" ids are whole-desktop.
  if (/^screen:/i.test(id)) return false;
  // A browser or launcher source never matches, even with a game-looking
  // name (title alone is never the match).
  const name = String(row.name || "");
  if (!/star\s*citizen/i.test(name)) return false;
  return true;
}

// True when a wmctrl geometry says the window is hidden/minimized: the
// wmctrl -l -G -x state column (scanned from the end, the title is last) or
// dashed/zero-size geometry (a hidden window reports dashes or 0x0).
function windowHiddenFromWmctrl(row) {
  if (!row || typeof row !== "object") return false;
  const st = String(row.state || "");
  if (st && st !== "-" && st !== "h" && st !== "hm") return false; // explicit shown state
  if (st === "h" || st === "hm") return true;
  const x = Number(row.x);
  const y = Number(row.y);
  const w = Number(row.width);
  const h = Number(row.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) return true;
  return w <= 0 || h <= 0;
}

// True when the game window facts say the game is in front: it was found,
// it is not hidden/minimized, and it is not behind another window. facts:
// { gameFound, gameInFront, gameHidden } - gameInFront defaults to false
// (an unproven "in front" is treated as not in front, so reading pauses).
// The follow poll proves this from the desktop stack order.
function gameInFront(facts) {
  const f = facts && typeof facts === "object" ? facts : {};
  return f.gameFound === true && f.gameHidden !== true && f.gameInFront === true;
}

// Decide whether the game window reports exclusive fullscreen. A window can
// only be exclusive-fullscreen while it is the frontmost window (exclusive
// fullscreen always covers everything), so it is only judged when the game
// is in front. facts: { gameFound, gameInFront, gameHidden, fullscreen } -
// fullscreen is the follow poll's verdict from window properties; junk is
// false (never guess "fullscreen" from a missing property).
function gameExclusiveFullscreen(facts) {
  const f = facts && typeof facts === "object" ? facts : {};
  if (f.fullscreen !== true) return false;
  return gameInFront(f);
}

// Pick the capture source for the game window from a list of desktop-capturer
// sources. Returns the source row or null (never the desktop).
function pickGameSource(sources, opts) {
  const rows = Array.isArray(sources) ? sources : [];
  const exact = rows.find((row) => isGameCaptureSource(row));
  if (exact) return exact;
  // On Linux Wayland (xdg-desktop-portal ScreenCast), desktopCapturer.getSources({ types: ["window"] })
  // returns the window source the user explicitly selected in the portal dialog, whose synthetic name
  // often does not include "Star Citizen". Never accept whole-desktop ("screen:") sources.
  const o = opts && typeof opts === "object" ? opts : {};
  if (o.allowWaylandPortalWindow) {
    return rows.find((row) => {
      if (!row || typeof row !== "object") return false;
      const id = String(row.id || "");
      return Boolean(id) && !/^screen:/i.test(id);
    }) || null;
  }
  return null;
}

// Decide the capture state from the current game-window facts.
// facts: {
//   readerEnabled: boolean,       // the user turned reading on
//   gameFound: boolean,           // the follow poll found the game window
//   gameInFront: boolean,         // the game window is the frontmost window
//   gameHidden: boolean,          // the game window is minimized/withdrawn
//   gameRect: {x,y,width,height} | null,
//   exclusiveFullscreen: boolean, // the game window reports fullscreen state
//   windowCaptureAvailable: boolean, // desktopCapturer returned window sources
// }
// Returns { state, notice, sourceHint }.
// - readerEnabled false -> Idle (stop capture, unload reader).
// - exclusiveFullscreen -> FullscreenBlocked with a clear notice (the game
//   must be borderless or windowed).
// - game not found OR game not in front -> WaitingForGame (pause: stop
//   capture, unload reader).
// - otherwise Capturing.
function decideCaptureState(facts) {
  const f = facts && typeof facts === "object" ? facts : {};
  if (!f.readerEnabled) {
    return { state: CaptureState.Idle, notice: null, sourceHint: null };
  }
  if (f.exclusiveFullscreen) {
    return {
      state: CaptureState.FullscreenBlocked,
      notice: "Star Citizen is in exclusive fullscreen. Switch the game to borderless (windowed fullscreen) or windowed mode so the overlay can capture the game window.",
      sourceHint: null,
    };
  }
  if (!f.gameFound) {
    return { state: CaptureState.WaitingForGame, notice: null, sourceHint: null };
  }
  if (!gameInFront(f)) {
    // Star Citizen is running but minimized or behind another window:
    // reading pauses (capture stops, the reader is unloaded) until it is
    // in front again.
    return { state: CaptureState.WaitingForGame, notice: null, sourceHint: null };
  }
  if (!f.windowCaptureAvailable) {
    // Window capture unavailable (e.g. no window sources): the ticket says
    // capture only the game window when window capture IS available; without
    // it we do not fall back to whole-desktop capture.
    return {
      state: CaptureState.WaitingForGame,
      notice: "Window capture is not available; waiting for the game window (whole-desktop capture is not used).",
      sourceHint: null,
    };
  }
  return { state: CaptureState.Capturing, notice: null, sourceHint: null };
}

// When the picture is not changing, back off: return the next delay before
// another capture round. unchangedRounds counts consecutive identical frames
// (the caller fingerprints frames). The backoff grows from baseMs to a cap,
// then holds; any change resets to baseMs.
function backoffDelay(unchangedRounds, baseMs, capMs) {
  const base = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : 1000;
  const cap = Number.isFinite(capMs) && capMs > 0 ? capMs : 10000;
  const n = Number.isFinite(unchangedRounds) && unchangedRounds > 0 ? Math.floor(unchangedRounds) : 0;
  if (n <= 0) return base;
  const grown = Math.min(cap, base * Math.pow(2, Math.min(n, 20)));
  return grown;
}

module.exports = {
  CaptureState,
  isGameCaptureSource,
  pickGameSource,
  decideCaptureState,
  backoffDelay,
  gameInFront,
  gameExclusiveFullscreen,
  windowHiddenFromWmctrl,
};
