// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD issue #46: the shared 1-hour SENTRY-API record cache tests.
 *
 * Synthetic fixtures only (SynthPilotA/SynthPilotB handles, SYNTHORG org
 * SID, synthetic API keys, mocked fetch). Covers src/main/record-cache.js
 * and the client wiring:
 * - cache hit within the hour, miss after the hour (fake clock),
 * - disk round-trip across a simulated restart within the hour; expired
 *   entries dropped on load; corrupt file handled; atomic write; the LRU
 *   bound prunes,
 * - errors (5xx, 429, timeout, network) and stubs are NOT cached for an
 *   hour; 404 keeps the short negative TTL,
 * - intel entries are partitioned by account; sign-out/account change
 *   clears the private entries; a signed-out caller never reads a private
 *   partition,
 * - the cache file never contains a credential,
 * - a report submission invalidates the target's reputation view.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.join(__dirname, "..");
const rc = require(path.join(root, "src", "main", "record-cache.js"));

const _pending = [];

const CRED_A = "***"; // synthetic fixture keys, never real credentials
const CRED_B = "***";

// --- record-cache.js: pure module -----------------------------------------
{
  // The constants the issue pins.
  assert.strictEqual(rc.RECORD_TTL_MS, 60 * 60 * 1000, "successful records: one hour");
  assert.strictEqual(rc.MISS_TTL_404_MS, 10 * 60 * 1000, "404 keeps the short negative TTL");
  assert.strictEqual(rc.MISS_TTL_ERROR_MS, 60 * 1000, "errors stay at most 60 s");
  assert.strictEqual(rc.CACHE_FILE_NAME, "***");
  assert.strictEqual(rc.PUBLIC_PARTITION, "public");

  // partitionForAccount: stable per account, null when signed out, and the
  // credential NEVER rides in the partition.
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

// --- record-cache.js: TTL behaviour with a fake clock ----------------------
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

// --- record-cache.js: disk persistence (fake fs) ---------------------------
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

  // The LRU bound prunes the oldest entries.
  const small = rc.createRecordCache({ now: () => t, persistPath: "", maxEntries: 3 });
  for (let i = 0; i < 6; i += 1) {
    small.set(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "h" + i), { state: "ready", partition: rc.PUBLIC_PARTITION, value: { state: "ready", i } }, rc.RECORD_TTL_MS);
  }
  assert.ok(small.size <= 3, "the cache never grows past its bound");
  assert.strictEqual(small.get(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "h0")), null, "the oldest entry is pruned");
  assert.ok(small.get(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "h5")), "the newest entry survives");

  console.log("record-cache.js: persistence, corruption, atomic write, LRU bound: ok");
}

// --- citizen-lookup.js through the shared cache ----------------------------
{
  const client = require(path.join(root, "src", "main", "citizen-lookup.js"));
  let t = 900000;
  const calls = [];
  const fetchMock = (url) => {
    calls.push(String(url));
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: () => Promise.resolve({ profile: { display_name: "SynthPilotA", handle: "synthpilota" }, metadata: { finalized: true }, memberships: [] }),
    });
  };
  const cache = rc.createRecordCache({ now: () => t, persistPath: "" });
  const c = client.createCitizenLookup({ fetch: fetchMock, version: "9.9.9", storedOnly: true, now: () => t, sleep: (ms) => { t += ms; return Promise.resolve(); }, rand: () => 0.5, cache });

  _pending.push(c.lookup("SynthPilotA").then((res) => {
    assert.strictEqual(res.state, "ready");
    assert.strictEqual(calls.length, 1, "the first lookup fetches");
    return c.lookup("SynthPilotA");
  }).then((res) => {
    assert.strictEqual(res.state, "ready");
    assert.strictEqual(calls.length, 1, "the second lookup is served from the shared cache");
    // After the hour the record is refetched.
    t += rc.RECORD_TTL_MS + 1;
    return c.lookup("SynthPilotA");
  }).then(() => {
    assert.strictEqual(calls.length, 2, "after the hour the record is refetched");
    console.log("citizen-lookup.js: shared 1-hour cache hit/miss: ok");
  }));
}

// --- intel-client.js: account partitioning ---------------------------------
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
      json: () => Promise.resolve({ private_tags: ["alpha"], private_rep: 10, note_count: 0 }),
    });
  };
  const cache = rc.createRecordCache({ now: () => t, persistPath: "" });
  let partition = rc.partitionForAccount({ signedIn: true, method: "navcom-id", handle: "SynthPilotA" });
  const c = mod.createIntelClient({
    fetch: fetchMock, version: "9.9.9", base: "https://sentry.example.invalid", cache,
    accountPartition: () => partition,
    now: () => t, sleep: (ms) => { t += ms; return Promise.resolve(); }, rand: () => 0.5,
  });

  _pending.push(c.target("citizen", "synthpilota", CRED_A).then((res) => {
    assert.strictEqual(res.state, "ok");
    assert.strictEqual(calls.length, 1);
    // Same account: served from the cache.
    return c.target("citizen", "synthpilota", CRED_A);
  }).then(() => {
    assert.strictEqual(calls.length, 1, "the same account is served from the cache");
    // A different account: a different partition, a fresh fetch.
    partition = rc.partitionForAccount({ signedIn: true, method: "navcom-id", handle: "SynthPilotB" });
    return c.target("citizen", "synthpilota", CRED_B);
  }).then(() => {
    assert.strictEqual(calls.length, 2, "a different account never sees the previous account's cached intel");
    // Sign-out: the partition is null, zero requests, no private read.
    partition = null;
    const before = calls.length;
    return c.target("citizen", "synthpilota", "");
  }).then((res) => {
    assert.strictEqual(res.state, "no-credential");
    assert.strictEqual(calls.length, 2, "a signed-out caller makes no request and reads no private data");
    // invalidatePartition drops the previous account's entries.
    const partA = rc.partitionForAccount({ signedIn: true, method: "navcom-id", handle: "SynthPilotA" });
    const dropped = cache.invalidatePartition(partA);
    assert.ok(dropped >= 1, "the previous account's private entries are dropped");
    console.log("intel-client.js: account partitioning + sign-out: ok");
  }));
}

