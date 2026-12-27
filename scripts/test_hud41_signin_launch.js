// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-41 (issue #41): "Sign in with NAVCOM-ID" on the Linux AppImage and
 * the silent 503/error stall.
 *
 * Covers the four required behaviors:
 * - sanitized Linux AppImage browser-launch env stripping (APPIMAGE,
 *   APPDIR, ARGV0, OWD, AppImage-injected LD_LIBRARY_PATH entries) and the
 *   xdg-open -> gio -> shell launch chain,
 * - browser-launch failure surfacing without killing the sign-in flow
 *   (the code stays shown, an actionable note goes to the Account tab),
 * - immediate loading/progress feedback while /device/start retries on a
 *   busy (503) or unreachable server, and a working Cancel,
 * - the [hidden] fix: the CSS rule, the HTML rows, and the renderer
 *   show/hide state transitions (Copy code + Open browser buttons wired).
 *
 * Synthetic fixtures only (SynthPilotA handle, mocked fetch, fake
 * spawned children that never leave the process). Star Citizen telemetry
 * stays local; nothing here touches the game.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const API_BASE = "https://sentry.wildknightsquadron.com";
const TOKEN = "session_token_synthpilota_fixture_0041";
const VERIFY = "https://navcom.ai/device";
const VERIFY_FULL = "https://navcom.ai/device?code=ABCD-1234";
const _pending = [];

// A fake spawned child: the test fires "error"/"exit" (or lets the
// timeout resolve) to simulate the launcher process.
function fakeChild() {
  const handlers = {};
  return {
    once(ev, cb) { (handlers[ev] = handlers[ev] || []).push(cb); },
    fire(ev, arg) { (handlers[ev] || []).forEach((cb) => cb(arg)); },
  };
}

// A spawn stub that returns pre-scripted children (exit code or thrown
// spawn error) in order.
function scriptedSpawn(script) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    const step = script[calls.length - 1];
    if (step && step.throw) throw new Error(step.throw);
    const ch = fakeChild();
    if (step && step.hang) return ch; // never fires; the timeout decides
    if (step && step.error) {
      setImmediate(() => ch.fire("error", new Error(step.error)));
    } else {
      setImmediate(() => ch.fire("exit", step && Number.isFinite(step.code) ? step.code : 0));
    }
    return ch;
  };
  return { spawn, calls };
}

const APPIMAGE_ENV = {
  PATH: "/usr/bin:/bin",
  APPIMAGE: "/opt/sentry-hud.AppImage",
  APPDIR: "/tmp/.mount_sentryhud",
  ARGV0: "/tmp/.mount_sentryhud/AppRun",
  OWD: "/tmp/.mount_sentryhud",
  LD_LIBRARY_PATH: "/tmp/.mount_sentryhud/usr/lib:/tmp/.mount_sentryhud:/usr/lib:/lib/x86_64-linux-gnu",
};

