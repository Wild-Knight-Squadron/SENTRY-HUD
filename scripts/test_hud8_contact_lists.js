// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-8 (ticket 1419): filtered contact lists acceptance test.
 *
 * Synthetic fixtures only. Covers:
 * - contact-lists.js: the ported Overlay view model (props/ops, rule/
 *   group normalization, baseList, defaults, normalizeList/
 *   normalizeContactLists with unit-reject semantics, normalizeCrossView,
 *   validGroup depth/size caps, matches, include, baseIds, crossSet,
 *   includeIn, bySort, select, selectIn, withRowLists, rowFromCitizen),
 * - the cross-view rule (off/in/notIn, target ""/"*"/viewId, cycle-safe,
 *   renames resolved at evaluation, deleted targets go inactive),
 * - settings-store.js: the contactLists book load/save round trip and
 *   garbage fallback,
 * - main.js HUD-8 seams: rebuildContactRows (citizen contacts -> rows,
 *   optional reputation views, paced lookups, failure handling),
 *   contactListsPayload (shown lists + selected list, repUnavailable
 *   state, per-list row caps, totals), contact-lists IPC handlers
 *   (get/refresh/set/catalog), and the contacts add/remove hooks.
 * - overlay-preload.js: sentryHud.onContactLists on hud:contact-lists;
 *   settings-preload.js: sentryHudLists get/catalog/set/refresh.
 * - overlay.js: applyContactLists renders the lists panel (cards with the
 *   overlay-lists-* classes that match overlay.css, rows, repUnavailable
 *   note, empty state) and never throws on junk; the panel stays visible
 *   in BOTH modes (arranged in interact, dimmed + click-through in play).
 * - contact-lists-editor.js: the control-window editor loads the saved
 *   book through sentryHudLists.book, adds/lists/saves through .set and
 *   refreshes through .refresh; the editor section + script are wired in
 *   settings.html.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

