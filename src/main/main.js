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

const { app, BrowserWindow, screen, desktopCapturer, ipcMain, globalShortcut, safeStorage, shell, Tray, Menu, nativeImage, session, clipboard } = require("electron");
const fs = require("fs");
const path = require("path");
const { execFile, spawn } = require("child_process");
const {
  isStarCitizenWindow,
  isStarCitizenProcessCmdline,
  overlayBoundsForGameRect,
  overlayVisible,
  parseXpropStackOrder,
  gameWindowIsFrontmost,
} = require("./game-window");
const observedPlayers = require("./observed-players");
const updateChecker = require("./update-checker");
const waylandGlobalShortcut = require("./wayland-global-shortcut");
const {
  MODE_PLAY,
  MODE_INTERACT,
  normalizeMode,
  overlayIgnoreMouseOptions,
  lookupWindowsVisible,
  HUD_INTERACT_HOTKEY,
  shouldAcceptHotkeyTrigger,
} = require("./window-policy");
const capturePolicy = require("./capture-policy");
const {
  createReaderSupervisor,
} = require("./reader-supervisor");
const confirmRules = require("../renderer/iris-reader/confirm.js");
const captureLib = require("./capture-round");
const windowMemory = require("./window-memory");
const citizenLookupModule = require("./citizen-lookup");
const contactsSettings = require("./contacts-settings");
const widgetPositions = require("./widget-positions");
// Issue #43: the overlay layout block (name-tag offset/scale + list
// widget sizes) edited in the control window's Overlay Layout editor.
const overlayLayout = require("./overlay-layout");
const contactLists = require("./contact-lists");
const { createSettingsStore } = require("./settings-store");
const overlayVisibility = require("./overlay-visibility");
const authSession = require("./auth-session");
const navcomSignin = require("./navcom-signin");
const reputationReportsModule = require("./reputation-reports");
const orgLookupModule = require("./org-lookup");
const publicSearchModule = require("./public-search");
const pkg = require("../../package.json");
const hudTray = require("./tray");
// v0.1.6 foundation (issue #25): the shared field catalog, the field
// hydration pass, the avatar image cache and the signed-in-only intel
// client. All pure modules; the clients are singletons below.
const fieldCatalog = require("../shared/field-catalog.js");
const listTable = require("../shared/list-table.js");
const fieldHydration = require("./field-hydration");
const avatarCacheModule = require("./avatar-cache");
const intelClientModule = require("./intel-client");
// Issue #51 (part 1 of #46): the shared 1-hour SENTRY-API record cache.
const recordCacheModule = require("./record-cache");
// v0.1.6 (issue #29): the in-overlay SENTRY profile viewer. profile-viewer
// is the pure shared module (click-vs-drag, history, shaping); profile-loader
// loads one full citizen/org profile through the paced, cached clients.
const profileViewerShared = require("../shared/profile-viewer.js");
const profileLoaderModule = require("./profile-loader");

// SENTRY-HUD-Source#21: window capture on Wayland goes through
// xdg-desktop-portal + PipeWire. Without this Chromium feature switch
// (Electron 31) the PipeWire / xdg-desktop-portal ScreenCast capturer
// backend is never enabled, so the portal share dialog never opens and
// the name reader captures zero frames. Same switch as the sister
// SENTRY Overlay reader (SENTRY-Overlay-Source main.js), enabled before
// app.whenReady().
if (process.platform === "linux") {
  try { app.commandLine.appendSwitch("enable-features", "WebRTCPipeWireCapturer"); } catch { /* ignore */ }
}

const FOLLOW_POLL_MS = 1500;
const READER_POLL_MS = 1000;
// The overlay window's title, as reported by wmctrl/xprop. The overlay is
// always-on-top over the game window by design, so it is ignored when
// deciding whether the game window is in front.
const OVERLAY_WINDOW_TITLE = "SENTRY-HUD Overlay";

let controlWindow = null;
let overlayWindow = null;
let hudMode = MODE_PLAY;
let followTimer = null;
let gameFound = false;
let gameDetectedVia = "";
// HUD-13 review correction: the last poll's "game window is really on screen"
// verdict (a real matched window not hidden, or a process-only row backed by
// a fresh window-liveness grab). A StarCitizen.exe process with no game window
// (booting, shutting down, leftover process) leaves this false, so the overlay
// stays hidden for it unless interact mode or the persisted keep-visible
// option is on.
let gameOnScreenFlag = false;
// HUD-13 review correction 3/4: the window-liveness signal for a process-only
// detection row. The timestamp (ms) of the last successful grab of the game
// window source through the capture the reader ALREADY has (the cached
// readerSourceId and the kept-alive capture stream): a positive "the game
// window is mapped and on screen" signal on Wayland, where the window list
// cannot see the game window. The follow poll never calls getSources and
// never opens a capture of its own (that would reopen the ScreenCast portal
// prompt every poll - issue #9). The stamp only needs to outlive the slowest
// reader backoff (LIVENESS_FRESH_MS); a live un-ended stream keeps the row on
// screen on its own (captureStreamLive), so the overlay never blinks off
// between slower rounds. A failed grab, an ended capture track, or the game
// process exiting sets captureStreamGone, which proves the window is gone.
let gameWindowLiveAt = 0;
// HUD-13 review correction 4/5: the kept-alive capture stream was opened for
// the game window source and has not ended. An approved live stream proves
// the window is there (no capture listing or prompt needed - the poll only
// reads this flag), so a running Wayland game keeps the overlay shown even
// with the reader off, before a grab, or after a cancelled prompt (no
// stream exists then; the process-only row falls back to counting, the
// documented trade-off - which does NOT apply once a gone proof exists). The
// capture host reports the track's "ended" event once
// (hud:capture-stream-ended) -> captureStreamGone, which is ONE-WAY: it is
// never cleared by stopping the reader, the reader rounds or the capture
// stream. Only a fresh successful grab (or a new approved stream, the same
// proof) clears it, so a leftover process with no game window keeps the
// overlay hidden even when the reader is toggled afterwards.
let captureStreamLive = false;
// HUD-13 review correction 5: the gone proof is ONE-WAY. Once a signal has
// proved the game window is gone (an ended track, a failed grab, or the game
// process exiting), it stays set until a fresh successful grab or a new
// approved kept-alive stream proves the window is BACK. Turning the reader
// off, stopping reader rounds or stopping the capture stream NEVER clears it:
// a leftover StarCitizen.exe process whose game window is gone keeps the
// overlay hidden even when the reader is toggled afterwards.
// SENTRY-HUD-Source#19 (the restart case): the one exception is the Star
// Citizen process itself FULLY exiting. A gone proof left behind by a game
// that has fully exited is cleared by the follow poll, so the next launch is
// not stuck hidden until a fresh approved capture. A leftover process with no
// game window keeps the proof - the reader-off path must not show the
// overlay again in that case.
let captureStreamGone = false;
// SENTRY-HUD-Source#19: a gone proof stays cleared-until-proven-back only
// while this holds; once a fresh grab/live stream sets it, only the full
// process-exit check (not the reader toggle) can clear it again.
let gameProcessExitedSinceGone = false;
let keepOverlayVisible = false;
let lastRows = [];
const IS_WAYLAND = process.platform === "linux"
  && (String(process.env.XDG_SESSION_TYPE || "").toLowerCase() === "wayland"
      || Boolean(process.env.WAYLAND_DISPLAY));
const observedBook = observedPlayers.createObservedPlayersBook();
// HUD-4: auxiliary windows that may appear in interact mode (citizen/org
// lookup windows, report windows; later steps register them here). Outside
// interact mode they are hidden (the visibility rule every step shares).
const auxiliaryWindows = new Map();

// --- HUD-2 reader state (ticket 1413) ---
let readerEnabled = false;          // the user turned reading on
let readerTimer = null;             // capture/confirm round timer
let readerUnloaded = true;          // true while the reader is not running
let readerRoundInFlight = false;    // one round at a time
let readerDelayMs = 0;              // backoff from the supervisor
let readerSourceId = null;          // source id of the game window (or the Wayland portal sentinel)
let rememberedWindow = null;        // issue #16: persisted pick { name, id, rememberedAt } (match key only)
let readerFullscreenNotice = null;  // policy notice shown while fullscreen-blocked
let readerCaptureNotice = null;     // Wayland screen-share permission/retry notice
let waylandPromptBlocked = false;   // true after cancel/failure so Wayland portal never loops
let waylandShortcutClient = null;
let shortcutPortalBound = false;
let shortcutPortalTrigger = "";
let shortcutX11Registered = false;
let shortcutX11InUse = false;
let shortcutHelperError = "";
let fallOffRefreshTimer = null;
// Tray icon for this instance (kept referenced so it is not garbage collected).
let trayIcon = null;
let gameInFrontFlag = false;        // the game window is the frontmost window
let gameHiddenFlag = false;         // the game window is minimized/withdrawn
let gameFullscreenFlag = false;     // the game window reports exclusive fullscreen
let readerCaptureState = capturePolicy.CaptureState.Idle;
let supervisor = createReaderSupervisor({
  confirm: confirmRules,
  policy: new confirmRules.ReadPolicy(),
  backoff: capturePolicy,
});
let lastGameRect = null;
let lastTags = [];
// HUD-6: the last pushed enriched tags (the report flow re-reads them).
let lastEnrichedTags = [];

function rendererPath(file) {
  return path.join(__dirname, "..", "renderer", file);
}

function attachLocalInteractShortcut(win) {
  if (!win || win.isDestroyed() || !win.webContents) return;
  win.webContents.on("before-input-event", (event, input) => {
    if (input && input.type === "keyDown" && input.control && input.shift && !input.alt
        && String(input.key || "").toLowerCase() === "s") {
      event.preventDefault();
      hotkeyToggleHudMode(Date.now());
    }
  });
}

function overlayStatusPayload() {
  return {
    gameFound: Boolean(gameFound),
    detectedVia: gameDetectedVia || "",
    overlayVisible: Boolean(overlayWindow && !overlayWindow.isDestroyed() && overlayWindow.isVisible()),
    mode: hudMode,
    keepOverlayVisible: Boolean(keepOverlayVisible),
    isWayland: Boolean(IS_WAYLAND),
    platform: process.platform,
    version: String((pkg && pkg.version) || "0.1.2"),
    shortcutStatus: waylandGlobalShortcut.formatShortcutStatus({
      portalBound: shortcutPortalBound,
      portalTrigger: shortcutPortalTrigger,
      x11Registered: shortcutX11Registered,
      x11InUse: shortcutX11InUse,
      isWayland: IS_WAYLAND,
      helperError: shortcutHelperError,
    }),
  };
}

function pushOverlayStatus() {
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.webContents.send("hud:overlay-status", overlayStatusPayload());
  }
}

function primaryDisplayArea() {
  const primary = typeof screen !== "undefined" && screen ? screen.getPrimaryDisplay() : null;
  if (primary && primary.bounds) return primary.bounds;
  if (primary && primary.workArea) return primary.workArea;
  return { x: 0, y: 0, width: 1280, height: 720 };
}

function createControlWindow() {
  if (controlWindow && !controlWindow.isDestroyed()) return controlWindow;
  controlWindow = new BrowserWindow({
    width: 960,
    height: 700,
    title: "SENTRY-HUD",
    backgroundColor: "#0b1420",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // HUD-3: the settings preload carries the reader-state bridge AND the
      // contacts widget settings surface (see src/preload/settings-preload.js).
      preload: path.join(__dirname, "..", "preload", "settings-preload.js"),
    },
  });
  attachLocalInteractShortcut(controlWindow);
  controlWindow.loadFile(rendererPath("settings.html"));
  controlWindow.webContents.once("did-finish-load", () => {
    pushReaderState();
    pushOverlayStatus();
    pushObservedPlayersToControl();
  });
  controlWindow.on("closed", () => { controlWindow = null; });
  return controlWindow;
}

// Tray "Show control window" (and a tray click): bring this instance's
// control window back, recreating it if the user closed it.
function showControlWindowFromTray() {
  try {
    const win = createControlWindow();
    if (!win || win.isDestroyed()) return;
    if (typeof win.isMinimized === "function" && win.isMinimized()) win.restore();
    win.show();
    win.focus();
  } catch (err) {
    console.error("tray: could not show the control window", err && err.message);
  }
}

// One tray icon per running HUD instance, labelled with this instance's
// version. Best effort: a tray failure never stops the app from starting.
function setupTrayIcon() {
  if (trayIcon) return trayIcon;
  let version = "";
  try { version = String(app.getVersion() || ""); } catch { /* fall back to package.json */ }
  if (!version) version = String((pkg && pkg.version) || "");
  const res = hudTray.createHudTray({
    Tray,
    Menu,
    nativeImage,
    version,
    pid: process.pid,
    platform: process.platform,
    showControlWindow: showControlWindowFromTray,
    quit: () => app.quit(),
    log: (msg) => console.log(msg),
  });
  if (res && res.ok) trayIcon = res.tray;
  return trayIcon;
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
    focusable: false,
    hasShadow: false,
    alwaysOnTop: true,
    title: OVERLAY_WINDOW_TITLE,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, "..", "preload", "overlay-preload.js"),
    },
  });
  overlayWindow.setMenuBarVisibility(false);
  try { overlayWindow.setAlwaysOnTop(true, "screen-saver"); } catch { /* platform optional */ }
  try { overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* platform optional */ }
  attachLocalInteractShortcut(overlayWindow);
  overlayWindow.loadFile(rendererPath("overlay.html"));
  overlayWindow.webContents.once("did-finish-load", () => {
    applyMode(hudMode);
    broadcastWidgetSettings();
    pushContactListsToOverlay();
    refreshContactLists().catch(() => { /* best effort on startup */ });
    pushLookupAccount();
    // HUD-13: never show the overlay from this startup path. The overlay
    // stays hidden until the follow poll finds the game (or the persisted
    // keep-visible / interact-mode option says otherwise). Showing here
    // made the overlay flash at launch before the first game check and,
    // with a stale keep-visible flag, showed it with no game running.
    pushOverlayStatus();
  });
  overlayWindow.on("closed", () => { overlayWindow = null; });
  return overlayWindow;
}

// GitHub issue #14: take keyboard focus for the overlay window on behalf of
// its page. The in-page field focus alone is not enough when interact mode
// was entered from the control window: some compositors (KDE Plasma Wayland
// among them) keep keyboard focus with the window that was clicked, so the
// control window keeps the keystrokes and typing never reaches the overlay.
// Re-activating the overlay window after a short delay takes the keyboard
// away from the control window and lets the in-page field receive typing.
// The request is only honoured in interact mode (play mode stays
// click-through and never takes the keyboard).
function takeOverlayKeyboardNow() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (hudMode !== MODE_INTERACT) return;
  try {
    // Issue #23: setFocusable(true) MUST be applied BEFORE show()/focus()
    // (KWin only grants focus to surfaces that are focusable at map time).
    if (typeof overlayWindow.setFocusable === "function") overlayWindow.setFocusable(true);
    if (typeof overlayWindow.show === "function") overlayWindow.show();
    if (typeof overlayWindow.focus === "function") overlayWindow.focus();
  } catch { /* platform optional */ }
}

function scheduleOverlayKeyboardFocus(delayMs) {
  const delay = Number.isFinite(Number(delayMs)) ? Number(delayMs) : 250;
  if (typeof setTimeout !== "function") { takeOverlayKeyboardNow(); return; }
  setTimeout(() => { takeOverlayKeyboardNow(); }, delay);
}

function applyMode(mode) {
  hudMode = normalizeMode(mode);
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    const isInteract = hudMode === MODE_INTERACT;
    // Issue #22 (defensive hygiene only): if the platform ever honours a
    // runtime setFocusable(true), it MUST be applied before show()/focus(),
    // never after. The overlay window is created focusable:false and on
    // KDE Plasma Wayland a runtime flip is unreliable (KWin keeps treating
    // the surface as non-focusable), so keyboard input lives in the
    // dedicated focusable lookup window, not here.
    if (typeof overlayWindow.setFocusable === "function") {
      try { overlayWindow.setFocusable(isInteract); } catch { /* platform optional */ }
    }
    overlayWindow.setIgnoreMouseEvents(overlayIgnoreMouseOptions(hudMode).ignore, { forward: true });
    overlayWindow.webContents.send("hud:mode", hudMode);
    if (isInteract) {
      const rect = typeof lastGameRect !== "undefined" ? lastGameRect : null;
      const target = (typeof overlayBoundsForGameRect === "function" ? overlayBoundsForGameRect(rect) : null)
        || (typeof primaryDisplayArea === "function" ? primaryDisplayArea() : null);
      if (target && typeof overlayWindow.setBounds === "function") {
        try { overlayWindow.setBounds(target); } catch { /* platform optional */ }
      }
      if (typeof overlayWindow.isVisible === "function" && !overlayWindow.isVisible()) {
        if (typeof overlayWindow.show === "function") overlayWindow.show();
      }
      if (typeof overlayWindow.focus === "function") {
        try { overlayWindow.focus(); } catch { /* platform optional */ }
      }
    } else if (overlayVisibility.overlayShouldShow({
      gameDetected: gameOnScreenFlag,
      interact: false,
      keepVisible: keepOverlayVisible,
    })) {
      // Play mode with a real game window on screen (not a bare process) or
      // keep-visible on: show if hidden.
      if (typeof overlayWindow.isVisible === "function" && !overlayWindow.isVisible()) {
        if (typeof overlayWindow.showInactive === "function") {
          try { overlayWindow.showInactive(); } catch { /* platform optional */ }
        } else if (typeof overlayWindow.show === "function") {
          try { overlayWindow.show(); } catch { /* platform optional */ }
        }
      }
    } else if (typeof overlayWindow.isVisible === "function" && overlayWindow.isVisible()) {
      if (typeof overlayWindow.hide === "function") {
        try { overlayWindow.hide(); } catch { /* platform optional */ }
      }
    }
  }
  if (typeof controlWindow !== "undefined" && controlWindow && !controlWindow.isDestroyed() && controlWindow.webContents) {
    controlWindow.webContents.send("hud:mode", hudMode);
  }
  if (typeof pushOverlayStatus === "function") pushOverlayStatus();
}

// --- HUD-4: interact mode (ticket 1415) ---
//
// Interact mode (the HUD equivalent of SENTRY Overlay's config mode) is the
// only mode where the overlay takes the mouse and shows the interact-mode
// visuals. Outside it the overlay is always click-through and only the
// contacts widgets are drawn. The mode flips through this single entry
// point (hotkey, Esc and Done all land here); the hotkey dedupe keeps a
// keypress seen by two backends from toggling twice.

let lastHotkeyTriggerAt = null;

// The single entry point: set the mode, apply it to the overlay window and
// re-apply the auxiliary-window visibility rule. Returns the new mode.
function setHudMode(mode) {
  applyMode(mode);
  syncAuxiliaryWindows();
  return hudMode;
}

// Toggle interact mode from a hotkey trigger. Triggers inside the dedupe
// window of the last accepted one are ignored (two hotkey backends can see
// one keypress). Returns true when the toggle was applied.
function hotkeyToggleHudMode(now) {
  const decision = shouldAcceptHotkeyTrigger({
    now: Number.isFinite(Number(now)) ? Number(now) : Date.now(),
    prevAt: lastHotkeyTriggerAt,
  });
  if (!decision.accept) return false;
  lastHotkeyTriggerAt = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  setHudMode(hudMode === MODE_INTERACT ? MODE_PLAY : MODE_INTERACT);
  return true;
}

// The visibility rule shared by every later step: lookup/report windows
// (registered in auxiliaryWindows) are visible only in interact mode.
// Pure decision, exported for the tests; applyAuxiliaryVisibility drives
// the registered windows.
function auxiliaryWindowVisibility(mode) {
  return lookupWindowsVisible(mode);
}

function applyAuxiliaryVisibility(visible) {
  for (const [key, win] of auxiliaryWindows.entries()) {
    if (!win || win.isDestroyed()) continue;
    if (visible) {
      // Issue #22: the lookup window only returns on re-entering interact
      // mode when it was still open (not explicitly closed). It is also the
      // keyboard-focus carrier: show + focus it and focus the query field.
      if (key === "lookup" && !lookupOpenInInteract) continue;
      if (key === "lookup") {
        showLookupWindow();
        continue;
      }
      // Issue #29: the profile viewer window follows the same rule (an
      // explicit Close clears profileOpenInInteract).
      if (key === "profile" && !profileOpenInInteract) continue;
      if (key === "profile") {
        showProfileWindow();
        continue;
      }
      win.show();
    } else {
      if (key === "lookup") {
        if (lookupWindow && !lookupWindow.isDestroyed() && lookupWindow.isVisible()) {
          lookupOpenInInteract = true;
        }
      }
      if (key === "profile") {
        if (profileWindow && !profileWindow.isDestroyed() && profileWindow.isVisible()) {
          profileOpenInInteract = true;
        }
      }
      win.hide();
    }
  }
}

function syncAuxiliaryWindows() {
  applyAuxiliaryVisibility(auxiliaryWindowVisibility(hudMode));
}

// --- game-window following (X11: wmctrl, as SENTRY Overlay does on Linux) ---

function runTool(tool, args) {
  return new Promise((resolve) => {
    execFile(tool, args, { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(String(stdout || ""));
    });
  });
}

function listWindows() {
  return runTool("wmctrl", ["-l", "-G", "-x"]);
}

// Parse one wmctrl line: id desktop x y w h WM_CLASS title (state column
// appears for some window managers; scan from the end for the title).
function parseWmctrlLine(line) {
  const tokens = String(line || "").trim().split(/\s+/);
  if (tokens.length < 7) return null;
  const nums = tokens.slice(2, 6).map((t) => Number(t));
  const hasGeometry = nums.every((n) => Number.isFinite(n));
  // wmctrl -l -G -x column layout varies by window manager: some builds
  // append a state column before the title (id desktop x y w h state class
  // title), others omit it (id desktop x y w h class title). Detect it:
  // tokens[6] is the state only when it is not the WM class.
  const last = tokens[tokens.length - 1];
  const stateCandidate = tokens[6] || "";
  const hasStateColumn = hasGeometry && stateCandidate !== "" && stateCandidate !== last && !/\s/.test(stateCandidate) && tokens.length > 8;
  if (hasGeometry) {
    const st = hasStateColumn ? stateCandidate : "";
    return {
      id: tokens[0],
      x: nums[0],
      y: nums[1],
      width: nums[2],
      height: nums[3],
      state: st,
      // HUD-13: a minimized/withdrawn window is not on screen.
      hidden: /^(iconic|withdrawn)$/i.test(st),
      windowClass: hasStateColumn ? (tokens[7] || "") : (tokens[6] || ""),
      title: tokens.slice(hasStateColumn ? 8 : 7).join(" "),
    };
  }
  // Hidden/minimized rows report dashed geometry: id desktop - - - - - class title.
  return {
    id: tokens[0],
    x: NaN,
    y: NaN,
    width: NaN,
    height: NaN,
    state: "",
    // HUD-13: dashed geometry is a hidden/minimized window.
    hidden: true,
    windowClass: hasStateColumn ? (tokens[7] || "") : (tokens[6] || ""),
    title: tokens.slice(hasStateColumn ? 8 : 7).join(" "),
  };
}

