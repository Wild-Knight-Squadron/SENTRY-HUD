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
  assert.ok(authState.statusText({ signedIn: true, method: "navcom-id", handle: "EXAMPLE_PILOT" }).includes("EXAMPLE_PILOT"));
  assert.ok(authState.statusText({ signedIn: true, method: "api-key", handle: "EXAMPLE_PILOT" }).includes("EXAMPLE_PILOT"));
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

  // 2b. HUD-13 review correction 4: a process-only detection row (the Wayland
  // /proc fallback) is judged by evidence that needs NO capture listing and
  // NO prompt. On KDE Wayland the window list cannot see the game window, so
  // a RUNNING session is detected only as this row:
  //   - an ended track or a failed grab (provenGone) PROVES the window is
  //     gone -> hidden;
  //   - a live un-ended kept-alive stream (streamLive) proves the window is
  //     there -> shown (reader off, before a grab, or between slow backoff
  //     rounds all keep the overlay shown);
  //   - a fresh grab stamp is positive evidence too (outlives the slowest
  //     reader backoff: LIVENESS_FRESH_MS > the 10 s backoff cap);
  //   - with no signal either way (reader off, never approved, cancelled
  //     prompt) the row COUNTS: the HUD must not hide a running game it
  //     cannot prove otherwise (documented trade-off - a leftover/booting/
  //     shutdown process cannot be told apart on Wayland without a capture).
  const procRowWayland = { id: "wayland-proc", x: 0, y: 0, width: 1920, height: 1080, state: "", windowClass: "StarCitizen.exe", title: "Star Citizen", via: "proc-wayland" };
  assert.strictEqual(vis.isProcessOnlyRow(procRowWayland), true);
  assert.strictEqual(vis.isProcessOnlyRow({ id: "0x9", via: "proc" }), true);
  assert.strictEqual(vis.isProcessOnlyRow({ id: "wayland-proc", via: "wmctrl" }), true);
  assert.strictEqual(vis.isProcessOnlyRow({ id: "0x1", via: "wmctrl" }), false);
  assert.strictEqual(vis.isProcessOnlyRow(null), false);
  // An ended track / failed grab proves the window gone: hidden.
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, { provenGone: true }), false, "an ended track must prove the window gone");
  assert.strictEqual(vis.gameRowIsOnScreen({ id: "x", via: "proc" }, { provenGone: true, streamLive: true, liveFrame: Date.now() }), false, "gone proof wins over every other signal");
  // A live un-ended stream proves the window is there: shown (reader off,
  // no grab yet, or between slow backoff rounds).
  const freshNow = Date.now();
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, { streamLive: true, liveFrame: 0 }), true, "a live stream must keep the overlay shown");
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, { streamLive: true, liveFrame: freshNow - 60000 }), true, "a live stream never goes stale");
  // A fresh grab stamp counts; it outlives the slowest reader backoff.
  assert.ok(vis.LIVENESS_FRESH_MS > 10000, "the freshness window must outlive the 10 s reader backoff cap");
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, { liveFrame: freshNow }), true, "a fresh grab must count as on screen");
  // Reader rounds more than 4 s apart (the old window) must not blink the
  // overlay off: a stamp from 10.5 s ago is still fresh.
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, { liveFrame: freshNow - 10500 }), true, "a slow reader round must not hide the overlay");
  assert.strictEqual(vis.livenessIsFresh(freshNow - 10500, freshNow), true);
  // livenessIsFresh: missing/invalid never fresh; future (clock skew) fresh.
  assert.strictEqual(vis.livenessIsFresh(0, freshNow), false);
  assert.strictEqual(vis.livenessIsFresh(null, freshNow), false);
  assert.strictEqual(vis.livenessIsFresh(undefined, freshNow), false);
  assert.strictEqual(vis.livenessIsFresh("junk", freshNow), false);
  assert.strictEqual(vis.livenessIsFresh(freshNow, freshNow), true);
  assert.strictEqual(vis.livenessIsFresh(freshNow - vis.LIVENESS_FRESH_MS, freshNow), true);
  assert.strictEqual(vis.livenessIsFresh(freshNow - vis.LIVENESS_FRESH_MS - 1, freshNow), false);
  assert.strictEqual(vis.livenessIsFresh(freshNow + 1000, freshNow), true, "clock skew never a false hide");
  // No signal either way (reader off, never approved, cancelled prompt): the
  // row counts - the HUD never hides a running game it cannot prove
  // otherwise (documented trade-off).
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, {}), true, "no evidence either way must not hide a possibly-running game");
  assert.strictEqual(vis.gameRowIsOnScreen(procRowWayland, { streamLive: false, liveFrame: 0 }), true);
  // And the full show rule for the process-only case.
  const procStreamVisible = vis.overlayShouldShow({ gameDetected: vis.gameRowIsOnScreen(procRowWayland, { streamLive: true }), interact: false, keepVisible: false });
  assert.strictEqual(procStreamVisible, true, "a running Wayland session (live stream) must show the overlay");
  const procGoneHidden = vis.overlayShouldShow({ gameDetected: vis.gameRowIsOnScreen(procRowWayland, { provenGone: true }), interact: false, keepVisible: false });
  assert.strictEqual(procGoneHidden, false, "an ended capture must hide the overlay");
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

