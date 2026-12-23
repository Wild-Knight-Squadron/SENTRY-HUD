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
 * - HUD-4 correction (widget dragging): moving a widget in interact mode
 *   reports the position to the main process (which validates, stores and
 *   persists it), the position is kept across repaints and app restarts
 *   (settings file round trip), and no moving happens in play mode (the
 *   renderer never binds drag listeners and the module draws no draggable
 *   tags there).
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
  assert.deepStrictEqual(Object.keys(exposed.api), ["onTags", "onWidgetSettings", "onMode", "exitInteract", "moveWidget"]);
  exposed.api.onTags(() => {});
  exposed.api.onWidgetSettings(() => {});
  exposed.api.onMode(() => {});
  assert.deepStrictEqual(channels, ["hud:tags", "hud:widget-settings", "hud:mode"]);
  // The exit action invokes exactly the exit channel.
  exposed.api.exitInteract();
  assert.deepStrictEqual(invokes, [["hud:exit-interact", undefined]]);
  // HUD-4 correction: the drag report invokes the widget-move channel.
  exposed.api.moveWidget({ id: "t1", x: 0.4, y: 0.6 });
  assert.deepStrictEqual(invokes[1], ["hud:widget-move", { id: "t1", x: 0.4, y: 0.6 }]);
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
  const ui = { render(_stage, payload) { rendered = payload; return (payload.tags || []).length; } };
  const winListeners = {};
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ui },
      sentryHud: {
        onTags: () => {},
        onWidgetSettings: () => {},
        onMode: (cb) => { modeHandler = cb; },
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

// --- HUD-4 correction: drop-in module drag surface (overrides, draggable
// marks, onTag hook; never in play mode) ---
{
  const ui = require(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));

  // applyPositionOverride: valid overrides move the tag; junk leaves it.
  {
    const tag = ui.normalizeTag({ id: "t1", display: "SynthPilotA", x: 0.5, y: 0.5 });
    const moved = ui.applyPositionOverride(tag, { x: 0.2, y: 0.8 });
    assert.strictEqual(moved.x, 0.2);
    assert.strictEqual(moved.y, 0.8);
    assert.strictEqual(tag.x, 0.5, "the override must not mutate the original tag");
    assert.strictEqual(ui.applyPositionOverride(tag, null), tag);
    assert.strictEqual(ui.applyPositionOverride(tag, { x: 1.5, y: 0.5 }), tag);
    assert.strictEqual(ui.applyPositionOverride(tag, { x: "a", y: 0.5 }), tag);
    console.log("applyPositionOverride: ok");
  }

  // A fake layer that records innerHTML and can answer querySelectorAll
  // for the drawn tags (the module's drag-hook surface).
  function fakeStage() {
    const layer = {
      innerHTML: "",
      parentNode: null,
      className: "",
      listeners: {},
      appendChild() {},
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      querySelectorAll(sel) {
        const m = /^\.sou-tag\[data-id="(.*)"\]$/.exec(sel);
        if (m) {
          const id = m[1];
          if (layer.innerHTML.indexOf('data-id="' + id + '"') === -1) return [];
          const node = {
            id,
            style: {},
            listeners: {},
            addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
            fire(type, ev) { (this.listeners[type] || []).forEach((cb) => cb(ev)); },
          };
          return [node];
        }
        if (sel === ".sou-tag[data-draggable]") {
          // One node per draggable tag in the recorded html.
          const re = /data-id="([^"]+)"[^>]*data-draggable="1"/g;
          const nodes = [];
          let m2;
          while ((m2 = re.exec(layer.innerHTML)) !== null) {
            nodes.push({
              id: m2[1],
              style: {},
              listeners: {},
              addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
              fire(type, ev) { (this.listeners[type] || []).forEach((cb) => cb(ev)); },
            });
          }
          return nodes;
        }
        return [];
      },
    };
    return { layer, stage: { ownerDocument: { createElement: () => layer }, appendChild() {} } };
  }

  // Interact mode: every drawn tag is marked draggable and onTag fires
  // once per drawn tag.
  {
    const { layer, stage } = fakeStage();
    const inst = ui.create();
    const seen = [];
    const n = inst.render(stage, {
      mode: "interact",
      tags: [{ id: "t1", display: "SynthPilotA", x: 0.5, y: 0.5 }],
    }, { width: 1000, height: 600 }, {
      onTag: (node, entry) => { seen.push({ id: entry.tag.id, draggable: layer.innerHTML.indexOf('data-id="' + entry.tag.id + '"') !== -1 }); },
    });
    assert.strictEqual(n, 3); // payload + two samples
    assert.strictEqual(seen.length, 3, "onTag must fire once per drawn tag");
    const draggableCount = (layer.innerHTML.match(/data-draggable="1"/g) || []).length;
    assert.strictEqual(draggableCount, 3, "every interact-mode tag must be draggable");
    console.log("interact-mode draggable marks: ok");
  }

  // Play mode: no draggable marks, no onTag calls (the host never binds).
  {
    const { layer, stage } = fakeStage();
    const inst = ui.create();
    let onTagCalls = 0;
    const n = inst.render(stage, {
      mode: "play",
      tags: [{ id: "t1", display: "SynthPilotA", x: 0.5, y: 0.5 }],
    }, { width: 1000, height: 600 }, {
      onTag: () => { onTagCalls += 1; },
      onTagMove: () => { onTagCalls += 100; },
    });
    assert.strictEqual(n, 1);
    assert.strictEqual(onTagCalls, 0, "play mode must never invoke the drag hooks");
    assert.ok(layer.innerHTML.indexOf("data-draggable") === -1, "play-mode tags must not be draggable");
    console.log("play-mode no drag surface: ok");
  }

  // Overrides move the drawn position before placement.
  {
    const { layer, stage } = fakeStage();
    const inst = ui.create();
    inst.render(stage, {
      mode: "interact",
      tags: [{ id: "t1", display: "SynthPilotA", x: 0.5, y: 0.5 }],
    }, { width: 1000, height: 600 }, {
      overrides: { t1: { x: 0.1, y: 0.1 } },
    });
    // The override tag is placed at the override point: with the right
    // anchor the name sits left of x=100, so left must be small.
    const m = /data-id="t1"[^>]*style="left:(\d+)px;top:(\d+)px"/.exec(layer.innerHTML);
    assert.ok(m, "the t1 tag must be drawn");
    assert.ok(Number(m[1]) < 100, "the override position must move the tag left");
    console.log("overrides move the drawn tag: ok");
  }
}