// Window properties for the found game window: exclusive-fullscreen verdict
// and hidden/minimized state. xprop _NET_WM_STATE contains _NET_WM_STATE_FULLSCREEN
// for exclusive fullscreen; xprop WM_STATE Withdrawn/Iconic means hidden.
// Returns { fullscreen, hidden } booleans; a missing tool or property is
// false (never guess).
function readGameWindowProps(row) {
  const id = row && row.id ? String(row.id) : "";
  if (!id) return Promise.resolve({ fullscreen: false, hidden: false });
  return Promise.all([
    runTool("xprop", ["-id", id, "_NET_WM_STATE"]),
    runTool("xprop", ["-id", id, "WM_STATE"]),
  ]).then(([wmState, wmState2]) => {
    const fullscreen = Boolean(wmState && /_NET_WM_STATE_FULLSCREEN/.test(String(wmState)));
    let hidden = false;
    if (wmState2 && /(Withdrawn|Iconic)/.test(String(wmState2))) hidden = true;
    if (capturePolicy.windowHiddenFromWmctrl(row)) hidden = true;
    return { fullscreen, hidden };
  });
}

function findStarCitizenInProc() {
  if (process.platform !== "linux") return false;
  try {
    const pids = fs.readdirSync("/proc");
    for (const entry of pids) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const raw = fs.readFileSync("/proc/" + entry + "/cmdline", "utf8");
        if (isStarCitizenProcessCmdline(raw)) return true;
      } catch { /* process exited or unreadable */ }
    }
  } catch { /* /proc unavailable */ }
  return false;
}

// SENTRY-HUD-Source#19: whether the Star Citizen PROCESS itself is still
// running. On Linux this is the /proc cmdline scan findGameWindow already
// uses; on Windows it is the tasklist image-name check. This is a process
// check, NOT a capture listing: it never calls getSources and never opens a
// capture, so it cannot reopen the ScreenCast portal prompt (issue #9).
// A null/unknown answer (the tool is unavailable, or a non-empty tasklist
// output could not be parsed) must never be read as "fully exited": only a
// definitive negative clears a gone proof.
let lastProcessExitCheckAt = 0;
// SENTRY-HUD-Source#19 test seam: an injected process check (tests never
// read /proc or run tasklist). Production leaves it null and uses the real
// check below.
let gameProcessExitChecker = null;

function checkGameProcessExited() {
  if (gameProcessExitChecker) {
    try {
      return Promise.resolve(Boolean(gameProcessExitChecker()));
    } catch { return Promise.resolve(false); }
  }
  // Throttle: a full-exit proof only matters across game sessions, so a
  // few seconds between checks is plenty and keeps the cost off the hot
  // poll path (the scan runs only while a gone proof exists).
  const now = Date.now();
  if (now - lastProcessExitCheckAt < 3000) return Promise.resolve(false);
  lastProcessExitCheckAt = now;
  if (process.platform === "win32") {
    return runTool("tasklist", ["/FI", "IMAGENAME eq StarCitizen.exe", "/NH"]).then((out) => {
      if (out == null) return false; // the tool failed: unknown, not exited
      const text = String(out);
      if (/no tasks are running/i.test(text)) return true;
      const listed = /StarCitizen\.exe/i.test(text);
      if (!listed && text.trim() === "") return true; // empty listing, definitively
      return false; // listed, or the output shape changed: never guess
    });
  }
  // Linux (and every other platform): the /proc cmdline scan.
  return Promise.resolve(!findStarCitizenInProc());
}

function findGameWindow() {
  return listWindows().then((out) => {
    if (out != null) {
      const rows = out.split(/\r?\n/).map(parseWmctrlLine).filter(Boolean);
      lastRows = rows;
      const match = rows.find((row) => isStarCitizenWindow({
        windowClass: row.windowClass,
        title: row.title,
      }));
      if (match) {
        match.via = "wmctrl";
        return match;
      }
    } else {
      lastRows = [];
    }
    // Wayland / no-wmctrl fallback on Linux: if StarCitizen.exe is running in
    // /proc, attach the overlay to the primary display bounds.
    if (findStarCitizenInProc()) {
      const area = primaryDisplayArea();
      return {
        id: "wayland-proc",
        x: area.x,
        y: area.y,
        width: area.width,
        height: area.height,
        state: "",
        windowClass: "StarCitizen.exe",
        title: "Star Citizen",
        via: IS_WAYLAND ? "proc-wayland" : "proc",
      };
    }
    return null;
  });
}

// Frontmost verdict from the desktop stack order. The stacking order comes
// from xprop _NET_CLIENT_LIST_STACKING (the window manager's real stacking
// order, bottom-to-top per EWMH, reversed by the parser so the result is
// frontmost first); when xprop is unavailable the wmctrl list order is the
// best-effort fallback. The SENTRY-HUD overlay window itself is ignored: it
// sits over the game window by design and must never make the game look
// "not in front". An unproven stack is never "in front".
function listXpropStackOrder() {
  return runTool("xprop", ["-root", "_NET_CLIENT_LIST_STACKING"]).then((out) => {
    if (out == null) return null;
    const ids = parseXpropStackOrder(out);
    return ids.length > 0 ? ids : null;
  });
}

// Window ids to ignore in the frontmost check: our own overlay window, found
// by its title among the last wmctrl rows.
function overlayIgnoreIds() {
  const ids = [];
  for (const row of lastRows || []) {
    const title = String((row && row.title) || "");
    if (row && row.id && title === OVERLAY_WINDOW_TITLE) ids.push(String(row.id));
  }
  return ids;
}

function readGameFrontness() {
  if (!lastGameRow || !lastGameRow.id) return Promise.resolve(false);
  if (lastGameRow.via === "proc-wayland" || lastGameRow.via === "proc") {
    return Promise.resolve(true);
  }
  const ignoreIds = overlayIgnoreIds();
  return listXpropStackOrder().then((stack) => {
    const order = Array.isArray(stack) && stack.length > 0
      ? stack
      : (lastRows || []).map((row) => (row && row.id ? String(row.id) : "")).filter((id) => id !== "");
    if (order.length === 0) return Boolean(IS_WAYLAND);
    return gameWindowIsFrontmost(order, lastGameRow.id, ignoreIds);
  });
}

// Update the in-front / hidden / fullscreen facts from the last poll and
// re-decide the reader state. Called from syncOverlay after the facts move.
function refreshReaderFactsAndSync() {
  readGameFrontness().then((inFront) => {
    gameInFrontFlag = Boolean(inFront);
    gameHiddenFlag = Boolean(lastGameRow && capturePolicy.windowHiddenFromWmctrl(lastGameRow));
    if (!gameInFrontFlag) {
      // Not provably in front: never judge fullscreen from a stale guess.
      gameFullscreenFlag = false;
    } else if (lastGameRow) {
      return readGameWindowProps(lastGameRow).then((props) => {
        gameFullscreenFlag = Boolean(props.fullscreen);
        gameHiddenFlag = gameHiddenFlag || Boolean(props.hidden);
      });
    }
    return undefined;
  }).then(() => {
    if (!readerEnabled) return;
    applyReaderDecision();
  }).catch(() => { /* never crash the follow poll */ });
}

let lastGameRow = null;

function syncOverlay() {
  findGameWindow().then((row) => {
    gameFound = Boolean(row);
    gameDetectedVia = row && row.via ? String(row.via) : "";
    // HUD-13 review correction 4: remember the real on-screen verdict. A
    // real matched window counts unless it reports hidden. A process-only
    // row (Wayland) is judged by evidence that needs NO capture listing and
    // NO prompt: an ended track or a failed grab (captureStreamGone) proves
    // the window is gone; a kept-alive stream that was opened and has not
    // ended (captureStreamLive) or a fresh grab stamp proves it is there.
    // With no signal either way (reader off, never approved, cancelled
    // prompt) the row counts as on screen - the HUD must not hide a running
    // game it cannot prove otherwise (documented trade-off; a leftover
    // process with no window cannot be told apart on Wayland without a
    // capture). The follow poll NEVER probes, NEVER calls getSources and
    // NEVER opens a capture of its own - no repeating ScreenCast prompt
    // (issue #9).
    gameOnScreenFlag = Boolean(row) && overlayVisibility.gameRowIsOnScreen(row, {
      provenGone: captureStreamGone,
      streamLive: captureStreamLive,
      liveFrame: gameWindowLiveAt,
    });
    applyOverlayVisibility(row, gameOnScreenFlag);
    // SENTRY-HUD-Source#19: clear a gone proof the moment the Star Citizen
    // process itself has FULLY exited, so the next launch is not stuck
    // hidden until a fresh approved capture. A leftover process with no game
    // window does NOT clear it (the reader-off path must not show the
    // overlay again then). The check is a process check only: no getSources,
    // no capture listing, no new prompt (issue #9). It runs only while a
    // gone proof exists.
    if (captureStreamGone && !row) {
      checkGameProcessExited().then((exited) => {
        if (!exited) return;
        if (!captureStreamGone) return; // re-checked state moved on
        captureStreamGone = false;
        gameProcessExitedSinceGone = true;
        captureStreamLive = false;
        gameWindowLiveAt = 0;
        // Re-apply the shared rule now with the cleared proof: with no row
        // the overlay stays hidden (nothing detected), but a later launch
        // that finds a process-only row is judged by fresh evidence instead
        // of the stale gone proof.
        applyOverlayVisibility(lastGameRow, false);
      }).catch(() => { /* never crash the follow poll */ });
    }
  });
}

// Apply the shared visibility rule to the overlay window for one poll row.
// Split out of syncOverlay so the capture-ended path can re-apply the rule
// immediately (HUD-13 review correction 3).
function applyOverlayVisibility(row, gameOnScreenFlag) {
  lastGameRow = row;
  lastGameRect = row
    ? { x: row.x, y: row.y, width: row.width, height: row.height }
    : null;
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  const state = row
    ? { attached: true, bounds: { x: row.x, y: row.y, width: row.width, height: row.height } }
    : { attached: false };
  // HUD-13: the shared pure visibility rule. A real window that reports
  // hidden (minimized/withdrawn) is not game running, and a process-only
  // row counts only with a fresh window-liveness grab - the overlay stays
  // hidden unless interact mode or the keep-visible option is on.
  const gameOnScreen = gameOnScreenFlag;
  const shouldShow = overlayVisibility.overlayShouldShow({
    gameDetected: gameOnScreen,
    interact: hudMode === MODE_INTERACT,
    keepVisible: keepOverlayVisible,
  });
  if (shouldShow) {
    const bounds = (gameOnScreen && overlayVisible(state))
      ? overlayBoundsForGameRect(state.bounds)
      : primaryDisplayArea();
    if (bounds) overlayWindow.setBounds(bounds);
    if (!overlayWindow.isVisible()) {
      if (hudMode === MODE_INTERACT || typeof overlayWindow.showInactive !== "function") {
        overlayWindow.show();
      } else {
        overlayWindow.showInactive();
      }
    }
  } else if (overlayWindow.isVisible()) {
    overlayWindow.hide();
  }
  pushOverlayStatus();
  refreshReaderFactsAndSync();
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
// HUD-8: the filtered contact lists book (saved lists + the selected list).
let listsBook = contactLists.fromSettings(null);
// v0.1.6 (issue #27): Observed Players table columns in the control window.
let observedTableSettings = listTable.normalizeObservedTable(null);
let settingsStore = null;
// HUD-4 correction: the widget positions the player arranged in interact
// mode (dragged contacts widgets). Persisted through the settings store;
// applied on top of the pushed payload/tag positions before each render.
let widgetPositionBook = {};
// Issue #43: the overlay layout block (tagOffset/tagScalePct/lists).
let overlayLayoutBook = overlayLayout.defaults();
const lookupClients = new Map(); // lookup client per reader session (reset on reader off)

// Issue #51 (part 1 of #46): the shared 1-hour record cache singleton. ONE
// cache serves every SENTRY-API client (wired in part 2); public records
// and per-account private intel records persist under the userData path so
// they survive restarts within the hour. Created lazily so unit-test vm
// slices of the account block do not need Electron; load() drops expired
// and malformed entries and a corrupt file starts empty (never blocks the
// startup). The credential is NEVER part of a key and never written.
let recordCacheInstance = null;
function recordCache() {
  if (!recordCacheInstance) {
    const userDataPath = (app && typeof app.getPath === "function") ? app.getPath("userData") : "";
    recordCacheInstance = recordCacheModule.createRecordCache({
      persistPath: userDataPath ? path.join(userDataPath, recordCacheModule.CACHE_FILE_NAME) : "",
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
    });
    recordCacheInstance.load();
  }
  return recordCacheInstance;
}

// Test seam (issue #51): swap the shared record cache instance (e.g. an
// in-memory fake with a real persistPath) and return the previous one.
function setRecordCacheForTests(cache) {
  const prev = recordCacheInstance;
  recordCacheInstance = cache || null;
  return prev;
}

// Issue #51: the signed-in account's auth partition for the shared record
// cache ("account:<handle>+<method>"), or null when signed out. Derived
// from the account payload only (method + display handle): the credential
// is NEVER part of a partition, key or persisted value.
function intelAccountPartition() {
  const acc = authAccountPayload();
  if (!acc || !acc.signedIn) return null;
  return recordCacheModule.partitionForAccount(acc);
}

// Issue #51: on sign-in, sign-out or an account/API-key change, drop the
// private (intel) cache entries of the PREVIOUS account partition from
// memory and disk. Public records stay cached across auth changes. Never
// touches the credential. typeof-guarded so unit-test vm slices of the
// account block run without the cache wired.
//
// Issue #74 (review round 3): EVERY account change also resets the reused
// report window - sign-out, a switch between NAVCOM-ID accounts, a switch
// to an API key, a switch back to a NAVCOM session. The previous account's
// existing-report state (the remembered entry and any prefilled tags) is
// cleared here, at the single point every account change passes through,
// and the renderer is told over hud:report-reset.
function onAuthChanged(previousPartition) {
  try {
    if (previousPartition && typeof recordCache === "function") {
      const cache = recordCache(); // lazy: creates + loads under userData
      if (cache && typeof cache.clearAccount === "function"
        && recordCacheModule.isPrivatePartition(previousPartition)) {
        cache.clearAccount(previousPartition);
      }
    }
  } catch { /* a cache failure never blocks the auth change */ }
  // Issue #74 review round 3: the report window is reused across account
  // changes, so the previous account's report state must never stay
  // visible or submittable. typeof-guarded so unit-test vm slices of this
  // block run without the report window wired.
  try {
    if (typeof pushReportReset === "function") pushReportReset();
    if (typeof clearReportExisting === "function") clearReportExisting();
  } catch { /* a reset failure never blocks the auth change */ }
}

// HUD-3: load the persisted contacts widget settings at startup (a missing
// or garbage file falls back to defaults; never crashes the app).
function initSettingsStore() {
  try {
    settingsStore = createSettingsStore({ userDataPath: app.getPath("userData") });
    const loaded = settingsStore.load();
    widgetSettings = contactsSettings.fromSettings(loaded);
    widgetPositionBook = widgetPositions.fromSettings(loaded);
    overlayLayoutBook = overlayLayout.fromSettings(loaded);
    listsBook = contactLists.fromSettings(loaded);
    observedTableSettings = settingsStore.loadObservedTable();
    // HUD-13: restore the persisted keep-visible choice (it used to be
    // in-memory only and came back unchecked every launch).
    keepOverlayVisible = overlayVisibility.normalizeKeepOverlayVisible(loaded[overlayVisibility.KEEP_VISIBLE_KEY]);
    // Issue #16: the remembered window pick survives HUD and game
    // relaunches (the portal still decides whether it is granted).
    rememberedWindow = windowMemory.normalizeRemembered(loaded.rememberedWindow);
  } catch {
    settingsStore = null;
    widgetSettings = contactsSettings.fromSettings(null);
    widgetPositionBook = widgetPositions.fromSettings(null);
    overlayLayoutBook = overlayLayout.defaults();
    listsBook = contactLists.fromSettings(null);
    keepOverlayVisible = false;
    rememberedWindow = null;
  }
  return widgetSettings;
}

function citizenLookupClient() {
  let client = lookupClients.get("main");
  if (!client) {
    client = citizenLookupModule.createCitizenLookup({
      version: pkg.version,
      // Issue #46 part 2: successful records ride the shared 1-hour
      // record cache (persisted under userData, public partition).
      cache: recordCache(),
      // Stored-data-only by default: basic public lookups must not trigger
      // live RSI checks (ticket 1414). The stored-data-only option is the
      // documented DB/cache-only query parameter on GET /api/v1/citizens/
      // {handle}; the request keeps the public API's own parameter name.
      fetch: (url, init) => fetch(url, init),
      storedOnly: true,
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
    showPlayerAvatar: widgetSettings.showPlayerAvatar === true,
    showMainOrgAvatar: widgetSettings.showMainOrgAvatar === true,
    // SENTRY-HUD-Source#42: avatar scale percent (25..200, default 100 =
    // 42 px). The overlay turns it into the render config's avatarPx.
    avatarScalePct: widgetSettings.avatarScalePct,
    // Issue #48: one global flag for the field-name prefixes on the
    // name-tag lines; the overlay repushes enriched tags on change.
    showNameTagFieldLabels: widgetSettings.showNameTagFieldLabels === true,
    // v0.1.6 (issue #49): the advanced custom name-tag template. Both keys
    // ride with the settings so the overlay renderer can keep the template
    // lines as separate lines in inline layout, and the picker can load them.
    useCustomNameTagTemplate: widgetSettings.useCustomNameTagTemplate === true,
    customNameTagTemplate: String(widgetSettings.customNameTagTemplate || ""),
    // HUD-4 correction: the arranged positions ride with the settings so
    // the overlay renderer can re-apply them on every repaint.
    positions: { ...widgetPositionBook },
    // Issue #43: the overlay layout block (name-tag offset/scale, list
    // widget sizes) rides with the settings too.
    overlayLayout: overlayLayout.normalizeOverlayLayout(overlayLayoutBook),
  };
}

// HUD-4 correction: the positions book alone (what the overlay window gets
// right after a drag, and what the tests inspect).
function widgetPositionsPayload() {
  return { ...widgetPositionBook };
}

function pushWidgetSettingsToOverlay() {
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  overlayWindow.webContents.send("hud:widget-settings", widgetSettingsPayload());
}

// --- HUD-8: filtered contact lists (ticket 1419) ---
//
// Saved filtered lists (org, reputation, conduct, playstyle, handle) are
// built from the locally saved contacts book: each saved citizen contact
// is looked up publicly (the same paced citizen client the tags use), and
// when a reputation-using filter needs it, its public reputation view is
// fetched too. Rows are evaluated through contact-lists.js (the ported
// Overlay view model), and the shown lists are pushed to the overlay over
// hud:contact-lists. Reputation, conduct and playstyle filters show an
// explicit "Reputation not available yet" state when the public reputation
// view does not answer - other filters keep working.

// The row book: one row per saved citizen contact, rebuilt on refresh.
let contactRows = [];
let contactRowsState = "idle"; // idle | ready | building | error
let contactRowsTimer = null;
const LIST_PUSH_CAP = 24;

// Does any saved list use a public reputation field (its rules only, not
// its grouping)? Only then are the public reputation views fetched (the
// basic lists never depend on reputation). v0.1.6 (issue #28): catalog
// keys count too - repScore, conductTags/playstyleTags and the org
// reputation keys all resolve through the shared contact-lists helper, so
// legacy ids and catalog keys behave the same here.
function listsNeedReputation(lists) {
  const needs = (g) => {
    if (!g || typeof g !== "object") return false;
    if (Array.isArray(g.items)) return g.items.some(needs);
    return typeof g.f === "string" && contactLists.listUsesReputationField({ filters: g });
  };
  return (Array.isArray(lists) ? lists : []).some((v) => v && needs(v.filters));
}

// Rebuild the row book from the contacts book (citizen contacts only; org
// contacts are not player rows). Never throws; a failure keeps the last
// good rows and marks the state.
async function rebuildContactRows() {
  if (!settingsStore) return { state: "error", rows: contactRows };
  const contacts = settingsStore.loadContacts().filter((c) => c.type === "citizen");
  if (!contacts.length) {
    contactRows = [];
    contactRowsState = "ready";
    return { state: "ready", rows: contactRows };
  }
  const wantRep = listsNeedReputation(listsBook.lists);
  const client = citizenLookupClient();
  const rows = [];
  let failures = 0;
  // One lookup at a time so the client's pacing floor stays honest.
  for (const c of contacts) {
    let rec = null;
    try {
      const res = await client.lookup(c.id);
      if (res && res.state === "ready") rec = res.record;
    } catch { rec = null; }
    if (!rec) { failures += 1; continue; }
    let view = null;
    if (wantRep) {
      try {
        const rep = await reputationReportsClient().publicView("citizen", c.id);
        if (rep && rep.state === "ok") view = rep.view;
      } catch { view = null; }
    }
    const row = contactLists.rowFromCitizen(c.id, rec, view);
    if (row) rows.push(row);
  }
  contactRows = rows;
  contactRowsState = failures && !rows.length ? "error" : "ready";
  return { state: contactRowsState, rows: contactRows };
}

// Evaluate every list against the row book and shape the payload for the
// overlay: one entry per list with show === true, plus the selected list
// when it is shown nowhere else. Reputation, conduct and playstyle filters
// carry an explicit "reputation not available yet" state when the public
// reputation view does not answer for ANY row while the list uses those
// fields - the other filters keep working and the list still shows what it
// can. Never throws.
function mergedRowsForList(list, nowMs) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const fallOffMin = Number((list && list.fallOffMinutes) || (listsBook && listsBook.defaultFallOffMinutes) || 10);
  const maxAgeMs = fallOffMin * 60 * 1000;
  const byId = new Map();
  // SENTRY-HUD-Source#69: which merged rows came from the observed book.
  // The sighting times ride ONLY on observed rows (and on saved contacts
  // that the observed book matched); a saved contact that was never seen
  // by the name reader carries no sighting times at all, even if its own
  // record happens to hold a lastSeenAt-like property.
  const seenKeys = new Set();
  for (const r of contactRows) {
    if (r && r.id) byId.set(String(r.handle || r.id).toLowerCase(), r);
  }
  const obsRows = typeof observedBook !== "undefined" && observedBook && typeof observedBook.allRows === "function"
    ? observedBook.allRows()
    : [];
  for (const r of obsRows) {
    if (!r || !r.handle) continue;
    const seen = Number(r.lastSeenAt || 0);
    if (seen > 0 && (now - seen) > maxAgeMs) continue;
    const key = String(r.handle).toLowerCase();
    // SENTRY-HUD-Source#69: the observed sighting times ride along so the
    // overlay rows can show First seen / Last seen (player.firstSeen /
    // player.lastSeen). Only the observed book has them; saved contacts
    // that never fell in front of the reader simply carry no times.
    const firstSeenAt = Number(r.firstSeenAt);
    const lastSeenAt = Number(r.lastSeenAt);
    seenKeys.add(key);
    if (!byId.has(key)) {
      byId.set(key, {
        id: "obs:" + key,
        kind: "Player",
        handle: r.handle,
        org: r.org || "",
        rep: r.rep,
        conduct: Array.isArray(r.conduct) ? r.conduct.slice() : [],
        playstyle: Array.isArray(r.playstyle) ? r.playstyle.slice() : [],
        repAvailable: Boolean(r.repAvailable),
        // v0.1.6 (issue #28): carry the hydrated catalog fields map so
        // catalog-key filter rules and grouping work on observed rows too.
        fields: r.fields && typeof r.fields === "object" ? { ...r.fields } : null,
        // Issue #69: sighting timestamps (epoch ms; 0 = never observed).
        firstSeenAt: Number.isFinite(firstSeenAt) && firstSeenAt > 0 ? firstSeenAt : 0,
        lastSeenAt: Number.isFinite(lastSeenAt) && lastSeenAt > 0 ? lastSeenAt : 0,
        // SENTRY-HUD-Source#71: carry the observed row's local nameplate
        // Stance so Stance filter rules and the Stance column read it from
        // the merged row (the fields map may be null or reset by hydration).
        // SENTRY-HUD-Source#70: the local nameplate Stance rides the row
        // into the pool so withStanceField() can merge it onto the fields
        // map after hydration (the row property is the source of truth).
        stance: typeof r.stance === "string" && r.stance ? r.stance : null,
      });
    } else {
      // A saved contact row already in the map may lack hydration; adopt
      // the observed row's fields map when it has one (additive only).
      const existing = byId.get(key);
      if (existing && !existing.fields && r.fields && typeof r.fields === "object") {
        existing.fields = { ...r.fields };
      }
      // Issue #69: when the same player is both a saved contact and an
      // observed row, the merged row uses the OBSERVED sighting times.
      if (Number.isFinite(lastSeenAt) && lastSeenAt > 0) {
        existing.lastSeenAt = lastSeenAt;
        existing.firstSeenAt = Number.isFinite(firstSeenAt) && firstSeenAt > 0 ? firstSeenAt : lastSeenAt;
      }
      // SENTRY-HUD-Source#71: the observed row's Stance rides along too.
      // SENTRY-HUD-Source#70: likewise adopt the observed row's local
      // Stance when the saved contact does not carry one.
      if (existing && typeof existing.stance !== "string" && typeof r.stance === "string" && r.stance) {
        existing.stance = r.stance;
      }
    }
  }
  // v0.1.6 (issue #27/#28): every row carries its hydrated catalog map.
  // SENTRY-HUD-Source#69: rows that came only from the saved-contact book
  // never carry sighting timestamps - strip any such property so the
  // payload shaper cannot fabricate a First seen / Last seen value for a
  // player the name reader never saw (issue AC: a never-observed row shows
  // the placeholder).
  // SENTRY-HUD-Source#70: observed rows also merge their local nameplate
  // Stance into that map (the map itself is not mutated; stance survives a
  // later hydration pass because it is re-merged from the row every time).
  return Array.from(byId.values()).map((r) => {
    if (r.id && !seenKeys.has(String(r.handle || r.id).toLowerCase())
      && ("firstSeenAt" in r || "lastSeenAt" in r)) {
      const copy = { ...r };
      delete copy.firstSeenAt;
      delete copy.lastSeenAt;
      r = copy;
    }
    const f = withStanceField(r, fieldsForRow(r));
    return f ? { ...r, fields: f } : r;
  });
}

// v0.1.6 (issue #27/#28): last hydrated catalog map per player handle
// (lowercase). Filled by the hydration pass for overlay tags and by the
// list-row hydration for saved contacts / observed players that are not
// on screen as tags. Local only; never sent anywhere.
const hydratedFieldsByHandle = new Map();

function handleKeyOf(row) {
  return String((row && (row.handle || row.name)) || "").trim().toLowerCase();
}

function fieldsForRow(row) {
  if (row && row.fields && typeof row.fields === "object") return row.fields;
  const hit = hydratedFieldsByHandle.get(handleKeyOf(row));
  return hit && typeof hit === "object" ? hit : null;
}

// SENTRY-HUD-Source#70: copy a row's local nameplate Stance onto the fields
// map handed to the list/column code. Stance is stored on the ROW (observed
// book, supervisor tag), never only inside the hydrated fields map: a later
// hydration pass replaces that map and hydrateFields resets every catalog
// key to null. Merging here, after hydration, keeps Stance visible.
function withStanceField(row, fields) {
  if (!row || typeof row !== "object" || !fields || typeof fields !== "object") return fields;
  if (typeof row.stance !== "string" || !row.stance) return fields;
  return { ...fields, "player.stance": row.stance };
}

function contactListsPayload() {
  const now = Date.now();
  // v0.1.6 (issue #28 part 3): the signed-in state is read here (the same
  // module-scope helper pushObservedPlayersToControl uses) so the overlay
  // lists payload can flag private-intel lists with needsSignIn.
  const signedInForLists = typeof authAccountPayload === "function"
    ? Boolean(authAccountPayload().signedIn)
    : false;
  const out = [];
  const seen = new Set();
  let anyRep = contactRows.some((r) => r.repAvailable);
  for (const v of listsBook.lists) {
    if (!v || seen.has(v.id)) continue;
    seen.add(v.id);
    const selected = listsBook.selected === v.id;
    if (!v.show && !selected) continue;
    const pool = mergedRowsForList(v, now);
    if (pool.some((r) => r.repAvailable)) anyRep = true;
    const lists = contactLists.withRowLists(listsBook.lists, pool);
    const repUnavailable = !anyRep && listsNeedReputation([v]);
    const selectedRows = contactLists.selectIn(v, pool, lists);
    // v0.1.6 (issue #27): an expanded table may show more rows (up to
    // tableLimit, capped by LIST_PUSH_CAP); the compact view keeps v.limit.
    const expanded = v.expanded === true;
    // v0.1.6 (issue #44): the selected table columns (and avatar toggles)
    // always draw, in both modes. The hydrated field map therefore rides
    // along whenever columns are selected - not only while expanded - and
    // the expanded flag only switches the row budget (tableLimit vs limit).
    const tableCols = Array.isArray(v.tableColumns) ? v.tableColumns : [];
    const wantsTable = tableCols.length > 0
      || v.tablePlayerAvatar === true || v.tableMainOrgAvatar === true;
    const rowCap = expanded
      ? Math.min(LIST_PUSH_CAP, Number(v.tableLimit) || contactLists.TABLE_LIMIT_DEFAULT)
      : Math.min(LIST_PUSH_CAP, v.limit || 8);
    let orderedRows = selectedRows;
    if (expanded) {
      orderedRows = listTable.sortRows(selectedRows.map((r) => ({ ...r, name: r.handle })), v.tableSort, v.tableDir);
    }
    // Issue #44 + #45: one shared row shaper for flat AND grouped rows, so
    // the rows under a group header carry the identical shape (name: r.handle,
    // plus hydrated fields for the table view) as the flat rows.
    const shapeRow = (r) => {
      const row = {
        id: r.id,
        name: r.handle,
        org: r.org,
        rep: r.rep,
        conduct: Array.isArray(r.conduct) ? r.conduct.slice() : [],
        playstyle: Array.isArray(r.playstyle) ? r.playstyle.slice() : [],
      };
      // Hydrated catalog values (issue #25) ride along for table columns.
      // Issue #44: columns selected draw them in both modes; #45: an
      // expanded list also hydrates the rows for the table view.
      // SENTRY-HUD-Source#70: the local nameplate Stance merges in after
      // hydration so the Stance column always shows a held Stance.
      const rf = (wantsTable || expanded) ? fieldsForRow(r) : null;
      if (rf) row.fields = withStanceField(r, rf);
      // Issue #69: the observed sighting times ride along so the First
      // seen / Last seen columns (player.firstSeen / player.lastSeen) read
      // through the row's fields map. Epoch ms; missing stays absent so
      // the cell shows the empty placeholder, never a raw epoch.
      // mergedRowsForList strips the timestamps off saved-contact-only
      // rows, so a player the name reader never saw stays a placeholder
      // here even when the saved record carries its own properties.
      if (wantsTable || expanded || Array.isArray(v.fields) && v.fields.length) {
        const fs = Number(r.firstSeenAt);
        const ls = Number(r.lastSeenAt);
        if (Number.isFinite(fs) && fs > 0) {
          if (!row.fields) row.fields = {};
          row.fields["player.firstSeen"] = fs;
        }
        if (Number.isFinite(ls) && ls > 0) {
          if (!row.fields) row.fields = {};
          row.fields["player.lastSeen"] = ls;
        }
      }
      return row;
    };
    const rows = orderedRows.slice(0, rowCap).map(shapeRow);
    const groupBy = typeof v.groupBy === "string" ? v.groupBy : "";
    // v0.1.6 (issue #28 part 3): the overlay list widgets render group
    // headers and the "needs sign-in" note. The payload carries the list's
    // grouping field, the grouped rows (group value + count; "No value"
    // last) and needsSignIn (boolean only, never the credential itself).
    // Issue #44: the group rows are shaped through the same shapeRow so
    // they carry row.fields exactly like the flat rows.
    const rawGroups = groupBy && typeof contactLists.groupRows === "function"
      ? contactLists.groupRows(selectedRows, groupBy)
      : null;
    // Issue #45: shape the grouped rows exactly like the flat rows (the
    // group rows used to carry only raw handles, so the overlay drew an
    // empty line per player). Group metadata (key/label/count/noValue)
    // is unchanged.
    const groups = Array.isArray(rawGroups)
      ? rawGroups.map((g) => ({
        key: g.key, label: g.label, count: g.count, noValue: g.noValue === true,
        rows: Array.isArray(g.rows) ? g.rows.map(shapeRow) : [],
      }))
      : null;
    const needsSignIn = !signedInForLists && typeof contactLists.listUsesPrivate === "function"
      && contactLists.listUsesPrivate(v);
    out.push({
      id: v.id,
      name: v.name,
      selected,
      repUnavailable: Boolean(repUnavailable),
      fallOffMinutes: Number(v.fallOffMinutes) || Number(listsBook.defaultFallOffMinutes) || 10,
      fields: v.fields.slice(),
      groupBy,
      groups,
      needsSignIn: Boolean(needsSignIn),
      rows,
      total: selectedRows.length,
      // v0.1.6 (issue #27): expanded table view state, remembered per list.
      expanded,
      tableColumns: tableCols.slice(),
      tableSort: typeof v.tableSort === "string" ? v.tableSort : "player.handle",
      tableDir: v.tableDir === "desc" ? "desc" : "asc",
      tableLimit: Number(v.tableLimit) || contactLists.TABLE_LIMIT_DEFAULT,
      tablePlayerAvatar: v.tablePlayerAvatar === true,
      tableMainOrgAvatar: v.tableMainOrgAvatar === true,
    });
  }
  // Issue #45: the grouped-lists options (temporarily show + flash new
  // players in collapsed groups) travel with the payload so a settings
  // change reaches the overlay without a restart. Defaults are on when
  // the store is unavailable (the sandbox/test seam).
  const groupedListsRaw = (settingsStore && typeof settingsStore.loadGroupedLists === "function")
    ? settingsStore.loadGroupedLists()
    : null;
  return {
    state: contactRowsState,
    repAvailable: anyRep,
    overlayLayout: listsBook.overlayLayout === "combined" ? "combined" : "per-list",
    defaultFallOffMinutes: Number(listsBook.defaultFallOffMinutes) || 10,
    groupedLists: {
      collapsedGroupNewPlayerPeek: !(groupedListsRaw && groupedListsRaw.collapsedGroupNewPlayerPeek === false),
      collapsedGroupFlashNewPlayer: !(groupedListsRaw && groupedListsRaw.collapsedGroupFlashNewPlayer === false),
    },
    lists: out,
    message: contactRowsState === "error" ? "The contact lookups did not answer. Try again." : "",
  };
}

// v0.1.6 (issue #27): the observed payload carries the chosen table columns
// and avatar toggles so the control window can draw them. v0.1.6 (issue #28):
// it also carries the signed-in state (passed to the tabbed payload) so tabs
// whose rules or grouping use private intel fields can show the short
// "needs sign-in" note; the payload never carries the credential itself.
function observedPlayersPayload() {
  const signedIn = typeof authAccountPayload === "function"
    ? Boolean(authAccountPayload().signedIn)
    : false;
  return {
    ...observedBook.buildTabbedPayload(listsBook, contactLists, undefined, signedIn),
    observedTable: {
      columns: observedTableSettings.columns.slice(),
      playerAvatar: observedTableSettings.playerAvatar === true,
      mainOrgAvatar: observedTableSettings.mainOrgAvatar === true,
    },
  };
}

function pushObservedPlayersToControl() {
  if (!controlWindow || controlWindow.isDestroyed()) return;
  controlWindow.webContents.send("hud:observed-players", observedPlayersPayload());
}

function pushContactListsToOverlay() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send("hud:contact-lists", contactListsPayload());
  }
  pushObservedPlayersToControl();
}