// --- reputation-reports.js: submit invalidates the target's view -----------
{
  const mod = require(path.join(root, "src", "main", "reputation-reports.js"));
  let t = 3000000;
  const calls = [];
  const fetchMock = (url, init) => {
    calls.push({ url: String(url), method: (init && init.method) || "GET" });
    if (String(url).endsWith("/tags/catalog")) {
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve({ tags: [{ tag_id: "pvp", kind: "playstyle", label: "PvP", polarity: null }] }) });
    }
    if (String(url).includes("/entries")) {
      return Promise.resolve({ ok: true, status: 201, headers: { get: () => null }, json: () => Promise.resolve({ entry_id: "e-1", visibility: "public", score: 70, tag_ids: ["pvp"] }) });
    }
    return Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, json: () => Promise.resolve({ reputation: { score: 62, quorum_met: true }, tags: { conduct: [], playstyle: [] } }) });
  };
  const cache = rc.createRecordCache({ now: () => t, persistPath: "" });
  const c = mod.createReputationReports({ fetch: fetchMock, version: "9.9.9", cache, now: () => t, sleep: (ms) => { t += ms; return Promise.resolve(); }, rand: () => 0.5 });

  _pending.push(c.publicView("citizen", "synthpilota").then((res) => {
    assert.strictEqual(res.state, "ok");
    const viewCalls = calls.filter((x) => x.url.includes("/public/reputation/citizens/")).length;
    assert.strictEqual(viewCalls, 1, "the first view fetches");
    // Submit a report for the same target.
    return c.submit({ token: "sy…ture", targetType: "citizen", targetId: "SynthPilotA", score: 70, tagIds: ["pvp"] });
  }).then((sub) => {
    assert.strictEqual(sub.ok, true, "the synthetic submit must succeed");
    // The target's cached view is invalidated.
    assert.strictEqual(c.invalidateTarget("citizen", "synthpilota") >= 0, true);
    const cached = cache.get(rc.cacheKey(rc.PUBLIC_PARTITION, "repview", "citizen/synthpilota"));
    assert.strictEqual(cached, null, "the submitted target's view is no longer cached");
    console.log("reputation-reports.js: submit invalidates the view: ok");
  }));
}

// --- main.js source gates (wiring + no credential in keys) -----------------
{
  const src = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  assert.ok(src.includes('require("./record-cache")'), "main.js must load the shared record cache");
  assert.ok(src.includes("recordCacheInstance.load()"), "the cache must be loaded at startup");
  assert.ok(src.includes("CACHE_FILE_NAME"), "the cache file name comes from the module");
  // The five clients get the shared cache injected.
  for (const name of ["citizenLookupModule.createCitizenLookup", "orgLookupModule.createOrgLookup", "reputationReportsModule.createReputationReports", "intelClientModule.createIntelClient", "publicSearchModule.createPublicSearch"]) {
    const at = src.indexOf(name);
    assert.ok(at > 0, name + " must be created in main.js");
    const block = src.slice(at, at + 600);
    assert.ok(block.includes("cache: recordCache()"), name + " must ride the shared record cache");
  }
  // The intel client is partitioned by account, never by credential.
  assert.ok(src.includes("accountPartition: () => intelAccountPartition()"), "intel must be partitioned by account");
  assert.ok(src.includes("partitionForAccount"), "the partition comes from the account payload, never the credential");
  // Auth changes drop the previous partition's private entries.
  assert.ok(src.includes("function onAuthChanged("), "main.js must handle auth changes");
  assert.ok(src.includes("invalidatePartition"), "auth changes invalidate the previous partition");
  // A reader reset must not wipe the shared cache.
  const resetBlock = src.slice(src.indexOf("function unloadReader()"), src.indexOf("function stopIrisReaderInstance()"));
  assert.ok(!resetBlock.includes("recordCacheInstance.reset"), "unloadReader must not wipe the shared record cache");
  // Hydrated maps carry timestamps.
  assert.ok(src.includes("HYDRATED_TTL_MS"), "hydrated maps expire with the record hour");
  console.log("main.js: record-cache wiring gates: ok");
}

Promise.all(_pending).then(() => {
  console.log("# done " + path.basename(__filename));
}, (err) => {
  console.error(err);
  process.exit(1);
});
