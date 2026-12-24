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
  // A process-only detection row (Wayland) is running when not hidden:
  // the launcher alone does not start the game process, so a bare
  // StarCitizen.exe process with no hidden verdict counts as running.
  assert.strictEqual(vis.gameRowIsOnScreen({ id: "wayland-proc", via: "proc-wayland" }), true);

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
  console.log("HUD-13 overlay visibility rule, persistence and wiring: ok");
}

console.log("# done test_hud10_wayland_observed_tabs.js");
