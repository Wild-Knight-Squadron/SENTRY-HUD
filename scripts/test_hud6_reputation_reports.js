// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-6 (ticket 1417): public reputation reports tests.
 *
 * Synthetic fixtures only (SynthPilotA/SynthPilotB handles, SYNTHORG org
 * SID, mocked API responses). Covers the acceptance criteria:
 * - signed-in submit: a NAVCOM session submits one report (conduct +
 *   playstyle tags; issue #74: no manual rep value, the request body
 *   never carries a score) through the contract's entry route;
 * - tags-only (issue #74): a report with no tags is refused with a clear
 *   message before any request;
 * - legacy management (issue #74): the viewer's own existing report is
 *   looked up (score tolerated as null or a stored number, never shown),
 *   withdrawn with DELETE and switched named/anonymous with PUT { anonymous }
 *   without adding a tag;
 * - signed-out prompt: submission is refused with a sign-in prompt (and
 *   an API key gets the contract's NAVCOM-session-only refusal);
 * - validation errors: catalog-only tags, the 8-tag cap;
 * - reputation unavailable: the flag-off 404 disables report actions with
 *   a short message and NEVER breaks the basic public citizen lookups;
 * - the report window is a step-4 auxiliary window (hidden outside
 *   interact mode);
 * - the credential never reaches a renderer or a log.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const API_BASE = "https://sentry.wildknightsquadron.com";
const TOKEN = "session_token_synthpilota_fixture_0001";
const _pending = [];

// A tiny mocked fetch: a queue of scripted { status, body, headers } answers.
// Once the queue is exhausted the last answer repeats (so a client that
// makes an extra call still sees a stable answer).
function mockFetch(script) {
  const calls = [];
  let i = 0;
  const fn = (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    const idx = i < script.length ? i : script.length - 1;
    const next = script[idx];
    i += 1;
    const status = next.status;
    const body = next.body;
    const headers = next.headers || {};
    return Promise.resolve({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => headers[String(name).toLowerCase()] || null },
      json: () => Promise.resolve(body),
    });
  };
  fn.calls = calls;
  return fn;
}

const CATALOG_BODY = {
  schema: "sentry.reputation.public.v1",
  tags: [
    { tag_id: "pvp", kind: "playstyle", label: "PvP-focused", polarity: null },
    { tag_id: "trader", kind: "playstyle", label: "Trader", polarity: null },
    { tag_id: "helpful", kind: "conduct", label: "Helpful", polarity: "positive" },
    { tag_id: "scammer", kind: "conduct", label: "Scammer", polarity: "negative" },
  ],
};

const ENTRY_BODY = {
  entry_id: "e-1",
  visibility: "public",
  anonymous: false,
  score: 70, // a legacy entry may still carry its old number: tolerated
  tag_ids: ["helpful", "pvp"],
  updated_at: "2026-12-23T00:00:00+00:00",
};

// Issue #74: the post-cutover entry answer carries no score at all.
const ENTRY_BODY_NO_SCORE = {
  entry_id: "e-2",
  visibility: "public",
  anonymous: true,
  tag_ids: ["helpful"],
  updated_at: "2026-12-29T00:00:00+00:00",
};

// --- reputation-reports.js: the pure client --------------------------------
{
  const mod = require(path.join(root, "src", "main", "reputation-reports.js"));

  // The frozen fallback catalog mirrors the contract's single source of
  // truth: 28 tags, playstyle never carries a polarity, conduct does.
  assert.strictEqual(mod.FALLBACK_CATALOG.length, 28, "the frozen catalog must mirror the contract's 28 tags");
  for (const t of mod.FALLBACK_CATALOG) {
    assert.ok(t.tag_id && t.label, "every catalog tag needs an id and a label");
    if (t.kind === "playstyle") assert.strictEqual(t.polarity, null, "playstyle tags never carry a polarity");
    if (t.kind === "conduct") assert.ok(t.polarity === "positive" || t.polarity === "negative", "conduct tags carry a polarity");
  }

  // Score normalization: null for tags-only, integers 0..100 only.
  assert.strictEqual(mod.normalizeScore(null), null);
  assert.strictEqual(mod.normalizeScore(""), null);
  assert.strictEqual(mod.normalizeScore("junk"), null);
  assert.strictEqual(mod.normalizeScore(-1), null);
  assert.strictEqual(mod.normalizeScore(101), null);
  assert.strictEqual(mod.normalizeScore(3.7), 3);
  assert.strictEqual(mod.normalizeScore(70), 70);
  assert.strictEqual(mod.normalizeScore("85"), 85);

  // Tag validation: catalog-only, no duplicates, the 8-tag cap.
  const known = ["pvp", "helpful", "scammer"];
  assert.deepStrictEqual(mod.normalizeTagIds(["pvp", "helpful"], known), { ok: true, tagIds: ["pvp", "helpful"], error: "" });
  assert.strictEqual(mod.normalizeTagIds(["free-text"], known).ok, false);
  assert.strictEqual(mod.normalizeTagIds(["pvp", "pvp"], known).ok, false);
  const many = [];
  for (let i = 0; i < 9; i += 1) many.push("pvp");
  assert.strictEqual(mod.normalizeTagIds(many, known).ok, false, "the 8-tag cap must hold");

  // classifyOutcome: 404 is "unavailable" (flag off), 429 is retry, the
  // rest map to their states.
  assert.strictEqual(mod.classifyOutcome(200, {}, {}).kind, "ok");
  assert.strictEqual(mod.classifyOutcome(404, {}, {}).kind, "unavailable");
  assert.strictEqual(mod.classifyOutcome(429, {}, { get: (n) => (n === "retry-after" ? "30" : null) }).retryAfterMs, 30000);
  assert.strictEqual(mod.classifyOutcome(401, {}, {}).kind, "error");
  assert.strictEqual(mod.classifyOutcome(403, {}, {}).kind, "error");
  assert.strictEqual(mod.classifyOutcome(500, {}, {}).kind, "retry");
  // Issue #74 review: classifyOutcome itself stays 200/201-only - the
  // 204 No Content success of a withdrawal is recognized in the
  // per-entry settlement only, so a submit never treats 204 as an
  // accepted Entry (the block below proves the 204 path).
  assert.notStrictEqual(mod.classifyOutcome(204, {}, {}).kind, "ok");

  // Catalog parsing: junk or empty falls back to the frozen catalog.
  assert.deepStrictEqual(mod.parseCatalog({ tags: [] }).length, 28);
  assert.strictEqual(mod.parseCatalog(CATALOG_BODY).length, 4);
  assert.strictEqual(mod.parseCatalog(null).length, 28);

  // Public view parsing.
  const view = mod.parsePublicView({
    reputation: { score: 62, quorum_met: true },
    tags: {
      conduct: [{ tag_id: "helpful", label: "Helpful", count: 3 }],
      playstyle: [{ tag_id: "pvp", label: "PvP-focused", count: 1 }],
    },
    summary: "Community-reported.",
  });
  assert.strictEqual(view.score, 62);
  assert.strictEqual(view.quorumMet, true);
  assert.strictEqual(view.conduct.length, 1);
  assert.strictEqual(view.playstyle.length, 1);
  console.log("reputation-reports.js: pure helpers and catalog: ok");
}

// --- reputation-reports.js: the client with mocked fetch --------------------
{
  const mod = require(path.join(root, "src", "main", "reputation-reports.js"));

  // Signed-in submit: catalog (mocked) then the entry POST.
  {
    const fetch = mockFetch([
      { status: 200, body: CATALOG_BODY },
      { status: 200, body: ENTRY_BODY },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.submit({
      token: TOKEN,
      targetType: "citizen",
      targetId: "SynthPilotA",
      score: 70,
      tagIds: ["helpful", "pvp"],
      anonymous: false,
    }).then((r) => {
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.state, "ok");
      assert.strictEqual(r.entry.entryId, "e-1");
      assert.deepStrictEqual(r.entry.tagIds, ["helpful", "pvp"]);
      const post = fetch.calls[fetch.calls.length - 1];
      assert.ok(post.url.includes("/api/v1/reputation/target/citizen/SynthPilotA/entries"), "the submit must post to the contract's entry route");
      assert.strictEqual(post.init.method, "POST");
      assert.strictEqual(post.init.headers.Authorization, "Bearer " + TOKEN);
      const body = JSON.parse(post.init.body);
      assert.strictEqual(body.visibility, "public");
      // Issue #74: the request body never carries a score, even when the
      // caller passes one (it is ignored, not forwarded).
      assert.ok(!("score" in body), "the submit body must never carry a score");
      assert.deepStrictEqual(body.tag_ids, ["helpful", "pvp"]);
      assert.strictEqual(body.anonymous, false);
      // The credential is never cached or returned.
      assert.ok(!JSON.stringify(r).includes(TOKEN), "the result must never carry the credential");
      console.log("client: signed-in submit: ok");
    });
    _pending.push(res);
  }

  // Signed-out: no token -> the sign-in prompt state, no request made.
  {
    const fetch = mockFetch([{ status: 200, body: CATALOG_BODY }]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.submit({ token: "", targetType: "citizen", targetId: "SynthPilotA", score: 50, tagIds: [] })
      .then((r) => {
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.state, "sign-in");
        assert.strictEqual(fetch.calls.length, 0, "a signed-out submit must not hit the API");
        console.log("client: signed-out prompt: ok");
      });
    _pending.push(res);
  }

  // Issue #74: a stray score is ignored and never forwarded; the tags go.
  {
    const fetch = mockFetch([
      { status: 200, body: CATALOG_BODY },
      { status: 201, body: ENTRY_BODY_NO_SCORE },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.submit({
      token: TOKEN,
      targetType: "citizen",
      targetId: "SynthPilotA",
      score: 42,
      tagIds: ["helpful"],
      anonymous: true,
    }).then((r) => {
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.state, "ok");
      // The post-cutover answer carries no score: tolerated as null.
      assert.strictEqual(r.entry.score, null);
      const post = fetch.calls[fetch.calls.length - 1];
      const body = JSON.parse(post.init.body);
      assert.ok(!("score" in body), "a stray score must never reach the request body");
      console.log("client: stray score ignored, null-score response ok: ok");
    });
    _pending.push(res);
  }

  // Issue #74: a report with no tags is refused (state invalid) before
  // any entry request is made; the message is clear.
  {
    const fetch = mockFetch([{ status: 200, body: CATALOG_BODY }]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.submit({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", tagIds: [] })
      .then((r) => {
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.state, "invalid");
        assert.ok(/tag/i.test(r.message), "the refusal must name the missing tags");
        // Only the catalog call may have been made - never an entry POST.
        const posts = fetch.calls.filter((c) => c.init.method === "POST" || c.init.method === "PUT" || c.init.method === "DELETE");
        assert.strictEqual(posts.length, 0, "a tagless report must never reach the entry route");
        console.log("client: tagless report refused: ok");
      });
    _pending.push(res);
  }

  // Issue #74 (review fix): the existing-entry lookup loads the viewer's
  // own entry from the REAL routes: the target's public view with the
  // session (your_entries.public). The ".../entries" list route is
  // POST-only in the API (a GET there is 405) and is never called. The
  // stored score is tolerated and never surfaced.
  {
    const fetch = mockFetch([
      // 1: the target's public view carries the viewer's own entry (with
      //    a stored legacy score, tolerated).
      { status: 200, body: { reputation: { score: 70 }, tags: { conduct: [], playstyle: [] }, your_entries: { public: { entry_id: "e-legacy", visibility: "public", anonymous: false, score: 88, tag_ids: [] } } } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.myEntry({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA" })
      .then((r) => {
        assert.strictEqual(r.ok, true);
        assert.ok(r.entry, "the viewer's existing entry must be found");
        assert.strictEqual(r.entry.entryId, "e-legacy");
        const get = fetch.calls[fetch.calls.length - 1];
        assert.strictEqual(get.init.method, "GET");
        assert.ok(get.url.includes("/api/v1/reputation/target/citizen/synthpilota?view=public"), "myEntry must read the target's public view with the session (canonical lowercase citizen route, review round 3)");
        // The entries list route is POST-only: never GET it (405 in the API).
        assert.ok(!fetch.calls.some((c) => /\/entries"/.test(c.url) && c.init.method === "GET"), "myEntry must never GET the POST-only entries list route");
        // The score is tolerated but never part of what the window shows.
        console.log("client: myEntry via your_entries.public: ok");
      });
    _pending.push(res);
  }

  // Issue #74: the fallback pages through entries/mine and matches the
  // target; other players' and private entries are never picked. The
  // REAL contract (review fix, Dec 2026): each item carries a nested
  // target: { type, id }, and pagination answers next_before_id and is
  // continued with the before_id query parameter.
  {
    const fetch = mockFetch([
      // 1: the primary public view does not answer (5xx): fall through.
      { status: 500, body: { detail: "boom" } },
      // 2: the viewer's own entries, page 1: an entry on ANOTHER target
      //    (never picked) and a PRIVATE entry on this target (never
      //    managed here), then the real pagination field.
      { status: 200, body: { entries: [
        { entry_id: "e-b", target: { type: "citizen", id: "SynthPilotB" }, visibility: "public", anonymous: false, tag_ids: [] },
        { entry_id: "e-private", target: { type: "citizen", id: "SynthPilotA" }, visibility: "private", anonymous: false, tag_ids: [] },
      ], next_before_id: "id-42" } },
      // 3: page 2 (via before_id): the viewer's own entry on the target.
      { status: 200, body: { entries: [
        { entry_id: "e-own", target: { type: "citizen", id: "SynthPilotA" }, visibility: "public", anonymous: true, tag_ids: ["helpful"] },
      ] } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.myEntry({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA" })
      .then((r) => {
        assert.strictEqual(r.ok, true);
        assert.ok(r.entry, "the mine fallback must find the viewer's own entry");
        assert.strictEqual(r.entry.entryId, "e-own", "entries on other targets and private entries must never be managed");
        const mineCalls = fetch.calls.filter((c) => c.url.includes("/api/v1/reputation/entries/mine"));
        assert.strictEqual(mineCalls.length, 2, "the mine fallback must page");
        assert.ok(mineCalls[1].url.includes("before_id=id-42"), "the second page must carry before_id (the real pagination parameter)");
        assert.ok(!mineCalls.some((c) => c.url.includes("cursor=")), "the cursor parameter is not the API's contract");
        console.log("client: myEntry entries/mine fallback (nested target, before_id): ok");
      });
    _pending.push(res);
  }

  // Issue #74: an authoritative "no public entry" answer (your_entries
  // without a public entry) yields no entry and never falls through to
  // the mine route.
  {
    const fetch = mockFetch([
      { status: 200, body: { reputation: { score: 0 }, tags: { conduct: [], playstyle: [] }, your_entries: { public: null } } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.myEntry({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA" })
      .then((r) => {
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.entry, null);
        assert.strictEqual(fetch.calls.filter((c) => c.url.includes("/entries/mine")).length, 0, "an authoritative no-entry answer must not page mine");
        console.log("client: myEntry no-entry answer: ok");
      });
    _pending.push(res);
  }

  // Issue #74 (review round 3): citizen handles match CASE-INSENSITIVELY.
  // SENTRY-API stores citizen handles in lowercase and organization SIDs
  // in uppercase, but an opened report target can carry either casing (a
  // search result, a contact book entry). The primary lookup addresses
  // the canonical lowercase citizen route, and the entries/mine fallback
  // compares the nested target id without regard to case.
  {
    // Primary path: a mixed-case handle still resolves to the lowercase
    // canonical route and finds the viewer's own entry.
    const fetch = mockFetch([
      { status: 200, body: { reputation: { score: 70 }, tags: { conduct: [], playstyle: [] }, your_entries: { public: { entry_id: "e-case", visibility: "public", anonymous: false, tag_ids: ["helpful"] } } } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.myEntry({ token: TOKEN, targetType: "citizen", targetId: "SyNtHpIlOtA" })
      .then((r) => {
        assert.strictEqual(r.ok, true);
        assert.ok(r.entry, "a mixed-case citizen handle must resolve through the primary path");
        assert.strictEqual(r.entry.entryId, "e-case");
        assert.ok(fetch.calls[0].url.includes("/api/v1/reputation/target/citizen/synthpilota?view=public"),
          "the primary lookup must address the canonical lowercase citizen route");
        console.log("client: myEntry mixed-case citizen handle (primary): ok");
      });
    _pending.push(res);
  }
  {
    // Fallback path: after a primary failure, the mine fallback matches
    // the nested target id case-insensitively (the API stores the handle
    // in lowercase; the opened target carries mixed case).
    const fetch = mockFetch([
      // 1: the primary public view does not answer (5xx): fall through.
      { status: 500, body: { detail: "boom" } },
      // 2: the viewer's own entries: an entry on a DIFFERENT citizen
      //    (never picked) and the real entry under the lowercase handle.
      { status: 200, body: { entries: [
        { entry_id: "e-other", target: { type: "citizen", id: "synthpilotb" }, visibility: "public", anonymous: false, tag_ids: [] },
        { entry_id: "e-case-own", target: { type: "citizen", id: "synthpilota" }, visibility: "public", anonymous: true, tag_ids: ["pvp"] },
      ] } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.myEntry({ token: TOKEN, targetType: "citizen", targetId: "SyNtHpIlOtA" })
      .then((r) => {
        assert.strictEqual(r.ok, true);
        assert.ok(r.entry, "the mine fallback must match the citizen handle case-insensitively");
        assert.strictEqual(r.entry.entryId, "e-case-own");
        console.log("client: myEntry mixed-case citizen handle (mine fallback): ok");
      });
    _pending.push(res);
  }
  {
    // Org SIDs keep exact matching: a different casing of an ORG sid is
    // a different target and must never be matched (the API stores org
    // SIDs in uppercase; two distinct orgs never differ only by case, so
    // the case-insensitive compare is safe - this asserts an ORG is not
    // confused across types).
    const fetch = mockFetch([
      { status: 200, body: { reputation: { score: 0 }, tags: { conduct: [], playstyle: [] }, your_entries: { public: null } } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.myEntry({ token: TOKEN, targetType: "org", targetId: "SYNTHORG" })
      .then((r) => {
        assert.strictEqual(r.ok, true);
        assert.strictEqual(r.entry, null);
        assert.ok(fetch.calls[0].url.includes("/api/v1/reputation/target/org/SYNTHORG?view=public"),
          "an org target keeps its passed SID casing");
        console.log("client: myEntry org target keeps its casing: ok");
      });
    _pending.push(res);
  }

  // Issue #74: legacy management of the viewer's own existing report.
  // Withdraw answers 204 No Content with an EMPTY body (the real API):
  // success, not a failure. A 404 on the entry route means "the entry no
  // longer exists", NOT the whole feature being unavailable.
  {
    const fetch = mockFetch([
      // 1: withdraw DELETE -> 204 No Content, empty body.
      { status: 204, body: null },
      // 2: a withdraw against an entry that no longer exists -> 404.
      { status: 404, body: { detail: "Not Found" } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const base = { token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", entryId: "e-legacy" };
    const run = client.withdrawEntry(base).then((w) => {
      assert.strictEqual(w.ok, true, "a 204 withdrawal is a success");
      assert.strictEqual(w.state, "ok");
      const del = fetch.calls[fetch.calls.length - 1];
      assert.strictEqual(del.init.method, "DELETE");
      assert.ok(del.url.includes("/entries/e-legacy"), "withdraw must target the viewer's own entry");
      assert.ok(!del.init.body, "withdraw sends no body (no tags, no score)");
      // The per-entry 404 is reported as "no longer exists" and must NOT
      // disable the whole reputation feature.
      return client.withdrawEntry(base);
    }).then((w2) => {
      assert.strictEqual(w2.ok, false);
      assert.strictEqual(w2.state, "invalid");
      assert.ok(/no longer exists/i.test(w2.message), "a per-entry 404 must say the entry no longer exists");
      assert.strictEqual(client.isAvailable(), true, "a per-entry 404 must never mark the feature unavailable");
      console.log("client: withdraw 204 + per-entry 404: ok");
    });
    _pending.push(run);
  }

  // Issue #74: the anonymity switch on a legacy tagless report: PUT { anonymous }
  // only, in both directions, with no tags and no score anywhere.
  {
    const fetch = mockFetch([
      // 1: switch to anonymous (a legacy entry with NO tags).
      { status: 200, body: { entry_id: "e-legacy", visibility: "public", anonymous: true, tag_ids: [] } },
      // 2: switch back to named.
      { status: 200, body: { entry_id: "e-legacy", visibility: "public", anonymous: false, tag_ids: [] } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const base = { token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", entryId: "e-legacy" };
    const run = client.setEntryAnonymous({ ...base, anonymous: true }).then((sw) => {
      assert.strictEqual(sw.ok, true);
      const put = fetch.calls[fetch.calls.length - 1];
      assert.strictEqual(put.init.method, "PUT");
      assert.ok(put.url.includes("/entries/e-legacy"), "the switch must target the viewer's own entry");
      assert.deepStrictEqual(JSON.parse(put.init.body), { anonymous: true }, "the switch body carries ONLY anonymous");
      return client.setEntryAnonymous({ ...base, anonymous: false });
    }).then((sw) => {
      assert.strictEqual(sw.ok, true);
      const put = fetch.calls[fetch.calls.length - 1];
      assert.deepStrictEqual(JSON.parse(put.init.body), { anonymous: false });
      console.log("client: legacy anonymity switch: ok");
    });
    _pending.push(run);
  }

  // Issue #74 (review fix, round 2): a 204 No Content is success for the
  // WITHDRAWAL only. The switch route answers with an Entry body;
  // a 204 there is NOT an accepted switch (classifyOutcome stays
  // 200/201-only for both).
  {
    const fetch = mockFetch([
      { status: 204, body: null },
      { status: 204, body: null },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const base = { token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", entryId: "e-legacy" };
    const run = client.setEntryAnonymous({ ...base, anonymous: true }).then((sw) => {
      assert.strictEqual(sw.ok, false, "a 204 on the switch route is NOT success (only withdrawal accepts 204)");
      return client.withdrawEntry(base);
    }).then((w) => {
      assert.strictEqual(w.ok, true, "the same 204 IS success for withdrawal");
      console.log("client: 204 withdrawal-only acceptance: ok");
    });
    _pending.push(run);
  }

  // Validation: unknown tags are refused before any request.

  // Validation: a stray score is no longer validated (issue #74: it is
  // ignored, never forwarded); a tagless report is refused, and an unknown
  // tag is refused before any entry request.
  {
    const fetch = mockFetch([{ status: 200, body: CATALOG_BODY }]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.submit({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", score: 150, tagIds: ["not-a-real-tag"] })
      .then((r) => {
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.state, "invalid");
        const posts = fetch.calls.filter((c) => c.init.method !== "GET");
        assert.strictEqual(posts.length, 0, "an invalid submit must never reach the entry route");
        console.log("client: score ignored, unknown tag refused: ok");
      });
    _pending.push(res);
  }

  // Reputation unavailable: the catalog 404 (flag off) marks the client
  // unavailable and the submit reports it with a short message.
  {
    const fetch = mockFetch([
      { status: 404, body: { detail: "Not Found" } },
      { status: 404, body: { detail: "Not Found" } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    // Issue #74: tags-only - the submit must still carry at least one tag
    // (the 404 path is what this block tests, not the tagless refusal).
    const res = client.submit({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", tagIds: ["helpful"] })
      .then((r) => {
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.state, "unavailable");
        assert.strictEqual(client.isAvailable(), false);
        assert.ok(r.message.length > 0 && r.message.length < 80, "the unavailable message must be short");
        console.log("client: reputation unavailable: ok");
      });
    _pending.push(res);
  }

  // Rate limit: a 429 with Retry-After is reported with the wait (the
  // client caps the honored wait at BACKOFF_CAP_MS = 60s by design).
  {
    const fetch = mockFetch([
      { status: 200, body: CATALOG_BODY },
      { status: 429, body: { detail: "Too many reputation entries." }, headers: { "retry-after": "30" } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.submit({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", tagIds: ["helpful"] })
      .then((r) => {
        assert.strictEqual(r.ok, false);
        assert.strictEqual(r.state, "rate-limited");
        assert.ok(r.retryAfterMs >= 30000, "the client must honor Retry-After");
        assert.ok(r.retryAfterMs <= 60000 * 1.25 + 1000, "the honored wait stays within the backoff cap");
        console.log("client: rate limit: ok");
      });
    _pending.push(res);
  }

  // Public view: the optional widget display (flag off -> unavailable,
  // never a failure of the basic lookup).
  {
    const fetch = mockFetch([
      { status: 200, body: { reputation: { score: 55, quorum_met: true }, tags: { conduct: [], playstyle: [] }, summary: "" } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.publicView("citizen", "SynthPilotB").then((r) => {
      assert.strictEqual(r.state, "ok");
      assert.strictEqual(r.view.score, 55);
      console.log("client: public view: ok");
    });
    _pending.push(res);
  }
}

// --- main.js: the report window is a step-4 auxiliary window ----------------
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // The report window must be registered in auxiliaryWindows (the step-4
  // visibility rule hides it outside interact mode) and use the report
  // preload (the narrow bridge).
  assert.ok(mainSrc.includes('auxiliaryWindows.set("report", reportWindow)'), "the report window must be an auxiliary window");
  assert.ok(mainSrc.includes('preload", "report-preload.js"'), "the report window must use the report preload");
  assert.ok(mainSrc.includes('ipcMain.handle("rep:open-report"'), "the open-report IPC handler must exist");
  assert.ok(mainSrc.includes('ipcMain.handle("rep:submit"'), "the submit IPC handler must exist");
  assert.ok(mainSrc.includes('ipcMain.handle("rep:cancel"'), "the cancel IPC handler must exist");
  // Issue #74: the legacy-report management handlers and the existing-entry
  // lookup exist, and the submit handler no longer forwards a score.
  assert.ok(mainSrc.includes('ipcMain.handle("rep:withdraw-entry"'), "the withdraw handler must exist");
  assert.ok(mainSrc.includes('ipcMain.handle("rep:set-anonymous"'), "the anonymity-switch handler must exist");
  assert.ok(mainSrc.includes('refreshReportExisting()'), "the report window must look up the viewer's existing report");
  const submitStart = mainSrc.indexOf('ipcMain.handle("rep:submit"');
  const submitBlock = mainSrc.slice(submitStart, mainSrc.indexOf('ipcMain.handle("rep:cancel"'));
  assert.ok(!submitBlock.includes("score"), "the submit handler must never touch a score (issue #74)");
  // The submit handler must require a NAVCOM session (the draft contract
  // refuses API keys) and prompt a signed-out player.
  assert.ok(submitBlock.includes("METHOD_NAVCOM"), "submit must check for a NAVCOM session");
  assert.ok(submitBlock.includes("Sign in with NAVCOM-ID"), "a signed-out player must be prompted to sign in");
  // The credential is read from the auth session in the main process only;
  // no renderer payload carries it.
  assert.ok(submitBlock.includes("authSessionCtl.credential()"), "the credential must come from the auth session");
  assert.ok(!/console\.(log|error|warn|info)/.test(submitBlock), "the submit block must not log");
  console.log("main.js: report window wiring: ok");
}

// --- main.js: issue #74 review fixes (vm slice) -----------------------------
// Covers the review findings:
// - the existing-entry lookup is discarded when the target or the signed-in
//   account changed while the request was in flight, and the loaded entry
//   is remembered in main;
// - repManageEntry accepts ONLY the entry id main itself loaded (a
//   renderer-supplied or guessed id is refused);
// - repOpenReportHandler clears the previous existing-report state when
//   the window reopens for another target AND pushes the window-reuse
//   reset (hud:report-reset) so the reused window cannot show or submit
//   the previous target's report (review round 2);
// - a manage/submit against a changed account (sign-out) also resets the
//   window instead of leaving the old state visible.
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  function slice(startMarker, endMarker) {
    const s = mainSrc.indexOf(startMarker);
    assert.ok(s !== -1, "slice anchor must exist: " + startMarker.slice(0, 40));
    const e = mainSrc.indexOf(endMarker, s);
    assert.ok(e !== -1, "slice end anchor must exist: " + endMarker.slice(0, 40));
    return mainSrc.slice(s, e);
  }
  const combined = [
    slice("function clearReportExisting()", "// Open the report window"),
    slice("async function refreshReportExisting()", "// The report target carried by"),
    slice("function repOpenReportHandler(", 'ipcMain.handle("rep:open-report"'),
    slice('ipcMain.handle("rep:submit"', 'ipcMain.handle("rep:cancel"'),
    slice("async function repManageEntry(", 'ipcMain.handle("rep:withdraw-entry"'),
  ].join("\n\n");

  const sent = [];
  let cred = "session_token_synthpilota_fixture_0001";
  let method = "navcom-id";
  let handle = "SynthPilotA";
  let myEntryImpl = null;
  let withdrawCalls = [];
  let anonCalls = [];
  let submitCalls = [];
  const handlers = {};
  const fakeClient = {
    myEntry: (opts) => {
      if (myEntryImpl) return myEntryImpl(opts);
      return Promise.resolve({ ok: true, state: "ok", entry: null });
    },
    submit: (opts) => { submitCalls.push(opts); return Promise.resolve({ ok: true, state: "ok", message: "Report submitted.", entry: null }); },
    withdrawEntry: (opts) => { withdrawCalls.push(opts); return Promise.resolve({ ok: true, state: "ok", message: "Report withdrawn.", entry: null }); },
    setEntryAnonymous: (opts) => { anonCalls.push(opts); return Promise.resolve({ ok: true, state: "ok", message: "Report switched.", entry: null }); },
    invalidateTarget: () => 0,
  };
  const reportWindow = { isDestroyed: () => false, webContents: { send: (ch, p) => sent.push([ch, p]) }, show: () => {} };
  const sandbox = {
    console,
    authSession: { METHOD_NONE: "none", METHOD_NAVCOM: "navcom-id" },
    authSessionCtl: {
      credential: () => cred,
      account: () => ({ method, signedIn: method === "navcom-id", handle: "SynthPilotA" }),
    },
    reputationReportsClient: () => fakeClient,
    authAccountPayload: () => ({ method, signedIn: method !== "none", handle }),
    handlers,
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
    reportWindow,
    pendingReportTarget: null,
    reportExisting: null,
    hudMode: "interact",
    auxiliaryWindowVisibility: () => false,
    createReportWindow: () => reportWindow,
    pushReportCatalog: () => {},
    pushReportAccount: () => {},
  };
  vm.createContext(sandbox);
  vm.runInContext(combined, sandbox);
  vm.runInContext(
    "this.refreshReportExisting = refreshReportExisting;"
    + "this.repOpenReportHandler = repOpenReportHandler;"
    + "this.repManageEntry = repManageEntry;"
    + "this.submitHandler = handlers['rep:submit'];"
    + "this.__state = () => ({ pendingReportTarget, reportExisting });",
    sandbox,
  );

  (async () => {
    // 1. Normal load: the entry main loads is remembered and pushed.
    myEntryImpl = () => Promise.resolve({ ok: true, state: "ok", entry: { entryId: "e-1", anonymous: false, tagIds: ["helpful"] } });
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotA", display: "SynthPilotA" };
    await sandbox.refreshReportExisting();
    const st1 = sandbox.__state();
    assert.ok(st1.reportExisting, "the loaded entry must be remembered in main");
    assert.strictEqual(st1.reportExisting.entryId, "e-1");
    assert.strictEqual(st1.reportExisting.token, cred, "the remembered entry carries the session it was loaded with");
    const pushed = sent.filter((s) => s[0] === "hud:report-existing");
    assert.strictEqual(pushed.length, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(pushed[0][1])), { entryId: "e-1", anonymous: false, tags: ["helpful"] });

    // 2. Stale lookup: the target changes while the request is in flight;
    //    the late answer is discarded and nothing is pushed.
    sent.length = 0;
    sandbox.reportExisting = null;
    let resolveLate = null;
    myEntryImpl = () => new Promise((r) => { resolveLate = r; });
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotA", display: "SynthPilotA" };
    const late = sandbox.refreshReportExisting();
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotB", display: "SynthPilotB" };
    resolveLate({ ok: true, state: "ok", entry: { entryId: "e-stale", anonymous: false, tagIds: [] } });
    await late;
    assert.strictEqual(sandbox.__state().reportExisting, null, "a late answer for an old target is discarded");
    assert.strictEqual(sent.filter((s) => s[0] === "hud:report-existing").length, 0, "a stale answer is never pushed");

    // 3. Stale lookup: the account changes (sign-out) mid-request.
    sent.length = 0;
    myEntryImpl = () => new Promise((r) => { resolveLate = r; });
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotB", display: "SynthPilotB" };
    const late2 = sandbox.refreshReportExisting();
    cred = "";
    resolveLate({ ok: true, state: "ok", entry: { entryId: "e-stale2", anonymous: false, tagIds: [] } });
    await late2;
    assert.strictEqual(sandbox.__state().reportExisting, null, "a late answer after sign-out is discarded");
    assert.strictEqual(sent.filter((s) => s[0] === "hud:report-existing").length, 0, "no push after sign-out");
    cred = "session_token_synthpilota_fixture_0001";

    // 4. repManageEntry refuses a renderer-supplied id main never loaded.
    sent.length = 0;
    withdrawCalls = [];
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotB", display: "SynthPilotB" };
    sandbox.reportExisting = null;
    const refused = await sandbox.repManageEntry("withdraw", { entryId: "e-guessed" });
    assert.strictEqual(refused.ok, false, "an id main did not load must be refused");
    assert.strictEqual(refused.error, "invalid");
    assert.strictEqual(withdrawCalls.length, 0, "a refused manage call must never reach the API client");

    // 5. repManageEntry accepts exactly the loaded id and clears state on
    //    a successful withdrawal.
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotB", token: cred, account: "navcom-id/synthpilota" };
    withdrawCalls = [];
    const okRes = await sandbox.repManageEntry("withdraw", { entryId: "e-1" });
    assert.strictEqual(okRes.ok, true, "the loaded id must be accepted");
    assert.strictEqual(withdrawCalls.length, 1);
    assert.strictEqual(withdrawCalls[0].entryId, "e-1");
    assert.strictEqual(withdrawCalls[0].token, cred, "the credential comes from the main-process session");
    assert.strictEqual(sandbox.__state().pendingReportTarget, null, "a withdrawn report clears the pending target");
    assert.strictEqual(sandbox.__state().reportExisting, null, "a withdrawn report clears the remembered entry");

    // 6. repManageEntry refuses when the session changed since the load.
    cred = "session_token_synthpilota_fixture_0002";
    withdrawCalls = [];
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotB", display: "SynthPilotB" };
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotB", token: "session_token_synthpilota_fixture_0001", account: "navcom-id/synthpilota" };
    const stale = await sandbox.repManageEntry("withdraw", { entryId: "e-1" });
    assert.strictEqual(stale.ok, false, "an entry loaded under an old session must not be managed");
    assert.strictEqual(withdrawCalls.length, 0);

    // 7. Reopening the window for another target clears the old state AND
    //    tells the reused window to reset (hud:report-reset), so nothing
    //    from the previous report stays visible or submittable.
    cred = "session_token_synthpilota_fixture_0001";
    myEntryImpl = () => Promise.resolve({ ok: true, state: "ok", entry: null });
    sent.length = 0;
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotB", display: "SynthPilotB" };
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotB", token: cred, account: "navcom-id/synthpilota" };
    const opened = sandbox.repOpenReportHandler(null, { type: "citizen", id: "SynthPilotC", display: "SynthPilotC" });
    assert.strictEqual(opened.ok, true);
    assert.strictEqual(sandbox.__state().reportExisting, null, "reopening for another target clears the remembered entry");
    assert.strictEqual(sandbox.__state().pendingReportTarget.id, "SynthPilotC");
    const resets = sent.filter((s) => s[0] === "hud:report-reset");
    assert.strictEqual(resets.length, 1, "every reopen pushes the window-reuse reset (the window is reused)");

    // 8. Reopening for the SAME target also resets: a previous submit's
    //    prefilled tags must not linger as an accidental resend.
    sent.length = 0;
    sandbox.repOpenReportHandler(null, { type: "citizen", id: "SynthPilotC", display: "SynthPilotC" });
    assert.strictEqual(sent.filter((s) => s[0] === "hud:report-reset").length, 1, "a reopen of the same target still resets the reused window");

    // 9. A manage call after the account changed (sign-out) is refused AND
    //    resets the window: the previous account's report never stays
    //    visible (review round 2).
    sent.length = 0;
    cred = "";
    method = "none";
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotC", display: "SynthPilotC" };
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotC", token: "session_token_synthpilota_fixture_0001", account: "navcom-id/synthpilota" };
    withdrawCalls = [];
    const signedOut = await sandbox.repManageEntry("withdraw", { entryId: "e-1" });
    assert.strictEqual(signedOut.ok, false, "a signed-out manage call must be refused");
    assert.strictEqual(signedOut.error, "sign-in");
    assert.strictEqual(withdrawCalls.length, 0, "no API call after sign-out");
    assert.strictEqual(sandbox.__state().reportExisting, null, "the remembered entry is cleared on the account change");
    assert.strictEqual(sent.filter((s) => s[0] === "hud:report-reset").length, 1, "the reused window is reset when the account changed");
    cred = "session_token_synthpilota_fixture_0001";
    method = "navcom-id";

    // --- review round 3 ---
    // 10. A direct switch to ANOTHER NAVCOM-ID account whose credential
    //     happens to match (or a switch that kept the same token) must NOT
    //     let the old account's loaded state ride: repManageEntry refuses
    //     a record whose account fingerprint differs, before any API call.
    sent.length = 0;
    cred = "session_token_shared_fixture_0003";
    method = "navcom-id";
    handle = "SynthPilotB";
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotC", display: "SynthPilotC" };
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotC", token: cred, account: "navcom-id/synthpilota" };
    withdrawCalls = [];
    const switched = await sandbox.repManageEntry("withdraw", { entryId: "e-1" });
    assert.strictEqual(switched.ok, false, "a record loaded by another account must not be managed");
    assert.strictEqual(switched.error, "invalid");
    assert.strictEqual(withdrawCalls.length, 0, "a cross-account manage call never reaches the API client");
    // The same record IS accepted once the same account signs back in.
    handle = "SynthPilotA";
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotC", token: cred, account: "navcom-id/synthpilota" };
    withdrawCalls = [];
    const sameAccount = await sandbox.repManageEntry("withdraw", { entryId: "e-1" });
    assert.strictEqual(sameAccount.ok, true, "the loading account manages its own record");
    handle = "SynthPilotA";

    // 11. rep:submit refuses a prefilled/loaded state that belongs to a
    //     DIFFERENT account before any API call, clears it and resets the
    //     window (the previous account's tags can never ride into this
    //     account's submit).
    sent.length = 0;
    cred = "session_token_shared_fixture_0003";
    handle = "SynthPilotB";
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotC", display: "SynthPilotC" };
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotC", token: cred, account: "navcom-id/synthpilota" };
    submitCalls = [];
    const refusedSubmit = await sandbox.submitHandler(null, { tagIds: ["helpful"] });
    assert.strictEqual(refusedSubmit.ok, false, "a submit for another account's loaded state must be refused");
    assert.strictEqual(refusedSubmit.error, "invalid");
    assert.strictEqual(submitCalls.length, 0, "the refused submit must never reach the API client");
    assert.strictEqual(sandbox.__state().reportExisting, null, "the cross-account state is cleared");
    assert.strictEqual(sent.filter((s) => s[0] === "hud:report-reset").length, 1, "the window is reset after the cross-account refusal");

    // 12. rep:submit ACCEPTS the same account's own loaded state (the
    //     fingerprint matches): the tags are sent for the pending target.
    cred = "session_token_shared_fixture_0003";
    handle = "SynthPilotB";
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotC", display: "SynthPilotC" };
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotC", token: cred, account: "navcom-id/synthpilotb" };
    submitCalls = [];
    const ownSubmit = await sandbox.submitHandler(null, { tagIds: ["helpful"], anonymous: false });
    assert.strictEqual(ownSubmit.ok, true, "the loading account submits its own report");
    assert.strictEqual(submitCalls.length, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(submitCalls[0])), {
      token: cred,
      targetType: "citizen",
      targetId: "SynthPilotC",
      tagIds: ["helpful"],
      anonymous: false,
    });

    // 13. A late lookup answer that arrives after a DIRECT account switch
    //     (same credential, different account) is discarded: the answer is
    //     stamped with the account fingerprint it was made for.
    sent.length = 0;
    cred = "session_token_shared_fixture_0003";
    handle = "SynthPilotA";
    method = "navcom-id";
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotC", display: "SynthPilotC" };
    sandbox.reportExisting = null;
    let resolveLate3 = null;
    myEntryImpl = () => new Promise((r) => { resolveLate3 = r; });
    const late3 = sandbox.refreshReportExisting();
    handle = "SynthPilotB"; // the account changed while the request was in flight
    resolveLate3({ ok: true, state: "ok", entry: { entryId: "e-stale3", anonymous: false, tagIds: [] } });
    await late3;
    assert.strictEqual(sandbox.__state().reportExisting, null, "a late answer across a direct account switch is discarded");
    assert.strictEqual(sent.filter((s) => s[0] === "hud:report-existing").length, 0, "the stale answer is never pushed");
    handle = "SynthPilotA";

    // 14. A late lookup answer for the SAME account after a target change
    //     is still discarded (the round-2 guard keeps working alongside
    //     the fingerprint).
    sent.length = 0;
    myEntryImpl = () => new Promise((r) => { resolveLate3 = r; });
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotC", display: "SynthPilotC" };
    sandbox.reportExisting = null;
    const late4 = sandbox.refreshReportExisting();
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotD", display: "SynthPilotD" };
    resolveLate3({ ok: true, state: "ok", entry: { entryId: "e-stale4", anonymous: false, tagIds: [] } });
    await late4;
    assert.strictEqual(sandbox.__state().reportExisting, null, "a late answer for an old target is discarded (fingerprint path intact)");

    // 15. A switch to an API KEY account also refuses the previous
    //     NAVCOM-loaded state before any API call (review round 3 named
    //     this case explicitly). The API key is not a NAVCOM session, so
    //     the sign-in gate refuses first - the key never touches the
    //     reputation API, the loaded state is cleared and the window is
    //     reset so the previous account's report cannot stay visible.
    sent.length = 0;
    method = "api-key";
    cred = "shk_synthetic_fixture_key_0001";
    handle = "";
    sandbox.pendingReportTarget = { type: "citizen", id: "SynthPilotC", display: "SynthPilotC" };
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotC", token: cred, account: "navcom-id/synthpilota" };
    withdrawCalls = [];
    anonCalls = [];
    const keyWithdraw = await sandbox.repManageEntry("withdraw", { entryId: "e-1" });
    assert.strictEqual(keyWithdraw.ok, false, "an API-key account must not manage a NAVCOM-loaded report");
    assert.strictEqual(withdrawCalls.length, 0, "the cross-method manage call never reaches the API client");
    assert.strictEqual(anonCalls.length, 0, "the cross-method manage call never reaches the API client");
    assert.strictEqual(sandbox.__state().reportExisting, null, "the cross-method loaded state is cleared");
    assert.strictEqual(sent.filter((s) => s[0] === "hud:report-reset").length, 1, "the window is reset after the cross-method refusal");
    submitCalls = [];
    sandbox.reportExisting = { entryId: "e-1", type: "citizen", id: "SynthPilotC", token: cred, account: "navcom-id/synthpilota" };
    const keySubmit = await sandbox.submitHandler(null, { tagIds: ["helpful"] });
    assert.strictEqual(keySubmit.ok, false, "an API-key account must not submit a NAVCOM-loaded report state");
    assert.strictEqual(submitCalls.length, 0, "the cross-method submit never reaches the API client");
    assert.strictEqual(sandbox.__state().reportExisting, null, "the cross-method state is cleared");
    method = "navcom-id";
    cred = "session_token_shared_fixture_0003";
    handle = "SynthPilotA";

    myEntryImpl = null;
    console.log("main.js: issue #74 review fixes (stale lookups, loaded-id gate, reopen clears, reuse reset, account fingerprint, api-key switch): ok");
  })().then(() => {}, (err) => { console.error(err); process.exit(1); });

  // Source gates for the review fixes.
  assert.ok(mainSrc.includes("reportExisting.entryId !== entryId"), "the manage handlers must accept only the loaded entry id");
  assert.ok(mainSrc.includes("reportExisting.token !== cred"), "the manage handlers must re-check the session they loaded with");
  assert.ok(mainSrc.includes("curCred !== lookupToken"), "the existing-report lookup must be discarded on an account change");
  assert.ok(mainSrc.includes("pendingReportTarget.id !== lookupId"), "the existing-report lookup must be discarded on a target change");
  assert.ok(mainSrc.includes("clearReportExisting();"), "state must be cleared on cancel, withdraw and reopen");
  // Review round 2: the reused window is reset on every reopen and on
  // account changes.
  assert.ok(mainSrc.includes('send("hud:report-reset"'), "the window-reuse reset must be pushed to the renderer");
  assert.ok(mainSrc.includes("function pushReportReset()"), "the reset push must be a named function");
  // Review round 3: every account change resets the reused report window
  // at the single convergence point (onAuthChanged), and the loaded
  // existing-report record carries the loading account's fingerprint.
  assert.ok(mainSrc.includes("function reportAccountFingerprint()"), "the account fingerprint helper must exist");
  assert.ok(mainSrc.includes("reportExisting.account !== reportAccountFingerprint()"), "the manage/submit handlers must reject a record loaded by another account");
  const authFnStart = mainSrc.indexOf("function onAuthChanged(");
  assert.ok(authFnStart !== -1, "onAuthChanged must exist");
  const authFnBlock = mainSrc.slice(authFnStart, mainSrc.indexOf("// HUD-3: load the persisted contacts widget settings", authFnStart));
  assert.ok(authFnBlock.includes("pushReportReset()"), "every account change resets the report window");
  assert.ok(authFnBlock.includes("clearReportExisting()"), "every account change clears the existing-report state");
}

// --- report-preload.js: the narrow bridge -----------------------------------
{
  const preloadSrc = fs.readFileSync(path.join(root, "src", "preload", "report-preload.js"), "utf8");
  let exposed = null;
  const invokes = [];
  const subs = [];
  const sandbox = {
    require: (name) => {
      if (name === "electron") {
        return {
          contextBridge: { exposeInMainWorld: (key, api) => { if (key === "sentryHudReport") exposed = api; } },
          ipcRenderer: {
            on: (channel, cb) => { subs.push([channel, cb]); },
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
  assert.ok(exposed && typeof exposed.submit === "function");
  assert.deepStrictEqual(Object.keys(exposed), ["onCatalog", "onAccount", "onResult", "onExistingReport", "onResetReport", "submit", "withdraw", "setAnonymous", "cancel"]);
  exposed.submit({ tagIds: ["helpful"], anonymous: false });
  // Issue #74: the management calls carry the pushed entry id only - no
  // score, no tags.
  exposed.withdraw({ entryId: "e-legacy" });
  exposed.setAnonymous({ entryId: "e-legacy", anonymous: true });
  exposed.cancel();
  assert.strictEqual(invokes.length, 4);
  assert.strictEqual(invokes[0][0], "rep:submit");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(invokes[0][1])), { tagIds: ["helpful"], anonymous: false });
  assert.strictEqual(invokes[1][0], "rep:withdraw-entry");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(invokes[1][1])), { entryId: "e-legacy" });
  assert.strictEqual(invokes[2][0], "rep:set-anonymous");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(invokes[2][1])), { entryId: "e-legacy", anonymous: true });
  assert.strictEqual(invokes[3][0], "rep:cancel");
  // The subscribe channels: the known ones plus the existing-report push
  // and the window-reuse reset push (issue #74 review fix).
  exposed.onCatalog(() => {});
  exposed.onAccount(() => {});
  exposed.onResult(() => {});
  exposed.onExistingReport(() => {});
  exposed.onResetReport(() => {});
  assert.deepStrictEqual(subs.map((s) => s[0]), ["hud:report-catalog", "hud:report-account", "hud:report-result", "hud:report-existing", "hud:report-reset"]);
  // The reset push reaches the renderer callback with an empty payload.
  let resetSeen = null;
  exposed.onResetReport((p) => { resetSeen = p; });
  const resetSub = subs[subs.length - 1];
  assert.strictEqual(resetSub[0], "hud:report-reset");
  resetSub[1]({}, {});
  assert.deepStrictEqual(JSON.parse(JSON.stringify(resetSeen)), {});
  console.log("report-preload.js: narrow bridge: ok");
}

// --- report.js: the form logic (vm slice) -----------------------------------
{
  const reportSrc = fs.readFileSync(path.join(root, "src", "renderer", "report.js"), "utf8");
  function el(id) {
    return {
      id,
      hidden: true,
      value: "",
      checked: false,
      disabled: false,
      textContent: "",
      className: "",
      children: [],
      attrs: {},
      listeners: {},
      classList: {
        _set: {},
        toggle(name, on) { this._set[name] = Boolean(on); },
      },
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      fire(type, event) { (this.listeners[type] || []).forEach((cb) => cb(event)); },
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k] || null; },
      appendChild(child) { this.children.push(child); },
    };
  }
  const targetEl = el("rep-target");
  const unavailableEl = el("rep-unavailable");
  const signInPromptEl = el("rep-signin-prompt");
  const conductEl = el("rep-conduct-tags");
  const playstyleEl = el("rep-playstyle-tags");
  const anonEl = el("rep-anonymous");
  const resultEl = el("rep-result");
  const submitBtn = el("rep-submit");
  const cancelBtn = el("rep-cancel");
  // Issue #74: the legacy-report management section.
  const manageSectionEl = el("rep-manage");
  const withdrawBtn = el("rep-withdraw");
  const manageAnonEl = el("rep-manage-anon");
  const els = {
    "rep-target": targetEl, "rep-unavailable": unavailableEl, "rep-signin-prompt": signInPromptEl,
    "rep-conduct-tags": conductEl, "rep-playstyle-tags": playstyleEl, "rep-anonymous": anonEl,
    "rep-result": resultEl, "rep-submit": submitBtn, "rep-cancel": cancelBtn,
    "rep-manage": manageSectionEl, "rep-withdraw": withdrawBtn, "rep-manage-anon": manageAnonEl,
  };
  let catalogHandler = null;
  let accountHandler = null;
  let resultHandler = null;
  let existingHandler = null;
  let submits = [];
  let withdraws = 0;
  let switches = [];
  let cancels = 0;
  const sandbox = {
    window: {
      sentryHudReport: {
        onCatalog: (cb) => { catalogHandler = cb; },
        onAccount: (cb) => { accountHandler = cb; },
        onResult: (cb) => { resultHandler = cb; },
        onExistingReport: (cb) => { existingHandler = cb; },
        submit: (form) => { submits.push(form); return Promise.resolve({ ok: true, message: "Report submitted." }); },
        withdraw: (opts) => { withdraws += 1; withdrawsArgs = opts; return Promise.resolve({ ok: true, message: "Report withdrawn." }); },
        setAnonymous: (opts) => { switches.push(opts); return Promise.resolve({ ok: true, message: "Report switched." }); },
        cancel: () => { cancels += 1; return Promise.resolve({ ok: true }); },
      },
    },
    document: {
      getElementById: (id) => els[id] || null,
      createElement: (tag) => el("created-" + tag),
    },
    Promise,
    console,
  };
  let withdrawsArgs = null;
  vm.createContext(sandbox);
  vm.runInContext(reportSrc, sandbox);

  // Initial state: signed out -> submit disabled, sign-in prompt hidden
  // until an account arrives; no existing report section.
  assert.strictEqual(submitBtn.disabled, true, "a signed-out player cannot submit");
  assert.strictEqual(manageSectionEl.hidden, true, "no existing-report section before a report is known");

  // The catalog arrives: conduct + playstyle chips are built.
  catalogHandler({ tags: CATALOG_BODY.tags, available: true, reason: "" });
  assert.strictEqual(conductEl.children.length, 2, "two conduct chips");
  assert.strictEqual(playstyleEl.children.length, 2, "two playstyle chips");

  // The account arrives (NAVCOM session): submit enabled.
  accountHandler({ method: "navcom-id", signedIn: true, handle: "SynthPilotA" });
  assert.strictEqual(submitBtn.disabled, false, "a signed-in player can submit");
  assert.strictEqual(signInPromptEl.hidden, true);

  // Select tags and submit. Issue #74: the form carries NO score.
  conductEl.children[0].fire("click"); // helpful
  playstyleEl.children[0].fire("click"); // pvp
  submitBtn.fire("click");
  assert.strictEqual(submits.length, 1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(submits[0])), { tagIds: ["helpful", "pvp"], anonymous: false });

  // Issue #74: submitting a NEW report with no tags is refused locally
  // with a clear message; the in-flight guard from the previous submit is
  // cleared by draining the microtask queue first.
  submits = [];
  const drain = Promise.resolve();
  _pending.push(drain.then(() => {
    submitBtn.fire("click");
    assert.strictEqual(submits.length, 0, "a tagless report must not be submitted");
    assert.strictEqual(resultEl.hidden, false, "the refusal must show");
    assert.ok(/tag/i.test(resultEl.textContent), "the refusal must name the missing tags");

    // The sign-in prompt path: an API-key account cannot submit.
    accountHandler({ method: "api-key", signedIn: true, handle: "" });
    assert.strictEqual(submitBtn.disabled, true, "an API key cannot submit (NAVCOM session only)");
    assert.strictEqual(signInPromptEl.hidden, false, "the sign-in prompt shows for a non-session account");

    // The unavailable path: the flag-off catalog disables submit.
    accountHandler({ method: "navcom-id", signedIn: true, handle: "SynthPilotA" });
    catalogHandler({ tags: [], available: false, reason: "Public reputation is not available yet." });
    assert.strictEqual(submitBtn.disabled, true, "flag off disables the report actions");
    assert.strictEqual(unavailableEl.hidden, false);

    // Cancel routes through the bridge.
    cancelBtn.fire("click");
    assert.strictEqual(cancels, 1);

    // A pushed result is shown.
    resultHandler({ ok: false, state: "rate-limited", message: "Too many reports. Try again." });
    assert.strictEqual(resultEl.hidden, false);
    assert.ok(resultEl.textContent.includes("Too many reports"));
    console.log("report.js: form logic: ok");
  }));
}

// --- report.js: the legacy-report management section (issue #74) -------------
const managePromise = (async () => {
  const reportSrc = fs.readFileSync(path.join(root, "src", "renderer", "report.js"), "utf8");
  function el(id) {
    return {
      id,
      hidden: true,
      value: "",
      checked: false,
      disabled: false,
      textContent: "",
      className: "",
      children: [],
      attrs: {},
      listeners: {},
      classList: {
        _set: {},
        toggle(name, on) { this._set[name] = Boolean(on); },
      },
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      fire(type, event) { (this.listeners[type] || []).forEach((cb) => cb(event)); },
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k] || null; },
      appendChild(child) { this.children.push(child); },
    };
  }
  const els = {};
  for (const id of ["rep-target", "rep-unavailable", "rep-signin-prompt", "rep-conduct-tags",
    "rep-playstyle-tags", "rep-anonymous", "rep-result", "rep-submit", "rep-cancel",
    "rep-manage", "rep-withdraw", "rep-manage-anon"]) {
    els[id] = el(id);
  }
  let catalogHandler = null;
  let accountHandler = null;
  let existingHandler = null;
  let resetHandler = null;
  let resultHandler = null;
  let submits = [];
  let withdrawArgs = [];
  let switchArgs = [];
  const sandbox = {
    window: {
      sentryHudReport: {
        onCatalog: (cb) => { catalogHandler = cb; },
        onAccount: (cb) => { accountHandler = cb; },
        onResult: (cb) => { resultHandler = cb; },
        onExistingReport: (cb) => { existingHandler = cb; },
        onResetReport: (cb) => { resetHandler = cb; },
        submit: (form) => { submits.push(form); return Promise.resolve({ ok: true, message: "Report submitted." }); },
        withdraw: (opts) => { withdrawArgs.push(opts); return Promise.resolve({ ok: true, message: "Report withdrawn." }); },
        setAnonymous: (opts) => { switchArgs.push(opts); return Promise.resolve({ ok: true, message: "Report switched." }); },
        cancel: () => Promise.resolve({ ok: true }),
      },
    },
    document: {
      getElementById: (id) => els[id] || null,
      createElement: (tag) => el("created-" + tag),
    },
    Promise,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(reportSrc, sandbox);

  const manageSectionEl = els["rep-manage"];
  const withdrawBtn = els["rep-withdraw"];
  const manageAnonEl = els["rep-manage-anon"];
  const conductEl = els["rep-conduct-tags"];
  const playstyleEl = els["rep-playstyle-tags"];
  const resultEl = els["rep-result"];
  const submitBtn = els["rep-submit"];
  const anonEl = els["rep-anonymous"];

  // Signed in, catalog loaded, then the main process pushes the viewer's
  // existing legacy report (no tags, and NO score anywhere in the payload).
  accountHandler({ method: "navcom-id", signedIn: true, handle: "SynthPilotA" });
  catalogHandler({ tags: CATALOG_BODY.tags, available: true, reason: "" });
  existingHandler({ entryId: "e-legacy", anonymous: true, tags: [] });
  assert.strictEqual(manageSectionEl.hidden, false, "the management section shows for an existing report");
  assert.strictEqual(manageAnonEl.checked, true, "the existing anonymity state is reflected");

  // Withdraw works without adding a tag and carries only the entry id.
  // (The bridge calls resolve asynchronously; drain before asserting. The
  // stubs' resolve callbacks run BEFORE the next drain, so one drain is
  // enough for the call itself.)
  withdrawBtn.fire("click");
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(withdrawArgs.length, 1, "withdraw must route through the bridge");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(withdrawArgs[0])), { entryId: "e-legacy" });

  // The anonymous switch carries the entry id and the checkbox state only.
  // (The stubs succeed, so the successful withdraw has already hidden the
  // section and cleared the existing state by the time this runs; re-push
  // the existing report first, then switch.)
  existingHandler({ entryId: "e-legacy", anonymous: true, tags: [] });
  manageAnonEl.checked = false;
  manageAnonEl.fire("change");
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(switchArgs.length, 1, "the anonymity switch must route through the bridge");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(switchArgs[0])), { entryId: "e-legacy", anonymous: false });

  // Prefill: an existing report's tags show as selected chips (its old
  // number is never in the payload, so never shown). Unknown ids ignored.
  existingHandler({ entryId: "e-2", anonymous: false, tags: ["helpful", "not-in-catalog"] });
  assert.strictEqual(manageSectionEl.hidden, false);
  let selectedCount = 0;
  for (const chip of conductEl.children.concat(playstyleEl.children)) {
    if (chip.getAttribute("data-selected") === "true") selectedCount += 1;
  }
  assert.strictEqual(selectedCount, 1, "only the known tag is prefilled");

  // A signed-out viewer never sees the management section.
  accountHandler({ method: "none", signedIn: false, handle: "" });
  assert.strictEqual(manageSectionEl.hidden, true, "signing out hides the management section");

  // Issue #74 (review round 2): the window is REUSED across targets and
  // account changes. The pushed reset (hud:report-reset) must clear the
  // previous report's management state AND its prefilled tags, so a submit
  // for the new target can never carry the old report's tags.
  accountHandler({ method: "navcom-id", signedIn: true, handle: "SynthPilotA" });
  catalogHandler({ tags: CATALOG_BODY.tags, available: true, reason: "" });
  existingHandler({ entryId: "e-2", anonymous: true, tags: ["helpful", "pvp"] });
  assert.strictEqual(manageSectionEl.hidden, false, "the existing report shows again for the reloaded catalog");
  anonEl.checked = true;
  resetHandler({});
  assert.strictEqual(manageSectionEl.hidden, true, "the reset hides the previous report's management section");
  assert.strictEqual(existingHandler && manageAnonEl.checked, false, "the reset clears the previous anonymity state");
  let selectedAfterReset = 0;
  for (const chip of conductEl.children.concat(playstyleEl.children)) {
    if (chip.getAttribute("data-selected") === "true") selectedAfterReset += 1;
  }
  assert.strictEqual(selectedAfterReset, 0, "the reset clears the tags prefilled from the previous report");
  assert.strictEqual(anonEl.checked, false, "the reset clears the anonymous checkbox");
  assert.strictEqual(resultEl.hidden, true, "the reset clears the result notice");
  // And a submit after the reset refuses: the previous report's tags are
  // not carried into the new target's request.
  submits = [];
  submitBtn.fire("click");
  assert.strictEqual(submits.length, 0, "after a reset a tagless submit must be refused, never resend the old tags");
  assert.ok(/tag/i.test(resultEl.textContent), "the refusal must name the missing tags");
  console.log("report.js: legacy management section + window-reuse reset: ok");
})();
_pending.push(managePromise);

// --- overlay.js: the report action (interact mode, confirmed tag only) ------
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
      setAttribute() {},
    };
  }
  const grid = el("hud-grid");
  const badge = el("hud-mode-badge");
  const done = el("hud-done");
  const accountEl = el("hud-account");
  const repOpenEl = el("hud-rep-open");
  let modeHandler = null;
  let tagsHandler = null;
  let opens = [];
  const ui = { render: () => 0 };
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ui },
      sentryHud: {
        onTags: (cb) => { tagsHandler = cb; },
        onWidgetSettings: () => {},
        onMode: (cb) => { modeHandler = cb; },
        onAccount: () => {},
        onDeviceSignIn: () => {},
        exitInteract: () => Promise.resolve({ mode: "play" }),
        openReport: (target) => { opens.push(target); return Promise.resolve({ ok: true }); },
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
        return null;
      },
    },
    console,
  };
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // No tags yet: the action stays hidden even in interact mode.
  modeHandler("interact");
  assert.strictEqual(repOpenEl.hidden, true, "no contact tag means no report action");

  // A ready (confirmed) tag shows the action.
  tagsHandler({ tags: [{ id: "t1", display: "SynthPilotA", x: 0.3, y: 0.4, state: "ready", lines: [] }] });
  assert.strictEqual(repOpenEl.hidden, false, "a confirmed tag offers the report action");

  // Clicking it opens the report window for that contact (through the
  // main process).
  repOpenEl.fire("click");
  assert.strictEqual(opens.length, 1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(opens[0])), { type: "citizen", id: "SynthPilotA", display: "SynthPilotA" });

  // Play mode hides the action (the report window is interact-mode only).
  modeHandler("play");
  assert.strictEqual(repOpenEl.hidden, true, "the report action is interact-mode only");

  // A non-ready tag (looking up) does not offer the action.
  modeHandler("interact");
  tagsHandler({ tags: [{ id: "t2", display: "SynthPilotB", x: 0.5, y: 0.5, state: "looking", lines: [] }] });
  assert.strictEqual(repOpenEl.hidden, true, "an unconfirmed tag does not offer the report action");
  console.log("overlay.js: report action: ok");
}

// --- citizen-fields.js: the reputation/tags extension point ------------------
{
  const mod = require(path.join(root, "src", "renderer", "citizen-fields.js"));
  const record = {
    profile: { display_name: "SynthPilotA", handle: "SynthPilotA" },
    metadata: {},
    memberships: [],
  };
  // Without a repView the reputation fields add nothing (basic lookups
  // keep working when reputation is not live).
  const plain = mod.infoLines({ record, fields: ["reputation", "tags"], repView: null });
  assert.strictEqual(plain.length, 0);
  // With a repView the score and top tags render.
  const lines = mod.infoLines({
    record,
    fields: ["reputation", "tags"],
    repView: {
      score: 62,
      quorumMet: true,
      conduct: [{ tag_id: "helpful", label: "Helpful", count: 3 }],
      playstyle: [{ tag_id: "pvp", label: "PvP-focused", count: 1 }],
    },
  });
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0].field, "reputation");
  assert.ok(lines[0].text.includes("62"));
  assert.strictEqual(lines[1].field, "tags");
  assert.ok(lines[1].text.includes("Helpful"));
  // Below quorum: no score, an honest "not enough ratings" line.
  const quorum = mod.infoLines({
    record,
    fields: ["reputation"],
    repView: { score: null, quorumMet: false, conduct: [], playstyle: [] },
  });
  assert.strictEqual(quorum.length, 1);
  assert.ok(quorum[0].text.includes("not enough ratings"));
  console.log("citizen-fields.js: reputation extension point: ok");
}

// --- contacts-settings.js: the field catalog carries the extension ----------
{
  const mod = require(path.join(root, "src", "main", "contacts-settings.js"));
  const ids = mod.FIELD_IDS;
  assert.ok(ids.indexOf("reputation") !== -1, "the reputation field must be in the picker catalog");
  assert.ok(ids.indexOf("tags") !== -1, "the tags field must be in the picker catalog");
  // The defaults are unchanged (basic lookups stay as they were).
  assert.deepStrictEqual(mod.DEFAULT_FIELDS, ["mainOrg"]);
  console.log("contacts-settings.js: reputation fields in the catalog: ok");
}

// --- overlay.html: the report action element exists --------------------------
{
  const html = fs.readFileSync(path.join(root, "src", "renderer", "overlay.html"), "utf8");
  assert.ok(html.includes('id="hud-rep-open"'), "the report action element must exist");
  assert.ok(/id="hud-rep-open"[^>]*hidden/.test(html), "the report action starts hidden");
  assert.ok(html.includes("Add reputation report"), "the action must be labelled");
  console.log("overlay.html: report action markup: ok");
}

// --- report.html: the form elements exist ------------------------------------
{
  const html = fs.readFileSync(path.join(root, "src", "renderer", "report.html"), "utf8");
  // Issue #74: the rep value field, its hint and its error element are GONE.
  assert.ok(!html.includes('id="rep-score"'), "the rep value input must be removed");
  assert.ok(!html.includes('id="rep-score-error"'), "the score error element must be removed");
  assert.ok(!html.includes("Rep value"), "the rep value heading must be removed");
  assert.ok(!html.includes("A whole number from 0"), "the old rep value hint must be removed");
  assert.ok(html.includes('id="rep-conduct-tags"'), "the conduct tag list must exist");
  assert.ok(html.includes('id="rep-playstyle-tags"'), "the playstyle tag list must exist");
  assert.ok(html.includes('id="rep-submit"'), "the submit button must exist");
  assert.ok(html.includes('id="rep-cancel"'), "the cancel button must exist");
  assert.ok(html.includes('id="rep-signin-prompt"'), "the sign-in prompt must exist");
  assert.ok(html.includes('id="rep-unavailable"'), "the unavailable notice must exist");
  // Issue #74: the updated conduct hint and the reputation disclaimer.
  assert.ok(html.includes("Community-reported conduct. SENTRY uses these tags to calculate the score. Some tags count more than others."), "the conduct hint must carry the new wording");
  assert.ok(html.includes("Tags shown here are community-reported opinions. Scores are calculated by SENTRY from the conduct tags in those reports. They are not verified by SENTRY and are not statements of fact about any player."), "the disclaimer must carry Legal's exact wording");
  // Issue #74: the legacy management section exists (hidden by default).
  assert.ok(html.includes('id="rep-manage"'), "the management section must exist");
  assert.ok(html.includes('id="rep-withdraw"'), "the withdraw button must exist");
  assert.ok(html.includes('id="rep-manage-anon"'), "the anonymity switch must exist");
  const scriptIdx = html.indexOf('<script src="report.js">');
  const btnIdx = html.indexOf('id="rep-submit"');
  assert.ok(scriptIdx > btnIdx, "report.js must load after the form elements");
  console.log("report.html: form markup: ok");
}

Promise.all(_pending).then(() => {
  console.log("# done " + path.basename(__filename));
}, (err) => {
  console.error(err);
  process.exit(1);
});