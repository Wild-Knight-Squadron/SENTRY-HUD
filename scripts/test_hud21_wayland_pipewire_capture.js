// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#21 regression: the Wayland screen-share dialog never
 * opens on launch or reader toggle and the name reader captures zero
 * frames (v0.1.4).
 *
 * Root causes covered here:
 * 1. The PipeWire capturer Chromium feature switch was never enabled on
 *    Linux before app.whenReady(), so the xdg-desktop-portal ScreenCast
 *    backend stayed off.
 * 2. installWaylandDisplayMediaHandler() passed the internal portal
 *    sentinel "window:portal:0" to Chromium's display-media callback.
 *    DesktopMediaID::Parse() requires <type>:<int64>:<int64>, so the id
 *    failed to parse (TYPE_NONE) and getDisplayMedia rejected
 *    immediately - the portal dialog never opened.
 * 3. A getDisplayMedia failure was swallowed without any log.
 * 4. Re-enabling the reader must clear the capture host's stale denial
 *    memory (one chooser per approval epoch, issue #16) so a toggle off
 *    and back on always gets a fresh prompt attempt.
 *
 * Synthetic fixtures only. Star Citizen telemetry stays local (no network,
 * no player data).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

// --- 1. main.js: the PipeWire feature switch on Linux startup ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // The switch must exist, be guarded by process.platform === "linux",
  // and run BEFORE app.whenReady() (command-line switches are only
  // honored before the app becomes ready).
  const switchIdx = mainSrc.indexOf('appendSwitch("enable-features", "WebRTCPipeWireCapturer")');
  assert.ok(switchIdx > 0, "main.js must enable the WebRTCPipeWireCapturer feature switch on Linux");
  const readyIdx = mainSrc.indexOf("app.whenReady().then(");
  assert.ok(readyIdx > switchIdx, "the feature switch must be set before app.whenReady()");
  const guardIdx = mainSrc.lastIndexOf('process.platform === "linux"', switchIdx);
  assert.ok(guardIdx > 0 && guardIdx > switchIdx - 400,
    "the feature switch must be inside a process.platform === linux guard");
  // Behavioral: run the guarded block in a vm with a fake app and record
  // the switch call. The block is a single `if (...) { try {...} catch {...} }`
  // statement; slice to the end of that statement (the first newline after
  // the closing brace of the if).
  const blockStart = mainSrc.lastIndexOf("if (process.platform === \"linux\")", switchIdx);
  const blockEnd = mainSrc.indexOf("\n}", switchIdx);
  const block = mainSrc.slice(blockStart, blockEnd + 2);
  const calls = [];
  const sandbox = {
    process: { platform: "linux" },
    app: { commandLine: { appendSwitch: (name, value) => { calls.push([name, value]); } } },
  };
  // The block uses try/catch; run it as-is.
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  assert.deepStrictEqual(calls, [["enable-features", "WebRTCPipeWireCapturer"]]);
  // Not on non-Linux platforms.
  const calls2 = [];
  const sandbox2 = {
    process: { platform: "win32" },
    app: { commandLine: { appendSwitch: (name, value) => { calls2.push([name, value]); } } },
  };
  vm.createContext(sandbox2);
  vm.runInContext(block, sandbox2);
  assert.strictEqual(calls2.length, 0, "the switch must not run on non-Linux platforms");
  console.log("main.js: WebRTCPipeWireCapturer switch on Linux startup: ok");
}