// --- HUD-4 correction: widget-positions model ---
{
  const wp = require(path.join(root, "src", "main", "widget-positions.js"));
  assert.strictEqual(wp.POSITIONS_KEY, "widgetPositions");
  // Normalization: well-formed entries survive, junk is dropped.
  const book = wp.normalizePositions({
    ok1: { x: 0.4, y: 0.6 },
    zero: { x: 0, y: 0 },
    one: { x: 1, y: 1 },
    junkX: { x: "a", y: 0.5 },
    junkY: { x: 0.5, y: null },
    junkY2: { x: 0.5, y: undefined },
    out: { x: 1.5, y: 0.5 },
    outY: { x: 0.5, y: -0.1 },
    notObj: 5,
    nullEntry: null,
  });
  assert.deepStrictEqual(Object.keys(book).sort(), ["ok1", "one", "zero"]);
  assert.strictEqual(book.ok1.x, 0.4);
  assert.strictEqual(book.ok1.y, 0.6);
  // Garbage/missing -> empty book; never throws.
  assert.deepStrictEqual(wp.normalizePositions(null), {});
  assert.deepStrictEqual(wp.normalizePositions("junk"), {});
  assert.deepStrictEqual(wp.fromSettings(null), {});
  assert.deepStrictEqual(wp.fromSettings({ widgetPositions: { a: { x: 0.2, y: 0.3 } } }), { a: { x: 0.2, y: 0.3 } });
  // One-entry validation (the drag payload shape).
  assert.deepStrictEqual(wp.normalizePositionEntry({ id: "t1", x: 0.25, y: 0.75 }), { id: "t1", x: 0.25, y: 0.75 });
  assert.strictEqual(wp.normalizePositionEntry(null), null);
  assert.strictEqual(wp.normalizePositionEntry({ id: "", x: 0.5, y: 0.5 }), null);
  assert.strictEqual(wp.normalizePositionEntry({ id: "t1", x: 2, y: 0.5 }), null);
  assert.strictEqual(wp.normalizePositionEntry({ id: "t1", x: 0.5, y: "x" }), null);
  console.log("widget-positions.js: normalization: ok");
}

