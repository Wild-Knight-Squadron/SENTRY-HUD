// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-5 (ticket 1416): optional sign-in tests.
 *
 * Synthetic fixtures only (SynthPilotA/SynthPilotB handles, mocked API
 * responses). Covers the acceptance criteria:
 * - signed out: public lookups unchanged (the lookup client takes no
 *   credential; the account model starts signed-out),
 * - signed in with a NAVCOM-ID session (device-code flow: start -> poll ->
 *   pickup redeem, mocked fetch),
 * - signed in with a SENTRY-API key (checked once against /auth/me),
 * - sign out clears the session,
 * - credentials never logged and never stored in plain text (safeStorage
 *   ciphertext only; the settings file never sees a token or key; the
 *   renderer payloads carry only method/signedIn/handle).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const API_BASE = "https://sentry.wildknightsquadron.com";
const TOKEN = "session_token_synthpilota_fixture_0001";
const API_KEY = "shk_synthpilota_0001_fixture";
const _pending = [];

// --- auth-session.js: the account state machine ---
{
  const mod = require(path.join(root, "src", "main", "auth-session.js"));

  // Signed out by default.
  const ctl = mod.createAuthSession({ safeStorage: null });
  assert.deepStrictEqual(ctl.account(), { method: "none", signedIn: false, handle: "" });
  assert.strictEqual(ctl.isSignedIn(), false);

  // One method at a time: signing in with a key while a NAVCOM session is
  // active REPLACES the method (the state machine keeps exactly one).
  const r1 = ctl.signInNavcom(TOKEN, "SynthPilotA");
  assert.strictEqual(r1.ok, true);
  assert.deepStrictEqual(ctl.account(), { method: "navcom-id", signedIn: true, handle: "SynthPilotA" });
  const r2 = ctl.signInApiKey(API_KEY);
  assert.strictEqual(r2.ok, true);
  // The key sign-in carries the handle of the session it replaced only
  // when the new credential has one (a key has none until /auth/me answers).
  assert.deepStrictEqual(ctl.account(), { method: "api-key", signedIn: true, handle: "" });
  // Sign out clears everything.
  ctl.signOut();
  assert.deepStrictEqual(ctl.account(), { method: "none", signedIn: false, handle: "" });
  assert.strictEqual(ctl.isSignedIn(), false);
  assert.strictEqual(ctl.credential(), "");

  // Junk input never throws and never signs in.
  assert.strictEqual(ctl.signInNavcom("").ok, false);
  assert.strictEqual(ctl.signInNavcom(null).ok, false);
  assert.strictEqual(ctl.signInApiKey("short").ok, false);
  assert.strictEqual(ctl.signInApiKey("   ").ok, false);
  assert.strictEqual(ctl.account().signedIn, false);

  // The persisted book NEVER carries the plain credential.
  const fakeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from("enc:" + s, "utf8").toString("base64"),
    decryptString: (buf) => { const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), "base64"); const s = b.toString("utf8"); if (!s.startsWith("enc:")) throw new Error("bad ciphertext"); return s.slice(4); },
  };
  const ctl2 = mod.createAuthSession({ safeStorage: fakeStorage });
  ctl2.signInNavcom(TOKEN, "SynthPilotB");
  const book = ctl2.persist();
  assert.strictEqual(book.method, "navcom-id");
  assert.strictEqual(book.handle, "SynthPilotB");
  assert.strictEqual(Buffer.from(String(book.authEnc), "base64").toString("utf8"), "enc:" + TOKEN);
  const bookText = JSON.stringify(book);
  assert.ok(!bookText.includes(TOKEN), "the plain token must never appear in the persisted book");

  // Restore decrypts; a missing secure storage keeps the session memory-only.
  const ctl3 = mod.createAuthSession({ safeStorage: fakeStorage });
  const restored = ctl3.restore(book);
  assert.deepStrictEqual(restored, { method: "navcom-id", signedIn: true, handle: "SynthPilotB" });
  assert.strictEqual(ctl3.credential(), TOKEN);
  const ctl4 = mod.createAuthSession({ safeStorage: null });
  const restoredNoStorage = ctl4.restore(book);
  assert.deepStrictEqual(restoredNoStorage, { method: "none", signedIn: false, handle: "" });
  // Garbage ciphertext restores signed-out.
  const ctl5 = mod.createAuthSession({ safeStorage: fakeStorage });
  const garbage = ctl5.restore({ method: "navcom-id", handle: "SynthPilotB", authEnc: "!!!!not-base64-ciphertext" });
  assert.deepStrictEqual(garbage, { method: "none", signedIn: false, handle: "" });

  // Without secure storage the book carries NO credential at all.
  const ctl6 = mod.createAuthSession({ safeStorage: null });
  ctl6.signInApiKey(API_KEY);
  const book6 = ctl6.persist();
  assert.strictEqual(book6.method, "api-key");
  assert.ok(!("authEnc" in book6), "no ciphertext may be stored when secure storage is unavailable");
  assert.ok(!JSON.stringify(book6).includes(API_KEY), "the plain key must never be persisted");

  // The renderer payload never carries the credential.
  const payloadText = JSON.stringify(ctl2.account());
  assert.ok(!payloadText.includes(TOKEN));
  console.log("auth-session.js: account state machine: ok");
}

