// SPDX-License-Identifier: GPL-3.0-only
/*
 * Issue #22 (p1): cannot type into the lookup text box in interact mode on
 * KDE Plasma Wayland (v0.1.4-dev).
 *
 * Root cause: the overlay window is created focusable:false so play mode
 * never steals focus from Star Citizen, but on KDE Plasma Wayland (Electron
 * 31 / XWayland + KWin) a runtime setFocusable(true) cannot reliably make
 * the surface focusable, so an in-overlay lookup field never receives
 * typing. Fix: the lookup UI lives in a dedicated FRAMELESS, FOCUSABLE
 * floating window created focusable:true FROM BIRTH (KWin grants it real
 * keyboard focus on show and click), positioned inside the overlay bounds,
 * registered in auxiliaryWindows, restored on re-entering interact mode
 * unless explicitly closed, with the query field focused on show.
 *
 * Synthetic fixtures only (no real windows, no network).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

// --- 1. createLookupWindow: focusable from birth, frameless, in-overlay ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("function lookupBoundsInsideOverlay() {");
  const end = mainSrc.indexOf("function pushLookupAccount() {");
  assert.ok(start > 0 && end > start, "the lookup window block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const created = [];
  class FakeBrowserWindow {
    constructor(opts) {
      this.opts = opts;
      this.shown = 0;
      this.focused = 0;
      this.hidden = 0;
      this.destroyed = false;
      this.alwaysOnTopCalls = [];
      this.shortcutAttached = 0;
      this.loaded = [];
      this.sent = [];
      this._once = {};
      this.webContents = {
        once: (event, cb) => { this._once[event] = cb; },
        send: (channel, payload) => { this.sent.push([channel, payload]); },
      };
      created.push(this);
    }
    isDestroyed() { return this.destroyed; }
    setMenuBarVisibility() {}
    setAlwaysOnTop(top, level) { this.alwaysOnTopCalls.push([top, level]); }
    setVisibleOnAllWorkspaces() {}
    setBounds(b) { this.bounds = b; }
    getBounds() { return this.bounds || null; }
    loadFile(file) { this.loaded.push(file); }
    show() { this.shown += 1; }
    hide() { this.hidden += 1; }
    focus() { this.focused += 1; }
    isVisible() { return this.shown > this.hidden; }
    on(event, cb) { if (event === "closed") this._closed = cb; }
  }

  const auxiliaryWindows = new Map();
  const overlayBounds = { x: 0, y: 0, width: 1920, height: 1080 };
  const overlayWindow = {
    isDestroyed: () => false,
    getBounds: () => overlayBounds,
  };
  const hudMode = "interact";
  const sandbox = {
    BrowserWindow: FakeBrowserWindow,
    auxiliaryWindows,
    overlayWindow,
    hudMode,
    lookupWindow: null,
    lookupOpenInInteract: false,
    LOOKUP_WINDOW_WIDTH: 460,
    LOOKUP_WINDOW_HEIGHT: 620,
    path,
    __dirname: path.join(root, "src", "main"),
    rendererPath: (file) => path.join(root, "src", "renderer", file),
    primaryDisplayArea: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
    auxiliaryWindowVisibility: (mode) => mode === "interact",
    attachLocalInteractShortcut: (win) => { win.shortcutAttached += 1; },
    pushLookupAccount: () => {},
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.createLookupWindow = createLookupWindow; this.showLookupWindow = showLookupWindow; this.lookupBoundsInsideOverlay = lookupBoundsInsideOverlay;", sandbox);

  // The window is created focusable:true from birth (the KWin Wayland fix),
  // frameless, skipTaskbar, show:false, registered as the "lookup"
  // auxiliary window, with the local interact shortcut attached.
  const win = sandbox.createLookupWindow();
  assert.ok(win instanceof FakeBrowserWindow);
  assert.strictEqual(win.opts.focusable, true, "the lookup window must be created focusable:true from birth (issue #22)");
  assert.strictEqual(win.opts.frame, false, "the lookup window must be frameless");
  assert.strictEqual(win.opts.skipTaskbar, true, "the lookup window must skip the taskbar");
  assert.strictEqual(win.opts.resizable, false, "the lookup window must not be resizable");
  assert.strictEqual(win.opts.show, false, "the lookup window must not show before first use");
  assert.strictEqual(win.opts.alwaysOnTop, undefined, "alwaysOnTop is applied after creation (setAlwaysOnTop)");
  assert.ok(win.alwaysOnTopCalls.length === 1 && win.alwaysOnTopCalls[0][0] === true && win.alwaysOnTopCalls[0][1] === "screen-saver",
    "the lookup window must be alwaysOnTop at screen-saver level");
  assert.strictEqual(auxiliaryWindows.get("lookup"), win, "the lookup window must be registered as an auxiliary window");
  assert.strictEqual(win.shortcutAttached, 1, "Ctrl+Shift+S / Esc must work while typing in the lookup box");
  assert.ok(win.loaded[0].endsWith(path.join("src", "renderer", "lookup.html")), "the window must load lookup.html");
  // The window sits inside the overlay bounds (upper-right, clamped).
  const bounds = sandbox.lookupBoundsInsideOverlay();
  assert.ok(bounds.x >= overlayBounds.x && bounds.y >= overlayBounds.y, "the window must be inside the overlay bounds");
  assert.ok(bounds.x + bounds.width <= overlayBounds.x + overlayBounds.width, "the window must fit horizontally");
  assert.ok(bounds.y + bounds.height <= overlayBounds.y + overlayBounds.height, "the window must fit vertically");
  // Reuse: a second call returns the same window.
  assert.strictEqual(sandbox.createLookupWindow(), win, "the lookup window is created once and reused");

  // showLookupWindow shows + focuses the window and asks the renderer to
  // focus the query field (the window is focusable from birth, so KWin
  // grants real keyboard focus).
  sandbox.showLookupWindow();
  assert.strictEqual(win.shown, 1);
  assert.strictEqual(win.focused, 1);
  assert.deepStrictEqual(win.sent.map((s) => s[0]), ["hud:lookup-focus"], "the query field focus request must be sent");
  console.log("main.js: focusable floating lookup window (issue #22): ok");
}

// --- 2. open/restore/close lifecycle in interact mode -----------------------
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("function applyAuxiliaryVisibility(visible) {");
  const end = mainSrc.indexOf("function syncAuxiliaryWindows() {");
  assert.ok(start > 0 && end > start, "applyAuxiliaryVisibility must be found in main.js");
  const block = mainSrc.slice(start, end);

  function fakeWin() {
    return {
      shown: 0, hidden: 0, destroyed: false,
      isDestroyed() { return this.destroyed; },
      show() { this.shown += 1; },
      hide() { this.hidden += 1; },
      isVisible() { return this.shown > this.hidden; },
      setBounds() {}, getBounds() { return null; }, focus() { this.focused = (this.focused || 0) + 1; },
      webContents: { send() {} },
    };
  }
  const lookupWin = fakeWin();
  const reportWin = fakeWin();
  const auxiliaryWindows = new Map([["lookup", lookupWin], ["report", reportWin]]);
  let shownFocused = 0;
  const sandbox = {
    auxiliaryWindows,
    lookupWindow: lookupWin,
    lookupOpenInInteract: false,
    // Issue #29: applyAuxiliaryVisibility also drives the profile viewer
    // window (profileWindow / profileOpenInInteract / showProfileWindow).
    profileWindow: null,
    profileOpenInInteract: false,
    showProfileWindow: () => {},
    showLookupWindow: () => { shownFocused += 1; lookupWin.show(); lookupWin.focus(); },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.applyAuxiliaryVisibility = applyAuxiliaryVisibility;", sandbox);

  // Leaving interact mode while the lookup window is visible marks it open.
  lookupWin.show();
  sandbox.applyAuxiliaryVisibility(false);
  assert.strictEqual(sandbox.lookupOpenInInteract, true, "an open lookup window is remembered on mode exit");
  assert.strictEqual(lookupWin.hidden, 1, "the lookup window hides when interact mode ends");
  assert.strictEqual(reportWin.hidden, 1, "the report window hides too");

  // Re-entering interact mode restores it (show + focus + field focus).
  sandbox.applyAuxiliaryVisibility(true);
  assert.strictEqual(shownFocused, 1, "the lookup window is shown and focused on restore");
  assert.strictEqual(lookupWin.shown, 2);
  assert.strictEqual(reportWin.shown, 1);

  // An explicit Close clears the flag AND hides the window: no auto-restore
  // next time (the close handler in main.js does both).
  sandbox.lookupOpenInInteract = false;
  lookupWin.hidden = lookupWin.shown; // explicit Close hides the window
  sandbox.applyAuxiliaryVisibility(false);
  sandbox.applyAuxiliaryVisibility(true);
  assert.strictEqual(sandbox.lookupOpenInInteract, false, "an explicitly closed lookup window stays closed");
  assert.strictEqual(shownFocused, 1, "an explicitly closed lookup window does not auto-restore");
  console.log("main.js: lookup open/restore/close lifecycle (issue #22): ok");
}

// --- 2b. profile viewer window open/restore/close lifecycle (issue #29) -----
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("function applyAuxiliaryVisibility(visible) {");
  const end = mainSrc.indexOf("function syncAuxiliaryWindows() {");
  assert.ok(start > 0 && end > start, "applyAuxiliaryVisibility must be found in main.js");
  const block = mainSrc.slice(start, end);

  function fakeWin() {
    return {
      shown: 0, hidden: 0, destroyed: false,
      isDestroyed() { return this.destroyed; },
      show() { this.shown += 1; },
      hide() { this.hidden += 1; },
      isVisible() { return this.shown > this.hidden; },
      setBounds() {}, getBounds() { return null; }, focus() { this.focused = (this.focused || 0) + 1; },
      webContents: { send() {} },
    };
  }
  const lookupWin = fakeWin();
  const profileWin = fakeWin();
  const auxiliaryWindows = new Map([["lookup", lookupWin], ["profile", profileWin]]);
  let profileShown = 0;
  const sandbox = {
    auxiliaryWindows,
    lookupWindow: lookupWin,
    lookupOpenInInteract: true,
    profileWindow: profileWin,
    profileOpenInInteract: true,
    showLookupWindow: () => { lookupWin.show(); lookupWin.focus(); },
    showProfileWindow: () => { profileShown += 1; profileWin.show(); profileWin.focus && profileWin.focus(); },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.applyAuxiliaryVisibility = applyAuxiliaryVisibility;", sandbox);

  // Leaving interact mode with the profile window visible remembers it and
  // hides it (the issue-#22 rule applies to the profile window too). The
  // window is shown first: the user had it open.
  profileWin.show();
  sandbox.applyAuxiliaryVisibility(false);
  assert.strictEqual(sandbox.profileOpenInInteract, true, "an open profile window is remembered on mode exit");
  assert.strictEqual(profileWin.hidden, 1, "the profile window hides when interact mode ends");

  // Re-entering interact mode restores it (show + focus), the same rule as
  // the lookup window. profileWin was visible before the exit (shown 1,
  // hidden 1) so the restore path shows it again.
  sandbox.applyAuxiliaryVisibility(true);
  assert.strictEqual(profileShown, 1, "the profile window is shown on re-entry");
  assert.strictEqual(profileWin.shown, 2);

  // An explicit Close clears the flag AND hides the window: no auto-restore
  // next time (the profile:close handler in main.js does both). The hidden
  // window makes isVisible() false, so the exit path leaves the flag off.
  sandbox.profileOpenInInteract = false;
  profileWin.hidden = profileWin.shown;
  sandbox.applyAuxiliaryVisibility(false);
  sandbox.applyAuxiliaryVisibility(true);
  assert.strictEqual(sandbox.profileOpenInInteract, false, "an explicitly closed profile window stays closed");
  assert.strictEqual(profileShown, 1, "an explicitly closed profile window does not auto-restore");
  console.log("main.js: profile viewer open/restore/close lifecycle (issue #29): ok");
}

// --- 2c. profile window creation: focusable from birth, in-overlay ---------
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("function profileBoundsInsideOverlay() {");
  const end = mainSrc.indexOf("function pushProfileAccount() {");
  assert.ok(start > 0 && end > start, "the profile window block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const created = [];
  class FakeBrowserWindow {
    constructor(opts) {
      this.opts = opts;
      this.destroyed = false;
      this.shown = 0;
      this.loaded = [];
      this._once = {};
      this.sent = [];
      created.push(this);
    }
    isDestroyed() { return this.destroyed; }
    setMenuBarVisibility() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setBounds(b) { this.bounds = b; }
    getBounds() { return this.bounds || null; }
    loadFile(file) { this.loaded.push(file); }
    show() { this.shown += 1; }
    focus() {}
    isVisible() { return this.shown > 0; }
    on(event, cb) { if (event === "closed") this._closed = cb; }
    get webContents() {
      return {
        once: (event, cb) => { this._once[event] = cb; },
        send: (channel, payload) => { this.sent.push([channel, payload]); },
      };
    }
  }
  const auxiliaryWindows = new Map();
  const overlayBounds = { x: 0, y: 0, width: 1920, height: 1080 };
  const sandbox = {
    BrowserWindow: FakeBrowserWindow,
    auxiliaryWindows,
    overlayWindow: { isDestroyed: () => false, getBounds: () => overlayBounds },
    hudMode: "interact",
    profileWindow: null,
    profileOpenInInteract: false,
    PROFILE_WINDOW_WIDTH: 520,
    PROFILE_WINDOW_HEIGHT: 660,
    path,
    __dirname: path.join(root, "src", "main"),
    rendererPath: (file) => path.join(root, "src", "renderer", file),
    primaryDisplayArea: () => ({ x: 0, y: 0, width: 1280, height: 720 }),
    auxiliaryWindowVisibility: (mode) => mode === "interact",
    attachLocalInteractShortcut: () => {},
    pushProfileAccount: () => {},
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.createProfileWindow = createProfileWindow; this.profileBoundsInsideOverlay = profileBoundsInsideOverlay; this.showProfileWindow = showProfileWindow;", sandbox);

  const win = sandbox.createProfileWindow();
  assert.ok(win instanceof FakeBrowserWindow);
  assert.strictEqual(win.opts.focusable, true, "the profile window must be created focusable:true from birth (issue #29)");
  assert.strictEqual(win.opts.frame, false, "the profile window must be frameless");
  assert.strictEqual(win.opts.skipTaskbar, true, "the profile window must skip the taskbar");
  assert.strictEqual(auxiliaryWindows.get("profile"), win, "the profile window must be registered as an auxiliary window");
  assert.ok(win.loaded[0].endsWith(path.join("src", "renderer", "profile.html")), "the window must load profile.html");
  assert.ok(win.opts.webPreferences.preload.endsWith(path.join("preload", "profile-preload.js")), "the window must load the narrow profile preload");
  const bounds = sandbox.profileBoundsInsideOverlay();
  assert.ok(bounds.x >= overlayBounds.x && bounds.y >= overlayBounds.y, "the window must be inside the overlay bounds");
  assert.ok(bounds.x + bounds.width <= overlayBounds.x + overlayBounds.width, "the window must fit horizontally");
  assert.ok(bounds.y + bounds.height <= overlayBounds.y + overlayBounds.height, "the window must fit vertically");
  assert.strictEqual(sandbox.createProfileWindow(), win, "the profile window is created once and reused");
  sandbox.showProfileWindow();
  assert.strictEqual(win.shown, 1, "showProfileWindow shows the window");
  console.log("main.js: focusable floating profile window (issue #29): ok");
}

// --- 3. the overlay window stays focusable:false -----------------------------
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("function createOverlayWindow() {");
  const end = mainSrc.indexOf("function applyMode(mode) {");
  assert.ok(start > 0 && end > start, "createOverlayWindow must be found in main.js");
  const block = mainSrc.slice(start, end);
  const optsSeen = [];
  class FakeBrowserWindow {
    constructor(opts) { this.opts = opts; this.webContents = { once: () => {}, send: () => {} }; optsSeen.push(opts); }
    isDestroyed() { return false; }
    setMenuBarVisibility() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    loadFile() {}
    on() {}
    show() {}
    showInactive() {}
    focus() {}
  }
  const sandbox = {
    BrowserWindow: FakeBrowserWindow,
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
    overlayWindow: null,
    hudMode: "play",
    gameFound: false,
    keepOverlayVisible: false,
    OVERLAY_WINDOW_TITLE: "SENTRY-HUD Overlay",
    path,
    __dirname: path.join(root, "src", "main"),
    rendererPath: (file) => path.join(root, "src", "renderer", file),
    attachLocalInteractShortcut: () => {},
    applyMode: () => {},
    broadcastWidgetSettings: () => {},
    pushContactListsToOverlay: () => {},
    refreshContactLists: () => Promise.resolve(),
    pushLookupAccount: () => {},
    pushOverlayStatus: () => {},
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.createOverlayWindow = createOverlayWindow;", sandbox);
  sandbox.createOverlayWindow();
  assert.strictEqual(optsSeen.length, 1);
  assert.strictEqual(optsSeen[0].focusable, false, "the overlay window must stay focusable:false (play mode never steals focus)");
  assert.strictEqual(optsSeen[0].frame, false, "the overlay window stays frameless");
  console.log("main.js: overlay window stays focusable:false (issue #22): ok");
}

// --- 4. takeOverlayKeyboardNow / applyMode: setFocusable before show/focus ---
{
  // Issue #22 defensive hygiene: any runtime focus flip must be applied
  // BEFORE show()/focus(), never after. Check the source order in applyMode.
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("function applyMode(mode) {");
  const end = mainSrc.indexOf("// --- HUD-4: interact mode");
  assert.ok(start > 0 && end > start, "applyMode must be found in main.js");
  const block = mainSrc.slice(start, end);
  const setFocusableIdx = block.indexOf("setFocusable(isInteract)");
  const showIdx = block.indexOf("overlayWindow.show()");
  const focusIdx = block.indexOf("overlayWindow.focus()");
  assert.ok(setFocusableIdx > 0, "applyMode must flip focusability");
  assert.ok(showIdx > setFocusableIdx, "setFocusable must run before show() (issue #22 hygiene)");
  assert.ok(focusIdx > setFocusableIdx, "setFocusable must run before focus() (issue #22 hygiene)");
  // The overlay window is never made permanently focusable: the flip is
  // mode-bound (isInteract) and the keyboard input lives in the lookup
  // window (created focusable:true).
  assert.ok(block.includes("setFocusable(isInteract)"), "the flip stays mode-bound");
  console.log("main.js: focusable flip order hygiene (issue #22): ok");
}

// --- 5. overlay.js: the action always routes through the main process -------
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  // No in-overlay lookup panel code remains (it can never receive focus).
  assert.ok(!overlaySrc.includes("lookupPanelEl"), "overlay.js must not keep the in-overlay lookup panel");
  assert.ok(!overlaySrc.includes("closeLookupPanel"), "overlay.js must not keep the in-overlay close handler");
  assert.ok(!overlaySrc.includes('getElementById("lk-query")'), "overlay.js must not read an in-overlay query field");
  // The open action goes through the bridge (the focusable window).
  assert.ok(overlaySrc.includes("window.sentryHud.openLookup()"), "the action must route through the main process");
  const html = fs.readFileSync(path.join(root, "src", "renderer", "overlay.html"), "utf8");
  assert.ok(!html.includes('id="hud-lookup-panel"'), "no in-overlay lookup panel markup (issue #22)");
  assert.ok(!html.includes('id="lk-query"'), "no in-overlay query field markup (issue #22)");
  console.log("overlay.js: lookup action routes through the main process (issue #22): ok");
}

console.log("# done test_hud22_lookup_window_focus.js");
