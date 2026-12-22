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
};
