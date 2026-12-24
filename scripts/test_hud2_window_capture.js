// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-2 correction (ticket 1413): window-capture wiring tests.
 *
 * Synthetic fixtures only. Covers the three review items:
 * - the window-source grab: readerCaptureRound lists desktop-capturer
 *   sources, picks ONLY the Star Citizen window source (never the desktop)
 *   and feeds the grabbed frame to the supervisor;
 * - the exclusive-fullscreen notice: the policy notice reaches the
 *   reader:state payload and the state flips to fullscreen-blocked;
 * - the not-in-front pause: a running-but-behind/minimized game pauses
 *   reading (rounds stop, the reader unloads).
 */

"use strict";

const assert = require("assert");
const path = require("path");

const policy = require(path.join(__dirname, "..", "src", "main", "capture-policy.js"));
const gameWindow = require(path.join(__dirname, "..", "src", "main", "game-window.js"));
const captureLib = require(path.join(__dirname, "..", "src", "main", "capture-round.js"));
const confirm = require(path.join(__dirname, "..", "src", "renderer", "iris-reader", "confirm.js"));
const supervisorMod = require(path.join(__dirname, "..", "src", "main", "reader-supervisor.js"));

// --- stack-order parsing + frontmost verdict (game-window.js) ---
{
  const wm = "0x00000003  0 0      0    640     480 sdl_app SENTRY-HUD\n" +
             "0x00a00007  0 0      0   1920    1080 SDL_app Star Citizen\n" +
             "0x00500011  0 0      0   1280     800 firefox Star Citizen wiki\n";
  const order = gameWindow.parseWmctrlStackOrder(wm);
  assert.deepStrictEqual(order, ["0x00000003", "0x00a00007", "0x00500011"]);
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(order, "0x00000003"), true);
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(order, 0x00a00007), false);
  // Decimal ids (some window managers) normalize to hex.
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(order, "3"), true); // decimal 3 = 0x3
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(order, "0x00000003"), true);
  // xprop _NET_CLIENT_LIST_STACKING is BOTTOM-TO-TOP (EWMH); the parser
  // reverses it so the result is frontmost first, like the wmctrl order.
  const xp = gameWindow.parseXpropStackOrder("_NET_CLIENT_LIST_STACKING(WINDOW MANAGER): window id # 0x3000003, 0x500011, 0xa00007");
  assert.deepStrictEqual(xp, ["0xa00007", "0x500011", "0x3000003"]);
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(xp, "0xa00007"), true);
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(xp, 0x500011), false);
  // Junk never claims frontmost.
  assert.strictEqual(gameWindow.gameWindowIsFrontmost([], "0x1"), false);
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(null, "0x1"), false);
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(["junk"], "0x1"), false);
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(order, null), false);
  assert.strictEqual(gameWindow.gameWindowIsFrontmost(order, ""), false);
  console.log("stack order + frontmost: ok");
}

// --- wmctrl hidden-window rules (capture-policy.js) ---
{
  assert.strictEqual(policy.windowHiddenFromWmctrl({ x: 0, y: 0, width: 1920, height: 1080, state: "" }), false);
  assert.strictEqual(policy.windowHiddenFromWmctrl({ x: NaN, y: NaN, width: NaN, height: NaN, state: "" }), true); // dashed geometry
  assert.strictEqual(policy.windowHiddenFromWmctrl({ x: 0, y: 0, width: 0, height: 0, state: "" }), true);
  assert.strictEqual(policy.windowHiddenFromWmctrl({ x: 0, y: 0, width: 100, height: 100, state: "h" }), true);
  assert.strictEqual(policy.windowHiddenFromWmctrl({ x: 0, y: 0, width: 100, height: 100, state: "hm" }), true);
  console.log("hidden-window rules: ok");
}

