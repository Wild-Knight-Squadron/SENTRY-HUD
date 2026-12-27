// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD issue #51 (part 1 of the #46 record cache): the shared 1-hour
 * SENTRY-API record cache module, atomic persistence, per-account
 * separation and the clear-on-auth wiring.
 *
 * Synthetic fixtures only (SynthPilotA/SynthPilotB handles, synthetic
 * credentials, mocked fetch, no network). Covers:
 * - record-cache.js: TTL expiry with an injected clock, the LRU bound,
 *   atomic write + reload across a simulated restart, corrupt/missing
 *   file ignored, errors never persisted, the credential never in a key,
 *   partition or file,
 * - intel-client.js: the in-memory key carries the account scope, so one
 *   account is never served another account's private intel, and a
 *   signed-out caller makes no request and reads no private data,
 * - main.js: the cache is created lazily under userData and loaded, the
 *   partition comes from the account payload (never the credential),
 *   sign-out clears the signed-in account's entries (public records stay),
 *   sign-in / API-key change drop the previous partition, and the client
 *   reset must not wipe the shared cache.
 *
 * The client WIRING of the five API clients to the shared cache is part 2
 * (issue #46 part 2) and is deliberately NOT tested here.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const rc = require(path.join(root, "src", "main", "record-cache.js"));

const _pending = [];

// Synthetic fixture credentials, never real. The API-key shape needs
// 16-128 [A-Za-z0-9_.-] chars (auth-session.js API_KEY_RE); the fixtures
// are long, clearly fictional and carry no secret.
const CRED_A = "shk_synthetic_fixture_alpha_0001";
const CRED_B = "shk_synthetic_fixture_beta_0002";

// --- record-cache.js: constants and partitions -----------------------------
{
  assert.strictEqual(rc.RECORD_TTL_MS, 60 * 60 * 1000, "successful records: one hour");
  assert.strictEqual(rc.MISS_TTL_404_MS, 10 * 60 * 1000, "404 keeps the short negative TTL");
  assert.strictEqual(rc.MISS_TTL_ERROR_MS, 60 * 1000, "errors stay at most 60 s");
  assert.strictEqual(rc.CACHE_FILE_NAME, "***");
  assert.strictEqual(rc.PUBLIC_PARTITION, "public");

  // partitionForAccount: stable per account, null when signed out, and the
  // credential NEVER rides in the partition (the payload has no credential
  // to leak, but pin it anyway).
  const partA = rc.partitionForAccount({ signedIn: true, method: "navcom-id", handle: "SynthPilotA" });
  const partA2 = rc.partitionForAccount({ signedIn: true, method: "navcom-id", handle: "synthpilota" });
  const partB = rc.partitionForAccount({ signedIn: true, method: "api-key", handle: "SynthPilotB" });
  assert.strictEqual(partA, partA2, "the partition is case-stable for the same account");
  assert.notStrictEqual(partA, partB, "a different account gets a different partition");
  assert.strictEqual(rc.partitionForAccount({ signedIn: false, method: "none", handle: "" }), null);
  assert.strictEqual(rc.partitionForAccount(null), null);
  for (const p of [partA, partB]) {
    assert.ok(p.indexOf(CRED_A) === -1 && p.indexOf(CRED_B) === -1, "the credential must never be in a partition");
  }
  assert.ok(rc.isPrivatePartition(partA));
  assert.ok(!rc.isPrivatePartition(rc.PUBLIC_PARTITION));

  // cacheKey carries the partition; the id never carries a credential.
  const key = rc.cacheKey(partA, "intel", "citizen/synthpilota");
  assert.ok(key.indexOf("account:") === 0);
  assert.ok(key.indexOf(CRED_A) === -1);

  console.log("record-cache.js: partitions and constants: ok");
}

// --- record-cache.js: TTL behaviour with an injected clock ------------------
{
  let t = 1000000;
  const cache = rc.createRecordCache({ now: () => t, persistPath: "" });
  const key = rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilota");
  const value = { state: "ready", record: { handle: "synthpilota" } };

  cache.set(key, { state: "ready", partition: rc.PUBLIC_PARTITION, value }, rc.RECORD_TTL_MS);
  assert.deepStrictEqual(cache.get(key), value, "a record is served within the hour");

  t += rc.RECORD_TTL_MS - 1;
  assert.deepStrictEqual(cache.get(key), value, "still a hit one millisecond before the hour");
  t += 2; // now past the hour
  assert.strictEqual(cache.get(key), null, "a miss after the hour");

  // The negative 404 TTL and the error TTL are separate and short.
  const nfKey = rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilott");
  cache.set(nfKey, { state: "not_found", partition: rc.PUBLIC_PARTITION, value: { state: "not_found" } }, rc.MISS_TTL_404_MS);
  t += rc.MISS_TTL_404_MS - 1;
  assert.ok(cache.get(nfKey), "the 404 answer is served within its short TTL");
  t += 2;
  assert.strictEqual(cache.get(nfKey), null, "the 404 answer expires with its short TTL");

  const errKey = rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilotp");
  cache.set(errKey, { state: "error", partition: rc.PUBLIC_PARTITION, value: { state: "error" } }, rc.MISS_TTL_ERROR_MS);
  t += rc.MISS_TTL_ERROR_MS - 1;
  assert.ok(cache.get(errKey), "the error miss is served within 60 s");
  t += 2;
  assert.strictEqual(cache.get(errKey), null, "the error miss never lives past 60 s");
  console.log("record-cache.js: TTL hit/miss boundaries: ok");
}

// --- record-cache.js: LRU bound ---------------------------------------------
{
  let t = 1000000;
  const cache = rc.createRecordCache({ now: () => t, persistPath: "", maxEntries: 3 });
  for (let i = 0; i < 6; i += 1) {
    cache.set(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "h" + i), { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready", i } }, rc.RECORD_TTL_MS);
  }
  assert.ok(cache.size <= 3, "the cache never grows past its bound");
  assert.strictEqual(cache.get(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "h0")), null, "the oldest entry is pruned");
  assert.ok(cache.get(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "h5")), "the newest entry survives");
  // A read keeps the entry alive (LRU touch).
  const small = rc.createRecordCache({ now: () => t, persistPath: "", maxEntries: 2 });
  small.set(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "a"), { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready" } }, rc.RECORD_TTL_MS);
  small.set(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "b"), { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready" } }, rc.RECORD_TTL_MS);
  small.get(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "a")); // touch a
  small.set(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "c"), { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready" } }, rc.RECORD_TTL_MS);
  assert.ok(small.get(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "a")), "a recently read entry survives eviction");
  assert.strictEqual(small.get(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "b")), null, "the least recently used entry is evicted");
  console.log("record-cache.js: LRU bound: ok");
}

