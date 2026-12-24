// SPDX-License-Identifier: GPL-3.0-only
"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.join(__dirname, "..");
const gameWindow = require(path.join(root, "src", "main", "game-window.js"));
const contactLists = require(path.join(root, "src", "main", "contact-lists.js"));
const observedPlayers = require(path.join(root, "src", "main", "observed-players.js"));
const updateChecker = require(path.join(root, "src", "main", "update-checker.js"));
const authState = require(path.join(root, "src", "renderer", "auth-state.js"));
const { createSettingsStore } = require(path.join(root, "src", "main", "settings-store.js"));

function mkdtempKeepVisible() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud-keepvisible-"));
}

// 1. game-window.js: dot-separated WM_CLASS and /proc cmdline matching
{
  assert.strictEqual(gameWindow.isStarCitizenWindow({ windowClass: "SDL_app.SDL_app", title: "Star Citizen" }), true);
  assert.strictEqual(gameWindow.isStarCitizenWindow({ windowClass: "starcitizen.exe.starcitizen.exe", title: "" }), true);
  assert.strictEqual(gameWindow.isStarCitizenWindow({ windowClass: "firefox.Navigator", title: "Star Citizen" }), false);

  assert.strictEqual(gameWindow.isStarCitizenProcessCmdline("C:\\Program Files\\Roberts Space Industries\\StarCitizen\\LIVE\\Bin64\\StarCitizen.exe\0-no_login_dialog"), true);
  assert.strictEqual(gameWindow.isStarCitizenProcessCmdline("/usr/bin/wine /games/StarCitizen.exe"), true);
  assert.strictEqual(gameWindow.isStarCitizenProcessCmdline("/games/RSI Launcher.exe"), false);
  assert.strictEqual(gameWindow.isStarCitizenProcessCmdline("/usr/bin/firefox https://robertsspaceindustries.com"), false);
  console.log("game-window.js: Wayland/WM_CLASS and /proc cmdline matching: ok");
}

// 2. observed-players.js: recording, enrichment, and tabbed filter-list readout
{
  const book = observedPlayers.createObservedPlayersBook();
  book.recordObserved([
    { display: "PilotAlpha", state: "looking" },
    { display: "PilotBravo", state: "looking" },
  ], 1000);
  book.updateEnrichment("PilotAlpha", { handle: "PilotAlpha", org: "WKS", rep: 85, repAvailable: true, conduct: ["helpful"], playstyle: ["combat"] }, "ready");
  book.updateEnrichment("PilotBravo", { handle: "PilotBravo", org: "PIR", rep: 20, repAvailable: true, conduct: ["pirate"], playstyle: ["pvp"] }, "ready");

  const listsBook = contactLists.normalizeContactLists({
    selected: "wks",
    lists: [
      {
        id: "wks",
        name: "Friendly WKS",
        show: true,
        limit: 10,
        fields: ["org", "rep"],
        filters: { join: "all", items: [{ f: "org", op: "eq", value: "WKS" }] },
      },
      {
        id: "non-wks",
        name: "Not Friendly",
        show: true,
        limit: 10,
        fields: ["org", "rep"],
        filters: { join: "all", items: [] },
        crossView: { mode: "notIn", target: "wks" },
      },
    ],
  });

  const payload = book.buildTabbedPayload(listsBook, contactLists);
  assert.strictEqual(payload.totalObserved, 2);
  assert.strictEqual(payload.tabs.length, 3);
  assert.strictEqual(payload.tabs[0].id, "all");
  assert.strictEqual(payload.tabs[0].total, 2);
  assert.strictEqual(payload.tabs[1].id, "wks");
  assert.deepStrictEqual(payload.tabs[1].rows.map((r) => r.handle), ["PilotAlpha"]);
  assert.strictEqual(payload.tabs[2].id, "non-wks");
  assert.deepStrictEqual(payload.tabs[2].rows.map((r) => r.handle), ["PilotBravo"]);

  book.clear();
  assert.strictEqual(book.buildTabbedPayload(listsBook, contactLists).totalObserved, 0);
  console.log("observed-players.js: tabbed filter-list readout: ok");
}

