// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-2 correction 2 (ticket 1413): production capture/reader/notice tests.
 *
 * Synthetic fixtures only. Covers the four review items at 959b46d:
 * - the PRODUCTION frame grab (main.js defaultGrabSourceFrame) drives the
 *   hidden capture-host window and the capture-host page script
 *   (getUserMedia -> OffscreenCanvas -> base64 RGB24) is exercised with
 *   stubs; "screen:" ids are rejected (whole-desktop capture is never used);
 * - the READER LOAD: ensureIrisReader assigns the ported IrisReader to
 *   captureDeps.irisReader when the wasm artifact exists, and stays on the
 *   pause path when it does not; unloadReader stops the loaded instance;
 * - the VISIBLE FULLSCREEN NOTICE: main.js pushes the reader state (with
 *   the policy notice) to the control window on every decision, and
 *   settings.js shows that notice in the control window;
 * - the in-front check with the overlay above the game: the stacking order
 *   comes from xprop _NET_CLIENT_LIST_STACKING and the SENTRY-HUD overlay
 *   window itself is ignored.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
const captureBlockStart = mainSrc.indexOf("// --- real window capture (HUD-2 correction) ---");
const captureBlockEnd = mainSrc.indexOf("function startReaderRounds()");
assert.ok(captureBlockStart > 0 && captureBlockEnd > captureBlockStart, "capture block must be found in main.js");
const captureBlock = mainSrc.slice(captureBlockStart, captureBlockEnd);

// Build a vm sandbox running the real main.js capture block. The block
// declares its own captureDeps const, so the object is exposed after the
// run (never through the host sandbox object). wasmPathOverride points the
// wasm existence check at a fixture file so both load paths are testable.
function makeCaptureSandbox(extra) {
  const sandbox = Object.assign({
    path,
    fs,
    Buffer,
    Uint8Array,
    Promise,
    JSON,
    console,
    __dirname: path.join(root, "src", "main"),
    sandboxRequireIrisReaderModule: () => require(path.join(root, "src", "renderer", "iris-reader", "iris-reader.js")),
  }, extra || {});
  vm.createContext(sandbox);
  const wasmLiteral = sandbox.__wasmPathOverride
    ? JSON.stringify(sandbox.__wasmPathOverride)
    : 'path.join(__dirname, "..", "renderer", "iris-reader", "iris.wasm")';
  const blockSrc = captureBlock
    .replace(
      /const IRIS_WASM_PATH = [^;]+;/,
      "const IRIS_WASM_PATH = " + wasmLiteral + ";")
    .replace(
      /const requireIrisReaderModule = [^;]+;/,
      "const requireIrisReaderModule = sandboxRequireIrisReaderModule;");
  if (sandbox.__wasmPathOverride) {
    assert.ok(blockSrc.includes(wasmLiteral), "wasm path override must apply");
  }
  vm.runInContext(blockSrc, sandbox);
  vm.runInContext(
    "this.defaultGrabSourceFrame = defaultGrabSourceFrame;" +
    "this.ensureIrisReader = ensureIrisReader;" +
    "this.__deps = captureDeps;" +
    "this.__setHost = (w, ready) => { captureHostWindow = w; captureHostReady = ready || Promise.resolve(); };",
    sandbox);
  return sandbox;
}
// --- production grab: main.js defaultGrabSourceFrame over a stubbed host ---
async function testProductionGrab() {
  const frameBytes = new Uint8Array(32 * 24 * 3);
  for (let i = 0; i < frameBytes.length; i++) frameBytes[i] = (i * 29) & 0xff;
  const b64 = Buffer.from(frameBytes).toString("base64");
  const grabPayload = JSON.stringify({ width: 32, height: 24, data: b64 });

  let executed = null;
  const goodHost = {
    isDestroyed: () => false,
    webContents: {
      executeJavaScript: async (code) => { executed = code; return grabPayload; },
    },
  };
  const sandbox = makeCaptureSandbox();
  sandbox.__setHost(goodHost);

  const frame = await sandbox.defaultGrabSourceFrame({ sourceId: "window:7" });
  assert.ok(frame, "the production grab must return a frame");
  assert.ok(frame.bytes instanceof Uint8Array);
  assert.strictEqual(frame.bytes.length, 32 * 24 * 3);
  assert.deepStrictEqual(Array.from(frame.bytes), Array.from(frameBytes));
  assert.strictEqual(frame.width, 32);
  assert.strictEqual(frame.height, 24);
  assert.ok(executed && executed.includes("window.__sentryGrabFrame("), "the grab must call the capture-host page");
  assert.ok(executed.includes("window:7"), "the grab must target the game window source");
  // The production default is wired into captureDeps.grabSourceFrame.
  assert.strictEqual(sandbox.__deps.grabSourceFrame, sandbox.defaultGrabSourceFrame);
  // Junk input and failure shapes stay on the pause path (null, never a throw).
  assert.strictEqual(await sandbox.defaultGrabSourceFrame({}), null);
  sandbox.__setHost({ isDestroyed: () => false, webContents: { executeJavaScript: async () => "not json" } });
  assert.strictEqual(await sandbox.defaultGrabSourceFrame({ sourceId: "window:7" }), null);
  sandbox.__setHost({ isDestroyed: () => false, webContents: { executeJavaScript: async () => { throw new Error("no host"); } } });
  assert.strictEqual(await sandbox.defaultGrabSourceFrame({ sourceId: "window:7" }), null);
  // A payload whose byte count does not match width*height*3 is rejected.
  sandbox.__setHost({
    isDestroyed: () => false,
    webContents: {
      executeJavaScript: async () => JSON.stringify({ width: 4, height: 4, data: b64 }),
    },
  });
  assert.strictEqual(await sandbox.defaultGrabSourceFrame({ sourceId: "window:7" }), null);
  console.log("production grab (main.js defaultGrabSourceFrame): ok");
}

