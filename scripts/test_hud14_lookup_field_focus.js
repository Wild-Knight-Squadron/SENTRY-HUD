// SPDX-License-Identifier: GPL-3.0-only
/*
 * GitHub issue #14: cannot type in the overlay lookup field after entering
 * interact mode from the control window (v0.1.3).
 *
 * The overlay window is created focusable:false. Entering interact mode
 * switches it to focusable and calls focus on it, but when interact mode is
 * entered from the control window (the Mode section toggle or the hotkey
 * while the control window is focused) some compositors keep keyboard focus
 * with the window that was clicked. The in-overlay lookup panel focuses its
 * text field inside the page, but the keystrokes never reach the field
 * because the overlay window itself never takes keyboard focus.
 *
 * Fix: the overlay renderer asks the main process for keyboard focus
 * (hud:overlay-keyboard) when the lookup panel opens and when the panel's
 * field is clicked. The main process re-activates the overlay window only in
 * interact mode (play mode stays click-through and never takes the
 * keyboard).
 *
 * Covers:
 * - overlay.js: opening the in-overlay lookup panel asks the main process
 *   for keyboard focus and focuses the field (in-page focus alone is not
 *   enough),
 * - overlay.js: a pointerdown on the open panel (the field or anywhere in
 *   the panel) asks the main process for keyboard focus,
 * - overlay.js: the request is never made in play mode,
 * - main.js: the hud:overlay-keyboard handler takes keyboard focus only in
 *   interact mode (the deferred take shows + focuses + re-asserts
 *   focusability), and play mode never takes the keyboard,
 * - overlay-preload.js: the requestOverlayKeyboard bridge invokes exactly
 *   hud:overlay-keyboard.
 *
 * Synthetic fixtures only (SynthPilotA/SynthPilotB handles).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

// --- overlay.js: opening the panel asks for keyboard focus ---------------
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  const stage = { id: "hud-stage" };
  function el(id) {
    return {
      id,
      hidden: true,
      textContent: "",
      focused: false,
      listeners: {},
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      fire(type, event) { (this.listeners[type] || []).forEach((cb) => cb(event || {})); },
      focus() { this.focused = true; },
      setAttribute() {},
    };
  }
  const grid = el("hud-grid");
  const badge = el("hud-mode-badge");
  const done = el("hud-done");
  const accountEl = el("hud-account");
  const repOpenEl = el("hud-rep-open");
  const lookupOpenEl = el("hud-lookup-open");
  const lookupPanelEl = el("hud-lookup-panel");
  const lookupCloseEl = el("lk-close");
  const lookupQueryEl = el("lk-query");
  let modeHandler = null;
  let keyboardRequests = 0;
  const ui = { render: () => 0 };
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ui },
      sentryHud: {
        onTags: () => {},
        onWidgetSettings: () => {},
        onMode: (cb) => { modeHandler = cb; },
        onAccount: () => {},
        onDeviceSignIn: () => {},
        exitInteract: () => Promise.resolve({ mode: "play" }),
        openReport: () => Promise.resolve({ ok: true }),
        openLookup: () => Promise.resolve({ ok: true }),
        requestOverlayKeyboard: () => { keyboardRequests += 1; },
      },
      innerWidth: 1920,
      innerHeight: 1080,
      addEventListener: () => {},
    },
    document: {
      body: { setAttribute: () => {} },
      getElementById: (id) => {
        if (id === "hud-stage") return stage;
        if (id === "hud-grid") return grid;
        if (id === "hud-mode-badge") return badge;
        if (id === "hud-done") return done;
        if (id === "hud-account") return accountEl;
        if (id === "hud-rep-open") return repOpenEl;
        if (id === "hud-lookup-open") return lookupOpenEl;
        if (id === "hud-lookup-panel") return lookupPanelEl;
        if (id === "lk-close") return lookupCloseEl;
        if (id === "lk-query") return lookupQueryEl;
        return null;
      },
    },
    console,
  };
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // Play mode: no keyboard requests (the overlay is click-through).
  modeHandler("play");
  assert.strictEqual(keyboardRequests, 0, "play mode must never ask for keyboard focus");

  // Interact mode: the lookup action shows.
  modeHandler("interact");
  assert.strictEqual(lookupOpenEl.hidden, false, "interact mode offers the lookup action");

  // Opening the panel focuses the field AND asks the main process for
  // keyboard focus (the fix for issue #14: in-page focus alone is not
  // enough when the control window kept the keyboard).
  lookupOpenEl.fire("click");
  assert.strictEqual(lookupPanelEl.hidden, false, "the in-overlay lookup panel opens");
  assert.strictEqual(lookupQueryEl.focused, true, "the lookup field gets in-page focus");
  assert.ok(keyboardRequests >= 1, "opening the panel must ask the main process for keyboard focus");

  // A pointerdown on the open panel (the field) also asks for keyboard
  // focus (clicking the field directly must work even when the compositor
  // kept focus with another window).
  const before = keyboardRequests;
  lookupPanelEl.fire("pointerdown", { target: lookupQueryEl });
  assert.ok(keyboardRequests > before, "clicking the field asks for keyboard focus");

  // A pointerdown anywhere else in the panel also asks (the main process
  // validates the mode).
  const before2 = keyboardRequests;
  lookupPanelEl.fire("pointerdown", { target: null });
  assert.ok(keyboardRequests > before2, "clicking anywhere in the panel asks for keyboard focus");

  console.log("overlay.js: lookup panel asks for keyboard focus: ok");
}

// --- overlay.js: no request in play mode even if the panel is open -------
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  const stage = { id: "hud-stage" };
  function el(id) {
    return {
      id,
      hidden: true,
      textContent: "",
      focused: false,
      listeners: {},
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      fire(type, event) { (this.listeners[type] || []).forEach((cb) => cb(event || {})); },
      focus() { this.focused = true; },
      setAttribute() {},
    };
  }
  const grid = el("hud-grid");
  const badge = el("hud-mode-badge");
  const done = el("hud-done");
  const accountEl = el("hud-account");
  const repOpenEl = el("hud-rep-open");
  const lookupOpenEl = el("hud-lookup-open");
  const lookupPanelEl = el("hud-lookup-panel");
  const lookupCloseEl = el("lk-close");
  const lookupQueryEl = el("lk-query");
  let modeHandler = null;
  let keyboardRequests = 0;
  const ui = { render: () => 0 };
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ui },
      sentryHud: {
        onTags: () => {},
        onWidgetSettings: () => {},
        onMode: (cb) => { modeHandler = cb; },
        onAccount: () => {},
        onDeviceSignIn: () => {},
        exitInteract: () => Promise.resolve({ mode: "play" }),
        openReport: () => Promise.resolve({ ok: true }),
        openLookup: () => Promise.resolve({ ok: true }),
        requestOverlayKeyboard: () => { keyboardRequests += 1; },
      },
      innerWidth: 1920,
      innerHeight: 1080,
      addEventListener: () => {},
    },
    document: {
      body: { setAttribute: () => {} },
      getElementById: (id) => {
        if (id === "hud-stage") return stage;
        if (id === "hud-grid") return grid;
        if (id === "hud-mode-badge") return badge;
        if (id === "hud-done") return done;
        if (id === "hud-account") return accountEl;
        if (id === "hud-rep-open") return repOpenEl;
        if (id === "hud-lookup-open") return lookupOpenEl;
        if (id === "hud-lookup-panel") return lookupPanelEl;
        if (id === "lk-close") return lookupCloseEl;
        if (id === "lk-query") return lookupQueryEl;
        return null;
      },
    },
    console,
  };
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // Open the panel in interact mode, then leave interact mode. The panel
  // stays hidden (applyChrome) and no further keyboard requests are made.
  modeHandler("interact");
  lookupOpenEl.fire("click");
  const before = keyboardRequests;
  modeHandler("play");
  assert.strictEqual(lookupPanelEl.hidden, true, "the panel hides in play mode");
  // A stray pointerdown in play mode must not ask for keyboard focus.
  lookupPanelEl.fire("pointerdown", { target: lookupQueryEl });
  assert.strictEqual(keyboardRequests, before, "play mode must never ask for keyboard focus");
  console.log("overlay.js: play mode never asks for keyboard focus: ok");
}

// --- main.js: hud:overlay-keyboard takes keyboard only in interact mode --
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // Slice the keyboard-focus helpers + the handler. The helpers live right
  // before applyMode; the handler lives with the other hud: handlers.
  const helperStart = mainSrc.indexOf("// GitHub issue #14: take keyboard focus");
  const applyModeIdx = mainSrc.indexOf("function applyMode(mode) {");
  assert.ok(helperStart > 0 && helperStart < applyModeIdx, "the keyboard-focus helpers must precede applyMode");
  const helperBlock = mainSrc.slice(helperStart, applyModeIdx);

  const handlerStart = mainSrc.indexOf('ipcMain.handle("hud:overlay-keyboard"');
  assert.ok(handlerStart > 0, "the hud:overlay-keyboard handler must exist");
  const handlerEnd = mainSrc.indexOf("});", handlerStart);
  assert.ok(handlerEnd > handlerStart, "the handler must close");
  const handlerBlock = mainSrc.slice(handlerStart, handlerEnd + 3);

  let shown = 0;
  let focused = 0;
  let focusable = null;
  const timers = [];
  const overlayWindow = {
    isDestroyed: () => false,
    show() { shown += 1; },
    focus() { focused += 1; },
    setFocusable(v) { focusable = v; },
  };
  const sandbox = {
    MODE_PLAY: "play",
    MODE_INTERACT: "interact",
    overlayWindow,
    hudMode: "play",
    ipcMain: {
      handle: (channel, cb) => { sandbox.__handlers = sandbox.__handlers || {}; sandbox.__handlers[channel] = cb; },
    },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(helperBlock, sandbox);
  vm.runInContext(handlerBlock, sandbox);
  vm.runInContext("this.scheduleOverlayKeyboardFocus = scheduleOverlayKeyboardFocus; this.takeOverlayKeyboardNow = takeOverlayKeyboardNow;", sandbox);

  // Play mode: the handler refuses (play mode stays click-through).
  const resPlay = sandbox.__handlers["hud:overlay-keyboard"]();
  assert.strictEqual(resPlay.ok, false);
  assert.strictEqual(resPlay.reason, "not-interact");
  assert.strictEqual(shown, 0, "play mode must never show/focus the overlay");
  assert.strictEqual(focused, 0);

  // Interact mode: the handler accepts and schedules the deferred take.
  sandbox.hudMode = "interact";
  const resInteract = sandbox.__handlers["hud:overlay-keyboard"]();
  assert.strictEqual(resInteract.ok, true);
  assert.strictEqual(timers.length, 1, "the deferred take must be scheduled");
  assert.strictEqual(timers[0].ms, 250, "the deferred take waits for the click's activation token");
  // Nothing has happened yet (the take is deferred).
  assert.strictEqual(shown, 0);
  assert.strictEqual(focused, 0);
  // Run the deferred take: it shows + focuses + re-asserts focusability.
  timers[0].fn();
  assert.strictEqual(shown, 1, "the deferred take shows the overlay window");
  assert.strictEqual(focused, 1, "the deferred take focuses the overlay window");
  assert.strictEqual(focusable, true, "the deferred take re-asserts focusability");

  // A second request schedules another take (the mode is still interact).
  sandbox.__handlers["hud:overlay-keyboard"]();
  assert.strictEqual(timers.length, 2);
  timers[1].fn();
  assert.strictEqual(shown, 2);
  assert.strictEqual(focused, 2);

  // The mode is checked at take time, not at schedule time: a take
  // scheduled while interact, fired after leaving interact mode, must not
  // fire (play mode must stay click-through).
  sandbox.__handlers["hud:overlay-keyboard"]();
  assert.strictEqual(timers.length, 3);
  sandbox.hudMode = "play";
  timers[2].fn();
  assert.strictEqual(shown, 2, "a take fired outside interact mode must not fire");
  assert.strictEqual(focused, 2);

  // Back in interact mode a fresh request fires again.
  sandbox.hudMode = "interact";
  sandbox.__handlers["hud:overlay-keyboard"]();
  assert.strictEqual(timers.length, 4);
  timers[3].fn();
  assert.strictEqual(shown, 3);
  assert.strictEqual(focused, 3);

  console.log("main.js: hud:overlay-keyboard takes keyboard only in interact mode: ok");
}

// --- overlay-preload.js: the requestOverlayKeyboard bridge ---------------
{
  const preloadSrc = fs.readFileSync(path.join(root, "src", "preload", "overlay-preload.js"), "utf8");
  let exposed = null;
  const invokes = [];
  const sandbox = {
    require: (name) => {
      if (name === "electron") {
        return {
          contextBridge: { exposeInMainWorld: (key, api) => { exposed = { key, api }; } },
          ipcRenderer: {
            on: () => {},
            invoke: (channel, arg) => { invokes.push([channel, arg]); return Promise.resolve({ ok: true }); },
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
  assert.ok(typeof exposed.api.requestOverlayKeyboard === "function", "the bridge must expose requestOverlayKeyboard");
  exposed.api.requestOverlayKeyboard();
  assert.deepStrictEqual(invokes, [["hud:overlay-keyboard", undefined]]);
  console.log("overlay-preload.js: requestOverlayKeyboard bridge: ok");
}

console.log("# done test_hud14_lookup_field_focus.js");
