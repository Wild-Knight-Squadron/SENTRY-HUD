// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #45: grouped filter-list widgets show the
 * players under each group; collapse/expand in interact mode; new players
 * in collapsed groups get a temporary row (10 s) that can flash; options
 * to turn both behaviors off.
 *
 * Synthetic fixtures only (no real player handles, no network, no
 * Electron). Timers are injected (fake clock) so the 10-second window is
 * testable without waiting.
 *
 * - settings-store.js: the two persisted booleans (both default on),
 *   normalization (missing/garbage -> true), persistence.
 * - main.js seam: contactListsPayload() shapes the grouped rows with a
 *   display name (name: r.handle - fails on main, where the grouped rows
 *   carried only raw handles and the overlay drew empty lines) and carries
 *   the grouped-lists options for a restart-free settings push.
 * - overlay.js: groups expanded by default; the header is a button-like
 *   control (chevron + aria-expanded) that collapses/expands ONLY that
 *   group in interact mode and is not interactive in play mode; collapsed
 *   state survives re-renders and refresh; new players in a collapsed
 *   group show a temporary row for exactly 10 s (repeated payloads do not
 *   reset or duplicate it; multiple new players get their own rows and
 *   timers; fall-off removes the row and clears the timer; expanding
 *   during the window shows the full group and clears the peek; the first
 *   payload never triggers); the flash class honors the option and
 *   prefers-reduced-motion; no inline style attributes (CSP).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
const cssSrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.css"), "utf8");

