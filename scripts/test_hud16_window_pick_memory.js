// SPDX-License-Identifier: GPL-3.0-only
/*
 * GitHub issue #16 regression: the window selection prompt appears twice
 * and is not remembered between launches (v0.1.3).
 *
 * v2 (review fix): ONE approval must cover the capture. On Wayland every
 * desktopCapturer.getSources call is a new portal share dialog that
 * Chromium cannot reuse for the stream - listing first is the first of the
 * two dialogs. The capture host asks the portal via getDisplayMedia
 * instead: the share dialog is the single approval and the frame is
 * grabbed from that same approved session. The desktop's saved
 * screen-share permission (where the portal supports it) grants it
 * without a dialog; a lost or refused permission asks exactly once, and a
 * cancel never loops the prompt. The HUD never captures the whole desktop.
 *
 * Synthetic fixtures only. Covers:
 * - window-memory.js: the remembered pick is a match key only (garbage ->
 *   null, screen: ids rejected); findMatchedSource prefers the remembered
 *   id among CURRENT sources and falls back to the name match; a
 *   whole-desktop row is never returned.
 * - settings-store.js: the pick persists across store instances (relaunch)
 *   and garbage falls back to null.
 * - main.js readerCaptureRound (vm slice): Wayland - a whole launch (many
 *   rounds) opens AT MOST ONE share dialog and NEVER a source listing; a
 *   relaunch with the portal's saved permission opens none; a lost
 *   permission asks once (not twice); a cancel blocks the loop and an
 *   explicit retry asks once more; the picked window's name is reported
 *   back and remembered. X11 - the one-listing + remembered-match path is
 *   unchanged.
 * - main.js defaultGrabSourceFrame (vm slice): the picked window's label
 *   reaches the round.
 * - capture-host.js (real renderer code in a vm): the portal sentinel id
 *   goes through getDisplayMedia (one dialog), keepAlive reuses the
 *   approved session, a refusal is remembered (one chooser per epoch), an
 *   explicit retry asks once more, a whole-desktop (monitor) pick is
 *   rejected without looping, screen: ids are refused up front, and the
 *   non-portal getUserMedia path is unchanged.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const windowMemory = require(path.join(root, "src", "main", "window-memory.js"));
const { createSettingsStore } = require(path.join(root, "src", "main", "settings-store.js"));

// --- window-memory.js: the remembered pick is a match key only ---
{
  const pick = windowMemory.normalizeRememberedWindow({
    name: "Star Citizen",
    id: "window:42:0",
    rememberedAt: 1234,
  });
  assert.deepStrictEqual(pick, { name: "star citizen", id: "window:42:0", rememberedAt: 1234 });
  // Garbage and junk fall back to null (the HUD then asks once).
  assert.strictEqual(windowMemory.normalizeRemembered(null), null);
  assert.strictEqual(windowMemory.normalizeRemembered("junk"), null);
  assert.strictEqual(windowMemory.normalizeRemembered({ name: "   " }), null);
  // A remembered whole-desktop id can never be stored or matched.
  assert.strictEqual(windowMemory.normalizeRememberedWindow({ name: "Star Citizen", id: "screen:0" }), null);
  // findMatchedSource: id fast path, name fallback, never screen:.
  const sources = [
    { id: "screen:0", name: "Entire screen", display_id: "" },
    { id: "window:7", name: "Star Citizen", display_id: "1" },
    { id: "window:9", name: "Star Citizen", display_id: "1" },
  ];
  const byId = windowMemory.findMatchedSource(sources, { name: "star citizen", id: "window:9", rememberedAt: 0 });
  assert.strictEqual(byId.id, "window:9");
  // Stale id -> name fallback.
  const byName = windowMemory.findMatchedSource(sources, { name: "star citizen", id: "window:999", rememberedAt: 0 });
  assert.strictEqual(byName.id, "window:7");
  // A remembered screen: pick can never match (whole-desktop capture stays impossible).
  assert.strictEqual(windowMemory.findMatchedSource(sources, { name: "entire screen", id: "screen:0", rememberedAt: 0 }), null);
  assert.strictEqual(windowMemory.findMatchedSource(sources, null), null);
  assert.strictEqual(windowMemory.findMatchedSource("junk", { name: "star citizen" }), null);
  console.log("window-memory.js: match-key pick + matched source: ok");
}

// --- settings-store.js: the pick survives a relaunch (new store instance) ---
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud-16-"));
  try {
    const store = createSettingsStore({ userDataPath: dir });
    assert.strictEqual(store.loadRememberedWindow(), null);
    const saved = store.saveRememberedWindow({ name: "Star Citizen", id: "window:42:0", rememberedAt: 55 });
    assert.deepStrictEqual(saved, { name: "star citizen", id: "window:42:0", rememberedAt: 55 });
    // A second store instance over the same file = an HUD relaunch.
    const relaunched = createSettingsStore({ userDataPath: dir });
    assert.deepStrictEqual(relaunched.loadRememberedWindow(), { name: "star citizen", id: "window:42:0", rememberedAt: 55 });
    assert.deepStrictEqual(relaunched.load().rememberedWindow, { name: "star citizen", id: "window:42:0", rememberedAt: 55 });
    // Garbage in the file -> null (the HUD asks once, the normal behavior).
    fs.writeFileSync(path.join(dir, "sentry-hud-settings.json"), JSON.stringify({ rememberedWindow: { id: "screen:0", name: "" } }), "utf8");
    assert.strictEqual(createSettingsStore({ userDataPath: dir }).loadRememberedWindow(), null);
    // clearRememberedWindow drops it.
    const cleared = relaunched.clearRememberedWindow();
    assert.strictEqual(cleared, null);
    assert.strictEqual(createSettingsStore({ userDataPath: dir }).loadRememberedWindow(), null);
    console.log("settings-store.js: remembered pick persists across relaunch: ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// --- main.js readerCaptureRound (vm slice): one approval covers the capture ---
async function testReaderCaptureRound() {
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("// --- real window capture (HUD-2 correction) ---");
  const end = mainSrc.indexOf("function stopReaderRounds()");
  assert.ok(start > 0 && end > start, "capture-round block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const captureLib = require(path.join(root, "src", "main", "capture-round.js"));
  const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
  const supervisorMod = require(path.join(root, "src", "main", "reader-supervisor.js"));
  const confirm = require(path.join(root, "src", "renderer", "iris-reader", "confirm.js"));

  const frameBytes = new Uint8Array(64 * 64 * 3);
  for (let i = 0; i < frameBytes.length; i++) frameBytes[i] = (i * 23) & 0xff;
  const FRAME = { bytes: frameBytes, width: 64, height: 64 };
  const PORTAL_ID = "window:portal:0";

  // The Wayland portal, modeled on the real behavior: every
  // desktopCapturer.getSources call is a NEW portal session = one share
  // dialog, and the returned id cannot be reused for the stream (that is
  // the double prompt). getDisplayMedia is the single-dialog capture: one
  // share dialog unless the portal's saved screen-share permission
  // (savedPermission, where the desktop supports it) grants it dialogless.
  function makePortal(opts) {
    const o = opts || {};
    const portal = {
      dialogCount: 0,
      savedPermission: Boolean(o.savedPermission),
      refuse: Boolean(o.refuse),
      approvedName: "Star Citizen",
      getSources: async () => {
        portal.dialogCount += 1; // a listing IS a share dialog on Wayland
        return [{ id: PORTAL_ID, name: "Window picked in share dialog" }];
      },
    };
    return portal;
  }

  // The capture host, modeled the way production does it: a sentinel id
  // goes through the portal (one dialog unless savedPermission); a real
  // window id is grabbed directly (no portal on X11/Windows); the approved
  // stream is kept alive across rounds (no further dialogs); screen: ids
  // are never grabbed; a refused or declined pick returns null.
  function makeHost(portal, grabbedIds) {
    let live = null;
    const host = {
      grabSourceFrame: async ({ sourceId }) => {
        const id = String(sourceId || "");
        grabbedIds.push(id);
        if (/^screen:/i.test(id)) return null; // whole desktop is never grabbed
        if (live && live.id === id) {
          return Object.assign({}, FRAME, { label: portal.approvedName });
        }
        live = null;
        if (/^window:portal:/i.test(id)) {
          if (!portal.savedPermission) portal.dialogCount += 1; // the share dialog opens
          if (portal.refuse) return null; // ...and the user cancels it
          live = { id };
          return Object.assign({}, FRAME, { label: portal.approvedName });
        }
        live = { id };
        return Object.assign({}, FRAME);
      },
      stop: () => { live = null; },
    };
    return host;
  }

  function makeSandbox(opts) {
    const o = opts || {};
    const portal = o.portal || makePortal({});
    let getSourcesCalls = 0;
    const grabbedIds = [];
    const host = makeHost(portal, grabbedIds);
    const savedPicks = [];
    const cleared = { count: 0 };
    const supervisor = supervisorMod.createReaderSupervisor({
      confirm,
      policy: new confirm.ReadPolicy(),
      backoff: capturePolicy,
    });
    const sandbox = {
      captureLib,
      capturePolicy,
      windowMemory,
      IS_WAYLAND: Boolean(o.isWayland),
      readerSourceId: null,
      waylandPromptBlocked: Boolean(o.promptBlocked),
      readerCaptureNotice: null,
      rememberedWindow: o.rememberedWindow || null,
      settingsStore: {
        saveRememberedWindow: (pick) => { savedPicks.push(pick); return pick; },
        clearRememberedWindow: () => { cleared.count += 1; return null; },
      },
      readerRoundInFlight: false,
      supervisor,
      readerTimer: null,
      readerEnabled: true,
      readerRound: () => ({ tags: [] }),
      captureDeps: {
        desktopCapturer: {
          getSources: async () => {
            getSourcesCalls += 1;
            if (o.sourcesThrow) throw new Error("portal refused");
            return o.sources || [
              { id: "screen:0", name: "Entire screen", display_id: "" },
              { id: "window:42", name: "Star Citizen", display_id: "1" },
            ];
          },
        },
        grabSourceFrame: host.grabSourceFrame,
        irisReader: null,
      },
      defaultGrabSourceFrame: null,
      desktopCapturer: null,
      path: require("path"),
      fs,
      __dirname: path.join(root, "src", "main"),
      requireIrisReaderModule: () => require(path.join(root, "src", "renderer", "iris-reader", "iris-reader.js")),
      IRIS_WASM_PATH: path.join(root, "src", "renderer", "iris-reader", "iris.wasm"),
      Promise, Math, console, Buffer,
    };
    vm.createContext(sandbox);
    // The block's own `const captureDeps` reads the module-scope
    // desktopCapturer binding at slice time; seed the sandbox global with
    // the synthetic capturer so the slice's captureDeps gets it (X11 path).
    // The production default grab would construct a real BrowserWindow in
    // the vm; point captureDeps.grabSourceFrame at the modelled host
    // (same pattern as the existing readerCaptureRound tests).
    sandbox.desktopCapturer = sandbox.captureDeps.desktopCapturer;
    sandbox.__recorderGrab = host.grabSourceFrame;
    vm.runInContext(block, sandbox);
    vm.runInContext(
      "this.readerCaptureRound = readerCaptureRound;" +
      "this.defaultGrabSourceFrame = defaultGrabSourceFrame;" +
      "this.__deps = captureDeps;" +
      "this.__getRemembered = () => rememberedWindow;" +
      "this.__getSourceId = () => readerSourceId;" +
      "this.__setBlocked = (v) => { waylandPromptBlocked = Boolean(v); };" +
      "this.__stopHost = () => { readerSourceId = null; };" +
      "captureDeps.grabSourceFrame = __recorderGrab;",
      sandbox);
    return {
      sandbox, portal, host,
      stats: {
        getSourcesCalls: () => getSourcesCalls,
        grabbedIds, savedPicks, cleared,
      },
    };
  }

  // W1. One launch = at most ONE share dialog, and NEVER a source listing.
  // (The old code listed first - a dialog - then grabbed - a second
  // dialog.) The frame comes from the one approved session, and the pick
  // (the picked window's name) is remembered.
  {
    const { sandbox, portal, stats } = makeSandbox({ isWayland: true, portal: makePortal({ savedPermission: false }) });
    await sandbox.readerCaptureRound();
    await sandbox.readerCaptureRound();
    await sandbox.readerCaptureRound();
    assert.strictEqual(portal.dialogCount, 1, "a whole launch must open exactly one share dialog");
    assert.strictEqual(stats.getSourcesCalls(), 0, "Wayland must not list sources (a listing is a dialog)");
    assert.strictEqual(stats.grabbedIds.length, 3, "every round must get a frame from the approved session");
    for (const id of stats.grabbedIds) {
      assert.ok(/^window:portal:/.test(id), "only the portal sentinel is grabbed, never a real window or the desktop");
    }
    assert.strictEqual(stats.savedPicks.length, 1, "the approved pick is remembered");
    assert.strictEqual(stats.savedPicks[0].name, "star citizen", "the picked window's name is remembered");
    assert.strictEqual(sandbox.__getRemembered().name, "star citizen");
  }

  // W2. Relaunch with the portal's saved screen-share permission (where the
  // desktop supports it): granted without a dialog.
  {
    const { sandbox, portal } = makeSandbox({
      isWayland: true,
      portal: makePortal({ savedPermission: true }),
      rememberedWindow: { name: "star citizen", id: PORTAL_ID, rememberedAt: 1 },
    });
    await sandbox.readerCaptureRound();
    await sandbox.readerCaptureRound();
    assert.strictEqual(portal.dialogCount, 0, "the saved permission must grant without a dialog");
    assert.ok(sandbox.__getRemembered(), "the remembered pick survives the relaunch");
  }

  // W3. Relaunch with the saved permission GONE: ask exactly once (the old
  // code asked twice), never list.
  {
    const { sandbox, portal, stats } = makeSandbox({
      isWayland: true,
      portal: makePortal({ savedPermission: false }),
      rememberedWindow: { name: "star citizen", id: PORTAL_ID, rememberedAt: 1 },
    });
    await sandbox.readerCaptureRound();
    await sandbox.readerCaptureRound();
    assert.strictEqual(portal.dialogCount, 1, "a lost permission asks exactly once, not twice");
    assert.strictEqual(stats.getSourcesCalls(), 0);
    assert.strictEqual(stats.savedPicks.length, 1, "the re-approved pick is remembered again");
  }

  // W4. Cancel: the saved pick is cleared, the prompt must NOT loop, and an
  // explicit retry asks exactly once more.
  {
    const { sandbox, portal, stats } = makeSandbox({
      isWayland: true,
      portal: makePortal({ savedPermission: false, refuse: true }),
      rememberedWindow: { name: "star citizen", id: PORTAL_ID, rememberedAt: 1 },
    });
    await sandbox.readerCaptureRound();
    assert.strictEqual(stats.savedPicks.length, 0, "a refused pick must not be saved");
    assert.strictEqual(stats.cleared.count, 1, "a refused pick must clear the saved pick");
    assert.strictEqual(sandbox.__getRemembered(), null, "the in-memory pick must be dropped");
    await sandbox.readerCaptureRound();
    await sandbox.readerCaptureRound();
    assert.strictEqual(portal.dialogCount, 1, "after a cancel the prompt must not loop");
    // Explicit retry (reader:retry-capture semantics): the guard is reset
    // and the dead stream dropped, then the portal is asked again - exactly
    // one more dialog.
    portal.refuse = false;
    sandbox.__setBlocked(false);
    sandbox.__stopHost();
    await sandbox.readerCaptureRound();
    assert.strictEqual(portal.dialogCount, 2, "an explicit retry must ask exactly once more");
    assert.ok(stats.savedPicks.length >= 1, "the retried pick is remembered");
  }

  // W5. The whole desktop is never grabbed, on any path.
  {
    const portal = makePortal({});
    const host = makeHost(portal, []);
    assert.strictEqual(await host.grabSourceFrame({ sourceId: "screen:0" }), null, "the whole desktop is never grabbed");
    assert.strictEqual(portal.dialogCount, 0, "grabbing the desktop must not open a dialog");
  }

  // X1. X11 (no portal): the one-listing + policy-pick path is unchanged,
  // and the pick is remembered.
  {
    const { sandbox, stats } = makeSandbox({});
    await sandbox.readerCaptureRound();
    assert.strictEqual(stats.grabbedIds[0], "window:42", "the round must grab the picked window");
    assert.strictEqual(stats.getSourcesCalls(), 1, "one listing per round");
    assert.strictEqual(stats.savedPicks.length, 1, "the pick must be remembered");
    assert.strictEqual(stats.savedPicks[0].name, "star citizen");
    assert.strictEqual(stats.savedPicks[0].id, "window:42");
  }

  // X2. X11 relaunch with a remembered pick whose id still appears:
  // restored from the same one listing (no chooser fallback).
  {
    const { sandbox, stats } = makeSandbox({
      rememberedWindow: { name: "star citizen", id: "window:42", rememberedAt: 1 },
      sources: [
        { id: "screen:0", name: "Entire screen", display_id: "" },
        { id: "window:42", name: "Star Citizen", display_id: "1" },
      ],
    });
    await sandbox.readerCaptureRound();
    assert.deepStrictEqual(stats.grabbedIds, ["window:42"], "the restored pick must be grabbed");
    assert.strictEqual(stats.getSourcesCalls(), 1, "restoring must reuse the one listing");
    assert.strictEqual(stats.savedPicks[0].id, "window:42");
    assert.ok(stats.savedPicks[0].rememberedAt >= 1);
  }

  // X3. X11 stale remembered id: name fallback within the SAME listing,
  // never a screen: row.
  {
    const { sandbox, stats } = makeSandbox({
      rememberedWindow: { name: "star citizen", id: "window:gone", rememberedAt: 1 },
      sources: [
        { id: "screen:0", name: "Entire screen", display_id: "" },
        { id: "window:77", name: "Star Citizen", display_id: "1" },
      ],
    });
    await sandbox.readerCaptureRound();
    assert.deepStrictEqual(stats.grabbedIds, ["window:77"], "a stale id must fall back to the name match");
    assert.strictEqual(stats.getSourcesCalls(), 1);
  }

  // X4. X11 remembered pick no longer listed: the policy fallback picks
  // from the SAME listing (one listing).
  {
    const { sandbox, stats } = makeSandbox({
      rememberedWindow: { name: "not-listed", id: "window:42", rememberedAt: 1 },
      sources: [
        { id: "screen:0", name: "Entire screen", display_id: "" },
        { id: "window:42", name: "Star Citizen", display_id: "1" },
      ],
    });
    await sandbox.readerCaptureRound();
    assert.deepStrictEqual(stats.grabbedIds, ["window:42"]);
    assert.strictEqual(stats.getSourcesCalls(), 1, "the fallback must reuse the round's listing");
    assert.strictEqual(stats.savedPicks.length, 1);
  }

  // X5. defaultGrabSourceFrame (the production decode path) must pass the
  // picked window's label to the round so the pick can be remembered.
  {
    const { sandbox } = makeSandbox({});
    const b64 = Buffer.from(frameBytes).toString("base64");
    const rawPayload = JSON.stringify({ width: 64, height: 64, data: b64, label: "Star Citizen" });
    vm.runInContext(
      "captureHostWindow = { isDestroyed: () => false, webContents: { executeJavaScript: async () => " +
      JSON.stringify(rawPayload) + " } };" +
      "captureHostReady = Promise.resolve();",
      sandbox);
    const frame = await sandbox.defaultGrabSourceFrame({ sourceId: PORTAL_ID });
    assert.ok(frame && frame.bytes, "the production grab must return a frame");
    assert.strictEqual(frame.bytes.length, 64 * 64 * 3);
    assert.strictEqual(frame.label, "Star Citizen", "the picked window's name must reach the round");
  }
  console.log("readerCaptureRound: one approval covers the capture: ok");
}

// --- capture-host.js (real renderer code): the portal single-dialog path ---
async function testCaptureHostPortal() {
  const hostSrc = fs.readFileSync(path.join(root, "src", "renderer", "capture-host.js"), "utf8");
  const rgba = new Uint8Array(8 * 4 * 4).fill(99);
  let portalDialogs = 0;
  const state = {
    dialogless: false,   // the portal's saved permission grants without a dialog
    refuse: false,       // the user cancels the share dialog
    displaySurface: "window",
    label: "Star Citizen",
    trackStopped: 0,
  };
  const track = {
    readyState: "live",
    get label() { return state.label; },
    getSettings: () => ({ displaySurface: state.displaySurface }),
    stop: () => { state.trackStopped += 1; track.readyState = "ended"; },
    addEventListener: () => {},
  };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const videoStub = { muted: false, srcObject: null, videoWidth: 8, videoHeight: 4, play: async () => {} };
  const winStub = {};
  const sandbox = {
    window: winStub,
    navigator: {
      mediaDevices: {
        getDisplayMedia: async () => {
          if (!state.dialogless) portalDialogs += 1;
          if (state.refuse) throw new Error("NotAllowedError: share dialog cancelled");
          track.readyState = "live";
          return stream;
        },
        getUserMedia: async () => { throw new Error("non-portal path is covered by the other section"); },
      },
    },
    document: { createElement: () => videoStub },
    OffscreenCanvas: class {
      constructor(w, h) { this.width = w; this.height = h; }
      getContext() {
        return {
          drawImage: () => {},
          getImageData: (_x, _y, w, h) => ({ data: rgba.slice(0, w * h * 4) }),
        };
      }
    },
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    JSON, Number, String, Uint8Array, Promise, setTimeout, clearTimeout, console,
  };
  vm.createContext(sandbox);
  vm.runInContext(hostSrc, sandbox);

  // screen: ids are refused up front, no dialog at all.
  assert.strictEqual(await winStub.__sentryGrabFrame("screen:0", { keepAlive: true }), null, "the whole desktop is never grabbed");
  assert.strictEqual(portalDialogs, 0);

  // First portal grab: exactly ONE share dialog; the frame comes from that
  // approved session and reports the picked window's name.
  const frame = await winStub.__sentryGrabFrame("window:portal:0", { keepAlive: true, binary: true });
  assert.ok(frame && frame.bytes instanceof Uint8Array, "the portal grab must return a frame");
  assert.strictEqual(frame.label, "Star Citizen", "the picked window's name must be reported");
  assert.strictEqual(portalDialogs, 1, "the first portal grab opens exactly one share dialog");

  // keepAlive reuse: later rounds reuse the approved session - no second
  // dialog (the double prompt this issue fixes).
  assert.ok(await winStub.__sentryGrabFrame("window:portal:0", { keepAlive: true, binary: true }));
  assert.strictEqual(portalDialogs, 1, "keepAlive must reuse the approved session");
  winStub.__sentryStopCapture();

  // A cancelled share dialog: the dialog opens once (the user cancels it),
  // later rounds in the epoch must NOT open another (denial memory), never
  // a loop; an explicit retry/stop re-arms and asks exactly once.
  state.refuse = true;
  assert.strictEqual(await winStub.__sentryGrabFrame("window:portal:0", { keepAlive: true }), null);
  assert.strictEqual(portalDialogs, 2, "a cancelled dialog opens once");
  assert.strictEqual(await winStub.__sentryGrabFrame("window:portal:0", { keepAlive: true }), null);
  assert.strictEqual(portalDialogs, 2, "a cancelled dialog must not re-open every round");
  winStub.__sentryClearDenial();
  state.refuse = false;
  assert.ok(await winStub.__sentryGrabFrame("window:portal:0", { keepAlive: true }), "after an explicit retry the portal must be asked again");
  assert.strictEqual(portalDialogs, 3, "an explicit retry must ask exactly once");
  winStub.__sentryStopCapture();

  // A whole-desktop (monitor) pick: it is chosen in one share dialog, then
  // rejected, the stream is stopped, and the pick does not loop the dialog
  // (the HUD never captures the screen).
  state.displaySurface = "monitor";
  state.label = "Screen";
  const beforeMonitor = portalDialogs;
  assert.strictEqual(await winStub.__sentryGrabFrame("window:portal:0", { keepAlive: true }), null, "a monitor pick must be rejected");
  assert.strictEqual(portalDialogs, beforeMonitor + 1, "the monitor pick is chosen in one share dialog");
  assert.ok(state.trackStopped >= 1, "the rejected stream must be stopped");
  assert.strictEqual(await winStub.__sentryGrabFrame("window:portal:0", { keepAlive: true }), null, "a rejected pick must not loop the dialog");
  assert.strictEqual(portalDialogs, beforeMonitor + 1, "the whole-desktop rejection must not open another dialog");
  console.log("capture-host.js: portal single-dialog path + whole-desktop guard: ok");
}

// --- capture-host.js (real renderer code): non-portal path unchanged ---
async function testCaptureHostDenialMemory() {
  const hostSrc = fs.readFileSync(path.join(root, "src", "renderer", "capture-host.js"), "utf8");
  const rgba = new Uint8Array(8 * 4 * 4).fill(99);
  let getUserMediaCalls = 0;
  let mode = "deny"; // "deny" | "allow"
  const track = {
    readyState: "live",
    stop: () => { track.readyState = "ended"; },
    addEventListener: () => {},
  };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const videoStub = { muted: false, srcObject: null, videoWidth: 8, videoHeight: 4, play: async () => {} };
  const winStub = {};
  const sandbox = {
    window: winStub,
    navigator: {
      mediaDevices: {
        getUserMedia: async () => {
          getUserMediaCalls += 1;
          if (mode === "deny") throw new Error("permission denied");
          track.readyState = "live";
          return stream;
        },
      },
    },
    document: { createElement: () => videoStub },
    OffscreenCanvas: class {
      constructor(w, h) { this.width = w; this.height = h; }
      getContext() {
        return {
          drawImage: () => {},
          getImageData: (_x, _y, w, h) => ({ data: rgba.slice(0, w * h * 4) }),
        };
      }
    },
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    JSON, Number, String, Uint8Array, Promise, setTimeout, clearTimeout, console,
  };
  vm.createContext(sandbox);
  vm.runInContext(hostSrc, sandbox);

  // A refused capture opens the chooser once; later rounds must NOT open
  // another chooser for the same source (the prompt-loop defect).
  assert.strictEqual(await winStub.__sentryGrabFrame("window:9", { keepAlive: true }), null);
  assert.strictEqual(getUserMediaCalls, 1);
  assert.strictEqual(await winStub.__sentryGrabFrame("window:9", { keepAlive: true }), null);
  assert.strictEqual(await winStub.__sentryGrabFrame("window:9", { keepAlive: true }), null);
  assert.strictEqual(getUserMediaCalls, 1, "a denied source must not re-open the chooser every round");
  // A different source is still allowed to ask once (its own epoch).
  assert.strictEqual(await winStub.__sentryGrabFrame("window:10", { keepAlive: true }), null);
  assert.strictEqual(getUserMediaCalls, 2);
  // An explicit retry/stop clears the denial memory: the next round asks
  // again, and this time the permission is granted.
  mode = "allow";
  winStub.__sentryClearDenial();
  const frame = await winStub.__sentryGrabFrame("window:9", { keepAlive: true });
  assert.ok(frame, "after an explicit retry the source must be capturable again");
  assert.strictEqual(getUserMediaCalls, 3);
  // keepAlive reuse: no further getUserMedia while the stream lives.
  assert.ok(await winStub.__sentryGrabFrame("window:9", { keepAlive: true }));
  assert.strictEqual(getUserMediaCalls, 3, "keepAlive must reuse the approved session");
  console.log("capture-host.js: one chooser per approval epoch after a refusal: ok");
}

(async () => {
  await testReaderCaptureRound();
  await testCaptureHostPortal();
  await testCaptureHostDenialMemory();
  console.log("# done test_hud16_window_pick_memory.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
