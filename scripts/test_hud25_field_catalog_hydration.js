// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #25: canonical field catalog, field hydration,
 * avatar cache and intel client regression tests. Pure modules, no
 * Electron, no network: every fetch is injected.
 */
"use strict";

const assert = require("assert");

const root = require("path").join(__dirname, "..");
const catalog = require(root + "/src/shared/field-catalog.js");
const hydration = require(root + "/src/main/field-hydration.js");
const avatarCache = require(root + "/src/main/avatar-cache.js");
const intelClient = require(root + "/src/main/intel-client.js");

async function main() {
  // --- 1. catalog shape ----------------------------------------------------
  {
    const keys = catalog.KEYS;
    assert.ok(keys.length >= 40, "catalog must be a real field catalog");
    const seen = new Set();
    for (const entry of catalog.allEntries()) {
      assert.ok(catalog.TYPES.includes(entry.type), "type known: " + entry.key);
      assert.ok(catalog.GROUPS.includes(entry.group), "group known: " + entry.key);
      assert.ok(typeof entry.label === "string" && entry.label, "label: " + entry.key);
      assert.ok(typeof entry.source === "string" && entry.source, "source: " + entry.key);
      assert.strictEqual(typeof entry.auth, "boolean", "auth flag: " + entry.key);
      assert.ok(!seen.has(entry.key), "unique keys: " + entry.key);
      seen.add(entry.key);
    }
    // Main org and affiliate org fields are separate groups.
    assert.ok(keys.includes("mainOrg.name"));
    assert.ok(keys.includes("affiliateOrgs.names"));
    assert.ok(!keys.includes("org.name"), "no shared org name key");
    // Private intel keys are marked auth.
    for (const k of catalog.authKeys()) assert.strictEqual(catalog.BY_KEY[k].auth, true, k + " is auth");
    assert.ok(catalog.authKeys().length > 0, "private intel keys exist");
    console.log("confirm: catalog shape: ok (" + keys.length + " keys, " + catalog.authKeys().length + " auth)");
  }

  // --- 2. legacy aliases keep saved settings working -------------------------
  {
    assert.deepStrictEqual(catalog.resolveKeys("rep"), ["player.repScore"]);
    assert.deepStrictEqual(catalog.resolveKeys("org"), ["mainOrg.sid"]);
    assert.deepStrictEqual(catalog.resolveKeys("mainOrg"), ["mainOrg.sid"]);
    assert.deepStrictEqual(catalog.resolveKeys("auxOrgs"), ["affiliateOrgs.sids"]);
    assert.deepStrictEqual(catalog.resolveKeys("conduct"), ["player.conductTags"]);
    assert.deepStrictEqual(catalog.resolveKeys("tags"), ["player.conductTags", "player.playstyleTags"]);
    assert.deepStrictEqual(catalog.resolveKeys("player.repScore"), ["player.repScore"]);
    assert.deepStrictEqual(catalog.resolveKeys("bogus.field"), []);
    assert.strictEqual(catalog.isKnown("rep"), true);
    assert.strictEqual(catalog.isKnown("bogus"), false);
    for (const f of catalog.FILTER_FIELDS) {
      assert.ok(catalog.isKnown(f), "filter field resolves: " + f);
    }
    console.log("confirm: legacy aliases: ok");
  }

  // --- 3. hydration: main org separate from affiliate orgs --------------------
  {
    const record = {
      profile: {
        handle: "SynthPilotA", display_name: "Synth Pilot A", title: "Cadet",
        avatar_url: "https://robertsspaceindustries.com/media/x.png",
        bio: "o7",
      },
      metadata: { first_added: "2025-01-01T00:00:00Z", is_archived: false },
      renamed_from: [{ handle: "OldA" }],
      memberships: [
        { organization_sid: "sid-main", member_rank: "FC", rank_number: 3, is_main: true },
        { organization_sid: "sid-b", member_rank: "Member", rank_number: 1 },
        { organization_sid: "sid-c", member_rank: "Member", rank_number: 1 },
      ],
    };
    const repView = { score: 77, quorumMet: true, conduct: [{ label: "Helpful" }], playstyle: [{ label: "PvP-focused" }], summary: "Solid" };
    const orgDetails = {
      "sid-main": { profile: { name: "WKS", primary_activity: "pvp", member_count: 42, avatar_url: "https://robertsspaceindustries.com/media/org.png" } },
      "sid-b": { profile: { name: "Other" } },
      "sid-c": { profile: { name: "Third" } },
    };
    const orgRepViews = { "sid-main": { score: 60, conduct: [{ label: "Reliable" }] } };
    const fields = hydration.hydrateFields({ record, repView, orgDetails, orgRepViews });
    assert.strictEqual(fields["player.handle"], "SynthPilotA");
    assert.strictEqual(fields["player.orgCount"], 3);
    assert.strictEqual(fields["mainOrg.sid"], "sid-main");
    assert.strictEqual(fields["mainOrg.name"], "WKS");
    assert.strictEqual(fields["mainOrg.rank"], "FC");
    assert.strictEqual(fields["mainOrg.memberCount"], 42);
    assert.strictEqual(fields["mainOrg.repScore"], 60);
    assert.deepStrictEqual(fields["mainOrg.conductTags"], ["Reliable"]);
    assert.deepStrictEqual(fields["affiliateOrgs.sids"], ["sid-b", "sid-c"]);
    assert.deepStrictEqual(fields["affiliateOrgs.names"], ["Other", "Third"]);
    assert.deepStrictEqual(fields["affiliateOrgs.repScores"], [null, null]);
    assert.deepStrictEqual(fields["orgs.sids"], ["sid-main", "sid-b", "sid-c"]);
    assert.strictEqual(fields["player.repScore"], 77);
    assert.deepStrictEqual(fields["player.conductTags"], ["Helpful"]);
    // Every catalog key is present (missing = null), so tabulation is total.
    for (const k of catalog.KEYS) assert.ok(Object.hasOwn(fields, k), "key present: " + k);
    // No intel input: private keys stay null, not errors.
    assert.strictEqual(fields["player.privateTags"], null);
    assert.strictEqual(fields["mainOrg.privateTags"], null);
    console.log("confirm: hydration main vs affiliate: ok");
  }

  // --- 3b. hidden/redacted memberships never enter the contract ----------------
  {
    const record = {
      profile: { handle: "SynthPilotB" },
      memberships: [
        { organization_sid: "[HIDDEN]", member_rank: "FC", is_main: true },
        { organization_sid: "sid-visible", member_rank: "Member" },
      ],
    };
    const fields = hydration.hydrateFields({ record });
    assert.deepStrictEqual(fields["orgs.sids"], ["sid-visible"]);
    assert.strictEqual(fields["player.orgCount"], 1);
    console.log("confirm: hidden memberships excluded: ok");
  }

  // --- 3c. keysNeeded: fetch only what the selections need ---------------------
  {
    const none = hydration.keysNeeded([]);
    assert.strictEqual(none.intel, false);
    assert.strictEqual(none.orgDetails, false);
    assert.strictEqual(none.orgRep, false);
    assert.strictEqual(none.reputation, false);
    assert.strictEqual(none.avatars, false);

    // Membership-only keys come from the citizen record: never request orgDetails!
    const membershipOnly = hydration.keysNeeded([
      "mainOrg.sid", "mainOrg.rank", "mainOrg.rankNumber",
      "affiliateOrgs.sids", "affiliateOrgs.ranks", "orgs.sids",
      "mainOrg", "auxOrgs", "org",
    ]);
    assert.strictEqual(membershipOnly.orgDetails, false, "membership-only keys must not request orgDetails");
    assert.strictEqual(membershipOnly.orgRep, false, "membership-only keys must not request orgRep");
    assert.strictEqual(membershipOnly.avatars, false, "membership-only keys must not request avatars");

    // Default widget fields + default list fields must NOT trigger org lookups, intel or avatars.
    const defaults = hydration.keysNeeded(["mainOrg", "title", "org", "rep", "conduct", "playstyle"]);
    assert.strictEqual(defaults.reputation, true, "default lists need player reputation");
    assert.strictEqual(defaults.orgDetails, false, "default selections must not request orgDetails");
    assert.strictEqual(defaults.orgRep, false, "default selections must not request orgRep");
    assert.strictEqual(defaults.intel, false, "default selections must not request intel");
    assert.strictEqual(defaults.avatars, false, "default selections must not request avatars");

    // Org detail keys DO request orgDetails.
    const orgDetail = hydration.keysNeeded(["mainOrg.name", "affiliateOrgs.activities"]);
    assert.strictEqual(orgDetail.orgDetails, true, "org detail keys request orgDetails");
    assert.strictEqual(orgDetail.orgRep, false, "org detail keys do not request orgRep");

    // Org reputation keys request orgRep without needing orgDetails.
    const orgRep = hydration.keysNeeded(["mainOrg.repScore", "affiliateOrgs.conductTags"]);
    assert.strictEqual(orgRep.orgRep, true, "org rep keys request orgRep");
    assert.strictEqual(orgRep.orgDetails, false, "org rep keys alone do not request orgDetails");

    // Avatar keys request avatars (and orgDetails only when org avatar is requested).
    const playerAv = hydration.keysNeeded(["player.avatar"]);
    assert.strictEqual(playerAv.avatars, true, "player.avatar requests avatars");
    assert.strictEqual(playerAv.orgDetails, false, "player.avatar does not request orgDetails");
    const orgAv = hydration.keysNeeded(["mainOrg.avatar"]);
    assert.strictEqual(orgAv.avatars, true, "mainOrg.avatar requests avatars");
    assert.strictEqual(orgAv.orgDetails, true, "mainOrg.avatar needs orgDetails for avatar_url");

    const rep = hydration.keysNeeded(["rep"]);
    assert.strictEqual(rep.reputation, true);
    const tags = hydration.keysNeeded(["tags"]);
    assert.strictEqual(tags.reputation, true);
    const intel = hydration.keysNeeded(["player.privateTags"]);
    assert.strictEqual(intel.intel, true);
    console.log("confirm: keysNeeded (including default zero-org-lookup rule): ok");
  }

  // --- 3d. batch reputation endpoint (POST /api/v1/public/reputation/batch) ----
  {
    const repReports = require(root + "/src/main/reputation-reports.js");
    const requests = [];
    let clock = 50000;
    const sleeps = [];
    const client = repReports.createReputationReports({
      base: "https://api.example.invalid",
      version: "0.1.6-test",
      now: () => clock,
      sleep: async (ms) => { sleeps.push(ms); clock += ms; },
      rand: () => 0.5,
      fetch: async (url, init) => {
        requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
        if (init.method === "POST" && url.endsWith("/api/v1/public/reputation/batch")) {
          const parsed = JSON.parse(init.body);
          return {
            status: 200,
            headers: { get: () => null },
            json: async () => ({
              results: parsed.targets.map((t, idx) => ({
                target_type: t.type,
                target_id: t.id,
                reputation: {
                  score: idx + 1,
                  score_label: "Trusted",
                  confidence: "high",
                  quorum_met: true,
                },
                tags: {
                  conduct: [{ tag_id: "helpful", label: "Helpful", count: 3 }],
                  playstyle: [{ tag_id: "trader", label: "Trader", count: 2 }],
                },
                summary: "Batch summary " + t.id,
              })),
              missing: [],
            }),
          };
        }
        return {
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            reputation: { score: 7, score_label: "Good", confidence: "medium", quorum_met: true },
            tags: { conduct: [], playstyle: [] },
            summary: "Single summary",
          }),
        };
      },
    });

    // Multiple targets -> ONE POST /api/v1/public/reputation/batch call.
    const batchRes = await client.publicViewsBatch([
      { type: "citizen", id: "SynthPilotA" },
      { type: "org", id: "ORGMAIN" },
      { type: "org", id: "ORGAFF1" },
      { type: "org", id: "orgmain" }, // duplicate should be deduped
    ]);
    assert.strictEqual(batchRes.state, "ok");
    assert.strictEqual(requests.length, 1, "3 unique targets fetched in 1 batch POST");
    assert.strictEqual(requests[0].method, "POST");
    assert.ok(requests[0].url.endsWith("/api/v1/public/reputation/batch"));
    assert.strictEqual(requests[0].body.targets.length, 3, "duplicates removed before POST");
    assert.strictEqual(batchRes.views["citizen/synthpilota"].score, 1);
    assert.strictEqual(batchRes.views["citizen/synthpilota"].scoreLabel, "Trusted");
    assert.strictEqual(batchRes.views["org/orgmain"].score, 2);
    assert.strictEqual(batchRes.views["org/orgaff1"].score, 3);

    // Repeat call for same targets -> 0 network requests (served from cache).
    const cachedRes = await client.publicViewsBatch([
      { type: "citizen", id: "synthpilota" },
      { type: "org", id: "ORGMAIN" },
    ]);
    assert.strictEqual(requests.length, 1, "cached batch targets make zero network calls");
    assert.strictEqual(cachedRes.views["org/orgmain"].score, 2);

    // Single uncached target -> single GET (not a 1-item batch POST).
    const singleRes = await client.publicViewsBatch([{ type: "org", id: "ORGSINGLE" }]);
    assert.strictEqual(singleRes.state, "ok");
    assert.strictEqual(requests.length, 2);
    assert.strictEqual(requests[1].method, "GET");
    assert.strictEqual(singleRes.views["org/orgsingle"].score, 7);

    // >50 targets -> chunked into 50 + remainder POST calls.
    const many = [];
    for (let i = 0; i < 52; i += 1) many.push({ type: "org", id: "BATCHORG" + i });
    const manyRes = await client.publicViewsBatch(many);
    assert.strictEqual(manyRes.state, "ok");
    assert.strictEqual(requests.length, 4, "52 targets chunked into 2 POST requests");
    assert.strictEqual(requests[2].body.targets.length, 50);
    assert.strictEqual(requests[3].body.targets.length, 2);
    console.log("confirm: batch reputation endpoint (POST /api/v1/public/reputation/batch): ok");
  }

  // --- 4. avatar cache: allowlist, size, type, LRU -----------------------------
  {
    assert.strictEqual(avatarCache.isAllowedAvatarUrl("https://robertsspaceindustries.com/media/x.png"), true);
    assert.strictEqual(avatarCache.isAllowedAvatarUrl("https://sub.robertsspaceindustries.com/a.png"), true);
    assert.strictEqual(avatarCache.isAllowedAvatarUrl("http://robertsspaceindustries.com/a.png"), false);
    assert.strictEqual(avatarCache.isAllowedAvatarUrl("https://evil.example.com/a.png"), false);
    assert.strictEqual(avatarCache.isAllowedAvatarUrl("https://user:pw@robertsspaceindustries.com/a.png"), false);
    assert.strictEqual(avatarCache.isAllowedAvatarUrl(""), false);

    const png = Buffer.from("89504e470d0a1a0a", "hex");
    let fetchCalls = 0;
    const cache = avatarCache.createAvatarCache({
      fetchImage: async () => {
        fetchCalls += 1;
        return { status: 200, headers: { get: (n) => (n === "content-type" ? "image/png" : null) }, body: png };
      },
    });
    const first = await cache.get("https://robertsspaceindustries.com/media/x.png");
    assert.ok(first && first.startsWith("data:image/png;base64,"), "png data URI");
    // Second get is cached: no second fetch.
    const b = await cache.get("https://robertsspaceindustries.com/media/x.png");
    assert.strictEqual(b, first);
    assert.strictEqual(fetchCalls, 1, "cached, no refetch");
    // Disallowed host: null, no fetch.
    assert.strictEqual(await cache.get("https://evil.example.com/x.png"), null);
    // Wrong type: null.
    const badType = avatarCache.createAvatarCache({
      fetchImage: async () => ({ status: 200, headers: { get: () => "image/gif" }, body: png }),
    });
    assert.strictEqual(await badType.get("https://robertsspaceindustries.com/media/x.gif"), null);
    // Oversized: null.
    const tiny = avatarCache.createAvatarCache({
      maxBytes: 4,
      fetchImage: async () => ({ status: 200, headers: { get: () => "image/png" }, body: png }),
    });
    assert.strictEqual(await tiny.get("https://robertsspaceindustries.com/media/x.png"), null);
    // 404: null, never throws.
    const notFound = avatarCache.createAvatarCache({
      fetchImage: async () => ({ status: 404, headers: { get: () => null }, body: null }),
    });
    assert.strictEqual(await notFound.get("https://robertsspaceindustries.com/media/x.png"), null);
    // LRU eviction keeps the cache bounded.
    let calls = 0;
    const lru = avatarCache.createAvatarCache({
      maxEntries: 2,
      fetchImage: async () => { calls += 1; return { status: 200, headers: { get: () => "image/png" }, body: png }; },
    });
    await lru.get("https://robertsspaceindustries.com/1.png");
    await lru.get("https://robertsspaceindustries.com/2.png");
    await lru.get("https://robertsspaceindustries.com/3.png");
    assert.ok(lru._cache.size <= 2, "LRU bounded");
    console.log("confirm: avatar cache: ok");
  }

  // --- 5. intel client: signed-in only, 401/403 unknown, paced -----------------
  {
    let intelCalls = 0;
    const sleepLog = [];
    let clock = 100000;
    const intel = intelClient.createIntelClient({
      base: "https://api.example.invalid",
      version: "0.1.6-test",
      now: () => clock,
      sleep: async (ms) => { sleepLog.push(ms); clock += ms; },
      rand: () => 0.5,
      fetch: async (url, init) => {
        intelCalls += 1;
        assert.ok(init.headers.Authorization.startsWith("Bearer "), "bearer credential");
        return {
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            own: { tags: ["own-one"] },
            incoming: { tags: [{ tag: "shared-one" }] },
            org: { tags: [{ tag: "org-one" }] },
            summary: { effective_reputation: { score: 5 }, note_count: 3 },
          }),
        };
      },
    });
    // Signed out (no credential): zero requests, unknown state.
    const noCred = await intel.target("citizen", "SynthPilotA", "");
    assert.strictEqual(noCred.state, "no-credential");
    assert.strictEqual(intelCalls, 0, "zero requests when signed out");
    // Signed in: parsed intel.
    const ok = await intel.target("citizen", "SynthPilotA", "cred-token");
    assert.strictEqual(ok.state, "ok");
    assert.deepStrictEqual(ok.intel.privateTags, ["own-one", "shared-one", "org-one"]);
    assert.deepStrictEqual(ok.intel.privateOwnTags, ["own-one"]);
    assert.strictEqual(ok.intel.privateRep, 5);
    assert.strictEqual(ok.intel.privateNoteCount, 3);
    // Cached: no second request for the same target.
    const again = await intel.target("citizen", "SynthPilotA", "cred-token");
    assert.strictEqual(intelCalls, 1, "cached");
    assert.deepStrictEqual(again.intel.privateTags, ["own-one", "shared-one", "org-one"]);
    // Pacing: the second target waited ~1s.
    await intel.target("citizen", "SynthPilotB", "cred-token");
    assert.ok(sleepLog.some((ms) => ms >= 500), "paced between requests");
    // 401: unauthorized, private fields stay unknown, no throw.
    const refused = intelClient.createIntelClient({
      base: "https://api.example.invalid",
      fetch: async () => ({ status: 401, headers: { get: () => null }, json: async () => ({}) }),
      sleep: async () => {},
    });
    const un = await refused.target("citizen", "SynthPilotA", "cred-token");
    assert.strictEqual(un.state, "unauthorized");
    assert.strictEqual(un.intel, null);
    // classifyOutcome is pure.
    assert.strictEqual(intelClient.classifyOutcome(429, null, { get: () => "2" }).retryAfterMs, 2000);
    assert.strictEqual(intelClient.classifyOutcome(500, null, null).kind, "retry");
    assert.strictEqual(intelClient.classifyOutcome(404, null, null).kind, "error");
    console.log("confirm: intel client: ok");
  }

  // --- 6. saved row-field choices survive save/reload (issue #25 bug fix) ----
  {
    const contactLists = require(root + "/src/main/contact-lists.js");
    // The legacy filter ids the editor used to wipe on save now survive.
    const book = contactLists.normalizeContactLists({
      lists: [{ id: "list1", name: "Test", filters: { join: "all", items: [] }, fields: ["org", "rep", "conduct", "playstyle", "handle", "mainOrg", "auxOrgs", "bogus.field"] }],
    });
    assert.deepStrictEqual(book.lists[0].fields, ["org", "rep", "conduct", "playstyle", "handle", "mainOrg", "auxOrgs"], "legacy ids survive, unknown ids dropped");
    // A save -> reload round trip keeps them (the reported bug).
    const round = contactLists.normalizeContactLists(contactLists.normalizeContactLists({
      lists: [{ id: "list1", name: "Test", filters: { join: "all", items: [] }, fields: book.lists[0].fields }],
    }));
    assert.deepStrictEqual(round.lists[0].fields, book.lists[0].fields, "round trip stable");
    // Catalog keys survive too.
    const keyed = contactLists.normalizeContactLists({
      lists: [{ id: "list2", name: "Keyed", filters: { join: "all", items: [] }, fields: ["player.repScore", "mainOrg.name", "nope"] }],
    });
    assert.deepStrictEqual(keyed.lists[0].fields, ["player.repScore", "mainOrg.name"]);
    console.log("confirm: row-field choices survive save: ok");
  }

  console.log("# done " + __filename.split(/[\\/]/).pop());
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});