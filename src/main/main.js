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
  parseWmctrlStackOrder,
  gameWindowIsFrontmost,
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
const captureLib = require("./capture-round");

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
let readerSourceId = null;          // desktopCapturer source id of the game window
let readerFullscreenNotice = null;  // policy notice shown while fullscreen-blocked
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

// Desktop stack order (frontmost first) from the same wmctrl -l output the
// follow poll already uses. Returns null when wmctrl is unavailable (an
// unproven stack is never "in front"); otherwise the ordered id list.
function listStackOrder() {
  return listWindows().then((out) => {
    if (out == null) return null;
    return parseWmctrlStackOrder(out);
  });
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
    return {
      id: tokens[0],
      x: nums[0],
      y: nums[1],
      width: nums[2],
      height: nums[3],
      state: hasStateColumn ? stateCandidate : "",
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

// Frontmost verdict from the desktop stack order: the game window must be
// the first (frontmost) window row. An unavailable wmctrl or an unreadable
// stack is NOT in front (reading pauses rather than guessing).
function readGameFrontness() {
  return listStackOrder().then((stack) => {
    if (!stack || !lastGameRow) return false;
    return gameWindowIsFrontmost(stack, lastGameRow.id);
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
    lastGameRow = row;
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
    refreshReaderFactsAndSync();
  });
}

function startFollowing() {
  if (followTimer) return;
  followTimer = setInterval(syncOverlay, FOLLOW_POLL_MS);
  syncOverlay();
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

function unloadReader() {
  readerUnloaded = true;
  readerSourceId = null;
  supervisor.reset();
  pushTagsToOverlay([]);
}

// One capture/confirm round. frameBytes: raw RGB24 of the game window | null
// when no frame could be captured. Pure-ish so unit tests can drive it with
// synthetic frames (module.exports._test below).
function readerRound(frameBytes, reply, frame) {
  const result = supervisor.round(frameBytes, reply, frame);
  readerDelayMs = result.delayMs;
  pushTagsToOverlay(result.tags);
  return result;
}

// --- real window capture (HUD-2 correction) ---
//
// One capture round: list desktop-capturer sources, pick the Star Citizen
// window source (never the whole desktop; the policy rejects screen: rows),
// grab that window's frame, read it with the IRIS reader when the wasm
// artifact is built, and feed the supervisor. The Electron surface
// (desktopCapturer), the frame-grab function and the reader factory are
// injected (captureLib.deps), so unit tests drive this with synthetic
// sources and frames.

// Default frame grab for production: getUserMedia on the game window source
// id, drawn to an OffscreenCanvas, decoded to raw RGB24. Returns
// { bytes, width, height } or null. Never used by unit tests (they inject
// grabSourceFrame).
async function defaultGrabSourceFrame(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const sourceId = String(o.sourceId || "");
  if (!sourceId || typeof navigator === "undefined" || !navigator.mediaDevices) return null;
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: sourceId } },
    });
    const track = stream.getVideoTracks()[0];
    if (!track) return null;
    if (typeof OffscreenCanvas === "undefined") return null;
    const video = document.createElement("video");
    video.srcObject = stream;
    await video.play();
    const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const bytes = new Uint8Array(canvas.width * canvas.height * 3);
    for (let i = 0; i < bytes.length; i += 3) {
      const j = (i / 3) * 4;
      bytes[i] = data[j];
      bytes[i + 1] = data[j + 1];
      bytes[i + 2] = data[j + 2];
    }
    return { bytes, width: canvas.width, height: canvas.height };
  } catch (err) {
    return null;
  } finally {
    if (stream) {
      for (const track of stream.getTracks()) {
        try { track.stop(); } catch (e) { /* already stopped */ }
      }
    }
  }
}

// Injected-capture deps. Tests replace desktopCapturer / grabSourceFrame /
// irisReader; production wires the real Electron surface at startup.
const captureDeps = {
  desktopCapturer: typeof desktopCapturer !== "undefined" ? desktopCapturer : null,
  grabSourceFrame: defaultGrabSourceFrame,
  irisReader: null, // lazily loaded when native/iris-wasm/iris.wasm exists
};

async function readerCaptureRound() {
  const sources = await captureLib.listCaptureSources({ desktopCapturer: captureDeps.desktopCapturer });
  const source = capturePolicy.pickGameSource(sources);
  if (!source) {
    // No game window source right now (game gone/minimized/behind): the
    // policy pause path (no frame, backoff grows).
    readerRound(null, null, null);
    return;
  }
  readerSourceId = String(source.id || "");
  const frame = await captureLib.grabGameWindowFrame({
    sourceId: source.id,
    grabSourceFrame: captureDeps.grabSourceFrame,
  });
  let reply = null;
  const reader = captureDeps.irisReader;
  if (frame && reader && typeof reader.load === "function" && typeof reader.detectAndRead === "function") {
    try {
      if (!reader.loaded) await reader.load();
      reply = await reader.detectAndRead(frame.bytes, frame.width, frame.height);
    } catch (err) {
      // A reader load failure keeps the pipeline on the pause path (never a
      // crash): the next round tries again.
      reply = null;
    }
  }
  readerRound(frame ? frame.bytes : null, reply, frame ? { width: frame.width, height: frame.height } : null);
}

function startReaderRounds() {
  if (readerTimer || !readerEnabled) return;
  readerTimer = setInterval(() => {
    if (readerRoundInFlight) return;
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
      });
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
  const decision = applyReaderDecision();
  return { readerEnabled, state: decision.state, notice: decision.notice };
});

ipcMain.handle("reader:state", () => ({
  readerEnabled,
  readerUnloaded,
  delayMs: readerDelayMs,
  state: readerCaptureState,
  notice: readerFullscreenNotice,
  tags: lastTags.slice(),
}));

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
    // HUD-2 test seams (pure-ish; no Electron needed by the callers).
    readerRound,
    syncReaderState,
    readerCaptureRound,
    readGameFrontness,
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
  },
};