// --- navcom-signin.js: sanitizeAppImageEnv ---
{
  const mod = require(path.join(root, "src", "main", "navcom-signin.js"));

  // AppImage env: the AppImage variables are stripped and the injected
  // LD_LIBRARY_PATH entries (the /tmp/.mount_... extraction dir and the
  // image dir) are removed; host entries survive.
  const env = mod.sanitizeAppImageEnv(APPIMAGE_ENV);
  assert.ok(!("APPIMAGE" in env), "APPIMAGE must be stripped");
  assert.ok(!("APPDIR" in env), "APPDIR must be stripped");
  assert.ok(!("ARGV0" in env), "ARGV0 must be stripped");
  assert.ok(!("OWD" in env), "OWD must be stripped");
  assert.strictEqual(env.PATH, "/usr/bin:/bin", "unrelated variables survive");
  assert.strictEqual(
    env.LD_LIBRARY_PATH,
    "/usr/lib:/lib/x86_64-linux-gnu",
    "only the host LD_LIBRARY_PATH entries survive"
  );

  // The input env is never mutated; the result is a new object.
  assert.strictEqual(APPIMAGE_ENV.APPDIR, "/tmp/.mount_sentryhud", "input env must be untouched");
  assert.strictEqual(APPIMAGE_ENV.LD_LIBRARY_PATH, "/tmp/.mount_sentryhud/usr/lib:/tmp/.mount_sentryhud:/usr/lib:/lib/x86_64-linux-gnu");

  // Outside an AppImage the env is a plain copy (still a new object).
  const plain = { PATH: "/usr/bin", HOME: "/home/synth" };
  const copied = mod.sanitizeAppImageEnv(plain);
  assert.deepStrictEqual(copied, plain);
  assert.notStrictEqual(copied, plain, "a copy, not the same object");

  // An all-AppImage LD_LIBRARY_PATH is dropped entirely (no empty var).
  const allImage = { APPDIR: "/tmp/.mount_x", LD_LIBRARY_PATH: "/tmp/.mount_x/usr/lib" };
  const dropped = mod.sanitizeAppImageEnv(allImage);
  assert.ok(!("LD_LIBRARY_PATH" in dropped), "an empty LD_LIBRARY_PATH must be dropped");

  // Junk input never throws.
  assert.deepStrictEqual(mod.sanitizeAppImageEnv(null), {});
  assert.deepStrictEqual(mod.sanitizeAppImageEnv("junk"), {});
  console.log("navcom-signin.js: sanitizeAppImageEnv: ok");
}

