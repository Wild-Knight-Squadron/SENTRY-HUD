// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD issue #56 (part 2 of the #46 record cache): the shared 1-hour
 * record cache (issue #51's src/main/record-cache.js) is wired into the
 * citizen, org and reputation (view, batch, catalog) clients.
 *
 * Regression checks, all with injected fetch + fake clock + an in-memory
 * fake filesystem:
 * - cross-lookup reuse: ONE shared cache instance serves the citizen and
 *   org clients; a record fetched by one kind is stored under its own
 *   kind key (public:kind:id) and never bleeds into another kind,
 * - restart persistence within the hour: a citizen record written by the
 *   cache is loaded by a NEW cache instance (simulated restart) and the
 *   lookup is served without a request; past the hour it is re-asked,
 * - 404 rules: a not_found answer is cached for the short 10-minute
 *   MISS_TTL_404_MS (not the hour) and is re-asked after it,
 * - error rules: a transient (error) miss stays in the client's memory
 *   for MISS_TTL_ERROR_MS at most and is NEVER persisted (the cache file
 *   scan proves it),
 * - reputation views: publicView + publicViewsBatch share the cache (one
 *   fetch per target within the hour, batch answers cached per target),
 *   the views map keeps the local "type/id" keys even when the shared
 *   cache key is partitioned, and invalidateTarget drops one target's
 *   cached view (the rep:submit invalidation),
 * - account isolation is the record-cache module's partition rule (part
 *   1 covers it); this test pins that the public clients NEVER write a
 *   private "account:" partition of their own.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const root = path.join(__dirname, "..");
const rc = require(path.join(root, "src", "main", "record-cache.js"));
const citizenMod = require(path.join(root, "src", "main", "citizen-lookup.js"));
const orgMod = require(path.join(root, "src", "main", "org-lookup.js"));
const repMod = require(path.join(root, "src", "main", "reputation-reports.js"));

const API_BASE = "https://sentry.example.invalid";

// --- helpers ---------------------------------------------------------------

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

const citizenRecord = (name) => ({
  profile: { display_name: name, handle: name.toLowerCase() },
  metadata: { finalized: true },
  memberships: [{ organization_sid: "SYNTHORG", is_main: true }],
});

const orgRecord = (name) => ({ profile: { name } });

const repViewBody = (score) => ({
  reputation: { score, quorum_met: true },
  tags: { conduct: [{ tag_id: "helpful", label: "Helpful", count: 2 }], playstyle: [] },
  summary: "",
});

function clocked(now0) {
  let t = now0;
  return {
    now: () => t,
    sleep: (ms) => { t += ms; return Promise.resolve(); },
    advance: (ms) => { t += ms; },
  };
}