// --- contact-lists.js: the view model ---
{
  const cl = require(path.join(root, "src", "main", "contact-lists.js"));

  // Defaults: two starter lists (friends rep gte 50, watch rep lt 30).
  const defaults = cl.defaults();
  assert.strictEqual(defaults.lists.length, 2);
  assert.strictEqual(defaults.lists[0].id, "friends");
  assert.strictEqual(defaults.lists[1].id, "watch");
  assert.strictEqual(defaults.selected, "", "no list is preselected");

  // normalizeContactLists: garbage falls back to defaults; an explicit
  // empty book is kept only when it says so (lists: [] with a valid shape).
  const junk = cl.normalizeContactLists(null);
  assert.strictEqual(junk.lists.length, 2);
  const garbage = cl.normalizeContactLists({ lists: "nope", selected: 42 });
  assert.strictEqual(garbage.lists.length, 2);
  assert.strictEqual(garbage.selected, "", "a junk selection falls back to none selected");

  // An invalid list is rejected as a unit (never partially applied).
  const mixed = {
    lists: [
      { id: "friends", name: "Friends", filters: cl.group("any", cl.rule("rep", "gte", "50")), fields: ["org", "rep"], show: true },
      { id: "bad id!", name: "Nope", filters: [{ f: "rep", op: "nope", value: "1" }] },
    ],
    selected: "friends",
  };
  const kept = cl.normalizeContactLists(mixed);
  assert.strictEqual(kept.lists.length, 1, "the invalid list must be dropped, the valid one kept");
  assert.strictEqual(kept.lists[0].id, "friends");

  // Cross-view normalization: off/in/notIn; target ""/"*"/viewId; junk -> off.
  assert.deepStrictEqual(cl.normalizeCrossView({ mode: "in", target: "*" }), { mode: "in", target: "*" });
  assert.deepStrictEqual(cl.normalizeCrossView({ mode: "notIn", target: "friends" }), { mode: "notIn", target: "friends" });
  assert.deepStrictEqual(cl.normalizeCrossView({ mode: "zzz", target: "friends" }), { mode: "off", target: "" });
  assert.deepStrictEqual(cl.normalizeCrossView(null), { mode: "off", target: "" });

  // validGroup: depth cap, rule cap, value length cap.
  const deep = cl.group("any", cl.group("any", cl.group("any", cl.group("any", cl.group("any", cl.rule("handle", "eq", "x"))))));
  assert.ok(!cl.validGroup(deep, 6), "depth cap must reject a 6-level group");
  const manyRules = cl.group("any", ...Array.from({ length: 65 }, () => cl.rule("handle", "eq", "x")));
  assert.ok(!cl.validGroup(manyRules), "the 64-rule cap must reject 65 rules");

  // matches: text/num/set ops; never throws on junk rules.
  const row = { id: "p:synthpilota", kind: "Player", handle: "SynthPilotA", org: "WKS", rep: 80, conduct: ["friendly"], playstyle: ["pvp"], repAvailable: true };
  assert.ok(cl.matches(cl.rule("handle", "eq", "SynthPilotA"), row));
  assert.ok(cl.matches(cl.rule("rep", "gte", "50"), row));
  assert.ok(cl.matches(cl.rule("rep", "lt", "100"), row));
  assert.ok(cl.matches(cl.rule("conduct", "has", "friendly"), row));
  assert.ok(!cl.matches(cl.rule("rep", "gte", "90"), row));
  // A rep filter on a row without reputation can never pass.
  const noRep = { ...row, rep: null, repAvailable: false };
  assert.ok(!cl.matches(cl.rule("rep", "gte", "1"), noRep));
  // Junk rule: false, never throws.
  assert.ok(!cl.matches({ f: "rep", op: "zzz", value: "1" }, row));
  assert.ok(!cl.matches(null, row));

  // include/baseIds/crossSet/includeIn: the cross-view rule evaluated
  // against OTHER lists' base memberships (cycle-safe).
  const lists = [
    { ...cl.baseList("a", "A", cl.group("any", cl.rule("rep", "gte", "50")), ["org", "rep"], true), crossView: { mode: "notIn", target: "b" } },
    { ...cl.baseList("b", "B", cl.group("any", cl.rule("rep", "lt", "30")), ["org", "rep", "conduct"], true), crossView: { mode: "off", target: "" } },
  ];
  const rows = [
    { ...row, rep: 80 },
    { ...row, id: "p:synthpilotb", handle: "SynthPilotB", rep: 10 },
  ];
  const withLists = cl.withRowLists(lists, rows);
  const a = withLists.find((v) => v.id === "a");
  const b = withLists.find((v) => v.id === "b");
  assert.deepStrictEqual([...cl.baseIds(a, rows)], ["p:synthpilota"]);
  assert.deepStrictEqual([...cl.baseIds(b, rows)], ["p:synthpilotb"]);
  // List a excludes who is on b: only SynthPilotA stays.
  assert.deepStrictEqual(cl.selectIn(a, rows, withLists).map((r) => r.id), ["p:synthpilota"]);
  // Cross-view "in" on *: include only rows also on some other list.
  const crossA = { ...a, crossView: { mode: "in", target: "*" } };
  assert.deepStrictEqual(cl.selectIn(crossA, rows, withLists).map((r) => r.id), []);
  // A deleted target goes inactive (the rule just stops excluding).
  const orphan = { ...a, crossView: { mode: "notIn", target: "ghost" } };
  assert.deepStrictEqual(cl.selectIn(orphan, rows, withLists).map((r) => r.id), ["p:synthpilota"]);

  // rowFromCitizen: nulls while the public reputation view is unavailable.
  const r1 = cl.rowFromCitizen("SynthPilotA", { handle: "SynthPilotA", orgSid: "sid-org", orgName: "WKS" }, null);
  assert.strictEqual(r1.handle, "SynthPilotA");
  assert.strictEqual(r1.rep, null);
  assert.strictEqual(r1.repAvailable, false);
  const r2 = cl.rowFromCitizen("SynthPilotA", { handle: "SynthPilotA", orgSid: "sid-org", orgName: "WKS" }, { score: 77, conduct: ["friendly"], playstyle: ["pvp"] });
  assert.strictEqual(r2.rep, 77);
  assert.deepStrictEqual(r2.conduct, ["friendly"]);
  assert.deepStrictEqual(r2.playstyle, ["pvp"]);
  assert.strictEqual(r2.repAvailable, true);

  console.log("contact-lists.js: view model + cross-view: ok");
}

