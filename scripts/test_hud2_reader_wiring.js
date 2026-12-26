// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-2 (ticket 1413): reader wiring tests.
 *
 * Synthetic fixtures only. Covers:
 * - the overlay host page's tag payload handling (src/renderer/overlay.js:
 *   applyTagsPayload drops junk, repaints through the overlay module),
 * - the overlay preload bridge exposes sentryHud.onTags on hud:tags,
 *   sentryHud.onWidgetSettings on hud:widget-settings (HUD-3) and
 *   sentryHud.onMode/exitInteract for HUD-4 (ticket 1415) and nothing else
 *   (src/preload/overlay-preload.js),
 * - main.js reader wiring seams: readerRound feeds the supervisor and
 *   pushes tags to the overlay window; syncReaderState applies the capture
 *   policy (idle -> stop+unload, waiting -> pause, capturing -> rounds,
 *   running-but-behind/minimized -> pause, exclusive fullscreen -> the
 *   policy notice is recorded for reader:state).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

// --- overlay.js tag payload handling (vm with a stub DOM + stub ui) ---
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  let rendered = null;
  const stage = { id: "hud-stage" };
  const ui = {
    render(_stage, payload) { rendered = payload; return (payload.tags || []).length; },
  };
  let tagsHandler = null;
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ui },
      sentryHud: { onTags: (cb) => { tagsHandler = cb; } },
      innerWidth: 1920,
      innerHeight: 1080,
      addEventListener: () => {},
    },
    document: {
      body: { setAttribute: () => {} },
      getElementById: (id) => (id === "hud-stage" ? stage : null),
    },
    console,
  };
  // HUD-5: overlay.js reads the account status model from the global
  // SentryHudAuth UMD module (loaded by overlay.html before it).
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);
  // Initial paint: empty payload.
  assert.ok(rendered && Array.isArray(rendered.tags) && rendered.tags.length === 0);
  // A tags payload through the bridge.
  tagsHandler({ tags: [
    { id: "synthpilota", display: "SynthPilotA", x: 0.5, y: 0.25 },
    { id: "synthpilota", display: "SynthPilotA", x: "0.4", y: "0.3" }, // numeric strings pass
    { display: "" },                      // junk: empty display
    { display: "SynthPilotB", x: "abc" }, // junk: non-finite x
    { x: 0.1, y: 0.2 },                   // junk: missing display
    null,
  ] });
  assert.strictEqual(rendered.tags.length, 2);
  assert.strictEqual(rendered.tags[0].display, "SynthPilotA");
  assert.strictEqual(rendered.tags[1].display, "SynthPilotA");
  // A junk payload clears the stage but never throws.
  tagsHandler(null);
  assert.strictEqual(rendered.tags.length, 0);
  console.log("overlay.js: tag payload handling: ok");
}

