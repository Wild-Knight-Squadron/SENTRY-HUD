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

// The interact-mode hotkey (HUD-4, ticket 1415): the same combo SENTRY
// Overlay uses for config mode. Registered through Electron globalShortcut
// (an X11 grab on Linux; see the handback notes for the Wayland caveat).
const HUD_INTERACT_HOTKEY = "CommandOrControl+Shift+S";

// A single keypress can be seen by more than one hotkey backend (the X11
// grab and a desktop portal binding), which would toggle the mode twice
// (net no change). Triggers within this window of the last accepted one are
// ignored (same safety net SENTRY Overlay uses).
const HOTKEY_TRIGGER_DEDUPE_MS = 300;

// Pure decision: given the epoch ms of this trigger and of the previous
// ACCEPTED trigger (null = none yet), decide whether to accept it.
// Returns { accept, reason }. Never throws on junk input.
function shouldAcceptHotkeyTrigger(options) {
  const o = options && typeof options === "object" ? options : {};
  const now = Number(o.now);
  const prev = o.prevAt === null || o.prevAt === undefined ? null : Number(o.prevAt);
  if (!Number.isFinite(now) || now < 0) return { accept: false, reason: "bad-time" };
  if (prev !== null && Number.isFinite(prev) && now - prev < HOTKEY_TRIGGER_DEDUPE_MS) {
    return { accept: false, reason: "dedupe-window" };
  }
  return { accept: true, reason: "accepted" };
}

module.exports = {
  MODE_PLAY,
  MODE_INTERACT,
  normalizeMode,
  overlayTakesMouse,
  overlayIgnoreMouseOptions,
  lookupWindowsVisible,
  HUD_INTERACT_HOTKEY,
  HOTKEY_TRIGGER_DEDUPE_MS,
  shouldAcceptHotkeyTrigger,
};
