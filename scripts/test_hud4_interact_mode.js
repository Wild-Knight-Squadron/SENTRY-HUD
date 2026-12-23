// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-4 (ticket 1415): interact mode tests.
 *
 * Synthetic fixtures only. Covers:
 * - mode switching (main.js seams: setHudMode single entry point, hotkey
 *   toggle with the 300 ms dedupe, click-through follows the mode),
 * - click-through outside interact mode (window-policy strict boolean:
 *   only the exact "interact" mode takes the mouse),
 * - non-contacts windows hidden outside interact mode (the auxiliary
 *   window visibility rule: registered lookup/report windows are hidden in
 *   play mode and shown only in interact mode),
 * - Esc and Done leave interact mode (overlay.js calls the preload exit
 *   action; the preload bridge exposes it),
 * - interact-mode visuals: the overlay renderer shows the grid/badge/Done
 *   only in interact mode and renders with the mode (sample widgets in
 *   interact mode, never in play mode - drop-in module).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

// --- window-policy: click-through is strictly mode-gated ---
{
  const policy = require(path.join(root, "src", "main", "window-policy.js"));
  assert.strictEqual(policy.HUD_INTERACT_HOTKEY, "CommandOrControl+Shift+S");
  // Outside interact mode the overlay NEVER takes the mouse, whatever the
  // UI thinks (strict boolean test: truthy junk must not capture).
  assert.strictEqual(policy.overlayIgnoreMouseOptions("play").ignore, true);
  assert.strictEqual(policy.overlayIgnoreMouseOptions("yes").ignore, true);
  assert.strictEqual(policy.overlayIgnoreMouseOptions(null).ignore, true);
  assert.strictEqual(policy.overlayIgnoreMouseOptions(1).ignore, true);
  assert.strictEqual(policy.overlayIgnoreMouseOptions("interact").ignore, false);
  // The dedupe decision (same safety net SENTRY Overlay uses).
  assert.deepStrictEqual(policy.shouldAcceptHotkeyTrigger({ now: 1000, prevAt: null }), { accept: true, reason: "accepted" });
  assert.deepStrictEqual(policy.shouldAcceptHotkeyTrigger({ now: 1100, prevAt: 1000 }), { accept: false, reason: "dedupe-window" });
  assert.deepStrictEqual(policy.shouldAcceptHotkeyTrigger({ now: 1301, prevAt: 1000 }), { accept: true, reason: "accepted" });
  assert.strictEqual(policy.shouldAcceptHotkeyTrigger({ now: "junk", prevAt: null }).accept, false);
  console.log("window-policy.js: click-through and dedupe: ok");
}

