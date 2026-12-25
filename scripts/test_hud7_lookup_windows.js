// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-7 (ticket 1418): citizen and org lookup windows in interact mode.
 *
 * Synthetic fixtures only (SynthPilotA/SynthPilotB handles, SYNTHORG org
 * SID, mocked API responses). Covers the acceptance criteria:
 * - citizen lookup: the public GET /api/v1/citizens/{handle} answer is
 *   shaped into display rows + a report target (no sign-in, no token),
 * - org lookup: the public GET /api/v1/orgs/{sid} answer is shaped into
 *   display rows (public fields only; a signed-in player sees no extra
 *   data because the signed-in extras come from signed-in-only routes the
 *   window never calls),
 * - search: the documented public GET /api/v1/search route feeds the
 *   results list (short queries never request),
 * - not found: 404 surfaces a clean "no public data" state, never a crash,
 * - rate limit: 429 Retry-After is honored (paced) and surfaced as an
 *   error state, never thrown,
 * - the lookup window is a step-4 auxiliary window (hidden outside
 *   interact mode; only the contacts widgets are shown there),
 * - "Add to contacts" saves one public identity locally (no server write),
 * - the report action routes through the step-6 entry point and is
 *   signed-in only,
 * - the narrow lookup preload bridge exposes only the documented surface.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const API_BASE = "https://sentry.wildknightsquadron.com";
const _pending = [];

// A tiny mocked fetch: a queue of scripted { status, body, headers } answers.
// Once the queue is exhausted the last answer repeats.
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

function citizenRecord(handle, extra) {
  return {
    profile: Object.assign({
      handle,
      display_name: handle === "SynthPilotA" ? "Synth Ace" : "Synth Two",
      title: "Flight Controller",
      enlisted: "2945",
      location: "Stanton",
      fluency: "English",
      memberships: [
        { organization_sid: "SYNTHORG", is_main: true, visibility: "public" },
        { organization_sid: "[HIDDEN]", visibility: "hidden" },
      ],
    }, extra && extra.profile),
    metadata: { is_stub: false },
  };
}

function orgRecord(sid, extra) {
  return {
    sid,
    profile: Object.assign({
      name: "Synth Org",
      status: "active",
      alliance: "None",
      org_type: "org",
      member_count: 42,
      enlisted: "2940",
      description: "A synthetic organization for tests.",
    }, extra && extra.profile),
    metadata: { is_stub: false },
  };
}