// Rebuild the rows and push (the one entry point the IPC handlers use).
async function refreshContactLists() {
  await rebuildContactRows();
  await hydrateListRows();
  pushContactListsToOverlay();
  return contactListsPayload();
}

// Build the tag payload for the overlay: reader tags enriched with the
// public lookup state + info lines. Tags whose lookup is not ready yet keep
// their position and get a "Looking up..." line (placeholder state) or
// nothing extra (not_found / error keep the raw detected name).
async function enrichTagsForOverlay(tags) {
  const base = (Array.isArray(tags) ? tags : []).map((t) => {
    const out = {
      id: t.id, display: t.display, x: t.x, y: t.y, state: "ready", lines: [],
      // HUD-6: the confirmed handle for the public reputation view (optional
      // widget display). Set when the lookup resolved to a citizen record.
      repHandle: "",
    };
    // SENTRY-HUD-Source#50: additive detected plate box size (0..1
    // fractions) carried through enrichment so the overlay can keep tags
    // off the in-game names (soft obstacle). Missing/junk -> absent.
    const bw = Number(t.w);
    const bh = Number(t.h);
    if (Number.isFinite(bw) && bw > 0 && bw <= 1) out.w = bw;
    if (Number.isFinite(bh) && bh > 0 && bh <= 1) out.h = bh;
    // SENTRY-HUD-Source#70: the local nameplate Stance rides the tag through
    // enrichment so the supervisor's sampled stance reaches the observed
    // book and the overlay payload (enrichment copies tags; nothing strips
    // it). Local screen data only; never sent anywhere.
    if (typeof t.stance === "string" && t.stance) out.stance = t.stance;
    return out;
  });
  if (!widgetSettings.enabled) return base;
  const client = citizenLookupClient();
  const out = [];
  // Lookups run one at a time so the client's pacing floor (about one
  // request per second) is honest even with several tags in one round.
  // The citizen record is kept per tag so the reputation pass below can
  // rebuild the info lines with the repView attached.
  const records = new Map();
  // v0.1.6 (issue #25): enrichment rows by id so the hydration pass can
  // attach the fields map to observed/list rows as well (additive only).
  const rowsById = new Map();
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
      tag.repHandle = String((res.record && res.record.profile && res.record.profile.handle) || tag.display);
      tag.lines = citizenInfoLines(res.record, widgetSettings.fields, null, null, widgetSettings.showNameTagFieldLabels === true);
      tag.state = "ready";
      records.set(tag.id, res.record);
    } else if (res.state === "looking") {
      tag.state = "looking";
      tag.lines = [{ text: "Looking up...", tone: "neutral" }];
    } else {
      tag.state = res.state === "not_found" ? "not_found" : "error";
    }
    out.push(tag);
  }
  // Record confirmed observed players in the session book so the tabbed
  // Observed Players readout stays live even if name-tag widgets are toggled.
  if (typeof observedBook !== "undefined" && observedBook) {
    // SENTRY-HUD-Source#67: before recording, fold any row this player
    // already holds under the display name (recorded while the lookup was
    // still pending) into the confirmed handle key, so the confirmed
    // sighting updates that record instead of creating a duplicate row.
    if (typeof observedBook.rekey === "function") {
      for (const tag of out) {
        const h = String(tag.repHandle || "").trim();
        const d = String(tag.display || "").trim();
        if (h && d && h.toLowerCase() !== d.toLowerCase()) {
          observedBook.rekey(d, h, h);
        }
      }
    }
    observedBook.recordObserved(out);
  }
  // HUD-6: attach the public reputation view when the user picked the
  // reputation/tags fields OR when any saved filter list uses reputation.
  // v0.1.6 (issue #49): a custom template whose placeholders use reputation
  // or intel keys counts the same way (no extra requests when the template
  // is off or uses none of them).
  const wantRep = widgetSettings.fields.indexOf("reputation") !== -1
    || widgetSettings.fields.indexOf("tags") !== -1
    || listsNeedReputation(listsBook.lists)
    || customTemplateRepNeeded();
  if (wantRep) {
    const repTargets = out
      .filter((t) => Boolean(t.repHandle))
      .map((t) => ({ type: "citizen", id: t.repHandle }));
    if (repTargets.length > 0) {
      let views = {};
      try {
        const res = await reputationReportsClient().publicViewsBatch(repTargets);
        if (res && res.views) views = res.views;
      } catch { /* a reputation failure never blocks a tag */ }
      for (const tag of out) {
        if (!tag.repHandle) continue;
        const view = views[`citizen/${String(tag.repHandle).trim().toLowerCase()}`] || null;
        if (view) {
          tag.repView = view;
          tag.lines = citizenInfoLines(records.get(tag.id) || null, widgetSettings.fields, view, null, widgetSettings.showNameTagFieldLabels === true);
        }
      }
    }
  }
  if (typeof observedBook !== "undefined" && observedBook) {
    for (const tag of out) {
      const rec = records.get(tag.id) || null;
      const row = rec ? contactLists.rowFromCitizen(tag.repHandle || tag.display, rec, tag.repView || null) : null;
      if (row) rowsById.set(row.id, row);
      observedBook.updateEnrichment(tag.repHandle || tag.display, row, tag.state);
    }
  }
  // v0.1.6 (issue #25): opt-in full field hydration. Only when something
  // selected (widget fields, list row fields or filter fields) needs a
  // catalog key beyond the legacy ids does this run, so the default
  // behavior and request counts stay as today. Extra data is loaded only
  // where keysNeeded says it is needed; avatars become cached data: URIs
  // in the main process; private intel only when signed in.
  await hydrateOverlayTags(out, records, rowsById);
  if (typeof observedBook !== "undefined" && observedBook) {
    for (const tag of out) {
      const hk = String(tag.repHandle || tag.display || "").trim().toLowerCase();
      const f = hk ? hydratedFieldsByHandle.get(hk) : null;
      if (f) observedBook.updateEnrichment(tag.repHandle || tag.display, { fields: f });
    }
  }
  await hydrateListRows();
  if (typeof observedBook !== "undefined" && observedBook) {
    // SENTRY-HUD-Source#67: the enrichment just filled org/reputation/field
    // values on the observed rows, so push the overlay filter-list widget
    // too - pushContactListsToOverlay() also refreshes the control window's
    // Observed Players readout - instead of waiting up to the 15 s
    // fallOffRefreshTimer.
    pushContactListsToOverlay();
  }
  return out;
}

// Collect every selected/needed catalog key from the widget fields, the
// saved list row fields and the saved filter rules. Pure: no fetches.
// v0.1.6 (issue #49): when the advanced custom name-tag template is on,
// the catalog keys its placeholders reference are collected too, so
// hydration fetches what the template uses even when the standard picker
// does not pick it. The template off adds nothing extra.
function selectedFieldKeys() {
  const ids = contactsSettings.selectionIds(widgetSettings);
  for (const list of Array.isArray(listsBook.lists) ? listsBook.lists : []) {
    for (const f of Array.isArray(list.fields) ? list.fields : []) ids.push(String(f));
    // v0.1.6 (issue #44): the selected table columns (plus table sort and
    // the avatar toggles) are hydrated for every list that shows them, in
    // both modes and collapsed or not - the columns are always visible,
    // so their values must always be loaded. A list with no columns adds
    // none of them.
    if (Array.isArray(list.tableColumns) && list.tableColumns.length > 0) {
      for (const f of list.tableColumns) ids.push(String(f));
      if (typeof list.tableSort === "string") ids.push(list.tableSort);
      if (list.tablePlayerAvatar === true) ids.push("player.avatar");
      if (list.tableMainOrgAvatar === true) ids.push("mainOrg.avatar");
    }
    const walk = (group) => {
      if (!group || typeof group !== "object" || !Array.isArray(group.items)) return;
      for (const item of group.items) {
        if (item && item.items) { walk(item); continue; }
        if (item && typeof item.f === "string") ids.push(item.f);
      }
    };
    walk(list.filters);
    // v0.1.6 (issue #28): the grouping field needs hydration like any
    // filter field (grouping never changes membership, but the grouped
    // values come from the same fields map).
    if (typeof list.groupBy === "string" && list.groupBy) ids.push(list.groupBy);
  }
  // v0.1.6 (issue #27): the control window's Observed Players table. The
  // default columns (Org, Rep, Tags) are already served by the existing
  // enrichment, so only columns the user added beyond them, and the avatar
  // toggles, ask for hydration.
  for (const f of Array.isArray(observedTableSettings.columns) ? observedTableSettings.columns : []) {
    if (OBSERVED_LEGACY_COLUMNS.indexOf(String(f)) === -1) ids.push(String(f));
  }
  if (observedTableSettings.playerAvatar === true) ids.push("player.avatar");
  if (observedTableSettings.mainOrgAvatar === true) ids.push("mainOrg.avatar");
  // Issue #49: template-referenced catalog keys (canonical keys; image
  // keys only flip the avatar toggle when the matching checkbox is on).
  if (widgetSettings.useCustomNameTagTemplate === true) {
    const tmplKeys = citizenTemplateFieldKeys(String(widgetSettings.customNameTagTemplate || ""));
    for (const k of tmplKeys) {
      if (k === "player.avatar" && widgetSettings.showPlayerAvatar !== true) continue;
      if (k === "mainOrg.avatar" && widgetSettings.showMainOrgAvatar !== true) continue;
      ids.push(k);
    }
  }
  return ids;
}

const OBSERVED_LEGACY_COLUMNS = ["org", "rep", "tags", "mainOrg", "reputation", "conduct", "playstyle", "handle"];

// v0.1.6 (issue #27/#28): hydrate saved contacts and observed players that
// are not currently overlay tags, so expanded tables, catalog filters and
// grouping see the same catalog map as the tags. Uses the same paced,
// cached clients; private intel only when signed in. Skips players whose
// cached map was built for the same selection. Never throws.
let listRowsHydrationSig = "";
let listRowsHydrationRunning = false;
async function hydrateListRows() {
  if (listRowsHydrationRunning) return;
  try {
    const ids = selectedFieldKeys();
    const need = fieldHydration.keysNeeded(ids);
    const anyNeed = need.player || need.reputation || need.orgDetails || need.orgRep || need.intel || need.avatars;
    if (!anyNeed) return;
    const credential = currentApiCredential();
    const sig = JSON.stringify([ids.slice().sort(), Boolean(credential)]);
    const handles = new Map();
    for (const r of Array.isArray(contactRows) ? contactRows : []) {
      const k = handleKeyOf(r);
      if (k && !handles.has(k)) handles.set(k, r.handle);
    }
    if (typeof observedBook !== "undefined" && observedBook && typeof observedBook.allRows === "function") {
      for (const r of observedBook.allRows()) {
        const k = handleKeyOf(r);
        if (k && !handles.has(k)) handles.set(k, r.handle);
      }
    }
    const todo = [];
    for (const [k, h] of handles) {
      if (sig === listRowsHydrationSig && hydratedFieldsByHandle.has(k)) continue;
      todo.push([k, h]);
    }
    if (!todo.length) { listRowsHydrationSig = sig; return; }
    listRowsHydrationRunning = true;
    const client = citizenLookupClient();
    const recs = new Map();
    for (const [k, h] of todo) {
      try {
        const res = await client.lookup(h);
        if (res && res.state === "ready" && res.record) recs.set(k, res.record);
      } catch { /* skip this player */ }
    }
    let batchedOrgRep = {};
    if (need.orgRep) {
      const orgTargets = [];
      for (const rec of recs.values()) for (const sid of fieldHydration.neededOrgSids(rec)) orgTargets.push({ type: "org", id: sid });
      if (orgTargets.length) {
        try {
          const res = await reputationReportsClient().publicViewsBatch(orgTargets);
          if (res && res.views) batchedOrgRep = res.views;
        } catch { /* optional */ }
      }
    }
    for (const [k, rec] of recs) {
      try {
        let repView = null;
        if (need.reputation) {
          try {
            const rep = await reputationReportsClient().publicView("citizen", k);
            if (rep && rep.state === "ok") repView = rep.view;
          } catch { repView = null; }
        }
        const orgDetails = {};
        if (need.orgDetails) {
          for (const sid of fieldHydration.neededOrgSids(rec)) {
            try {
              const res = await orgLookupClientInstance().lookup(sid);
              if (res && res.state === "ready" && res.record) orgDetails[sid] = res.record;
            } catch { /* optional */ }
          }
        }
        const orgRepViews = {};
        if (need.orgRep) {
          for (const sid of fieldHydration.neededOrgSids(rec)) {
            const v = batchedOrgRep["org/" + String(sid).trim().toLowerCase()];
            if (v) orgRepViews[sid] = v;
          }
        }
        let intel = null;
        if (need.intel && credential) {
          intel = { player: null, mainOrg: null, affiliateOrgs: {} };
          try {
            const res = await intelClientInstance().target("citizen", k, credential);
            if (res && res.state === "ok") intel.player = res.intel;
          } catch { /* unknown private fields */ }
          const main = fieldHydration.pickMainMembership(rec);
          for (const m of fieldHydration.visibleMemberships(rec)) {
            const sid = String((m && (m.organization_sid || m.sid)) || "").trim();
            if (!sid) continue;
            try {
              const res = await intelClientInstance().target("organization", sid, credential);
              if (res && res.state !== "ok") continue;
              if (m === main) intel.mainOrg = res.intel;
              else intel.affiliateOrgs[sid] = res.intel;
            } catch { /* optional */ }
          }
        }
        const fields = fieldHydration.hydrateFields({ record: rec, repView, orgDetails, orgRepViews, intel });
        if (need.avatars) {
          try {
            if (fields["player.avatar"]) fields["player.avatar"] = await avatarCacheClientInstance().get(fields["player.avatar"]);
            if (fields["mainOrg.avatar"]) fields["mainOrg.avatar"] = await avatarCacheClientInstance().get(fields["mainOrg.avatar"]);
          } catch { /* optional */ }
        }
        hydratedFieldsByHandle.set(k, fields);
        if (typeof observedBook !== "undefined" && observedBook) observedBook.updateEnrichment(k, { fields });
      } catch { /* one player never blocks the rest */ }
    }
    listRowsHydrationSig = sig;
  } catch { /* hydration never breaks the lists */ }
  finally { listRowsHydrationRunning = false; }
}