// --- 2. main.js: the display-media handler passes a valid numeric id ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("// Issue #16 (v2): the Wayland portal sentinel source id.");
  const end = mainSrc.indexOf("async function readerCaptureRound()");
  assert.ok(start > 0 && end > start, "the portal sentinel + display-media handler block must be found in main.js");
  // Stop the slice at the END of installWaylandDisplayMediaHandler (the
  // closing brace line before the next declaration), not before it: the
  // call site at startup lives far below this block, and stopping early
  // would cut the function declaration out of the slice.
  const block = mainSrc.slice(start, end);

  const recorded = [];
  const permissionHandlers = [];
  const ses = {
    setPermissionCheckHandler: () => {},
    // Production calls this with the HANDLER ONLY (Electron invokes it
    // later with a callback). The stub must not call anything here.
    setPermissionRequestHandler: (handler) => { permissionHandlers.push(handler); },
    setDisplayMediaRequestHandler: (handler, opts) => {
      recorded.push({ handler, opts });
    },
  };
  const sandbox = {
    IS_WAYLAND: true,
    session: { defaultSession: ses },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.install = installWaylandDisplayMediaHandler;", sandbox);
  sandbox.install();
  assert.strictEqual(recorded.length, 1, "setDisplayMediaRequestHandler must be installed on Wayland");
  assert.ok(permissionHandlers.length >= 1, "the media/display-capture permission handlers must be set first");
  // Cross-realm safe: the opts object is created inside the vm, so compare
  // fields, not prototypes.
  assert.strictEqual(recorded[0].opts && recorded[0].opts.useSystemPicker, false,
    "the system picker must stay off (one dialog, issue #16)");
  // The callback must hand Chromium a VALID numeric DesktopMediaID
  // (<type>:<int64>:<int64>), never the internal portal sentinel.
  const cbArg = [];
  recorded[0].handler({}, (video) => { cbArg.push(video); });
  assert.strictEqual(cbArg.length, 1, "the handler must call back with the video source");
  const payload = cbArg[0];
  const vid = payload && payload.video ? payload.video : payload;
  assert.ok(vid && typeof vid.id === "string",
    "the callback payload must carry a video id, got " + JSON.stringify(payload));
  assert.match(vid.id, /^(window|screen):\d+:\d+$/,
    "the display-media id must be a numeric DesktopMediaID, not " + JSON.stringify(vid.id));
  assert.notStrictEqual(vid.id, "window:portal:0",
    "the internal portal sentinel must never reach Chromium's display-media handler");
  // Non-Wayland: nothing is installed (X11/Windows keep the default).
  const recorded2 = [];
  const sandbox2 = {
    IS_WAYLAND: false,
    session: { defaultSession: { setDisplayMediaRequestHandler: (h, o) => { recorded2.push([h, o]); } } },
    console,
  };
  vm.createContext(sandbox2);
  vm.runInContext(block, sandbox2);
  vm.runInContext("this.install = installWaylandDisplayMediaHandler;", sandbox2);
  sandbox2.install();
  assert.strictEqual(recorded2.length, 0, "the handler must not be installed outside Wayland");
  console.log("main.js: display-media handler passes a valid numeric DesktopMediaID: ok");
}