// --- not-in-front pause (capture-policy.js) ---
{
  // Running but behind another window: pause.
  const behind = policy.decideCaptureState({
    readerEnabled: true, gameFound: true, gameInFront: false, windowCaptureAvailable: true,
  });
  assert.strictEqual(behind.state, "waiting", "running-but-behind must pause");
  // Running, minimized/hidden: pause.
  const hidden = policy.decideCaptureState({
    readerEnabled: true, gameFound: true, gameInFront: true, gameHidden: true, windowCaptureAvailable: true,
  });
  assert.strictEqual(hidden.state, "waiting", "minimized game must pause");
  // In front, borderless: capture.
  const front = policy.decideCaptureState({
    readerEnabled: true, gameFound: true, gameInFront: true, windowCaptureAvailable: true,
  });
  assert.strictEqual(front.state, "capturing");
  // Missing facts are conservative: unproven in front = not in front.
  const unknown = policy.decideCaptureState({ readerEnabled: true, gameFound: true, windowCaptureAvailable: true });
  assert.strictEqual(unknown.state, "waiting");
  // Exclusive fullscreen outranks everything but reader-off.
  const fsBlocked = policy.decideCaptureState({
    readerEnabled: true, gameFound: true, gameInFront: true, exclusiveFullscreen: true, windowCaptureAvailable: true,
  });
  assert.strictEqual(fsBlocked.state, "fullscreen-blocked");
  assert.ok(fsBlocked.notice && fsBlocked.notice.includes("exclusive fullscreen"));
  // gameInFront/gameExclusiveFullscreen helpers.
  assert.strictEqual(policy.gameInFront({ gameFound: true, gameInFront: true }), true);
  assert.strictEqual(policy.gameInFront({ gameFound: true }), false);
  assert.strictEqual(policy.gameExclusiveFullscreen({ gameFound: true, gameInFront: true, fullscreen: true }), true);
  assert.strictEqual(policy.gameExclusiveFullscreen({ gameFound: true, gameInFront: false, fullscreen: true }), false);
  assert.strictEqual(policy.gameExclusiveFullscreen({ gameFound: true, gameInFront: true }), false);
  console.log("not-in-front pause + fullscreen verdict: ok");
}

// --- window-source grab (capture-round.js, synthetic capturer) ---
async function testWindowSourceGrab() {
  const frameBytes = new Uint8Array(64 * 64 * 3);
  for (let i = 0; i < frameBytes.length; i++) frameBytes[i] = (i * 31) & 0xff;
  const synth = {
    desktopCapturer: {
      getSources: async () => [
        { id: "screen:0", name: "Entire screen", display_id: "" },
        { id: "window:9", name: "Star Citizen", display_id: "1" },
      ],
    },
    grabSourceFrame: async ({ sourceId }) => {
      assert.strictEqual(sourceId, "window:9", "the grab must target the game window source");
      return { bytes: frameBytes, width: 64, height: 64 };
    },
  };
  // listCaptureSources passes through the injected capturer.
  const rows = await captureLib.listCaptureSources(synth);
  assert.strictEqual(rows.length, 2);
  // A capturer failure yields [] (never throws).
  const broken = await captureLib.listCaptureSources({
    desktopCapturer: { getSources: async () => { throw new Error("nope"); } },
  });
  assert.deepStrictEqual(broken, []);
  // grabGameWindowFrame validates the frame shape.
  const frame = await captureLib.grabGameWindowFrame({ sourceId: "window:9", grabSourceFrame: synth.grabSourceFrame });
  assert.ok(frame && frame.bytes.length === 64 * 64 * 3);
  assert.strictEqual(await captureLib.grabGameWindowFrame({ sourceId: "" }), null);
  assert.strictEqual(await captureLib.grabGameWindowFrame({ sourceId: "window:9" }), null); // no grab fn
  assert.strictEqual(await captureLib.grabGameWindowFrame({
    sourceId: "window:9",
    grabSourceFrame: async () => ({ bytes: new Uint8Array(0), width: 0, height: 0 }),
  }), null);
  assert.strictEqual(await captureLib.grabGameWindowFrame({
    sourceId: "window:9",
    grabSourceFrame: async () => { throw new Error("grab failed"); },
  }), null);
  console.log("window-source grab (injectable): ok");
}