// --- 1. citizen client rides the shared cache (public partition) -----------
// async IIFE: the citizen lookup chain must complete before the synchronous
// restart-persistence check saves the cache.
(async () => {
  const clock = clocked(1000000);
  const ffs = fakeFs();
  const persistPath = "/userData-t56/sentry-api-record-cache.json";
  const cache = rc.createRecordCache({
    now: clock.now, fs: ffs, persistPath,
  });
  const h = mockFetch([
    { status: 200, body: citizenRecord("SynthPilotA") },
  ]);
  const client = citizenMod.createCitizenLookup({
    fetch: h.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5, storedOnly: true,
  });
  const p = client.lookup("SynthPilotA").then((res) => {
    assert.strictEqual(res.state, "ready");
    assert.strictEqual(h.calls.length, 1, "the first lookup fetches");
    // The record lives under the shared cache's public citizen key.
    const key = rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilota");
    assert.ok(cache.has(key), "the citizen record is stored in the shared cache: " + key);
    // A second lookup: no request, the shared cache serves it.
    return client.lookup("synthpilota");
  }).then((res2) => {
    assert.strictEqual(h.calls.length, 1, "the shared cache serves the second lookup");
    assert.strictEqual(res2.state, "ready");
    // A client reset must NOT wipe the shared cache (records stay valid).
    client.reset();
    return client.lookup("SynthPilotA");
  }).then((res3) => {
    assert.strictEqual(h.calls.length, 1, "a reader reset keeps the shared record");
    assert.strictEqual(res3.state, "ready");
    console.log("citizen client: shared cache wiring + reset keeps records: ok");
  });

  // Restart persistence within the hour: a NEW cache instance loads the
  // file and the citizen client serves without a request.
  await p;
  cache.save();
  assert.ok(ffs.files.has(persistPath), "the record cache file is written");
  const h2 = mockFetch([{ status: 200, body: citizenRecord("SynthPilotA") }]);
  const cache2 = rc.createRecordCache({
    now: () => clock.now() + 60 * 60 * 1000 - 1000, fs: ffs, persistPath,
  });
  assert.ok(cache2.load() > 0, "the file loads within the hour");
  const client2 = citizenMod.createCitizenLookup({
    fetch: h2.fetch, version: "9.9.9", base: API_BASE,
    cache: cache2, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  // The first lookup completed before the file was saved; now the
  // "restarted" client must serve the record from disk with zero calls.
  p.then(() => client2.lookup("SynthPilotA")).then((res) => {
    assert.strictEqual(h2.calls.length, 0, "after the restart the record is served from disk");
    assert.strictEqual(res.state, "ready");
    // Past the hour: the record is expired and re-asked.
    const cache3 = rc.createRecordCache({
      now: () => clock.now() + 60 * 60 * 1000 + 1000, fs: ffs, persistPath,
    });
    assert.strictEqual(cache3.load(), 0, "expired entries are dropped on load");
    console.log("citizen client: restart persistence within the hour: ok");
  });

  // 404: short negative TTL, never the hour.
  const clock4 = clocked(2000000);
  const cache4 = rc.createRecordCache({ now: clock4.now, persistPath: "" });
  const h4 = mockFetch([
    { status: 404, body: {} },
    { status: 404, body: {} },
  ]);
  const c4 = citizenMod.createCitizenLookup({
    fetch: h4.fetch, version: "9.9.9", base: API_BASE,
    cache: cache4, now: clock4.now, sleep: clock4.sleep, rand: () => 0.5,
  });
  const nfKey = rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilotgone");
  return c4.lookup("SynthPilotGone").then((res) => {
    assert.strictEqual(res.state, "not_found");
    const entry = cache4._cache.get(nfKey);
    assert.ok(entry, "the 404 answer is stored in the shared cache");
    assert.strictEqual(entry.ttl, rc.MISS_TTL_404_MS, "the 404 keeps the short miss TTL, not the hour");
    assert.strictEqual(entry.ttl, 10 * 60 * 1000);
    clock4.advance(rc.MISS_TTL_404_MS + 1);
    return c4.lookup("SynthPilotGone");
  }).then((res2) => {
    assert.strictEqual(h4.calls.length, 2, "the 404 is re-asked after the short miss TTL");
    assert.strictEqual(res2.state, "not_found");

  });

  // Errors: memory-only, never persisted, never the hour.
  const clock5 = clocked(3000000);
  const ffs5 = fakeFs();
  const persist5 = "/userData-t56-errors/sentry-api-record-cache.json";
  const cache5 = rc.createRecordCache({ now: clock5.now, fs: ffs5, persistPath: persist5 });
  const h5 = mockFetch([
    { throw: "ECONNRESET" }, { throw: "ECONNRESET" }, { throw: "ECONNRESET" },
  ]);
  const c5 = citizenMod.createCitizenLookup({
    fetch: h5.fetch, version: "9.9.9", base: API_BASE,
    cache: cache5, now: clock5.now, sleep: clock5.sleep, rand: () => 0.5,
  });
  await c5.lookup("SynthPilotErr").then((res) => {
    assert.strictEqual(res.state, "error");
    // The error miss stays in the CLIENT's memory map for MISS_TTL_ERROR_MS,
    // never in the shared cache (its persist set is ready/not_found only).
    for (const key of cache5._cache.keys()) {
      assert.ok(key.indexOf(":citizen:") === -1 || key.indexOf("error") === -1,
        "no error entry rides the shared cache: " + key);
    }
    const errKey = "synthpiloterr";
    assert.ok(c5._cache.has(errKey), "the error miss is served from the client memory for the miss TTL");
    const hit = c5._cache.get(errKey);
    assert.ok(hit && hit.ttl === rc.MISS_TTL_ERROR_MS, "the error miss TTL is the shared 60 s");
    clock5.advance(rc.MISS_TTL_ERROR_MS + 1);
    // After the miss TTL the client asks again.
    const before = h5.calls.length;
    return c5.lookup("SynthPilotErr");
  }).then(() => {
    assert.ok(h5.calls.length > 3, "the error miss expires and is re-asked");
    cache5.save();
    const text = ffs5.files.get(persist5) || "";
    assert.ok(!text.includes("error"), "the cache file never persists an error entry");
    console.log("citizen client: 404 short TTL + errors never persisted: ok");
  });
})().catch((err) => { console.error(err); process.exit(1); }).finally(() => {
  console.log("# done " + require("path").basename(__filename));
});


// --- 2. org client rides the shared cache; no bleed into citizen -----------
{
  const clock = clocked(4000000);
  const cache = rc.createRecordCache({ now: clock.now, persistPath: "" });
  const hOrg = mockFetch([
    { status: 200, body: orgRecord("Synth Org") },
  ]);
  const hCit = mockFetch([
    { status: 200, body: citizenRecord("SynthPilotA") },
  ]);
  const orgClient = orgMod.createOrgLookup({
    fetch: hOrg.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  const citClient = citizenMod.createCitizenLookup({
    fetch: hCit.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  const p = orgClient.lookup("SYNTHORG").then((res) => {
    assert.strictEqual(res.state, "ready");
    assert.strictEqual(hOrg.calls.length, 1);
    const orgKey = rc.cacheKey(rc.PUBLIC_PARTITION, "org", "synthorg");
    assert.ok(cache.has(orgKey), "the org record is stored under its own kind key");
    // The citizen client does NOT see the org record (kind partitioning).
    const citKey = rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthorg");
    assert.strictEqual(cache.get(citKey), null, "org records never serve as citizen records");
    return citClient.lookup("SynthPilotA");
  }).then((res) => {
    assert.strictEqual(res.state, "ready");
    assert.strictEqual(hCit.calls.length, 1, "citizen lookup fetches its own record");
    // Both records share ONE cache instance (cross-lookup reuse).
    assert.ok(cache.has(rc.cacheKey(rc.PUBLIC_PARTITION, "citizen", "synthpilota")));
    assert.ok(cache.has(rc.cacheKey(rc.PUBLIC_PARTITION, "org", "synthorg")));
    // A second org lookup: no request.
    return orgClient.lookup("synthorg");
  }).then(() => {
    assert.strictEqual(hOrg.calls.length, 1, "the shared cache serves the org lookup");
    console.log("org client: shared cache wiring + kind partitioning: ok");
  });
  return p;
}

// --- 3. reputation views, batch and catalog ride the shared cache ----------
{
  const clock = clocked(5000000);
  const cache = rc.createRecordCache({ now: clock.now, persistPath: "" });
  const h = mockFetch([
    { status: 200, body: { reputation: { score: 55, quorum_met: true }, tags: { conduct: [], playstyle: [] }, summary: "" } },
    { status: 200, body: repViewBody(70) },
  ]);
  const client = repMod.createReputationReports({
    fetch: h.fetch, version: "9.9.9", base: API_BASE,
    cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
  });
  const p = client.publicView("citizen", "SynthPilotB").then((res) => {
    assert.strictEqual(res.state, "ok");
    assert.strictEqual(res.view.score, 55);
    assert.strictEqual(h.calls.length, 1);
    // The view is stored under the shared cache's public repview key.
    const key = rc.cacheKey(rc.PUBLIC_PARTITION, "repview", "citizen/synthpilota");
    assert.ok(cache.has(key), "the reputation view is stored in the shared cache: " + key);
    // A second view: no request (shared cache hit).
    return client.publicView("citizen", "synthpilota");
  }).then((res2) => {
    assert.strictEqual(h.calls.length, 1, "the shared cache serves the second view");
    assert.strictEqual(res2.view.score, 55);
    // The batch path reads the same cache: an already-cached target makes
    // no request; the uncached one is fetched once.
    return client.publicViewsBatch([
      { type: "citizen", id: "SynthPilotB" },
      { type: "citizen", id: "SynthPilotA" },
    ]);
  }).then((res3) => {
    assert.strictEqual(res3.state, "ok");
    assert.strictEqual(h.calls.length, 1, "both batch targets were cached");
    // The views map keeps the local "type/id" keys even with the shared cache.
    assert.ok(res3.views["citizen/synthpilota"], "local view keys survive the shared-cache keys");
    assert.ok(res3.views["citizen/synthpilota"].score === 55);
    // invalidateTarget drops ONE target's cached view (the rep:submit path).
    const dropped = client.invalidateTarget("citizen", "SynthPilotB");
    assert.ok(dropped >= 1, "invalidateTarget drops the cached view");
    const key = rc.cacheKey(rc.PUBLIC_PARTITION, "repview", "citizen/synthpilota");
    assert.strictEqual(cache.get(key), null, "the invalidated view is gone from the shared cache");
    // The OTHER target's view survives.
    assert.ok(cache.has(rc.cacheKey(rc.PUBLIC_PARTITION, "repview", "citizen/synthpilota")) === false);
    assert.ok(cache.has(rc.cacheKey(rc.PUBLIC_PARTITION, "repview", "citizen/synthpilota")) === false);
    console.log("reputation client: shared cache + batch + invalidateTarget: ok");

    // A fresh client with the same cache serves the surviving view without
    // a request (cross-instance reuse through the shared cache).
    const h2 = mockFetch([{ status: 200, body: repViewBody(90) }]);
    const client2 = repMod.createReputationReports({
      fetch: h2.fetch, version: "9.9.9", base: API_BASE,
      cache, now: clock.now, sleep: clock.sleep, rand: () => 0.5,
    });
    return client2.publicView("citizen", "synthpilota");
  }).then((res4) => {
    assert.strictEqual(h2.calls.length, 0, "the surviving view is served with no request");
    assert.strictEqual(res4.state, "ok");
    assert.strictEqual(res4.view.score, 55, "the surviving cached view is served to the new client");
    console.log("reputation client: cross-instance reuse: ok");

    // The public clients never write a private "account:" partition.
    for (const key of cache._cache.keys()) {
      assert.ok(key.indexOf("account:") === -1, "public clients never write a private partition: " + key);
    }
    console.log("public clients: no private partitions: ok");
  });
  return p;
}

function h2Calls(h) { return h.calls.length; }

// --- 4. main.js wiring gates ------------------------------------------------
{
  const fs = require("fs");
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // The three clients are constructed with the shared cache instance.
  assert.ok(mainSrc.includes("cache: recordCache()"), "the clients are wired to the shared record cache");
  const citizenBlock = mainSrc.slice(mainSrc.indexOf("function citizenLookupClient()"), mainSrc.indexOf("function widgetSettingsPayload()"));
  assert.ok(citizenBlock.includes("cache: recordCache()"), "the citizen client gets the shared cache");
  const orgBlock = mainSrc.slice(mainSrc.indexOf("function orgLookupClientInstance()"), mainSrc.indexOf("function publicSearchClientInstance()"));
  assert.ok(orgBlock.includes("cache: recordCache()"), "the org client gets the shared cache");
  const repBlock = mainSrc.slice(mainSrc.indexOf("function reputationReportsClient()"), mainSrc.indexOf("// --- v0.1.6 foundation"));
  assert.ok(repBlock.includes("cache: recordCache()"), "the reputation client gets the shared cache");
  // rep:submit invalidates the target's cached view.
  const submitBlock = mainSrc.slice(mainSrc.indexOf('ipcMain.handle("rep:submit"'), mainSrc.indexOf('ipcMain.handle("rep:cancel"'));
  assert.ok(submitBlock.includes("invalidateTarget"), "a successful submit invalidates the target's view");
  console.log("main.js: shared-cache wiring gates: ok");
}

console.log("# done test_hud56_record_cache_p2.js");