// --- org-lookup.js: the pure client ----------------------------------------
{
  const mod = require(path.join(root, "src", "main", "org-lookup.js"));

  // classifyOutcome mirrors the citizen client's rules.
  const headers = (map) => ({ get: (n) => (map[String(n).toLowerCase()] != null ? String(map[String(n).toLowerCase()]) : null) });
  assert.strictEqual(mod.classifyOutcome(200, orgRecord("SYNTHORG"), headers({})).kind, "ready");
  assert.strictEqual(mod.classifyOutcome(200, { metadata: { is_stub: true } }, headers({})).kind, "stub");
  assert.strictEqual(mod.classifyOutcome(404, {}, headers({})).kind, "not_found");
  assert.strictEqual(mod.classifyOutcome(429, {}, headers({ "retry-after": "5" })).retryAfterMs, 5000);
  assert.strictEqual(mod.classifyOutcome(500, {}, headers({})).kind, "retry");
  assert.strictEqual(mod.classifyOutcome(400, {}, headers({})).kind, "error");

  // The public path + User-Agent + no sign-in header.
  const fetch = mockFetch([
    { status: 200, body: orgRecord("SYNTHORG") },
  ]);
  const client = mod.createOrgLookup({ fetch, version: "9.9.9", base: API_BASE, sleep: () => Promise.resolve() });
  const res = client.lookup("SYNTHORG").then((r) => {
    assert.strictEqual(r.state, "ready");
    assert.strictEqual(r.record.profile.name, "Synth Org");
    assert.strictEqual(fetch.calls.length, 1);
    assert.ok(fetch.calls[0].url.endsWith("/api/v1/orgs/SYNTHORG"), "public org path: " + fetch.calls[0].url);
    assert.ok(fetch.calls[0].init.headers["User-Agent"].startsWith("SENTRY-HUD/9.9.9"), "User-Agent names the tool");
    assert.strictEqual(fetch.calls[0].init.headers.Authorization, undefined, "no sign-in header on a public lookup");
    assert.strictEqual(fetch.calls[0].init.method, "GET");
    console.log("org client: public path + User-Agent: ok");

    // Cache: a second lookup of the same SID makes no request.
    return client.lookup("synthorg").then(() => {
      assert.strictEqual(fetch.calls.length, 1, "cached answer served, no new request");

      // 404 remembered for the miss TTL.
      const f2 = mockFetch([{ status: 404, body: {} }]);
      const c2 = mod.createOrgLookup({ fetch: f2, base: API_BASE, sleep: () => Promise.resolve() });
      return c2.lookup("NOSUCHORG").then((r2) => {
        assert.strictEqual(r2.state, "not_found");
        return c2.lookup("NOSUCHORG").then((r3) => {
          assert.strictEqual(f2.calls.length, 1, "404 cached for the miss TTL");
          assert.strictEqual(r3.state, "not_found");
          console.log("org client: 404 remembered: ok");

          // 429: Retry-After honored (paced), then a bounded retry. The
          // queue repeats the last answer, so after the retry the client
          // still sees 429 and returns an error with retryInMs.
          const f3 = mockFetch([
            { status: 429, body: {}, headers: { "retry-after": "2" } },
          ]);
          const c3 = mod.createOrgLookup({ fetch: f3, base: API_BASE, sleep: () => Promise.resolve(), rand: () => 0 });
          return c3.lookup("SYNTHORG").then((r4) => {
            assert.strictEqual(r4.state, "error");
            assert.ok(r4.retryInMs >= 2000, "Retry-After honored: " + r4.retryInMs);
            assert.ok(f3.calls.length >= 2, "bounded retries happened");
            console.log("org client: rate limit: ok");
          });
        });
      });
    });
  });
  _pending.push(res);
}

// --- public-search.js: the pure client -------------------------------------
{
  const mod = require(path.join(root, "src", "main", "public-search.js"));

  // Junk items are dropped; only documented kinds survive.
  assert.strictEqual(mod.normalizeItem({ type: "citizen", handle: "SynthPilotA", name: "Synth Ace" }).kind, "citizen");
  assert.strictEqual(mod.normalizeItem({ type: "organization", sid: "SYNTHORG", name: "Synth Org" }).kind, "org");
  assert.strictEqual(mod.normalizeItem({ type: "station", name: "Never" }), null);
  assert.strictEqual(mod.normalizeItem(null), null);
  const parsed = mod.parseResults({ results: [
    { type: "citizen", handle: "SynthPilotA", name: "Synth Ace" },
    { type: "organization", sid: "SYNTHORG", name: "Synth Org" },
    { type: "junk" },
    null,
  ] });
  assert.strictEqual(parsed.length, 2);
  assert.strictEqual(parsed[0].kind, "citizen");
  assert.strictEqual(parsed[1].kind, "org");
  assert.deepStrictEqual(mod.parseResults(null), []);
  assert.deepStrictEqual(mod.parseResults({ results: "junk" }), []);

  // A short query never requests.
  const fetch = mockFetch([{ status: 200, body: { results: [] } }]);
  const client = mod.createPublicSearch({ fetch, version: "9.9.9", base: API_BASE, sleep: () => Promise.resolve() });
  const short = client.search("a").then((r) => {
    assert.strictEqual(r.state, "short");
    assert.strictEqual(fetch.calls.length, 0, "a short query never requests");
    // A real search hits the documented public route.
    return client.search("synth").then((r2) => {
      assert.strictEqual(r2.state, "ready");
      assert.strictEqual(fetch.calls.length, 1);
      assert.ok(fetch.calls[0].url.includes("/api/v1/search?"), "public search route: " + fetch.calls[0].url);
      assert.ok(fetch.calls[0].url.includes("query=synth"), "the query rides along");
      assert.strictEqual(fetch.calls[0].init.headers.Authorization, undefined, "no sign-in header");
      assert.ok(fetch.calls[0].init.headers["User-Agent"].startsWith("SENTRY-HUD/9.9.9"));
      console.log("search client: public route + short query: ok");

      // 404 -> not_found; 429 -> error with retryInMs (paced), never thrown.
      const f2 = mockFetch([{ status: 404, body: {} }]);
      const c2 = mod.createPublicSearch({ fetch: f2, base: API_BASE, sleep: () => Promise.resolve() });
      return c2.search("synth").then((r3) => {
        assert.strictEqual(r3.state, "not_found");
        const f3 = mockFetch([{ status: 429, body: {}, headers: { "retry-after": "3" } }]);
        const c3 = mod.createPublicSearch({ fetch: f3, base: API_BASE, sleep: () => Promise.resolve(), rand: () => 0 });
        return c3.search("synth").then((r4) => {
          assert.strictEqual(r4.state, "error");
          assert.ok(r4.retryInMs >= 3000, "Retry-After honored: " + r4.retryInMs);
          console.log("search client: not found + rate limit: ok");
        });
      });
    });
  });
  _pending.push(short);
}