// --- navcom-signin.js: mocked API responses ---
{
  const mod = require(path.join(root, "src", "main", "navcom-signin.js"));

  // Only the allowlisted API base is accepted.
  assert.strictEqual(mod.normalizeApiBase(API_BASE), API_BASE);
  assert.strictEqual(mod.normalizeApiBase("https://evil.example.com"), "");
  assert.strictEqual(mod.normalizeApiBase("http://sentry.wildknightsquadron.com"), "");
  assert.strictEqual(mod.normalizeApiBase(""), "");

  // The verification address must be https navcom.ai (never arbitrary).
  assert.strictEqual(mod.safeVerificationUrl("https://navcom.ai/device"), "https://navcom.ai/device");
  assert.strictEqual(mod.safeVerificationUrl("https://evil.example.com/device"), "");
  assert.strictEqual(mod.safeVerificationUrl("javascript:alert(1)"), "");
  assert.strictEqual(mod.displayUrl("https://navcom.ai/device"), "navcom.ai/device");

  // /device/start response validation.
  const start = mod.parseDeviceStart(200, {
    poll: "P".repeat(40),
    user_code: "abcd-1234",
    verification_uri: "https://navcom.ai/device",
    verification_uri_complete: "https://navcom.ai/device?code=ABCD-1234",
    expires_in: 600,
    interval: 5,
  });
  assert.strictEqual(start.userCode, "ABCD-1234");
  assert.strictEqual(start.verificationDisplay, "navcom.ai/device");
  assert.strictEqual(mod.parseDeviceStart(429, {}).error, "rate_limited");
  assert.strictEqual(mod.parseDeviceStart(500, {}).error, "transient");
  assert.strictEqual(mod.parseDeviceStart(200, { poll: "x", user_code: "zz", verification_uri: "https://navcom.ai/d" }).error, "failed");

  // /device/poll classification.
  assert.strictEqual(mod.classifyDevicePoll(200, { status: "ok", pickup: "pk1" }, 5).state, "ok");
  assert.strictEqual(mod.classifyDevicePoll(202, { status: "pending" }, 5).state, "pending");
  assert.strictEqual(mod.classifyDevicePoll(403, {}, 5).state, "denied");
  assert.strictEqual(mod.classifyDevicePoll(410, {}, 5).state, "expired");
  assert.strictEqual(mod.classifyDevicePoll(429, {}, 5).interval, 10);

  // startDeviceLogin + retry: mocked fetch, transient then ok.
  let startCalls = 0;
  const fetchOk = async (url) => {
    startCalls += 1;
    if (startCalls === 1) return { status: 503, json: async () => ({}) };
    return { status: 200, json: async () => ({ poll: "P".repeat(40), user_code: "abcd-1234", verification_uri: "https://navcom.ai/device", expires_in: 600, interval: 5 }) };
  };
  _pending.push(mod.startDeviceLoginWithRetry(API_BASE, fetchOk, { baseDelayMs: 1, maxAttempts: 3, sleep: async () => {} }).then((started) => {
    assert.strictEqual(started.userCode, "ABCD-1234");

    // The poller: pending -> ok with a pickup.
    let polls = 0;
    const fetchPoll = async () => {
      polls += 1;
      if (polls === 1) return { status: 202, json: async () => ({ status: "pending" }) };
      return { status: 200, json: async () => ({ status: "ok", pickup: "one-time-pickup" }) };
    };
    const poller = mod.createDevicePoller({ apiBase: API_BASE, poll: "P".repeat(40), interval: 1, expiresIn: 600, fetchImpl: fetchPoll, sleep: async () => {} });
    return poller.start().then((res) => {
      assert.strictEqual(res.state, "ok");
      assert.strictEqual(res.pickup, "one-time-pickup");

      // Pickup redeem: mocked /api/v1/auth/pickup returns the session token.
      let redeemCalls = 0;
      const fetchRedeem = async (url, init) => {
        redeemCalls += 1;
        const body = JSON.parse(init.body);
        assert.strictEqual(body.pickup, "one-time-pickup");
        return { status: 200, ok: true, json: async () => ({ token: TOKEN, handle: "SynthPilotA" }) };
      };
      return mod.redeemPickup(API_BASE, "one-time-pickup", { fetchImpl: fetchRedeem, baseDelayMs: 1 }).then((redeemed) => {
        assert.strictEqual(redeemed.ok, true);
        assert.strictEqual(redeemed.token, TOKEN);
        assert.strictEqual(redeemed.handle, "SynthPilotA");

        // A rejected pickup (bad token) is an error, never a throw.
        return mod.redeemPickup(API_BASE, "bad-pickup", {
          fetchImpl: async () => ({ status: 400, ok: false, json: async () => ({}) }),
          baseDelayMs: 1,
        }).then((bad) => {
          assert.strictEqual(bad.ok, false);

          // API key check: 200 confirms with the handle; 401 rejects.
          return mod.checkApiKey(API_BASE, API_KEY, {
            fetchImpl: async (url, init) => {
              assert.strictEqual(init.headers.Authorization, "Bearer " + API_KEY);
              return { status: 200, ok: true, json: async () => ({ handle: "SynthPilotB" }) };
            },
          }).then((okRes) => {
            assert.strictEqual(okRes.ok, true);
            assert.strictEqual(okRes.handle, "SynthPilotB");
            return mod.checkApiKey(API_BASE, API_KEY, {
              fetchImpl: async () => ({ status: 401, ok: false, json: async () => ({}) }),
            }).then((badKey) => {
              assert.strictEqual(badKey.ok, false);
              assert.strictEqual(badKey.error, "invalid key");

              // pickupFromDoneUrl: only the https /oauth/done path.
              assert.strictEqual(mod.pickupFromDoneUrl(API_BASE + "/oauth/done?pickup=abc"), "abc");
              assert.strictEqual(mod.pickupFromDoneUrl("http://sentry.wildknightsquadron.com/oauth/done?pickup=abc"), "", "http must be rejected");
              console.log("navcom-signin.js: mocked API responses: ok");
            });
          });
        });
      });
    });
  }).then(() => undefined).catch((err) => { throw err; }));
}