// --- HUD-4 correction: settings store keeps the positions book ---
{
  const fsx = require("fs");
  const osx = require("os");
  const pathx = require("path");
  const { createSettingsStore } = require(path.join(root, "src", "main", "settings-store.js"));
  const wp = require(path.join(root, "src", "main", "widget-positions.js"));
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), "sentry-hud-positions-"));
  try {
    const store = createSettingsStore({ userDataPath: dir });
    // Fresh store: empty book.
    assert.deepStrictEqual(store.load()[wp.POSITIONS_KEY], {});
    // setPosition stores + persists (survives a reload = app restart).
    const book1 = store.setPosition("sample-synthpilota", 0.42, 0.3);
    assert.deepStrictEqual(book1["sample-synthpilota"], { x: 0.42, y: 0.3 });
    const reloaded = createSettingsStore({ userDataPath: dir }).load()[wp.POSITIONS_KEY];
    assert.deepStrictEqual(reloaded["sample-synthpilota"], { x: 0.42, y: 0.3 }, "the position must survive an app restart (fresh store instance)");
    // Junk entries are refused (book unchanged, nothing stored).
    assert.strictEqual(store.setPosition("t2", 2, 0.5), null);
    assert.strictEqual(store.setPosition("t2", 0.5, "x"), null);
    assert.strictEqual(store.setPosition("", 0.5, 0.5), null);
    const afterJunk = createSettingsStore({ userDataPath: dir }).load()[wp.POSITIONS_KEY];
    assert.deepStrictEqual(Object.keys(afterJunk), ["sample-synthpilota"]);
    // A second move updates the same id.
    store.setPosition("sample-synthpilota", 0.8, 0.9);
    const moved = createSettingsStore({ userDataPath: dir }).load()[wp.POSITIONS_KEY];
    assert.deepStrictEqual(moved["sample-synthpilota"], { x: 0.8, y: 0.9 });
    // The contacts block is untouched by position writes.
    const cs = require(path.join(root, "src", "main", "contacts-settings.js"));
    const full = createSettingsStore({ userDataPath: dir }).load();
    assert.deepStrictEqual(full[cs.SETTINGS_KEY], cs.normalizeContactsWidgets(null));
    // Reset clears the arrangement too.
    store.resetContactsWidgets();
    const afterReset = createSettingsStore({ userDataPath: dir }).load()[wp.POSITIONS_KEY];
    assert.deepStrictEqual(afterReset, {});
    console.log("settings-store.js: positions persist and reset: ok");
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
}

// --- HUD-4 correction: main.js hud:widget-move handler (vm slice) ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf('ipcMain.handle("hud:widget-move"');
  assert.ok(start > 0, "hud:widget-move handler must exist in main.js");
  const end = mainSrc.indexOf("});", start);
  assert.ok(end > start, "handler body must be found");
  const body = mainSrc.slice(start, end + 3);
  const wp = require(path.join(root, "src", "main", "widget-positions.js"));
  let handled = null;
  let pushed = 0;
  const setPositionCalls = [];
  const settingsStore = {
    setPosition: (id, x, y) => { setPositionCalls.push([id, x, y]); return {}; },
  };
  const sandbox = {
    ipcMain: { handle: (channel, fn) => { if (channel === "hud:widget-move") handled = fn; } },
    widgetPositions: wp,
    widgetPositionBook: {},
    settingsStore,
    pushWidgetSettingsToOverlay: () => { pushed += 1; },
    widgetPositionsPayload: null, // replaced below (reads the sandbox book)
    console,
  };
  vm.createContext(sandbox);
  // The handler body references widgetPositionsPayload() which reads the
  // module-scope book; wire it to the sandbox book so the slice works.
  vm.runInContext("widgetPositionsPayload = () => ({ ...widgetPositionBook });", sandbox);
  vm.runInContext(body, sandbox);
  assert.ok(typeof handled === "function", "the handler must be registered");
  // A valid drag is stored, persisted and pushed.
  const ok = handled({}, { id: "t1", x: 0.3, y: 0.7 });
  assert.strictEqual(ok.ok, true);
  // Cross-realm objects from the vm: compare fields, not identity.
  assert.strictEqual(sandbox.widgetPositionBook.t1.x, 0.3);
  assert.strictEqual(sandbox.widgetPositionBook.t1.y, 0.7);
  assert.strictEqual(setPositionCalls.length, 1);
  assert.strictEqual(setPositionCalls[0][0], "t1");
  assert.strictEqual(setPositionCalls[0][1], 0.3);
  assert.strictEqual(setPositionCalls[0][2], 0.7);
  assert.strictEqual(pushed, 1, "the overlay must be repainted after a move");
  // Junk is refused: nothing stored, nothing persisted, nothing pushed.
  const bad = handled({}, { id: "t2", x: 5, y: 0.5 });
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(sandbox.widgetPositionBook.t2, undefined);
  assert.strictEqual(setPositionCalls.length, 1);
  assert.strictEqual(pushed, 1);
  // A failed persist never loses the live position.
  const throwingStore = { setPosition: () => { throw new Error("disk gone"); } };
  vm.runInContext("settingsStore = throwingStore;", Object.assign(sandbox, { throwingStore }));
  const live = handled({}, { id: "t3", x: 0.1, y: 0.2 });
  assert.strictEqual(live.ok, true);
  assert.strictEqual(sandbox.widgetPositionBook.t3.x, 0.1);
  assert.strictEqual(sandbox.widgetPositionBook.t3.y, 0.2);
  console.log("main.js: hud:widget-move handler: ok");
}

