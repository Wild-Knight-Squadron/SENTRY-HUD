// SPDX-License-Identifier: GPL-3.0-only
/*
 * GitHub issue #16 regression: the window selection prompt appears twice
 * and is not remembered between launches (v0.1.3).
 *
 * Synthetic fixtures only. Covers:
 * - window-memory.js: the remembered pick is a match key only (garbage ->
 *   null, screen: ids rejected); findMatchedSource prefers the remembered
 *   id among CURRENT sources and falls back to the name match; a
 *   whole-desktop row is never returned.
 * - settings-store.js: the pick persists across store instances (relaunch)
 *   and garbage falls back to null.
 * - main.js readerCaptureRound (vm slice): with a remembered pick the round
 *   asks ONCE - one getSources call, no chooser fallback while the desktop
 *   still lists/grants the window; the pick is re-remembered with a fresh
 *   rememberedAt; a refused listing clears the saved pick (ask again next
 *   time, never loop); the no-pick path still picks through the policy.
 * - capture-host.js: a refused getUserMedia opens at most ONE chooser per
 *   approval epoch (a denied source is not re-requested every round) and
 *   __sentryClearDenial re-arms after an explicit retry/stop.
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

// --- main.js readerCaptureRound (vm slice): ask once + remember ---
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

  function makeSandbox(opts) {
    const o = opts || {};
    let getSourcesCalls = 0;
    let grabCalls = 0;
    const grabbedIds = [];
    const savedPicks = [];
    const cleared = { count: 0 };
    // The production default grab runs inside the vm and would construct a
    // real BrowserWindow; the test replaces captureDeps.grabSourceFrame with
    // this recorder right after the block runs (same pattern as the existing
    // readerCaptureRound tests).
    const recorder = {
      grabSourceFrame: async ({ sourceId }) => {
        grabCalls += 1;
        grabbedIds.push(sourceId);
        if (o.grabFails && grabCalls > 0) return null;
        return { bytes: frameBytes, width: 64, height: 64 };
      },
    };
    const supervisor = supervisorMod.createReaderSupervisor({
      confirm,
      policy: new confirm.ReadPolicy(),
      backoff: capturePolicy,
    });
    const sandbox = {
      captureLib,
      capturePolicy,
      windowMemory,
      // The round reads IS_WAYLAND through typeof; seed it (false: the
      // X11/policy path; the Wayland branch is covered by the guard tests
      // below and on a real Wayland desktop).
      IS_WAYLAND: Boolean(o.isWayland),
      readerSourceId: null,
      // The Wayland prompt guard: the round reads/writes it through typeof;
      // seed it per case (a blocked guard stops the prompt loop).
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
        grabSourceFrame: recorder.grabSourceFrame,
        irisReader: null,
      },
      defaultGrabSourceFrame: null,
      desktopCapturer: null,
      path: require("path"),
      fs,
      __dirname: path.join(root, "src", "main"),
      requireIrisReaderModule: () => require(path.join(root, "src", "renderer", "iris-reader", "iris-reader.js")),
      IRIS_WASM_PATH: path.join(root, "src", "renderer", "iris-reader", "iris.wasm"),
      Promise,
      Math,
      console,
    };
    vm.createContext(sandbox);
    // The block's own `const captureDeps` reads the module-scope
    // desktopCapturer binding at slice time; seed the sandbox global with
    // the synthetic capturer so the slice's captureDeps gets it, then point
    // captureDeps.grabSourceFrame at the recorder (same pattern as the
    // existing readerCaptureRound tests).
    sandbox.desktopCapturer = sandbox.captureDeps.desktopCapturer;
    sandbox.__recorderGrab = recorder.grabSourceFrame;
    vm.runInContext(block, sandbox);
    vm.runInContext(
      "this.readerCaptureRound = readerCaptureRound;" +
      "this.__deps = captureDeps;" +
      "this.__getRemembered = () => rememberedWindow;" +
      "this.__getSourceId = () => readerSourceId;" +
      "captureDeps.grabSourceFrame = __recorderGrab;",
      sandbox);
    return { sandbox, stats: { getSourcesCalls: () => getSourcesCalls, grabbedIds, savedPicks, cleared, recorder } };
  }

  // 1. No remembered pick: the chooser path picks the game window and
  //    REMEMBERS it (one getSources per round, pick persisted).
  {
    const { sandbox, stats } = makeSandbox({});
    await sandbox.readerCaptureRound();
    assert.strictEqual(stats.grabbedIds[0], "window:42", "the round must grab the picked window");
    assert.strictEqual(stats.getSourcesCalls(), 1, "one listing per round");
    assert.strictEqual(stats.savedPicks.length, 1, "the pick must be remembered");
    assert.strictEqual(stats.savedPicks[0].name, "star citizen");
    assert.strictEqual(stats.savedPicks[0].id, "window:42");
    assert.strictEqual(sandbox.__getRemembered().id, "window:42");
    assert.strictEqual(sandbox.__getSourceId(), "window:42");
  }

  // 2. Relaunch with a remembered pick whose id still appears: the round
  //    restores it WITHOUT the chooser fallback and WITHOUT a second
  //    listing (one getSources, one grab - the double-prompt defect).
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
    assert.strictEqual(stats.getSourcesCalls(), 1, "restoring must reuse the one listing (no second chooser)");
    // The re-remembered pick keeps the same window with a fresh stamp.
    assert.strictEqual(stats.savedPicks.length, 1);
    assert.strictEqual(stats.savedPicks[0].id, "window:42");
    assert.ok(stats.savedPicks[0].rememberedAt >= 1);
  }

  // 3. Stale remembered id: falls back to the name match within the SAME
  //    listing (still one chooser round), never a screen: row.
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

  // 4. Cancelled/refused listing on Wayland: the saved pick is cleared
  //    (the desktop no longer grants it) and the prompt guard blocks the
  //    loop (no second chooser round).
  {
    const { sandbox, stats } = makeSandbox({
      isWayland: true,
      rememberedWindow: { name: "star citizen", id: "window:42", rememberedAt: 1 },
      sourcesThrow: true,
    });
    await sandbox.readerCaptureRound();
    assert.strictEqual(stats.savedPicks.length, 0, "a refused listing must not save a pick");
    assert.strictEqual(stats.cleared.count, 1, "a refused listing must clear the saved pick");
    assert.strictEqual(sandbox.__getRemembered(), null, "the in-memory pick must be dropped");
    // The guard blocks the loop: a second round makes NO further chooser
    // listing while the prompt is blocked.
    await sandbox.readerCaptureRound();
    assert.strictEqual(stats.getSourcesCalls(), 1, "the blocked guard must stop the prompt loop");
  }

  // 5. Remembered pick no longer listed anywhere: the chooser fallback
  //    picks through the policy from the SAME listing (one listing).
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
  console.log("readerCaptureRound: ask once + remember the pick: ok");
}

// --- capture-host.js: one chooser per approval epoch after a refusal ---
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
  await testCaptureHostDenialMemory();
  console.log("# done test_hud16_window_pick_memory.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
