// SPDX-License-Identifier: GPL-3.0-only
/*
 * Pure helpers for SENTRY-HUD window chrome and modes (HUD-1, ticket 1412).
 *
 * Electron-free. The in-game overlay window is frameless, transparent and
 * click-through in play mode. Interact mode (the HUD equivalent of SENTRY
 * Overlay's config mode) is the only mode where the overlay takes input;
 * lookup windows are invisible outside interact mode. Those rules live here
 * as pure functions so the main process and the unit tests share one
 * definition.
 */

"use strict";

const MODE_PLAY = "play";
const MODE_INTERACT = "interact";

function normalizeMode(mode) {
  return mode === MODE_INTERACT ? MODE_INTERACT : MODE_PLAY;
}

// The overlay window takes the mouse only in interact mode. In play mode it
// is always click-through, whatever the UI thinks. Strict boolean test: any
// truthy non-boolean would capture the mouse in play, which is a
// click-through hazard.
function overlayTakesMouse(mode) {
  return normalizeMode(mode) === MODE_INTERACT;
}

// Ignore-mouse option for the Electron window, derived from the mode.
function overlayIgnoreMouseOptions(mode) {
  return { ignore: !overlayTakesMouse(mode) };
}

// Lookup windows (citizen/org lookups, reputation panels) are invisible
// outside interact mode. Only the contacts widgets show in play mode.
function lookupWindowsVisible(mode) {
  return normalizeMode(mode) === MODE_INTERACT;
}

module.exports = {
  MODE_PLAY,
  MODE_INTERACT,
  normalizeMode,
  overlayTakesMouse,
  overlayIgnoreMouseOptions,
  lookupWindowsVisible,
};