// --- navcom-signin.js: launchBrowserUrl (the AppImage launch chain) ---
{
  const mod = require(path.join(root, "src", "main", "navcom-signin.js"));

  _pending.push((async () => {
    // xdg-open exits 0 -> success, and the child got the sanitized env
    // (no AppImage variables, only host LD_LIBRARY_PATH entries).
    {
      const { spawn, calls } = scriptedSpawn([{ code: 0 }]);
      let shellUsed = false;
      const r = await mod.launchBrowserUrl(VERIFY_FULL, {
        platform: "linux",
        env: APPIMAGE_ENV,
        spawnBrowser: spawn,
        shellOpenExternal: () => { shellUsed = true; return Promise.resolve(); },
      });
      assert.strictEqual(r.ok, true, "xdg-open success");
      assert.strictEqual(r.via, "xdg-open");
      assert.strictEqual(calls.length, 1, "only the first launcher runs");
      assert.strictEqual(calls[0].cmd, "xdg-open");
      assert.deepStrictEqual(calls[0].args, [VERIFY_FULL], "xdg-open gets the safe URL");
      assert.strictEqual(shellUsed, false, "the shell fallback must not be used");
      const env = calls[0].opts.env;
      assert.ok(!("APPIMAGE" in env) && !("APPDIR" in env) && !("ARGV0" in env) && !("OWD" in env),
        "the spawned child must not get the AppImage variables");
      assert.strictEqual(env.LD_LIBRARY_PATH, "/usr/lib:/lib/x86_64-linux-gnu",
        "the spawned child must not get the AppImage LD_LIBRARY_PATH");
      assert.strictEqual(env.PATH, "/usr/bin:/bin");
    }

    // xdg-open exits non-zero -> gio runs and succeeds.
    {
      const { spawn, calls } = scriptedSpawn([{ code: 1 }, { code: 0 }]);
      const r = await mod.launchBrowserUrl(VERIFY, {
        platform: "linux", env: APPIMAGE_ENV, spawnBrowser: spawn,
        shellOpenExternal: () => Promise.reject(new Error("shell must not be used")),
      });
      assert.strictEqual(r.ok, true, "gio fallback success");
      assert.strictEqual(r.via, "gio");
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(calls[1].cmd, "gio");
      assert.deepStrictEqual(calls[1].args, ["open", VERIFY], "gio open <url>");
    }

    // xdg-open cannot even spawn (ENOENT style) -> gio still runs.
    {
      const { spawn, calls } = scriptedSpawn([{ throw: "spawn ENOENT" }, { code: 0 }]);
      const r = await mod.launchBrowserUrl(VERIFY, {
        platform: "linux", env: APPIMAGE_ENV, spawnBrowser: spawn,
        shellOpenExternal: () => Promise.reject(new Error("shell must not be used")),
      });
      assert.strictEqual(r.ok, true, "a spawn error falls through to gio");
      assert.strictEqual(r.via, "gio");
      assert.strictEqual(calls.length, 2);
    }

    // Both launchers fail -> the Electron shell opener is the last resort.
    {
      const { spawn } = scriptedSpawn([{ code: 1 }, { code: 1 }]);
      let shellUrl = "";
      const r = await mod.launchBrowserUrl(VERIFY_FULL, {
        platform: "linux", env: APPIMAGE_ENV, spawnBrowser: spawn,
        shellOpenExternal: (u) => { shellUrl = u; return Promise.resolve(); },
      });
      assert.strictEqual(r.ok, true, "the shell opener is the last resort");
      assert.strictEqual(r.via, "shell");
      assert.strictEqual(shellUrl, VERIFY_FULL);
    }

    // Everything fails -> a structured failure, never a throw.
    {
      const { spawn } = scriptedSpawn([{ code: 1 }, { code: 1 }]);
      const r = await mod.launchBrowserUrl(VERIFY, {
        platform: "linux", env: APPIMAGE_ENV, spawnBrowser: spawn,
        shellOpenExternal: () => Promise.reject(new Error("no host browser")),
      });
      assert.strictEqual(r.ok, false, "total failure is reported, not thrown");
      assert.strictEqual(r.via, "all");
    }

    // A hung launcher is cut off by the timeout and the chain continues.
    {
      const { spawn, calls } = scriptedSpawn([{ hang: true }, { hang: true }]);
      const r = await mod.launchBrowserUrl(VERIFY, {
        platform: "linux", env: APPIMAGE_ENV, spawnBrowser: spawn,
        shellOpenExternal: () => Promise.resolve(),
        spawnTimeoutMs: 40,
      });
      assert.strictEqual(r.ok, true, "timeouts fall through to the shell");
      assert.strictEqual(r.via, "shell");
      assert.strictEqual(calls.length, 2, "both hung launchers were tried");
    }

    // Outside an AppImage (or off Linux) only the shell opener is used.
    {
      let spawnCalls = 0;
      const r = await mod.launchBrowserUrl(VERIFY, {
        platform: "linux",
        env: { PATH: "/usr/bin" },
        spawnBrowser: () => { spawnCalls += 1; return fakeChild(); },
        shellOpenExternal: () => Promise.resolve(),
      });
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.via, "shell", "no AppImage: no launcher chain");
      assert.strictEqual(spawnCalls, 0, "no xdg-open/gio outside an AppImage");

      const r2 = await mod.launchBrowserUrl(VERIFY, {
        platform: "win32",
        env: APPIMAGE_ENV,
        spawnBrowser: () => { spawnCalls += 1; return fakeChild(); },
        shellOpenExternal: () => Promise.resolve(),
      });
      assert.strictEqual(r2.via, "shell", "non-Linux: no launcher chain");
      assert.strictEqual(spawnCalls, 0);
    }

    // Unsafe URLs are refused before anything is spawned or opened.
    {
      let spawnCalls = 0;
      let shellCalls = 0;
      for (const bad of ["http://navcom.ai/device", "https://evil.example.com/device", "javascript:alert(1)", ""]) {
        const r = await mod.launchBrowserUrl(bad, {
          platform: "linux", env: APPIMAGE_ENV,
          spawnBrowser: () => { spawnCalls += 1; return fakeChild(); },
          shellOpenExternal: () => { shellCalls += 1; return Promise.resolve(); },
        });
        assert.strictEqual(r.ok, false, `unsafe URL must be refused: ${bad}`);
      }
      assert.strictEqual(spawnCalls, 0, "unsafe URLs never reach a launcher");
      assert.strictEqual(shellCalls, 0, "unsafe URLs never reach the shell");
    }
  })().catch((err) => { throw err; }));
}

