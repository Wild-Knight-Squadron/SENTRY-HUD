// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD issue #61 (part 2 of the #46 record cache, rescoped by the manager):
 * the LAST public client - src/main/public-search.js - is wired to the
 * shared 1-hour record cache (src/main/record-cache.js), and the two
 * verification points from the ticket are pinned:
 *
 * - public search: successful results ride the shared record cache
 *   (scope "public", the 1-hour TTL, persisted under the public
 *   partition), a second lookup within the hour makes no network call,
 *   past the hour it refetches, a simulated restart (new client
 *   instance, same cache file) is served from disk, 404s keep the
 *   short 10-minute negative TTL (not the hour), errors (5xx) stay in
 *   the client memory for 60 s at most and are NEVER persisted,
 * - reputation write: a successful submit + invalidateTarget drops the
 *   target's cached public view and the next view fetch re-asks,
 * - the search client writes only the public partition (signed-in
 *   "account:" partitions are never written by a public client),
 * - main.js: the search client is constructed with the shared record
 *   cache instance (the wiring gate; with the wiring removed the
 *   shared-cache assertions above fail).
 *
 * All checks use injected fetch, an injected clock and an in-memory
 * fake filesystem - no network, no Electron.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const root = path.join(__dirname, "..");
const rc = require(path.join(root, "src", "main", "record-cache.js"));
const searchMod = require(path.join(root, "src", "main", "public-search.js"));
const repMod = require(path.join(root, "src", "main", "reputation-reports.js"));

const API_BASE = "https://sentry.example.invalid";

// --- helpers (same conventions as test_hud56_record_cache_p2.js) ---------

function fakeFs() {
  const files = new Map();
  return {
    files,
    writeFileSync(p, text) { files.set(String(p), String(text)); },
    renameSync(from, to) { files.set(String(to), files.get(String(from))); files.delete(String(from)); },
    readFileSync(p) {
      const k = String(p);
      if (!files.has(k)) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; }
      return files.get(k);
    },
  };
}

function mockFetch(responses) {
  const calls = [];
  const q = responses.slice();
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, init });
      const next = q.length ? q.shift() : responses[responses.length - 1];
      return Promise.resolve({
        ok: next.status >= 200 && next.status < 300,
        status: next.status,
        headers: { get: (n) => (next.headers && next.headers[String(n).toLowerCase()] != null ? String(next.headers[String(n).toLowerCase()]) : null) },
        json: () => Promise.resolve(next.body),
      });
    },
  };
}

function clocked(now0) {
  let t = now0;
  return {
    now: () => t,
    sleep: (ms) => { t += ms; return Promise.resolve(); },
    advance: (ms) => { t += ms; },
  };
}

const searchResultsBody = (name) => ({
  results: [
    { type: "citizen", handle: name.toLowerCase(), sid: "SYNTHORG", name },
    { type: "organization", sid: "SYNTHORG", name: "Synth Org" },
  ],
});

const searchKey = (query, type) =>
  rc.cacheKey(rc.PUBLIC_PARTITION, "search", `${type || ""}|${query.toLowerCase()}`);

const repViewBody = (score) => ({
  reputation: { score, quorum_met: true },
  tags: { conduct: [{ tag_id: "helpful", label: "Helpful", count: 2 }], playstyle: [] },
  summary: "",
});

