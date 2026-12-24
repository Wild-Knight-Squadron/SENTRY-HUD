// SPDX-License-Identifier: GPL-3.0-only
/*
 * Tray icon: every running SENTRY HUD instance shows a tray icon whose
 * tooltip and menu name that instance's version ("SENTRY HUD 0.1.3"), the
 * menu can show the control window and quit that instance, and a tray
 * failure never stops the app. Runs without a display: Electron's Tray,
 * Menu and nativeImage are stubbed.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const Module = require("module");

const root = path.join(__dirname, "..");
const tray = require(path.join(root, "src", "main", "tray.js"));

function makeStubs(opts) {
  const o = opts || {};
  const created = [];
  class FakeTray {
    constructor(icon) {
      if (o.throwOnCreate) throw new Error("no StatusNotifier host");
      this.icon = icon;
      this.tooltip = null;
      this.menu = null;
      this.handlers = {};
      this.destroyed = false;
      created.push(this);
    }
    setToolTip(t) { this.tooltip = t; }
    setContextMenu(m) { this.menu = m; }
    on(ev, fn) { this.handlers[ev] = fn; }
    destroy() { this.destroyed = true; }
    isDestroyed() { return this.destroyed; }
  }
  const Menu = { buildFromTemplate: (tpl) => ({ template: tpl }) };
  const nativeImage = {
    createFromPath: (p) => ({ path: p, isEmpty: () => Boolean(o.emptyIcon) || !fs.existsSync(p) }),
  };
  return { Tray: o.noTray ? undefined : FakeTray, Menu, nativeImage, created };
}

async function main() {
  // 1. Labels carry the version.
  assert.strictEqual(tray.trayLabel("0.1.3"), "SENTRY HUD 0.1.3");
  assert.strictEqual(tray.trayLabel("0.1.0"), "SENTRY HUD 0.1.0");
  assert.notStrictEqual(tray.trayLabel("0.1.0"), tray.trayLabel("0.1.3"), "two versions get different labels");
  assert.strictEqual(tray.trayTooltip("0.1.3", 4242), "SENTRY HUD 0.1.3 (process 4242)");
  assert.strictEqual(tray.trayTooltip("0.1.3"), "SENTRY HUD 0.1.3");
  console.log("tray labels name the version: ok");

  // 2. Icon files are checked in and are real PNGs.
  for (const f of ["tray-icon.png", "tray-icon@2x.png"]) {
    const p = path.join(root, "src", "main", "assets", f);
    assert.ok(fs.existsSync(p), f + " exists");
    const head = fs.readFileSync(p).subarray(0, 8);
    assert.ok(head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), f + " is a PNG");
  }
  assert.ok(tray.TRAY_ICON_FILE.endsWith(path.join("src", "main", "assets", "tray-icon.png")));
  console.log("tray icon assets present: ok");

  // 3. Tray is created, labelled with this instance's version, menu wired.
  {
    const s = makeStubs();
    let shown = 0; let quit = 0;
    const res = tray.createHudTray({
      Tray: s.Tray, Menu: s.Menu, nativeImage: s.nativeImage,
      version: "0.1.3", pid: 111, platform: "linux",
      showControlWindow: () => { shown += 1; },
      quit: () => { quit += 1; },
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(s.created.length, 1);
    const t = s.created[0];
    assert.ok(t.icon && String(t.icon.path).endsWith("tray-icon.png"), "tray uses the HUD tray icon");
    assert.strictEqual(t.tooltip, "SENTRY HUD 0.1.3 (process 111)");
    assert.ok(t.menu && Array.isArray(t.menu.template), "context menu set");
    const labels = t.menu.template.filter((i) => i.label).map((i) => i.label);
    assert.deepStrictEqual(labels, ["SENTRY HUD 0.1.3 (process 111)", "Show control window", "Quit SENTRY HUD 0.1.3"]);
    assert.strictEqual(t.menu.template[0].enabled, false, "version header is not clickable");
    t.menu.template.find((i) => i.label === "Show control window").click();
    assert.strictEqual(shown, 1, "menu shows the control window");
    t.menu.template.find((i) => i.label === "Quit SENTRY HUD 0.1.3").click();
    assert.strictEqual(quit, 1, "menu quits this instance");
    t.handlers.click();
    assert.strictEqual(shown, 2, "tray click shows the control window");
    tray.destroyHudTray(t);
    assert.strictEqual(t.destroyed, true);
    console.log("tray created with version tooltip, menu and click: ok");
  }

  // 4. Two instances of different versions are labelled differently.
  {
    const a = makeStubs(); const b = makeStubs();
    tray.createHudTray({ Tray: a.Tray, Menu: a.Menu, nativeImage: a.nativeImage, version: "0.1.0", pid: 1 });
    tray.createHudTray({ Tray: b.Tray, Menu: b.Menu, nativeImage: b.nativeImage, version: "0.1.3", pid: 2 });
    assert.notStrictEqual(a.created[0].tooltip, b.created[0].tooltip);
    assert.ok(a.created[0].tooltip.startsWith("SENTRY HUD 0.1.0"));
    assert.ok(b.created[0].tooltip.startsWith("SENTRY HUD 0.1.3"));
    console.log("two instances of different versions told apart: ok");
  }

  // 5. Failures never throw: constructor throws, Tray missing, icon missing, action throws.
  {
    const s = makeStubs({ throwOnCreate: true });
    const r = tray.createHudTray({ Tray: s.Tray, Menu: s.Menu, nativeImage: s.nativeImage, version: "0.1.3" });
    assert.strictEqual(r.ok, false);
    const s2 = makeStubs({ noTray: true });
    assert.strictEqual(tray.createHudTray({ Tray: s2.Tray, Menu: s2.Menu, nativeImage: s2.nativeImage }).ok, false);
    const s3 = makeStubs({ emptyIcon: true });
    const r3 = tray.createHudTray({ Tray: s3.Tray, Menu: s3.Menu, nativeImage: s3.nativeImage });
    assert.strictEqual(r3.ok, false);
    assert.strictEqual(s3.created.length, 0);
    assert.strictEqual(tray.createHudTray(undefined).ok, false);
    const s4 = makeStubs();
    tray.createHudTray({ Tray: s4.Tray, Menu: s4.Menu, nativeImage: s4.nativeImage, version: "1",
      quit: () => { throw new Error("boom"); }, showControlWindow: () => { throw new Error("boom"); } });
    s4.created[0].menu.template.find((i) => i.label && i.label.startsWith("Quit")).click();
    s4.created[0].handlers.click();
    tray.destroyHudTray(null);
    console.log("tray failures are swallowed, app can start: ok");
  }

  // 6. main.js wiring: the app creates the tray on startup with its own version,
  //    and the tray can recreate/show the control window.
  {
    const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
    assert.ok(/require\("\.\/tray"\)/.test(mainSrc), "main.js loads the tray module");
    const ready = mainSrc.indexOf("app.whenReady().then(");
    assert.ok(ready > 0);
    const readyBlock = mainSrc.slice(ready, mainSrc.indexOf('app.on("will-quit"', ready));
    assert.ok(readyBlock.includes("setupTrayIcon();"), "tray is set up once the app is ready");
    assert.ok(readyBlock.includes("if (!hasSingleInstanceLock) return;"), "second instance exits before the tray");
    assert.ok(/hudTray\.destroyHudTray\(trayIcon\)/.test(mainSrc), "tray removed on quit");
    console.log("main.js wires the tray at startup and cleans it up on quit: ok");
  }

  // 7. Drive main.js with a stubbed Electron: startup creates one tray labelled
  //    with app.getVersion(); a throwing Tray still lets startup finish.
  for (const throwOnCreate of [false, true]) {
    const s = makeStubs({ throwOnCreate });
    const windows = [];
    class FakeWindow {
      constructor(opts) { this.opts = opts || {}; this.destroyed = false; this.visible = true; this.handlers = {};
        this.webContents = { once() {}, on() {}, send() {}, setWindowOpenHandler() {} }; windows.push(this); }
      on(ev, fn) { this.handlers[ev] = fn; return this; }
      once(ev, fn) { this.handlers[ev] = fn; return this; }
      loadFile() { return Promise.resolve(); }
      isDestroyed() { return this.destroyed; }
      isVisible() { return this.visible; }
      isMinimized() { return false; }
      show() { this.visible = true; this.shown = true; }
      hide() { this.visible = false; }
      focus() { this.focused = true; }
      restore() {}
      close() { this.destroyed = true; }
      setMenuBarVisibility() {}
      setAlwaysOnTop() {}
      setVisibleOnAllWorkspaces() {}
      setIgnoreMouseEvents() {}
      setBounds() {}
      getBounds() { return { x: 0, y: 0, width: 100, height: 100 }; }
    }
    FakeWindow.getAllWindows = () => windows;
    const appHandlers = {};
    let readyFn = null;
    const fakeApp = {
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then: (fn) => { readyFn = fn; return { catch() {} }; } }),
      on: (ev, fn) => { appHandlers[ev] = fn; },
      quit() { this.quitted = true; },
      getVersion: () => "0.1.3",
      getPath: () => fs.mkdtempSync(path.join(require("os").tmpdir(), "hud-tray-test-")),
      getName: () => "sentry-hud",
      isPackaged: false,
      commandLine: { appendSwitch() {} },
    };
    const fakeElectron = {
      app: fakeApp,
      BrowserWindow: FakeWindow,
      screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
        getAllDisplays: () => [], on() {} },
      desktopCapturer: { getSources: async () => [] },
      ipcMain: { handle() {}, on() {} },
      globalShortcut: { register: () => true, unregisterAll() {} },
      safeStorage: { isEncryptionAvailable: () => false },
      shell: { openExternal: async () => {} },
      Tray: s.Tray,
      Menu: s.Menu,
      nativeImage: s.nativeImage,
    };
    const origLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === "electron") return fakeElectron;
      return origLoad.call(this, request, parent, isMain);
    };
    const mainPath = require.resolve(path.join(root, "src", "main", "main.js"));
    delete require.cache[mainPath];
    let exported;
    try {
      exported = require(mainPath);
    } finally {
      Module._load = origLoad;
    }
    assert.ok(typeof readyFn === "function", "main registered whenReady");
    await Promise.resolve().then(() => readyFn()).then(async () => {
      await new Promise((r) => setTimeout(r, 50));
      if (!throwOnCreate) {
        assert.strictEqual(s.created.length, 1, "startup creates exactly one tray icon");
        assert.ok(String(s.created[0].tooltip).startsWith("SENTRY HUD 0.1.3"), "tray tooltip uses app.getVersion()");
        assert.strictEqual(exported._test.getTrayIcon(), s.created[0]);
        // Close the control window, then use the tray to bring it back.
        const control = windows.find((w) => w.opts.title === "SENTRY-HUD");
        assert.ok(control, "control window created");
        control.destroyed = true;
        if (control.handlers.closed) control.handlers.closed();
        const before = windows.length;
        s.created[0].menu.template.find((i) => i.label === "Show control window").click();
        assert.strictEqual(windows.length, before + 1, "tray recreates a closed control window");
        const again = windows[windows.length - 1];
        assert.strictEqual(again.shown, true);
        s.created[0].menu.template.find((i) => i.label && i.label.startsWith("Quit")).click();
        assert.strictEqual(fakeApp.quitted, true, "tray Quit quits this instance");
        if (appHandlers["will-quit"]) appHandlers["will-quit"]();
        assert.strictEqual(s.created[0].destroyed, true, "tray destroyed on quit");
        console.log("main.js startup creates a version-labelled tray; menu works: ok");
      } else {
        assert.ok(windows.some((w) => w.opts.title === "SENTRY-HUD"), "app still starts when the tray cannot be created");
        assert.strictEqual(exported._test.getTrayIcon(), null);
        console.log("main.js startup survives a tray failure: ok");
      }
      // Stop timers started by main so the test process can exit.
      exported = null;
    });
  }
}

(async () => {
  await main();
  console.log("# done test_hud_tray_icon.js");
  process.exit(0);
})().catch((err) => {
  console.error(err && err.stack || err);
  process.exit(1);
});