// --- preload bridge: onTags on hud:tags + onWidgetSettings (HUD-3) +
//     onMode/exitInteract (HUD-4) + moveWidget (HUD-4 correction) +
//     onAccount (HUD-5) only ---
{
  const preloadSrc = fs.readFileSync(path.join(root, "src", "preload", "overlay-preload.js"), "utf8");
  let exposed = null;
  const channels = [];
  const invokes = [];
  const sandbox = {
    require: (name) => {
      if (name === "electron") {
        return {
          contextBridge: { exposeInMainWorld: (key, api) => { exposed = { key, api }; } },
          ipcRenderer: {
            on: (channel, _cb) => { channels.push(channel); },
            invoke: (channel) => { invokes.push(channel); return Promise.resolve({ mode: "play" }); },
          },
        };
      }
      throw new Error("unexpected require: " + name);
    },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(preloadSrc, sandbox);
  assert.ok(exposed && exposed.key === "sentryHud");
  // HUD-3 added onWidgetSettings (hud:widget-settings); HUD-4 added
  // onMode (hud:mode) + exitInteract (hud:exit-interact) alongside onTags;
  // the HUD-4 correction added moveWidget (hud:widget-move); HUD-5 added
  // onAccount (hud:account, read-only status) and the HUD-5 correction
  // added onDeviceSignIn (hud:device-signin). Issue #29 added openProfile
  // (profile:open) for the profile viewer window.
  assert.deepStrictEqual(Object.keys(exposed.api), ["onTags", "onWidgetSettings", "onMode", "exitInteract", "moveWidget", "setListTableView", "onAccount", "onDeviceSignIn", "openReport", "openLookup", "openProfile", "requestOverlayKeyboard", "onContactLists"]);
  // The onTags callback registers exactly one listener, on hud:tags.
  assert.deepStrictEqual(channels, []); // nothing registers until onTags runs
  exposed.api.onTags(() => {});
  assert.deepStrictEqual(channels, ["hud:tags"]);
  // The onWidgetSettings callback registers on hud:widget-settings.
  exposed.api.onWidgetSettings(() => {});
  // HUD-4: the mode callback registers on hud:mode.
  exposed.api.onMode(() => {});
  assert.deepStrictEqual(channels, ["hud:tags", "hud:widget-settings", "hud:mode"]);
  // HUD-4: the exit action invokes exactly the exit channel.
  exposed.api.exitInteract();
  assert.deepStrictEqual(invokes, ["hud:exit-interact"]);
  // HUD-5: the account callback registers on hud:account (read-only).
  exposed.api.onAccount(() => {});
  assert.deepStrictEqual(channels, ["hud:tags", "hud:widget-settings", "hud:mode", "hud:account"]);
  // HUD-4 correction: the drag report invokes the widget-move channel.
  exposed.api.moveWidget({ id: "t1", x: 0.4, y: 0.6 });
  assert.deepStrictEqual(invokes, ["hud:exit-interact", "hud:widget-move"]);
  console.log("overlay-preload.js: narrow bridge: ok");
}

// --- main.js wiring seams (vm slice of the reader block) ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // Slice the reader wiring block: from the HUD-2 marker comment to the
  // first ipcMain.handle call. It references module-scope state and the
  // pure helpers; bind those in the sandbox.
  const start = mainSrc.indexOf("// --- HUD-2: reader on/off + capture rounds");
  const end = mainSrc.indexOf('ipcMain.handle("reader:set-enabled"');
  assert.ok(start > 0 && end > start, "reader wiring block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const confirm = require(path.join(root, "src", "renderer", "iris-reader", "confirm.js"));
  const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
  const supervisorMod = require(path.join(root, "src", "main", "reader-supervisor.js"));

  let sent = null;
  const overlayWindow = {
    isDestroyed: () => false,
    webContents: { send: (_channel, payload) => { sent = payload; } },
  };
  const sandbox = {
    FOLLOW_POLL_MS: 1500,
    READER_POLL_MS: 250,
    readerEnabled: false,
    readerTimer: null,
    readerUnloaded: true,
    readerRoundInFlight: false,
    readerDelayMs: 0,
    readerSourceId: null,
    // Issue #16: the round block reads these module-scope bindings.
    rememberedWindow: null,
    settingsStore: null,
    windowMemory: require(path.join(root, "src", "main", "window-memory.js")),
    readerFullscreenNotice: null,
    readerCaptureState: "idle",
    lastTags: [],
    supervisor: supervisorMod.createReaderSupervisor({
      confirm,
      policy: new confirm.ReadPolicy(),
      backoff: capturePolicy,
    }),
    overlayWindow,
    capturePolicy,
    captureLib: require(path.join(root, "src", "main", "capture-round.js")),
    // HUD-3: unloadReader resets the citizen lookup clients; the slice of
    // the reader block reads this module-scope binding, so the sandbox must
    // seed it (a real Map, empty - the reset loop is a no-op over nothing).
    lookupClients: new Map(),
    desktopCapturer: null,
    controlWindow: null,
    // The merged slice also contains the HUD-2 capture block, whose
    // IRIS_WASM_PATH const evaluates path.join(__dirname, ...) at slice
    // load time; seed both.
    path: require("path"),
    fs: require("fs"),
    __dirname: path.join(root, "src", "main"),
    setInterval: () => 1, // never actually fire in the test
    clearInterval: () => {},
    Math,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  // Expose the block's functions.
  vm.runInContext("this.readerRound = readerRound; this.syncReaderState = syncReaderState; this.unloadReader = unloadReader; this.applyReaderDecision = applyReaderDecision; this.readerCaptureRound = readerCaptureRound;", sandbox);

  // readerRound with a frame and a reply: tags are pushed to the overlay.
  const frame = new Uint8Array(64 * 64 * 3);
  const reply = { type: "result", items: [{ name: "SynthPilotA", x: 32, y: 32, w: 8, h: 2 }] };
  const r1 = sandbox.readerRound(frame, reply, { width: 64, height: 64 });
  assert.ok(Array.isArray(r1.tags));
  assert.ok(sent && Array.isArray(sent.tags), "readerRound must push tags to the overlay window");
  // No frame: pause path, no tags.
  const r2 = sandbox.readerRound(null, null, null);
  assert.deepStrictEqual(r2.tags, []);
  assert.deepStrictEqual(sent.tags, []);

  // syncReaderState: idle stops rounds and unloads; capturing starts rounds;
  // waiting pauses. The not-in-front pause: a running game that is NOT the
  // frontmost window (or is minimized) must pause reading too.
  const idle = sandbox.syncReaderState({ readerEnabled: false, gameFound: false, windowCaptureAvailable: true });
  assert.strictEqual(idle.state, "idle");
  assert.strictEqual(sandbox.readerUnloaded, true);
  const capturing = sandbox.syncReaderState({ readerEnabled: true, gameFound: true, gameInFront: true, windowCaptureAvailable: true });
  assert.strictEqual(capturing.state, "capturing");
  assert.strictEqual(sandbox.readerUnloaded, false);
  const waiting = sandbox.syncReaderState({ readerEnabled: true, gameFound: false, windowCaptureAvailable: true });
  assert.strictEqual(waiting.state, "waiting");
  assert.strictEqual(sandbox.readerUnloaded, true, "pause must unload the reader");
  // Running but behind another window: pause (the review item).
  const behind = sandbox.syncReaderState({ readerEnabled: true, gameFound: true, gameInFront: false, windowCaptureAvailable: true });
  assert.strictEqual(behind.state, "waiting", "running-but-behind must pause");
  assert.strictEqual(sandbox.readerUnloaded, true, "pause must unload the reader");
  // Running but minimized: pause.
  const minimized = sandbox.syncReaderState({ readerEnabled: true, gameFound: true, gameInFront: true, gameHidden: true, windowCaptureAvailable: true });
  assert.strictEqual(minimized.state, "waiting", "minimized game must pause");
  // Exclusive fullscreen: the policy notice is recorded for reader:state.
  const fsDecision = sandbox.syncReaderState({ readerEnabled: true, gameFound: true, gameInFront: true, exclusiveFullscreen: true, windowCaptureAvailable: true });
  assert.strictEqual(fsDecision.state, "fullscreen-blocked");
  assert.ok(fsDecision.notice && fsDecision.notice.includes("exclusive fullscreen"));
  vm.runInContext("this.__notice = readerFullscreenNotice; this.__state = readerCaptureState;", sandbox);
  assert.strictEqual(sandbox.__state, "fullscreen-blocked");
  assert.ok(sandbox.__notice && sandbox.__notice.includes("exclusive fullscreen"), "the fullscreen notice must be kept for reader:state");
  // Back to capturing clears the notice.
  sandbox.syncReaderState({ readerEnabled: true, gameFound: true, gameInFront: true, windowCaptureAvailable: true });
  vm.runInContext("this.__notice = readerFullscreenNotice;", sandbox);
  assert.strictEqual(sandbox.__notice, null);
  console.log("main.js: reader wiring seams: ok");
}

console.log("# done test_hud2_reader_wiring.js");
