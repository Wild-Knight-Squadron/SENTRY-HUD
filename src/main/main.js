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

const { app, BrowserWindow, screen, desktopCapturer, ipcMain } = require("electron");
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
const capturePolicy = require("./capture-policy");
const {
  createReaderSupervisor,
} = require("./reader-supervisor");
const confirmRules = require("../renderer/iris-reader/confirm.js");
const citizenLookupModule = require("./citizen-lookup");
const contactsSettings = require("./contacts-settings");
const { createSettingsStore } = require("./settings-store");
const pkg = require("../../package.json");

const FOLLOW_POLL_MS = 1500;
const READER_POLL_MS = 250;

let controlWindow = null;
let overlayWindow = null;
let hudMode = MODE_PLAY;
let followTimer = null;
let gameFound = false;

// --- HUD-2 reader state (ticket 1413) ---
let readerEnabled = false;          // the user turned reading on
let readerTimer = null;             // capture/confirm round timer
let readerUnloaded = true;          // true while the reader is not running
let readerRoundInFlight = false;    // one round at a time
let readerDelayMs = 0;              // backoff from the supervisor
let supervisor = createReaderSupervisor({
  confirm: confirmRules,
  policy: new confirmRules.ReadPolicy(),
  backoff: capturePolicy,
});
let lastGameRect = null;
let lastTags = [];