// --- settings-store.js: the contactLists book round trip ---
{
  const { createSettingsStore } = require(path.join(root, "src", "main", "settings-store.js"));
  const cl = require(path.join(root, "src", "main", "contact-lists.js"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud-1419-"));
  try {
    const store = createSettingsStore({ userDataPath: dir });
    // Missing file: defaults.
    const loaded = store.loadLists();
    assert.strictEqual(loaded.lists.length, 2);
    // Save + reload round trip.
    const book = {
      lists: [{ id: "mine", name: "Mine", filters: cl.group("any", cl.rule("rep", "gte", "60")), fields: ["org", "rep"], show: true, crossView: { mode: "notIn", target: "friends" } }],
      selected: "mine",
    };
    store.saveLists(book);
    const again = store.loadLists();
    assert.strictEqual(again.lists.length, 1);
    assert.strictEqual(again.lists[0].id, "mine");
    assert.strictEqual(again.selected, "mine");
    assert.deepStrictEqual(again.lists[0].crossView, { mode: "notIn", target: "friends" });
    // Garbage on disk: defaults, never throws.
    fs.writeFileSync(path.join(dir, "sentry-hud-settings.json"), "{not json", "utf8");
    const fallback = store.loadLists();
    assert.strictEqual(fallback.lists.length, 2);
    console.log("settings-store.js: contactLists round trip: ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// --- main.js HUD-8 seams (vm slice of the lists block) ---
async function testMainSeams() {
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const cl = require(path.join(root, "src", "main", "contact-lists.js"));
  const start = mainSrc.indexOf("// --- HUD-8: filtered contact lists (ticket 1419) ---");
  const end = mainSrc.indexOf("function pushContactListsToOverlay()");
  assert.ok(start > 0 && end > start, "HUD-8 block must be found in main.js");
  const block = mainSrc.slice(start, end);

  // Synthetic citizen contacts + lookups. mainOrgSid reads memberships,
  // so the synthetic records carry a visible is_main membership.
  const contacts = [
    { type: "citizen", id: "SynthPilotA" },
    { type: "citizen", id: "SynthPilotB" },
    { type: "org", id: "sid-org" },
  ];
  const wksMembership = [{ organization_sid: "sid-wks", name: "WKS", is_main: true, visibility: "normal" }];
  const records = {
    SynthPilotA: { handle: "SynthPilotA", memberships: wksMembership },
    SynthPilotB: { handle: "SynthPilotB", memberships: wksMembership },
  };
  const views = {
    // The parsePublicView shape: { score, quorumMet, conduct[], playstyle[] }.
    SynthPilotA: { score: 80, quorumMet: true, conduct: [{ tag_id: "t-friendly", label: "friendly" }], playstyle: [{ tag_id: "t-pvp", label: "pvp" }] },
    SynthPilotB: null, // the public reputation view does not answer
  };
  let lookups = 0;
  let repViews = 0;
  const citizenLookupClient = () => ({
    lookup: async (id) => {
      lookups += 1;
      return records[id] ? { state: "ready", record: records[id] } : { state: "error" };
    },
  });
  const reputationReportsClient = () => ({
    publicView: async (_type, id) => {
      repViews += 1;
      const v = views[id];
      return v ? { state: "ok", view: v } : { state: "unavailable" };
    },
  });

  const sandbox = {
    settingsStore: { loadContacts: () => contacts },
    listsBook: cl.fromSettings(null),
    contactRows: [],
    contactRowsState: "idle",
    LIST_PUSH_CAP: 24,
    citizenLookupClient,
    reputationReportsClient,
    contactLists: cl,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.rebuildContactRows = rebuildContactRows; this.contactListsPayload = contactListsPayload; this.listsNeedReputation = listsNeedReputation;", sandbox);

  // listsNeedReputation: only rep/conduct/playstyle filters need views.
  assert.ok(sandbox.listsNeedReputation([{ filters: cl.group("any", cl.rule("rep", "gte", "1")) }]));
  assert.ok(!sandbox.listsNeedReputation([{ filters: cl.group("any", cl.rule("handle", "eq", "x")) }]));
  assert.ok(!sandbox.listsNeedReputation([]));

  // Basic lists (no reputation fields): no reputation views fetched.
  // (row.org is the main org SID, so the rule matches on the sid.)
  sandbox.listsBook = cl.normalizeContactLists({
    lists: [{ id: "org", name: "Org", filters: cl.group("any", cl.rule("org", "eq", "sid-wks")), fields: ["org"], show: true }],
    selected: "org",
  });
  repViews = 0;
  const r1 = await sandbox.rebuildContactRows();
  assert.strictEqual(r1.state, "ready");
  assert.strictEqual(repViews, 0, "basic lists must not fetch reputation views");
  const p1 = sandbox.contactListsPayload();
  assert.strictEqual(p1.lists.length, 1);
  assert.strictEqual(p1.lists[0].rows.length, 2, "both citizen contacts match org eq WKS");
  assert.strictEqual(p1.repAvailable, false);

  // Reputation lists: views fetched; the row without a view gets the
  // explicit repUnavailable state.
  sandbox.listsBook = cl.normalizeContactLists({
    lists: [{ id: "rich", name: "Rich", filters: cl.group("any", cl.rule("rep", "gte", "50")), fields: ["org", "rep"], show: true }],
    selected: "rich",
  });
  repViews = 0;
  const r2 = await sandbox.rebuildContactRows();
  assert.strictEqual(r2.state, "ready");
  assert.ok(repViews > 0, "reputation lists must fetch public reputation views");
  const p2 = sandbox.contactListsPayload();
  assert.strictEqual(p2.lists.length, 1);
  assert.deepStrictEqual(Array.from(p2.lists[0].rows.map((x) => x.name)), ["SynthPilotA"], "only the row with rep >= 50 matches");
  assert.strictEqual(p2.repAvailable, true, "the matched row has a reputation view -> available");

  // Empty contacts book: ready with no rows.
  sandbox.settingsStore = { loadContacts: () => [] };
  const r3 = await sandbox.rebuildContactRows();
  assert.strictEqual(r3.state, "ready");
  assert.strictEqual(sandbox.contactListsPayload().lists[0].rows.length, 0);
  console.log("main.js: HUD-8 row building + payload: ok");
}

// --- preloads: the narrow HUD-8 surface ---
async function testPreloads() {
  // overlay-preload: sentryHud.onContactLists on hud:contact-lists.
  const preloadSrc = fs.readFileSync(path.join(root, "src", "preload", "overlay-preload.js"), "utf8");
  let exposed = null;
  const channels = [];
  const sandbox = {
    require: (name) => {
      if (name === "electron") {
        return {
          contextBridge: { exposeInMainWorld: (key, api) => { exposed = { key, api }; } },
          ipcRenderer: {
            on: (channel, _cb) => { channels.push(channel); },
            invoke: () => Promise.resolve({ mode: "play" }),
          },
        };
      }
      throw new Error("unexpected require: " + name);
    },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(preloadSrc, sandbox);
  assert.ok(exposed && exposed.key === "sentryHud");
  exposed.api.onContactLists(() => {});
  assert.deepStrictEqual(channels, ["hud:contact-lists"]);
  console.log("overlay-preload.js: onContactLists channel: ok");

  // settings-preload: sentryHudLists get/catalog/set/refresh.
  const settingsSrc = fs.readFileSync(path.join(root, "src", "preload", "settings-preload.js"), "utf8");
  let listsApi = null;
  const invokes = [];
  const sandbox2 = {
    require: (name) => {
      if (name === "electron") {
        return {
          contextBridge: { exposeInMainWorld: (key, api) => { if (key === "sentryHudLists") listsApi = api; } },
          ipcRenderer: {
            invoke: (channel) => { invokes.push(channel); return Promise.resolve({}); },
          },
        };
      }
      throw new Error("unexpected require: " + name);
    },
    console,
  };
  vm.createContext(sandbox2);
  vm.runInContext(settingsSrc, sandbox2);
  assert.ok(listsApi, "sentryHudLists must be exposed");
  await listsApi.book();
  await listsApi.get();
  await listsApi.catalog();
  await listsApi.set({ lists: [], selected: "" });
  await listsApi.refresh();
  assert.deepStrictEqual(invokes, ["contact-lists:book", "contact-lists:get", "contact-lists:catalog", "contact-lists:set", "contact-lists:refresh"]);
  console.log("settings-preload.js: sentryHudLists surface: ok");
}

// --- overlay.js: the lists panel render (vm with a stub DOM) ---
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  // Minimal DOM stub: elements record their text/class/children.
  function makeEl(id) {
    const el = {
      id,
      children: [],
      hidden: false,
      dataset: {},
      attrs: {},
      className: "",
      _text: "",
      setAttribute(k, v) { this.attrs[k] = String(v); },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); this.children.length = 0; },
      appendChild(c) { this.children.push(c); return c; },
    };
    return el;
  }
  const panel = makeEl("hud-lists");
  const stage = makeEl("hud-stage");
  let listsHandler = null;
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ({ render: () => 0 }) },
      sentryHud: {
        onTags: () => {},
        onContactLists: (cb) => { listsHandler = cb; },
      },
      innerWidth: 1920,
      innerHeight: 1080,
      addEventListener: () => {},
    },
    document: {
      body: { setAttribute: () => {} },
      getElementById: (id) => (id === "hud-lists" ? panel : id === "hud-stage" ? stage : null),
      createElement: (tag) => makeEl(tag),
    },
    console,
  };
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // A payload with two lists: one shown with rows, one repUnavailable.
  listsHandler({
    state: "ready",
    repAvailable: false,
    lists: [
      { id: "friends", name: "Friends", selected: true, repUnavailable: false, fields: ["mainOrg", "rep"], total: 1,
        rows: [{ id: "p:a", name: "SynthPilotA", org: "WKS", rep: 80, conduct: [], playstyle: [] }] },
      { id: "watch", name: "Watchlist", selected: false, repUnavailable: true, fields: ["mainOrg", "rep", "conduct"], total: 0, rows: [] },
    ],
    message: "",
  });
  assert.strictEqual(panel.children.length, 2, "both shown lists must render a card");
  const card2 = panel.children[1];
  // The card class names must match the overlay.css rules (the FAIL fix:
  // overlay.js used hud-lists-* while the CSS defines overlay-lists-*).
  assert.strictEqual(card2.className, "overlay-lists-card", "the card class must match overlay.css");
  const note = card2.children.find((c) => c.className === "overlay-lists-note");
  assert.ok(note && note.textContent === "Reputation not available yet", "the repUnavailable note must show");
  // Every rendered class name must be a defined overlay-lists-* class.
  const cssSrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.css"), "utf8");
  const classRe = /className\s*=\s*"([^"]+)"/g;
  let m;
  while ((m = classRe.exec(overlaySrc)) !== null) {
    for (const cls of m[1].split(/\s+/)) {
      if (!cls.startsWith("overlay-lists")) continue;
      assert.ok(cssSrc.includes("." + cls), "class " + cls + " must have a rule in overlay.css");
    }
  }
  // Junk payload: empty state, never throws.
  listsHandler(null);
  assert.strictEqual(panel.children.length, 0);
  listsHandler({ lists: "junk" });
  assert.strictEqual(panel.children.length, 0);
  console.log("overlay.js: lists panel render: ok");
}