// --- settings-store.js: the account book (ciphertext only) ---
{
  const os = require("os");
  const fsx = require("fs");
  const storeMod = require(path.join(root, "src", "main", "settings-store.js"));
  const authMod = require(path.join(root, "src", "main", "auth-session.js"));
  const dir = fsx.mkdtempSync(path.join(os.tmpdir(), "hud5-store-"));
  try {
    const store = storeMod.createSettingsStore({ userDataPath: dir });
    const fakeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from("enc:" + s, "utf8").toString("base64"),
      decryptString: (buf) => { const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), "base64"); const s = b.toString("utf8"); if (!s.startsWith("enc:")) throw new Error("bad ciphertext"); return s.slice(4); },
    };
    const ctl = authMod.createAuthSession({ safeStorage: fakeStorage });
    ctl.signInApiKey(API_KEY);
    store.saveAuth(ctl.persist());
    const rawText = fsx.readFileSync(store.file, "utf8");
    assert.ok(!rawText.includes(API_KEY), "the settings file must never contain the plain key");
    assert.ok(rawText.includes("authEnc"), "the settings file must carry the ciphertext book");
    // Reload restores through the same storage.
    const store2 = storeMod.createSettingsStore({ userDataPath: dir });
    const book = store2.loadAuth();
    const ctl2 = authMod.createAuthSession({ safeStorage: fakeStorage });
    const restored = ctl2.restore(book);
    assert.strictEqual(restored.signedIn, true);
    assert.strictEqual(restored.method, "api-key");
    // clearAuth removes the book.
    store2.clearAuth();
    assert.strictEqual(storeMod.createSettingsStore({ userDataPath: dir }).loadAuth(), null);
    // A book written with method none and no authEnc is ignored.
    store2.saveAuth({ method: "none", handle: "" });
    assert.strictEqual(store2.loadAuth().authEnc, undefined);
    console.log("settings-store.js: account book storage: ok");
  } finally {
    fsx.rmSync(dir, { recursive: true, force: true });
  }
}