// 3. update-checker.js: version comparison and allowlisted release URL
{
  assert.ok(updateChecker.compareVersions("v0.1.2-dev", "0.1.1") > 0);
  assert.strictEqual(updateChecker.safeReleaseUrl("https://github.com/Wild-Knight-Squadron/SENTRY-HUD/releases/tag/v0.1.2-dev"),
    "https://github.com/Wild-Knight-Squadron/SENTRY-HUD/releases/tag/v0.1.2-dev");
  assert.strictEqual(updateChecker.safeReleaseUrl("https://evil.example/releases/tag/v9.9.9"), "");

  const sameDev = updateChecker.pickNewerRelease("0.1.1", [
    { tag_name: "v0.1.1-dev", draft: false, prerelease: true, html_url: "https://github.com/Wild-Knight-Squadron/SENTRY-HUD/releases/tag/v0.1.1-dev" },
  ]);
  assert.strictEqual(sameDev.updateAvailable, false);

  const newerDev = updateChecker.pickNewerRelease("0.1.1", [
    { tag_name: "v0.1.2-dev", draft: false, prerelease: true, html_url: "https://github.com/Wild-Knight-Squadron/SENTRY-HUD/releases/tag/v0.1.2-dev" },
  ]);
  assert.strictEqual(newerDev.updateAvailable, true);
  assert.strictEqual(newerDev.latestTag, "v0.1.2-dev");
  console.log("update-checker.js: semver & allowlist: ok");
}

// 4. auth-state.js: shows handle for both NAVCOM-ID and SENTRY-API key
{
  assert.ok(authState.statusText({ signedIn: true, method: "navcom-id", handle: "Yuka" }).includes("Yuka"));
  assert.ok(authState.statusText({ signedIn: true, method: "api-key", handle: "Yuka" }).includes("Yuka"));
  console.log("auth-state.js: handle shown for both auth methods: ok");
}

// 5. settings.html: tabbed options, reader toggle, observed players readout, updates
{
  const html = fs.readFileSync(path.join(root, "src", "renderer", "settings.html"), "utf8");
  assert.ok(html.includes('data-tab="overview"'));
  assert.ok(html.includes('data-tab="observed"'));
  assert.ok(html.includes('data-tab="tags"'));
  assert.ok(html.includes('data-tab="lists"'));
  assert.ok(html.includes('data-tab="account"'));
  assert.ok(html.includes('id="reader-toggle"'));
  assert.ok(html.includes('id="observed-tabs"'));
  assert.ok(html.includes('id="overlay-keep-visible"'));
  assert.ok(html.includes('id="update-check-btn"'));
  console.log("settings.html: tabbed options & observed readout markup: ok");
}

