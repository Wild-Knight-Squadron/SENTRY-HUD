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

// 6. HUD-13 review correction 3 (behavioral): the follow poll never probes.
// A process-only detection row is judged by the capture the reader ALREADY
// has (the cached readerSourceId + the kept-alive stream). Repeated follow
// polls must NOT call getSources (each call opens a new ScreenCast portal
// session on Wayland - the repeating prompt of issue #9) and must never open
// a capture of their own. A running Wayland session (the reader's kept-alive
// stream grabs fresh frames) still shows the overlay; a leftover process
// with no game window (no approved capture, or an ended stream) stays
// hidden.
async function testFollowPollNeverProbes() {
  const root = path.join(__dirname, "..");
  const vis = require(path.join(root, "src", "main", "overlay-visibility.js"));
  const captureLib = require(path.join(root, "src", "main", "capture-round.js"));
  const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
  const policy = require(path.join(root, "src", "main", "window-policy.js"));
  const vm = require("vm");
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

  // Source gate: the poll path must never call the capture listing again.
  assert.ok(!mainSrc.includes("probeWindowLiveness"), "the follow poll must not probe (removed in correction 3)");
  const syncStart = mainSrc.indexOf("function syncOverlay() {");
  const syncEnd = mainSrc.indexOf("// Apply the shared visibility rule");
  assert.ok(syncStart > 0 && syncEnd > syncStart, "syncOverlay block must be found");
  const syncBlock = mainSrc.slice(syncStart, syncEnd);
  // Comment-tolerant gate: strip // line comments before scanning so the
  // gate asserts real calls, not mentions.
  const syncCode = syncBlock.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.ok(!syncCode.includes("getSources"), "syncOverlay must never call getSources");
  assert.ok(!syncCode.includes("listCaptureSources"), "syncOverlay must never list capture sources");
  assert.ok(!syncCode.includes("captureLib"), "syncOverlay must never touch the capture library");

  const frameBytes = new Uint8Array(32 * 24 * 3);
  for (let i = 0; i < frameBytes.length; i++) frameBytes[i] = (i * 13) & 0xff;
  const procRow = { id: "wayland-proc", via: "proc-wayland", x: 0, y: 0, width: 1920, height: 1080 };

  // Sandbox driving the REAL syncOverlay + readerCaptureRound blocks with a
  // poisoned getSources: any call from the poll path fails the test loudly.
  function makePollSandbox(opts) {
    const o = opts || {};
    let getSourcesCalls = 0;
    let grabCalls = 0;
    const shown = [];
    const sandbox = {
      captureLib,
      capturePolicy,
      overlayVisibility: vis,
      policy,
      MODE_PLAY: policy.MODE_PLAY,
      MODE_INTERACT: policy.MODE_INTERACT,
      gameFound: false,
      gameDetectedVia: "",
      gameOnScreenFlag: false,
      gameWindowLiveAt: 0,
      captureStreamEnded: false,
      readerSourceId: o.readerSourceId === undefined ? null : o.readerSourceId,
      readerRoundInFlight: false,
      readerTimer: null,
      readerEnabled: o.readerEnabled === undefined ? true : o.readerEnabled,
      readerSupervisor: null,
      readerRound: () => {},
      readerSupervisor: {
        frameFingerprint: () => "",
        round: () => ({ delayMs: 0, tags: [] }),
      },
      IS_WAYLAND: true,
      waylandPromptBlocked: false,
      readerCaptureNotice: null,
      pushReaderState: () => {},
      supervisor: null,
      hudMode: policy.MODE_PLAY,
      keepOverlayVisible: false,
      lastGameRow: null,
      lastGameRect: null,
      overlayVisible: () => true,
      overlayBoundsForGameRect: () => null,
      primaryDisplayArea: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
      pushOverlayStatus: () => {},
      refreshReaderFactsAndSync: () => {},
      controlWindow: null,
      overlayIgnoreMouseOptions: policy.overlayIgnoreMouseOptions,
      normalizeMode: policy.normalizeMode,
      overlayWindow: {
        isDestroyed: () => false,
        isVisible: () => shown.length > 0,
        setFocusable: () => {},
        setIgnoreMouseEvents: () => {},
        setBounds: () => {},
        focus: () => {},
        show() { shown.push("show"); },
        showInactive() { shown.push("showInactive"); },
        hide() { shown.length = 0; },
        webContents: { send: () => {} },
      },
      findGameWindow: async () => (o.row === undefined ? procRow : o.row),
      defaultGrabSourceFrame: null,
      desktopCapturer: null,
      path,
      fs,
      __dirname: path.join(root, "src", "main"),
      requireIrisReaderModule: () => require(path.join(root, "src", "renderer", "iris-reader", "iris-reader.js")),
      IRIS_WASM_PATH: path.join(root, "src", "renderer", "iris-reader", "iris.wasm"),
      captureDeps: {
        desktopCapturer: {
          getSources: async () => {
            getSourcesCalls += 1;
            return [
              { id: "screen:0", name: "Entire screen", display_id: "" },
              { id: "window:9", name: "Star Citizen", display_id: "1" },
            ];
          },
        },
        grabSourceFrame: async ({ sourceId }) => {
          grabCalls += 1;
          assert.strictEqual(sourceId, "window:9");
          return o.grabResult === undefined ? { bytes: frameBytes, width: 32, height: 24 } : o.grabResult;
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
    const captureStart = mainSrc.indexOf("// --- real window capture (HUD-2 correction) ---");
    const captureEnd = mainSrc.indexOf("function stopReaderRounds()");
    assert.ok(captureStart > 0 && captureEnd > captureStart, "capture block must be found in main.js");
    vm.runInContext(mainSrc.slice(captureStart, captureEnd), sandbox);
    vm.runInContext(mainSrc.slice(syncStart, mainSrc.indexOf("function startFollowing()")), sandbox);
    vm.runInContext(
      "this.syncOverlay = syncOverlay;" +
      "this.readerCaptureRound = readerCaptureRound;" +
      "this.__getLive = () => gameWindowLiveAt;" +
      "this.__getSourceId = () => readerSourceId;" +
      "this.__ended = () => captureStreamEnded;" +
      "this.__setEnded = (v) => { captureStreamEnded = Boolean(v); };" +
      "this.__deps = captureDeps;",
      sandbox);
    sandbox.__deps.desktopCapturer = sandbox.captureDeps.desktopCapturer;
    sandbox.__deps.grabSourceFrame = sandbox.captureDeps.grabSourceFrame;
    sandbox.__deps.irisReader = null;
    sandbox.__shownCount = 0;
    // Count shows through the fake overlay window.
    const fakeOverlay = sandbox.overlayWindow;
    const origShow = fakeOverlay.show;
    const origShowInactive = fakeOverlay.showInactive;
    fakeOverlay.show = function () { sandbox.__shownCount += 1; origShow.call(this); };
    fakeOverlay.showInactive = function () { sandbox.__shownCount += 1; origShowInactive.call(this); };
    sandbox.__getSourcesCalls = () => getSourcesCalls;
    sandbox.__grabCalls = () => grabCalls;
    return sandbox;
  }

  // (a) REPEATED FOLLOW POLLS with the process-only row never call
  // getSources. Case 1: no approved capture at all (reader off / never
  // granted). Case 2: the reader holds a cached source; the poll still must
  // not list or grab anything (only reader rounds do that).
  const noCapture = makePollSandbox({ readerSourceId: null });
  for (let i = 0; i < 5; i++) {
    await noCapture.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(noCapture.__getSourcesCalls(), 0, "the follow poll must never call getSources (issue #9 prompt loop)");
  assert.strictEqual(noCapture.__grabCalls(), 0, "the follow poll must never open a capture");
  assert.strictEqual(noCapture.__shownCount, 0, "a bare process with no capture must never show the overlay");
  assert.strictEqual(noCapture.__getLive(), 0, "no capture means no liveness stamp");

  const cached = makePollSandbox({ readerSourceId: "window:9", readerEnabled: false });
  for (let i = 0; i < 5; i++) {
    await cached.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(cached.__getSourcesCalls(), 0, "repeated polls with a cached source must not call getSources");
  assert.strictEqual(cached.__grabCalls(), 0, "repeated polls with a cached source must not grab (no new prompt)");
  assert.strictEqual(cached.__shownCount, 0, "a cached source alone (no fresh grab) must not show the overlay");

  // (b) A RUNNING Wayland SESSION keeps the overlay shown: the reader's
  // kept-alive stream grabs fresh frames (stamping liveness); the poll reads
  // only that stamp and shows the overlay - without any getSources call.
  const running = makePollSandbox({ readerSourceId: "window:9", readerEnabled: true });
  await running.readerCaptureRound();
  assert.ok(running.__getLive() > 0, "a successful reader grab must stamp liveness");
  await running.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(running.__getSourcesCalls(), 0, "the running-session poll must never call getSources");
  assert.ok(running.__shownCount >= 1, "a running Wayland session (fresh grab) must show the overlay");
  assert.strictEqual(running.__getSourceId(), "window:9", "the reader must keep its cached source across rounds");

  // (c) The capture track ENDED (the user stopped sharing / window went
  // away): liveness is cleared and the overlay hides; further polls stay
  // silent (no re-prompt, no re-grab).
  running.__setEnded(true);
  running.__shownCount = 0;
  await running.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(running.__getLive(), 0, "an ended capture must clear the liveness stamp");
  assert.strictEqual(running.__shownCount, 0, "an ended capture must hide the overlay");
  for (let i = 0; i < 3; i++) {
    await running.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(running.__getSourcesCalls(), 0, "after the stream ended the poll must never re-prompt");

  // (d) A LEFTOVER PROCESS with no game window stays hidden: no approved
  // capture exists, so repeated polls neither show nor prompt. (Boot,
  // shutdown and leftover-process cases all land here.)
  const leftover = makePollSandbox({ readerSourceId: null, readerEnabled: false, grabResult: null });
  for (let i = 0; i < 3; i++) {
    await leftover.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(leftover.__shownCount, 0, "a leftover process with no game window must never show the overlay");
  assert.strictEqual(leftover.__getSourcesCalls(), 0, "a leftover process must never trigger a portal prompt");

  // (e) The game process EXITING (no row at all) hides the overlay and
  // clears the stamp, even after a fresh grab.
  const exited = makePollSandbox({ readerSourceId: "window:9", readerEnabled: true, row: null });
  exited.__shownCount = 0;
  await exited.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(exited.__getLive(), 0, "the game process exiting must clear the liveness stamp");
  assert.strictEqual(exited.__shownCount, 0, "the game process exiting must hide the overlay");
  console.log("HUD-13 follow poll reuses the reader capture (no getSources, no prompt loop): ok");
}

(async () => {
  await testFollowPollNeverProbes();
  console.log("# done test_hud10_wayland_observed_tabs.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