// --- main.js interact-mode seams (vm slice: applyMode + HUD-4 block) ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // Slice from the applyMode function to the HUD-2 reader marker. The
  // slice contains applyMode + the whole HUD-4 block; it references
  // module-scope state (overlayWindow, hudMode) and the window-policy
  // helpers, all seeded/bound below.
  const start = mainSrc.indexOf("function applyMode(mode) {");
  const end = mainSrc.indexOf("// --- HUD-3: contacts widgets");
  assert.ok(start > 0 && end > start, "HUD-4 block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const policy = require(path.join(root, "src", "main", "window-policy.js"));
  let ignoreSent = null;
  let sentMode = null;
  const overlayWindow = {
    isDestroyed: () => false,
    setIgnoreMouseEvents: (ignore, opts) => { ignoreSent = { ignore, opts }; },
    webContents: { send: (_channel, payload) => { sentMode = payload; } },
  };
  // Two fake auxiliary (lookup/report) windows for the visibility rule.
  function fakeAuxWindow() {
    return { shown: 0, hidden: 0, isDestroyed: () => false, show() { this.shown += 1; }, hide() { this.hidden += 1; } };
  }
  const auxA = fakeAuxWindow();
  const auxB = fakeAuxWindow();
  const auxiliaryWindows = new Map([["lookup", auxA], ["report", auxB]]);

  const sandbox = {
    MODE_PLAY: policy.MODE_PLAY,
    MODE_INTERACT: policy.MODE_INTERACT,
    normalizeMode: policy.normalizeMode,
    overlayIgnoreMouseOptions: policy.overlayIgnoreMouseOptions,
    lookupWindowsVisible: policy.lookupWindowsVisible,
    shouldAcceptHotkeyTrigger: policy.shouldAcceptHotkeyTrigger,
    overlayWindow,
    hudMode: policy.MODE_PLAY,
    lastHotkeyTriggerAt: null,
    auxiliaryWindows,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.setHudMode = setHudMode; this.hotkeyToggleHudMode = hotkeyToggleHudMode; this.auxiliaryWindowVisibility = auxiliaryWindowVisibility; this.syncAuxiliaryWindows = syncAuxiliaryWindows;", sandbox);

  // Play mode (the default): click-through, auxiliary windows hidden.
  assert.strictEqual(sandbox.hudMode, "play");
  sandbox.syncAuxiliaryWindows();
  assert.strictEqual(auxA.hidden, 1);
  assert.strictEqual(auxB.hidden, 1);
  assert.strictEqual(auxA.shown, 0);

  // Mode switch by hotkey trigger -> interact: mouse taken, chrome sent,
  // auxiliary windows shown.
  assert.strictEqual(sandbox.hotkeyToggleHudMode(1000), true);
  assert.strictEqual(sandbox.hudMode, "interact");
  assert.strictEqual(ignoreSent && ignoreSent.ignore, false, "interact mode must take the mouse");
  // Cross-realm object from the vm: compare fields, not the object identity.
  assert.strictEqual(ignoreSent && ignoreSent.opts && ignoreSent.opts.forward, true);
  assert.strictEqual(sentMode, "interact", "the mode must be sent to the overlay window");
  assert.strictEqual(auxA.shown, 1);
  assert.strictEqual(auxB.shown, 1);

  // A second trigger inside the dedupe window is ignored (two backends can
  // see one keypress: a double toggle is a net no-change and must not
  // happen).
  assert.strictEqual(sandbox.hotkeyToggleHudMode(1100), false);
  assert.strictEqual(sandbox.hudMode, "interact");
  // After the window a trigger toggles back to play: click-through, hidden.
  assert.strictEqual(sandbox.hotkeyToggleHudMode(2000), true);
  assert.strictEqual(sandbox.hudMode, "play");
  assert.strictEqual(sentMode, "play");
  assert.strictEqual(ignoreSent.ignore, true, "play mode must be click-through");
  assert.strictEqual(auxA.hidden, 2);

  // The single entry point accepts junk modes as play (never a third mode).
  sandbox.setHudMode("garbage");
  assert.strictEqual(sandbox.hudMode, "play");
  sandbox.setHudMode("interact");
  assert.strictEqual(sandbox.hudMode, "interact");
  sandbox.setHudMode("play");
  assert.strictEqual(sandbox.hudMode, "play");
  console.log("main.js: interact mode seams: ok");
}

// --- main.js: hud:exit-interact handler routes through setHudMode ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf('ipcMain.handle("hud:exit-interact"');
  assert.ok(start > 0, "hud:exit-interact handler must exist in main.js");
  // Source-level: the handler must call setHudMode(MODE_PLAY), the single
  // entry point (not touch the window directly).
  const snippet = mainSrc.slice(start, start + 200);
  assert.ok(snippet.includes("setHudMode(MODE_PLAY)"), "Done/Esc exit must go through setHudMode");
  console.log("main.js: exit-interact handler: ok");
}

// --- overlay-preload.js: mode channel + exitInteract action only ---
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
            invoke: (channel, arg) => { invokes.push([channel, arg]); return Promise.resolve({ mode: "play" }); },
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
  // HUD-5 added onAccount (hud:account) and the HUD-5 correction added
  // onDeviceSignIn (hud:device-signin) to the overlay preload surface.
  assert.deepStrictEqual(Object.keys(exposed.api), ["onTags", "onWidgetSettings", "onMode", "exitInteract", "onAccount", "onDeviceSignIn", "openReport", "openLookup", "onContactLists"]);
  exposed.api.onTags(() => {});
  exposed.api.onWidgetSettings(() => {});
  exposed.api.onMode(() => {});
  exposed.api.onAccount(() => {});
  assert.deepStrictEqual(channels, ["hud:tags", "hud:widget-settings", "hud:mode", "hud:account"]);
  // The exit action invokes exactly the exit channel.
  exposed.api.exitInteract();
  assert.deepStrictEqual(invokes, [["hud:exit-interact", undefined]]);
  console.log("overlay-preload.js: mode bridge: ok");
}