// --- navcom-signin.js: progress reporting on busy/unreachable starts ---
{
  const mod = require(path.join(root, "src", "main", "navcom-signin.js"));

  // The progress texts never leak a secret and map the observed failures.
  assert.ok(mod.deviceStartProgressText({ lastStatus: 503 }).includes("busy"));
  assert.ok(mod.deviceStartProgressText({ lastStatus: 0 }).includes("reach"));
  assert.ok(mod.deviceStartProgressText({ lastStatus: 429 }).includes("Too many"));
  assert.strictEqual(mod.deviceStartProgressText({}), "Requesting sign-in code…");
  assert.strictEqual(mod.deviceStartProgressText(null), "Requesting sign-in code…");

  _pending.push((async () => {
    // 503 ("Service busy") on every attempt: the caller is told about
    // every retry (status 503, retrying) and about the final failure
    // (retrying false), and the result carries the last status.
    {
      const progress = [];
      let starts = 0;
      const fetchBusy = async () => {
        starts += 1;
        return { status: 503, json: async () => ({}) };
      };
      const r = await mod.startDeviceLoginWithRetry(API_BASE, fetchBusy, {
        baseDelayMs: 1,
        maxAttempts: 3,
        sleep: async () => {},
        onProgress: (p) => progress.push(p),
      });
      assert.strictEqual(starts, 3, "all attempts were made");
      assert.strictEqual(r.error, "transient");
      assert.strictEqual(r.lastStatus, 503, "the final result carries the 503");
      assert.strictEqual(progress.length, 3, "every retry and the final failure are reported");
      assert.strictEqual(progress[0].retrying, true);
      assert.strictEqual(progress[0].attempt, 1);
      assert.strictEqual(progress[0].lastStatus, 503);
      assert.strictEqual(progress[2].retrying, false, "the final report is not a retry");
      assert.strictEqual(progress[2].attempt, 3);
    }

    // Network failure (fetch throws): reported as unreachable (status 0).
    {
      const progress = [];
      const r = await mod.startDeviceLoginWithRetry(API_BASE, async () => { throw new Error("ECONNREFUSED"); }, {
        baseDelayMs: 1,
        maxAttempts: 2,
        sleep: async () => {},
        onProgress: (p) => progress.push(p),
      });
      assert.strictEqual(r.error, "unavailable");
      assert.strictEqual(r.lastStatus, 0, "a network failure reports status 0");
      assert.ok(progress.every((p) => p.lastStatus === 0));
    }

    // A success on the second attempt resolves normally (no final report
    // after a successful start).
    {
      const progress = [];
      let starts = 0;
      const fetchRecover = async () => {
        starts += 1;
        if (starts === 1) return { status: 503, json: async () => ({}) };
        return { status: 200, json: async () => ({ poll: "P".repeat(40), user_code: "abcd-1234", verification_uri: "https://navcom.ai/device", expires_in: 600, interval: 5 }) };
      };
      const r = await mod.startDeviceLoginWithRetry(API_BASE, fetchRecover, {
        baseDelayMs: 1,
        maxAttempts: 3,
        sleep: async () => {},
        onProgress: (p) => progress.push(p),
      });
      assert.strictEqual(r.userCode, "ABCD-1234", "the flow recovers like before");
      assert.strictEqual(progress.length, 1, "only the one failed attempt is reported");
      assert.strictEqual(progress[0].retrying, true);
    }

    // Cancel stays effective: stopped() aborts without further starts.
    {
      let starts = 0;
      const r = await mod.startDeviceLoginWithRetry(API_BASE, async () => { starts += 1; return { status: 503, json: async () => ({}) }; }, {
        baseDelayMs: 1,
        maxAttempts: 4,
        sleep: async () => {},
        stopped: () => true,
      });
      assert.strictEqual(r.error, "cancelled");
      assert.strictEqual(starts, 0, "a cancelled start makes no requests");
    }
  })().catch((err) => { throw err; }));
}