// --- auth-state.js: the renderer display model ---
{
  const mod = require(path.join(root, "src", "renderer", "auth-state.js"));
  assert.strictEqual(mod.normalizeAccount(null).signedIn, false);
  assert.strictEqual(mod.normalizeAccount({ signedIn: true, method: "navcom-id", handle: "SynthPilotA" }).signedIn, true);
  assert.strictEqual(mod.normalizeAccount({ signedIn: true, method: "junk" }).signedIn, false);
  assert.strictEqual(mod.normalizeAccount({ signedIn: true, method: "navcom-id", handle: "bad handle!" }).handle, "");
  assert.ok(mod.statusText({ signedIn: false }).includes("Signed out"));
  assert.ok(mod.statusText({ signedIn: true, method: "navcom-id", handle: "SynthPilotA" }).includes("SynthPilotA"));
  assert.ok(mod.statusText({ signedIn: true, method: "api-key" }).includes("SENTRY-API key"));
  // The status text never carries a credential (the payload has none).
  assert.ok(!mod.statusText({ signedIn: true, method: "api-key" }).includes(API_KEY));
  const vis = mod.methodVisibility({ signedIn: true, method: "navcom-id" });
  assert.strictEqual(vis.navcom, false, "the active method is hidden behind Sign out");
  assert.strictEqual(vis.apiKey, true);
  assert.strictEqual(vis.signOut, true);
  const visOut = mod.methodVisibility(null);
  assert.strictEqual(visOut.navcom, true);
  assert.strictEqual(visOut.apiKey, true);
  assert.strictEqual(visOut.signOut, false);
  assert.strictEqual(mod.validApiKey(API_KEY), true);
  assert.strictEqual(mod.validApiKey("short"), false);
  console.log("auth-state.js: renderer display model: ok");
}