// --- 1. settings-store: the two options ---------------------------------
{
  const store = require(path.join(root, "src", "main", "settings-store.js"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud-45-"));
  const s = store.createSettingsStore({ userDataPath: dir });

  // Both enabled by default (missing key).
  assert.deepStrictEqual(s.loadGroupedLists(), {
    collapsedGroupNewPlayerPeek: true,
    collapsedGroupFlashNewPlayer: true,
  });

  // Only a real boolean false turns an option off; junk falls back to on.
  assert.deepStrictEqual(
    s.saveGroupedLists({ collapsedGroupNewPlayerPeek: false }),
    { collapsedGroupNewPlayerPeek: false, collapsedGroupFlashNewPlayer: true });
  assert.deepStrictEqual(s.loadGroupedLists(), {
    collapsedGroupNewPlayerPeek: false,
    collapsedGroupFlashNewPlayer: true,
  });
  assert.deepStrictEqual(
    s.saveGroupedLists("garbage"),
    { collapsedGroupNewPlayerPeek: true, collapsedGroupFlashNewPlayer: true });
  assert.deepStrictEqual(
    s.saveGroupedLists({ collapsedGroupFlashNewPlayer: "yes" }),
    { collapsedGroupNewPlayerPeek: true, collapsedGroupFlashNewPlayer: true });
  assert.deepStrictEqual(
    s.saveGroupedLists({ collapsedGroupNewPlayerPeek: true, collapsedGroupFlashNewPlayer: false }),
    { collapsedGroupNewPlayerPeek: true, collapsedGroupFlashNewPlayer: false });

  // Persisted under their own settings key (outside the lists book).
  const raw = JSON.parse(fs.readFileSync(path.join(dir, "sentry-hud-settings.json"), "utf8"));
  assert.ok(store.GROUPED_LISTS_KEY in raw, "stored under its own settings key");
  assert.deepStrictEqual(raw[store.GROUPED_LISTS_KEY], {
    collapsedGroupNewPlayerPeek: true,
    collapsedGroupFlashNewPlayer: false,
  });

  // load() normalizes the key on read too.
  assert.deepStrictEqual(s.load()[store.GROUPED_LISTS_KEY], {
    collapsedGroupNewPlayerPeek: true,
    collapsedGroupFlashNewPlayer: false,
  });

  fs.rmSync(dir, { recursive: true, force: true });
  console.log("settings-store: grouped-lists options defaults/persistence/normalization: ok");
}

// --- 2. main.js seam: grouped rows carry a display name + options -------
// The observed-book rows the sandbox feeds to contactListsPayload (same
// shape as the test_hud28 fixtures; synthetic handles only).
const rowA = {
  id: "obs:a", handle: "SynthPilotA", org: "sid-wks", rep: 80, conduct: [], playstyle: [],
  repAvailable: false, lastSeenAt: Date.now(),
  fields: { "mainOrg.name": "Wing Watch", "player.reputationScore": 80 },
};
const rowB = {
  id: "obs:b", handle: "SynthPilotB", org: "sid-ind", rep: 60, conduct: [], playstyle: [],
  repAvailable: false, lastSeenAt: Date.now(),
  fields: { "mainOrg.name": "Independents", "player.reputationScore": 60 },
};
function runMainSandbox(optsExtra, lists) {
  const cl = require(path.join(root, "src", "main", "contact-lists.js"));
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf("// --- HUD-8: filtered contact lists (ticket 1419) ---");
  const end = mainSrc.indexOf("function pushContactListsToOverlay()");
  assert.ok(start > 0 && end > start, "HUD-8 block must be found in main.js");
  const block = mainSrc.slice(start, end);
  const sandbox = {
    settingsStore: Object.assign({ loadContacts: () => [] }, optsExtra || {}),
    listsBook: cl.normalizeContactLists({ lists: lists, selected: "" }),
    contactRows: [],
    contactRowsState: "idle",
    LIST_PUSH_CAP: 24,
    hydratedFieldsByHandle: new Map(),
    citizenLookupClient: () => ({ lookup: async () => ({ state: "error" }) }),
    reputationReportsClient: () => ({ publicView: async () => ({ state: "unavailable" }) }),
    contactLists: cl,
    listTable: require(path.join(root, "src", "shared", "list-table.js")),
    observedBook: { allRows: () => [rowA, rowB] },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.contactListsPayload = contactListsPayload;", sandbox);
  return sandbox.contactListsPayload();
}
{
  const cl = require(path.join(root, "src", "main", "contact-lists.js"));
  const list = {
    id: "grouped", name: "Grouped", show: true, groupBy: "mainOrg.name",
    expanded: true,
    filters: cl.group("any", cl.rule("rep", "gte", "1")),
  };

  // With the options stored (peek off, flash on) the payload carries them.
  const payload = runMainSandbox(
    {
      loadGroupedLists: () => ({
        collapsedGroupNewPlayerPeek: false,
        collapsedGroupFlashNewPlayer: true,
      }),
    },
    [list],
  );
  // (payload objects are vm-realm; compare values, not prototypes)
  assert.strictEqual(payload.groupedLists.collapsedGroupNewPlayerPeek, false);
  assert.strictEqual(payload.groupedLists.collapsedGroupFlashNewPlayer, true);
  assert.ok(Object.keys(payload.groupedLists).length === 2,
    "the payload carries the stored grouped-lists options");

  const grouped = payload.lists.find((l) => l.id === "grouped");
  assert.ok(Array.isArray(grouped.groups) && grouped.groups.length === 2, "two groups");
  // ISSUE #45 REGRESSION (fails on main): every grouped row carries a
  // display name, so the overlay no longer draws empty lines under the
  // group header.
  for (const g of grouped.groups) {
    assert.ok(Array.isArray(g.rows) && g.rows.length > 0, "each group has rows");
    for (const r of g.rows) {
      assert.strictEqual(typeof r.name, "string", "group rows carry a name key");
      assert.ok(r.name.length > 0, "group row names are not empty");
    }
  }
  const allHandles = grouped.groups.flatMap((g) => g.rows.map((r) => r.name)).sort();
  assert.deepStrictEqual(allHandles, ["SynthPilotA", "SynthPilotB"],
    "group rows show the player handles under their groups");

  // Expanded lists also hydrate the group rows for the table view.
  for (const g of grouped.groups) {
    for (const r of g.rows) {
      assert.ok(r.fields && typeof r.fields === "object", "expanded group rows carry fields");
    }
  }

  // No settingsStore seam (the sandbox default) -> both options on.
  const defPayload = runMainSandbox({}, [list]);
  assert.strictEqual(defPayload.groupedLists.collapsedGroupNewPlayerPeek, true,
    "peek option defaults to on when the store is unavailable");
  assert.strictEqual(defPayload.groupedLists.collapsedGroupFlashNewPlayer, true,
    "flash option defaults to on when the store is unavailable");

  console.log("main.js: grouped rows carry display names + payload options: ok");
}

// --- 3. overlay.js: rendering + collapse/peek/flash behavior ------------
function makeEl(tag) {
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    children: [],
    hidden: false,
    disabled: false,
    type: "",
    dataset: {},
    attrs: {},
    className: "",
    _text: "",
    listeners: {},
    style: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    set textContent(v) { this._text = String(v); this.children.length = 0; },
    get textContent() { return this._text; },
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
    removeEventListener() {},
    dispatch(t, ev) { (this.listeners[t] || []).forEach((fn) => fn(ev || {})); },
  };
  return el;
}

function makeOverlayEnv() {
  let nowMs = 0;
  let nextId = 1;
  const timers = [];
  const win = {
    SentryOverlayUi: { create: () => ({ render: () => 0 }) },
    sentryHud: {},
    innerWidth: 1920,
    innerHeight: 1080,
    listeners: {},
    addEventListener(t, fn) { (this.listeners[t] = this.listeners[t] || []).push(fn); },
  };
  const handlers = {};
  win.sentryHud = {
    onTags: () => {},
    onMode: (cb) => { handlers.mode = cb; },
    onWidgetSettings: (cb) => { handlers.widgetSettings = cb; },
    onAccount: () => {},
    onContactLists: (cb) => { handlers.lists = cb; },
  };
  const panel = makeEl("div");
  panel.id = "hud-lists";
  const stage = makeEl("div");
  stage.id = "hud-stage";
  const sandbox = {
    window: win,
    document: {
      body: { setAttribute: () => {}, dataset: {} },
      getElementById: (id) => (id === "hud-lists" ? panel : id === "hud-stage" ? stage : null),
      createElement: (tag) => makeEl(tag),
    },
    console,
    setTimeout: (fn, ms) => {
      const t = { id: nextId++, fn: fn, ms: Number(ms) || 0, at: nowMs, cleared: false, fired: false };
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => { if (t && typeof t === "object") t.cleared = true; },
    SentryHudAuth: require(path.join(root, "src", "renderer", "auth-state.js")),
  };
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  function advance(ms) {
    nowMs += ms;
    for (const t of timers) {
      if (!t.cleared && !t.fired && t.at + (t.ms || 0) <= nowMs) { t.fired = true; t.fn(); }
    }
  }
  const pendingTimers = () => timers.filter((t) => !t.cleared && !t.fired);
  function cardOf() {
    return panel.children[0];
  }
  function groupHeads(card) {
    return card.children.filter((c) => c.className && c.className.indexOf("overlay-lists-group-head") === 0);
  }
  function rowLists(card) {
    return card.children.filter((c) => c.className && c.className.indexOf("overlay-lists-rows") === 0);
  }
  function rowNames(card) {
    return rowLists(card).map((ul) => ul.children.map((li) => li.children[0].textContent));
  }
  return { win, panel, handlers, advance, pendingTimers, timers, cardOf, groupHeads, rowLists, rowNames };
}

const mkRow = (handle) => ({
  id: "p:" + handle,
  name: handle,
  org: "WKS",
  rep: 50,
  conduct: [],
  playstyle: [],
});
const mkGroup = (key, label, handles) => ({
  key: key,
  label: label,
  count: handles.length,
  noValue: key === "",
  rows: handles.map(mkRow),
});
const mkList = (groups) => ({
  id: "L1",
  name: "L1",
  selected: true,
  repUnavailable: false,
  fields: ["mainOrg", "rep"],
  groupBy: "mainOrg.name",
  groups: groups,
  rows: [],
  total: groups.reduce((n, g) => n + g.count, 0),
  needsSignIn: false,
});
const mkPayload = (groups, opts) => ({
  state: "ready",
  repAvailable: false,
  overlayLayout: "per-list",
  groupedLists: Object.assign({
    collapsedGroupNewPlayerPeek: true,
    collapsedGroupFlashNewPlayer: true,
  }, opts || {}),
  lists: [mkList(groups)],
  message: "",
});
const CLICK = { button: 0, clientX: 5, clientY: 5, stopPropagation() {}, preventDefault() {} };

// --- 3a. expanded by default; collapse/expand in interact mode ----------
{
  const env = makeOverlayEnv();
  env.handlers.mode("interact");
  env.handlers.lists(mkPayload([
    mkGroup("ww", "Wing Watch", ["SynthA", "SynthB"]),
    mkGroup("ind", "Independents", ["SynthC"]),
  ]));

  const card = env.cardOf();
  const heads = env.groupHeads(card);
  assert.strictEqual(heads.length, 2, "one header per group");
  // Header is a button-like control, expanded by default.
  assert.strictEqual(heads[0].tagName, "BUTTON", "the group header is a button-like control");
  assert.strictEqual(heads[0].getAttribute("aria-expanded"), "true", "groups are expanded by default");
  assert.strictEqual(heads[0].children[0].className, "overlay-lists-group-chev", "chevron renders");
  assert.strictEqual(heads[0].children[1].textContent, "Wing Watch");
  assert.strictEqual(heads[0].children[2].textContent, "2");
  // The players render under each group header (issue #45 core fix).
  assert.deepStrictEqual(env.rowNames(card), [["SynthA", "SynthB"], ["SynthC"]]);

  // Interact mode: the header has a click control and does not start a
  // widget drag (pointerdown stopPropagation).
  assert.ok(heads[0].listeners.click && heads[0].listeners.click.length === 1, "interact header is clickable");
  assert.ok(heads[0].listeners.pointerdown && heads[0].listeners.pointerdown.length >= 1, "drag start is stopped");

  // Collapsing the SECOND group hides only that group's rows.
  heads[1].dispatch("click", CLICK);
  let card2 = env.cardOf();
  let heads2 = env.groupHeads(card2);
  assert.strictEqual(heads2[1].getAttribute("aria-expanded"), "false", "clicked group is collapsed");
  assert.strictEqual(heads2[0].getAttribute("aria-expanded"), "true", "the other group is untouched");
  assert.deepStrictEqual(env.rowNames(card2), [["SynthA", "SynthB"]], "only the collapsed group loses its rows");

  // The 15-second refresh: a repeated payload keeps the collapsed state.
  env.handlers.lists(mkPayload([
    mkGroup("ww", "Wing Watch", ["SynthA", "SynthB"]),
    mkGroup("ind", "Independents", ["SynthC"]),
  ]));
  const heads3 = env.groupHeads(env.cardOf());
  assert.strictEqual(heads3[1].getAttribute("aria-expanded"), "false", "collapsed state survives a refresh payload");
  assert.strictEqual(heads3[0].getAttribute("aria-expanded"), "true");

  // Expanding again brings the rows back.
  heads3[1].dispatch("click", CLICK);
  const heads4 = env.groupHeads(env.cardOf());
  assert.strictEqual(heads4[1].getAttribute("aria-expanded"), "true");
  assert.deepStrictEqual(env.rowNames(env.cardOf()), [["SynthA", "SynthB"], ["SynthC"]]);

  console.log("overlay.js: expanded by default + interact collapse/expand + state survives refresh: ok");
}

// --- 3b. play mode: headers are not interactive --------------------------
{
  const env = makeOverlayEnv();
  // mode stays "play" (the default).
  env.handlers.lists(mkPayload([
    mkGroup("ww", "Wing Watch", ["SynthA"]),
  ]));
  const head = env.groupHeads(env.cardOf())[0];
  assert.strictEqual(head.getAttribute("aria-expanded"), "true");
  assert.ok(!head.listeners.click || head.listeners.click.length === 0, "play-mode header is not clickable");
  assert.strictEqual(head.disabled, true, "play-mode header is disabled");
  console.log("overlay.js: play mode headers are not interactive: ok");
}

// --- 3c. new player in a collapsed group: peek + flash window ------------
{
  const env = makeOverlayEnv();
  env.handlers.mode("interact");
  // Seed (first payload): two players, group expanded.
  env.handlers.lists(mkPayload([
    mkGroup("ww", "Wing Watch", ["SynthA", "SynthB"]),
    mkGroup("ind", "Independents", ["SynthC"]),
  ]));
  // Collapse Independents.
  env.groupHeads(env.cardOf())[1].dispatch("click", CLICK);
  assert.strictEqual(env.rowNames(env.cardOf()).length, 1, "collapsed group shows no rows");
  assert.strictEqual(env.pendingTimers().length, 0, "no temporary timers yet");

  // A new player joins the COLLAPSED group -> temporary row + flash.
  env.handlers.lists(mkPayload([
    mkGroup("ww", "Wing Watch", ["SynthA", "SynthB"]),
    mkGroup("ind", "Independents", ["SynthC", "NewGuy"]),
  ]));
  let card = env.cardOf();
  const indRows = env.rowNames(card)[1];
  assert.deepStrictEqual(indRows, ["NewGuy"], "the new player appears under the collapsed group");
  const peekUl = env.rowLists(card)[1];
  assert.strictEqual(peekUl.className, "overlay-lists-rows overlay-lists-rows-peek");
  const peekLi = peekUl.children[0];
  assert.ok(peekLi.className.indexOf("overlay-lists-row-peek") !== -1, "temporary row class");
  assert.ok(peekLi.className.indexOf("overlay-lists-row-flash") !== -1, "flash class when the option is on");
  assert.strictEqual(env.pendingTimers().length, 1, "one 10-second timer for the peek");
  const peekTimer = env.timers.find((t) => !t.cleared && !t.fired);
  assert.strictEqual(peekTimer.ms, 10000, "the peek runs for 10 seconds");

  // A new player joins the EXPANDED group -> its row flashes (optional
  // behavior, option on).
  env.handlers.lists(mkPayload([
    mkGroup("ww", "Wing Watch", ["SynthA", "SynthB", "NewPilot"]),
    mkGroup("ind", "Independents", ["SynthC", "NewGuy"]),
  ]));
  card = env.cardOf();
  const wwRows = env.rowNames(card)[0];
  assert.deepStrictEqual(wwRows, ["SynthA", "SynthB", "NewPilot"], "expanded group shows all rows");
  const wwUl = env.rowLists(card)[0];
  const newPilotLi = wwUl.children[2];
  assert.ok(newPilotLi.className.indexOf("overlay-lists-row-flash") !== -1, "new row in an expanded group flashes");
  const oldLi = wwUl.children[0];
  assert.ok(oldLi.className.indexOf("overlay-lists-row-flash") === -1, "existing rows do not flash");
  assert.strictEqual(env.pendingTimers().length, 2, "peek + flash timers both run");

  // Repeated payloads during the window: no reset, no duplicate row.
  const timerIdsBefore = env.pendingTimers().map((t) => t.id).sort();
  env.handlers.lists(mkPayload([
    mkGroup("ww", "Wing Watch", ["SynthA", "SynthB", "NewPilot"]),
    mkGroup("ind", "Independents", ["SynthC", "NewGuy"]),
  ]));
  assert.strictEqual(env.pendingTimers().length, 2, "repeated payloads do not add timers");
  assert.deepStrictEqual(env.pendingTimers().map((t) => t.id).sort(), timerIdsBefore, "the same timers keep running (no reset)");
  card = env.cardOf();
  assert.deepStrictEqual(env.rowNames(card)[1], ["NewGuy"], "no duplicate temporary row");

  // Just before 10 s: still visible. At 10 s: gone (folded back in).
  env.advance(9999);
  assert.deepStrictEqual(env.rowNames(env.cardOf())[1], ["NewGuy"], "still shown just before the window ends");
  env.advance(1);
  assert.strictEqual(env.rowNames(env.cardOf()).length, 1, "the temporary row is folded back after 10 s");
  assert.strictEqual(env.pendingTimers().length, 0, "all timers are done");

  console.log("overlay.js: collapsed-group peek + flash + 10 s window (fake timers): ok");
}

// --- 3d. edge cases: multiple new, fall-off, expand during the window ----
{
  const env = makeOverlayEnv();
  env.handlers.mode("interact");
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthC"]),
  ]));
  env.groupHeads(env.cardOf())[0].dispatch("click", CLICK);
  assert.strictEqual(env.rowNames(env.cardOf()).length, 0, "group collapsed");

  // Several new players arriving at once: each gets its own row + timer.
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthC", "M1", "M2", "M3"]),
  ]));
  let card = env.cardOf();
  assert.deepStrictEqual(env.rowNames(card)[0], ["M1", "M2", "M3"], "each new player gets its own temporary row");
  assert.strictEqual(env.pendingTimers().length, 3, "each new player has its own timer");

  // One falls off the list during the window: row removed, timer cleared.
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthC", "M1", "M3"]),
  ]));
  card = env.cardOf();
  assert.deepStrictEqual(env.rowNames(card)[0], ["M1", "M3"], "the fallen-off player's row is removed");
  assert.strictEqual(env.pendingTimers().length, 2, "the fallen-off player's timer is cleared");
  const m2Timer = env.timers.find((t) => t.ms === 10000 && env.pendingTimers().indexOf(t) === -1 && t.cleared);
  assert.ok(m2Timer, "a cleared timer exists for the fallen-off player");

  // Expanding the group during the window: full group shown, peek cleared.
  env.groupHeads(card)[0].dispatch("click", CLICK);
  card = env.cardOf();
  assert.deepStrictEqual(env.rowNames(card)[0], ["SynthC", "M1", "M3"], "expanding shows the full group");
  assert.strictEqual(env.pendingTimers().length, 0, "expanding clears the pending peeks for that group");

  // A player present in the PREVIOUS payload is not "new" after rejoining
  // the same group (membership tracking is per group, per payload).
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthC", "M1"]),
  ]));
  env.groupHeads(env.cardOf())[0].dispatch("click", CLICK);
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthC", "M1", "M2"]),
  ]));
  assert.deepStrictEqual(env.rowNames(env.cardOf())[0], ["M2"], "M2 is new to the group again after leaving it");

  console.log("overlay.js: multiple new players / fall-off / expand-during-window: ok");
}