// Attach the flat `fields` map to the ready tags (additive only: existing
// properties stay). Never throws; a failure leaves the tags untouched.
async function hydrateOverlayTags(tags, records, rowsById) {
  try {
    const ids = selectedFieldKeys();
    const need = fieldHydration.keysNeeded(ids);
    const anyNeed = need.player || need.reputation || need.orgDetails || need.orgRep || need.intel || need.avatars;
    if (!anyNeed) return;
    const tagList = Array.isArray(tags) ? tags : [];
    const credential = currentApiCredential();
    // Batch all needed org public reputation views across all ready tags in
    // one POST /api/v1/public/reputation/batch request (when >= 2 orgs).
    let batchedOrgRep = {};
    if (need.orgRep) {
      const orgTargets = [];
      for (const tag of tagList) {
        const rec = records instanceof Map ? records.get(tag.id) : null;
        if (!rec || tag.state !== "ready") continue;
        for (const sid of fieldHydration.neededOrgSids(rec)) {
          orgTargets.push({ type: "org", id: sid });
        }
      }
      if (orgTargets.length > 0) {
        try {
          const res = await reputationReportsClient().publicViewsBatch(orgTargets);
          if (res && res.views) batchedOrgRep = res.views;
        } catch { /* a missing org rep never blocks hydration */ }
      }
    }
    for (const tag of tagList) {
      const rec = records instanceof Map ? records.get(tag.id) : null;
      if (!rec || tag.state !== "ready") continue;
      try {
        // Org details: fetched ONLY when an org-detail key is selected (never
        // for membership-only keys like mainOrg.sid / mainOrg.rank).
        const orgDetails = {};
        if (need.orgDetails) {
          for (const sid of fieldHydration.neededOrgSids(rec)) {
            try {
              const res = await orgLookupClientInstance().lookup(sid);
              if (res && res.state === "ready" && res.record) orgDetails[sid] = res.record;
            } catch { /* a missing org detail never blocks hydration */ }
          }
        }
        // Org public reputation views from the batch pass above.
        const orgRepViews = {};
        if (need.orgRep) {
          for (const sid of fieldHydration.neededOrgSids(rec)) {
            const v = batchedOrgRep[`org/${String(sid).trim().toLowerCase()}`];
            if (v) orgRepViews[sid] = v;
          }
        }
        // Private intel: only when signed in AND a selected key needs it.
        let intel = null;
        if (need.intel && credential) {
          intel = { player: null, mainOrg: null, affiliateOrgs: {} };
          try {
            const handle = tag.repHandle || tag.display || "";
            const res = await intelClientInstance().target("citizen", handle, credential);
            if (res && res.state === "ok") intel.player = res.intel;
          } catch { /* unknown private fields */ }
          const memberships = fieldHydration.visibleMemberships(rec);
          const main = fieldHydration.pickMainMembership(rec);
          for (const m of memberships) {
            const sid = String((m && (m.organization_sid || m.sid)) || "").trim();
            if (!sid) continue;
            try {
              const res = await intelClientInstance().target("organization", sid, credential);
              if (res && res.state !== "ok") continue;
              if (m === main) intel.mainOrg = res.intel;
              else intel.affiliateOrgs[sid] = res.intel;
            } catch { /* same */ }
          }
        }
        const fields = fieldHydration.hydrateFields({
          record: rec,
          repView: tag.repView || null,
          orgDetails,
          orgRepViews,
          intel,
        });
        // Avatars become cached data: URIs in the main process (the overlay
        // CSP is img-src 'self' data:); only fetched when an avatar field is selected.
        if (need.avatars) {
          try {
            const av = fields["player.avatar"];
            if (av) fields["player.avatar"] = await avatarCacheClientInstance().get(av);
            for (const k of ["mainOrg.avatar"]) {
              if (fields[k]) fields[k] = await avatarCacheClientInstance().get(fields[k]);
            }
            if (Array.isArray(fields["affiliateOrgs.avatars"])) {
              for (let i = 0; i < fields["affiliateOrgs.avatars"].length; i += 1) {
                const v = fields["affiliateOrgs.avatars"][i];
                if (v) fields["affiliateOrgs.avatars"][i] = await avatarCacheClientInstance().get(v);
              }
            }
          } catch { /* an avatar failure never blocks a tag */ }
        }
        tag.fields = fields;
        {
          const hk = String(tag.repHandle || tag.display || "").trim().toLowerCase();
          if (hk) hydratedFieldsByHandle.set(hk, fields);
        }
        // Issue #26: rebuild info lines from the hydrated catalog map so
        // any picked field (Main org vs Affiliate, rep, intel, ...) shows.
        // Issue #49: with the custom template on and non-blank, the lines
        // come from the template instead (same hydrated map).
        tag.lines = citizenInfoLines(records.get(tag.id) || null, widgetSettings.fields, tag.repView || null, fields, widgetSettings.showNameTagFieldLabels === true);
        // Avatar toggles: only data: URIs (or empty). Missing avatar -> omit.
        if (widgetSettings.showPlayerAvatar === true) {
          const av = fields["player.avatar"];
          tag.playerAvatar = (typeof av === "string" && av.indexOf("data:") === 0) ? av : "";
        } else {
          tag.playerAvatar = "";
        }
        if (widgetSettings.showMainOrgAvatar === true) {
          const av = fields["mainOrg.avatar"];
          tag.orgAvatar = (typeof av === "string" && av.indexOf("data:") === 0) ? av : "";
        } else {
          tag.orgAvatar = "";
        }
        if (rowsById instanceof Map) {
          const row = rowsById.get("p:" + String(tag.repHandle || tag.display || "").trim().toLowerCase());
          if (row) row.fields = fields;
        }
      } catch { /* hydration never breaks a tag */ }
    }
  } catch { /* same */ }
}

// Small pure helpers so the enrichment is unit-testable without Electron.
function citizenFieldsDisplayName(record, fallback) {
  const mod = require("../renderer/citizen-fields.js");
  const name = mod.displayName(record, fallback);
  return name || fallback;
}

function citizenInfoLines(record, fields, repView, fieldsMap, showFieldLabels) {
  const mod = require("../renderer/citizen-fields.js");
  // Issue #49: the advanced custom name-tag template replaces the field
  // picker lines when it is on and non-blank. The hydrated map wins; the
  // record + repView partial map fills the pre-hydration path.
  if (widgetSettings.useCustomNameTagTemplate === true
    && String(widgetSettings.customNameTagTemplate || "").trim()) {
    return mod.renderNameTagTemplate(widgetSettings.customNameTagTemplate, {
      record: record || null,
      repView: repView || null,
      fieldsMap: fieldsMap && typeof fieldsMap === "object" ? fieldsMap : null,
    });
  }
  return mod.infoLines({
    record,
    fields: Array.isArray(fields) ? fields : [],
    repView: repView || null,
    fieldsMap: fieldsMap && typeof fieldsMap === "object" ? fieldsMap : null,
    // Issue #48: off by default (bare values on the name tags).
    showFieldLabels: showFieldLabels === true,
  });
}

// Issue #49 helper (issue #48-style thin wrapper around the renderer
// module so main.js stays a single require site). Never throws.
function citizenTemplateFieldKeys(template) {
  try {
    const mod = require("../renderer/citizen-fields.js");
    return Array.isArray(mod.templateFieldKeys) ? mod.templateFieldKeys(template) : [];
  } catch { return []; }
}

// True when the custom template is on and its placeholders need the
// reputation or private-intel fetches (the wantRep decision counts it).
function customTemplateRepNeeded() {
  if (widgetSettings.useCustomNameTagTemplate !== true) return false;
  try {
    const mod = require("../renderer/citizen-fields.js");
    return mod.templateNeedsReputation(String(widgetSettings.customNameTagTemplate || "")) === true;
  } catch { return false; }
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

// Monotonic sequence number for hud:tags pushes (SENTRY-HUD-Source#24):
// prevents a slow async lookup from an earlier round overwriting a newer
// round (including a newer empty round).
let tagsPushSeq = 0;

function pushTagsToOverlay(tags) {
  lastTags = Array.isArray(tags) ? tags : [];
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  overlayWindow.webContents.send("hud:tags", { tags: lastTags });
}

// Reuse already-enriched lines/state from lastTags for immediate draw so
// positional callouts appear without waiting on lookups and without
// flickering their org lines between rounds.
function immediateOverlayTags(tags) {
  const prevById = new Map();
  for (const t of Array.isArray(lastTags) ? lastTags : []) {
    if (t && t.id) prevById.set(String(t.id), t);
  }
  return (Array.isArray(tags) ? tags : []).map((t) => {
    const prev = t && t.id ? prevById.get(String(t.id)) : null;
    if (prev && Array.isArray(prev.lines) && prev.lines.length) {
      return { ...t, state: prev.state || "ready", lines: prev.lines, repHandle: prev.repHandle || "", repView: prev.repView };
    }
    return t;
  });
}

// HUD-3 + issue #24: draw confirmed tags immediately, then enrich async
// and apply the enriched payload only if no newer round has superseded it.
function pushEnrichedTagsToOverlay(tags, seqOverride) {
  const seq = typeof seqOverride === "number" ? seqOverride : ++tagsPushSeq;
  pushTagsToOverlay(immediateOverlayTags(tags));
  enrichTagsForOverlay(tags).then((enriched) => {
    if (seq !== tagsPushSeq) return;
    pushTagsToOverlay(enriched);
  }, () => {
    if (seq !== tagsPushSeq) return;
    pushTagsToOverlay(tags);
  });
}

// Push the reader state (including the exclusive-fullscreen notice) to the
// control window so its status panel can show it. Never throws.
function pushReaderState() {
  if (typeof controlWindow === "undefined" || !controlWindow || controlWindow.isDestroyed()) return;
  controlWindow.webContents.send("hud:reader-state", {
    readerEnabled,
    readerUnloaded,
    delayMs: readerDelayMs,
    state: readerCaptureState,
    notice: readerFullscreenNotice || (typeof readerCaptureNotice !== "undefined" ? readerCaptureNotice : null),
    canRetryCapture: typeof waylandPromptBlocked !== "undefined" ? Boolean(waylandPromptBlocked) : false,
  });
}

function unloadReader() {
  readerUnloaded = true;
  readerSourceId = null;
  if (typeof stopCaptureStream === "function") stopCaptureStream();
  stopIrisReaderInstance();
  supervisor.reset();
  // HUD-3: a reader reset drops the lookup cache too (names gone means the
  // lookups are stale; the next session starts fresh).
  for (const client of lookupClients.values()) client.reset();
  pushTagsToOverlay([]);
}

// Stop the loaded IRIS wasm instance (if any). Guarded with typeof so vm
// slices of the reader block run without the capture block's declarations.
function stopIrisReaderInstance() {
  if (typeof captureDeps === "undefined" || !captureDeps) return;
  const reader = captureDeps.irisReader;
  if (reader && typeof reader.stop === "function") {
    try { reader.stop(); } catch (err) { /* already stopped */ }
  }
}

// One capture/confirm round. frameBytes: raw RGB24 of the game window | null
// when no frame could be captured. Pure-ish so unit tests can drive it with
// synthetic frames (module.exports._test below).
function readerRound(frameBytes, reply, frame) {
  const result = supervisor.round(frameBytes, reply, frame);
  readerDelayMs = result.delayMs;
  const seq = ++tagsPushSeq;
  if (typeof process !== "undefined" && process.env && process.env.HUD_READER_DEBUG && result && result.debug) {
    const db = result.debug;
    console.log(`[hud:reader] ${db.frameW}x${db.frameH} unchanged=${db.unchanged} delayMs=${db.delayMs} candidates=${db.candidateCount} names=${db.readNamesCount} unread=${db.unreadCandidateCount || 0} unconfirmed=${db.unconfirmedCount} confirmed=${db.confirmedCount}`);
  }
  if (result.tags.length) {
    // HUD-3 + issue #24: draw immediately and enrich with sequence guard.
    pushEnrichedTagsToOverlay(result.tags, seq);
  } else {
    pushTagsToOverlay(result.tags);
  }
  if (typeof process !== "undefined" && process.env && process.env.HUD_READER_DEBUG && result && result.stats) {
    const s = result.stats;
    console.log(`[hud:round] confirmedRead=${s.confirmedRead} held=${s.heldCount} sent=${s.sentCount} delayMs=${result.delayMs}`);
  }
  return result;
}

// --- real window capture (HUD-2 correction) ---
//
// One capture round: list desktop-capturer sources, pick the Star Citizen
// window source (never the whole desktop; the policy rejects screen: rows),
// grab that window's frame, read it with the IRIS reader when the wasm
// artifact is built, and feed the supervisor.
//
// The frame grab runs in a hidden capture-host window: getUserMedia and
// OffscreenCanvas are RENDERER APIs, so the main process asks the capture
// host (a real renderer with a DOM) for the frame and receives a
// JSON-stringified { width, height, data(base64 RGB24) }. The Electron
// surface (desktopCapturer), the frame-grab function and the reader factory
// are injected (captureDeps), so unit tests drive this with synthetic
// sources and frames; the production defaultGrabSourceFrame below is the
// real main-process path and is exercised by its own test.

let captureHostWindow = null;
let captureHostReady = null;

// Create (or reuse) the hidden capture-host window and resolve once its
// page has loaded. The window is never shown.
function ensureCaptureHostReady() {
  if (captureHostWindow && !captureHostWindow.isDestroyed()) {
    return captureHostReady
      ? captureHostReady.then(() => (captureHostWindow && !captureHostWindow.isDestroyed() ? captureHostWindow : null))
      : Promise.resolve(captureHostWindow);
  }
  captureHostWindow = new BrowserWindow({
    width: 640,
    height: 360,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // HUD-13 review correction 3: one-way "capture stream ended" signal
      // from the page (see capture-host-preload.js). No other surface.
      preload: path.join(__dirname, "..", "preload", "capture-host-preload.js"),
    },
  });
  // HUD-13 review correction 3/4: when the kept-alive capture stream ends
  // (the user stopped sharing, or the window went away), the capture host
  // reports it once. Treat the game window as gone: the process-only
  // detection row stops counting as on screen (the overlay hides unless
  // interact mode or the persisted keep-visible option is on). The follow
  // poll itself never probes and never opens a capture (no repeating
  // ScreenCast prompt, issue #9). The report must come from the capture-host
  // window itself (event.sender), never from another window.
  ipcMain.on("hud:capture-stream-ended", (event, sourceId) => {
    const senderWebContents = event && event.sender ? event.sender : null;
    if (senderWebContents
      && (!captureHostWindow || captureHostWindow.isDestroyed()
        || senderWebContents.id !== captureHostWindow.webContents.id)) {
      return; // only the capture-host window may report the stream ended
    }
    const id = typeof sourceId === "string" ? sourceId : "";
    if (!id) return;
    if (readerSourceId && readerSourceId !== id) return; // a newer capture owns the stream
    captureStreamGone = true;
    captureStreamLive = false;
    gameWindowLiveAt = 0;
    // SENTRY-HUD-Source#19: the ended track is a gone proof again from the
    // current capture epoch; the full-exit check may clear it later.
    gameProcessExitedSinceGone = false;
    // The capture track ending is the strongest "game window gone" signal
    // (the user stopped sharing, or the window went away): re-apply the
    // visibility rule now instead of waiting for the next poll.
    applyOverlayVisibility(lastGameRow, Boolean(lastGameRow)
      && overlayVisibility.gameRowIsOnScreen(lastGameRow, {
        provenGone: true,
        streamLive: false,
        liveFrame: gameWindowLiveAt,
      }));
  });

  captureHostReady = new Promise((resolve) => {
    captureHostWindow.webContents.once("did-finish-load", () => resolve());
  });
  captureHostWindow.loadFile(rendererPath("capture-host.html"));
  captureHostWindow.on("closed", () => {
    captureHostWindow = null;
    captureHostReady = null;
  });
  return captureHostReady.then(() => (captureHostWindow && !captureHostWindow.isDestroyed() ? captureHostWindow : null));
}

// Default frame grab for production: ask the capture-host window to run
// getUserMedia on the game window source id, draw the video to an
// OffscreenCanvas and return RGB24 bytes as base64; decode them here.
// Returns { bytes, width, height } or null (pause path, never a throw).
async function defaultGrabSourceFrame(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const sourceId = String(o.sourceId || "");
  if (!sourceId) return null;
  try {
    const win = await ensureCaptureHostReady();
    if (!win) return null;
    const keepAlive = o.keepAlive !== false;
    const raw = await win.webContents.executeJavaScript(
      "window.__sentryGrabFrame(" + JSON.stringify(sourceId) + "," + JSON.stringify({ keepAlive, binary: true }) + ")", true);
    if (!raw) return null;
    if (typeof raw === "object" && raw.bytes) {
      const width = Number(raw.width);
      const height = Number(raw.height);
      if (!Number.isFinite(width) || width <= 0) return null;
      if (!Number.isFinite(height) || height <= 0) return null;
      const bytes = raw.bytes instanceof Uint8Array
        ? raw.bytes
        : new Uint8Array(raw.bytes.buffer || raw.bytes);
      if (bytes.length !== width * height * 3) return null;
      return { bytes, width, height, label: String(raw.label || "") };
    }
    if (typeof raw !== "string" || raw === "") return null;
    const parsed = JSON.parse(raw);
    const width = Number(parsed && parsed.width);
    const height = Number(parsed && parsed.height);
    const b64 = String((parsed && parsed.data) || "");
    if (!Number.isFinite(width) || width <= 0) return null;
    if (!Number.isFinite(height) || height <= 0) return null;
    if (!b64) return null;
    const bytes = new Uint8Array(Buffer.from(b64, "base64"));
    if (bytes.length !== width * height * 3) return null;
    return { bytes, width, height, label: String(parsed.label || "") };
  } catch (err) {
    return null;
  }
}

const IRIS_WASM_PATH = path.join(__dirname, "..", "renderer", "iris-reader", "iris.wasm");
const IRIS_WASM_UNPACKED_PATH = IRIS_WASM_PATH.replace("app.asar", "app.asar.unpacked");

// The ported IRIS reader module (src/renderer/iris-reader/). Kept behind a
// variable so a unit test can stub the module without touching require.
const requireIrisReaderModule = () => require("../renderer/iris-reader/iris-reader.js");

// Load the ported IRIS reader the FIRST time a frame is needed: the wasm
// artifact is a build product (native/iris-wasm/build.sh, git-ignored), so
// until it exists reading stays on the pause path. Returns the reader
// adapter or null; never throws. The adapter is assigned to
// captureDeps.irisReader so the round driver and the unload path share it.
function ensureIrisReader() {
  if (captureDeps.irisReader) return captureDeps.irisReader;
  let wasmFile = IRIS_WASM_PATH;
  let hasWasm = false;
  try { hasWasm = fs.existsSync(IRIS_WASM_PATH); } catch (err) { hasWasm = false; }
  if (!hasWasm && IRIS_WASM_UNPACKED_PATH !== IRIS_WASM_PATH) {
    try {
      if (fs.existsSync(IRIS_WASM_UNPACKED_PATH)) {
        hasWasm = true;
        wasmFile = IRIS_WASM_UNPACKED_PATH;
      }
    } catch (err) { hasWasm = false; }
  }
  if (!hasWasm) return null;
  // Prefer a dedicated Node worker_threads Worker so full-frame WASM
  // inference never blocks the Electron main process / control window.
  // Unit-test VM sandboxes without require() fall back cleanly to the
  // in-process IrisReader module below.
  if (typeof require === "function") {
    try {
      const { Worker } = require("worker_threads");
      const workerScript = path.join(__dirname, "iris-worker-thread.js");
      if (typeof Worker === "function" && fs.existsSync(workerScript)) {
        let worker = null;
        let isLoaded = false;
        let nextMsgId = 1;
        const pending = new Map();
        const rejectAll = (reason) => {
          for (const entry of pending.values()) entry.reject(reason);
          pending.clear();
        };
        const ensureWorker = () => {
          if (worker) return worker;
          worker = new Worker(workerScript);
          worker.on("message", (msg) => {
            if (!msg || typeof msg !== "object") return;
            const entry = pending.get(msg.id);
            if (!entry) return;
            pending.delete(msg.id);
            if (msg.ok) entry.resolve(msg.reply);
            else entry.reject(new Error(msg.error || "iris-worker-thread error"));
          });
          worker.on("error", (err) => {
            isLoaded = false;
            worker = null;
            rejectAll(err);
          });
          worker.on("exit", () => {
            isLoaded = false;
            worker = null;
            rejectAll(new Error("iris-worker-thread exited"));
          });
          return worker;
        };
        const callWorker = (payload, transferList) => new Promise((resolve, reject) => {
          const w = ensureWorker();
          const id = nextMsgId++;
          pending.set(id, { resolve, reject });
          try {
            w.postMessage(Object.assign({ id }, payload), transferList || []);
          } catch (err) {
            pending.delete(id);
            reject(err);
          }
        });
        captureDeps.irisReader = {
          get loaded() { return isLoaded; },
          async load() {
            if (isLoaded) return;
            await callWorker({ type: "load", wasmPath: wasmFile });
            isLoaded = true;
          },
          async detectAndRead(bytes, width, height) {
            if (!isLoaded) throw new Error("iris-reader: not loaded");
            const copy = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.slice()
              : bytes.slice();
            return callWorker(
              { type: "readFrame", buffer: copy.buffer, width, height, windowHeight: height },
              [copy.buffer]
            );
          },
          stop() {
            isLoaded = false;
            if (worker) {
              const w = worker;
              worker = null;
              rejectAll(new Error("iris-worker-thread stopped"));
              try { w.terminate(); } catch { /* already stopped */ }
            }
          },
        };
        return captureDeps.irisReader;
      }
    } catch { /* fall back to in-process reader below */ }
  }
  let mod = null;
  try { mod = requireIrisReaderModule(); } catch (err) { return null; }
  const Ctor = mod && mod.IrisReader;
  if (typeof Ctor !== "function") return null;
  let instance = null;
  try { instance = new Ctor(); } catch (err) { return null; }
  captureDeps.irisReader = {
    get loaded() { return Boolean(instance && instance.running); },
    async load() {
      if (instance && !instance.running) {
        const bytes = fs.readFileSync(wasmFile);
        await instance.start(bytes);
      }
    },
    async detectAndRead(bytes, width, height) {
      if (!instance) throw new Error("iris-reader: not loaded");
      return instance.readFrame(bytes, width, height, height);
    },
    stop() {
      if (instance) {
        try { instance.stop(); } catch (err) { /* already stopped */ }
      }
    },
  };
  return captureDeps.irisReader;
}