// --- record-cache.js: disk persistence (fake fs) ----------------------------
{
  // A tiny in-memory filesystem stand-in: writeFileSync/renameSync/readFileSync.
  function fakeFs() {
    const files = new Map();
    const writes = [];
    return {
      files,
      writes,
      writeFileSync(p, text) { files.set(String(p), String(text)); writes.push(String(p)); },
      renameSync(from, to) {
        if (!files.has(String(from))) throw new Error("ENOENT " + from);
        files.set(String(to), files.get(String(from)));
        files.delete(String(from));
      },
      readFileSync(p) {
        const k = String(p);
        if (!files.has(k)) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
        return files.get(k);
      },
    };
  }

  let t = 5000000;
  const ffs = fakeFs();
  const p = "/userData/sentry-api-record-cache.json";
  const cache = rc.createRecordCache({ now: () => t, fs: ffs, persistPath: p });
  const pubKey = rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilota");
  const accKey = rc.cacheKey(rc.partitionForAccount({ signedIn: true, method: "navcom-id", handle: "SynthPilotA" }), "intel", "citizen/synthpilota");

  cache.set(pubKey, { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready", record: { handle: "synthpilota" } } }, rc.RECORD_TTL_MS);
  cache.set(accKey, { state: "ok", partition: "account:synthpilota+navcom-id", value: { state: "ok", intel: { privateTags: ["a"] } } }, rc.RECORD_TTL_MS);
  // An error entry must NEVER be persisted.
  cache.set(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilote"), { state: "error", partition: rc.PUBLIC_PARTITION, value: { state: "error" } }, rc.MISS_TTL_ERROR_MS);

  cache.save();
  assert.ok(ffs.files.has(p), "the cache file is written");
  const text = ffs.files.get(p);
  assert.ok(!text.includes(CRED_A) && !text.includes(CRED_B), "the cache file never contains a credential");
  const parsed = JSON.parse(text);
  assert.ok(Array.isArray(parsed.entries));
  const states = parsed.entries.map((r) => r.entry.state);
  assert.ok(!states.includes("error"), "error entries are never persisted");
  assert.ok(states.includes("ready") && states.includes("ok"), "public and per-account intel records are persisted");

  // Simulated restart within the hour: a NEW cache instance loads the file.
  const cache2 = rc.createRecordCache({ now: () => t + 60 * 1000, fs: ffs, persistPath: p });
  const loaded = cache2.load();
  assert.ok(loaded >= 2, "records survive the restart");
  assert.deepStrictEqual(cache2.get(pubKey), { state: "ready", record: { handle: "synthpilota" } }, "the public record is served after the restart");
  assert.ok(cache2.get(accKey), "the account-partitioned intel record is served after the restart");

  // After the hour the loaded record is gone.
  const cache3 = rc.createRecordCache({ now: () => t + 60 * 60 * 1000 + 1000, fs: ffs, persistPath: p });
  assert.strictEqual(cache3.load(), 0, "expired entries are dropped on load");
  assert.strictEqual(cache3.get(pubKey), null);

  // A corrupt file starts empty and never throws.
  ffs.writeFileSync(p, "{not json at all");
  const cache4 = rc.createRecordCache({ now: () => t, fs: ffs, persistPath: p });
  assert.strictEqual(cache4.load(), 0, "a corrupt file loads empty");
  // A missing file also loads empty.
  const cache5 = rc.createRecordCache({ now: () => t, fs: fakeFs(), persistPath: p });
  assert.strictEqual(cache5.load(), 0, "a missing file loads empty");

  // Atomic write: the save goes through a temp file + rename, never a direct
  // write to the final path.
  const ffs2 = fakeFs();
  const cache6 = rc.createRecordCache({ now: () => t, fs: ffs2, persistPath: p });
  cache6.set(pubKey, { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready" } }, rc.RECORD_TTL_MS);
  cache6.save();
  assert.ok(ffs2.writes.every((w) => w.endsWith(".tmp")), "the write goes to a temp file");
  assert.ok(ffs2.files.has(p), "the temp file is renamed onto the final path");

  // clearAll drops every entry (memory + the next save reflects it).
  const cache7 = rc.createRecordCache({ now: () => t, fs: ffs2, persistPath: p });
  cache7.set(pubKey, { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready" } }, rc.RECORD_TTL_MS);
  assert.ok(cache7.clearAll() >= 1, "clearAll reports the dropped count");
  assert.strictEqual(cache7.size, 0, "clearAll empties the cache");
  cache7.save();
  assert.strictEqual(JSON.parse(ffs2.files.get(p)).entries.length, 0, "the saved file is empty after clearAll");

  // clearAccount drops one account's private entries only.
  const cache8 = rc.createRecordCache({ now: () => t, fs: ffs2, persistPath: p });
  const partA = rc.partitionForAccount({ signedIn: true, method: "navcom-id", handle: "SynthPilotA" });
  const partB = rc.partitionForAccount({ signedIn: true, method: "api-key", handle: "SynthPilotB" });
  cache8.set(rc.cacheKey(partA, "intel", "citizen/synthpilota"), { state: "ok", partition: partA, value: { state: "ok" } }, rc.RECORD_TTL_MS);
  cache8.set(rc.cacheKey(partB, "intel", "citizen/synthpilota"), { state: "ok", partition: partB, value: { state: "ok" } }, rc.RECORD_TTL_MS);
  cache8.set(pubKey, { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready" } }, rc.RECORD_TTL_MS);
  assert.strictEqual(cache8.clearAccount(partA), 1, "clearAccount drops the account's entries");
  assert.ok(cache8.get(rc.cacheKey(partB, "intel", "citizen/synthpilota")), "the other account's entries survive");
  assert.ok(cache8.get(pubKey), "public records survive a clearAccount");

  console.log("record-cache.js: persistence, corruption, atomic write, clear: ok");
}

// --- intel-client.js: account-scoped cache keys ------------------------------
{
  const mod = require(path.join(root, "src", "main", "intel-client.js"));
  let t = 2000000;
  const calls = [];
  const fetchMock = (url) => {
    calls.push(String(url));
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: () => Promise.resolve({
        own: { tags: ["own-one"] },
        summary: { effective_reputation: { score: 5 }, note_count: 1 },
      }),
    });
  };
  let partition = rc.partitionForAccount({ signedIn: true, method: "navcom-id", handle: "SynthPilotA" });
  const c = mod.createIntelClient({
    fetch: fetchMock, version: "9.9.9", base: "https://sentry.example.invalid",
    accountPartition: () => partition,
    now: () => t, sleep: (ms) => { t += ms; return Promise.resolve(); }, rand: () => 0.5,
  });

  _pending.push(c.target("citizen", "synthpilota", CRED_A).then((res) => {
    assert.strictEqual(res.state, "ok");
    assert.strictEqual(calls.length, 1, "the first lookup fetches");
    // The key in the client's own map carries the account partition.
    const keys = Array.from(c._cache.keys());
    assert.strictEqual(keys.length, 1);
    assert.ok(keys[0].indexOf("account:synthpilota+navcom-id:intel:") === 0, "the cache key carries the account partition: " + keys[0]);
    assert.ok(keys[0].indexOf(CRED_A) === -1, "the cache key never carries the credential");
    // Same account: served from the cache.
    return c.target("citizen", "synthpilota", CRED_A);
  }).then(() => {
    assert.strictEqual(calls.length, 1, "the same account is served from the cache");
    // A different account: a different partition, a fresh fetch - account A's
    // private intel is NEVER served to account B.
    partition = rc.partitionForAccount({ signedIn: true, method: "navcom-id", handle: "SynthPilotB" });
    return c.target("citizen", "synthpilota", CRED_B);
  }).then((res) => {
    assert.strictEqual(calls.length, 2, "a different account never sees the previous account's cached intel");
    assert.strictEqual(res.state, "ok");
    // Sign-out: the partition is null, zero requests, no private read.
    partition = null;
    const before = calls.length;
    return c.target("citizen", "synthpilota", "").then((res) => {
      assert.strictEqual(res.state, "no-credential");
      assert.strictEqual(calls.length, before, "a signed-out caller makes no request and reads no private data");
      console.log("intel-client.js: account-scoped keys + sign-out: ok");
    });
  }));
}

// --- main.js: the cache singleton, partition and clear-on-auth wiring --------
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

  // The module is loaded and the cache is created lazily under userData.
  assert.ok(mainSrc.includes('require("./record-cache")'), "main.js must load the shared record cache");
  assert.ok(mainSrc.includes('app.getPath("userData")'), "the cache path lives under userData");
  assert.ok(mainSrc.includes("CACHE_FILE_NAME"), "the cache file name comes from the module");
  assert.ok(mainSrc.includes("recordCacheInstance.load()"), "the cache is loaded on start");
  assert.ok(mainSrc.includes("function recordCache()"), "the cache singleton is lazy");

  // The partition comes from the account payload, never the credential.
  assert.ok(mainSrc.includes("function intelAccountPartition()"), "main.js must expose the account partition");
  assert.ok(mainSrc.includes("partitionForAccount"), "the partition comes from the account payload");
  // Negative pin scoped to CODE lines only (comments may discuss the rule):
  // no credential identifier is ever READ in the partition block.
  const partBlock = mainSrc.slice(mainSrc.indexOf("function intelAccountPartition()"), mainSrc.indexOf("function onAuthChanged("));
  const partCode = partBlock.split("\n")
    .filter((line) => !line.trimStart().startsWith("*"))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
  assert.ok(!/credential/.test(partCode), "the partition block must never touch the credential");
  assert.ok(/authAccountPayload\(\)/.test(partCode), "the partition comes from the account payload");
  assert.ok(!/token/.test(partCode), "the partition block never reads the token");

  // onAuthChanged clears the previous partition through the cache.
  assert.ok(mainSrc.includes("function onAuthChanged("), "main.js must handle auth changes");
  const authBlock = mainSrc.slice(mainSrc.indexOf("function onAuthChanged("), mainSrc.indexOf("// HUD-3: load the persisted contacts widget settings"));
  assert.ok(authBlock.includes("clearAccount"), "auth changes clear the signed-in account's entries");
  assert.ok(authBlock.includes("isPrivatePartition"), "only private partitions are cleared");

  // Sign-out clears the signed-in partition; sign-in and API-key change drop
  // the PREVIOUS partition (captured before the state mutates).
  const signoutIdx = mainSrc.indexOf('ipcMain.handle("account:signout"');
  const signoutBlock = mainSrc.slice(signoutIdx, mainSrc.indexOf("});", signoutIdx));
  assert.ok(signoutBlock.includes("intelAccountPartition()"), "sign-out captures the previous partition");
  assert.ok(signoutBlock.includes("onAuthChanged(prevPartition)"), "sign-out clears the signed-in entries");
  const navcomIdx = mainSrc.indexOf("function startNavcomSignIn()");
  const navcomBlock = mainSrc.slice(navcomIdx, mainSrc.indexOf("function startApiKeySignIn("));
  assert.ok(navcomBlock.includes("const prevPartition = typeof intelAccountPartition"), "sign-in captures the previous partition before mutating");
  assert.ok(navcomBlock.includes("onAuthChanged(prevPartition)"), "sign-in drops the previous partition");
  const apiKeyIdx = mainSrc.indexOf("function startApiKeySignIn(");
  const apiKeyBlock = mainSrc.slice(apiKeyIdx, mainSrc.indexOf('ipcMain.handle("account:status"'));
  assert.ok(apiKeyBlock.includes("const prevPartition = typeof intelAccountPartition"), "the key path captures the previous partition");
  assert.ok(apiKeyBlock.includes("onAuthChanged(prevPartition)"), "an API-key change drops the previous partition");

  // A reader reset must not wipe the shared record cache.
  const resetBlock = mainSrc.slice(mainSrc.indexOf("function unloadReader()"), mainSrc.indexOf("function stopIrisReaderInstance()"));
  assert.ok(!resetBlock.includes("recordCacheInstance"), "unloadReader must not touch the shared record cache");
  console.log("main.js: record-cache wiring gates: ok");
}

// --- main.js: behaviour through the real test seams --------------------------
// The tray test loads main.js with a stubbed electron; the same stubs let
// this test drive the real recordCache()/onAuthChanged()/sign-out path with
// a fake filesystem, proving the clear-on-auth wiring works end to end.
{
  const Module = require("module");
  const fakeApp = {
    requestSingleInstanceLock: () => true,
    whenReady: () => ({ then: () => ({ catch() {} }) }),
    on: () => {},
    quit() {},
    getVersion: () => "0.1.6-test",
    getPath: () => "/userData-issue51",
    getName: () => "sentry-hud",
    isPackaged: false,
    commandLine: { appendSwitch() {} },
  };
  class FakeWindow {
    constructor() { this.destroyed = false; this.webContents = { send: () => {}, on: () => {} }; }
    isDestroyed() { return this.destroyed; }
    on() {}
    once() {}
    loadFile() { return Promise.resolve(); }
    show() {}
    hide() {}
    focus() {}
    close() { this.destroyed = true; }
    destroy() { this.destroyed = true; }
    setMenuBarVisibility() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    getBounds() { return { x: 0, y: 0, width: 0, height: 0 }; }
  }
  FakeWindow.getAllWindows = () => [];
  const fakeElectron = {
    app: fakeApp,
    BrowserWindow: FakeWindow,
    screen: { getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }), getAllDisplays: () => [], on() {} },
    desktopCapturer: { getSources: async () => [] },
    ipcMain: { handle() {}, on() {} },
    globalShortcut: { register: () => true, unregisterAll() {} },
    safeStorage: { isEncryptionAvailable: () => false },
    shell: { openExternal: async () => {} },
    Tray: undefined,
    Menu: { buildFromTemplate: (tpl) => ({ template: tpl }) },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    session: { defaultSession: { on() {}, webRequest: { onBeforeRequest: () => {}, onHeadersReceived: () => {} } } },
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
  const seams = exported._test;
  assert.ok(seams && seams.recordCache && seams.setRecordCacheForTests, "main.js must expose the record-cache seams");

  // A fake filesystem for the real cache instance.
  const files = new Map();
  const fakeFs = {
    writeFileSync(p, text) { files.set(String(p), String(text)); },
    renameSync(from, to) { files.set(String(to), files.get(String(from))); files.delete(String(from)); },
    readFileSync(p) {
      const k = String(p);
      if (!files.has(k)) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
      return files.get(k);
    },
  };
  const persistPath = "/userData-issue51/sentry-api-record-cache.json";
  const cache = seams.recordCacheModule.createRecordCache({ fs: fakeFs, persistPath });
  const prev = seams.setRecordCacheForTests(cache);
  if (prev) { try { prev.flushSave(); } catch { /* ignore */ } }

  // Sign in as account B (through the real auth session; signInApiKey keeps
  // the key as the in-memory "token" and accepts no handle, so setHandle
  // supplies the display handle), seed a private entry under B's partition
  // and a public entry, then sign out and check that B's private entry is
  // gone while the public one survives.
  const authMod = require(path.join(root, "src", "main", "auth-session.js"));
  const ctl = authMod.createAuthSession({ safeStorage: null });
  const signIn = ctl.signInApiKey(CRED_B);
  assert.strictEqual(signIn.ok, true, "the fixture key has the API-key shape");
  ctl.setHandle("SynthPilotB");
  seams.setAuthSession(ctl);
  const partB = seams.intelAccountPartition();
  assert.ok(partB && partB.indexOf("account:synthpilotb+api-key") === 0, "the signed-in partition is derived from the account: " + partB);
  assert.ok(partB.indexOf(CRED_B) === -1, "the partition never carries the credential");

  cache.set(rc.cacheKey(partB, "intel", "citizen/synthpilota"), { state: "ok", partition: partB, value: { state: "ok", intel: { privateTags: ["x"] } } }, rc.RECORD_TTL_MS);
  cache.set(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilota"), { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready" } }, rc.RECORD_TTL_MS);
  cache.save();

  // The real sign-out handler path: onAuthChanged with the captured
  // partition drops A's private entries and keeps the public record.
  const prevPartition = seams.intelAccountPartition();
  ctl.signOut();
  seams.onAuthChanged(prevPartition);
  assert.strictEqual(cache.get(rc.cacheKey(partB, "intel", "citizen/synthpilota")), null, "sign-out clears the signed-in account's private entries");
  assert.ok(cache.get(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilota")), "public records survive the sign-out");
  assert.strictEqual(seams.intelAccountPartition(), null, "after sign-out there is no partition");

  // The persisted file carries no credential after all of this.
  cache.save();
  const text = files.get(persistPath) || "";
  assert.ok(!text.includes(CRED_A) && !text.includes(CRED_B), "the cache file never contains a credential");
  assert.ok(!text.includes("Bearer"), "the cache file never contains an Authorization value");

  seams.setRecordCacheForTests(prev);
  console.log("main.js: clear-on-auth behaviour through the seams: ok");
}

Promise.all(_pending).then(() => {
  console.log("# done " + path.basename(__filename));
}, (err) => {
  console.error(err);
  process.exit(1);
});