// 6. HUD-13 (issue #13): the overlay must stay hidden while Star Citizen
// is not running (no game window, no game process), unless interact mode
// is on or the persisted keep-visible option is checked.
{
  const vis = require(path.join(root, "src", "main", "overlay-visibility.js"));

  // 1. The shared rule: hidden with no game and no options.
  assert.strictEqual(vis.overlayShouldShow({ gameDetected: false, interact: false, keepVisible: false }), false);
  // Missing/unknown state never shows (the startup-flash case).
  assert.strictEqual(vis.overlayShouldShow({}), false);
  assert.strictEqual(vis.overlayShouldShow({ gameDetected: undefined, interact: undefined, keepVisible: undefined }), false);
  // The two documented exceptions still show.
  assert.strictEqual(vis.overlayShouldShow({ gameDetected: true, interact: false, keepVisible: false }), true);
  assert.strictEqual(vis.overlayShouldShow({ gameDetected: false, interact: true, keepVisible: false }), true);
  assert.strictEqual(vis.overlayShouldShow({ gameDetected: false, interact: false, keepVisible: true }), true);

  // 2. A hidden (minimized/withdrawn) game window is not "game on screen".
  assert.strictEqual(vis.gameRowIsOnScreen({ id: "0x1", via: "wmctrl", hidden: true }), false);
  assert.strictEqual(vis.gameRowIsOnScreen({ id: "0x1", via: "wmctrl", state: "hidden" }), false);
  assert.strictEqual(vis.gameRowIsOnScreen({ id: "0x1", via: "wmctrl", state: "", hidden: false }), true);
  assert.strictEqual(vis.gameRowIsOnScreen(null), false);

  // 2b. HUD-13 review correction 2: a process-only detection row (the Wayland
  // /proc fallback) is judged by the window-liveness signal, NOT by the
  // process alone. On KDE Wayland the window list cannot see the game window,
  // so a RUNNING session is detected only as this row: a fresh grab of the
  // game window source keeps the overlay visible during normal play. A
  // leftover/booting/shutdown process produces no grab frames, so it stays
  // hidden unless interact mode or the persisted keep-visible option is on.
  const procRowWayland = { id: "wayland-proc", x: 0, y: 0, width: 1920, height: 1080, state: "", windowClass: "StarCitizen.exe", title: "Star Citizen", via: "proc-wayland" };
  assert.strictEqual(vis.isProcessOnlyRow(procRowWayland), true);
  assert.strictEqual(vis.isProcessOnlyRow({ id: "0x9", via: "proc" }), true);
  assert.strictEqual(vis.isProcessOnlyRow({ id: "wayland-proc", via: "wmctrl" }), true);
  assert.strictEqual(vis.isProcessOnlyRow({ id: "0x1", via: "wmctrl" }), false);
  assert.strictEqual(vis.isProcessOnlyRow(null), false);
  // The process alone never counts as on screen (no liveness signal).
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, 0), false, "a bare process must not count as on screen");
  assert.strictEqual(vis.gameRowIsOnScreen({ id: "x", via: "proc" }, 0), false);
  // A FRESH liveness grab counts: a running Wayland session shows the overlay.
  const freshNow = Date.now();
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, freshNow), true, "a fresh liveness grab must count as on screen");
  assert.strictEqual(vis.gameRowIsOnScreen({ id: "x", via: "proc" }, freshNow), true);
  // A STALE liveness grab does not: the signal expired (grab failed since).
  const staleTs = freshNow - (vis.LIVENESS_FRESH_MS + 1000);
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, staleTs), false, "a stale liveness grab must not count as on screen");
  // livenessIsFresh: missing/invalid never fresh; future (clock skew) fresh.
  assert.strictEqual(vis.livenessIsFresh(0, freshNow), false);
  assert.strictEqual(vis.livenessIsFresh(null, freshNow), false);
  assert.strictEqual(vis.livenessIsFresh(undefined, freshNow), false);
  assert.strictEqual(vis.livenessIsFresh("junk", freshNow), false);
  assert.strictEqual(vis.livenessIsFresh(freshNow, freshNow), true);
  assert.strictEqual(vis.livenessIsFresh(freshNow - vis.LIVENESS_FRESH_MS, freshNow), true);
  assert.strictEqual(vis.livenessIsFresh(freshNow - vis.LIVENESS_FRESH_MS - 1, freshNow), false);
  assert.strictEqual(vis.livenessIsFresh(freshNow + 1000, freshNow), true, "clock skew never a false hide");
  // And the full show rule for the process-only case: process exists with a
  // fresh grab -> shown; no grab -> hidden unless interact mode or the
  // keep-visible option is on.
  const procFreshVisible = vis.overlayShouldShow({ gameDetected: vis.gameRowIsOnScreen(procRowWayland, freshNow), interact: false, keepVisible: false });
  assert.strictEqual(procFreshVisible, true, "a running Wayland session (fresh grab) must show the overlay");
  const procVisible = vis.overlayShouldShow({ gameDetected: vis.gameRowIsOnScreen(procRowWayland, 0), interact: false, keepVisible: false });
  assert.strictEqual(procVisible, false, "a bare process must never show the overlay by itself");
  assert.strictEqual(vis.overlayShouldShow({ gameDetected: false, interact: true, keepVisible: false }), true, "interact mode still shows");
  assert.strictEqual(vis.overlayShouldShow({ gameDetected: false, interact: false, keepVisible: true }), true, "keep-visible still shows");

  // 3. The keep-visible choice persists through the settings store.
  const dir = mkdtempKeepVisible();
  const store = createSettingsStore({ userDataPath: dir });
  const fresh = store.load();
  assert.strictEqual(fresh[vis.KEEP_VISIBLE_KEY], false, "fresh store: keep-visible off");
  store.setKeepOverlayVisible(true);
  assert.strictEqual(store.load()[vis.KEEP_VISIBLE_KEY], true, "choice persists as true");
  // A second store instance over the same file reads it back (restart).
  const reopened = createSettingsStore({ userDataPath: dir });
  assert.strictEqual(reopened.load()[vis.KEEP_VISIBLE_KEY], true, "choice survives a restart");
  // Junk values never persist as on.
  store.setKeepOverlayVisible("yes");
  assert.strictEqual(store.load()[vis.KEEP_VISIBLE_KEY], false, "junk value stores as off");
  store.setKeepOverlayVisible(true);
  // Garbage file on disk recovers to off (never guess on).
  fs.writeFileSync(store.file, "{not json", "utf8");
  assert.strictEqual(store.load()[vis.KEEP_VISIBLE_KEY], false, "garbage file recovers to off");
  fs.rmSync(dir, { recursive: true, force: true });

  // 4. main.js wiring: the startup show path is gone, the follow poll and
  // applyMode route through the shared rule, and the IPC handler persists.
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // The process-only row is marked via "proc-wayland"/"proc" in findGameWindow;
  // the shared rule (not the row) decides visibility, so the overlay must not
  // be shown for a bare process.
  assert.ok(mainSrc.includes('via: IS_WAYLAND ? "proc-wayland" : "proc"'), "the /proc fallback row keeps its via marker");
  const didFinishIdx = mainSrc.indexOf('overlayWindow.webContents.once("did-finish-load"');
  assert.ok(didFinishIdx > 0, "did-finish-load handler must exist");
  const didFinishBlock = mainSrc.slice(didFinishIdx, mainSrc.indexOf("});", didFinishIdx));
  assert.ok(!didFinishBlock.includes("showInactive"), "startup load must never show the overlay by itself");
  assert.ok(!didFinishBlock.includes("overlayWindow.show("), "startup load must never show the overlay by itself");
  assert.ok(mainSrc.includes("overlayVisibility.overlayShouldShow("), "visibility decisions route through the shared rule");
  const keepHandler = mainSrc.slice(mainSrc.indexOf('ipcMain.handle("hud:set-keep-visible"'),
    mainSrc.indexOf('ipcMain.handle("observed-players:get"'));
  assert.ok(keepHandler.includes("setKeepOverlayVisible"), "the keep-visible choice must be persisted");
  const initStoreBlock = mainSrc.slice(mainSrc.indexOf("function initSettingsStore()"),
    mainSrc.indexOf("function citizenLookupClient()"));
  assert.ok(initStoreBlock.includes("normalizeKeepOverlayVisible"), "startup restores the persisted keep-visible choice");

  // 5. HUD-13 review correction (behavioral): applyMode's play-mode branch
  // must not show the overlay just because a StarCitizen.exe process exists.
  // The play-mode branch reads the real on-screen verdict (gameOnScreenFlag);
  // a process-only poll row leaves it false, so switching modes keeps the
  // overlay hidden unless interact mode or keep-visible is on.
  const vm = require("vm");
  const policy = require(path.join(root, "src", "main", "window-policy.js"));
  const applyModeStart = mainSrc.indexOf("function applyMode(mode) {");
  const applyModeEnd = mainSrc.indexOf("// --- HUD-4: interact mode");
  assert.ok(applyModeStart > 0 && applyModeEnd > applyModeStart, "applyMode block must be found");
  const applyModeBlock = mainSrc.slice(applyModeStart, applyModeEnd);
  // Guard against the old leak: the play-mode branch must not read gameFound
  // (the raw found flag) as the show verdict anymore.
  assert.ok(!applyModeBlock.includes("gameDetected: gameFound,"), "applyMode play-mode must use the on-screen verdict, not the raw found flag");
  let shownCount = 0;
  let hiddenCount = 0;
  const fakeOverlay = {
    isDestroyed: () => false,
    isVisible: () => false,
    setFocusable: () => {},
    setIgnoreMouseEvents: () => {},
    setBounds: () => {},
    focus: () => {},
    show() { shownCount += 1; },
    showInactive() { shownCount += 1; },
    hide() { hiddenCount += 1; },
    webContents: { send: () => {} },
  };
  const applySandbox = {
    MODE_PLAY: policy.MODE_PLAY,
    MODE_INTERACT: policy.MODE_INTERACT,
    normalizeMode: policy.normalizeMode,
    overlayIgnoreMouseOptions: policy.overlayIgnoreMouseOptions,
    overlayVisibility: vis,
    overlayWindow: fakeOverlay,
    hudMode: policy.MODE_PLAY,
    gameFound: true,          // a process-only poll row: found but not on screen
    gameOnScreenFlag: false,  // the real verdict for that row
    lastGameRect: null,
    keepOverlayVisible: false,
    overlayBoundsForGameRect: () => null,
    primaryDisplayArea: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
    controlWindow: null,
    pushOverlayStatus: () => {},
    console,
  };
  vm.createContext(applySandbox);
  vm.runInContext(applyModeBlock, applySandbox);
  vm.runInContext("this.applyModeTest = applyMode;", applySandbox);
  // Process exists (gameFound true) but the window is not on screen:
  // switching to play mode must NOT show the overlay.
  applySandbox.applyModeTest(policy.MODE_PLAY);
  assert.strictEqual(shownCount, 0, "a bare StarCitizen.exe process must not show the overlay");
  // Keep-visible on: the same poll must show it (the documented exception).
  applySandbox.keepOverlayVisible = true;
  applySandbox.applyModeTest(policy.MODE_PLAY);
  assert.strictEqual(shownCount, 1, "keep-visible still shows the overlay");
  // A real game window on screen: play mode shows it.
  applySandbox.keepOverlayVisible = false;
  applySandbox.gameOnScreenFlag = true;
  applySandbox.gameFound = true;
  applySandbox.applyModeTest(policy.MODE_PLAY);
  assert.strictEqual(shownCount, 2, "a real on-screen game window shows the overlay");
  console.log("HUD-13 applyMode play-mode process-only guard: ok");
  console.log("HUD-13 overlay visibility rule, persistence and wiring: ok");
}