// Injected-capture deps. Tests replace desktopCapturer / grabSourceFrame /
// irisReader; production wires the real Electron surface at startup.
const captureDeps = {
  desktopCapturer: typeof desktopCapturer !== "undefined" ? desktopCapturer : null,
  grabSourceFrame: defaultGrabSourceFrame,
  irisReader: null, // lazily loaded by ensureIrisReader when iris.wasm exists
};

function stopCaptureStream() {
  readerSourceId = null;
  captureStreamLive = false;
  // SENTRY-HUD-Source#21: the capture host's denial memory is host-wide
  // (its sentinel id is the same every attempt), so EVERY stop/retry
  // re-arms the chooser here - not only the explicit stop/retry paths.
  clearCaptureHostDenial();
  // HUD-13 review correction 5: stopping the stream does NOT clear the gone
  // proof. Only a fresh successful grab or a new approved stream (the
  // successful-grab path in readerCaptureRound) proves the window is back.
  // Clearing it here would let a leftover process with no game window show
  // the overlay again when the reader is turned off (the process-only row
  // would fall back to counting with no evidence).
}

// SENTRY-HUD-Source#21: clear the capture host's single-chooser denial
// memory (issue #16) so the next attempt gets a clean chooser.
function clearCaptureHostDenial() {
  if (captureHostWindow && !captureHostWindow.isDestroyed() && captureHostWindow.webContents) {
    try {
      captureHostWindow.webContents.executeJavaScript(
        // Issue #16: an explicit stop/retry re-arms the chooser: the denial
        // memory must not block the next explicit approval attempt.
        "window.__sentryStopCapture && window.__sentryStopCapture();" +
        "window.__sentryClearDenial && window.__sentryClearDenial();", true
      ).catch(() => {});
    } catch { /* best effort */ }
  }
}

let lastCapturedFingerprint = "";

// Issue #16: remember the approved window pick (the match key only) and
// keep it for the next launch. The desktop's own saved screen-share
// permission decides whether the pick is granted without a chooser; a
// refused or missing permission falls back to the chooser and re-remembers.
function rememberWindowPick(source) {
  const pick = windowMemory.normalizeRememberedWindow({
    name: source && source.name,
    id: source && source.id,
    rememberedAt: typeof Date.now === "function" ? Date.now() : 0,
  });
  if (!pick) return;
  rememberedWindow = pick;
  if (settingsStore && typeof settingsStore.saveRememberedWindow === "function") {
    try { settingsStore.saveRememberedWindow(pick); } catch { /* memory-only fallback */ }
  }
}

// Issue #16: ask once - match the remembered pick against the source list
// the round already fetched. Only sources returned by the CURRENT listing
// are ever returned, so a remembered whole-desktop (screen:) id can never
// match and whole-desktop capture stays impossible. Returns the source row
// or null.
function restoreRememberedWindow(sources) {
  if (!rememberedWindow) return null;
  return windowMemory.findMatchedSource(sources, rememberedWindow);
}

// Issue #16 (v2): the Wayland portal sentinel source id. It is NOT a real
// window: on Wayland the HUD never enumerates desktop-capturer sources
// (every getSources call is a NEW portal share dialog that Chromium cannot
// reuse for the stream - the double prompt). The capture host recognizes
// this sentinel and asks the portal via getDisplayMedia instead: one share
// dialog, one approved session, and the frame is grabbed from that same
// session.
const WAYLAND_PORTAL_SOURCE_ID = "window:portal:0";

// SENTRY-HUD-Source#21: the display-media handler must hand Chromium a
// VALID numeric DesktopMediaID placeholder, not the portal sentinel above.
// Chromium's DesktopMediaID::Parse() requires <type>:<int64>:<int64>;
// "window:portal:0" fails to parse (TYPE_NONE) so getDisplayMedia rejects
// immediately and the portal dialog never opens. "window:0:0" is the
// window-only placeholder (the overlay's proven screen:0:0 alternative
// keeps the no-whole-desktop rule in the capture host, which rejects
// displaySurface === "monitor" picks).
const WAYLAND_DISPLAY_MEDIA_PLACEHOLDER_ID = "window:0:0";

// Issue #16 (v2): stop Chromium from opening its own picker for the
// getDisplayMedia request (that would be a second dialog). It returns the
// portal placeholder; the portal itself chooses the window in the single
// share dialog, and the stream that follows is the one just approved
// (same pattern as the SENTRY Overlay Wayland reader; electron/electron#30652).
// The capture host is a sandboxed renderer: it needs the media / display-capture
// permissions granted before getDisplayMedia can run at all, so those are set
// first (exactly like the overlay's installDisplayMediaHandler).
// Wayland only; a failure leaves the default behavior in place.
function installWaylandDisplayMediaHandler() {
  if (!IS_WAYLAND) return;
  try {
    const ses = session.defaultSession;
    if (!ses) return;
    // Grant the media / display-capture permissions the capture host needs
    // to run getDisplayMedia (proven requirement from the sister overlay
    // reader); everything else stays at the default.
    if (typeof ses.setPermissionCheckHandler === "function") {
      ses.setPermissionCheckHandler((_wc, permission) => (
        permission === "media" || permission === "display-capture" || permission === "mediaKeySystem"
      ));
    }
    if (typeof ses.setPermissionRequestHandler === "function") {
      ses.setPermissionRequestHandler((_wc, permission, callback) => {
        callback(permission === "media" || permission === "display-capture" || permission === "mediaKeySystem");
      });
    }
    if (typeof ses.setDisplayMediaRequestHandler === "function") {
      ses.setDisplayMediaRequestHandler(
        (request, callback) => {
          try {
            callback({ video: { id: WAYLAND_DISPLAY_MEDIA_PLACEHOLDER_ID, name: "Window picked in share dialog" } });
          } catch { /* best effort */ }
        },
        { useSystemPicker: false },
      );
    }
  } catch { /* best effort */ }
}

async function readerCaptureRound() {
  const isWayland = typeof IS_WAYLAND !== "undefined" && Boolean(IS_WAYLAND);
  let frame = null;

  // Reuse the already-acquired source/stream so Wayland does not open a new
  // ScreenCast portal dialog on every poll round.
  if (readerSourceId) {
    if (captureStreamGone) {
      // HUD-13 review correction 4: the kept-alive stream is gone (its track
      // ended, or a grab through it failed). The game window is gone: clear
      // the liveness signal and the cached source so the process-only row
      // does not count. Reopening a capture needs a fresh approval, which is
      // a one-shot reader choice (never a poll loop).
      gameWindowLiveAt = 0;
      readerSourceId = null;
      readerRound(null, null, null);
      return;
    }
    frame = await captureLib.grabGameWindowFrame({
      sourceId: readerSourceId,
      grabSourceFrame: captureDeps.grabSourceFrame,
    });
    if (!frame) {
      // A grab through the kept-alive stream failed this round. The track
      // may still be live (a transient grab failure proves nothing), so the
      // stream flags stay; only the liveness stamp is cleared. The reader's
      // own one-shot chooser (which respects waylandPromptBlocked and never
      // loops the prompt after a cancel) decides what happens next round.
      gameWindowLiveAt = 0;
      readerSourceId = null;
    }
  }

  if (!frame) {
    if (isWayland && typeof waylandPromptBlocked !== "undefined" && waylandPromptBlocked) {
      readerRound(null, null, null);
      return;
    }
    if (isWayland) {
      // Issue #16 (v2): ONE approval covers the capture. On Wayland every
      // desktopCapturer.getSources call is a NEW portal session (a new
      // share dialog) that Chromium cannot reuse for the stream - listing
      // first is the first of the two dialogs behind the double prompt.
      // The capture host asks the portal via getDisplayMedia instead: that
      // share dialog is the single approval, and the frame is grabbed from
      // that same approved session (never a second screen-cast). Where the
      // portal supports saved screen-share permissions it grants this
      // without a dialog; a lost or refused permission asks exactly once,
      // and the guard below stops any loop after a cancel. The sentinel is
      // not a real window: the portal picks, the HUD only grabs (the
      // capture host rejects whole-desktop picks, so that invariant holds
      // here too).
      readerSourceId = WAYLAND_PORTAL_SOURCE_ID;
      frame = await captureLib.grabGameWindowFrame({
        sourceId: readerSourceId,
        grabSourceFrame: captureDeps.grabSourceFrame,
      });
      if (!frame) {
        readerSourceId = null;
        if (typeof waylandPromptBlocked !== "undefined") waylandPromptBlocked = true;
        // A refused or declined pick means the saved permission is gone:
        // drop the remembered window so the next explicit retry asks again
        // instead of silently trusting a permission the desktop no longer
        // grants.
        if (rememberedWindow) {
          rememberedWindow = null;
          if (settingsStore && typeof settingsStore.clearRememberedWindow === "function") {
            try { settingsStore.clearRememberedWindow(); } catch { /* ignore */ }
          }
        }
        readerCaptureNotice = "Wayland screen-share was declined or the selected window could not be captured. Click Retry capture (or toggle the reader off and on) to pick the Star Citizen window.";
        if (typeof pushReaderState === "function") pushReaderState();
        readerRound(null, null, null);
        return;
      }
      // Remember the approved pick for the next launch (the picked
      // window's name when the grab reported it); the desktop's saved
      // permission does the actual grant on relaunch where it supports
      // that.
      rememberWindowPick({
        name: frame.label || (rememberedWindow && rememberedWindow.name) || "star citizen",
        id: WAYLAND_PORTAL_SOURCE_ID,
        rememberedAt: typeof Date.now === "function" ? Date.now() : 0,
      });
      if (typeof readerCaptureNotice !== "undefined" && readerCaptureNotice) {
        readerCaptureNotice = null;
        if (typeof pushReaderState === "function") pushReaderState();
      }
    } else {
      // Issue #16 (X11/Windows, no portal): ask once. ONE source listing
      // per round; the remembered pick is matched against it first and the
      // policy fallback reuses the same list (screen: rows never pass).
      const sources = await captureLib.listCaptureSources({ desktopCapturer: captureDeps.desktopCapturer });
      let source = restoreRememberedWindow(sources);
      if (!source) {
        source = capturePolicy.pickGameSource(sources, { allowWaylandPortalWindow: false });
      }
      if (!source) {
        readerRound(null, null, null);
        return;
      }
      readerSourceId = String(source.id || "");
      rememberWindowPick(source);
      frame = await captureLib.grabGameWindowFrame({
        sourceId: readerSourceId,
        grabSourceFrame: captureDeps.grabSourceFrame,
      });
      if (!frame) {
        readerSourceId = null;
      } else if (typeof readerCaptureNotice !== "undefined" && readerCaptureNotice) {
        readerCaptureNotice = null;
        if (typeof pushReaderState === "function") pushReaderState();
      }
    }
  }

  let reply = null;
  if (frame) {
    // HUD-13 review correction 4: a successful grab of the game window source
    // through the reader's kept-alive capture is the positive on-screen
    // signal on Wayland - a window being captured right now is mapped. The
    // kept-alive stream is now live: the poll reads captureStreamLive (no
    // getSources, no prompt) so the overlay stays shown during normal play
    // even with the reader off or between slow backoff rounds. A fresh
    // approved capture also clears any earlier "gone" proof.
    gameWindowLiveAt = Date.now();
    captureStreamLive = true;
    captureStreamGone = false;
    gameProcessExitedSinceGone = false; // the window is proven back
    const fp = typeof readerSupervisor !== "undefined" && typeof readerSupervisor.frameFingerprint === "function"
      ? readerSupervisor.frameFingerprint(frame.bytes, frame.width, frame.height)
      : "";
    const unchanged = Boolean(fp) && fp === lastCapturedFingerprint;
    // Issue #30: keep reading unchanged frames while any plate is still unconfirmed
    // so a steady nameplate confirms within a few seconds instead of waiting on backoff.
    // Issue #47: keep reading unchanged frames while the supervisor still has
    // detected-but-unread candidates to retry (the first read of a nameplate
    // failed and the steady picture will not change on its own), so a missed
    // steady target is retried instead of skipped until the backoff grows to 10 s.
    const needRead = !unchanged
      || Boolean(typeof supervisor !== "undefined" && supervisor && (supervisor.hasUnconfirmedPlates || supervisor.hasUnreadCandidates));
    if (needRead) {
      if (fp) lastCapturedFingerprint = fp;
      const reader = ensureIrisReader();
      if (reader && typeof reader.load === "function" && typeof reader.detectAndRead === "function") {
        try {
          if (!reader.loaded) await reader.load();
          reply = await reader.detectAndRead(frame.bytes, frame.width, frame.height);
        } catch (err) {
          reply = null;
        }
      }
    }
  } else {
    lastCapturedFingerprint = "";
    // No frame this round: the window is not provably on screen. Clear the
    // liveness signal so a process-only row stops counting as on screen.
    gameWindowLiveAt = 0;
  }

  readerRound(frame ? frame.bytes : null, reply, frame ? { width: frame.width, height: frame.height } : null);
}

function scheduleNextReaderRound() {
  if (!readerEnabled || readerTimer) return;
  // SENTRY-HUD-Source#66: keep the reader loop on a FIXED short cadence
  // (READER_POLL_MS) even while the supervisor's unchanged-frame backoff has
  // grown (up to 10 s). Backing the loop off with the supervisor's delayMs
  // meant a nameplate that appeared DURING that sleep was not looked at until
  // the sleep ended (the 5-10 s first-detection gap). Each round already does
  // the cheap change check (grab the frame + frameFingerprint); the expensive
  // IRIS read stays gated by needRead (picture changed, or a plate is still
  // unconfirmed, or a detected-but-unread candidate is retrying). So the
  // supervisor's backoff delayMs is still computed and reported (stats +
  // reader:state), but it no longer stretches the loop cadence. The capture
  // keeps reusing the kept-alive stream, so no new portal/screen-share prompt
  // on Wayland.
  const delay = READER_POLL_MS;
  const schedule = typeof setTimeout === "function" ? setTimeout : setInterval;
  readerTimer = schedule(() => {
    if (typeof setTimeout !== "function" && readerTimer) { clearInterval(readerTimer); }
    readerTimer = null;
    if (!readerEnabled || readerRoundInFlight) return;
    readerRoundInFlight = true;
    Promise.resolve()
      .then(() => readerCaptureRound())
      .catch(() => {
        // A capture failure (source vanished mid-grab, driver error) is the
        // pause path: no frame this round, the supervisor backs off.
        readerRound(null, null, null);
      })
      .then(() => {
        readerRoundInFlight = false;
        if (readerEnabled && readerCaptureState === capturePolicy.CaptureState.Capturing) {
          scheduleNextReaderRound();
        }
      });
  }, delay);
}

function startReaderRounds() {
  if (readerTimer || readerRoundInFlight || !readerEnabled) return;
  scheduleNextReaderRound();
}

function stopReaderRounds() {
  if (readerTimer) {
    if (typeof clearTimeout === "function") clearTimeout(readerTimer);
    else if (typeof clearInterval === "function") clearInterval(readerTimer);
    readerTimer = null;
  }
  lastCapturedFingerprint = "";
  gameWindowLiveAt = 0;
  captureStreamLive = false;
  // HUD-13 review correction 5: stopping reader rounds does NOT clear the
  // gone proof either (see stopCaptureStream). A new approved capture is the
  // only proof that the window came back.
  stopCaptureStream();
}

// Decide and apply the reader/capture state from the current facts.
function syncReaderState(facts) {
  const decision = capturePolicy.decideCaptureState(facts);
  readerCaptureState = decision.state;
  readerFullscreenNotice = decision.state === capturePolicy.CaptureState.FullscreenBlocked
    ? String(decision.notice || "")
    : null;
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
  pushReaderState();
  return decision;
}

// Current facts -> policy decision -> apply. Shared by the reader IPC and
// the follow poll so both drive the same state machine.
function applyReaderDecision() {
  return syncReaderState({
    readerEnabled,
    gameFound,
    gameInFront: gameInFrontFlag,
    gameHidden: gameHiddenFlag,
    exclusiveFullscreen: gameFullscreenFlag,
    windowCaptureAvailable: true,
  });
}

ipcMain.handle("reader:set-enabled", (_event, enabled) => {
  readerEnabled = Boolean(enabled);
  waylandPromptBlocked = false;
  readerCaptureNotice = null;
  if (!readerEnabled) stopCaptureStream();
  // SENTRY-HUD-Source#21: re-enabling the reader must always get a clean
  // prompt attempt: clear any stale capture-host denial (the off path only
  // clears it through stopCaptureStream when a host exists yet).
  if (readerEnabled) clearCaptureHostDenial();
  const decision = applyReaderDecision();
  return { readerEnabled, state: decision.state, notice: decision.notice || readerCaptureNotice };
});

ipcMain.handle("reader:retry-capture", () => {
  waylandPromptBlocked = false;
  readerCaptureNotice = null;
  stopCaptureStream();
  const decision = applyReaderDecision();
  if (readerEnabled && decision.state === capturePolicy.CaptureState.Capturing && !readerRoundInFlight) {
    readerRoundInFlight = true;
    Promise.resolve()
      .then(() => readerCaptureRound())
      .catch(() => readerRound(null, null, null))
      .then(() => { readerRoundInFlight = false; });
  }
  return { readerEnabled, state: decision.state, notice: decision.notice || readerCaptureNotice };
});

ipcMain.handle("reader:state", () => ({
  readerEnabled,
  readerUnloaded,
  delayMs: readerDelayMs,
  state: readerCaptureState,
  notice: readerFullscreenNotice || readerCaptureNotice || null,
  canRetryCapture: Boolean(waylandPromptBlocked),
  tags: lastTags.slice(),
}));

// --- HUD-3 IPC: contacts widget settings (field picker, placement) ---


// Issue #26: picker invokes contacts-widgets:* (thin aliases of widget-settings:*).
ipcMain.handle("contacts-widgets:get", () => widgetSettingsPayload());
ipcMain.handle("contacts-widgets:set", (_e, patch) => {
  const p = patch && typeof patch === "object" ? patch : {};
  const next = { ...widgetSettings };
  if (typeof p.enabled === "boolean") next.enabled = p.enabled;
  if (Array.isArray(p.fields)) next.fields = contactsSettings.normalizeFields(p.fields);
  if (typeof p.layout === "string") next.layout = p.layout;
  if (typeof p.anchor === "string") next.anchor = p.anchor;
  if (p.gapPx !== undefined) next.gapPx = p.gapPx;
  if (typeof p.showPlayerAvatar === "boolean") next.showPlayerAvatar = p.showPlayerAvatar;
  if (typeof p.showMainOrgAvatar === "boolean") next.showMainOrgAvatar = p.showMainOrgAvatar;
  // SENTRY-HUD-Source#42: avatar scale percent; normalizeContactsWidgets
  // clamps it to 25..200 (garbage falls back to 100).
  if (p.avatarScalePct !== undefined) next.avatarScalePct = p.avatarScalePct;
  if (typeof p.showNameTagFieldLabels === "boolean") next.showNameTagFieldLabels = p.showNameTagFieldLabels;
  // Issue #49: the advanced custom name-tag template keys.
  if (typeof p.useCustomNameTagTemplate === "boolean") next.useCustomNameTagTemplate = p.useCustomNameTagTemplate;
  if (typeof p.customNameTagTemplate === "string") next.customNameTagTemplate = p.customNameTagTemplate;
  widgetSettings = contactsSettings.normalizeContactsWidgets(next);
  if (settingsStore) {
    try { settingsStore.patch({ [contactsSettings.SETTINGS_KEY]: widgetSettings }); } catch { /* live change still applies */ }
  }
  pushWidgetSettingsToOverlay();
  if (lastTags.length) pushEnrichedTagsToOverlay(lastTags);
  return widgetSettingsPayload();
});
ipcMain.handle("contacts-widgets:reset", () => {
  widgetSettings = contactsSettings.normalizeContactsWidgets(null);
  if (settingsStore) {
    try { settingsStore.resetContactsWidgets(); } catch { /* live reset still applies */ }
  }
  pushWidgetSettingsToOverlay();
  if (lastTags.length) pushEnrichedTagsToOverlay(lastTags);
  return widgetSettingsPayload();
});

ipcMain.handle("widget-settings:get", () => widgetSettingsPayload());