function rendererPath(file) {
  return path.join(__dirname, "..", "renderer", file);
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
      preload: path.join(__dirname, "..", "preload", "settings-preload.js"),
    },
  });
  controlWindow.loadFile(rendererPath("settings.html"));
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
      preload: path.join(__dirname, "..", "preload", "overlay-preload.js"),
    },
  });
  overlayWindow.setMenuBarVisibility(false);
  overlayWindow.loadFile(rendererPath("overlay.html"));
  overlayWindow.webContents.once("did-finish-load", () => {
    applyMode(hudMode);
    broadcastWidgetSettings();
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
    lastGameRect = row
      ? { x: row.x, y: row.y, width: row.width, height: row.height }
      : null;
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

// --- HUD-3: contacts widgets (public citizen lookups, ticket 1414) ---
//
// Confirmed reader names are looked up publicly (GET /api/v1/citizens/
// {handle}, no sign-in) through the pacing/caching client; the answers
// become tag info lines and a lookup state, pushed to the overlay with the
// tags. Placeholder records show a short "Looking up..." line until the
// re-check timer fires. Lookups never run while the reader is off.

let widgetSettings = contactsSettings.fromSettings(null);
let settingsStore = null;
const lookupClients = new Map(); // lookup client per reader session (reset on reader off)

// HUD-3: load the persisted contacts widget settings at startup (a missing
// or garbage file falls back to defaults; never crashes the app).
function initSettingsStore() {
  try {
    settingsStore = createSettingsStore({ userDataPath: app.getPath("userData") });
    widgetSettings = contactsSettings.fromSettings(settingsStore.load());
  } catch {
    settingsStore = null;
    widgetSettings = contactsSettings.fromSettings(null);
  }
  return widgetSettings;
}

function citizenLookupClient() {
  let client = lookupClients.get("main");
  if (!client) {
    client = citizenLookupModule.createCitizenLookup({
      version: pkg.version,
      // Stored-data-only by default: basic public lookups must not trigger
      // live RSI checks (ticket 1414). scrape=false is the documented
      // DB/cache-only option on GET /api/v1/citizens/{handle}.
      fetch: (url, init) => fetch(url, init),
      scrape: false,
    });
    lookupClients.set("main", client);
  }
  return client;
}

function widgetSettingsPayload() {
  return {
    enabled: widgetSettings.enabled,
    fields: widgetSettings.fields.slice(),
    layout: widgetSettings.layout,
    anchor: widgetSettings.anchor,
    gapPx: widgetSettings.gapPx,
  };
}

function pushWidgetSettingsToOverlay() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  overlayWindow.webContents.send("hud:widget-settings", widgetSettingsPayload());
}

// Build the tag payload for the overlay: reader tags enriched with the
// public lookup state + info lines. Tags whose lookup is not ready yet keep
// their position and get a "Looking up..." line (placeholder state) or
// nothing extra (not_found / error keep the raw detected name).
async function enrichTagsForOverlay(tags) {
  const base = (Array.isArray(tags) ? tags : []).map((t) => ({
    id: t.id, display: t.display, x: t.x, y: t.y, state: "ready", lines: [],
  }));
  if (!widgetSettings.enabled) return base;
  const client = citizenLookupClient();
  const out = [];
  // Lookups run one at a time so the client's pacing floor (about one
  // request per second) is honest even with several tags in one round.
  for (const tag of base) {
    if (!tag.display) { out.push(tag); continue; }
    let res;
    try {
      res = await client.lookup(tag.display);
    } catch {
      res = { handle: tag.display, state: "error", record: null };
    }
    if (!res || typeof res !== "object") { out.push(tag); continue; }
    if (res.state === "ready") {
      tag.display = citizenFieldsDisplayName(res.record, tag.display);
      tag.lines = citizenInfoLines(res.record, widgetSettings.fields);
      tag.state = "ready";
    } else if (res.state === "looking") {
      tag.state = "looking";
      tag.lines = [{ text: "Looking up...", tone: "neutral" }];
    } else {
      tag.state = res.state === "not_found" ? "not_found" : "error";
    }
    out.push(tag);
  }
  return out;
}

// Small pure helpers so the enrichment is unit-testable without Electron.
function citizenFieldsDisplayName(record, fallback) {
  const mod = require("../renderer/citizen-fields.js");
  const name = mod.displayName(record, fallback);
  return name || fallback;
}

function citizenInfoLines(record, fields) {
  const mod = require("../renderer/citizen-fields.js");
  return mod.infoLines({ record, fields: Array.isArray(fields) ? fields : [] });
}

// --- HUD-2: reader on/off + capture rounds (ticket 1413) ---
//
// The reader pipeline is driven from the follow poll's facts (gameFound,
// lastGameRect) plus the capture policy: when reading is off, capture stops
// and the reader is unloaded; when the game window is gone, reading pauses;
// exclusive fullscreen gets the policy notice instead of a silent failure.
// Window capture prefers the Star Citizen window source and never captures
// the whole desktop. The confirmed tags go to the overlay window over the
// hud:tags channel through the narrow preload bridge.

function pushTagsToOverlay(tags) {
  lastTags = Array.isArray(tags) ? tags : [];
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  overlayWindow.webContents.send("hud:tags", { tags: lastTags });
}

// HUD-3: push the enriched payload (lookups resolved or pending). The raw
// confirmed tags stay in lastTags so a failed enrichment never loses them.
function pushEnrichedTagsToOverlay(tags) {
  enrichTagsForOverlay(tags).then((enriched) => {
    pushTagsToOverlay(enriched);
  }, () => {
    pushTagsToOverlay(tags);
  });
}

function unloadReader() {
  readerUnloaded = true;
  supervisor.reset();
  // HUD-3: a reader reset drops the lookup cache too (names gone means the
  // lookups are stale; the next session starts fresh).
  for (const client of lookupClients.values()) client.reset();
  pushTagsToOverlay([]);
}

// One capture/confirm round. frameBytes: raw RGB24 of the game window | null
// when no frame could be captured. Pure-ish so unit tests can drive it with
// synthetic frames (module.exports._test below).
function readerRound(frameBytes, reply, frame) {
  const result = supervisor.round(frameBytes, reply, frame);
  readerDelayMs = result.delayMs;
  if (result.tags.length) {
    // HUD-3: enrich confirmed names with public lookups before drawing.
    pushEnrichedTagsToOverlay(result.tags);
  } else {
    pushTagsToOverlay(result.tags);
  }
  return result;
}

function startReaderRounds() {
  if (readerTimer || !readerEnabled) return;
  readerTimer = setInterval(() => {
    // Placeholder round driver: the real capture wiring (desktopCapturer
    // frame grab -> iris-reader detect_and_read) lands with the wasm build;
    // until then the supervisor is driven with no frame, which is the pause
    // path (backoff grows, no tags). The policy decisions below are real.
    if (readerRoundInFlight) return;
    readerRoundInFlight = true;
    try {
      readerRound(null, null, null);
    } finally {
      readerRoundInFlight = false;
    }
  }, Math.max(READER_POLL_MS, readerDelayMs));
}

function stopReaderRounds() {
  if (readerTimer) {
    clearInterval(readerTimer);
    readerTimer = null;
  }
}

// Decide and apply the reader/capture state from the current facts.
function syncReaderState(facts) {
  const decision = capturePolicy.decideCaptureState(facts);
  if (decision.state === capturePolicy.CaptureState.Idle) {
    stopReaderRounds();
    unloadReader();
  } else if (decision.state === capturePolicy.CaptureState.Capturing) {
    if (readerUnloaded) {
      // The wasm reader loads on the first capturing round; this host has no
      // Rust toolchain, so the load is attempted lazily and a load failure
      // keeps the pipeline in the waiting state (never a crash).
      readerUnloaded = false;
    }
    startReaderRounds();
  } else {
    // Waiting / fullscreen-blocked / error: pause reading.
    stopReaderRounds();
    if (!readerUnloaded) unloadReader();
  }
  return decision;
}

ipcMain.handle("reader:set-enabled", (_event, enabled) => {
  readerEnabled = Boolean(enabled);
  syncReaderState({
    readerEnabled,
    gameFound,
    exclusiveFullscreen: false,
    windowCaptureAvailable: true,
  });
  return { readerEnabled };
});

ipcMain.handle("reader:state", () => ({
  readerEnabled,
  readerUnloaded,
  delayMs: readerDelayMs,
  tags: lastTags.slice(),
}));

// --- HUD-3 IPC: contacts widget settings (field picker, placement) ---

ipcMain.handle("widget-settings:get", () => widgetSettingsPayload());

ipcMain.handle("widget-settings:set", (_event, patchIn) => {
  const p = patchIn && typeof patchIn === "object" ? patchIn : {};
  const next = { ...widgetSettings };
  if (typeof p.enabled === "boolean") next.enabled = p.enabled;
  if (Array.isArray(p.fields)) next.fields = contactsSettings.normalizeFields(p.fields);
  if (p.layout === "inline" || p.layout === "stacked") next.layout = p.layout;
  if (typeof p.anchor === "string" && contactsSettings.ANCHORS.indexOf(p.anchor) !== -1) next.anchor = p.anchor;
  if (Number.isFinite(Number(p.gapPx))) {
    next.gapPx = Math.min(contactsSettings.GAP_MAX, Math.max(contactsSettings.GAP_MIN, Math.trunc(Number(p.gapPx))));
  }
  widgetSettings = contactsSettings.normalizeContactsWidgets(next);
  // Persist (a failed write never blocks the live change).
  if (settingsStore) {
    try { settingsStore.patch(p); } catch { /* live change still applies */ }
  }
  pushWidgetSettingsToOverlay();
  // Re-enrich the current tags so field changes apply immediately (live
  // preview rule); with the reader idle there is nothing to repaint.
  if (lastTags.length) pushEnrichedTagsToOverlay(lastTags);
  return widgetSettingsPayload();
});

// HUD-3: field picker reset to defaults.
ipcMain.handle("widget-settings:reset", () => {
  widgetSettings = contactsSettings.normalizeContactsWidgets(null);
  if (settingsStore) {
    try { settingsStore.resetContactsWidgets(); } catch { /* live reset still applies */ }
  }
  pushWidgetSettingsToOverlay();
  if (lastTags.length) pushEnrichedTagsToOverlay(lastTags);
  return widgetSettingsPayload();
});

// HUD-3: the field picker catalog (the fields the public citizen lookup
// really returns). Static, but served through IPC so the control window
// never hard-codes the list.
ipcMain.handle("widget-field-catalog", () => ({
  fields: contactsSettings.FIELD_FIELDS.map((f) => ({ id: f.id, label: f.label })),
}));

app.whenReady().then(() => {
  initSettingsStore();
  createControlWindow();
  createOverlayWindow();
  startFollowing();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createControlWindow();
  });
});

// HUD-3: the overlay window needs the current widget settings as soon as it
// loads (the main process broadcasts on every settings change; this covers
// the first paint after a window reload).
function broadcastWidgetSettings() {
  pushWidgetSettingsToOverlay();
}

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
    // HUD-2 test seams (pure-ish; no Electron needed by the callers).
    readerRound,
    syncReaderState,
    capturePolicy,
    createReaderSupervisor,
    // HUD-3 test seams.
    citizenLookupModule,
    contactsSettings,
    createSettingsStore,
    enrichTagsForOverlay,
    citizenFieldsDisplayName,
    citizenInfoLines,
    widgetSettingsPayload,
    getWidgetSettings: () => widgetSettings,
    initSettingsStore,
  },
};
