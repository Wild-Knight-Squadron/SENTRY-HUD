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

const GAME_WINDOW_CLASS = "SDL_app";

function parseStackOrderLines(text) {
  return String(text == null ? "" : text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function parseWmctrlStackOrder(text) {
  const ids = [];
  for (const line of parseStackOrderLines(text)) {
    const tokens = line.split(/\s+/);
    if (tokens.length < 7) continue;
    const id = tokens[0];
    if (!/^0x[0-9a-fA-F]+$/i.test(id)) continue;
    ids.push(id.toLowerCase());
  }
  return ids;
}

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
  if (/^(chrome|msedge|firefox|opera|brave|vivaldi|edge)\.exe$/.test(base)) return false;
  const cls = String(row.windowClass || "").trim().toLowerCase();
  if (cls) {
    const parts = cls.split(".");
    const want = GAME_WINDOW_CLASS.toLowerCase();
    if (cls === want || cls.includes("starcitizen") || parts.includes(want)) return true;
  }
  return false;
}

function isStarCitizenProcessCmdline(cmdline) {
  const tokens = Array.isArray(cmdline)
    ? cmdline
    : String(cmdline == null ? "" : cmdline).split(/[\0\s]+/);
  for (const raw of tokens) {
    const norm = String(raw || "").replace(/\\/g, "/").toLowerCase();
    const base = norm.split("/").pop();
    if (base === "starcitizen.exe" || base === "starcitizen") return true;
  }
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

function overlayBoundsForGameRect(rect) {
  return roundRect(rect);
}

function overlayVisible(gameState) {
  const state = gameState && typeof gameState === "object" ? gameState : {};
  const rect = state.bounds || state.clientArea;
  return Boolean(state.attached) && roundRect(rect) !== null;
}

module.exports = {
  GAME_WINDOW_CLASS,
  isStarCitizenWindow,
  isStarCitizenProcessCmdline,
  roundRect,
  overlayBoundsForGameRect,
  overlayVisible,
  parseStackOrderLines,
  parseWmctrlStackOrder,
  parseXpropStackOrder,
  gameWindowIsFrontmost,
};