ipcMain.handle("widget-settings:set", (_e, patch) => {
  const p = patch && typeof patch === "object" ? patch : {};
  const next = { ...widgetSettings };
  if (typeof p.enabled === "boolean") next.enabled = p.enabled;
  if (Array.isArray(p.fields)) next.fields = contactsSettings.normalizeFields(p.fields);
  if (typeof p.layout === "string") next.layout = p.layout;
  if (typeof p.anchor === "string") next.anchor = p.anchor;
  if (p.gapPx !== undefined) next.gapPx = p.gapPx;
  if (typeof p.showPlayerAvatar === "boolean") next.showPlayerAvatar = p.showPlayerAvatar;
  if (typeof p.showMainOrgAvatar === "boolean") next.showMainOrgAvatar = p.showMainOrgAvatar;
  // SENTRY-HUD-Source#42: avatar scale percent (clamped to 25..200 by the
  // normalizer; garbage falls back to 100).
  if (p.avatarScalePct !== undefined) next.avatarScalePct = p.avatarScalePct;
  if (typeof p.showNameTagFieldLabels === "boolean") next.showNameTagFieldLabels = p.showNameTagFieldLabels;
  // Issue #49: the advanced custom name-tag template keys.
  if (typeof p.useCustomNameTagTemplate === "boolean") next.useCustomNameTagTemplate = p.useCustomNameTagTemplate;
  if (typeof p.customNameTagTemplate === "string") next.customNameTagTemplate = p.customNameTagTemplate;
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

// HUD-8: field picker reset to defaults.
ipcMain.handle("widget-settings:reset", () => {
  widgetSettings = contactsSettings.normalizeContactsWidgets(null);
  widgetPositionBook = widgetPositions.fromSettings(null);
  // Issue #43: also clear the editor-managed list widget positions so the
  // field-picker reset cannot leave stale list placements behind.
  for (const key of Object.keys(widgetPositionBook)) {
    if (key === "list:combined" || key.indexOf("list:") === 0) delete widgetPositionBook[key];
  }
  if (settingsStore) {
    try { settingsStore.resetContactsWidgets(); } catch { /* live reset still applies */ }
  }
  pushWidgetSettingsToOverlay();
  if (lastTags.length) pushEnrichedTagsToOverlay(lastTags);
  return widgetSettingsPayload();
});

// HUD-4 correction: one dragged widget position. The overlay renderer
// reports a drag (interact mode only - outside it the window is
// click-through, so no drag event can reach the renderer) with the new
// fraction position { id, x, y }. The main process validates, stores and
// persists it (a failed write never loses the live position), then pushes
// the updated settings back so every repaint uses the new position. Junk
// is refused (nothing stored, the book unchanged).
ipcMain.handle("hud:widget-move", (_event, entryIn) => {
  const entry = widgetPositions.normalizePositionEntry(entryIn);
  if (!entry) return { ok: false, positions: widgetPositionsPayload() };
  widgetPositionBook[entry.id] = entry.wPct !== undefined
    ? { x: entry.x, y: entry.y, wPct: entry.wPct, hPct: entry.hPct }
    : { x: entry.x, y: entry.y };
  if (settingsStore) {
    try {
      settingsStore.setPosition(entry.id, entry.x, entry.y,
        entry.wPct !== undefined ? { wPct: entry.wPct, hPct: entry.hPct } : null);
    } catch { /* live move still applies */ }
  }
  pushWidgetSettingsToOverlay();
  return { ok: true, positions: widgetPositionsPayload() };
});

// Issue #43: the overlay layout block (name-tag offset/scale + list
// widget sizes) edited in the control window's Overlay Layout editor.
// overlay-layout:get returns the block; overlay-layout:set applies a
// partial patch; overlay-layout:reset restores the defaults and also
// clears the list widget positions the editor manages (Reset layout).
// Every write persists through the settings store and pushes to the
// overlay through the same hud:widget-settings path as the widget
// settings, so changes apply immediately.
ipcMain.handle("overlay-layout:get", () => overlayLayout.normalizeOverlayLayout(overlayLayoutBook));

// Issue #43: the arranged positions book alone, for the Overlay Layout
// editor (the same shape hud:widget-move returns and the overlay applies).
ipcMain.handle("widget-positions:get", () => widgetPositionsPayload());

ipcMain.handle("overlay-layout:set", (_event, patchIn) => {
  const patch = patchIn && typeof patchIn === "object" ? patchIn : {};
  const next = overlayLayout.applyPatch(overlayLayoutBook, patch);
  overlayLayoutBook = next;
  if (settingsStore) {
    try { settingsStore.patchOverlayLayout(patch); } catch { /* live change still applies */ }
  }
  pushWidgetSettingsToOverlay();
  return overlayLayout.normalizeOverlayLayout(overlayLayoutBook);
});

ipcMain.handle("overlay-layout:reset", () => {
  overlayLayoutBook = overlayLayout.defaults();
  // Reset layout also clears the list widget positions the editor
  // manages ("list:<id>" / "list:combined" entries).
  const cleared = { ...widgetPositionBook };
  for (const key of Object.keys(cleared)) {
    if (key === "list:combined" || key.indexOf("list:") === 0) delete cleared[key];
  }
  widgetPositionBook = cleared;
  if (settingsStore) {
    try {
      settingsStore.resetOverlayLayout();
      settingsStore.patch({ [widgetPositions.POSITIONS_KEY]: {} });
    } catch { /* live reset still applies */ }
  }
  pushWidgetSettingsToOverlay();
  return overlayLayout.normalizeOverlayLayout(overlayLayoutBook);
});

// HUD-3: the field picker catalog (the fields the public citizen lookup
// really returns). Static, but served through IPC so the control window
// never hard-codes the list.
ipcMain.handle("widget-field-catalog", () => ({
  fields: contactsSettings.FIELD_FIELDS.map((f) => ({
    id: f.id, label: f.label, group: f.group, type: f.type, auth: Boolean(f.auth), legacy: Boolean(f.legacy),
  })),
  anchors: contactsSettings.ANCHORS.slice(),
  groupLabels: { ...contactsSettings.GROUP_LABELS },
  catalog: fieldCatalog.allEntries().map((e) => ({
    key: e.key, label: e.label, group: e.group, type: e.type, source: e.source, auth: Boolean(e.auth),
  })),
  aliases: Object.fromEntries(
    Object.entries(fieldCatalog.ALIASES).map(([id, keys]) => [id, Array.isArray(keys) ? keys.slice() : [keys]]),
  ),
}));

// --- HUD-8: filtered contact lists (ticket 1419) ---
//
// The control window edits the saved lists through this surface; the rows
// are built in the main process from the contacts book and pushed to the
// overlay over hud:contact-lists. The renderer never does network.
// Keep these four handlers registered: the settings preload invokes
// contact-lists:get / :book / :catalog / :set for the list editor.

ipcMain.handle("contact-lists:get", () => contactListsPayload());

// The full saved book (every list, shown or not, with its filter rules and
// cross-view rule) for the control-window editor. The overlay payload
// (contact-lists:get) is the display shape; this is the editing shape.
ipcMain.handle("contact-lists:book", () => ({
  lists: listsBook.lists.map((v) => ({ ...v, fields: v.fields.slice() })),
  selected: listsBook.selected,
  overlayLayout: listsBook.overlayLayout || "per-list",
  defaultFallOffMinutes: Number(listsBook.defaultFallOffMinutes) || contactLists.DEFAULT_FALL_OFF_MINUTES,
}));

// Catalog for the rule editor: the row fields + their operators and the
// default values (the same labels the Overlay's contact views use).
ipcMain.handle("contact-lists:catalog", () => ({
  props: Object.keys(contactLists.PROPS).map((f) => ({
    f,
    label: contactLists.PROPS[f][0],
    kind: contactLists.PROPS[f][1],
    ops: Object.keys(contactLists.testOps(f)).map((op) => ({ op, label: contactLists.testOps(f)[op] })),
  })),
  fallOffSteps: contactLists.FALL_OFF_STEPS_MINUTES.slice(),
  overlayLayouts: contactLists.OVERLAY_LIST_LAYOUTS.slice(),
  // v0.1.6 (issue #28 part 2): the rule-editor field menu - every catalog
  // key with its group, group label, operator family kind and type-derived
  // operators (including has a value / is unknown). Same shape the rule
  // editor groups the field menu by catalog group.
  fields: contactLists.filterFieldCatalog(),
  // v0.1.6 (issue #25): the canonical field catalog for the row-field and
  // filter pickers (same payload as widget-field-catalog's catalog field).
  catalog: fieldCatalog.allEntries().map((e) => ({
    key: e.key, label: e.label, group: e.group, type: e.type, auth: e.auth,
  })),
  // (issue #40): the fields key is declared exactly once, above. A second
  // identical fields: entry used to sit here and silently override the
  // first; the dedupe guard in scripts/test_hud40_dedupe_catalog_fields.js
  // fails if a duplicate key ever returns.
}));

// Replace the whole book (one list at a time is the caller's job; the
// normalizer rejects an invalid set as a unit). Persists, rebuilds the
// rows and pushes the payload.
ipcMain.handle("contact-lists:set", async (_event, bookIn) => {
  const book = contactLists.normalizeContactLists(bookIn);
  listsBook = book;
  if (settingsStore) {
    try { settingsStore.saveLists(book); } catch { /* live change still applies */ }
  }
  await refreshContactLists();
  return contactListsPayload();
});

// v0.1.6 (issue #27): the overlay changes one list's expanded table state
// (expand/collapse, column sort) in interact mode. Only those view keys are
// accepted; the rest of the saved list is kept as is. Persists and pushes.
const TABLE_VIEW_KEYS = ["expanded", "tableSort", "tableDir"];
ipcMain.handle("contact-lists:table-view", (_event, changeIn) => {
  const c = changeIn && typeof changeIn === "object" ? changeIn : {};
  const id = typeof c.id === "string" ? c.id : "";
  const idx = listsBook.lists.findIndex((v) => v && v.id === id);
  if (idx === -1) return { ok: false };
  const patch = {};
  for (const k of TABLE_VIEW_KEYS) if (Object.hasOwn(c, k)) patch[k] = c[k];
  const next = { ...listsBook, lists: listsBook.lists.map((v, i) => (i === idx ? { ...v, ...patch } : v)) };
  listsBook = contactLists.normalizeContactLists(next);
  if (settingsStore) {
    try { settingsStore.saveLists(listsBook); } catch { /* live change still applies */ }
  }
  pushContactListsToOverlay();
  return { ok: true };
});

// Rebuild the row book from the contacts book and push (manual refresh +
// after a contacts change).
ipcMain.handle("contact-lists:refresh", async () => refreshContactLists());

// Push the current payload without rebuilding (the overlay reload path).
ipcMain.handle("contact-lists:payload", () => contactListsPayload());

// Issue #45: the grouped-lists options (two booleans, both default on).
// The control window's Filter Lists tab edits them; a change is persisted
// and pushed to the overlay immediately (no restart needed). Only real
// booleans are accepted; anything else normalizes to the enabled default.
function groupedListsOptionsOf(o) {
  const s = o && typeof o === "object" ? o : {};
  return {
    collapsedGroupNewPlayerPeek: s.collapsedGroupNewPlayerPeek === false ? false : true,
    collapsedGroupFlashNewPlayer: s.collapsedGroupFlashNewPlayer === false ? false : true,
  };
}
ipcMain.handle("grouped-lists:options-get", () => {
  const raw = (settingsStore && typeof settingsStore.loadGroupedLists === "function")
    ? settingsStore.loadGroupedLists()
    : null;
  return groupedListsOptionsOf(raw);
});
ipcMain.handle("grouped-lists:options-set", (_event, optsIn) => {
  const next = groupedListsOptionsOf(optsIn);
  if (settingsStore && typeof settingsStore.saveGroupedLists === "function") {
    try { settingsStore.saveGroupedLists(next); } catch { /* live change still applies */ }
  }
  pushContactListsToOverlay();
  return next;
});

// --- HUD-5: optional sign-in (ticket 1416) ---
//
// One account at a time: signed out / NAVCOM-ID session / SENTRY-API key.
// The credential (session token or API key) lives in the main process only,
// encrypted with the operating system's secure storage (safeStorage) when
// available; without it the session is memory-only and nothing secret is
// written to disk. Renderer payloads never carry the credential - only
// { method, signedIn, handle }.

const ACCOUNT_API_BASE = navcomSignin.API_BASE_ALLOWLIST[0];
let authSessionCtl = null;
let activeSignIn = null; // { kind, cancel() } while a sign-in flow runs

function authAccountPayload() {
  return authSessionCtl ? authSessionCtl.account() : { method: authSession.METHOD_NONE, signedIn: false, handle: "" };
}

function broadcastAccount() {
  const payload = authAccountPayload();
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.webContents.send("hud:account", payload);
  }
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send("hud:account", payload);
    overlayWindow.webContents.send("hud:lookup-account", payload);
  }
}

// While a NAVCOM-ID device-code sign-in runs, the control window shows the
// user code and the verification address (like SENTRY Overlay does). Only
// those two display values are sent - never the poll token, the pickup or
// the session token. An empty payload clears the row when the flow ends,
// is cancelled or fails.
function broadcastDeviceSignIn(info) {
  const payload = info && typeof info === "object" ? info : {};
  const out = {
    userCode: typeof payload.userCode === "string" ? payload.userCode : "",
    verificationDisplay: typeof payload.verificationDisplay === "string" ? payload.verificationDisplay : "",
  };
  // HUD-41: an optional progress/note line ("requesting code…", busy
  // server, browser-launch failure). Still display values only - the
  // secret flow values never travel.
  if (typeof payload.status === "string" && payload.status) out.status = payload.status;
  if (controlWindow && !controlWindow.isDestroyed()) {
    controlWindow.webContents.send("hud:device-signin", out);
  }
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send("hud:device-signin", out);
  }
}

// Persist the current account book (method/handle + safeStorage ciphertext
// only). The plain credential is never written.
function persistAccount() {
  if (!settingsStore || !authSessionCtl) return;
  try {
    settingsStore.saveAuth(authSessionCtl.persist());
  } catch { /* a failed write never blocks the live state */ }
}

// Restore the account at startup: decrypt the stored ciphertext with
// safeStorage (memory-only when unavailable or garbage -> signed out).
function restoreAccount() {
  const deps = { safeStorage: safeStorage && typeof safeStorage.isEncryptionAvailable === "function" ? safeStorage : null };
  authSessionCtl = authSession.createAuthSession(deps);
  let book = null;
  if (settingsStore) {
    try { book = settingsStore.loadAuth(); } catch { book = null; }
  }
  authSessionCtl.restore(book);
  if (!authSessionCtl.isSignedIn() && book && typeof book === "object") {
    // A stored book that could not be decrypted (or had no secure storage)
    // is stale: clear it so the file never keeps an unusable entry.
    try { settingsStore.clearAuth(); } catch { /* ignore */ }
  }
  return authAccountPayload();
}

// Open the NAVCOM verification address in the system browser (the same
// handoff rule SENTRY Overlay uses: the API is never loaded in-window).
// HUD-41: inside a Linux AppImage the AppImage environment (APPDIR,
// APPIMAGE, ARGV0, OWD, the /tmp/.mount_... LD_LIBRARY_PATH) breaks
// xdg-open and the host browser, so there the launch goes through
// xdg-open and then gio with a sanitized environment and falls back to
// Electron's opener. Resolves { ok, via } and calls onResult when given;
// a failed launch never kills the sign-in flow.
function spawnBrowser(cmd, args, opts) {
  return spawn(cmd, args, opts);
}

function openVerification(url, onResult) {
  const safe = navcomSignin.safeVerificationUrl(url);
  const report = (result) => {
    if (typeof onResult === "function") {
      try { onResult(result); } catch { /* the note is best effort */ }
    }
    return result;
  };
  if (!safe) return Promise.resolve(report({ ok: false, via: "" }));
  const p = (typeof process !== "undefined" && process) || {};
  const ctx = {
    platform: typeof p.platform === "string" ? p.platform : "",
    env: p.env && typeof p.env === "object" ? p.env : null,
    spawnBrowser,
    shellOpenExternal: (u) => shell.openExternal(u),
  };
  return Promise.resolve(navcomSignin.launchBrowserUrl(safe, ctx)).then((result) => {
    const r = result && typeof result === "object" ? result : { ok: false, via: "" };
    return report({ ok: Boolean(r.ok), via: typeof r.via === "string" ? r.via : "" });
  });
}

// The verification URL of the running sign-in flow (the "Open browser"
// button); "" when no sign-in is running.
function currentVerificationUrl() {
  return activeSignIn && typeof activeSignIn.verificationUrl === "string" ? activeSignIn.verificationUrl : "";
}

// The NAVCOM-ID device-code flow: start (with quiet retries), show the
// code + verification address, open the browser, poll until approved,
// redeem the one-time pickup for the session token. Never logs a secret.
function startNavcomSignIn() {
  if (activeSignIn) return Promise.resolve({ ok: false, error: "sign-in already running", account: authAccountPayload() });
  return new Promise((resolve) => {
    let settled = false;
    let poller = null;
    let cancelled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      try { if (poller) poller.stop(); } catch { /* already stopped */ }
      poller = null;
      activeSignIn = null;
      broadcastDeviceSignIn(null); // the code + address disappear with the flow
      resolve(payload);
    };
    activeSignIn = {
      kind: "navcom",
      cancel: () => {
        cancelled = true;
        try { if (poller) poller.stop(); } catch { /* already stopped */ }
        finish({ ok: false, cancelled: true, account: authAccountPayload() });
      },
    };
    broadcastAccount();
    // Issue #51: capture the account partition the session is leaving (or
    // null when signed out) BEFORE the sign-in mutates the state, so the
    // previous account's private intel entries are the ones dropped.
    // typeof-guarded: the unit-test vm slice of this block does not load
    // the cache helpers.
    const prevPartition = typeof intelAccountPartition === "function" ? intelAccountPartition() : null;
    (async () => {
      let started = await navcomSignin.startDeviceLoginWithRetry(ACCOUNT_API_BASE, fetch, {
        stopped: () => cancelled,
        onProgress: (progress) => {
          if (cancelled || settled) return;
          broadcastDeviceSignIn({ status: navcomSignin.deviceStartProgressText(progress) });
        },
      });
      if (cancelled || !started || started.error) {
        const err = started && started.error ? started.error : "unavailable";
        finish({ ok: false, error: err === "cancelled" ? "cancelled" : navcomSignin.deviceStatusText(err), account: authAccountPayload() });
        return;
      }
      activeSignIn.verificationUrl = started.verificationUriComplete || started.verificationUri;
      broadcastDeviceSignIn({
        userCode: started.userCode,
        verificationDisplay: started.verificationDisplay,
      });
      openVerification(activeSignIn.verificationUrl, (result) => {
        if (cancelled || settled) return;
        if (!result || !result.ok) {
          // The browser launch failed: the sign-in stays active and the
          // Account tab gets an actionable note (the Copy code and Open
          // browser buttons sit right next to the code row).
          broadcastDeviceSignIn({
            userCode: started.userCode,
            verificationDisplay: started.verificationDisplay,
            status: "The browser did not open. Use the Copy code and Open browser buttons, or open " + activeSignIn.verificationUrl + " in your browser.",
          });
        }
      });
      const mine = navcomSignin.createDevicePoller({
        apiBase: ACCOUNT_API_BASE,
        poll: started.poll,
        interval: started.interval,
        expiresIn: started.expiresIn,
        fetchImpl: fetch,
      });
      poller = mine;
      const result = await mine.start();
      if (cancelled || settled || poller !== mine) return;
      if (result.state !== "ok") {
        finish({ ok: false, error: navcomSignin.deviceStatusText(result.state), account: authAccountPayload() });
        return;
      }
      const redeemed = await navcomSignin.redeemPickup(ACCOUNT_API_BASE, result.pickup, { fetchImpl: fetch });
      if (cancelled || settled) return;
      if (!redeemed.ok) {
        finish({ ok: false, error: "Sign-in could not be completed. Try again.", account: authAccountPayload() });
        return;
      }
      const res = authSessionCtl.signInNavcom(redeemed.token, redeemed.handle);
      persistAccount();
      broadcastAccount();
      // Issue #51: a sign-in (or a switch from another account) changes the
      // private partition: drop the previous partition's intel entries.
      // typeof-guarded so unit-test vm slices of this block run without
      // the cache helpers wired.
      if (res.ok && typeof onAuthChanged === "function") onAuthChanged(prevPartition);
      finish({ ok: res.ok, error: res.ok ? "" : "missing token", account: authAccountPayload() });
    })().catch(() => {
      if (!settled) finish({ ok: false, error: "Sign-in could not be completed. Try again.", account: authAccountPayload() });
    });
  });
}

// The SENTRY-API key path: check the key once against /api/v1/auth/me;
// a 200 confirms it and the key becomes the active credential.
function startApiKeySignIn(key) {
  if (activeSignIn) return Promise.resolve({ ok: false, error: "sign-in already running", account: authAccountPayload() });
  if (!authSession.isApiKeyShape(key)) {
    return Promise.resolve({ ok: false, error: "invalid key format", account: authAccountPayload() });
  }
  // Issue #51: capture the partition being left before the key replaces it.
  const prevPartition = typeof intelAccountPartition === "function" ? intelAccountPartition() : null;
  activeSignIn = { kind: "api-key", cancel: () => {} };
  return navcomSignin.checkApiKey(ACCOUNT_API_BASE, key, { fetchImpl: fetch })
    .then((result) => {
      activeSignIn = null;
      if (!result.ok) {
        return { ok: false, error: result.error === "unavailable" ? "Key check unavailable. Try again." : "That key was not accepted.", account: authAccountPayload() };
      }
      const res = authSessionCtl.signInApiKey(key);
      if (res.ok && result.handle) authSessionCtl.setHandle(result.handle);
      persistAccount();
      broadcastAccount();
      // Issue #51: same rule as the NAVCOM path - a key change switches the
      // private partition; the previous one's intel entries are dropped.
      // typeof-guarded for the unit-test vm slice of this block.
      if (res.ok && typeof onAuthChanged === "function") onAuthChanged(prevPartition);
      return { ok: res.ok, error: res.ok ? "" : (res.error || "key rejected"), account: authAccountPayload() };
    })
    .catch(() => {
      activeSignIn = null;
      return { ok: false, error: "Key check unavailable. Try again.", account: authAccountPayload() };
    });
}

ipcMain.handle("account:status", () => authAccountPayload());

ipcMain.handle("account:signin-navcom", () => startNavcomSignIn());

ipcMain.handle("account:signin-api-key", (_event, key) => startApiKeySignIn(key));

ipcMain.handle("account:cancel-signin", () => {
  if (activeSignIn && typeof activeSignIn.cancel === "function") activeSignIn.cancel();
  return { ok: true, account: authAccountPayload() };
});

ipcMain.handle("account:signout", () => {
  if (activeSignIn && typeof activeSignIn.cancel === "function") {
    try { activeSignIn.cancel(); } catch { /* never block the sign-out */ }
  }
  // Issue #51: remember the previous account partition so its private intel
  // cache entries are dropped from memory and disk (public records stay).
  const prevPartition = intelAccountPartition();
  if (authSessionCtl) authSessionCtl.signOut();
  persistAccount();
  broadcastAccount();
  onAuthChanged(prevPartition);
  // Issue #74 review fix: the previous account's report must never stay
  // visible in the reused report window.
  clearReportExisting();
  pushReportReset();
  pendingReportTarget = null;
  return { ok: true, account: authAccountPayload() };
});

// HUD-41: the "Open browser" button re-launches the verification address
// of the running sign-in through the same sanitized launch path.
ipcMain.handle("account:open-verification", () => {
  const url = currentVerificationUrl();
  if (!url) return Promise.resolve({ ok: false, via: "", error: "No sign-in is running." });
  return openVerification(url).then((result) => ({
    ok: Boolean(result && result.ok),
    via: result && typeof result.via === "string" ? result.via : "",
    error: result && result.ok ? "" : "The browser did not open.",
  }));
});

// HUD-41: the "Copy code" button copies the user code to the clipboard.
// Only display text travels (the same rule as the rest of the account
// payloads); the credential never does.
ipcMain.handle("account:copy-text", (_event, text) => {
  const t = String(text == null ? "" : text).trim();
  if (!t) return { ok: false };
  try {
    clipboard.writeText(t);
  } catch {
    return { ok: false };
  }
  return { ok: true };
});

// --- HUD-6: public reputation reports (ticket 1417; tags-only per issue #74) ---
//
// In interact mode a contact's name tag / contacts widget offers "Add
// reputation report": conduct tags and playstyle tags from the contract's
// catalog. There is no manual rep value any more (issue #74): SENTRY
// calculates the score from the conduct tags, so a report must carry at
// least one tag and the request body never carries a score. Submitting
// needs a NAVCOM-ID session (the draft contract refuses API keys with
// 403); a signed-out player is prompted to sign in. The report window is a
// lookup/report window in the step-4 sense: registered in auxiliaryWindows,
// invisible outside interact mode. When the public_reputation flag is off
// (every reputation route answers 404) the report actions are disabled with
// a short message - basic public citizen lookups never depend on this.
//
// Issue #74 (legacy reports): when the signed-in viewer already has an
// entry on the target, the main process looks it up and pushes it to the
// report window (entryId + anonymous + tag ids only - a stored score is
// never read out or forwarded). The window then offers withdraw and
// named/anonymous switch through the entry route, both without adding a
// tag, so a legacy report with no tags can be cleaned up.

let reputationClient = null;
let reportWindow = null;

function reputationReportsClient() {
  if (!reputationClient) {
    reputationClient = reputationReportsModule.createReputationReports({
      version: pkg.version,
      // Issue #46 part 2: successful public reputation views ride the
      // shared 1-hour record cache (public partition).
      cache: recordCache(),
      fetch: (url, init) => fetch(url, init),
    });
  }
  return reputationClient;
}

// --- v0.1.6 foundation (issue #25): avatar cache + intel client ----------------
//
// Singletons. The avatar cache fetches profile.avatar_url images in the
// main process only (https, robertsspaceindustries.com, <=256 KB,
// png/jpeg/webp) and hands renderers data: URIs, so the overlay CSP stays
// img-src 'self' data:. The intel client only requests when an account is
// signed in AND a selected field needs private intel; the credential is
// read from the auth session in the main process and never leaves it.
let avatarCacheClient = null;
let intelClient = null;