// --- 3e. the first payload never triggers --------------------------------
{
  const env = makeOverlayEnv();
  env.handlers.mode("interact");
  // First payload for the list: seeds membership only.
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthA", "SynthB"]),
  ]));
  assert.strictEqual(env.pendingTimers().length, 0, "the first payload never triggers");
  // Collapse, then the SAME members arrive again: still not "new".
  env.groupHeads(env.cardOf())[0].dispatch("click", CLICK);
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthA", "SynthB"]),
  ]));
  assert.strictEqual(env.rowNames(env.cardOf()).length, 0, "seeded players are not treated as new");
  assert.strictEqual(env.pendingTimers().length, 0);
  // A genuinely new player does trigger after the seed.
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthA", "SynthB", "NewX"]),
  ]));
  assert.deepStrictEqual(env.rowNames(env.cardOf())[0], ["NewX"]);
  console.log("overlay.js: first payload seeds without triggering: ok");
}

// --- 3f. options off ------------------------------------------------------
{
  // peek off: new players in collapsed groups stay hidden, nothing flashes.
  const env = makeOverlayEnv();
  env.handlers.mode("interact");
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthA"]),
  ], {collapsedGroupNewPlayerPeek: false, collapsedGroupFlashNewPlayer: true }));
  env.groupHeads(env.cardOf())[0].dispatch("click", CLICK);
  env.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthA", "NewY"]),
  ], {collapsedGroupNewPlayerPeek: false, collapsedGroupFlashNewPlayer: true }));
  assert.strictEqual(env.rowNames(env.cardOf()).length, 0, "peek off: the new player stays hidden");
  assert.strictEqual(env.pendingTimers().length, 0, "peek off: nothing is armed");

  // flash off: the temporary row shows for 10 s WITHOUT the flash class.
  const env2 = makeOverlayEnv();
  env2.handlers.mode("interact");
  env2.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthA"]),
  ], {collapsedGroupNewPlayerPeek: true, collapsedGroupFlashNewPlayer: false }));
  env2.groupHeads(env2.cardOf())[0].dispatch("click", CLICK);
  env2.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthA", "NewZ"]),
  ], {collapsedGroupNewPlayerPeek: true, collapsedGroupFlashNewPlayer: false }));
  const li = env2.rowLists(env2.cardOf())[0].children[0];
  assert.deepStrictEqual(env2.rowNames(env2.cardOf())[0], ["NewZ"], "flash off: the row still shows");
  assert.ok(li.className.indexOf("overlay-lists-row-flash") === -1, "flash off: no flash class");
  assert.strictEqual(env2.pendingTimers().length, 1, "flash off: the row still folds back after 10 s");
  env2.advance(10000);
  assert.strictEqual(env2.rowNames(env2.cardOf()).length, 0, "flash off: folded back after the window");

  // Options change at runtime (settings push): a later payload's options
  // are honored without a reload.
  env2.handlers.lists(mkPayload([
    mkGroup("ind", "Independents", ["SynthA", "NewW"]),
  ], {collapsedGroupNewPlayerPeek: false, collapsedGroupFlashNewPlayer: false }));
  assert.strictEqual(env2.rowNames(env2.cardOf()).length, 0, "a runtime options change takes effect on the next payload");

  console.log("overlay.js: options off (peek / flash) + runtime changes: ok");
}