// --- main.js: the launch wiring + the two new account channels ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

  // The new channels are handled.
  assert.ok(mainSrc.includes('ipcMain.handle("account:open-verification"'), "main.js must handle account:open-verification");
  assert.ok(mainSrc.includes('ipcMain.handle("account:copy-text"'), "main.js must handle account:copy-text");

  // The HUD-5 block: progress is broadcast while the retries run, the
  // sanitized launch path is used, and a failed launch is noted without
  // killing the flow.
  const start = mainSrc.indexOf("// --- HUD-5: optional sign-in");
  const end = mainSrc.indexOf('ipcMain.handle("account:status"');
  assert.ok(start > 0 && end > start, "HUD-5 block must be found in main.js");
  const block = mainSrc.slice(start, end);
  assert.ok(block.includes("onProgress"), "the start retries must report progress");
  assert.ok(block.includes("deviceStartProgressText"), "the progress text must come from the pure module");
  assert.ok(block.includes("launchBrowserUrl"), "the launch must go through the sanitized launch path");
  assert.ok(block.includes("The browser did not open"), "a failed launch must produce an actionable note");
  assert.ok(block.includes("activeSignIn.verificationUrl"), "the running flow keeps its verification URL for the Open browser button");
  assert.ok(block.includes("currentVerificationUrl"), "the Open browser handler needs the running URL");
  // The note and the progress payloads still carry only display values.
  assert.ok(!/console\.(log|error|warn|info)/.test(block), "the account block must not log");

  // broadcastDeviceSignIn passes the optional status line through.
  const bStart = mainSrc.indexOf("function broadcastDeviceSignIn(info)");
  const bEnd = mainSrc.indexOf("// Persist the current account book");
  const bBlock = mainSrc.slice(bStart, bEnd);
  assert.ok(bBlock.includes("payload.status"), "the status line must be passed through");
  assert.ok(!bBlock.includes("poll") && !bBlock.includes("pickup") && !bBlock.includes("token"),
    "the device-signin broadcast must carry only the display values, never a secret");

  // The clipboard write is the only clipboard use in the account code,
  // inside the copy-text handler (which sits after the sign-out handler).
  const copyIdx = mainSrc.indexOf('ipcMain.handle("account:copy-text"');
  assert.ok(copyIdx > 0);
  const copyBlock = mainSrc.slice(copyIdx, copyIdx + 500);
  assert.ok(copyBlock.includes("clipboard.writeText"), "the Copy code handler must write the clipboard in main");
  console.log("main.js: launch wiring + account channels: ok");
}

