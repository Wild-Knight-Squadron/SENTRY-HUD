// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD main process (HUD-1 scaffold, ticket 1412).
 *
 * Two windows:
 * - the control/settings window (normal desktop window),
 * - the frameless, transparent in-game overlay window.
 *
 * The overlay follows the Star Citizen window the way SENTRY Overlay's
 * in-game overlay does: a poll finds the game window (process name or the
 * known game window class, never title alone) and the overlay is placed over
 * the game window rect. When the game window cannot be found the overlay is
 * hidden instead of floating over nothing.
 *
 * Play mode: the overlay is click-through (ignore mouse events always).
 * Interact mode: the overlay takes input. Lookup windows stay invisible
 * outside interact mode (later steps add them; the policy helpers already
 * encode the rule).
 *
 * Series hard rules: no Star Citizen telemetry is read at all; no game
 * memory reads, no injection, no input into the game. Star Citizen is only
 * located as a window to follow.
 */

"use strict";

const { app, BrowserWindow, screen } = require("electron");
const path = require("path");
const { execFile } = require("child_process");
const {
  isStarCitizenWindow,
  overlayBoundsForGameRect,
  overlayVisible,
} = require("./game-window");
const {
  MODE_PLAY,
  MODE_INTERACT,
  normalizeMode,
  overlayIgnoreMouseOptions,
} = require("./window-policy");

const FOLLOW_POLL_MS = 1500;

let controlWindow = null;
let overlayWindow = null;
let hudMode = MODE_PLAY;
let followTimer = null;
let gameFound = false;

function rendererUrl(file) {
  return "file://" + path.join(__dirname, "..", "renderer", file);
}

function createControlWindow() {
  if (controlWindow && !controlWindow.isDestroyed()) return controlWindow;
  controlWindow = new BrowserWindow({
    width: 900,
    height: 640,
    title: "SENTRY-HUD",
    backgroundColor: "#0b1420",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  controlWindow.loadFile(rendererUrl("settings.html"));
  controlWindow.on("closed", () => { controlWindow = null; });
  return controlWindow;
}

function createOverlayWindow() {
  if (overlayWindow && !overlayWindow.isDestroyed()) return overlayWindow;
  const primary = screen.getPrimaryDisplay();
  const area = primary && primary.workArea ? primary.workArea : { x: 0, y: 0, width: 1280, height: 720 };
  overlayWindow = new BrowserWindow({
    x: area.x,
    y: area.y,
    width: area.width,
    height: area.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  overlayWindow.setMenuBarVisibility(false);
  overlayWindow.loadFile(rendererUrl("overlay.html"));
  overlayWindow.webContents.once("did-finish-load", () => {
    applyMode(hudMode);
    if (gameFound) overlayWindow.show();
  });
  overlayWindow.on("closed", () => { overlayWindow = null; });
  return overlayWindow;
}

function applyMode(mode) {
  hudMode = normalizeMode(mode);
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.setIgnoreMouseEvents(overlayIgnoreMouseOptions(hudMode).ignore, { forward: true });
    overlayWindow.webContents.send("hud:mode", hudMode);
  }
}

// --- game-window following (X11: wmctrl, as SENTRY Overlay does on Linux) ---

function listWindows() {
  return new Promise((resolve) => {
    execFile("wmctrl", ["-l", "-G", "-x"], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(String(stdout || ""));
    });
  });
}

// Parse one wmctrl line: id desktop x y w h WM_CLASS title (state column
// appears for some window managers; scan from the end for the title).
function parseWmctrlLine(line) {
  const tokens = String(line || "").trim().split(/\s+/);
  if (tokens.length < 7) return null;
  const nums = tokens.slice(2, 6).map((t) => Number(t));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return {
    id: tokens[0],
    x: nums[0],
    y: nums[1],
    width: nums[2],
    height: nums[3],
    windowClass: tokens[6] || "",
    title: tokens.slice(7).join(" "),
  };
}

function findGameWindow() {
  return listWindows().then((out) => {
    if (out == null) return null;
    const rows = out.split(/\r?\n/).map(parseWmctrlLine).filter(Boolean);
    // Prefer a process-name match via xprop is not available here; the
    // window class SDL_app plus an executable-style class is the signal.
    const match = rows.find((row) => isStarCitizenWindow({
      windowClass: row.windowClass,
      title: row.title,
    }));
    return match || null;
  });
}

function syncOverlay() {
  findGameWindow().then((row) => {
    gameFound = Boolean(row);
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    const state = row
      ? { attached: true, bounds: { x: row.x, y: row.y, width: row.width, height: row.height } }
      : { attached: false };
    if (overlayVisible(state)) {
      const bounds = overlayBoundsForGameRect(state.bounds);
      if (bounds) overlayWindow.setBounds(bounds);
      if (!overlayWindow.isVisible()) overlayWindow.show();
    } else if (overlayWindow.isVisible()) {
      overlayWindow.hide();
    }
  });
}

function startFollowing() {
  if (followTimer) return;
  followTimer = setInterval(syncOverlay, FOLLOW_POLL_MS);
  syncOverlay();
}

app.whenReady().then(() => {
  createControlWindow();
  createOverlayWindow();
  startFollowing();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createControlWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// Exposed for unit tests only (vm-slicing drives the pure helpers; these
// handles let a desktop smoke harness inspect state without Electron APIs).
module.exports = {
  _test: {
    parseWmctrlLine,
    applyMode,
    getHudMode: () => hudMode,
  },
};