// --- 1. shared-cache wiring: reuse within the hour, refetch past it -------
async function block1() {
  const clock = clocked(1000000);
  const cache = rc.createRecordCache({ now: clock.now, persistPath: "" });
  const h = mockFetch([
    { status: 200, body: searchResultsBody("SynthPilotA") },
    { status: 200, body: searchResultsBody("SynthPilotA-updated") },
  ]);
  const client = searchMod.createPublicSearch({
    fetch: h.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  const r1 = await client.search("SynthPilotA");
  assert.strictEqual(r1.state, "ready");
  assert.strictEqual(h.calls.length, 1, "the first search fetches");
  const key = searchKey("SynthPilotA", "");
  assert.ok(cache.has(key), "the search result is stored in the shared cache: " + key);
  const entry = cache._cache.get(key);
  assert.strictEqual(entry.ttl, rc.RECORD_TTL_MS, "the search result rides the 1-hour TTL");
  assert.strictEqual(entry.partition, rc.PUBLIC_PARTITION, "the search result is in the public partition");

  // A second search within the hour: no request (shared cache hit).
  const r2 = await client.search("synthpilota");
  assert.strictEqual(r2.state, "ready");
  assert.strictEqual(h.calls.length, 1, "the shared cache serves the second search");
  assert.strictEqual(r2.results[0].handle, "synthpilota");

  // A NEW client instance with the same cache: still no request
  // (cross-instance reuse through the shared cache).
  const h2 = mockFetch([{ status: 200, body: searchResultsBody("ShouldNotBeFetched") }]);
  const client2 = searchMod.createPublicSearch({
    fetch: h2.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  const r3 = await client2.search("SynthPilotA");
  assert.strictEqual(r3.state, "ready");
  assert.strictEqual(h2.calls.length, 0, "the new client instance is served from the shared cache");
  assert.strictEqual(r3.results[0].handle, "synthpilota");

  // A client reset must NOT wipe the shared cache (reader unload rule).
  client.reset();
  const r4 = await client.search("SynthPilotA");
  assert.strictEqual(r4.state, "ready");
  assert.strictEqual(h.calls.length, 1, "a reset keeps the shared search result");

  // Past the hour: the record is expired and the search re-asks.
  clock.advance(rc.RECORD_TTL_MS + 1);
  const r5 = await client.search("SynthPilotA");
  assert.strictEqual(h.calls.length, 2, "past the hour the search refetches");
  assert.strictEqual(r5.state, "ready");
  assert.strictEqual(r5.results[0].name, "SynthPilotA-updated", "the refetched answer is the fresh one");
  console.log("public search: shared-cache wiring + TTL expiry: ok");
}

// --- 2. restart persistence: a new instance reads the same file -----------
async function block2() {
  const clock = clocked(2000000);
  const ffs = fakeFs();
  const persistPath = "/userData-t61/sentry-api-record-cache.json";
  const cache = rc.createRecordCache({ now: clock.now, fs: ffs, persistPath });
  const h = mockFetch([{ status: 200, body: searchResultsBody("SynthPilotB") }]);
  const client = searchMod.createPublicSearch({
    fetch: h.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  const r1 = await client.search("SynthPilotB");
  assert.strictEqual(r1.state, "ready");
  assert.strictEqual(h.calls.length, 1);
  cache.save();
  assert.ok(ffs.files.has(persistPath), "the record cache file is written");

  // Simulated restart within the hour: a NEW cache instance loads the
  // file and a NEW client instance serves the result with zero requests.
  const cache2 = rc.createRecordCache({
    now: () => clock.now() + 30 * 60 * 1000, fs: ffs, persistPath,
  });
  assert.ok(cache2.load() > 0, "the persisted search result loads within the hour");
  const h2 = mockFetch([{ status: 200, body: searchResultsBody("StaleCopy") }]);
  const client2 = searchMod.createPublicSearch({
    fetch: h2.fetch, version: "9.9.9", base: API_BASE,
    cache: cache2, now: () => clock.now() + 30 * 60 * 1000, sleep: clock.sleep, rand: () => 0.5,
  });
  const r2 = await client2.search("SynthPilotB");
  assert.strictEqual(h2.calls.length, 0, "after the restart the result is served from disk");
  assert.strictEqual(r2.state, "ready");
  assert.strictEqual(r2.results[0].handle, "synthpilotb");

  // Past the hour the persisted record is expired: load drops it and the
  // search refetches.
  const cache3 = rc.createRecordCache({
    now: () => clock.now() + rc.RECORD_TTL_MS + 1000, fs: ffs, persistPath,
  });
  assert.strictEqual(cache3.load(), 0, "expired search results are dropped on load");
  const h3 = mockFetch([{ status: 200, body: searchResultsBody("SynthPilotB") }]);
  const client3 = searchMod.createPublicSearch({
    fetch: h3.fetch, version: "9.9.9", base: API_BASE,
    cache: cache3, now: () => clock.now() + rc.RECORD_TTL_MS + 1000, sleep: clock.sleep, rand: () => 0.5,
  });
  await client3.search("SynthPilotB");
  assert.strictEqual(h3.calls.length, 1, "past the hour the restarted client refetches");
  console.log("public search: restart persistence within the hour: ok");
}

// --- 3. 404 short negative TTL; errors memory-only, never persisted -------
async function block3() {
  // 404: the negative answer rides the shared cache for the short 10-minute
  // TTL (never the hour) and is re-asked after it.
  const clock = clocked(3000000);
  const cache = rc.createRecordCache({ now: clock.now, persistPath: "" });
  const h = mockFetch([
    { status: 404, body: {} },
    { status: 404, body: {} },
  ]);
  const client = searchMod.createPublicSearch({
    fetch: h.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  const r1 = await client.search("NobodyHere");
  assert.strictEqual(r1.state, "not_found");
  const key = searchKey("NobodyHere", "");
  const entry = cache._cache.get(key);
  assert.ok(entry, "the 404 answer is stored in the shared cache");
  assert.strictEqual(entry.state, "not_found");
  assert.strictEqual(entry.ttl, rc.MISS_TTL_404_MS, "the 404 keeps the short miss TTL, not the hour");
  assert.strictEqual(entry.ttl, 10 * 60 * 1000);
  // Within the negative TTL a repeat search makes no request.
  const r1b = await client.search("nobodyhere");
  assert.strictEqual(r1b.state, "not_found");
  assert.strictEqual(h.calls.length, 1, "the 404 negative answer is served from the shared cache");
  clock.advance(rc.MISS_TTL_404_MS + 1);
  const r2 = await client.search("NobodyHere");
  assert.strictEqual(r2.state, "not_found");
  assert.strictEqual(h.calls.length, 2, "the 404 is re-asked after the short miss TTL");

  // Errors (5xx): the miss stays in the CLIENT memory for 60 s at most,
  // never in the shared cache, and the persisted file never holds it.
  const clock5 = clocked(4000000);
  const ffs5 = fakeFs();
  const persist5 = "/userData-t61-errors/sentry-api-record-cache.json";
  const cache5 = rc.createRecordCache({ now: clock5.now, fs: ffs5, persistPath: persist5 });
  const h5 = mockFetch([
    { status: 500, body: {} }, { status: 500, body: {} }, { status: 500, body: {} },
  ]);
  const c5 = searchMod.createPublicSearch({
    fetch: h5.fetch, version: "9.9.9", base: API_BASE,
    cache: cache5, now: clock5.now, sleep: clock5.sleep, rand: () => 0.5,
  });
  const e1 = await c5.search("BrokenQuery");
  assert.strictEqual(e1.state, "error");
  assert.strictEqual(h5.calls.length, 3, "the transient failure uses the bounded retries");
  assert.strictEqual(cache5.get(searchKey("BrokenQuery", "")), null,
    "an error answer never enters the shared record cache");
  assert.ok(c5._cache.has("|brokenquery"), "the error miss is served from the client memory");
  const hit = c5._cache.get("|brokenquery");
  assert.ok(hit && hit.ttl === rc.MISS_TTL_ERROR_MS, "the error miss keeps the shared 60 s TTL");
  cache5.save();
  const text = ffs5.files.get(persist5) || "";
  assert.ok(!text.includes("error"), "the cache file never persists an error entry");
  assert.ok(!text.includes("brokenquery"), "the cache file never persists the failed search");
  clock5.advance(rc.MISS_TTL_ERROR_MS + 1);
  const before = h5.calls.length;
  const e2 = await c5.search("BrokenQuery");
  assert.strictEqual(e2.state, "error");
  assert.ok(h5.calls.length > before, "the error miss expires and is re-asked");
  console.log("public search: 404 short TTL + errors never persisted: ok");
}

// --- 4. a reputation write invalidates the target's cached view ----------
async function block4() {
  const clock = clocked(5000000);
  const cache = rc.createRecordCache({ now: clock.now, persistPath: "" });
  const h = mockFetch([
    { status: 200, body: repViewBody(55) },                       // 1: publicView
    { status: 200, body: { tags: [] } },                          // 2: catalog (submit)
    { status: 201, body: { entry_id: "SYNTHENTRY1", visibility: "public", anonymous: false, score: null, tag_ids: ["helpful"] } }, // 3: submit
    { status: 200, body: repViewBody(77) },                       // 4: refetched view
  ]);
  const client = repMod.createReputationReports({
    fetch: h.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  const v1 = await client.publicView("citizen", "SynthPilotX");
  assert.strictEqual(v1.state, "ok");
  assert.strictEqual(v1.view.score, 55);
  assert.strictEqual(h.calls.length, 1);
  const key = rc.cacheKey(rc.PUBLIC_PARTITION, "repview", "citizen/synthpilotx");
  assert.ok(cache.has(key), "the reputation view is cached");

  // A successful report write for that target (the submit path in main.js
  // then calls invalidateTarget).
  const sub = await client.submit({
    token: "synthetic-session-fixture", targetType: "citizen", targetId: "SynthPilotX",
    score: null, tagIds: ["helpful"], anonymous: false,
  });
  assert.strictEqual(sub.ok, true, "the report submit succeeds");
  assert.strictEqual(sub.state, "ok");
  const dropped = client.invalidateTarget("citizen", "SynthPilotX");
  assert.ok(dropped >= 1, "invalidateTarget drops the cached view");
  assert.strictEqual(cache.get(key), null, "the target's view is gone from the shared cache");

  // The next view fetch re-asks (the write invalidation is what matters).
  const v2 = await client.publicView("citizen", "SynthPilotX");
  assert.strictEqual(h.calls.length, 4, "after the write + invalidation the view refetches");
  assert.strictEqual(v2.state, "ok");
  assert.strictEqual(v2.view.score, 77, "the refetched view is the fresh answer");
  console.log("reputation write: invalidates the target's cached view: ok");
}

// --- 5. public clients never write a private partition --------------------
async function block5() {
  const clock = clocked(6000000);
  const cache = rc.createRecordCache({ now: clock.now, persistPath: "" });
  const h = mockFetch([{ status: 200, body: searchResultsBody("SynthPilotC") }]);
  const client = searchMod.createPublicSearch({
    fetch: h.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  const r = await client.search("SynthPilotC");
  assert.strictEqual(r.state, "ready");
  for (const key of cache._cache.keys()) {
    assert.ok(key.indexOf("account:") === -1, "public clients never write a private partition: " + key);
  }
  // A signed-in account's private entries live under their own partition
  // and are never served to the public search path.
  const partA = rc.partitionForAccount({ method: "navcom-id", handle: "synthpilota", signedIn: true });
  const privateKey = rc.cacheKey(partA, "intel", "citizen/synthpilotc");
  cache.set(privateKey, { state: "ok", partition: partA, value: { private: true } }, rc.RECORD_TTL_MS);
  const r2 = await client.search("SynthPilotC");
  assert.strictEqual(r2.results[0].handle, "synthpilotc", "the public search serves its own record");
  assert.ok(!JSON.stringify(r2.results).includes('"private":true'),
    "signed-in data never leaks into the public search results");
  console.log("public search: public partition only, no account leak: ok");
}

// --- 6. main.js wiring gate ------------------------------------------------
{
  const fs = require("fs");
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const searchBlock = mainSrc.slice(
    mainSrc.indexOf("function publicSearchClientInstance()"),
    mainSrc.indexOf("function lookupBoundsInsideOverlay()"),
  );
  assert.ok(searchBlock.includes("cache: recordCache()"),
    "the search client is wired to the shared record cache in main.js");
  const unloadBlock = mainSrc.slice(
    mainSrc.indexOf("function unloadReader()"),
    mainSrc.indexOf("function stopIrisReaderInstance()"),
  );
  assert.ok(unloadBlock.includes("client.reset()"),
    "unloadReader resets the lookup clients (their reset must keep the shared cache)");
  const searchSrc = fs.readFileSync(path.join(root, "src", "main", "public-search.js"), "utf8");
  assert.ok(searchSrc.includes("must NOT wipe the shared"),
    "the search client reset keeps the shared record cache");
  console.log("main.js + module: wiring gates: ok");
}

block1()
  .then(block2)
  .then(block3)
  .then(block4)
  .then(block5)
  .catch((err) => { console.error(err); process.exit(1); })
  .finally(() => {
    console.log("# done " + require("path").basename(__filename));
  });