// --- main.js: the account IPC wiring (source-level + vm slice) ---
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

  // The five account channels are handled in main.js.
  for (const ch of ["account:status", "account:signin-navcom", "account:signin-api-key", "account:cancel-signin", "account:signout"]) {
    assert.ok(mainSrc.includes(`ipcMain.handle("${ch}"`), `main.js must handle ${ch}`);
  }

  // The safeStorage import is present (the OS secure storage path).
  assert.ok(mainSrc.includes("safeStorage"), "main.js must import safeStorage");

  // The broadcast payload is the renderer-safe account only: the source
  // must never send the credential object itself.
  const broadcastStart = mainSrc.indexOf("function broadcastAccount()");
  assert.ok(broadcastStart > 0);
  const broadcastBlock = mainSrc.slice(broadcastStart, mainSrc.indexOf("}", mainSrc.indexOf("}", broadcastStart) + 1) + 1);
  assert.ok(broadcastBlock.includes("authAccountPayload()"));
  assert.ok(!broadcastBlock.includes("credential()"), "the broadcast must never carry the credential");

  // The restore path clears an unusable stored book (never keeps garbage).
  const restoreStart = mainSrc.indexOf("function restoreAccount()");
  assert.ok(restoreStart > 0);
  const restoreBlock = mainSrc.slice(restoreStart, restoreStart + 900);
  assert.ok(restoreBlock.includes("clearAuth"), "a stale stored book must be cleared");

  // The device-code sign-in broadcasts the user code + verification display
  // (never the poll token, the pickup or the session token), and clears
  // them when the flow finishes, is cancelled or fails.
  const deviceBroadcast = mainSrc.indexOf("function broadcastDeviceSignIn(info)");
  assert.ok(deviceBroadcast > 0, "main.js must broadcast the device sign-in display");
  const deviceBlock = mainSrc.slice(deviceBroadcast, mainSrc.indexOf("// Persist the current account book"));
  assert.ok(deviceBlock.includes("hud:device-signin"), "the control window gets the hud:device-signin channel");
  assert.ok(!deviceBlock.includes("poll") && !deviceBlock.includes("pickup") && !deviceBlock.includes("token"),
    "the device-signin broadcast must carry only the display values, never a secret");
  assert.ok(mainSrc.includes('broadcastDeviceSignIn({'), "the flow must send the code + address while it runs");
  assert.ok(mainSrc.includes("broadcastDeviceSignIn(null); // the code + address disappear with the flow"),
    "the code + address must be cleared when the flow ends");
  assert.ok(mainSrc.indexOf("broadcastDeviceSignIn(null)") > mainSrc.indexOf("const finish = (payload) =>"),
    "finish() must clear the device display");

  // vm slice: the HUD-5 block (from its marker to the first ipcMain.handle
  // after it) runs with stubbed deps; drive sign-in/sign-out through the
  // seams with a mocked fetch and fake safeStorage.
  const start = mainSrc.indexOf("// --- HUD-5: optional sign-in");
  const end = mainSrc.indexOf('ipcMain.handle("account:status"');
  assert.ok(start > 0 && end > start, "HUD-5 block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const authMod = require(path.join(root, "src", "main", "auth-session.js"));
  const navcomMod = require(path.join(root, "src", "main", "navcom-signin.js"));
  const fakeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from("enc:" + s, "utf8").toString("base64"),
    decryptString: (buf) => { const b = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), "base64"); const s = b.toString("utf8"); if (!s.startsWith("enc:")) throw new Error("bad ciphertext"); return s.slice(4); },
  };

  // Mocked fetch: device start -> poll -> pickup redeem.
  const fetchMock = async (url, init) => {
    const u = String(url);
    if (u.endsWith("/api/v1/auth/device/start")) {
      return { status: 200, json: async () => ({ poll: "P".repeat(40), user_code: "abcd-1234", verification_uri: "https://navcom.ai/device", verification_uri_complete: "https://navcom.ai/device?code=ABCD-1234", expires_in: 600, interval: 1 }) };
    }
    if (u.endsWith("/api/v1/auth/device/poll")) {
      return { status: 200, json: async () => ({ status: "ok", pickup: "one-time-pickup" }) };
    }
    if (u.endsWith("/api/v1/auth/pickup")) {
      return { status: 200, ok: true, json: async () => ({ token: TOKEN, handle: "SynthPilotA" }) };
    }
    if (u.endsWith("/api/v1/auth/me")) {
      return { status: 200, ok: true, json: async () => ({ handle: "SynthPilotB" }) };
    }
    throw new Error("unexpected fetch: " + u);
  };

  const controlWindow = {
    isDestroyed: () => false,
    webContents: { send: (channel, payload) => { controlSends.push([channel, payload]); } },
  };
  const controlSends = [];
  const overlayWindow = {
    isDestroyed: () => false,
    webContents: { send: () => {} },
  };
  const savedBases = [];
  const settingsStore = {
    saveAuth: (book) => { savedBases.push(book); },
    loadAuth: () => null,
    clearAuth: () => {},
  };
  const sandbox = {
    authSession: authMod,
    navcomSignin: navcomMod,
    controlWindow,
    overlayWindow,
    settingsStore,
    safeStorage: fakeStorage,
    fetch: fetchMock,
    shell: { openExternal: () => Promise.resolve() },
    broadcastAccount() { /* replaced below */ },
    console,
    Promise,
    Buffer,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.authAccountPayload = authAccountPayload; this.persistAccount = persistAccount; this.restoreAccount = restoreAccount; this.startNavcomSignIn = startNavcomSignIn; this.startApiKeySignIn = startApiKeySignIn; this.broadcastDeviceSignIn = broadcastDeviceSignIn;", sandbox);

  // restoreAccount with no stored book -> signed out.
  const initial = sandbox.restoreAccount();
  assert.strictEqual(initial.signedIn, false);

  // The NAVCOM-ID device-code flow signs in (mocked responses).
  _pending.push(sandbox.startNavcomSignIn().then((result) => {
    assert.strictEqual(result.ok, true, "device-code sign-in must succeed with mocked responses");
    assert.strictEqual(result.account.signedIn, true);
    assert.strictEqual(result.account.method, "navcom-id");
    assert.strictEqual(result.account.handle, "SynthPilotA");
    // The user code + verification display are sent while the flow runs
    // (shown in the control window) and cleared when it finishes. Only
    // the display values travel - never the poll token or the pickup.
    const deviceSends = controlSends.filter(([ch]) => ch === "hud:device-signin");
    assert.ok(deviceSends.length >= 2, "the device display must be sent while the flow runs and cleared after");
    const shown = deviceSends[deviceSends.length - 2][1];
    assert.strictEqual(shown.userCode, "ABCD-1234");
    assert.strictEqual(shown.verificationDisplay, "navcom.ai/device");
    assert.ok(!JSON.stringify(shown).includes("P".repeat(40)), "the poll token must never be sent");
    assert.ok(!JSON.stringify(shown).includes("one-time-pickup"), "the pickup must never be sent");
    const cleared = deviceSends[deviceSends.length - 1][1];
    assert.strictEqual(cleared.userCode, "");
    assert.strictEqual(cleared.verificationDisplay, "");
    // The persisted book is the ciphertext book (never the plain token).
    assert.ok(savedBases.length > 0);
    const lastBook = savedBases[savedBases.length - 1];
    assert.strictEqual(lastBook.method, "navcom-id");
    assert.ok(!JSON.stringify(lastBook).includes(TOKEN));

    // The API key path signs in with a mocked /auth/me 200.
    return sandbox.startApiKeySignIn(API_KEY);
  }).then((result) => {
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.account.method, "api-key");
    assert.strictEqual(result.account.signedIn, true);
    assert.ok(!JSON.stringify(result.account).includes(API_KEY), "the renderer payload must never carry the key");
    // A bad key format never reaches the network.
    return sandbox.startApiKeySignIn("short");
  }).then((result) => {
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, "invalid key format");
    console.log("main.js: account IPC wiring: ok");
  }).catch((err) => { throw err; }));
}