// --- overlay.js: the lists panel stays visible in play mode ---
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  function makeEl(id) {
    return {
      id,
      children: [],
      hidden: true,
      dataset: {},
      attrs: {},
      className: "",
      _text: "",
      setAttribute(k, v) { this.attrs[k] = String(v); },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); this.children.length = 0; },
      appendChild(c) { this.children.push(c); return c; },
    };
  }
  const panel = makeEl("hud-lists");
  const stage = makeEl("hud-stage");
  const grid = makeEl("hud-grid");
  const badge = makeEl("hud-mode-badge");
  const done = makeEl("hud-done");
  let listsHandler = null;
  let modeHandler = null;
  const bodyAttrs = {};
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ({ render: () => 0 }) },
      sentryHud: {
        onTags: () => {},
        onMode: (cb) => { modeHandler = cb; },
        onContactLists: (cb) => { listsHandler = cb; },
      },
      innerWidth: 1920,
      innerHeight: 1080,
      addEventListener: () => {},
    },
    document: {
      body: { setAttribute: (k, v) => { bodyAttrs[k] = v; } },
      getElementById: (id) => {
        if (id === "hud-lists") return panel;
        if (id === "hud-stage") return stage;
        if (id === "hud-grid") return grid;
        if (id === "hud-mode-badge") return badge;
        if (id === "hud-done") return done;
        return null;
      },
      createElement: (tag) => makeEl(tag),
    },
    console,
  };
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // Play mode (the initial mode): the lists panel stays visible (the FAIL
  // fix: it used to be hidden unless the mode was interact).
  assert.strictEqual(panel.hidden, false, "the lists panel must be visible in play mode");
  assert.strictEqual(grid.hidden, true, "the grid stays interact-mode-only");

  // Interact mode: the panel stays visible (arranged), chrome appears.
  modeHandler("interact");
  assert.strictEqual(panel.hidden, false, "the lists panel must stay visible in interact mode");
  assert.strictEqual(grid.hidden, false);

  // Back to play: the panel is still visible (never mode-hidden).
  modeHandler("play");
  assert.strictEqual(panel.hidden, false, "the lists panel must never be hidden by the mode");

  // The panel is not mode-hidden in the markup either.
  const htmlSrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.html"), "utf8");
  assert.ok(/id="hud-lists"[^>]*class="overlay-lists"/.test(htmlSrc), "the panel markup must exist");
  assert.ok(!/id="hud-lists"[^>]*\shidden/.test(htmlSrc), "the panel markup must not carry hidden");
  console.log("overlay.js: lists panel visible in both modes: ok");
}