// --- capture-host page script: renderer-side grab with stubs ---
async function testCaptureHostScript() {
  const hostSrc = fs.readFileSync(path.join(root, "src", "renderer", "capture-host.js"), "utf8");
  const frameBytes = new Uint8Array(16 * 8 * 3);
  for (let i = 0; i < frameBytes.length; i++) frameBytes[i] = (i * 41) & 0xff;
  // The stub canvas returns RGBA; the page converts it to RGB24.
  const rgba = new Uint8Array(16 * 8 * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = frameBytes[(i / 4) * 3];
    rgba[i + 1] = frameBytes[(i / 4) * 3 + 1];
    rgba[i + 2] = frameBytes[(i / 4) * 3 + 2];
    rgba[i + 3] = 255;
  }
  let streamStopped = 0;
  let getUserMediaArgs = null;
  const track = { stop: () => { streamStopped += 1; } };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const videoStub = {
    muted: false,
    srcObject: null,
    videoWidth: 16,
    videoHeight: 8,
    play: async () => {},
  };
  const windowStub = {};
  const sandbox = {
    window: windowStub,
    navigator: {
      mediaDevices: {
        getUserMedia: async (opts) => { getUserMediaArgs = opts; return stream; },
      },
    },
    document: { createElement: (tag) => (tag === "video" ? videoStub : null) },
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
    JSON,
    Number,
    String,
    Uint8Array,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(hostSrc, sandbox);
  assert.strictEqual(typeof windowStub.__sentryGrabFrame, "function", "the page must expose __sentryGrabFrame");
  // Whole-desktop ids are rejected here too (policy: never capture desktop).
  assert.strictEqual(await windowStub.__sentryGrabFrame("screen:0"), null);
  assert.strictEqual(await windowStub.__sentryGrabFrame(""), null);
  assert.strictEqual(await windowStub.__sentryGrabFrame(null), null);
  assert.strictEqual(getUserMediaArgs, null, "a rejected id must never reach getUserMedia");
  // A real window source: RGB24 bytes come back as a JSON string.
  const raw = await windowStub.__sentryGrabFrame("window:5");
  assert.strictEqual(typeof raw, "string");
  const parsed = JSON.parse(raw);
  assert.strictEqual(parsed.width, 16);
  assert.strictEqual(parsed.height, 8);
  const out = Buffer.from(parsed.data, "base64");
  assert.strictEqual(out.length, 16 * 8 * 3);
  assert.deepStrictEqual(Array.from(out), Array.from(frameBytes));
  // The media stream is always stopped (no leaked capture track).
  assert.strictEqual(streamStopped, 1);
  // getUserMedia was asked for the desktop source id only.
  assert.ok(getUserMediaArgs && getUserMediaArgs.video && getUserMediaArgs.video.mandatory);
  assert.strictEqual(getUserMediaArgs.video.mandatory.chromeMediaSourceId, "window:5");
  // A getUserMedia failure returns null (pause path, never a throw).
  sandbox.navigator.mediaDevices.getUserMedia = async () => { throw new Error("denied"); };
  assert.strictEqual(await windowStub.__sentryGrabFrame("window:5"), null);
  console.log("capture-host page script (renderer-side grab): ok");
}

// --- reader load: ensureIrisReader assigns the ported reader ---
async function testReaderLoad() {
  // Case 1: no wasm artifact -> null (pause path), nothing assigned. The
  // fixture file lives under os.tmpdir (cleaned up in finally) so the repo
  // tree stays clean.
  const os = require("os");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "t1413-iris-"));
  try {
    const missingWasm = path.join(tmpDir, "iris.wasm");
    let sandbox = makeCaptureSandbox({ __wasmPathOverride: missingWasm });
    assert.strictEqual(sandbox.__deps.irisReader, null);
    assert.strictEqual(sandbox.ensureIrisReader(), null, "no wasm artifact must keep the reader unloaded");
    assert.strictEqual(sandbox.__deps.irisReader, null);

    // Case 2: wasm artifact exists -> the ported IrisReader is loaded and
    // assigned to captureDeps.irisReader (the round driver reads it there).
    fs.writeFileSync(missingWasm, "fake");
    let ctorCalls = 0;
    sandbox = makeCaptureSandbox({
      __wasmPathOverride: missingWasm,
      sandboxRequireIrisReaderModule: () => {
        ctorCalls += 1;
        return {
          IrisReader: class FakeIrisReader {
            constructor() { this.running = false; this.startedWith = null; this.stopped = 0; }
            async start() { if (this.running) throw new Error("already"); this.running = true; }
            readFrame(bytes, w, h) {
              assert.ok(bytes instanceof Uint8Array && bytes.length > 0);
              return { type: "result", items: [{ name: "SynthPilotA", x: w / 2, y: h / 2, w: 8, h: 2 }] };
            }
            stop() { this.stopped += 1; this.running = false; }
          },
        };
      },
    });
    const reader = sandbox.ensureIrisReader();
    assert.ok(reader, "with the wasm artifact the reader must load");
    assert.strictEqual(ctorCalls, 1);
    assert.strictEqual(sandbox.__deps.irisReader, reader, "the reader must be assigned to captureDeps.irisReader");
    assert.strictEqual(reader.loaded, false);
    await reader.load();
    assert.strictEqual(reader.loaded, true, "load must start the wasm instance");
    await reader.load(); // idempotent: no second start
    const reply = await reader.detectAndRead(new Uint8Array(16 * 8 * 3), 16, 8);
    assert.strictEqual(reply.type, "result");
    assert.strictEqual(reply.items[0].name, "SynthPilotA");
    reader.stop();
    assert.strictEqual(reader.loaded, false, "stop must unload the wasm instance");
    // A second ensureIrisReader call reuses the same instance (no reload).
    assert.strictEqual(sandbox.ensureIrisReader(), reader);
    console.log("reader load (ensureIrisReader assigns the ported reader): ok");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// --- fullscreen notice: main pushes state, settings.js shows it ---
function testFullscreenNoticeWiring() {
  // (a) main.js: syncReaderState pushes the reader state (with the notice)
  // to the control window over hud:reader-state on every decision.
  const wiringStart = mainSrc.indexOf("// --- HUD-2: reader on/off + capture rounds");
  const wiringEnd = mainSrc.indexOf('ipcMain.handle("reader:set-enabled"');
  assert.ok(wiringStart > 0 && wiringEnd > wiringStart, "reader wiring block must be found in main.js");
  const wiringBlock = mainSrc.slice(wiringStart, wiringEnd);
  const confirm = require(path.join(root, "src", "renderer", "iris-reader", "confirm.js"));
  const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
  const supervisorMod = require(path.join(root, "src", "main", "reader-supervisor.js"));
  const pushed = [];
  const controlWindow = {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => { pushed.push({ channel, payload }); } },
  };
  const sandbox = {
    readerEnabled: true,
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
    READER_POLL_MS: 250,
    FOLLOW_POLL_MS: 1500,
    lastTags: [],
    supervisor: supervisorMod.createReaderSupervisor({
      confirm,
      policy: new confirm.ReadPolicy(),
      backoff: capturePolicy,
    }),
    controlWindow,
    overlayWindow: null,
    capturePolicy,
    captureLib: require(path.join(root, "src", "main", "capture-round.js")),
    // HUD-3: unloadReader resets the citizen lookup clients; seed the
    // module-scope binding the sliced block reads (empty Map - the reset
    // loop is a no-op over nothing).
    lookupClients: new Map(),
    desktopCapturer: null,
    path,
    fs,
    __dirname: path.join(root, "src", "main"),
    setInterval: () => 1,
    clearInterval: () => {},
    Math,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(wiringBlock, sandbox);
  vm.runInContext("this.syncReaderState = syncReaderState;", sandbox);
  // Fullscreen-blocked decision: the notice reaches the control window.
  const fsDecision = sandbox.syncReaderState({
    readerEnabled: true, gameFound: true, gameInFront: true,
    exclusiveFullscreen: true, windowCaptureAvailable: true,
  });
  assert.strictEqual(fsDecision.state, "fullscreen-blocked");
  const statePush = pushed.filter((p) => p.channel === "hud:reader-state").pop();
  assert.ok(statePush, "the reader state must be pushed to the control window");
  assert.strictEqual(statePush.payload.state, "fullscreen-blocked");
  assert.ok(statePush.payload.notice && statePush.payload.notice.includes("exclusive fullscreen"),
    "the pushed state must carry the policy notice");
  // Back to capturing: the notice clears in the pushed payload too.
  sandbox.syncReaderState({ readerEnabled: true, gameFound: true, gameInFront: true, windowCaptureAvailable: true });
  const cleared = pushed.filter((p) => p.channel === "hud:reader-state").pop();
  assert.strictEqual(cleared.payload.state, "capturing");
  assert.strictEqual(cleared.payload.notice, null);
  // A destroyed/missing control window never crashes the push.
  sandbox.syncReaderState({ readerEnabled: false, gameFound: false, windowCaptureAvailable: true });

  // (b) settings.js: the control window page shows the notice, and the
  // page document order guarantees the elements exist when the script runs.
  const settingsHtml = fs.readFileSync(path.join(root, "src", "renderer", "settings.html"), "utf8");
  const scriptPos = settingsHtml.indexOf('src="settings.js"');
  const statusPos = settingsHtml.indexOf('id="reader-status"');
  const noticePos = settingsHtml.indexOf('id="reader-notice"');
  assert.ok(scriptPos > 0 && statusPos > 0 && noticePos > 0, "settings.html must carry the script tag and both reader elements");
  assert.ok(statusPos < scriptPos && noticePos < scriptPos,
    "settings.js must load AFTER #reader-status and #reader-notice exist in the document order");

  const settingsSrc = fs.readFileSync(path.join(root, "src", "renderer", "settings.js"), "utf8");
  const noticeEl = { textContent: "", hidden: true };
  const statusEl = { textContent: "" };
  let bridgeCb = null;
  let domReadyCb = null;
  // Element availability follows the settings.html document order: before
  // the script tag position the elements do not exist yet, so this also
  // proves the script no longer depends on load order alone.
  let elementsExist = false;
  const sandbox2 = {
    window: {
      sentryHud: {
        onReaderState: (cb) => { bridgeCb = cb; },
        getReaderState: async () => ({ state: "capturing", notice: null }),
      },
    },
    document: {
      getElementById: (id) => {
        if (!elementsExist) return null;
        if (id === "reader-notice") return noticeEl;
        if (id === "reader-status") return statusEl;
        return null;
      },
      addEventListener: (ev, cb) => {
        if (ev === "DOMContentLoaded") domReadyCb = cb;
      },
    },
    Promise,
    console,
  };
  vm.createContext(sandbox2);
  vm.runInContext(settingsSrc, sandbox2);
  // Script ran before the elements existed (worst case): it must defer,
  // not drop the subscription.
  assert.strictEqual(typeof domReadyCb, "function",
    "settings.js must wait for DOMContentLoaded when the reader elements are missing");
  assert.strictEqual(bridgeCb, null, "no bridge subscription before the elements exist");
  elementsExist = true;
  domReadyCb();
  assert.strictEqual(typeof bridgeCb, "function", "settings.js must subscribe over the bridge after DOMContentLoaded");
  bridgeCb({
    state: "fullscreen-blocked",
    notice: "Star Citizen is in exclusive fullscreen. Switch the game to borderless (windowed fullscreen) or windowed mode so the overlay can capture the game window.",
  });
  assert.strictEqual(noticeEl.hidden, false, "the fullscreen notice must be visible");
  assert.ok(noticeEl.textContent.includes("exclusive fullscreen"), "the notice text must be the policy notice");
  assert.ok(statusEl.textContent.length > 0);
  // A capturing state hides the notice again.
  bridgeCb({ state: "capturing", notice: null });
  assert.strictEqual(noticeEl.hidden, true);
  assert.strictEqual(noticeEl.textContent, "");
  console.log("fullscreen notice (pushed state + visible control-window notice): ok");
}

// --- in-front check with the overlay above the game ---
function testFrontnessWithOverlay() {
  const gameWindow = require(path.join(root, "src", "main", "game-window.js"));
  // The overlay (always-on-top) sits above the game in the stacking order:
  // the game must still count as in front when the overlay is ignored.
  const stack = ["0x00000003", "0x00a00007", "0x00500011"];
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(stack, "0x00a00007"), false,
    "without the ignore list the overlay above the game reads as not in front");
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(stack, "0x00a00007", ["0x00000003"]), true,
    "with the overlay ignored the game is in front");
  // Ignore ids normalize too (wmctrl zero-padded vs xprop short hex).
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(stack, "0x00a00007", ["0x3"]), true);
  // The ignore list does not make any window frontmost: a real blocker
  // above the game still pauses reading.
  const blocked = ["0x00000003", "0x00500011", "0x00a00007"];
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(blocked, "0x00a00007", ["0x00000003"]), false);
  // A junk stack or junk ignore list never claims frontmost.
  assert.strictEqual(gameWindow.gameWindowIsFrontmost([], "0x1", ["0x2"]), false);
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(stack, "0x1", null), false);

  // main.js readGameFrontness: xprop stacking order is the primary source;
  // the wmctrl list order is the fallback; the overlay row is ignored.
  const fsStart = mainSrc.indexOf("// Frontmost verdict from the desktop stack order.");
  const fsEnd = mainSrc.indexOf("// Update the in-front / hidden / fullscreen facts");
  assert.ok(fsStart > 0 && fsEnd > fsStart, "frontness block must be found in main.js");
  const fsBlock = mainSrc.slice(fsStart, fsEnd);
  let toolCalls = [];
  const sandbox = {
    lastGameRow: { id: "0x00a00007" },
    lastRows: [
      { id: "0x00000003", title: "SENTRY-HUD Overlay" },
      { id: "0x00a00007", title: "Star Citizen" },
      { id: "0x00500011", title: "some other window" },
    ],
    OVERLAY_WINDOW_TITLE: "SENTRY-HUD Overlay",
    gameWindowIsFrontmost: gameWindow.gameWindowIsFrontmost,
    parseXpropStackOrder: gameWindow.parseXpropStackOrder,
    runTool: async (tool, args) => {
      toolCalls.push({ tool, args });
      if (tool === "xprop" && args.includes("_NET_CLIENT_LIST_STACKING")) {
        // Real EWMH order is BOTTOM-TO-TOP: firefox at the bottom, then
        // the game, then the always-on-top overlay at the top.
        return "_NET_CLIENT_LIST_STACKING(WINDOW MANAGER): window id # 0x500011, 0xa00007, 0x3";
      }
      return null;
    },
    Promise,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(fsBlock, sandbox);
  vm.runInContext("this.readGameFrontness = readGameFrontness; this.listXpropStackOrder = listXpropStackOrder; this.overlayIgnoreIds = overlayIgnoreIds;", sandbox);
  return sandbox.readGameFrontness().then((inFront) => {
    assert.strictEqual(inFront, true, "the game must be in front when only the overlay is above it (bottom-to-top xprop fixture)");
    assert.strictEqual(sandbox.overlayIgnoreIds().join(","), "0x00000003", "the overlay row must be ignored by title");
    // The game at the BOTTOM of a real stack with another window above it
    // (not the overlay) must read NOT in front.
    sandbox.runTool = async () => "_NET_CLIENT_LIST_STACKING(WINDOW MANAGER): window id # 0xa00007, 0x500011, 0x3";
    return sandbox.readGameFrontness();
  }).then((inFront) => {
    assert.strictEqual(inFront, false, "the game at the bottom of the stack must pause reading");
    // xprop unavailable: wmctrl list order fallback still works with the
    // overlay ignored.
    sandbox.runTool = async () => null;
    toolCalls = [];
    return sandbox.readGameFrontness();
  }).then((inFront) => {
    assert.strictEqual(inFront, true, "the wmctrl fallback with the overlay ignored must read in front");
    // No game row: never in front.
    sandbox.lastGameRow = null;
    return sandbox.readGameFrontness();
  }).then((inFront) => {
    assert.strictEqual(inFront, false);
    console.log("in-front check with the overlay above the game: ok");
  });
}

(async () => {
  await testProductionGrab();
  await testCaptureHostScript();
  await testReaderLoad();
  testFullscreenNoticeWiring();
  await testFrontnessWithOverlay();
  console.log("# done test_hud2_production_capture.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});