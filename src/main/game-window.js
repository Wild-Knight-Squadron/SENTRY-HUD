// SPDX-License-Identifier: GPL-3.0-only
/*
 * Pure helpers for the in-game HUD window of SENTRY-HUD (HUD-1, ticket 1412).
 *
 * Electron-free so plain node can unit-test window matching and the
 * follow/geometry math. Modeled on SENTRY Overlay's src/main/game-window.js
 * (read as reference only; no code is copied from the private repo).
 *
 * Series hard rules honored here:
 * - Star Citizen is matched by process name or the known game window class,
 *   never by title alone (browsers and launchers carry game-looking titles).
 * - No Star Citizen telemetry is ever read (HUD-1 has no reader at all;
 *   later steps read names from the game window with IRIS only).
 * - No game memory reads, no injection, no input into the game. The overlay
 *   is a separate transparent window placed over the game window.
 */

"use strict";

// The real Star Citizen game window class, as reported by GetClassName for
// the StarCitizen.exe main window (SDL2 apps report SDL_app). Title is only
// a secondary signal and may never match on its own.
const GAME_WINDOW_CLASS = "SDL_app";

// --- desktop window-stack order (frontmost detection, HUD-2 correction) ---
// The frontmost window is the stack order's first non-empty line. Parsers
// turn tool output into an ordered id list; the shared rule below decides
// whether the game window is the frontmost window. Title alone never
// matches; ids must be non-empty.
//
// wmctrl -l prints the stack order (frontmost first), so the same ids the
// follow poll already parses carry the stack order; the first entry is the
// frontmost window.

function parseStackOrderLines(text) {
  return String(text == null ? "" : text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

// Stack order from wmctrl -l output: frontmost first. Junk lines (too few
// tokens or a non-hex id) are skipped, never counted.
function parseWmctrlStackOrder(text) {
  const ids = [];
  for (const line of parseStackOrderLines(text)) {
    const tokens = line.split(/\s+/);
    if (tokens.length < 7) continue; // not a window row
    const id = tokens[0];
    if (!/^0x[0-9a-fA-F]+$/i.test(id)) continue;
    ids.push(id.toLowerCase());
  }
  return ids;
}

// Stack order from xprop _NET_CLIENT_LIST_STACKING output. The raw EWMH
// property lists windows BOTTOM-TO-TOP (bottom of the stack first), so the
// parsed list is REVERSED here: the result is frontmost first, matching
// parseWmctrlStackOrder and gameWindowIsFrontmost. Junk input returns [].
function parseXpropStackOrder(text) {
  const colon = String(text == null ? "" : text).indexOf(":");
  if (colon < 0) return [];
  const rest = String(text).slice(colon + 1);
  const out = [];
  const re = /0x[0-9a-fA-F]+/g;
  let m = re.exec(rest);
  while (m) {
    out.push(m[0].toLowerCase());
    m = re.exec(rest);
  }
  out.reverse();
  return out;
}

// Normalize a window id (number 0x53e0007, hex string, or decimal string)
// to a canonical 0x... lowercase string WITHOUT leading zeros (wmctrl prints
// zero-padded ids, xprop does not; "3", "0x3" and 3 must all match).
// Junk returns "".
function normalizeWindowId(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return "0x" + Math.trunc(value).toString(16);
  }
  const raw = String(value == null ? "" : value).trim().toLowerCase();
  if (/^0x[0-9a-fA-F]+$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) ? "0x" + n.toString(16) : "";
  }
  if (/^\d+$/.test(raw)) return "0x" + Number(raw).toString(16);
  return "";
}

// True when the game window is the frontmost window in the desktop stack,
// ignoring windows in ignoreIds (the always-on-top SENTRY-HUD overlay sits
// above the game window by design and must never make the game look "not in
// front"). stackOrder: array of ids, frontmost first. gameWindowId: number
// or string. Junk ids or stacks return false (an unproven "in front" is not
// in front).
function gameWindowIsFrontmost(stackOrderIds, gameWindowId, ignoreIds) {
  if (!Array.isArray(stackOrderIds) || stackOrderIds.length === 0) return false;
  const wanted = normalizeWindowId(gameWindowId);
  if (!wanted) return false;
  const ignore = new Set();
  if (Array.isArray(ignoreIds)) {
    for (const raw of ignoreIds) {
      const id = normalizeWindowId(raw);
      if (id) ignore.add(id);
    }
  }
  for (const raw of stackOrderIds) {
    const id = normalizeWindowId(raw);
    if (!id || ignore.has(id)) continue;
    return id === wanted;
  }
  return false;
}

function isStarCitizenWindow(row) {
  if (!row || typeof row !== "object") return false;
  const proc = String(row.processName || row.exe || row.process || "").replace(/\\/g, "/").toLowerCase();
  const base = proc.split("/").pop();
  if (base === "starcitizen.exe" || base === "starcitizen") return true;
  // Known non-game processes never match, even with a game-looking title.
  if (/^(chrome|msedge|firefox|opera|brave|vivaldi|edge)\.exe$/.test(base)) return false;
  const cls = String(row.windowClass || "").trim().toLowerCase();
  if (cls && (cls === GAME_WINDOW_CLASS.toLowerCase() || cls.includes("starcitizen"))) return true;
  // Title alone is not a match: browsers, wikis and launchers are rejected
  // even when their title contains "Star Citizen".
  return false;
}

function roundRect(rect) {
  if (!rect) return null;
  const x = Math.round(Number(rect.x));
  const y = Math.round(Number(rect.y));
  const width = Math.round(Number(rect.width));
  const height = Math.round(Number(rect.height));
  if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1) return null;
  return { x, y, width, height };
}

// Place the overlay window exactly over the game window rect. The overlay is
// frameless and covers the full game window so name tags can be drawn at any
// game-window fraction. Returns null for junk input (never throws).
function overlayBoundsForGameRect(rect) {
  return roundRect(rect);
}

// True when the overlay should be visible: the game window was found and has
// usable bounds. Junk payloads keep the overlay hidden rather than showing
// it over nothing.
function overlayVisible(gameState) {
  const state = gameState && typeof gameState === "object" ? gameState : {};
  const rect = state.bounds || state.clientArea;
  return Boolean(state.attached) && roundRect(rect) !== null;
}

module.exports = {
  GAME_WINDOW_CLASS,
  isStarCitizenWindow,
  roundRect,
  overlayBoundsForGameRect,
  overlayVisible,
  parseStackOrderLines,
  parseWmctrlStackOrder,
  parseXpropStackOrder,
  gameWindowIsFrontmost,
};