// --- contact-lists-editor.js: the control-window editor (vm + stub DOM) ---
async function testEditor() {
  const editorSrc = fs.readFileSync(path.join(root, "src", "renderer", "contact-lists-editor.js"), "utf8");
  // Minimal DOM stub with event firing.
  function makeEl(id) {
    const el = {
      id,
      children: [],
      hidden: false,
      dataset: {},
      attrs: {},
      className: "",
      _text: "",
      _value: "",
      checked: false,
      disabled: false,
      listeners: {},
      type: "",
      setAttribute(k, v) { this.attrs[k] = String(v); },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); this.children.length = 0; },
      get value() { return this._value; },
      set value(v) { this._value = String(v); },
      set innerHTML(v) { if (v === "") this.children.length = 0; },
      get innerHTML() { return ""; },
      appendChild(c) { this.children.push(c); return c; },
      addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
      fire(type, event) { (this.listeners[type] || []).forEach((cb) => cb(event || {})); },
    };
    return el;
  }
  const els = {};
  function byId(id) { return els[id] || (els[id] = makeEl(id)); }
  const sandbox = {
    window: {},
    document: {
      getElementById: (id) => byId(id),
      createElement: (tag) => makeEl(tag),
    },
    Promise,
    console,
  };
  // A synthetic saved book + catalog served by the stub bridge.
  const savedBook = {
    lists: [
      { id: "friends", name: "Friends", filters: { join: "any", items: [{ f: "rep", op: "gte", value: "50" }] },
        fields: ["org", "rep"], show: true, limit: 8, sort: "handle", dir: "asc",
        crossView: { mode: "notIn", target: "watch" } },
      { id: "watch", name: "Watchlist", filters: { join: "any", items: [{ f: "rep", op: "lt", value: "30" }] },
        fields: ["org", "rep", "conduct"], show: false, limit: 8, sort: "handle", dir: "asc",
        crossView: { mode: "off", target: "" } },
    ],
    selected: "friends",
  };
  const catalog = {
    props: [
      { f: "handle", label: "Handle", kind: "text", ops: [{ op: "contains", label: "contains" }] },
      { f: "rep", label: "Reputation", kind: "num", ops: [{ op: "gte", label: "at least" }] },
    ],
  };
  let savedBookArg = null;
  let refreshes = 0;
  sandbox.window.sentryHudLists = {
    book: () => Promise.resolve(JSON.parse(JSON.stringify(savedBook))),
    catalog: () => Promise.resolve(JSON.parse(JSON.stringify(catalog))),
    set: (book) => { savedBookArg = book; return Promise.resolve({ lists: [], selected: "" }); },
    refresh: () => { refreshes += 1; return Promise.resolve({}); },
    get: () => Promise.resolve({ lists: [], selected: "" }),
  };
  vm.createContext(sandbox);
  vm.runInContext(editorSrc, sandbox);
  // Let the async init settle.
  await new Promise((resolve) => setImmediate(resolve));

  // The editor loaded the saved book: both lists render a pick row.
  const bookEl = byId("lists-book");
  assert.ok(bookEl.children.length >= 2, "both saved lists must render a pick row");

  // Add a list, then save: the whole book goes through sentryHudLists.set.
  byId("lists-add").fire("click");
  assert.ok(savedBookArg === null, "adding must not save yet");
  byId("lists-save").fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(savedBookArg && Array.isArray(savedBookArg.lists), "save must send the whole book");
  assert.strictEqual(savedBookArg.lists.length, 3, "the added list must be in the saved book");
  assert.ok(savedBookArg.lists.some((v) => v.id === "friends"), "the saved list must survive");
  assert.ok(savedBookArg.lists.some((v) => v.id === "list-1"), "the new list must be saved");

  // Refresh routes through the main process.
  byId("lists-refresh").fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(refreshes, 1, "refresh must route through the bridge");

  // The editor surface is wired in the control window markup.
  const htmlSrc = fs.readFileSync(path.join(root, "src", "renderer", "settings.html"), "utf8");
  assert.ok(htmlSrc.includes('id="lists-editor"'), "the editor section must exist");
  assert.ok(htmlSrc.includes('<script src="contact-lists-editor.js">'), "the editor script must load");
  const editorIdx = htmlSrc.indexOf('<script src="contact-lists-editor.js">');
  const sectionIdx = htmlSrc.indexOf('id="lists-editor"');
  assert.ok(sectionIdx > 0 && editorIdx > sectionIdx, "the editor script must load after its section");
  function collect(el, out) {
    for (const c of el.children || []) { out.push(c); collect(c, out); }
    return out;
  }
  const removeButtons = () => collect(bookEl, []).filter((e) => e.textContent === "Remove");
  const beforeRemove = removeButtons().length;
  assert.ok(beforeRemove >= 1, "a filter row must have a Remove button");
  removeButtons()[0].fire("click");
  assert.strictEqual(removeButtons().length, beforeRemove - 1, "Remove must drop that filter row");

  console.log("contact-lists-editor.js: editor load + save path: ok");
}

async function main() {
  await testMainSeams();
  await testPreloads();
  await testEditor();
  console.log("# done test_hud8_contact_lists.js");
}

main().catch((err) => { console.error(err); process.exit(1); });