// --- overlay.js: chrome visibility, mode repaint, Esc/Done exit ---
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  const stage = { id: "hud-stage" };
  function el(id) {
    return {
      id,
      hidden: true,
      listeners: {},
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      fire(type, event) { (this.listeners[type] || []).forEach((cb) => cb(event)); },
      setAttribute(k, v) { this[k] = v; },
    };
  }
  const grid = el("hud-grid");
  const badge = el("hud-mode-badge");
  const done = el("hud-done");
  const bodyAttrs = {};
  let rendered = null;
  let exits = 0;
  let modeHandler = null;
  let accountHandler = null;
  const ui = { render(_stage, payload) { rendered = payload; return (payload.tags || []).length; } };
  const winListeners = {};
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ui },
      sentryHud: {
        onTags: () => {},
        onWidgetSettings: () => {},
        onMode: (cb) => { modeHandler = cb; },
        onAccount: (cb) => { accountHandler = cb; },
        exitInteract: () => { exits += 1; return Promise.resolve({ mode: "play" }); },
      },
      innerWidth: 1920,
      innerHeight: 1080,
      addEventListener: (type, cb) => { (winListeners[type] = winListeners[type] || []).push(cb); },
    },
    document: {
      body: { setAttribute: (k, v) => { bodyAttrs[k] = v; } },
      getElementById: (id) => {
        if (id === "hud-stage") return stage;
        if (id === "hud-grid") return grid;
        if (id === "hud-mode-badge") return badge;
        if (id === "hud-done") return done;
        return null;
      },
    },
    console,
  };
  // HUD-5: the account status model (UMD, loaded by overlay.html).
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // Initial state: play mode - no chrome, body data-mode=play.
  assert.strictEqual(grid.hidden, true);
  assert.strictEqual(badge.hidden, true);
  assert.strictEqual(done.hidden, true);
  assert.strictEqual(bodyAttrs["data-mode"], "play");
  assert.strictEqual(rendered && rendered.mode, "play");

  // The main process sends interact mode: chrome appears, render carries
  // the mode (the module draws the sample widgets in interact mode).
  modeHandler("interact");
  assert.strictEqual(grid.hidden, false);
  assert.strictEqual(badge.hidden, false);
  assert.strictEqual(done.hidden, false);
  assert.strictEqual(bodyAttrs["data-mode"], "interact");
  assert.strictEqual(rendered.mode, "interact");

  // Esc leaves interact mode through the main process (never the renderer
  // flipping click-through itself).
  (winListeners.keydown || []).forEach((cb) => cb({ key: "Escape" }));
  assert.strictEqual(exits, 1, "Esc must ask the main process to leave interact mode");
  // Done button does the same.
  done.fire("click");
  assert.strictEqual(exits, 2, "Done must ask the main process to leave interact mode");
  // Junk mode from the main process falls back to play (safe default).
  modeHandler("garbage");
  assert.strictEqual(rendered.mode, "play");
  console.log("overlay.js: interact-mode chrome and exits: ok");
}