// 6. HUD-13 review correction 2 (behavioral): the window-liveness probe.
// A process-only detection row is judged by a FRESH grab of the game window
// source. A running Wayland session (grab succeeds) keeps the overlay
// visible during normal play; a leftover process with no game window (grab
// fails) does not. The probe runs independently of the reader.
(async () => {
  const root = path.join(__dirname, "..");
  const vis = require(path.join(root, "src", "main", "overlay-visibility.js"));
  const captureLib = require(path.join(root, "src", "main", "capture-round.js"));
  const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
  const vm = require("vm");
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // Slice the capture block that holds probeWindowLiveness: from the capture
  // marker to stopReaderRounds (the same range the capture tests slice).
  const blockStart = mainSrc.indexOf("// --- real window capture (HUD-2 correction) ---");
  const blockEnd = mainSrc.indexOf("function stopReaderRounds()");
  assert.ok(blockStart > 0 && blockEnd > blockStart, "capture block must be found in main.js");
  const block = mainSrc.slice(blockStart, blockEnd);

  const frameBytes = new Uint8Array(32 * 24 * 3);
  for (let i = 0; i < frameBytes.length; i++) frameBytes[i] = (i * 13) & 0xff;

  function makeProbeSandbox(sources, grabResult, expectedSourceId) {
    const sandbox = {
      captureLib,
      capturePolicy,
      gameWindowLiveAt: 0,
      IS_WAYLAND: true,
      readerSourceId: null,
      readerRoundInFlight: false,
      readerTimer: null,
      readerEnabled: true,
      supervisor: null,
      readerRound: () => {},
      defaultGrabSourceFrame: null,
      desktopCapturer: null,
      path,
      fs,
      __dirname: path.join(root, "src", "main"),
      requireIrisReaderModule: () => require(path.join(root, "src", "renderer", "iris-reader", "iris-reader.js")),
      IRIS_WASM_PATH: path.join(root, "src", "renderer", "iris-reader", "iris.wasm"),
      captureDeps: {
        desktopCapturer: { getSources: async () => sources },
        grabSourceFrame: async ({ sourceId }) => {
          assert.strictEqual(sourceId, expectedSourceId || "window:9", "the probe must target the expected window source");
          return grabResult;
        },
        irisReader: null,
      },
      Date,
      Promise,
      Math,
      JSON,
      console,
    };
    vm.createContext(sandbox);
    vm.runInContext(block, sandbox);
    // The block declares its own `const captureDeps` (module scope), so a
    // sandbox-injected captureDeps is shadowed. Expose the block's own object
    // after the run and inject the synthetic deps into THAT.
    vm.runInContext(
      "this.probeWindowLiveness = probeWindowLiveness;" +
      "this.__getLive = () => gameWindowLiveAt;" +
      "this.__deps = captureDeps;",
      sandbox);
    sandbox.__deps.desktopCapturer = sandbox.captureDeps.desktopCapturer;
    sandbox.__deps.grabSourceFrame = sandbox.captureDeps.grabSourceFrame;
    sandbox.__deps.irisReader = null;
    return sandbox;
  }

  const gameSources = [
    { id: "screen:0", name: "Entire screen", display_id: "" },
    { id: "window:9", name: "Star Citizen", display_id: "1" },
  ];

  // A running Wayland session: the grab succeeds -> liveness refreshed ->
  // the process-only row counts as on screen -> the overlay shows.
  const liveSandbox = makeProbeSandbox(gameSources, { bytes: frameBytes, width: 32, height: 24 });
  const grabbed = await liveSandbox.probeWindowLiveness();
  assert.strictEqual(grabbed, true, "a successful grab must report liveness");
  assert.ok(liveSandbox.__getLive() > 0, "a successful grab must stamp the liveness time");
  const procRow = { id: "wayland-proc", via: "proc-wayland", x: 0, y: 0, width: 1920, height: 1080 };
  assert.strictEqual(vis.gameRowIsOnScreen(procRow, liveSandbox.__getLive()), true,
    "a running Wayland session (fresh grab) must count as on screen");
  assert.strictEqual(vis.overlayShouldShow({ gameDetected: vis.gameRowIsOnScreen(procRow, liveSandbox.__getLive()), interact: false, keepVisible: false }), true,
    "a running Wayland session must show the overlay during normal play");

  // A leftover process with no game window: no game source -> no grab ->
  // liveness stays 0 -> the process-only row does NOT count -> hidden.
  const leftoverSandbox = makeProbeSandbox(
    [{ id: "screen:0", name: "Entire screen", display_id: "" }],
    { bytes: frameBytes, width: 32, height: 24 });
  const grabbedLeftover = await leftoverSandbox.probeWindowLiveness();
  assert.strictEqual(grabbedLeftover, false, "no game window source must not report liveness");
  assert.strictEqual(leftoverSandbox.__getLive(), 0, "no game window source must leave liveness cleared");
  assert.strictEqual(vis.gameRowIsOnScreen(procRow, leftoverSandbox.__getLive()), false,
    "a leftover process with no game window must not count as on screen");
  assert.strictEqual(vis.overlayShouldShow({ gameDetected: vis.gameRowIsOnScreen(procRow, leftoverSandbox.__getLive()), interact: false, keepVisible: false }), false,
    "a leftover process must not show the overlay");

  // A game source that fails the grab (window gone mid-probe): liveness
  // cleared -> hidden. (Boot/shutdown case.)
  const failSandbox = makeProbeSandbox(gameSources, null);
  const grabbedFail = await failSandbox.probeWindowLiveness();
  assert.strictEqual(grabbedFail, false, "a failed grab must not report liveness");
  assert.strictEqual(failSandbox.__getLive(), 0, "a failed grab must leave liveness cleared");

  // The Wayland portal window is the reader's own selection policy: when no
  // source carries an identifying name, the window the user picked in the
  // portal dialog proves liveness (its synthetic name often lacks "Star
  // Citizen"). A whole-desktop row alone never does (leftover case above).
  const portalSandbox = makeProbeSandbox(
    [{ id: "window:7", name: "", display_id: "1" }],
    { bytes: frameBytes, width: 32, height: 24 },
    "window:7");
  const grabbedPortal = await portalSandbox.probeWindowLiveness();
  assert.strictEqual(grabbedPortal, true, "the selected portal window may prove liveness when no source is named");
  assert.ok(portalSandbox.__getLive() > 0, "the portal grab must stamp the liveness time");
  console.log("HUD-13 window-liveness probe (running vs leftover process): ok");
  console.log("# done test_hud10_wayland_observed_tabs.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