function avatarCacheClientInstance() {
  if (!avatarCacheClient) {
    avatarCacheClient = avatarCacheModule.createAvatarCache({
      fetchImage: async (url) => {
        const res = await fetch(url);
        const headers = res.headers;
        const buf = Buffer.from(await res.arrayBuffer());
        return { status: res.status, headers: { get: (n) => headers.get(n) }, body: buf };
      },
    });
  }
  return avatarCacheClient;
}

function intelClientInstance() {
  if (!intelClient) {
    intelClient = intelClientModule.createIntelClient({
      version: pkg.version,
      fetch: (url, init) => fetch(url, init),
    });
  }
  return intelClient;
}

// The signed-in credential for main-process API calls ONLY (same rule as
// the reputation submit path). Empty when signed out: the intel client
// then makes zero requests and private fields stay unknown.
function currentApiCredential() {
  try {
    return authSessionCtl ? String(authSessionCtl.credential() || "") : "";
  } catch {
    return "";
  }
}

// The report window: a small auxiliary window (step-4 rule: visible only
// in interact mode). Created on first use; hidden (not destroyed) when the
// user closes it, so a reopen keeps the same window.
function createReportWindow() {
  if (reportWindow && !reportWindow.isDestroyed()) return reportWindow;
  reportWindow = new BrowserWindow({
    width: 420,
    height: 560,
    title: "SENTRY-HUD Reputation report",
    backgroundColor: "#0b1420",
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, "..", "preload", "report-preload.js"),
    },
  });
  reportWindow.setMenuBarVisibility(false);
  reportWindow.loadFile(rendererPath("report.html"));
  reportWindow.webContents.once("did-finish-load", () => {
    if (auxiliaryWindowVisibility(hudMode)) reportWindow.show();
    pushReportCatalog();
    pushReportAccount();
    refreshReportExisting();
  });
  reportWindow.on("closed", () => { reportWindow = null; });
  // Register as an auxiliary window: the step-4 visibility rule hides it
  // outside interact mode automatically.
  auxiliaryWindows.set("report", reportWindow);
  return reportWindow;
}

function pushReportCatalog() {
  if (!reportWindow || reportWindow.isDestroyed()) return;
  reputationReportsClient().catalog().then((res) => {
    if (!reportWindow || reportWindow.isDestroyed()) return;
    reportWindow.webContents.send("hud:report-catalog", {
      tags: res.tags,
      available: reputationReportsClient().isAvailable(),
      reason: reputationReportsClient().unavailableReason(),
    });
  }, () => { /* a catalog failure never blocks the window */ });
}

function pushReportAccount() {
  if (!reportWindow || reportWindow.isDestroyed()) return;
  reportWindow.webContents.send("hud:report-account", authAccountPayload());
}

// Issue #74: the signed-in viewer's own entry on the pending target, if
// any. The HUD asks the API which entry the viewer already made (the
// target's public view with the session; the client's entries/mine
// fallback) and pushes only what the report window may act on: entryId,
// anonymous and the tag ids. A stored score on a legacy entry is
// deliberately NOT read out and NOT forwarded.
//
// Review fixes (Dec 2026): the lookup records the token and target it
// was made for and is discarded when either changed while the request
// was in flight (sign-out, account switch, a different target); the
// successful entry is remembered in reportExisting so the manage
// handlers can act on it without trusting a renderer-supplied id.
async function refreshReportExisting() {
  if (!reportWindow || reportWindow.isDestroyed()) return;
  if (!pendingReportTarget) return;
  const cred = authSessionCtl ? String(authSessionCtl.credential() || "") : "";
  const method = authSessionCtl ? authSessionCtl.account().method : authSession.METHOD_NONE;
  if (!cred || method !== authSession.METHOD_NAVCOM) return;
  // Stale-lookup guard: remember the exact account and target this lookup
  // belongs to; a changed account, session or target discards the answer.
  const lookupToken = cred;
  const lookupType = pendingReportTarget.type;
  const lookupId = pendingReportTarget.id;
  const lookupAccount = reportAccountFingerprint();
  try {
    const res = await reputationReportsClient().myEntry({
      token: lookupToken,
      targetType: lookupType,
      targetId: lookupId,
    });
    if (!reportWindow || reportWindow.isDestroyed()) return;
    const curCred = authSessionCtl ? String(authSessionCtl.credential() || "") : "";
    const curMethod = authSessionCtl ? authSessionCtl.account().method : authSession.METHOD_NONE;
    if (!pendingReportTarget
      || pendingReportTarget.type !== lookupType
      || pendingReportTarget.id !== lookupId
      || !curCred
      || curMethod !== authSession.METHOD_NAVCOM
      || curCred !== lookupToken
      || reportAccountFingerprint() !== lookupAccount) {
      // The target or the signed-in account changed while the request was
      // in flight: this answer is stale and never reaches the window.
      return;
    }
    if (!res || !res.ok || !res.entry) return;
    reportExisting = {
      entryId: res.entry.entryId || "",
      type: lookupType,
      id: lookupId,
      token: lookupToken,
      account: lookupAccount,
    };
    reportWindow.webContents.send("hud:report-existing", {
      entryId: res.entry.entryId || "",
      anonymous: res.entry.anonymous === true,
      tags: Array.isArray(res.entry.tagIds) ? res.entry.tagIds : [],
    });
  } catch {
    // A lookup failure never blocks the report window: the author simply
    // gets no management section this time.
  }
}

// The report target carried by the overlay's pending request: { type, id,
// display }. Set by rep:open-report, cleared after a submit or cancel.
let pendingReportTarget = null;

// Issue #74 (review fix): the viewer's own existing entry on the pending
// target, as loaded by the main process itself: { entryId, type, id,
// token }. The manage handlers act on THIS record only; a renderer that
// never received a pushed hud:report-existing cannot manage anything.
let reportExisting = null;

function clearReportExisting() {
  reportExisting = null;
}

// Issue #74 review round 3: the identity fingerprint of the CURRENTLY
// signed-in account, from the renderer-safe account payload only (method
// + display handle; never a token or key). An existing report is managed
// by the account that loaded it, so a loaded record carries this
// fingerprint and the manage handlers re-check it before any API call:
// a direct switch between two NAVCOM-ID accounts (whose credentials can
// coincidentally match) or a switch to an API key is caught here even
// when the credential alone would not change.
function reportAccountFingerprint() {
  const acc = authAccountPayload();
  const a = acc && typeof acc === "object" ? acc : {};
  return `${String(a.method == null ? "" : a.method)}/${String(a.handle == null ? "" : a.handle).toLowerCase()}`;
}

// Issue #74 review fix: the report window is REUSED across targets and
// account changes, so the renderer must be told when the previous
// existing-report state no longer applies. hud:report-reset clears the
// management section and any tags prefilled from the previous report,
// so a submit can never carry the previous target's tags. Called on
// every reopen (including the same target) and on every account change.
function pushReportReset() {
  if (!reportWindow || reportWindow.isDestroyed()) return;
  reportWindow.webContents.send("hud:report-reset", {});
}

// Open the report window for one target { type, id, display }. Shared by
// the overlay's rep:open-report IPC and the HUD-7 lookup window's
// lookup:report action (HUD-7, ticket 1418). Returns { ok, target|error }.
function repOpenReportHandler(_event, targetIn) {
  const t = targetIn && typeof targetIn === "object" ? targetIn : {};
  const type = t.type === "org" ? "org" : t.type === "citizen" ? "citizen" : "";
  const id = String(t.id == null ? "" : t.id).trim();
  if (!type || !id) return { ok: false, error: "invalid target" };
  // Review fix: reopening for another target clears the previous
  // existing-report state - the old entry belongs to the old target -
  // and the reused window is told to reset its form and management
  // section (hud:report-reset), so nothing from the previous report is
  // shown or submitted for the new one. The reset is pushed even when
  // the target is the same: a previous submit's prefilled tags must not
  // linger as an accidental resend.
  clearReportExisting();
  pendingReportTarget = {
    type,
    id,
    display: String(t.display == null ? "" : t.display).slice(0, 48),
  };
  pushReportReset();
  const win = createReportWindow();
  // Only show when interact mode is active (the step-4 rule); syncAuxiliary
  // Windows shows it again when interact mode is entered.
  if (auxiliaryWindowVisibility(hudMode)) win.show();
  pushReportCatalog();
  pushReportAccount();
  refreshReportExisting();
  return { ok: true, target: pendingReportTarget };
}

ipcMain.handle("rep:open-report", (_event, targetIn) => repOpenReportHandler(_event, targetIn));

ipcMain.handle("rep:submit", async (_event, formIn) => {
  const f = formIn && typeof formIn === "object" ? formIn : {};
  if (!pendingReportTarget) {
    return { ok: false, error: "no report target", account: authAccountPayload() };
  }
  // Submission needs a NAVCOM-ID session (the draft contract refuses API
  // keys). A signed-out player is prompted to sign in; an API-key account
  // gets the contract's refusal message back from the client.
  const cred = authSessionCtl ? authSessionCtl.credential() : "";
  const method = authSessionCtl ? authSessionCtl.account().method : authSession.METHOD_NONE;
  if (!cred || method !== authSession.METHOD_NAVCOM) {
    // Issue #74 review fix: the signed-in account is not the one that
    // loaded the remembered entry (sign-out or account switch while the
    // window was open). Refuse AND push the reset so the previous
    // account's management state never stays visible.
    clearReportExisting();
    pushReportReset();
    return {
      ok: false,
      error: "sign-in",
      message: "Sign in with NAVCOM-ID to submit a reputation report.",
      account: authAccountPayload(),
    };
  }
  // Issue #74 review round 3: a remembered existing-report state that
  // belongs to a DIFFERENT account (a direct switch between NAVCOM-ID
  // accounts, or a switch to an API key and back) is refused before any
  // API call, and the window is reset so the previous account's prefilled
  // tags can never ride into this account's submit.
  if (reportExisting && reportExisting.account !== reportAccountFingerprint()) {
    clearReportExisting();
    pushReportReset();
    return {
      ok: false,
      error: "invalid",
      message: "This report belongs to a different signed-in account. The form was reset; select the tags for this report.",
      account: authAccountPayload(),
    };
  }
  const res = await reputationReportsClient().submit({
    token: cred,
    targetType: pendingReportTarget.type,
    targetId: pendingReportTarget.id,
    tagIds: Array.isArray(f.tagIds) ? f.tagIds : [],
    anonymous: f.anonymous === true,
  });
  if (reportWindow && !reportWindow.isDestroyed()) {
    reportWindow.webContents.send("hud:report-result", { ok: res.ok, state: res.state, message: res.message || "" });
  }
  if (res.ok) {
    // Issue #46 part 5: drop the target's cached public reputation view so
    // the new report is fetched instead of served from the record cache.
    try {
      reputationReportsClient().invalidateTarget(pendingReportTarget.type, pendingReportTarget.id);
    } catch { /* an invalidation failure never blocks the result */ }
    pendingReportTarget = null;
    clearReportExisting();
  }
  return { ok: res.ok, error: res.ok ? "" : res.state, message: res.message || "", account: authAccountPayload() };
});

ipcMain.handle("rep:cancel", () => {
  pendingReportTarget = null;
  clearReportExisting();
  if (reportWindow && !reportWindow.isDestroyed()) reportWindow.hide();
  return { ok: true };
});

// Issue #74: manage the viewer's OWN existing entry on the pending target:
// rep:withdraw-entry (DELETE) and rep:set-anonymous (PUT { anonymous }).
// Both act without adding a tag, so a legacy report with no tags can be
// withdrawn or switched. The credential stays in the main process; the
// renderer never sees it, and no stored score is read or forwarded.
// Review fix (Dec 2026): only the entry id the main process itself loaded
// and pushed (reportExisting) is accepted - a renderer-supplied id is not
// trusted. A successful withdrawal answers 204, handled by the client.
async function repManageEntry(verb, fIn) {
  const f = fIn && typeof fIn === "object" ? fIn : {};
  if (!pendingReportTarget) {
    return { ok: false, error: "no report target", account: authAccountPayload() };
  }
  const cred = authSessionCtl ? authSessionCtl.credential() : "";
  const method = authSessionCtl ? authSessionCtl.account().method : authSession.METHOD_NONE;
  if (!cred || method !== authSession.METHOD_NAVCOM) {
    // Issue #74 review fix: same rule as rep:submit - the account that
    // loaded the remembered entry is gone; refuse and reset the window.
    clearReportExisting();
    pushReportReset();
    return {
      ok: false,
      error: "sign-in",
      message: "Sign in with NAVCOM-ID to manage your report.",
      account: authAccountPayload(),
    };
  }
  // Review fix: the entry id must be the one the main process itself
  // loaded and pushed over hud:report-existing. Any other id (including a
  // guessed one) is refused; the remembered entry is also checked
  // against the pending target, the current session AND the account that
  // loaded it (review round 3: a prefilled or loaded state belonging to a
  // DIFFERENT account is rejected before any API call - a direct switch
  // between NAVCOM-ID accounts or to an API key, even when the credential
  // alone would not change).
  const entryId = String(f.entryId == null ? "" : f.entryId).trim();
  if (!entryId || !reportExisting
    || reportExisting.entryId !== entryId
    || reportExisting.type !== pendingReportTarget.type
    || reportExisting.id !== pendingReportTarget.id
    || reportExisting.token !== cred
    || reportExisting.account !== reportAccountFingerprint()) {
    return { ok: false, error: "invalid", message: "This report cannot be managed.", account: authAccountPayload() };
  }
  const opts = {
    token: cred,
    targetType: pendingReportTarget.type,
    targetId: pendingReportTarget.id,
    entryId,
  };
  const res = verb === "withdraw"
    ? await reputationReportsClient().withdrawEntry(opts)
    : await reputationReportsClient().setEntryAnonymous({ ...opts, anonymous: f.anonymous === true });
  if (reportWindow && !reportWindow.isDestroyed()) {
    reportWindow.webContents.send("hud:report-result", { ok: res.ok, state: res.state, message: res.message || "" });
  }
  if (res.ok) {
    // Keep the cached public view honest after a withdrawal or switch, and
    // a withdrawn report no longer exists to manage.
    try {
      reputationReportsClient().invalidateTarget(pendingReportTarget.type, pendingReportTarget.id);
    } catch { /* an invalidation failure never blocks the result */ }
    if (verb === "withdraw") {
      pendingReportTarget = null;
      clearReportExisting();
    } else {
      refreshReportExisting();
    }
  }
  return { ok: res.ok, error: res.ok ? "" : res.state, message: res.message || "", account: authAccountPayload() };
}

ipcMain.handle("rep:withdraw-entry", (_event, fIn) => repManageEntry("withdraw", fIn));
ipcMain.handle("rep:set-anonymous", (_event, fIn) => repManageEntry("anonymous", fIn));

// --- HUD-7: citizen and org lookup windows in interact mode (ticket 1418) ---
//
// In interact mode the player can look up citizens and orgs on SENTRY-API
// on the fly: a search (the documented public GET /api/v1/search route)
// or a direct citizen/org answer (GET /api/v1/citizens/{handle} and
// GET /api/v1/orgs/{sid}, the documented public lookups). Everything is
// public: a signed-in player sees no extra data (the signed-in extras the
// Overlay shows come from signed-in-only routes this window never calls).
// The lookup window is a step-4 auxiliary window: registered in
// auxiliaryWindows, invisible outside interact mode, hidden immediately
// when interact mode ends (syncAuxiliaryWindows drives it). From a citizen
// answer the window offers "Add to contacts" (a local save, no server
// write) and, for signed-in players, the step-6 reputation report.

let lookupWindow = null;
// Issue #22: remember whether the lookup window was open when the user left
// interact mode, so re-entering interact mode restores it (unless the user
// explicitly clicked Close). The lookup window is a step-4 auxiliary window:
// hidden immediately when interact mode ends.
let lookupOpenInInteract = false;
// The floating lookup window size (issue #22): fits inside the overlay.
const LOOKUP_WINDOW_WIDTH = 460;
const LOOKUP_WINDOW_HEIGHT = 620;
let orgLookupClient = null;
let publicSearchClient = null;
const lookupModel = require("../renderer/lookup-model.js");

function orgLookupClientInstance() {
  if (!orgLookupClient) {
    orgLookupClient = orgLookupModule.createOrgLookup({
      version: pkg.version,
      // Issue #46 part 2: successful org records ride the shared 1-hour
      // record cache (public partition).
      cache: recordCache(),
      fetch: (url, init) => fetch(url, init),
    });
  }
  return orgLookupClient;
}

function publicSearchClientInstance() {
  if (!publicSearchClient) {
    publicSearchClient = publicSearchModule.createPublicSearch({
      version: pkg.version,
      // Issue #46 part 2 (#61): successful search results ride the shared
      // 1-hour record cache (persisted under userData, public partition);
      // errors stay in memory and are never persisted.
      cache: recordCache(),
      fetch: (url, init) => fetch(url, init),
    });
  }
  return publicSearchClient;
}

// The lookup window: the citizen/org lookup UI window (issue #22). It is a
// FRAMELESS, FOCUSABLE floating window created focusable:true FROM BIRTH so
// KWin Wayland grants it real keyboard focus on show and click without any
// setFocusable workaround (the overlay window is created focusable:false and
// a runtime flip is unreliable there). It is registered in auxiliaryWindows
// so leaving interact mode hides it immediately (the step-4 rule); a
// lookupOpenInInteract flag remembers whether the user had it open so
// re-entering interact mode restores it, and an explicit Close clears the
// flag so it does not come back. Created on first use; hidden (not
// destroyed) when the user closes it, so a reopen keeps the same window.
function lookupBoundsInsideOverlay() {
  // Place the window inside the current overlay bounds: upper-right inside
  // the overlay, clamped to the overlay rect. Junk bounds fall back to a
  // sane default so the window is always on screen.
  const bounds = overlayWindow && !overlayWindow.isDestroyed() && typeof overlayWindow.getBounds === "function"
    ? overlayWindow.getBounds()
    : null;
  const area = (bounds && Number.isFinite(bounds.width) && Number.isFinite(bounds.height))
    ? bounds
    : primaryDisplayArea();
  const width = Math.min(LOOKUP_WINDOW_WIDTH, Math.max(320, area.width - 40));
  const height = Math.min(LOOKUP_WINDOW_HEIGHT, Math.max(320, area.height - 40));
  const x = Math.max(area.x, Math.min(area.x + area.width - width - 24, area.x + area.width - width - 24));
  const y = Math.max(area.y, Math.min(area.y + area.height - height - 24, area.y + 24));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function createLookupWindow() {
  if (lookupWindow && !lookupWindow.isDestroyed()) return lookupWindow;
  const bounds = lookupBoundsInsideOverlay();
  lookupWindow = new BrowserWindow(Object.assign({}, bounds, {
    // Issue #22: focusable from birth. A window created focusable:false
    // can never receive keyboard focus reliably on KDE Plasma Wayland,
    // so the lookup UI lives in this window instead of the overlay.
    focusable: true,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    show: false,
    title: "SENTRY-HUD Lookup",
    backgroundColor: "#0b1420",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, "..", "preload", "lookup-preload.js"),
    },
  }));
  lookupWindow.setMenuBarVisibility(false);
  try { lookupWindow.setAlwaysOnTop(true, "screen-saver"); } catch { /* platform optional */ }
  try { lookupWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* platform optional */ }
  // Ctrl+Shift+S and Esc work while typing in the lookup box.
  attachLocalInteractShortcut(lookupWindow);
  lookupWindow.loadFile(rendererPath("lookup.html"));
  lookupWindow.webContents.once("did-finish-load", () => {
    if (auxiliaryWindowVisibility(hudMode)) showLookupWindow();
    pushLookupAccount();
  });
  lookupWindow.on("closed", () => { lookupWindow = null; });
  // Register as an auxiliary window: the step-4 visibility rule hides it
  // outside interact mode automatically.
  auxiliaryWindows.set("lookup", lookupWindow);
  return lookupWindow;
}

// Show and focus the lookup window (the keyboard-focus carrier for the
// lookup UI). Positions it inside the current overlay bounds first so it
// never covers the whole screen.
function showLookupWindow() {
  if (!lookupWindow || lookupWindow.isDestroyed()) return;
  if (typeof lookupWindow.setBounds === "function") {
    try { lookupWindow.setBounds(lookupBoundsInsideOverlay()); } catch { /* platform optional */ }
  }
  if (typeof lookupWindow.show === "function") lookupWindow.show();
  if (typeof lookupWindow.focus === "function") {
    try { lookupWindow.focus(); } catch { /* platform optional */ }
  }
  // Focus the query field inside the window so typing starts immediately
  // (the window is focusable:true from birth, so KWin grants real focus).
  if (typeof lookupWindow.webContents.send === "function") {
    lookupWindow.webContents.send("hud:lookup-focus");
  }
}

function pushLookupAccount() {
  const payload = authAccountPayload();
  if (lookupWindow && !lookupWindow.isDestroyed()) {
    lookupWindow.webContents.send("hud:lookup-account", payload);
  }
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send("hud:lookup-account", payload);
  }
}

function pushLookupResult(payload) {
  if (!lookupWindow || lookupWindow.isDestroyed()) return;
  lookupWindow.webContents.send("hud:lookup-result", payload);
}

// --- v0.1.6 (issue #29): the in-overlay SENTRY profile viewer -------------
//
// In interact mode the overlay widgets are clickable: clicking a name tag
// or a filtered-list row opens that player's full SENTRY profile in a
// dedicated focusable floating window placed inside the overlay (the same
// issue-#22 pattern as the lookup window: frameless, focusable:true FROM
// BIRTH, always on top, registered in auxiliaryWindows).
// The window is browsable: clicking an org opens the org profile, clicking a
// member opens that player's profile, back/forward move through the history.
// Every request goes through the main process with the existing paced,
// cached clients (citizen, org, public reputation, signed-in intel, avatar
// data: URI cache). Play mode stays click-through and nothing opens.

let profileWindow = null;
// Same rule as the lookup window (issue #22): remember whether the profile
// window was open when interact mode ended; re-entering restores it unless
// the user explicitly clicked Close.
let profileOpenInInteract = false;
let profileLoader = null;
// The floating profile window size: fits inside the overlay.
const PROFILE_WINDOW_WIDTH = 520;
const PROFILE_WINDOW_HEIGHT = 660;

function profileLoaderInstance() {
  if (!profileLoader) {
    profileLoader = profileLoaderModule.createProfileLoader({
      citizen: { lookup: (handle) => citizenLookupClient().lookup(handle) },
      org: { lookup: (sid) => orgLookupClientInstance().lookup(sid) },
      reputation: reputationReportsClient(),
      intel: intelClientInstance(),
      avatars: avatarCacheClientInstance(),
      credential: currentApiCredential,
    });
  }
  return profileLoader;
}