// --- 3g. unshaped group rows (renderer fallback) + unload cleanup --------
{
  const env = makeOverlayEnv();
  // Group rows that carry only a handle (the pre-fix main.js shape): the
  // renderer falls back to r.handle for the display name.
  env.handlers.lists({
    state: "ready",
    repAvailable: false,
    overlayLayout: "per-list",
    lists: [{
      id: "L1",
      name: "L1",
      selected: true,
      repUnavailable: false,
      fields: ["mainOrg"],
      groupBy: "mainOrg.name",
      groups: [{
        key: "ww", label: "Wing Watch", count: 1, noValue: false,
        rows: [{ id: "p:fallback", handle: "FallbackPilot", org: "WKS", rep: null }],
      }],
      rows: [],
      total: 1,
      needsSignIn: false,
    }],
    message: "",
  });
  assert.deepStrictEqual(env.rowNames(env.cardOf())[0], ["FallbackPilot"],
    "unshaped group rows fall back to the handle in the renderer");

  // A peek armed, then the window unloads: every pending timer is cleared.
  env.handlers.lists({
    state: "ready",
    repAvailable: false,
    overlayLayout: "per-list",
    lists: [{
      id: "L1",
      name: "L1",
      selected: true,
      repUnavailable: false,
      fields: ["mainOrg"],
      groupBy: "mainOrg.name",
      groups: [{
        key: "ww", label: "Wing Watch", count: 2, noValue: false,
        rows: [
          { id: "p:fallback", handle: "FallbackPilot", org: "WKS", rep: null },
          { id: "p:late", handle: "LatePilot", org: "WKS", rep: null },
        ],
      }],
      rows: [],
      total: 2,
      needsSignIn: false,
    }],
    message: "",
  });
  // Collapse (interact mode, so the header is clickable) so the new
  // player peeks under the collapsed group; then the window unloads.
  env.handlers.mode("interact");
  const heads = env.groupHeads(env.cardOf());
  heads[0].dispatch("click", CLICK);
  env.handlers.lists({
    state: "ready",
    repAvailable: false,
    overlayLayout: "per-list",
    lists: [{
      id: "L1",
      name: "L1",
      selected: true,
      repUnavailable: false,
      fields: ["mainOrg"],
      groupBy: "mainOrg.name",
      groups: [{
        key: "ww", label: "Wing Watch", count: 3, noValue: false,
        rows: [
          { id: "p:fallback", handle: "FallbackPilot", org: "WKS", rep: null },
          { id: "p:late", handle: "LatePilot", org: "WKS", rep: null },
          { id: "p:verylate", handle: "VeryLatePilot", org: "WKS", rep: null },
        ],
      }],
      rows: [],
      total: 3,
      needsSignIn: false,
    }],
    message: "",
  });
  assert.strictEqual(env.pendingTimers().length, 1, "a peek is armed for the new player");
  assert.ok(env.win.listeners.beforeunload && env.win.listeners.beforeunload.length === 1,
    "the overlay wires a beforeunload cleanup");
  env.win.listeners.beforeunload.forEach((fn) => fn());
  assert.strictEqual(env.pendingTimers().length, 0, "window unload clears every pending timer");

  console.log("overlay.js: handle fallback + unload clears timers: ok");
}