// --- lookup-model.js: the display rows -------------------------------------
{
  const mod = require(path.join(root, "src", "main", "../renderer/lookup-model.js"));
  const fields = ["mainOrg", "title", "enlisted", "location", "fluency"];

  // Citizen answer -> rows in the widget field order; hidden memberships
  // never show; the reputation fields are never shown here.
  const rows = mod.citizenRows(citizenRecord("SynthPilotA"), fields.concat(["reputation", "tags"]));
  const labels = rows.map((r) => r.label);
  assert.ok(labels.indexOf("Handle") !== -1, "handle row");
  assert.ok(labels.indexOf("Main org") !== -1, "main org row");
  assert.strictEqual(rows.find((r) => r.label === "Main org").value, "SYNTHORG");
  assert.ok(rows.every((r) => r.value !== "[HIDDEN]"), "hidden memberships never show");
  assert.ok(labels.indexOf("Reputation") === -1, "reputation is a widget field, not a lookup row");
  assert.ok(labels.indexOf("Top tags") === -1, "top tags is a widget field, not a lookup row");

  // A placeholder record yields no rows.
  assert.deepStrictEqual(mod.citizenRows({ metadata: { is_stub: true } }, fields), []);
  // Junk input never throws.
  assert.deepStrictEqual(mod.citizenRows(null, null), []);
  assert.deepStrictEqual(mod.orgRows(undefined), []);

  // Org answer -> public rows only.
  const orgs = mod.orgRows(orgRecord("SYNTHORG"));
  const orgLabels = orgs.map((r) => r.label);
  assert.ok(orgLabels.indexOf("SID") !== -1);
  assert.ok(orgLabels.indexOf("Name") !== -1);
  assert.strictEqual(orgs.find((r) => r.label === "SID").value, "SYNTHORG");
  assert.ok(orgs.find((r) => r.label === "Name").value === "Synth Org");

  // Search result cards.
  const card = mod.resultRows({ kind: "citizen", handle: "SynthPilotA", name: "Synth Ace" });
  assert.ok(card && card.target && card.target.type === "citizen");
  assert.strictEqual(card.target.id, "SynthPilotA");
  const orgCard = mod.resultRows({ kind: "org", sid: "SYNTHORG", name: "Synth Org" });
  assert.ok(orgCard && orgCard.target && orgCard.target.type === "org");
  assert.strictEqual(orgCard.target.id, "SYNTHORG");
  assert.strictEqual(mod.resultRows({ kind: "junk", name: "x" }), null);
  assert.strictEqual(mod.resultRows(null), null);

  // Report targets: citizen needs a handle, org needs an SID.
  assert.deepStrictEqual(mod.reportTarget(citizenRecord("SynthPilotA"), "citizen"), { type: "citizen", id: "SynthPilotA", display: "Synth Ace" });
  assert.strictEqual(mod.reportTarget({ profile: {} }, "citizen"), null);
  assert.deepStrictEqual(mod.reportTarget(orgRecord("SYNTHORG"), "org").type, "org");
  console.log("lookup model: rows + targets: ok");
}