// --- settings.js + settings-preload.js: control-window mode toggle ---
{
  const settingsSrc = fs.readFileSync(path.join(root, "src", "renderer", "settings.js"), "utf8");
  const modeBtn = {
    listeners: {},
    addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
    fire(type) { (this.listeners[type] || []).forEach((cb) => cb()); },
  };
  let setModeCalls = [];
  const sandbox = {
    window: {
      sentryHud: {
        onReaderState: () => {},
        getReaderState: () => Promise.resolve({}),
        setMode: (mode) => { setModeCalls.push(mode); return Promise.resolve({ mode: "interact" }); },
      },
    },
    document: {
      getElementById: (id) => {
        if (id === "mode-toggle") return modeBtn;
        if (id === "reader-notice" || id === "reader-status") return null;
        return null;
      },
      addEventListener: () => {},
    },
    Promise,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(settingsSrc, sandbox);
  // The toggle click routes through the main process (never local chrome).
  modeBtn.fire("click");
  assert.deepStrictEqual(setModeCalls, ["toggle"]);
  console.log("settings.js: mode toggle routes through the main process: ok");

  // The settings preload exposes setMode on the hud:set-mode channel.
  const preloadSrc = fs.readFileSync(path.join(root, "src", "preload", "settings-preload.js"), "utf8");
  let exposed = null;
  const invokes = [];
  const sandbox2 = {
    require: (name) => {
      if (name === "electron") {
        return {
          contextBridge: { exposeInMainWorld: (key, api) => { if (key === "sentryHud") exposed = api; } },
          ipcRenderer: {
            on: () => {},
            invoke: (channel, arg) => { invokes.push([channel, arg]); return Promise.resolve({ mode: "play" }); },
          },
        };
      }
      throw new Error("unexpected require: " + name);
    },
    console,
  };
  vm.createContext(sandbox2);
  vm.runInContext(preloadSrc, sandbox2);
  assert.ok(exposed && typeof exposed.setMode === "function");
  exposed.setMode("toggle");
  assert.deepStrictEqual(invokes, [["hud:set-mode", "toggle"]]);
  console.log("settings-preload.js: setMode bridge: ok");

  // settings.html: the Mode section names interact mode and carries the
  // toggle button; the script tags stay after the elements (HUD-2 fix).
  const html = fs.readFileSync(path.join(root, "src", "renderer", "settings.html"), "utf8");
  assert.ok(html.includes("interact mode"), "settings must use the name interact mode");
  assert.ok(html.includes("Ctrl+Shift+S"), "settings must document the hotkey");
  assert.ok(html.includes('id="mode-toggle"'), "the Mode section toggle button must exist");
  const btnIdx = html.indexOf('id="mode-toggle"');
  const scriptIdx = html.indexOf('<script src="settings.js">');
  assert.ok(btnIdx > 0 && scriptIdx > btnIdx, "settings.js must load after the toggle button exists");
  console.log("settings.html: interact-mode copy and toggle: ok");
}

// --- overlay.html: chrome elements exist, mode attribute present ---
{
  const html = fs.readFileSync(path.join(root, "src", "renderer", "overlay.html"), "utf8");
  assert.ok(html.includes('id="hud-grid"'), "the interact-mode grid element must exist");
  assert.ok(html.includes('id="hud-mode-badge"'), "the mode badge element must exist");
  assert.ok(html.includes(">Interact mode<"), "the badge must be labelled Interact mode");
  assert.ok(html.includes('id="hud-done"'), "the Done button element must exist");
  assert.ok(html.includes('data-mode="play"'), "the body must start in play mode");
  // The chrome starts hidden (shown only in interact mode by overlay.js).
  assert.ok(/id="hud-grid"[^>]*hidden/.test(html));
  assert.ok(/id="hud-mode-badge"[^>]*hidden/.test(html));
  assert.ok(/id="hud-done"[^>]*hidden/.test(html));
  console.log("overlay.html: interact-mode chrome markup: ok");
}

// --- drop-in module: sample widgets only in interact mode ---
{
  const ui = require(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));
  const live = [{ id: "t1", display: "SynthPilotA", x: 0.5, y: 0.25 }];
  // Play mode: only the payload tags (no samples).
  assert.strictEqual(ui.modeOf({ mode: "play" }), "play");
  assert.strictEqual(ui.modeOf({}), "play");
  assert.strictEqual(ui.modeOf({ mode: "junk" }), "play");
  assert.strictEqual(ui.modeOf({ mode: "interact" }), "interact");
  const s1 = { ownerDocument: { createElement: () => ({ innerHTML: "", parentNode: null, className: "", appendChild() {} }) }, appendChild() {} };
  const inst = ui.create();
  const host = { width: 1920, height: 1080 };
  const drawnPlay = inst.render(s1, { mode: "play", tags: live }, host);
  assert.strictEqual(drawnPlay, 1);
  // Interact mode: payload tags + the two sample widgets (made-up names).
  const s2 = { ownerDocument: { createElement: () => ({ innerHTML: "", parentNode: null, className: "", appendChild() {} }) }, appendChild() {} };
  const inst2 = ui.create();
  const drawnInteract = inst2.render(s2, { mode: "interact", tags: live }, host);
  assert.strictEqual(drawnInteract, 3);
  // The sample names are the synthetic fixture names.
  const sampleNames = ui.SAMPLE_TAGS.map((t) => t.display);
  assert.deepStrictEqual(sampleNames, ["SynthPilotA", "SynthPilotB"]);
  console.log("sentry-overlay-ui.js: sample widgets by mode: ok");
}

console.log("# done test_hud4_interact_mode.js");