function profileBoundsInsideOverlay() {
  // Place the window inside the current overlay bounds: right side inside
  // the overlay, clamped to the overlay rect. Junk bounds fall back to the
  // primary display area so the window is always on screen.
  const bounds = overlayWindow && !overlayWindow.isDestroyed() && typeof overlayWindow.getBounds === "function"
    ? overlayWindow.getBounds()
    : null;
  const area = (bounds && Number.isFinite(bounds.width) && Number.isFinite(bounds.height))
    ? bounds
    : primaryDisplayArea();
  const width = Math.min(PROFILE_WINDOW_WIDTH, Math.max(320, area.width - 40));
  const height = Math.min(PROFILE_WINDOW_HEIGHT, Math.max(320, area.height - 40));
  const x = Math.max(area.x, Math.min(area.x + area.width - width - 24, area.x + area.width - width - 24));
  const y = Math.max(area.y, Math.min(area.y + area.height - height - 24, area.y + 24));
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

// The profile window: FOCUSABLE frameless floating window created
// focusable:true from birth (KWin Wayland never honours a runtime
// setFocusable flip), like the lookup window. Registered in
// auxiliaryWindows so leaving interact mode hides it immediately;
// profileOpenInInteract remembers it for re-entry, and an explicit Close
// clears the flag. Created on first use; hidden (not destroyed) on close.
function createProfileWindow() {
  if (profileWindow && !profileWindow.isDestroyed()) return profileWindow;
  const bounds = profileBoundsInsideOverlay();
  profileWindow = new BrowserWindow(Object.assign({}, bounds, {
    focusable: true,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    show: false,
    title: "SENTRY-HUD Profile",
    backgroundColor: "#0b1420",
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, "..", "preload", "profile-preload.js"),
    },
  }));
  profileWindow.setMenuBarVisibility(false);
  try { profileWindow.setAlwaysOnTop(true, "screen-saver"); } catch { /* platform optional */ }
  try { profileWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* platform optional */ }
  // Ctrl+Shift+S and Esc work while the profile window is focused.
  attachLocalInteractShortcut(profileWindow);
  profileWindow.loadFile(rendererPath("profile.html"));
  profileWindow.webContents.once("did-finish-load", () => {
    if (auxiliaryWindowVisibility(hudMode)) showProfileWindow();
    pushProfileAccount();
  });
  profileWindow.on("closed", () => { profileWindow = null; });
  auxiliaryWindows.set("profile", profileWindow);
  return profileWindow;
}

// Show and focus the profile window inside the current overlay bounds.
function showProfileWindow() {
  if (!profileWindow || profileWindow.isDestroyed()) return;
  if (typeof profileWindow.setBounds === "function") {
    try { profileWindow.setBounds(profileBoundsInsideOverlay()); } catch { /* platform optional */ }
  }
  if (typeof profileWindow.show === "function") profileWindow.show();
  if (typeof profileWindow.focus === "function") {
    try { profileWindow.focus(); } catch { /* platform optional */ }
  }
}

function pushProfileAccount() {
  if (profileWindow && !profileWindow.isDestroyed() && typeof profileWindow.webContents.send === "function") {
    profileWindow.webContents.send("hud:profile-account", authAccountPayload());
  }
}

// Issue #29: open one profile in the profile viewer window. Only interact
// mode opens it (play mode stays click-through); the request is validated
// through the shared module. Returns { ok, reason }.
ipcMain.handle("profile:open", (_event, reqIn) => {
  const decision = profileViewerShared.profileOpenRequest(reqIn, hudMode);
  if (!decision.ok) return { ok: false, reason: decision.reason };
  const win = createProfileWindow();
  profileOpenInInteract = true;
  showProfileWindow();
  pushProfileAccount();
  if (typeof win.webContents.send === "function") {
    win.webContents.send("hud:profile-show", { kind: decision.kind, id: decision.id });
  }
  return { ok: true };
});

// One full profile for the viewer window (the renderer never does network).
ipcMain.handle("profile:load", async (_event, reqIn) => {
  const r = reqIn && typeof reqIn === "object" ? reqIn : {};
  const kind = profileViewerShared.normalizeKind(r.kind);
  const id = profileViewerShared.normalizeId(r.id);
  if (!kind || !id) return { state: "error", kind, id, message: "Nothing to show for that entry." };
  try {
    return await profileLoaderInstance().load(kind, id);
  } catch {
    return { state: "error", kind, id, message: "The lookup service did not answer. Try again." };
  }
});

ipcMain.handle("profile:close", () => {
  // Same rule as the lookup window: an explicit Close clears the open flag
  // so re-entering interact mode does NOT auto-restore the window.
  profileOpenInInteract = false;
  if (profileWindow && !profileWindow.isDestroyed()) profileWindow.hide();
  return { ok: true };
});

// Shape one citizen answer for the window: rows from the widget field
// model's fields (the same picks the name tags use), plus the report
// target. Never throws.
function shapeCitizenAnswer(handle, record) {
  const rec = record && typeof record === "object" ? record : null;
  const fields = widgetSettings && Array.isArray(widgetSettings.fields) ? widgetSettings.fields : [];
  let rows = [];
  try {
    rows = lookupModel.citizenRows(rec, fields);
  } catch {
    rows = [];
  }
  const displayName = citizenFieldsDisplayName(rec, handle);
  const target = lookupModel.reportTarget(rec, "citizen") || { type: "citizen", id: handle, display: displayName || handle };
  return {
    kind: "citizen",
    rows,
    target: { type: "citizen", id: target.id, display: target.display || displayName || handle },
  };
}

function shapeOrgAnswer(sid, record) {
  const rec = record && typeof record === "object" ? record : null;
  let rows = [];
  try {
    rows = lookupModel.orgRows(rec);
  } catch {
    rows = [];
  }
  const name = String((rec && rec.profile && rec.profile.name) || (rec && rec.name) || sid);
  return {
    kind: "org",
    rows,
    target: { type: "org", id: sid, display: name.slice(0, 48) },
  };
}

ipcMain.handle("lookup:search", async (_event, reqIn) => {
  const r = reqIn && typeof reqIn === "object" ? reqIn : {};
  const query = String(r.query == null ? "" : r.query).trim();
  const type = r.type === "citizen" || r.type === "organization" ? r.type : "";
  if (query.length < 2) {
    return { state: "short", results: [], message: "Type at least two characters to search." };
  }
  let res;
  try {
    res = await publicSearchClientInstance().search(query, { type });
  } catch {
    return { state: "error", results: [], message: "The search service did not answer. Try again." };
  }
  if (!res || typeof res !== "object") {
    return { state: "error", results: [], message: "The search service did not answer. Try again." };
  }
  if (res.state === "ready") {
    return { state: "results", query, results: Array.isArray(res.results) ? res.results : [] };
  }
  if (res.state === "not_found") {
    return { state: "results", query, results: [], message: "No public results for that search." };
  }
  return { state: "error", results: [], message: "The search service did not answer. Try again." };
});

ipcMain.handle("lookup:resolve", async (_event, reqIn) => {
  const r = reqIn && typeof reqIn === "object" ? reqIn : {};
  const query = String(r.query == null ? "" : r.query).trim();
  const kind = r.kind === "org" ? "org" : r.kind === "citizen" ? "citizen" : "";
  if (!query) return { state: "error", message: "Enter a citizen handle or an org SID first." };
  // A hinted kind goes straight to its route; with no hint the citizen
  // route is tried first and a 404 falls back to the org route (a handle
  // and an SID never collide in the public API).
  async function tryCitizen() {
    let res;
    try {
      res = await citizenLookupClient().lookup(query);
    } catch {
      return null;
    }
    if (!res || typeof res !== "object") return null;
    if (res.state === "ready") {
      return { state: "ok", ...shapeCitizenAnswer(query, res.record) };
    }
    if (res.state === "looking") {
      return { state: "not_found", message: "That citizen is still being looked up. Try again in a few seconds." };
    }
    if (res.state === "error") {
      return { state: "error", message: "The lookup service did not answer. Try again." };
    }
    return { state: "miss" };
  }
  async function tryOrg() {
    let res;
    try {
      res = await orgLookupClientInstance().lookup(query);
    } catch {
      return { state: "error", message: "The lookup service did not answer. Try again." };
    }
    if (!res || typeof res !== "object") {
      return { state: "error", message: "The lookup service did not answer. Try again." };
    }
    if (res.state === "ready") {
      return { state: "ok", ...shapeOrgAnswer(query, res.record) };
    }
    if (res.state === "looking") {
      return { state: "not_found", message: "That organization is still being looked up. Try again in a few seconds." };
    }
    if (res.state === "error") {
      return { state: "error", message: "The lookup service did not answer. Try again." };
    }
    return { state: "miss" };
  }
  if (kind === "citizen") {
    const res = await tryCitizen();
    if (!res) return { state: "error", message: "The lookup service did not answer. Try again." };
    if (res.state === "miss") return { state: "not_found", message: "No public data found for that entry." };
    return res;
  }
  if (kind === "org") {
    return await tryOrg();
  }
  const citizenRes = await tryCitizen();
  if (citizenRes && citizenRes.state === "ok") return citizenRes;
  if (citizenRes && citizenRes.state === "error") {
    // A transient citizen failure: still try the org route before giving up.
    const orgRes = await tryOrg();
    if (orgRes && orgRes.state === "ok") return orgRes;
    return { state: "error", message: "The lookup service did not answer. Try again." };
  }
  const orgRes = await tryOrg();
  if (orgRes && orgRes.state === "ok") return orgRes;
  if (orgRes && orgRes.state === "error") return orgRes;
  return { state: "not_found", message: "No public data found for that entry." };
});

ipcMain.handle("lookup:add-contact", (_event, targetIn) => {
  const t = targetIn && typeof targetIn === "object" ? targetIn : {};
  if (!settingsStore) {
    return { ok: false, message: "Contacts cannot be saved right now." };
  }
  const res = settingsStore.addContact({
    type: t.type === "org" ? "org" : "citizen",
    id: String(t.id == null ? "" : t.id).trim(),
    name: String(t.display == null ? "" : t.display).trim().slice(0, 96),
    addedAt: Date.now(),
  });
  if (res && res.ok && t.type !== "org") {
    refreshContactLists().catch(() => {});
  }
  return { ok: Boolean(res && res.ok), message: (res && res.message) || "" };
});

ipcMain.handle("lookup:report", (_event, targetIn) => {
  const t = targetIn && typeof targetIn === "object" ? targetIn : {};
  const type = t.type === "org" ? "org" : t.type === "citizen" ? "citizen" : "";
  const id = String(t.id == null ? "" : t.id).trim();
  if (!type || !id) return { ok: false, message: "Look up a citizen first." };
  // The report action routes through the step-6 entry point (the report
  // window is the same auxiliary window; its own visibility rule applies).
  return repOpenReportHandler(null, { type, id, display: String(t.display == null ? "" : t.display).slice(0, 48) });
});

ipcMain.handle("lookup:close", () => {
  // Issue #22: an explicit Close clears the open flag so re-entering
  // interact mode does NOT auto-restore the lookup window.
  lookupOpenInInteract = false;
  if (lookupWindow && !lookupWindow.isDestroyed()) lookupWindow.hide();
  return { ok: true };
});

// HUD-7 + issue #22: the overlay's interact-mode action opens the focusable
// floating lookup window (created focusable:true from birth, so KWin Wayland
// grants it real keyboard focus for the query field).
ipcMain.handle("lookup:open", () => {
  const win = createLookupWindow();
  if (auxiliaryWindowVisibility(hudMode)) {
    lookupOpenInInteract = true;
    showLookupWindow();
  }
  pushLookupAccount();
  return { ok: true };
});

// HUD-4: Esc and Done on the overlay leave interact mode through the main
// process (the overlay renderer never flips the window's mouse state itself).
ipcMain.handle("hud:exit-interact", () => {
  setHudMode(MODE_PLAY);
  return { mode: hudMode };
});

// HUD-4: the control window can enter/leave interact mode without the
// hotkey (the Mode section toggle). "toggle" flips the current mode; any
// other value is normalized to play/interact through the single entry
// point.
ipcMain.handle("hud:set-mode", (_event, modeIn) => {
  const m = String(modeIn);
  if (m === "toggle") {
    setHudMode(hudMode === MODE_INTERACT ? MODE_PLAY : MODE_INTERACT);
  } else {
    setHudMode(m === MODE_INTERACT ? MODE_INTERACT : MODE_PLAY);
  }
  return { mode: hudMode };
});

ipcMain.handle("hud:overlay-status", () => overlayStatusPayload());

// GitHub issue #14: the overlay renderer asks for keyboard focus when its
// lookup field is ready (the panel opens, or any pointerdown on the page).
// The main process takes keyboard focus for the overlay window only in
// interact mode; play mode stays click-through and never takes the keyboard.
ipcMain.handle("hud:overlay-keyboard", () => {
  if (hudMode !== MODE_INTERACT) return { ok: false, reason: "not-interact" };
  scheduleOverlayKeyboardFocus(250);
  return { ok: true };
});

ipcMain.handle("hud:set-keep-visible", (_event, enabled) => {
  keepOverlayVisible = Boolean(enabled);
  // HUD-13: persist the choice so it survives restarts (it used to be
  // in-memory only and came back unchecked every launch).
  if (settingsStore && typeof settingsStore.setKeepOverlayVisible === "function") {
    try {
      settingsStore.setKeepOverlayVisible(keepOverlayVisible);
    } catch { /* best effort: the session still applies the choice */ }
  }
  syncOverlay();
  return overlayStatusPayload();
});

// v0.1.6 (issue #27): save the Observed Players table columns. Only known
// catalog ids and boolean avatar toggles survive; then the rows are
// re-hydrated for the new selection and pushed back.
ipcMain.handle("observed-players:columns-set", async (_event, changeIn) => {
  const c = changeIn && typeof changeIn === "object" ? changeIn : {};
  const next = { ...observedTableSettings };
  if (Object.hasOwn(c, "columns")) next.columns = c.columns;
  if (Object.hasOwn(c, "playerAvatar")) next.playerAvatar = c.playerAvatar === true;
  if (Object.hasOwn(c, "mainOrgAvatar")) next.mainOrgAvatar = c.mainOrgAvatar === true;
  observedTableSettings = listTable.normalizeObservedTable(next);
  if (settingsStore) {
    try { observedTableSettings = settingsStore.saveObservedTable(observedTableSettings); } catch { /* live change still applies */ }
  }
  try { await hydrateListRows(); } catch { /* hydration never breaks the table */ }
  pushObservedPlayersToControl();
  pushContactListsToOverlay();
  return observedPlayersPayload();
});

ipcMain.handle("observed-players:get", () => observedPlayersPayload());

ipcMain.handle("observed-players:clear", () => {
  observedBook.clear();
  pushObservedPlayersToControl();
  return observedPlayersPayload();
});

ipcMain.handle("observed-players:refresh", async () => {
  const rows = observedBook.allRows();
  const wantRep = listsNeedReputation(listsBook.lists);
  const client = citizenLookupClient();
  for (const r of rows) {
    let rec = null;
    try {
      const res = await client.lookup(r.handle);
      if (res && res.state === "ready") rec = res.record;
    } catch { rec = null; }
    let view = null;
    if (rec && wantRep) {
      try {
        const rep = await reputationReportsClient().publicView("citizen", r.handle);
        if (rep && rep.state === "ok") view = rep.view;
      } catch { view = null; }
    }
    const enriched = rec ? contactLists.rowFromCitizen(r.handle, rec, view) : null;
    observedBook.updateEnrichment(r.handle, enriched, rec ? "ready" : r.lookupState);
  }
  pushObservedPlayersToControl();
  return observedPlayersPayload();
});

ipcMain.handle("updates:check", () => updateChecker.checkForUpdates(pkg.version, { fetchImpl: fetch }));

ipcMain.handle("updates:open-release", (_event, urlIn) => {
  const safe = updateChecker.safeReleaseUrl(urlIn);
  if (!safe) return { ok: false };
  try { shell.openExternal(safe); return { ok: true }; } catch { return { ok: false }; }
});

// Prevent duplicate SENTRY-HUD instances from fighting over global shortcuts or capture.
const hasSingleInstanceLock = typeof app.requestSingleInstanceLock === "function"
  ? app.requestSingleInstanceLock()
  : true;
if (!hasSingleInstanceLock) {
  app.quit();
} else if (typeof app.on === "function") {
  app.on("second-instance", () => {
    if (controlWindow && !controlWindow.isDestroyed()) {
      if (controlWindow.isMinimized()) controlWindow.restore();
      controlWindow.show();
      controlWindow.focus();
    }
  });
}

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  initSettingsStore();
  restoreAccount();
  // Issue #16 (v2): one approval covers the capture - the display-media
  // handler must be installed before any capture host runs getDisplayMedia.
  installWaylandDisplayMediaHandler();
  // If a restored session has no handle yet, check /api/v1/auth/me in the
  // background so the Account tab shows who is signed in.
  if (authSessionCtl) {
    const acc = typeof authSessionCtl.account === "function" ? authSessionCtl.account() : null;
    const hdr = typeof authSessionCtl.authHeader === "function" ? String(authSessionCtl.authHeader() || "") : "";
    const tok = hdr.startsWith("Bearer ") ? hdr.slice(7).trim() : "";
    if (acc && acc.signedIn && !acc.handle && tok) {
      navcomSignin.checkApiKey(ACCOUNT_API_BASE, tok, { fetchImpl: fetch })
        .then((res) => {
          if (res && res.ok && res.handle) {
            authSessionCtl.setHandle(res.handle);
            persistAccount();
            broadcastAccount();
          }
        })
        .catch(() => { /* best effort */ });
    }
  }
  createControlWindow();
  createOverlayWindow();
  setupTrayIcon();
  startFollowing();
  // Start with the name reader enabled so live reading begins automatically
  // as soon as Star Citizen is detected; the user can toggle it off anytime.
  readerEnabled = true;
  applyReaderDecision();
  // HUD-4: the interact-mode hotkey (the combo SENTRY Overlay uses). On
  // Linux this is an X11 grab: on a Wayland session the desktop may not
  // deliver the combo (the control window shows the hint).
  try {
    const ok = globalShortcut.register(HUD_INTERACT_HOTKEY, () => hotkeyToggleHudMode(Date.now()));
    shortcutX11Registered = Boolean(ok);
    shortcutX11InUse = !ok;
    if (!ok) console.error("interact-mode hotkey already in use");
  } catch (err) {
    shortcutX11Registered = false;
    console.error("interact-mode hotkey failed", err && err.message);
  }
  if (IS_WAYLAND) {
    waylandShortcutClient = waylandGlobalShortcut.createWaylandGlobalShortcutClient({
      shortcutId: "interact-mode",
      preferredTrigger: "CTRL+SHIFT+s",
      description: "Toggle SENTRY HUD interact mode",
      onActivate: () => hotkeyToggleHudMode(Date.now()),
      onStatus: (st) => {
        shortcutPortalBound = Boolean(st && st.ok);
        shortcutPortalTrigger = st && st.trigger ? String(st.trigger) : "";
        shortcutHelperError = st && !st.ok && st.error ? String(st.error) : "";
        pushOverlayStatus();
      },
    });
    waylandShortcutClient.start();
  }
  pushOverlayStatus();
  // Periodically refresh observed-player / filter-list readouts so names fall off on schedule.
  if (!fallOffRefreshTimer) {
    fallOffRefreshTimer = setInterval(() => {
      // Issue #69: fall-off only HIDES a player from the list views. Move
      // entries that aged out of every list's fall-off window into the
      // retained store (never deleted; they come back with their full
      // record when the player is seen again) before re-pushing the payload.
      if (typeof observedBook !== "undefined" && observedBook
        && typeof observedBook.sweepInactive === "function") {
        try {
          if (observedBook.sweepInactive(listsBook, Date.now())) {
            pushObservedPlayersToControl();
          }
        } catch { /* a failed sweep never blocks the refresh */ }
      }
      if (observedBook.allRows().length > 0) {
        pushContactListsToOverlay();
      }
    }, 15000);
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createControlWindow();
  });
});

app.on("will-quit", () => {
  hudTray.destroyHudTray(trayIcon);
  trayIcon = null;
  try { globalShortcut.unregisterAll(); } catch { /* never crash the quit */ }
  if (waylandShortcutClient) {
    try { waylandShortcutClient.stop(); } catch { /* best effort */ }
    waylandShortcutClient = null;
  }
  if (fallOffRefreshTimer) {
    clearInterval(fallOffRefreshTimer);
    fallOffRefreshTimer = null;
  }
  stopCaptureStream();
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
    // HUD-4 interact-mode seams (pure-ish; no Electron needed by callers).
    setHudMode,
    hotkeyToggleHudMode,
    auxiliaryWindowVisibility,
    applyAuxiliaryVisibility,
    syncAuxiliaryWindows,
    registerAuxiliaryWindow: (key, win) => {
      if (key) auxiliaryWindows.set(String(key), win);
    },
    unregisterAuxiliaryWindow: (key) => {
      auxiliaryWindows.delete(String(key));
    },
    // HUD-2 test seams (pure-ish; no Electron needed by the callers).
    readerRound,
    syncReaderState,
    readerCaptureRound,
    readGameFrontness,
    defaultGrabSourceFrame,
    ensureIrisReader,
    pushReaderState,
    capturePolicy,
    createReaderSupervisor,
    captureLib,
    setCaptureDeps: (patch) => {
      if (patch && typeof patch === "object") Object.assign(captureDeps, patch);
    },
    getState: () => ({
      readerEnabled,
      readerUnloaded,
      readerSourceId,
      readerFullscreenNotice,
      readerCaptureState,
      gameFound,
      gameInFront: gameInFrontFlag,
      gameHidden: gameHiddenFlag,
      gameFullscreen: gameFullscreenFlag,
    }),
    // HUD-13 test seams (visibility + liveness of the process-only row).
    syncOverlay,
    findGameWindow,
    overlayVisibility,
    getGameWindowLiveAt: () => gameWindowLiveAt,
    getGameOnScreenFlag: () => gameOnScreenFlag,
    // SENTRY-HUD-Source#19 test seams: the process-exit check behind the
    // restart clear (injectable so tests never touch /proc or tasklist).
    checkGameProcessExited,
    setGameProcessExitChecker: (fn) => {
      gameProcessExitChecker = typeof fn === "function" ? fn : null;
    },
    getGameProcessExitedSinceGone: () => gameProcessExitedSinceGone,
    setCaptureStreamEnded: (ended) => {
      captureStreamGone = Boolean(ended);
      if (captureStreamGone) captureStreamLive = false;
    },
    // HUD-13 review correction 5: the test seam mirrors production - a live
    // stream never clears a gone proof. The gone proof is only cleared by a
    // fresh successful grab (or a new approved stream, which is the same
    // proof); the ended report sets it.
    setCaptureStreamLive: (live) => {
      captureStreamLive = Boolean(live);
    },
    // HUD-3 test seams.
    citizenLookupModule,
    contactsSettings,
    widgetPositions,
    createSettingsStore,
    enrichTagsForOverlay,
    selectedFieldKeys,
    hydrateOverlayTags,
    citizenFieldsDisplayName,
    citizenInfoLines,
    widgetSettingsPayload,
    citizenTemplateFieldKeys,
    customTemplateRepNeeded,
    widgetPositionsPayload,
    getWidgetSettings: () => widgetSettings,
    getWidgetPositionBook: () => widgetPositionBook,
    initSettingsStore,
    // HUD-5 test seams (account sign-in).
    authSession,
    navcomSignin,
    authAccountPayload,
    broadcastAccount,
    persistAccount,
    restoreAccount,
    startNavcomSignIn,
    startApiKeySignIn,
    openVerification,
    currentVerificationUrl,
    setAuthSession: (ctl) => { authSessionCtl = ctl; },
    hasActiveSignIn: () => Boolean(activeSignIn),
    // Issue #51 (record cache part 1) test seams.
    recordCacheModule,
    recordCache,
    setRecordCacheForTests,
    intelAccountPartition,
    onAuthChanged,
    // HUD-6 test seams (public reputation reports).
    reputationReportsModule,
    reputationReportsClient,
    createReportWindow,
    pushReportCatalog,
    pushReportAccount,
    setReportWindow: (win) => { reportWindow = win; },
    getReportWindow: () => reportWindow,
    getPendingReportTarget: () => pendingReportTarget,
    setPendingReportTarget: (t) => { pendingReportTarget = t; },
    resetReputationClient: () => { if (reputationClient) reputationClient.reset(); },
    // Tray icon seams.
    hudTray,
    setupTrayIcon,
    showControlWindowFromTray,
    getTrayIcon: () => trayIcon,
  },
};