// --- HUD-4 correction: overlay.js drag wiring (vm: interact binds and
// reports; play mode never moves) ---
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
  let renderedCfg = null;
  let renderedPayload = null;
  const moveCalls = [];
  let modeHandler = null;
  let settingsHandler = null;
  // The fake ui captures the cfg (overrides + onTag) every render.
  const ui = {
    render(_stage, payload, _host, cfg) {
      renderedPayload = payload;
      renderedCfg = cfg;
      return (payload.tags || []).length;
    },
  };
  const winListeners = {};
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ui },
      sentryHud: {
        onTags: () => {},
        onWidgetSettings: (cb) => { settingsHandler = cb; },
        onMode: (cb) => { modeHandler = cb; },
        exitInteract: () => Promise.resolve({ mode: "play" }),
        moveWidget: (entry) => { moveCalls.push(entry); return Promise.resolve({ ok: true }); },
      },
      innerWidth: 1000,
      innerHeight: 600,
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
    Promise,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // Play mode: the render carries no overrides yet and the drag hooks are
  // present but the window is click-through (the main process decides).
  assert.ok(renderedCfg && typeof renderedCfg.onTag === "function", "the render must expose the drag hook");

  // The main process sends the arranged positions: the next render
  // applies them through the module overrides.
  settingsHandler({
    enabled: true,
    layout: "stacked",
    anchor: "right",
    gapPx: 4,
    positions: { "t1": { x: 0.2, y: 0.4 }, junk: { x: 9, y: 0 } },
  });
  assert.deepStrictEqual(renderedCfg.overrides.t1.x, 0.2);
  assert.deepStrictEqual(renderedCfg.overrides.t1.y, 0.4);
  assert.strictEqual(renderedCfg.overrides.junk, undefined, "junk positions must be dropped");

  // Interact mode: bindDraggable on a fake tag node starts on pointerdown,
  // tracks pointermove and reports the final position on pointerup.
  modeHandler("interact");
  const node = {
    style: {},
    listeners: {},
    addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
    fire(type, ev) { (this.listeners[type] || []).forEach((cb) => cb(ev)); },
  };
  renderedCfg.onTag(node, { tag: { id: "t1" } });
  // Before pointerdown the node ignores moves.
  node.fire("pointermove", { clientX: 500, clientY: 300 });
  assert.strictEqual(moveCalls.length, 0, "a move without a press must not report");
  node.fire("pointerdown", { button: 0, pointerId: 1, clientX: 100, clientY: 80, preventDefault() {} });
  node.fire("pointermove", { clientX: 300, clientY: 180 });
  node.fire("pointerup", { clientX: 400, clientY: 240 });
  assert.strictEqual(moveCalls.length, 1, "the drop must report exactly one position");
  assert.strictEqual(moveCalls[0].id, "t1");
  assert.strictEqual(moveCalls[0].x, 0.4);
  assert.strictEqual(moveCalls[0].y, 0.4);
  // A right-button press never starts a drag.
  node.fire("pointerdown", { button: 2, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {} });
  node.fire("pointerup", { clientX: 900, clientY: 500 });
  assert.strictEqual(moveCalls.length, 1, "a right-button press must not drag");

  // Play mode: the same node reports nothing (moveWidget is gated on the
  // mode in the renderer too, belt-and-braces with the click-through).
  modeHandler("play");
  node.fire("pointerdown", { button: 0, pointerId: 1, clientX: 10, clientY: 10, preventDefault() {} });
  node.fire("pointermove", { clientX: 200, clientY: 200 });
  node.fire("pointerup", { clientX: 300, clientY: 300 });
  assert.strictEqual(moveCalls.length, 1, "play mode must never report a move");
  console.log("overlay.js: widget drag wiring: ok");
}

console.log("# done test_hud4_interact_mode.js");