// --- no secret ever logged: source-level scan of the account code ---
{
  const files = [
    "src/main/auth-session.js",
    "src/main/navcom-signin.js",
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    // No console.log / console.error of a credential-bearing value: the
    // modules must not log at all (the main process logs status text only).
    assert.ok(!/console\.(log|error|warn|info)/.test(src), `${rel} must not log`);
  }
  // The main-process account block logs nothing either: grep the HUD-5
  // block for console calls (none are allowed; status goes to the UI).
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("// --- HUD-5: optional sign-in");
  const end = mainSrc.indexOf('ipcMain.handle("account:status"');
  const block = mainSrc.slice(start, end);
  assert.ok(!/console\.(log|error|warn|info)/.test(block), "the account block must not log");
  console.log("secret logging scan: ok");
}

// --- overlay.js: the account chip (interact mode only, read-only) ---
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  const stage = { id: "hud-stage" };
  function el(id) {
    return {
      id,
      hidden: true,
      textContent: "",
      listeners: {},
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      fire(type, event) { (this.listeners[type] || []).forEach((cb) => cb(event)); },
    };
  }
  const grid = el("hud-grid");
  const badge = el("hud-mode-badge");
  const done = el("hud-done");
  const accountEl = el("hud-account");
  let accountHandler = null;
  let modeHandler = null;
  const ui = { render: () => 0 };
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ui },
      sentryHud: {
        onTags: () => {},
        onWidgetSettings: () => {},
        onMode: (cb) => { modeHandler = cb; },
        onAccount: (cb) => { accountHandler = cb; },
        exitInteract: () => Promise.resolve({ mode: "play" }),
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
        return null;
      },
    },
    console,
  };
  sandbox.window.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // Signed out: the chip stays hidden even in interact mode.
  modeHandler("interact");
  assert.strictEqual(grid.hidden, false);
  assert.strictEqual(accountEl.hidden, true, "a signed-out account shows no chip");
  // A NAVCOM session shows the status text (never a credential).
  accountHandler({ method: "navcom-id", signedIn: true, handle: "SynthPilotA" });
  assert.strictEqual(accountEl.hidden, false);
  assert.ok(accountEl.textContent.includes("SynthPilotA"));
  // Sign out hides the chip again.
  accountHandler({ method: "none", signedIn: false, handle: "" });
  assert.strictEqual(accountEl.hidden, true);
  // Play mode never shows the chip even when signed in.
  accountHandler({ method: "api-key", signedIn: true, handle: "" });
  modeHandler("play");
  assert.strictEqual(accountEl.hidden, true, "the chip is interact-mode only");
  console.log("overlay.js: account chip: ok");
}

