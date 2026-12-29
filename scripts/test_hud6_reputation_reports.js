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

  // Issue #74: legacy management of the viewer's own existing report.
  // myEntry tolerates score null / a stored number and never shows it;
  // withdraw DELETEs and switches anonymous with PUT { anonymous } only.
  {
    const fetch = mockFetch([
      // 1: myEntry GET (a legacy entry WITH a stored score)
      { status: 200, body: { entries: [{ entry_id: "e-legacy", visibility: "public", anonymous: false, score: 88, tag_ids: [] }] } },
      // 2: withdraw DELETE (no tags needed)
      { status: 200, body: { entry_id: "e-legacy", visibility: "public", anonymous: false, score: null, tag_ids: [] } },
      // 3: a second myEntry GET (an entry with NO score at all)
      { status: 200, body: { entries: [{ entry_id: "e-legacy", visibility: "public", anonymous: false, tag_ids: [] }] } },
      // 4: switch to anonymous PUT { anonymous }
      { status: 200, body: { entry_id: "e-legacy", visibility: "public", anonymous: true, tag_ids: [] } },
      // 5: switch back to named PUT { anonymous: false }
      { status: 200, body: { entry_id: "e-legacy", visibility: "public", anonymous: false, tag_ids: [] } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const base = { token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", entryId: "e-legacy" };
    const run = client.myEntry(base).then((look) => {
      assert.strictEqual(look.ok, true);
      assert.ok(look.entry, "the viewer's existing entry must be found");
      assert.strictEqual(look.entry.entryId, "e-legacy");
      // The stored score is tolerated but never part of what the window
      // may show: myEntry only feeds entryId/anonymous/tagIds to the UI.
      const get = fetch.calls[fetch.calls.length - 1];
      assert.ok(get.url.includes("/api/v1/reputation/target/citizen/SynthPilotA/entries"), "myEntry must read the target's entries");
      assert.strictEqual(get.init.method, "GET");
      return client.withdrawEntry(base);
    }).then((w) => {
      assert.strictEqual(w.ok, true);
      const del = fetch.calls[fetch.calls.length - 1];
      assert.strictEqual(del.init.method, "DELETE");
      assert.ok(del.url.includes("/entries/e-legacy"), "withdraw must target the viewer's own entry");
      assert.ok(!del.init.body, "withdraw sends no body (no tags, no score)");
      return client.myEntry(base);
    }).then(() => client.setEntryAnonymous({ ...base, anonymous: true })).then((sw) => {
      assert.strictEqual(sw.ok, true);
      const put = fetch.calls[fetch.calls.length - 1];
      assert.strictEqual(put.init.method, "PUT");
      assert.ok(put.url.includes("/entries/e-legacy"), "the switch must target the viewer's own entry");
      const body = JSON.parse(put.init.body);
      assert.deepStrictEqual(body, { anonymous: true }, "the switch body carries ONLY anonymous");
      return client.setEntryAnonymous({ ...base, anonymous: false });
    }).then((sw) => {
      assert.strictEqual(sw.ok, true);
      const put = fetch.calls[fetch.calls.length - 1];
      assert.deepStrictEqual(JSON.parse(put.init.body), { anonymous: false });
      console.log("client: legacy withdraw + anonymity switch: ok");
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
  assert.deepStrictEqual(Object.keys(exposed), ["onCatalog", "onAccount", "onResult", "onExistingReport", "submit", "withdraw", "setAnonymous", "cancel"]);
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
  // The subscribe channels: the three known ones plus the existing-report
  // push (issue #74).
  exposed.onCatalog(() => {});
  exposed.onAccount(() => {});
  exposed.onResult(() => {});
  exposed.onExistingReport(() => {});
  assert.deepStrictEqual(subs.map((s) => s[0]), ["hud:report-catalog", "hud:report-account", "hud:report-result", "hud:report-existing"]);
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
  console.log("report.js: legacy management section: ok");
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