// --- 3. reader:set-enabled off/on clears the denial + prompt block ---
async function testReaderToggleClearsDenial() {
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // Slice from stopCaptureStream through the reader:retry-capture handler
  // (covers stopCaptureStream, clearCaptureHostDenial, applyReaderDecision
  // and the reader:set-enabled handler in one block).
  const start = mainSrc.indexOf("function stopCaptureStream()");
  const end = mainSrc.indexOf('ipcMain.handle("reader:retry-capture"');
  assert.ok(start > 0 && end > start, "the capture-stop + reader-toggle block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
  const execCalls = [];
  const hostWindow = {
    isDestroyed: () => false,
    webContents: {
      id: 11,
      executeJavaScript: (code) => { execCalls.push(String(code)); return Promise.resolve(true); },
    },
  };
  const handlers = new Map();
  const sandbox = {
    readerSourceId: null,
    captureStreamLive: false,
    captureStreamGone: false,
    gameWindowLiveAt: 0,
    captureHostWindow: hostWindow,
    waylandPromptBlocked: true,
    readerCaptureNotice: "stale notice",
    readerEnabled: false,
    readerCaptureState: capturePolicy.CaptureState.Idle,
    gameFound: true,
    gameInFrontFlag: true,
    gameHiddenFlag: false,
    gameFullscreenFlag: false,
    readerRoundInFlight: false,
    // The slice carries the REAL syncReaderState/applyReaderDecision/
    // stopReaderRounds declarations, which shadow same-named sandbox
    // stubs; seed every module-scope binding they touch (LESSONS: seed
    // collaborators before the slice).
    readerTimer: null,
    readerUnloaded: false,
    readerFullscreenNotice: null,
    readerDelayMs: 0,
    READER_POLL_MS: 1000,
    unloadReader: () => {},
    scheduleNextReaderRound: () => {},
    capturePolicy,
    syncReaderState: (facts) => ({ state: capturePolicy.CaptureState.Capturing, notice: null }),
    pushReaderState: () => {},
    ipcMain: { handle: (name, fn) => { handlers.set(name, fn); } },
    setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
    Promise, console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext(
    "this.__getBlocked = () => waylandPromptBlocked;" +
    "this.__getSourceId = () => readerSourceId;" +
    "this.__clearDenial = clearCaptureHostDenial;",
    sandbox);

  // The slice declares its own module-scope helpers; wire the ones it
  // calls into the sandbox so the block runs (LESSONS: seed collaborators
  // before the slice).
  assert.ok(handlers.has("reader:set-enabled"), "the reader:set-enabled handler must be in the sliced block");

  // Set the blocked state through the slice's own variable.
  vm.runInContext("waylandPromptBlocked = true;", sandbox);
  assert.strictEqual(sandbox.__getBlocked(), true);

  // Toggle the reader off and back on.
  const offResult = handlers.get("reader:set-enabled")({}, false);
  assert.strictEqual(offResult.readerEnabled, false);
  const denialClearsAfterOff = execCalls.filter((c) => c.indexOf("__sentryClearDenial") >= 0).length;
  assert.ok(denialClearsAfterOff >= 1,
    "toggling the reader off must clear the capture-host denial memory");

  execCalls.length = 0;
  const onResult = handlers.get("reader:set-enabled")({}, true);
  assert.strictEqual(onResult.readerEnabled, true);
  assert.strictEqual(sandbox.__getBlocked(), false,
    "re-enabling the reader must clear waylandPromptBlocked (a fresh prompt attempt)");
  const denialClearsAfterOn = execCalls.filter((c) => c.indexOf("__sentryClearDenial") >= 0).length;
  assert.ok(denialClearsAfterOn >= 1,
    "re-enabling the reader must clear the capture-host denial memory (__sentryClearDenial)");
  console.log("main.js: reader toggle off/on clears the prompt block + host denial: ok");
}

// --- 4. capture-host.js: a getDisplayMedia failure is logged ---
async function testCaptureHostLogsFailure() {
  const hostSrc = fs.readFileSync(path.join(root, "src", "renderer", "capture-host.js"), "utf8");
  const warns = [];
  const sandbox = {
    window: {},
    navigator: {
      mediaDevices: {
        getDisplayMedia: async () => {
          const err = new Error("share dialog cancelled");
          err.name = "NotAllowedError";
          throw err;
        },
        getUserMedia: async () => { throw new Error("non-portal path"); },
      },
    },
    document: { createElement: () => ({}) },
    OffscreenCanvas: class { getContext() { return null; } },
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    console: { warn: (...args) => { warns.push(args); }, log: () => {}, error: () => {} },
    JSON, Number, String, Uint8Array, Promise, setTimeout, clearTimeout, Date,
  };
  vm.createContext(sandbox);
  vm.runInContext(hostSrc, sandbox);
  const result = await sandbox.window.__sentryGrabFrame("window:portal:0", { keepAlive: false });
  assert.strictEqual(result, null, "a refused portal pick returns null (pause path)");
  assert.ok(warns.length >= 1, "a getDisplayMedia failure must be logged (issue #21 root cause 3)");
  const joined = warns.map((a) => a.join(" ")).join(" ");
  assert.ok(joined.indexOf("NotAllowedError") >= 0, "the log must carry the error name");
  assert.ok(joined.indexOf("share dialog cancelled") >= 0, "the log must carry the error message");
  console.log("capture-host.js: getDisplayMedia failure is logged: ok");
}

(async () => {
  await testReaderToggleClearsDenial();
  await testCaptureHostLogsFailure();
  console.log("# done test_hud21_wayland_pipewire_capture.js");
})();