// --- settings-store.js: the contacts book ----------------------------------
{
  const { createSettingsStore } = require(path.join(root, "src", "main", "settings-store.js"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud-contacts-"));
  try {
    const store = createSettingsStore({ userDataPath: dir });
    // Empty at first; a garbage book falls back to [].
    assert.deepStrictEqual(store.loadContacts(), []);
    // One citizen save.
    const added = store.addContact({ type: "citizen", id: "SynthPilotA", name: "Synth Ace", addedAt: 1000 });
    assert.strictEqual(added.ok, true);
    assert.strictEqual(store.loadContacts().length, 1);
    // The same identity (case-insensitive) does not duplicate.
    const again = store.addContact({ type: "citizen", id: "synthpilota", name: "Synth Ace", addedAt: 2000 });
    assert.strictEqual(again.ok, true);
    assert.strictEqual(store.loadContacts().length, 1, "dedupe by type+id");
    // An org save; junk entries are refused.
    store.addContact({ type: "org", id: "SYNTHORG", name: "Synth Org", addedAt: 3000 });
    assert.strictEqual(store.loadContacts().length, 2);
    assert.strictEqual(store.addContact({ type: "fleet", id: "x" }).ok, false);
    assert.strictEqual(store.addContact({ type: "citizen", id: "" }).ok, false);
    // Removal.
    const removed = store.removeContact("citizen", "SynthPilotA");
    assert.strictEqual(removed.ok, true);
    assert.strictEqual(store.loadContacts().length, 1);
    assert.strictEqual(store.loadContacts()[0].id, "SYNTHORG");
    // The book survives a reload (persisted).
    const store2 = createSettingsStore({ userDataPath: dir });
    assert.strictEqual(store2.loadContacts().length, 1);
    console.log("settings store: contacts book: ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// --- main.js: the lookup window is a step-4 auxiliary window ----------------
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  assert.ok(mainSrc.includes('auxiliaryWindows.set("lookup", lookupWindow)'), "the lookup window must be an auxiliary window");
  assert.ok(mainSrc.includes('preload", "lookup-preload.js"'), "the lookup window must use the lookup preload");
  assert.ok(mainSrc.includes('ipcMain.handle("lookup:open"'), "the open-lookup IPC handler must exist");
  assert.ok(mainSrc.includes('ipcMain.handle("lookup:search"'), "the search IPC handler must exist");
  assert.ok(mainSrc.includes('ipcMain.handle("lookup:resolve"'), "the resolve IPC handler must exist");
  assert.ok(mainSrc.includes('ipcMain.handle("lookup:add-contact"'), "the add-contact IPC handler must exist");
  assert.ok(mainSrc.includes('ipcMain.handle("lookup:report"'), "the report IPC handler must exist");
  assert.ok(mainSrc.includes('ipcMain.handle("lookup:close"'), "the close IPC handler must exist");
  // The lookups use the documented public routes through the pure clients.
  assert.ok(mainSrc.includes('orgLookupModule.createOrgLookup'), "the org client must be wired");
  assert.ok(mainSrc.includes('publicSearchModule.createPublicSearch'), "the search client must be wired");
  // The report action routes through the step-6 entry point.
  assert.ok(mainSrc.includes("repOpenReportHandler(null,"), "lookup:report must reuse the step-6 report entry point");
  // No network in the renderer: the lookups go through the main-process
  // clients only (source-level gate on the renderer scripts).
  const lookupJs = fs.readFileSync(path.join(root, "src", "renderer", "lookup.js"), "utf8");
  assert.ok(!lookupJs.includes("fetch("), "the lookup renderer must never fetch");
  assert.ok(!lookupJs.includes("XMLHttpRequest"), "the lookup renderer must never use XHR");
  console.log("main.js: lookup window wiring: ok");
}

// --- lookup-preload.js: the narrow bridge -----------------------------------
{
  const preloadSrc = fs.readFileSync(path.join(root, "src", "preload", "lookup-preload.js"), "utf8");
  let exposed = null;
  const invokes = [];
  const subs = [];
  const sandbox = {
    require: (name) => {
      if (name === "electron") {
        return {
          contextBridge: { exposeInMainWorld: (key, api) => { if (key === "sentryHudLookup") exposed = api; } },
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
  assert.ok(exposed && typeof exposed.search === "function");
  assert.deepStrictEqual(Object.keys(exposed), ["onResult", "onAccount", "onFocusRequest", "search", "resolve", "addContact", "report", "close"]);
  exposed.search("synth", "");
  exposed.resolve("SynthPilotA", "");
  exposed.addContact({ type: "citizen", id: "SynthPilotA" });
  exposed.report({ type: "citizen", id: "SynthPilotA" });
  exposed.close();
  assert.deepStrictEqual(invokes.map((i) => i[0]), ["lookup:search", "lookup:resolve", "lookup:add-contact", "lookup:report", "lookup:close"]);
  exposed.onResult(() => {});
  exposed.onAccount(() => {});
  exposed.onFocusRequest(() => {});
  assert.deepStrictEqual(subs.map((s) => s[0]), ["hud:lookup-result", "hud:lookup-account", "hud:lookup-focus"]);
  console.log("lookup-preload.js: narrow bridge: ok");
}

// --- lookup.js: the window logic (vm slice) ---------------------------------
{
  const lookupSrc = fs.readFileSync(path.join(root, "src", "renderer", "lookup.js"), "utf8");
  function el(id) {
    return {
      id,
      hidden: true,
      value: "",
      disabled: false,
      textContent: "",
      className: "",
      children: [],
      listeners: {},
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      fire(type, event) { (this.listeners[type] || []).forEach((cb) => cb(event)); },
      appendChild(child) { this.children.push(child); },
      replaceChildren() { this.children.length = 0; },
      focus() { this.focused = true; },
    };
  }
  const ids = ["lk-query", "lk-look-up", "lk-search", "lk-status", "lk-results-section", "lk-results",
    "lk-answer-section", "lk-answer-title", "lk-rows", "lk-add-contact", "lk-report", "lk-message", "lk-close"];
  const els = {};
  for (const id of ids) els[id] = el(id);
  let resultHandler = null;
  let accountHandler = null;
  let focusHandler = null;
  let resolves = [];
  let searches = [];
  let contactAdds = [];
  let reportOpens = [];
  let closes = 0;
  const sandbox = {
    window: {
      SentryLookupModel: require(path.join(root, "src", "renderer", "lookup-model.js")),
      sentryHudLookup: {
        onResult: (cb) => { resultHandler = cb; },
        onAccount: (cb) => { accountHandler = cb; },
        onFocusRequest: (cb) => { focusHandler = cb; },
        search: (q, t) => { searches.push([q, t]); return Promise.resolve({ state: "short", results: [] }); },
        resolve: (q, k) => { resolves.push([q, k]); return Promise.resolve({ state: "error", message: "stub" }); },
        addContact: (t) => { contactAdds.push(t); return Promise.resolve({ ok: true, message: "Saved to contacts." }); },
        report: (t) => { reportOpens.push(t); return Promise.resolve({ ok: true }); },
        close: () => { closes += 1; return Promise.resolve({ ok: true }); },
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
  vm.runInContext(lookupSrc, sandbox);

  // A citizen answer arrives: rows show, the report action is signed-in
  // only (hidden while signed out).
  accountHandler({ method: "none", signedIn: false, handle: "" });
  resultHandler({
    state: "ok",
    kind: "citizen",
    rows: [{ label: "Handle", value: "SynthPilotA" }, { label: "Main org", value: "SYNTHORG" }],
    target: { type: "citizen", id: "SynthPilotA", display: "Synth Ace" },
  });
  assert.strictEqual(els["lk-answer-section"].hidden, false, "the answer shows");
  assert.strictEqual(els["lk-report"].hidden, true, "the report action is signed-in only");
  assert.strictEqual(els["lk-message"].hidden, true);

  // Signed in: the report action appears.
  accountHandler({ method: "navcom-id", signedIn: true, handle: "SynthPilotA" });
  assert.strictEqual(els["lk-report"].hidden, false, "a signed-in player gets the report action");

  // Add to contacts routes through the bridge.
  els["lk-add-contact"].fire("click");
  const drainAdd = Promise.resolve().then(() => {
    assert.strictEqual(contactAdds.length, 1);
    assert.strictEqual(contactAdds[0].type, "citizen");
    assert.strictEqual(contactAdds[0].id, "SynthPilotA");
    assert.strictEqual(els["lk-message"].hidden, false, "the save confirmation shows");

    // The report action routes through the bridge (the main process opens
    // the step-6 report window).
    els["lk-report"].fire("click");
    return Promise.resolve().then(() => {
      assert.strictEqual(reportOpens.length, 1);
      assert.strictEqual(reportOpens[0].type, "citizen");

      // A not_found answer clears the answer and shows a clean message.
      resultHandler({ state: "not_found", message: "No public data found for that entry." });
      assert.strictEqual(els["lk-answer-section"].hidden, true, "a miss clears the answer");
      assert.strictEqual(els["lk-message"].hidden, false);

      // Search results arrive: one card per item; clicking resolves it.
      resolves = [];
      resultHandler({
        state: "results",
        results: [
          { kind: "citizen", handle: "SynthPilotB", name: "Synth Two" },
          { kind: "org", sid: "SYNTHORG", name: "Synth Org" },
          { kind: "junk", name: "never" },
        ],
      });
      assert.strictEqual(els["lk-results-section"].hidden, false, "results show");
      assert.strictEqual(els["lk-results"].children.length, 2, "the junk item is dropped");
      els["lk-results"].children[0].fire("click");
      assert.strictEqual(resolves.length, 1);
      assert.deepStrictEqual([resolves[0][0], resolves[0][1]], ["SynthPilotB", "citizen"]);

      // The look-up button reads the query field and routes through the
      // bridge with an open kind (citizen first, org fallback).
      els["lk-query"].value = "SynthPilotA";
      els["lk-look-up"].fire("click");
      Promise.resolve().then(() => {
        assert.ok(resolves.length >= 2);
        assert.strictEqual(resolves[resolves.length - 1][1], "", "the direct lookup leaves the kind open");

        // Close routes through the bridge.
        els["lk-close"].fire("click");
        assert.strictEqual(closes, 1);

        // Issue #22: the focus request from the main process focuses the
        // query field (the window is focusable:true from birth, so KWin
        // Wayland grants real keyboard focus and typing reaches the field).
        els["lk-query"].focused = false;
        assert.strictEqual(typeof focusHandler, "function", "the focus-request channel must be wired");
        focusHandler();
        assert.strictEqual(els["lk-query"].focused, true, "the focus request focuses the query field");
        console.log("lookup.js: window logic: ok");
      });
    });
  });
  _pending.push(drainAdd);
}

// --- overlay.js: the lookup action (interact mode only) ---------------------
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
  const lookupOpenEl = el("hud-lookup-open");
  let modeHandler = null;
  let opens = [];
  const ui = { render: () => 0 };
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ui },
      sentryHud: {
        onTags: () => {},
        onWidgetSettings: () => {},
        onMode: (cb) => { modeHandler = cb; },
        onAccount: () => {},
        onDeviceSignIn: () => {},
        exitInteract: () => Promise.resolve({ mode: "play" }),
        openReport: () => Promise.resolve({ ok: true }),
        openLookup: () => { opens.push(1); return Promise.resolve({ ok: true }); },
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
        if (id === "hud-lookup-open") return lookupOpenEl;
        return null;
      },
    },
    console,
  };
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // Play mode: the action is hidden (the lookup window is interact-mode
  // only; outside interact mode only the contacts widgets are shown).
  modeHandler("play");
  assert.strictEqual(lookupOpenEl.hidden, true, "the lookup action is interact-mode only");

  // Interact mode: the action shows (no confirmed tag needed).
  modeHandler("interact");
  assert.strictEqual(lookupOpenEl.hidden, false, "interact mode offers the lookup action");

  // Clicking it opens the lookup window through the main process.
  lookupOpenEl.fire("click");
  assert.strictEqual(opens.length, 1);

  // Back to play mode: hidden immediately (the window itself is hidden by
  // the step-4 auxiliary rule in the main process).
  modeHandler("play");
  assert.strictEqual(lookupOpenEl.hidden, true, "the action hides when interact mode ends");
  console.log("overlay.js: lookup action: ok");
}

Promise.all(_pending).then(() => {
  console.log("# done test_hud7_lookup_windows.js");
}, (err) => {
  console.error(err);
  process.exitCode = 1;
  console.log("# done test_hud7_lookup_windows.js");
});