// --- settings.js: the control-window account section ---
{
  const settingsSrc = fs.readFileSync(path.join(root, "src", "renderer", "settings.js"), "utf8");
  function el(id) {
    return {
      id,
      hidden: false,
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
  const errorEl = el("account-error");
  const modeBtn = el("mode-toggle");
  let accountBridge = null;
  let accountCb = null;
  let deviceCb = null;
  const calls = [];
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
        signInNavcom: () => { calls.push("navcom"); return Promise.resolve({ ok: true, account: { method: "navcom-id", signedIn: true, handle: "SynthPilotA" } }); },
        signInApiKey: (key) => { calls.push("api-key:" + key); return Promise.resolve({ ok: true, account: { method: "api-key", signedIn: true, handle: "" } }); },
        signOut: () => { calls.push("signout"); return Promise.resolve({ ok: true, account: { method: "none", signedIn: false, handle: "" } }); },
        cancelSignIn: () => { calls.push("cancel"); return Promise.resolve({ ok: true }); },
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
        if (id === "account-error") return errorEl;
        if (id === "mode-toggle") return modeBtn;
        if (id === "reader-notice") return el("reader-notice");
        if (id === "reader-status") return el("reader-status");
        return null;
      },
      addEventListener: () => {},
    },
    Promise,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(settingsSrc, sandbox);

  // The initial status arrives through the bridge.
  const accountChain = Promise.resolve().then(() => Promise.resolve()).then(() => {
    assert.ok(statusEl.textContent.includes("Signed out"));
    // Sign in with NAVCOM-ID: the button routes through the bridge and the
    // status repaints from the resolved account.
    navcomBtn.fire("click");
    // While the flow runs the main process sends the user code and the
    // verification display address; the control window shows them.
    assert.ok(typeof deviceCb === "function", "the account bridge must expose onDeviceSignIn");
    deviceCb({ userCode: "ABCD-1234", verificationDisplay: "navcom.ai/device" });
    assert.strictEqual(deviceRow.hidden, false, "the Code row shows while sign-in runs");
    assert.strictEqual(deviceCode.textContent, "ABCD-1234", "the user code shows during sign-in");
    assert.strictEqual(deviceUrlRow.hidden, false, "the verification address row shows while sign-in runs");
    assert.strictEqual(deviceUrlText.textContent, "navcom.ai/device", "the verification address shows during sign-in");
    return Promise.resolve().then(() => Promise.resolve()).then(() => Promise.resolve()).then(() => {
      assert.deepStrictEqual(calls, ["navcom"]);
      assert.ok(statusEl.textContent.includes("SynthPilotA"));
      assert.strictEqual(signOutBtn.hidden, false, "Sign out appears when signed in");
      assert.strictEqual(navcomBtn.hidden, true, "the active method is hidden");
      // The code and address are hidden when sign-in finishes.
      assert.strictEqual(deviceRow.hidden, true, "the Code row hides after sign-in");
      assert.strictEqual(deviceUrlRow.hidden, true, "the verification address hides after sign-in");
      assert.strictEqual(deviceCode.textContent, "");
      assert.strictEqual(deviceUrlText.textContent, "");
      // A late device-signin payload after the flow ended never shows.
      deviceCb({ userCode: "EFGH-5678", verificationDisplay: "navcom.ai/device" });
      assert.strictEqual(deviceRow.hidden, true, "a post-flow payload must not show the code");
      // The API key path: a valid key is checked once and cleared after.
      apiKeyInput.value = API_KEY;
      apiKeyBtn.fire("click");
      return Promise.resolve().then(() => Promise.resolve()).then(() => Promise.resolve()).then(() => {
        assert.strictEqual(calls[1], "api-key:" + API_KEY);
        assert.strictEqual(apiKeyInput.value, "", "the key input is cleared after the attempt");
        // Sign out clears the session.
        signOutBtn.fire("click");
        return Promise.resolve().then(() => Promise.resolve()).then(() => {
          assert.ok(calls.includes("signout"));
          assert.ok(statusEl.textContent.includes("Signed out"));
          assert.strictEqual(signOutBtn.hidden, true);
          console.log("settings.js: account section: ok");
        });
      });
    });
  });
  _pending.push(accountChain);
}
Promise.all(_pending).then(() => console.log("# done test_hud5_signin.js")).catch((err) => { console.error(err); process.exit(1); });
