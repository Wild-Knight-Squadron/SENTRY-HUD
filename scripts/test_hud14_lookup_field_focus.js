// SPDX-License-Identifier: GPL-3.0-only
/*
 * GitHub issue #14: cannot type in the overlay lookup field after entering
 * interact mode from the control window (v0.1.3).
 *
 * Retargeted for issue #22/#23: the in-overlay lookup panel is gone. The
 * lookup UI lives in a dedicated FOCUSABLE floating lookup window created
 * focusable:true from birth, so the typing path no longer depends on the
 * overlay window taking focus. What remains of the issue-#14 machinery:
 *
 * - overlay.js: the "Look up citizen / org" action routes through
 *   window.sentryHud.openLookup() (the main process opens/focuses the
 *   dedicated lookup window). The action is offered in interact mode only,
 *   and the request is never made in play mode.
 * - main.js: the hud:overlay-keyboard handler (kept as defensive
 *   machinery) takes keyboard focus only in interact mode; the deferred
 *   take re-asserts focusability BEFORE show()/focus() (issue #23), and
 *   play mode never takes the keyboard.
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

// --- overlay.js: the lookup action opens the dedicated lookup window ----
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
  let modeHandler = null;
  let openLookupCalls = 0;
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
        openLookup: () => { openLookupCalls += 1; return Promise.resolve({ ok: true }); },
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
        return null;
      },
    },
    console,
  };
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // Play mode: the lookup action stays hidden and clicking it (defensively)
  // must never open the lookup window.
  modeHandler("play");
  assert.strictEqual(lookupOpenEl.hidden, true, "the lookup action stays hidden in play mode");
  lookupOpenEl.fire("click");
  assert.strictEqual(openLookupCalls, 0, "play mode must never open the lookup window");

  // Interact mode: the lookup action shows, and clicking it routes through
  // the main process to the dedicated focusable lookup window (issue #22:
  // no in-overlay panel; the main process owns focus there).
  modeHandler("interact");
  assert.strictEqual(lookupOpenEl.hidden, false, "interact mode offers the lookup action");
  lookupOpenEl.fire("click");
  assert.strictEqual(openLookupCalls, 1, "the lookup action opens the lookup window via the main process");
  lookupOpenEl.fire("click");
  assert.strictEqual(openLookupCalls, 2, "every lookup click routes through the main process");

  // The in-overlay lookup panel is gone (issue #22/#23): overlay.js must
  // not reference it at all.
  assert.ok(!overlaySrc.includes("lookupPanelEl"), "overlay.js must not keep the in-overlay lookup panel");
  assert.ok(!overlaySrc.includes("hud-lookup-panel"), "overlay.js must not read the removed panel markup");

  console.log("overlay.js: lookup action opens the dedicated lookup window: ok");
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
  const order = [];
  const timers = [];
  const overlayWindow = {
    isDestroyed: () => false,
    show() { shown += 1; order.push("show"); },
    focus() { focused += 1; order.push("focus"); },
    setFocusable(v) { focusable = v; order.push("setFocusable:" + v); },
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

  // Issue #23: setFocusable(true) must be applied BEFORE show()/focus() in
  // the deferred take (KWin only grants focus to surfaces focusable at map
  // time).
  sandbox.hudMode = "interact";
  const resInteract = sandbox.__handlers["hud:overlay-keyboard"]();
  assert.strictEqual(resInteract.ok, true);
  assert.strictEqual(timers.length, 1, "the deferred take must be scheduled");
  assert.strictEqual(timers[0].ms, 250, "the deferred take waits for the click's activation token");
  timers[0].fn();
  assert.strictEqual(shown, 1, "the deferred take shows the overlay window");
  assert.strictEqual(focused, 1, "the deferred take focuses the overlay window");
  assert.strictEqual(focusable, true, "the deferred take re-asserts focusability");
  assert.deepStrictEqual(order, ["setFocusable:true", "show", "focus"],
    "setFocusable(true) must precede show()/focus() (issue #23)");

  // Play mode: the handler refuses (play mode stays click-through).
  order.length = 0;
  sandbox.hudMode = "play";
  const resPlay = sandbox.__handlers["hud:overlay-keyboard"]();
  assert.strictEqual(resPlay.ok, false);
  assert.strictEqual(resPlay.reason, "not-interact");

  // The mode is checked at take time, not at schedule time: a take
  // scheduled while interact, fired after leaving interact mode, must not
  // fire (play mode must stay click-through).
  sandbox.hudMode = "interact";
  sandbox.__handlers["hud:overlay-keyboard"]();
  const lastTimer = timers[timers.length - 1];
  sandbox.hudMode = "play";
  const shownBefore = shown;
  lastTimer.fn();
  assert.strictEqual(shown, shownBefore, "a take fired outside interact mode must not fire");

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