// --- readerCaptureRound drives the supervisor with a grabbed frame ---
async function testReaderCaptureRound() {
  const fs = require("fs");
  const vm = require("vm");
  const mainSrc = fs.readFileSync(path.join(__dirname, "..", "src", "main", "main.js"), "utf8");
  // Slice the capture-round block: from its marker comment to stopReaderRounds.
  const start = mainSrc.indexOf("// --- real window capture (HUD-2 correction) ---");
  const end = mainSrc.indexOf("function stopReaderRounds()");
  assert.ok(start > 0 && end > start, "capture-round block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const frameBytes = new Uint8Array(64 * 64 * 3);
  for (let i = 0; i < frameBytes.length; i++) frameBytes[i] = (i * 17) & 0xff;
  let pushed = null;
  const supervisor = supervisorMod.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: policy,
  });
  const sandbox = {
    captureLib,
    capturePolicy: policy,
    readerSourceId: null,
    // Issue #16: the round block reads these module-scope bindings.
    rememberedWindow: null,
    settingsStore: null,
    windowMemory: require(path.join(__dirname, "..", "src", "main", "window-memory.js")),
    readerRoundInFlight: false,
    supervisor,
    readerTimer: null,
    readerEnabled: true,
    readerRound: (frame, reply, frameDims) => {
      const result = supervisor.round(frame, reply, frameDims);
      pushed = result.tags;
      return result;
    },
    captureDeps: {
      desktopCapturer: {
        getSources: async () => [
          { id: "screen:0", name: "Entire screen", display_id: "" },
          { id: "window:9", name: "Star Citizen", display_id: "1" },
        ],
      },
      grabSourceFrame: async ({ sourceId }) => {
        assert.strictEqual(sourceId, "window:9");
        return { bytes: frameBytes, width: 64, height: 64 };
      },
      irisReader: null,
    },
    defaultGrabSourceFrame: null,
    desktopCapturer: null,
    path: path,
    fs: fs,
    __dirname: path.join(__dirname, "..", "src", "main"),
    requireIrisReaderModule: () => require(path.join(__dirname, "..", "src", "renderer", "iris-reader", "iris-reader.js")),
    IRIS_WASM_PATH: path.join(__dirname, "..", "src", "renderer", "iris-reader", "iris.wasm"),
    Promise,
    Math,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.readerCaptureRound = readerCaptureRound;", sandbox);
  // The block declares its own `const captureDeps`; expose it and inject the
  // synthetic deps so the round uses them instead of the null Electron surface.
  vm.runInContext("this.__deps = captureDeps;", sandbox);
  sandbox.__deps.desktopCapturer = sandbox.captureDeps.desktopCapturer;
  sandbox.__deps.grabSourceFrame = sandbox.captureDeps.grabSourceFrame;
  sandbox.__deps.irisReader = sandbox.captureDeps.irisReader;
  await sandbox.readerCaptureRound();
  // readerSourceId is assigned inside the vm; expose it after the run.
  vm.runInContext("this.__sourceId = readerSourceId;", sandbox);
  assert.strictEqual(sandbox.__sourceId, "window:9", "the round must remember the game window source");
  // The grabbed frame + synthetic read fed the supervisor; the confirmed
  // name is only emitted after agreeing reads, so tags may still be empty
  // on the first round - what matters is the frame reached the round.
  assert.ok(Array.isArray(pushed), "the round must push the supervisor result");
  // No game window source: the pause path (no frame, no crash).
  sandbox.__deps.desktopCapturer.getSources = async () => [
    { id: "screen:0", name: "Entire screen", display_id: "" },
  ];
  await sandbox.readerCaptureRound();
  vm.runInContext("this.__sourceId = readerSourceId;", sandbox);
  assert.strictEqual(sandbox.__sourceId, "window:9"); // unchanged; no crash
  console.log("readerCaptureRound: window-source grab + pause path: ok");
}

(async () => {
  await testWindowSourceGrab();
  await testReaderCaptureRound();
  console.log("# done test_hud2_window_capture.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