// --- main.js (vm slice): a failed browser launch does not kill the flow ---
{
  const fsx = require("fs");
  const mainSrc = fsx.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("// --- HUD-5: optional sign-in");
  const end = mainSrc.indexOf('ipcMain.handle("account:status"');
  const block = mainSrc.slice(start, end);

  const authMod = require(path.join(root, "src", "main", "auth-session.js"));
  const navcomMod = require(path.join(root, "src", "main", "navcom-signin.js"));

  // Mocked fetch: device start -> poll -> pickup redeem (all fine).
  const fetchMock = async (url, init) => {
    const u = String(url);
    if (u.endsWith("/api/v1/auth/device/start")) {
      return { status: 200, json: async () => ({ poll: "P".repeat(40), user_code: "abcd-1234", verification_uri: VERIFY, verification_uri_complete: VERIFY_FULL, expires_in: 600, interval: 1 }) };
    }
    if (u.endsWith("/api/v1/auth/device/poll")) {
      return { status: 200, json: async () => ({ status: "ok", pickup: "one-time-pickup-41" }) };
    }
    if (u.endsWith("/api/v1/auth/pickup")) {
      return { status: 200, ok: true, json: async () => ({ token: TOKEN, handle: "SynthPilotA" }) };
    }
    throw new Error("unexpected fetch: " + u);
  };

  const controlSends = [];
  const sandbox = {
    authSession: authMod,
    navcomSignin: navcomMod,
    controlWindow: {
      isDestroyed: () => false,
      webContents: { send: (ch, payload) => controlSends.push([ch, payload]) },
    },
    overlayWindow: { isDestroyed: () => false, webContents: { send: () => {} } },
    settingsStore: { saveAuth: () => {}, loadAuth: () => null, clearAuth: () => {} },
    safeStorage: null,
    fetch: fetchMock,
    // Linux AppImage with NO working browser: the block's spawnBrowser
    // has no require in this context (both launchers fail) and the shell
    // opener rejects -> the full failure path.
    shell: { openExternal: () => Promise.reject(new Error("no host browser")) },
    process: {
      platform: "linux",
      env: {
        APPIMAGE: "/opt/sentry-hud.AppImage",
        APPDIR: "/tmp/.mount_sentryhud",
        LD_LIBRARY_PATH: "/tmp/.mount_sentryhud/usr/lib:/usr/lib",
      },
    },
    Promise,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.restoreAccount = restoreAccount; this.startNavcomSignIn = startNavcomSignIn; this.openVerification = openVerification; this.currentVerificationUrl = currentVerificationUrl;", sandbox);

  _pending.push((async () => {
    // Create the session control first (the flow signs in through it).
    const initial = sandbox.restoreAccount();
    assert.strictEqual(initial.signedIn, false);

    // The launch itself fails cleanly (no throw, no secret in the result).
    const lv = await sandbox.openVerification(VERIFY);
    assert.strictEqual(lv.ok, false, "the AppImage launch failure is reported");
    assert.ok(!JSON.stringify(lv).includes(TOKEN) && !JSON.stringify(lv).includes("P".repeat(40)),
      "the launch result must never carry a secret");
    // Unsafe URLs are refused before any launch attempt.
    const bad = await sandbox.openVerification("http://navcom.ai/device");
    assert.strictEqual(bad.ok, false);
    assert.strictEqual(bad.via, "");

    // The sign-in flow still completes: the launch failure is noted but
    // does not kill it (the code + address stay shown, an actionable
    // note goes to the Account tab).
    const result = await sandbox.startNavcomSignIn();
    assert.strictEqual(result.ok, true, "a failed browser launch must not kill the sign-in flow");
    assert.strictEqual(result.account.signedIn, true);
    assert.strictEqual(result.account.handle, "SynthPilotA");

    const deviceSends = controlSends.filter(([ch]) => ch === "hud:device-signin");
    assert.ok(deviceSends.length >= 2, "the device display travels while the flow runs");
    const note = deviceSends.find(([, pl]) => typeof pl.status === "string" && pl.status.includes("The browser did not open"));
    assert.ok(note, "the Account tab must get the failed-launch note");
    assert.strictEqual(note[1].userCode, "ABCD-1234", "the code stays shown with the note");
    assert.strictEqual(note[1].verificationDisplay, "navcom.ai/device");
    assert.ok(note[1].status.includes(VERIFY_FULL), "the note names the address to open manually");
    const cleared = deviceSends[deviceSends.length - 1][1];
    assert.strictEqual(cleared.userCode, "", "the code is cleared when the flow ends");

    // After the flow ends there is no URL left to re-open.
    assert.strictEqual(sandbox.currentVerificationUrl(), "", "no sign-in running after the flow ends");
    console.log("main.js (vm): failed launch does not kill the flow: ok");
  })().catch((err) => { throw err; }));
}

// --- settings.css / settings.html: the [hidden] fix and the buttons ---
{
  const css = fs.readFileSync(path.join(root, "src", "renderer", "settings.css"), "utf8");
  assert.ok(
    /\[hidden\]\s*\{\s*display:\s*none\s*!important\s*;?\s*\}/.test(css),
    "settings.css must force [hidden] to win over the display rules"
  );

  const html = fs.readFileSync(path.join(root, "src", "renderer", "settings.html"), "utf8");
  assert.ok(html.includes('id="account-copy-code"'), "the Copy code button must exist");
  assert.ok(html.includes('id="account-open-browser"'), "the Open browser button must exist");
  assert.ok(html.includes('id="account-device" hidden'), "the Code row starts hidden");
  assert.ok(html.includes('id="account-device-url" hidden'), "the Verify at row starts hidden");
  assert.ok(html.includes('id="account-device-code"'), "the code span must exist");
  assert.ok(html.includes('id="account-device-url-text"'), "the address span must exist");
  console.log("settings.css/html: [hidden] fix + buttons: ok");
}

// --- settings.js (vm slice): the Account tab behavior ---
{
  const settingsSrc = fs.readFileSync(path.join(root, "src", "renderer", "settings.js"), "utf8");
  function el(id) {
    return {
      id,
      // The two device rows carry the hidden attribute in the HTML; the
      // fake DOM models that initial state (the CSS [hidden] rule pins
      // it in the real renderer).
      hidden: id === "account-device" || id === "account-device-url",
      disabled: false,
      textContent: "",
      value: "",
      listeners: {},
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      fire(type) { (this.listeners[type] || []).forEach((cb) => cb()); },
    };
  }
  const statusEl = el("account-status");
  const navcomBtn = el("account-navcom");
  const apiKeyBtn = el("account-api-key-go");
  const apiKeyInput = el("account-api-key");
  const signOutBtn = el("account-signout");
  const cancelBtn = el("account-cancel");
  const deviceRow = el("account-device");
  const deviceCode = el("account-device-code");
  const deviceUrlRow = el("account-device-url");
  const deviceUrlText = el("account-device-url-text");
  const copyCodeBtn = el("account-copy-code");
  const openBrowserBtn = el("account-open-browser");
  const errorEl = el("account-error");
  let accountCb = null;
  let deviceCb = null;
  const calls = [];
  let navcomResolvers = null;
  const navcomPromise = new Promise((resolve) => { navcomResolvers = resolve; });
  let openResult = null;
  const openBrowserBridge = () => {
    calls.push("open-verification");
    return Promise.resolve(openResult || { ok: false, error: "The browser did not open." });
  };

  const sandbox = {
    window: {
      sentryHud: {
        onReaderState: () => {},
        getReaderState: () => Promise.resolve({}),
        setMode: () => Promise.resolve({ mode: "play" }),
      },
      SentryHudAuth: require(path.join(root, "src", "renderer", "auth-state.js")),
      sentryHudAccount: {
        status: () => Promise.resolve({ method: "none", signedIn: false, handle: "" }),
        signInNavcom: () => { calls.push("navcom"); return navcomPromise; },
        signInApiKey: (key) => { calls.push("api-key:" + key); return Promise.resolve({ ok: true, account: { method: "api-key", signedIn: true, handle: "" } }); },
        signOut: () => { calls.push("signout"); return Promise.resolve({ ok: true, account: { method: "none", signedIn: false, handle: "" } }); },
        cancelSignIn: () => { calls.push("cancel"); return Promise.resolve({ ok: true }); },
        openVerification: openBrowserBridge,
        copyText: (t) => { calls.push("copy:" + t); return Promise.resolve({ ok: true }); },
        onAccount: (cb) => { accountCb = cb; },
        onDeviceSignIn: (cb) => { deviceCb = cb; },
      },
    },
    document: {
      getElementById: (id) => {
        if (id === "account-status") return statusEl;
        if (id === "account-navcom") return navcomBtn;
        if (id === "account-api-key-go") return apiKeyBtn;
        if (id === "account-api-key") return apiKeyInput;
        if (id === "account-signout") return signOutBtn;
        if (id === "account-cancel") return cancelBtn;
        if (id === "account-device") return deviceRow;
        if (id === "account-device-code") return deviceCode;
        if (id === "account-device-url") return deviceUrlRow;
        if (id === "account-device-url-text") return deviceUrlText;
        if (id === "account-copy-code") return copyCodeBtn;
        if (id === "account-open-browser") return openBrowserBtn;
        if (id === "account-error") return errorEl;
        if (id === "mode-toggle") return el("mode-toggle");
        if (id === "reader-notice") return el("reader-notice");
        if (id === "reader-status") return el("reader-status");
        return null;
      },
      addEventListener: () => {},
    },
    Promise,
    setTimeout: () => 0, // label reverts are not under test
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(settingsSrc, sandbox);

  _pending.push((async () => {
    const tick = async (n) => { for (let i = 0; i < (n || 6); i += 1) await Promise.resolve(); };

    // Signed out initially.
    await tick();
    assert.ok(statusEl.textContent.includes("Signed out"));
    assert.strictEqual(deviceRow.hidden, true, "the Code row is hidden when signed out");
    assert.strictEqual(deviceUrlRow.hidden, true, "the Verify at row is hidden when signed out");

    // The click gives IMMEDIATE feedback (before any server answer) and
    // Cancel stays active while the flow waits.
    navcomBtn.fire("click");
    assert.strictEqual(statusEl.textContent, "Requesting sign-in code…", "immediate status on click");
    assert.strictEqual(navcomBtn.disabled, true, "the NAVCOM-ID button is busy");
    assert.strictEqual(cancelBtn.hidden, false, "Cancel stays active while waiting");

    // A busy server (503) is reported through the device-signin channel.
    assert.ok(typeof deviceCb === "function", "the account bridge must expose onDeviceSignIn");
    deviceCb({ status: "The server is busy (HTTP 503). Retrying…" });
    assert.strictEqual(statusEl.textContent, "The server is busy (HTTP 503). Retrying…", "the 503 status shows");

    // The code arrives: both rows show (with the buttons alongside).
    deviceCb({ userCode: "ABCD-1234", verificationDisplay: "navcom.ai/device" });
    assert.strictEqual(deviceRow.hidden, false, "the Code row shows while sign-in runs");
    assert.strictEqual(deviceCode.textContent, "ABCD-1234");
    assert.strictEqual(deviceUrlRow.hidden, false, "the verification address row shows");
    assert.strictEqual(deviceUrlText.textContent, "navcom.ai/device");

    // Copy code: the exact code goes through the bridge; the label flips.
    copyCodeBtn.fire("click");
    await tick();
    assert.ok(calls.includes("copy:ABCD-1234"), "Copy code copies the exact code");
    assert.strictEqual(copyCodeBtn.textContent, "Copied", "the button confirms the copy");

    // Open browser: a failure shows an actionable error note.
    openResult = { ok: false, error: "The browser did not open." };
    openBrowserBtn.fire("click");
    await tick();
    assert.ok(calls.includes("open-verification"), "Open browser routes through the bridge");
    assert.strictEqual(errorEl.hidden, false, "the error note shows");
    assert.ok(errorEl.textContent.includes("The browser did not open"));

    // Open browser: a success clears the note and reports the launch.
    openResult = { ok: true, via: "xdg-open" };
    errorEl.hidden = false;
    errorEl.textContent = "stale";
    openBrowserBtn.fire("click");
    await tick();
    assert.ok(statusEl.textContent.includes("Opening the sign-in page"), "a successful launch is reported");
    assert.strictEqual(errorEl.hidden, true, "the stale note clears");

    // The flow completes: the account repaints and the rows hide again.
    navcomResolvers({ ok: true, account: { method: "navcom-id", signedIn: true, handle: "SynthPilotA" } });
    await tick();
    assert.ok(statusEl.textContent.includes("SynthPilotA"));
    assert.strictEqual(deviceRow.hidden, true, "the Code row hides after sign-in");
    assert.strictEqual(deviceUrlRow.hidden, true, "the Verify at row hides after sign-in");
    assert.strictEqual(deviceCode.textContent, "");
    assert.strictEqual(deviceUrlText.textContent, "");
    // A late device-signin payload after the flow ended never shows.
    deviceCb({ userCode: "EFGH-5678", verificationDisplay: "navcom.ai/device", status: "late" });
    assert.strictEqual(deviceRow.hidden, true, "a post-flow payload must not show the code");
    console.log("settings.js (vm): Account tab behavior: ok");
  })().catch((err) => { throw err; }));
}

Promise.all(_pending).then(() => console.log("# done test_hud41_signin_launch.js")).catch((err) => { console.error(err); process.exit(1); });