// --- 4. CSS + CSP ---------------------------------------------------------
{
  for (const cls of [
    "overlay-lists-group-head",
    "overlay-lists-group-chev",
    "overlay-lists-group-collapsed",
    "overlay-lists-rows-peek",
    "overlay-lists-row-peek",
    "overlay-lists-row-flash",
  ]) {
    assert.ok(cssSrc.indexOf("." + cls) !== -1, "overlay.css has a rule for " + cls);
  }
  assert.ok(cssSrc.indexOf("@keyframes overlay-lists-flash") !== -1, "the flash animation exists");
  assert.ok(cssSrc.indexOf("prefers-reduced-motion") !== -1, "reduced-motion is respected");
  const rmBlock = cssSrc.slice(cssSrc.indexOf("prefers-reduced-motion"));
  assert.ok(rmBlock.indexOf("overlay-lists-row-flash") !== -1 && rmBlock.indexOf("animation: none") !== -1,
    "reduced-motion replaces the flash with a steady highlight");
  assert.ok(cssSrc.indexOf("rgba(0, 180, 216") !== -1, "the flash uses the HUD cyan");
  assert.ok(cssSrc.indexOf("body[data-mode=\"interact\"] .overlay-lists-group-head") !== -1,
    "the header is only clickable in interact mode (cursor)");

  // CSP: no inline style attributes in the code. (The CSSOM property
  // pattern el.style.x = ... is the allowed form under style-src 'self'
  // and is used for the drag/drop positions; the doc comment describing
  // it is not code.)
  assert.strictEqual(overlaySrc.indexOf('setAttribute("style"'), -1, "no inline style attributes");
  const noComments = overlaySrc
    .replace(/\/*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  assert.strictEqual(noComments.indexOf('style="'), -1, "no inline style=\"...\" attributes in code");

  console.log("css/csp: flash styles, reduced-motion, no inline styles: ok");
}

// --- 5. settings window wiring -------------------------------------------
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  assert.ok(mainSrc.indexOf('ipcMain.handle("grouped-lists:options-get"') !== -1, "main: options-get handler");
  assert.ok(mainSrc.indexOf('ipcMain.handle("grouped-lists:options-set"') !== -1, "main: options-set handler");
  const setHandler = mainSrc.slice(mainSrc.indexOf('ipcMain.handle("grouped-lists:options-set"'));
  assert.ok(setHandler.indexOf("pushContactListsToOverlay()") !== -1, "options-set pushes the overlay (no restart)");

  const preSrc = fs.readFileSync(path.join(root, "src", "preload", "settings-preload.js"), "utf8");
  assert.ok(preSrc.indexOf('ipcRenderer.invoke("grouped-lists:options-get")') !== -1, "preload: options-get bridge");
  assert.ok(preSrc.indexOf('ipcRenderer.invoke("grouped-lists:options-set"') !== -1, "preload: options-set bridge");

  const htmlSrc = fs.readFileSync(path.join(root, "src", "renderer", "settings.html"), "utf8");
  assert.ok(htmlSrc.indexOf('id="lists-grouped"') !== -1, "settings: the Grouped lists section");
  assert.ok(htmlSrc.indexOf('id="lg-peek"') !== -1, "settings: the peek checkbox");
  assert.ok(htmlSrc.indexOf('id="lg-flash"') !== -1, "settings: the flash checkbox");
  assert.ok(htmlSrc.indexOf("Temporarily show new players in collapsed groups (10 seconds)") !== -1);
  assert.ok(htmlSrc.indexOf("Flash new players in collapsed groups") !== -1);
  assert.ok(htmlSrc.indexOf('<script src="grouped-lists-options.js">') !== -1, "settings loads the options script");

  const glSrc = fs.readFileSync(path.join(root, "src", "renderer", "grouped-lists-options.js"), "utf8");
  new vm.Script(glSrc, { filename: "grouped-lists-options.js" }); // syntax check
  assert.ok(glSrc.indexOf("flash.disabled = !peekOn") !== -1, "flash disabled while the temporary display is off");
  assert.ok(glSrc.indexOf("groupOptionsGet") !== -1 && glSrc.indexOf("groupOptionsSet") !== -1, "options script uses the bridge");

  console.log("settings wiring: html/preload/main/options script: ok");
}

console.log("# done test_hud45_grouped_filter_lists.js");