// 6. HUD-13 review correction 4 (behavioral): the follow poll never probes,
// and the process-only row is judged by evidence that needs NO capture and
// NO prompt. Repeated follow polls must NOT call getSources (each call opens
// a new ScreenCast portal session on Wayland - the repeating prompt of issue
// #9) and must never open a capture of their own. The overlay stays shown
// during normal Wayland play with the reader OFF, before an approved
// capture, and after a cancelled prompt (no evidence either way -> the
// running game is never hidden); a live kept-alive stream keeps it shown
// even when reader rounds are slower than the old 4 s window; an ended
// track, a failed grab or the process exiting hides it.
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
      gameWindowLiveAt: o.liveAt === undefined ? 0 : o.liveAt,
      captureStreamLive: o.streamLive === true,
      captureStreamGone: o.gone === true,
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
      waylandPromptBlocked: o.promptBlocked === true,
      readerCaptureNotice: null,
      pushReaderState: () => {},
      supervisor: null,
      hudMode: policy.MODE_PLAY,
      keepOverlayVisible: false,
      // Issue #16: the remembered window pick and the settings store are
      // referenced by the Wayland capture path (rememberWindowPick /
      // clearRememberedWindow). Seed both so the block runs.
      rememberedWindow: null,
      settingsStore: null,
      windowMemory: require(path.join(root, "src", "main", "window-memory.js")),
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
      "this.__streamLive = () => captureStreamLive;" +
      "this.__streamGone = () => captureStreamGone;" +
      "this.__setStreamLive = (v) => { captureStreamLive = Boolean(v); };" +
      "this.__setStreamGone = (v) => { captureStreamGone = Boolean(v); if (captureStreamGone) { captureStreamLive = false; gameWindowLiveAt = 0; } };" +
      "this.stopCaptureStream = stopCaptureStream;" +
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
  assert.strictEqual(noCapture.__getLive(), 0, "no capture means no liveness stamp");
  // No evidence either way (reader off, never approved): a running Wayland
  // game must NOT be hidden - the overlay stays shown (documented trade-off).
  assert.ok(noCapture.__shownCount >= 1, "a running Wayland game with no approved capture must keep the overlay shown");

  const cached = makePollSandbox({ readerSourceId: "window:9", readerEnabled: false });
  for (let i = 0; i < 5; i++) {
    await cached.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(cached.__getSourcesCalls(), 0, "repeated polls with a cached source must not call getSources");
  assert.strictEqual(cached.__grabCalls(), 0, "repeated polls with a cached source must not grab (no new prompt)");

  // (a2) The reader OFF with a live kept-alive stream: the poll reads only
  // the stream flag (no getSources, no grab) and keeps the overlay shown.
  const readerOff = makePollSandbox({ readerSourceId: "window:9", readerEnabled: false, streamLive: true });
  for (let i = 0; i < 5; i++) {
    await readerOff.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(readerOff.__getSourcesCalls(), 0, "a live stream with the reader off must never call getSources");
  assert.strictEqual(readerOff.__grabCalls(), 0, "a live stream with the reader off must never grab");
  assert.ok(readerOff.__shownCount >= 1, "a running Wayland game with the reader off and a live stream must keep the overlay shown");

  // (a3) The portal prompt was CANCELLED (waylandPromptBlocked): no stream
  // exists, no re-prompt, and the running game is still not hidden.
  const cancelled = makePollSandbox({ readerSourceId: null, readerEnabled: true, promptBlocked: true });
  for (let i = 0; i < 5; i++) {
    await cancelled.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(cancelled.__getSourcesCalls(), 0, "a cancelled prompt must never trigger a new portal session");
  assert.ok(cancelled.__shownCount >= 1, "a cancelled prompt must not hide a running Wayland game");

  // (b) A RUNNING Wayland SESSION keeps the overlay shown: the reader's
  // kept-alive stream grabs fresh frames (stamping liveness + the live
  // stream flag); the poll reads only those and shows the overlay - without
  // any getSources call.
  const running = makePollSandbox({ readerSourceId: "window:9", readerEnabled: true });
  await running.readerCaptureRound();
  assert.ok(running.__getLive() > 0, "a successful reader grab must stamp liveness");
  assert.strictEqual(running.__streamLive(), true, "a successful grab must mark the kept-alive stream live");
  await running.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(running.__getSourcesCalls(), 0, "the running-session poll must never call getSources");
  assert.ok(running.__shownCount >= 1, "a running Wayland session (fresh grab) must show the overlay");
  assert.strictEqual(running.__getSourceId(), "window:9", "the reader must keep its cached source across rounds");

  // (b2) Reader rounds SLOWER than the old 4 s freshness window: a stamp
  // from more than 4 s ago (but within the new window) must NOT blink the
  // overlay off, and a live stream keeps it shown regardless.
  const slowRounds = makePollSandbox({ readerSourceId: "window:9", readerEnabled: true, streamLive: true, liveAt: Date.now() - 6000 });
  for (let i = 0; i < 3; i++) {
    await slowRounds.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.ok(slowRounds.__shownCount >= 1, "reader rounds more than 4 s apart must not hide the overlay");
  const staleOnly = makePollSandbox({ readerSourceId: "window:9", readerEnabled: true, liveAt: Date.now() - (vis.LIVENESS_FRESH_MS + 2000) });
  await staleOnly.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.ok(staleOnly.__shownCount >= 1, "a stale stamp with no stream evidence must still not hide a running game");

  // (c) The capture track ENDED (the user stopped sharing / window went
  // away): the gone proof hides the overlay, and further polls stay silent
  // (no re-prompt, no re-grab).
  running.__setStreamGone(true);
  running.__shownCount = 0;
  await running.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(running.__getLive(), 0, "an ended capture must clear the liveness stamp");
  assert.strictEqual(running.__streamGone(), true, "an ended capture must set the gone proof");
  assert.strictEqual(running.__shownCount, 0, "an ended capture must hide the overlay");
  for (let i = 0; i < 3; i++) {
    await running.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(running.__getSourcesCalls(), 0, "after the stream ended the poll must never re-prompt");
  assert.strictEqual(running.__shownCount, 0, "the gone proof must keep the overlay hidden across polls");

  // (c2) A FAILED GRAB through the stream is a transient pause, not a gone
  // proof (the track may still be live): the cached source is dropped, the
  // round takes the pause path (the reader's own one-shot chooser decides
  // next), and the poll keeps the live stream shown without re-listing.
  const failedGrab = makePollSandbox({ readerSourceId: "window:9", readerEnabled: true, streamLive: true, grabResult: null });
  await failedGrab.readerCaptureRound();
  assert.strictEqual(failedGrab.__getSourceId(), null, "a failed grab must drop the cached source");
  assert.strictEqual(failedGrab.__streamLive(), true, "a failed grab must not clear a live stream");
  assert.strictEqual(failedGrab.__streamGone(), false, "a failed grab is not a gone proof while the track is live");
  const failedGrabListCalls = failedGrab.__getSourcesCalls();
  await failedGrab.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.ok(failedGrab.__shownCount >= 1, "a live stream must keep the overlay shown across a failed grab");
  assert.strictEqual(failedGrab.__getSourcesCalls(), failedGrabListCalls, "the follow poll must never re-list sources after a failed grab");

  // (d) A LEFTOVER PROCESS with no game window: with no evidence either way
  // AND no earlier gone proof the HUD cannot tell it apart from a running
  // game on Wayland without a capture, so it keeps the overlay shown (the
  // documented trade-off, stated in the hand-in) - and never prompts.
  // The trade-off does NOT apply once a gone proof exists (case d2).
  const leftover = makePollSandbox({ readerSourceId: null, readerEnabled: false, grabResult: null });
  for (let i = 0; i < 3; i++) {
    await leftover.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(leftover.__getSourcesCalls(), 0, "a leftover process must never trigger a portal prompt");
  // (d2) HUD-13 review correction 5: the gone proof is ONE-WAY. Once ANY
  // gone proof exists (an ended stream, a failed grab, the process exit), a
  // leftover process IS hidden - and turning the reader off afterwards must
  // NOT show it again while the process-only row remains. Only a fresh
  // successful grab (or a new approved stream) proves the window is back.
  const leftoverGone = makePollSandbox({ readerSourceId: null, readerEnabled: false, gone: true });
  for (let i = 0; i < 3; i++) {
    await leftoverGone.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(leftoverGone.__shownCount, 0, "a leftover process with a gone proof must stay hidden");
  // Turning the reader off (stopCaptureStream / stopReaderRounds) must not
  // clear the gone proof: the sandbox models the reader-off path by keeping
  // gone set (production no longer clears it in stopCaptureStream or
  // stopReaderRounds - asserted at the source level in testCorrection5).
  leftoverGone.__setStreamGone(true);
  for (let i = 0; i < 3; i++) {
    await leftoverGone.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(leftoverGone.__shownCount, 0, "turning the reader off must not show the overlay again while a gone proof remains");
  assert.strictEqual(leftoverGone.__streamGone(), true, "the gone proof must survive the reader-off path");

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

// 7. HUD-13 review correction 4 cleanups: the ended-stream report is gated
// on the capture-host window (event.sender), the capture host re-arms its
// ended-report guard when a NEW kept-alive stream opens (so a later end of
// the same source id is still reported), and the reader round keeps a line
// break before the grab call.
async function testCaptureEndedReportCleanups() {
  const root = path.join(__dirname, "..");
  const vm = require("vm");
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const hostSrc = fs.readFileSync(path.join(root, "src", "renderer", "capture-host.js"), "utf8");

  // (1) The "hud:capture-stream-ended" handler must check event.sender
  // against the capture-host window: a report from any other window is
  // ignored. Behavioral: drive the REAL handler block in a vm sandbox.
  const handlerStart = mainSrc.indexOf('ipcMain.on("hud:capture-stream-ended"');
  assert.ok(handlerStart > 0, "the capture-stream-ended handler must exist");
  const handlerEnd = mainSrc.indexOf("});", handlerStart);
  assert.ok(handlerEnd > handlerStart, "the handler block must close");
  const handlerBlock = mainSrc.slice(handlerStart, handlerEnd + 3);
  assert.ok(handlerBlock.includes("event.sender"), "the ended report must come from the capture-host window (event.sender)");

  let handled = 0;
  const endedSandbox = {
    ipcMain: {
      on: (channel, fn) => { endedSandbox.__handler = fn; },
    },
    readerSourceId: "window:9",
    captureStreamGone: false,
    captureStreamLive: true,
    gameWindowLiveAt: 12345,
    captureHostWindow: { isDestroyed: () => false, webContents: { id: 7 } },
    lastGameRow: null,
    overlayVisibility: require(path.join(root, "src", "main", "overlay-visibility.js")),
    applyOverlayVisibility: () => { handled += 1; },
    console,
  };
  vm.createContext(endedSandbox);
  vm.runInContext(handlerBlock, endedSandbox);
  // A foreign sender is ignored (no state change, no re-apply).
  endedSandbox.__handler({ sender: { id: 99 } }, "window:9");
  assert.strictEqual(endedSandbox.captureStreamGone, false, "a foreign sender must not mark the stream gone");
  assert.strictEqual(handled, 0, "a foreign sender must not re-apply visibility");
  // The capture host itself: the report is handled (gone proof + re-apply).
  endedSandbox.__handler({ sender: { id: 7 } }, "window:9");
  assert.strictEqual(endedSandbox.captureStreamGone, true, "the capture host's ended report must set the gone proof");
  assert.strictEqual(endedSandbox.captureStreamLive, false, "the ended report must clear the live stream");
  assert.strictEqual(endedSandbox.gameWindowLiveAt, 0, "the ended report must clear the liveness stamp");
  assert.strictEqual(handled, 1, "the ended report must re-apply the visibility rule immediately");

  // (2) capture-host.js re-arms the ended-report guard when a NEW kept-alive
  // stream opens (the guard is per-stream, not per source id): a later end
  // of the SAME source id is still reported once.
  const rgba = new Uint8Array(8 * 4 * 4).fill(128);
  let getUserMediaCalls = 0;
  let reportedEndedId = null;
  let trackState = "live";
  const listeners = [];
  const track = {
    get readyState() { return trackState; },
    stop: () => { trackState = "ended"; },
    addEventListener: (ev, fn) => { if (ev === "ended") listeners.push(fn); },
  };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const videoStub = { muted: false, srcObject: null, videoWidth: 8, videoHeight: 4, play: async () => {} };
  const hostSandbox = {
    window: {},
    navigator: {
      mediaDevices: {
        getUserMedia: async () => {
          getUserMediaCalls += 1;
          trackState = "live";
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
  hostSandbox.window.__sentryCaptureEnded = (id) => { reportedEndedId = id; };
  vm.createContext(hostSandbox);
  vm.runInContext(hostSrc, hostSandbox);

  // First kept-alive stream on window:9, then its track ends -> reported.
  const f1 = await hostSandbox.window.__sentryGrabFrame("window:9", { keepAlive: true });
  assert.ok(f1, "the first grab must succeed");
  assert.strictEqual(reportedEndedId, null, "a live stream must not report ended");
  for (const fn of listeners) fn();
  assert.strictEqual(reportedEndedId, "window:9", "the first ended track must be reported once");
  const firstReportCount = listeners.length;
  for (const fn of listeners) fn();
  assert.strictEqual(reportedEndedId, "window:9", "the same ended track must never report twice");

  // A NEW kept-alive stream on the SAME source id re-arms the guard: its
  // end is reported again (getUserMedia called a second time).
  hostSandbox.window.__sentryStopCapture();
  const f2 = await hostSandbox.window.__sentryGrabFrame("window:9", { keepAlive: true });
  assert.ok(f2, "the reopened stream must grab");
  assert.strictEqual(getUserMediaCalls, 2, "a new kept-alive stream must call getUserMedia again");
  assert.strictEqual(reportedEndedId, "window:9", "the guard reset must not re-report the old stream");
  const newListeners = listeners.slice(firstReportCount);
  assert.ok(newListeners.length >= 1, "the new stream must register its own ended listener");
  for (const fn of newListeners) fn();
  assert.strictEqual(reportedEndedId, "window:9", "the new stream's end must be reported");

  // (3) The reader round keeps a line break before the frame = ... line that
  // follows the closing brace (the correction-3 squashed `}    frame =`).
  assert.ok(mainSrc.includes("}\n    frame = await captureLib.grabGameWindowFrame({"),
    "the reader round must keep a line break before the grab call");
  console.log("HUD-13 capture-ended report cleanups (sender gate, guard reset, line break): ok");
}

// 8. HUD-13 review correction 5 (behavioral): the gone proof is ONE-WAY.
// Stopping the capture stream (the reader-off path: reader:set-enabled ->
// stopCaptureStream), stopping reader rounds, or turning the reader off must
// NOT clear the gone proof. A leftover StarCitizen.exe process whose game
// window is gone (an ended capture proved it) keeps the overlay hidden even
// when the reader is toggled afterwards; only a fresh successful grab (or a
// new approved stream) proves the window is back and clears the proof.
async function testGoneProofIsOneWay() {
  const root = path.join(__dirname, "..");
  const vis = require(path.join(root, "src", "main", "overlay-visibility.js"));
  const captureLib = require(path.join(root, "src", "main", "capture-round.js"));
  const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
  const policy = require(path.join(root, "src", "main", "window-policy.js"));
  const vm = require("vm");
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

  // Source gates: the stop paths must never clear the gone proof again.
  const stopCaptureStart = mainSrc.indexOf("function stopCaptureStream() {");
  const stopCaptureEnd = mainSrc.indexOf("let lastCapturedFingerprint");
  assert.ok(stopCaptureStart > 0 && stopCaptureEnd > stopCaptureStart, "stopCaptureStream block must be found");
  const stopCaptureBlock = mainSrc.slice(stopCaptureStart, stopCaptureEnd)
    .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.ok(!/captureStreamGone\s*=/.test(stopCaptureBlock),
    "stopCaptureStream must never write captureStreamGone (the gone proof is one-way)");
  const stopRoundsStart = mainSrc.indexOf("function stopReaderRounds() {");
  const stopRoundsEnd = mainSrc.indexOf("// Decide and apply the reader/capture state from the current facts.");
  assert.ok(stopRoundsStart > 0 && stopRoundsEnd > stopRoundsStart, "stopReaderRounds block must be found");
  const stopRoundsBlock = mainSrc.slice(stopRoundsStart, stopRoundsEnd)
    .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.ok(!/captureStreamGone\s*=/.test(stopRoundsBlock),
    "stopReaderRounds must never write captureStreamGone (the gone proof is one-way)");

  const frameBytes = new Uint8Array(32 * 24 * 3);
  for (let i = 0; i < frameBytes.length; i++) frameBytes[i] = (i * 7) & 0xff;
  const procRow = { id: "wayland-proc", via: "proc-wayland", x: 0, y: 0, width: 1920, height: 1080 };

  // Sandbox driving the REAL capture + syncOverlay blocks (same construction
  // as testFollowPollNeverProbes), plus the real stopCaptureStream.
  function makeStopSandbox() {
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
      captureStreamLive: false,
      captureStreamGone: false,
      readerSourceId: "window:9",
      readerRoundInFlight: false,
      readerTimer: null,
      readerEnabled: true,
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
      // Issue #16: the remembered window pick and the settings store are
      // referenced by the Wayland capture path (rememberWindowPick /
      // clearRememberedWindow). Seed both so the block runs.
      rememberedWindow: null,
      settingsStore: null,
      windowMemory: require(path.join(root, "src", "main", "window-memory.js")),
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
      findGameWindow: async () => procRow,
      defaultGrabSourceFrame: null,
      desktopCapturer: null,
      path,
      fs,
      __dirname: path.join(root, "src", "main"),
      requireIrisReaderModule: () => require(path.join(root, "src", "renderer", "iris-reader", "iris-reader.js")),
      IRIS_WASM_PATH: path.join(root, "src", "renderer", "iris-reader", "iris.wasm"),
      captureDeps: {
        desktopCapturer: {
          getSources: async () => [
            { id: "screen:0", name: "Entire screen", display_id: "" },
            { id: "window:9", name: "Star Citizen", display_id: "1" },
          ],
        },
        grabSourceFrame: async ({ sourceId }) => {
          grabCalls += 1;
          // The merged Wayland acquire path (issue #16) grabs through the
          // portal sentinel source id; the X11/Windows path grabs the matched
          // window id. Accept both so the gone-proof flow (a fresh grab
          // through the kept-alive stream) is exercised end to end.
          assert.ok(sourceId === "window:9" || sourceId === "window:portal:0",
            "the grab must use the matched window id or the Wayland portal sentinel");
          return { bytes: frameBytes, width: 32, height: 24 };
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
    vm.runInContext(mainSrc.slice(mainSrc.indexOf("function syncOverlay() {"), mainSrc.indexOf("function startFollowing()")), sandbox);
    vm.runInContext(
      "this.syncOverlay = syncOverlay;" +
      "this.readerCaptureRound = readerCaptureRound;" +
      "this.stopCaptureStream = stopCaptureStream;" +
      "this.__getLive = () => gameWindowLiveAt;" +
      "this.__streamLive = () => captureStreamLive;" +
      "this.__streamGone = () => captureStreamGone;" +
      "this.__setStreamGone = (v) => { captureStreamGone = Boolean(v); if (captureStreamGone) { captureStreamLive = false; gameWindowLiveAt = 0; } };" +
      "this.__deps = captureDeps;",
      sandbox);
    sandbox.__deps.grabSourceFrame = sandbox.captureDeps.grabSourceFrame;
    sandbox.__deps.desktopCapturer = sandbox.captureDeps.desktopCapturer;
    const fakeOverlay = sandbox.overlayWindow;
    const origShow = fakeOverlay.show;
    const origShowInactive = fakeOverlay.showInactive;
    sandbox.__shownCount = 0;
    fakeOverlay.show = function () { sandbox.__shownCount += 1; origShow.call(this); };
    fakeOverlay.showInactive = function () { sandbox.__shownCount += 1; origShowInactive.call(this); };
    sandbox.__grabCalls = () => grabCalls;
    return sandbox;
  }

  // (1) The full flow: a running Wayland session grabs (liveness + live
  // stream), the ended track hides the overlay, and turning the reader off
  // afterwards (the real reader:set-enabled -> stopCaptureStream path) must
  // NOT show it again while the process-only row remains. A fresh grab then
  // proves the window is back and shows it again.
  const sb = makeStopSandbox();
  await sb.readerCaptureRound();
  assert.ok(sb.__getLive() > 0, "the initial grab must stamp liveness");
  assert.strictEqual(sb.__streamLive(), true, "the initial grab must mark the stream live");
  await sb.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.ok(sb.__shownCount >= 1, "a running Wayland session must show the overlay");

  // The capture track ends (the window went away): the gone proof hides it.
  sb.__setStreamGone(true);
  sb.__shownCount = 0;
  await sb.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(sb.__streamGone(), true, "the ended track must set the gone proof");
  assert.strictEqual(sb.__shownCount, 0, "the ended track must hide the overlay");

  // Turn the reader OFF: the REAL reader:set-enabled handler path calls
  // stopCaptureStream(). The gone proof must survive it.
  const beforeStop = sb.__grabCalls();
  sb.stopCaptureStream();
  assert.strictEqual(sb.__streamGone(), true, "stopping the capture stream must NOT clear the gone proof");
  assert.strictEqual(sb.__streamLive(), false, "stopping the capture stream clears the live flag");
  assert.strictEqual(sb.__getLive(), 0, "stopping the capture stream clears the liveness stamp");
  assert.strictEqual(sb.__grabCalls(), beforeStop, "stopping the capture stream must not grab");
  // Polls with the leftover process must stay hidden (no re-prompt, no grab).
  const pollsBefore = sb.__grabCalls();
  for (let i = 0; i < 3; i++) {
    await sb.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(sb.__shownCount, 0, "a leftover process with a gone proof must stay hidden after the reader is turned off");
  assert.strictEqual(sb.__grabCalls(), pollsBefore, "the gone proof must keep the poll from grabbing");

  // A fresh successful grab (the reader turned back on with a new approval:
  // stopCaptureStream dropped the cached source and the reader-off path
  // cleared waylandPromptBlocked, so the next round re-acquires and grabs)
  // proves the window is back: the gone proof clears and the overlay shows
  // again.
  sb.waylandPromptBlocked = false;
  await sb.readerCaptureRound();
  assert.strictEqual(sb.__streamGone(), false, "a fresh successful grab must clear the gone proof");
  assert.strictEqual(sb.__streamLive(), true, "a fresh successful grab must mark the stream live");
  await sb.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.ok(sb.__shownCount >= 1, "a fresh approved capture must show the overlay again");

  // (2) The ended-report handler must not be bypassed by the stop path: the
  // handler itself still sets the proof (covered in testCaptureEndedReportCleanups).
  console.log("HUD-13 gone proof is one-way (reader-off cannot resurrect a leftover process): ok");
}

// 9. SENTRY-HUD-Source#19: the restart case. A gone proof left behind by a
// game that has FULLY exited must not stick to the next launch: the follow
// poll clears the proof the moment the Star Citizen process itself is gone,
// so a later launch is judged by fresh evidence instead of a stale proof.
// A leftover process with no game window keeps the proof (the reader-off
// path must not show the overlay again), and the check is a process check
// only - never a capture listing, never a new prompt (issue #9).
async function testRestartAfterFullExit() {
  const root = path.join(__dirname, "..");
  const vis = require(path.join(root, "src", "main", "overlay-visibility.js"));
  const captureLib = require(path.join(root, "src", "main", "capture-round.js"));
  const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
  const policy = require(path.join(root, "src", "main", "window-policy.js"));
  const vm = require("vm");
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

  // Source gates: the process-exit check must exist and must never list or
  // open a capture (no repeating ScreenCast prompt).
  assert.ok(mainSrc.includes("function checkGameProcessExited()"),
    "the full-exit process check must exist (issue #19)");
  const checkStart = mainSrc.indexOf("function checkGameProcessExited() {");
  const checkEnd = mainSrc.indexOf("function findGameWindow() {");
  assert.ok(checkStart > 0 && checkEnd > checkStart, "the process-exit check block must be found");
  const checkBlock = mainSrc.slice(checkStart, checkEnd)
    .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  assert.ok(!checkBlock.includes("getSources"), "the process-exit check must never call getSources");
  assert.ok(!checkBlock.includes("desktopCapturer"), "the process-exit check must never touch desktopCapturer");
  assert.ok(!checkBlock.includes("captureLib"), "the process-exit check must never touch the capture library");
  assert.ok(checkBlock.includes("findStarCitizenInProc()"),
    "the Linux branch of the process-exit check must reuse the /proc scan");
  assert.ok(checkBlock.includes("tasklist"),
    "the Windows branch of the process-exit check must use the tasklist image-name check");

  const frameBytes = new Uint8Array(32 * 24 * 3);
  for (let i = 0; i < frameBytes.length; i++) frameBytes[i] = (i * 11) & 0xff;
  const procRow = { id: "wayland-proc", via: "proc-wayland", x: 0, y: 0, width: 1920, height: 1080 };

  // Sandbox driving the REAL capture + syncOverlay blocks (same construction
  // as the other issue #13 sandboxes), plus an injectable process check so
  // the test never reads /proc or runs tasklist.
  function makeRestartSandbox(opts) {
    const o = opts || {};
    let grabCalls = 0;
    let getSourcesCalls = 0;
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
      captureStreamLive: false,
      captureStreamGone: o.gone === true,
      gameProcessExitedSinceGone: false,
      lastProcessExitCheckAt: 0,
      gameProcessExitChecker: o.processExited === undefined ? null : () => o.processExited,
      readerSourceId: o.readerSourceId === undefined ? null : o.readerSourceId,
      readerRoundInFlight: false,
      readerTimer: null,
      readerEnabled: o.readerEnabled === undefined ? false : o.readerEnabled,
      readerRound: () => {},
      readerSupervisor: {
        frameFingerprint: () => "",
        round: () => ({ delayMs: 0, tags: [] }),
      },
      IS_WAYLAND: true,
      waylandPromptBlocked: o.promptBlocked === true,
      readerCaptureNotice: null,
      pushReaderState: () => {},
      supervisor: null,
      hudMode: policy.MODE_PLAY,
      keepOverlayVisible: false,
      rememberedWindow: null,
      settingsStore: null,
      windowMemory: require(path.join(root, "src", "main", "window-memory.js")),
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
            return [{ id: "window:9", name: "Star Citizen", display_id: "1" }];
          },
        },
        grabSourceFrame: async ({ sourceId }) => {
          grabCalls += 1;
          assert.ok(sourceId === "window:9" || sourceId === "window:portal:0",
            "the grab must use the matched window id or the Wayland portal sentinel");
          return { bytes: frameBytes, width: 32, height: 24 };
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
    // The process-exit check block (issue #19) runs inside the sandbox too:
    // the injected checker seam is a module-scope binding of main.js, so the
    // real function (with its seam) is what the poll must call.
    vm.runInContext(mainSrc.slice(checkStart, checkEnd), sandbox);
    vm.runInContext(mainSrc.slice(mainSrc.indexOf("function syncOverlay() {"), mainSrc.indexOf("function startFollowing()")), sandbox);
    vm.runInContext(
      "this.syncOverlay = syncOverlay;" +
      "this.readerCaptureRound = readerCaptureRound;" +
      "this.__getLive = () => gameWindowLiveAt;" +
      "this.__streamLive = () => captureStreamLive;" +
      "this.__streamGone = () => captureStreamGone;" +
      "this.__setStreamGone = (v) => { captureStreamGone = Boolean(v); if (captureStreamGone) { captureStreamLive = false; gameWindowLiveAt = 0; } };" +
      "this.__getChecker = () => gameProcessExitChecker;" +
      "this.__deps = captureDeps;",
      sandbox);
    sandbox.__deps.grabSourceFrame = sandbox.captureDeps.grabSourceFrame;
    sandbox.__deps.desktopCapturer = sandbox.captureDeps.desktopCapturer;
    const fakeOverlay = sandbox.overlayWindow;
    const origShow = fakeOverlay.show;
    const origShowInactive = fakeOverlay.showInactive;
    sandbox.__shownCount = 0;
    fakeOverlay.show = function () { sandbox.__shownCount += 1; origShow.call(this); };
    fakeOverlay.showInactive = function () { sandbox.__shownCount += 1; origShowInactive.call(this); };
    sandbox.__grabCalls = () => grabCalls;
    sandbox.__getSourcesCalls = () => getSourcesCalls;
    sandbox.__o = o;
    return sandbox;
  }

  // (1) RESTART WITH THE READER OFF: the game was captured, the stream ended
  // (gone proof), the game FULLY exited (no row, process gone) -> the poll
  // clears the proof. Star Citizen starts again and the process-only row is
  // found while the reader is STILL off: the no-evidence trade-off applies
  // (a possibly-running game is never hidden) and the overlay shows again -
  // without any getSources call or new capture (no repeating prompt).
  const restart = makeRestartSandbox({ readerEnabled: false, readerSourceId: null, processExited: true });
  restart.__setStreamGone(true); // the ended track proved the window gone
  restart.__o.row = null;        // the game fully exited: no row at all
  await restart.syncOverlay();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(restart.__streamGone(), false,
    "a fully exited Star Citizen process must clear the gone proof (issue #19)");
  assert.strictEqual(restart.__shownCount, 0, "with no row the overlay stays hidden after the clear");
  const grabsBeforeRelaunch = restart.__grabCalls();
  restart.__o.row = procRow;     // Star Citizen starts again, reader still off
  await restart.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.ok(restart.__shownCount >= 1,
    "the next launch with the reader off must show the overlay again (the stale gone proof must not stick)");
  assert.strictEqual(restart.__getSourcesCalls(), 0,
    "the restart path must never call getSources (no repeating ScreenCast prompt)");
  assert.strictEqual(restart.__grabCalls(), grabsBeforeRelaunch,
    "the follow poll must never open a capture on the restart path");

  // (2) LEFTOVER PROCESS: the gone proof survives the reader-off path when
  // the process is STILL running (the issue's second done-when case). The
  // poll finds the process-only row, the checker says the process is alive,
  // and the proof is never cleared.
  const leftover = makeRestartSandbox({ readerEnabled: false, readerSourceId: null, gone: true, processExited: false });
  for (let i = 0; i < 3; i++) {
    await leftover.syncOverlay();
    await new Promise((r) => setImmediate(r));
  }
  assert.strictEqual(leftover.__streamGone(), true,
    "a leftover StarCitizen.exe process must keep the gone proof");
  assert.strictEqual(leftover.__shownCount, 0,
    "a leftover process with a gone proof must stay hidden when the reader is turned off");
  assert.strictEqual(leftover.__getSourcesCalls(), 0,
    "the leftover check must never list capture sources");
  assert.strictEqual(leftover.__grabCalls(), 0,
    "the leftover check must never start a capture");

  // (3) RESTART WITH THE READER ON: the proof clears on full exit, and the
  // next launch's first reader round re-acquires and grabs (a fresh
  // approval) and shows the overlay again - one listing for the round, no
  // poll-driven prompt.
  const readerOn = makeRestartSandbox({ readerEnabled: true, readerSourceId: null, processExited: true });
  readerOn.__setStreamGone(true);
  readerOn.__o.row = null;
  await readerOn.syncOverlay();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(readerOn.__streamGone(), false,
    "a fully exited process must clear the gone proof with the reader on too");
  readerOn.__o.row = procRow;
  await readerOn.readerCaptureRound();
  assert.strictEqual(readerOn.__streamGone(), false, "the fresh round must not re-set the gone proof");
  assert.ok(readerOn.__grabCalls() >= 1, "the next launch must be able to grab again after the proof cleared");
  await readerOn.syncOverlay();
  await new Promise((r) => setImmediate(r));
  assert.ok(readerOn.__shownCount >= 1, "the next launch with the reader on must show the overlay again");
  console.log("SENTRY-HUD-Source#19 restart after full exit clears the gone proof (leftover keeps it): ok");
}

(async () => {
  await testFollowPollNeverProbes();
  await testCaptureEndedReportCleanups();
  await testGoneProofIsOneWay();
  await testRestartAfterFullExit();
  console.log("# done test_hud10_wayland_observed_tabs.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
