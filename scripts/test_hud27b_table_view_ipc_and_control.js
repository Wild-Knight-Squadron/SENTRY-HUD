// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD #27 (b): regression coverage for the two areas the #27 checkpoint
 * harness did not exercise:
 *  1. the real "contact-lists:table-view" IPC handler in main.js - the
 *     expand/collapse and sort state the overlay sends must survive
 *     normalization, persist through the settings store and re-push, and
 *     junk changes must be ignored (no push, no save).
 *  2. the control window's Observed Players table - default columns keep
 *     the 0.1.5 look, chosen catalog columns (including legacy ids and
 *     avatar fallback) render, and the column picker + avatar toggles go
 *     through sentryHudObserved.setColumns.
 *
 * The handler blocks are sliced out of the real sources and run in a vm
 * with stubbed state (same convention as test_hud_contact_lists_ipc.js).
 * Synthetic fixtures only (SynthPilotA/B/C, TEST/WKS org SIDs).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const cl = require(path.join(root, "src", "main", "contact-lists.js"));
const lt = require(path.join(root, "src", "shared", "list-table.js"));
const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
const settingsSrc = fs.readFileSync(path.join(root, "src", "renderer", "settings.js"), "utf8");
const catalogSrc = fs.readFileSync(path.join(root, "src", "shared", "field-catalog.js"), "utf8");

// --- 1. contact-lists:table-view handler (real main.js slice) ---
{
  const start = mainSrc.indexOf("// v0.1.6 (issue #27): the overlay changes one list's");
  const end = mainSrc.indexOf('ipcMain.handle("contact-lists:refresh"');
  assert.ok(start > 0 && end > start, "table-view handler region must be found in main.js");
  const block = mainSrc.slice(start, end);

  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => { assert.ok(!handlers.has(ch), "duplicate " + ch); handlers.set(ch, fn); } };
  const saved = [];
  const pushed = [];
  const baseBook = cl.normalizeContactLists({
    lists: [
      { id: "friends", name: "Friends", filters: cl.group("any"), fields: ["mainOrg"] },
      { id: "watch", name: "Watch", filters: cl.group("any"), fields: ["mainOrg"] },
    ],
    selected: "friends",
  });
  const sandbox = {
    ipcMain,
    contactLists: cl,
    listsBook: baseBook,
    settingsStore: { saveLists: (b) => { saved.push(JSON.parse(JSON.stringify(b))); } },
    pushContactListsToOverlay: () => { pushed.push(1); },
    console,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  const handler = handlers.get("contact-lists:table-view");
  assert.ok(handler, "table-view handler registered");

  // Expand a list: state survives normalization, persists, re-pushes.
  const r1 = handler({}, { id: "friends", expanded: true });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r1)), { ok: true }, "expand accepted");
  assert.strictEqual(sandbox.listsBook.lists[0].expanded, true, "expanded remembered in the live book");
  assert.strictEqual(pushed.length, 1, "payload re-pushed after expand");
  assert.strictEqual(saved.length, 1, "book persisted after expand");
  assert.strictEqual(saved[0].lists[0].expanded, true, "persisted book carries expanded");

  // Sort change: same list, view keys only.
  const r2 = handler({}, { id: "friends", tableSort: "rep", tableDir: "desc" });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r2)), { ok: true }, "sort change accepted");
  assert.strictEqual(sandbox.listsBook.lists[0].tableSort, "rep");
  assert.strictEqual(sandbox.listsBook.lists[0].tableDir, "desc");
  assert.strictEqual(pushed.length, 2);
  assert.strictEqual(saved.length, 2);

  // The other list is untouched, and the rest of the edited list survives.
  assert.strictEqual(sandbox.listsBook.lists[1].expanded, false, "other lists untouched");
  assert.strictEqual(sandbox.listsBook.lists[0].name, "Friends", "list name kept");
  assert.deepStrictEqual(Array.from(sandbox.listsBook.lists[0].fields), ["mainOrg"], "row fields kept");

  // Collapse back.
  handler({}, { id: "friends", expanded: false });
  assert.strictEqual(sandbox.listsBook.lists[0].expanded, false, "collapse remembered");

  // Junk is ignored: unknown id, non-object, unknown keys.
  const beforePush = pushed.length;
  const beforeSave = saved.length;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(handler({}, { id: "nope", expanded: true }))), { ok: false }, "unknown list refused");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(handler({}, null))), { ok: false }, "junk change refused");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(handler({}, { id: "friends", tableColumns: ["bogus"], expanded: "yes" }))), { ok: true }, "view keys only");
  assert.strictEqual(sandbox.listsBook.lists[0].expanded, false, "expanded is not overwritten by junk");
  assert.deepStrictEqual(sandbox.listsBook.lists[0].tableColumns, [], "table columns are not settable through the view channel");
  assert.strictEqual(pushed.length, beforePush + 1, "only the accepted change re-pushed");
  assert.strictEqual(saved.length, beforeSave + 1, "only the accepted change persisted");
  console.log("main.js contact-lists:table-view: expand/sort persist, junk ignored: ok");
}

// --- 2. control window Observed Players table (real settings.js slice) ---
{
  const start = settingsSrc.indexOf("  function formatTime(ts) {");
  const end = settingsSrc.indexOf("  function wireObserved() {");
  assert.ok(start > 0 && end > start, "observed-table region must be found in settings.js");
  const block = settingsSrc.slice(start, end);

  function makeEl(tag) {
    const el = {
      tagName: tag, children: [], attrs: {}, dataset: {}, style: {}, listeners: {}, className: "", hidden: false, _text: "",
      appendChild(c) { this.children.push(c); return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
      removeEventListener() {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); if (v === "") this.children = []; },
    };
    return el;
  }
  function walk(el, out = []) { for (const c of el.children) { out.push(c); walk(c, out); } return out; }

  const PNG = "data:image/png;base64,iVBORw0KGgo=";
  const rowA = {
    handle: "SynthPilotA", org: "TEST", rep: 90, lookupState: "ready", lastSeenAt: 1735000000000,
    conduct: [], playstyle: [],
    fields: {
      "player.repScore": 90, "mainOrg.sid": "TEST", "mainOrg.name": "Test Org",
      "player.avatar": PNG, "player.displayName": "Alpha",
    },
  };
  const rowB = {
    handle: "SynthPilotB", org: "WKS", rep: 40, lookupState: "ready", lastSeenAt: 1735000001000,
    conduct: ["helpful"], playstyle: [],
    fields: {
      "player.repScore": 40, "mainOrg.sid": "WKS", "mainOrg.name": "Wing Squad",
      "mainOrg.avatar": "https://example.invalid/b.png", "affiliateOrgs.names": ["ORGX"],
    },
  };
  const payload = (observedTable) => ({
    totalObserved: 2,
    tabs: [{ id: "all", name: "All", total: 2, rows: [rowA, rowB], repUnavailable: false }],
    observedTable,
  });

  function renderTable(observedTable) {
    const byId = {
      "observed-tabs": makeEl("div"),
      "observed-body": makeEl("div"),
      "observed-note": makeEl("p"),
      "observed-count-badge": makeEl("span"),
      "observed-columns-body": makeEl("div"),
    };
    const sent = [];
    const documentStub = {
      getElementById: (id) => byId[id] || null,
      createElement: (t) => makeEl(t),
      addEventListener() {},
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const sandbox = { document: documentStub, console, JSON, Number, String, Array, Object, Promise, Date };
    // Module-scope state the sliced region reads/assigns (settings.js IIFE):
    sandbox.activeObservedTabId = "all";
    sandbox.lastObservedPayload = null;
    // The sliced code uses Object.hasOwn / Object.fromEntries; give the vm
    // context the same globals the host has (a plain object literal sandbox
    // does not inherit them automatically).
    sandbox.hasOwn = Object.hasOwn.bind(Object);
    sandbox.fromEntries = Object.fromEntries.bind(Object);
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.SentryFieldCatalog = require(path.join(root, "src", "shared", "field-catalog.js"));
    sandbox.SentryHudListTable = lt;
    sandbox.sentryHudObserved = { setColumns: (c) => { sent.push(JSON.parse(JSON.stringify(c))); return Promise.resolve(payload(null)); } };
    vm.createContext(sandbox);
    vm.runInContext(catalogSrc, sandbox);
    vm.runInContext(block, sandbox);
    vm.runInContext("this.renderObservedPlayers = renderObservedPlayers;", sandbox);
    vm.runInContext("renderObservedPlayers(" + JSON.stringify(payload(observedTable)) + ");", sandbox);
    return { byId, sent };
  }

  // Default columns reproduce the 0.1.5 fixed table.
  const dflt = renderTable(null);
  let ths = walk(dflt.byId["observed-body"]).filter((e) => e.tagName === "th");
  assert.deepStrictEqual(ths.map((e) => e._text), ["Player", "Org", "Rep", "Tags", "Last Seen"], "default headers");
  assert.strictEqual(walk(dflt.byId["observed-body"]).filter((e) => e.tagName === "img").length, 0, "no avatars by default");
  assert.strictEqual(walk(dflt.byId["observed-body"]).filter((e) => e.className === "observed-tag").length, 1, "legacy tags column still drawn");

  // Chosen columns (legacy ids included) render instead, Last Seen stays last.
  const custom = renderTable({ columns: ["rep", "mainOrg.name", "affiliateOrgs.names"], playerAvatar: true, mainOrgAvatar: true });
  ths = walk(custom.byId["observed-body"]).filter((e) => e.tagName === "th");
  assert.deepStrictEqual(ths.map((e) => e._text), ["", "Player", "Rep", "Main org name", "Affiliate org names", "Last Seen"], "custom headers with avatar column");
  const imgs = walk(custom.byId["observed-body"]).filter((e) => e.tagName === "img");
  assert.strictEqual(imgs.length, 1, "only the available data: avatar is drawn");
  assert.ok(imgs[0].src === PNG || imgs[0].attrs.src === PNG, "the drawn avatar is the data: URI");
  const tds = walk(custom.byId["observed-body"]).filter((e) => e.tagName === "td").map((e) => e._text);
  assert.ok(tds.includes("90"), "rep value rendered");
  assert.ok(tds.includes("Test Org"), "main org name rendered");
  assert.ok(tds.includes("ORGX"), "affiliate org names rendered");
  assert.ok(!tds.includes("WKS"), "the missing avatar row shows no org avatar fallback image");

  // The column picker offers catalog columns and toggles through the bridge.
  const pickerBoxes = walk(custom.byId["observed-columns-body"]).filter((e) => e.tagName === "input" && (e.type === "checkbox" || e.attrs.type === "checkbox"));
  assert.ok(pickerBoxes.length > 10, "picker offers the catalog columns");
  const repBox = pickerBoxes.find((e) => e.listeners.change);
  assert.ok(repBox, "picker checkboxes are wired");
  // Toggle "player.title" (currently unchecked) through the picker.
  const titleItem = walk(custom.byId["observed-columns-body"]).find((e) => e.attrs["data-key"] === "player.title");
  assert.ok(titleItem, "player.title offered by the picker");
  const titleCb = walk(titleItem).find((e) => e.tagName === "input");
  assert.strictEqual(titleCb.checked, false, "player.title starts unchecked");
  titleCb.checked = true; // simulate the user checking the box
  titleCb.listeners.change[0]();
  assert.strictEqual(custom.sent.length, 1, "picker change goes through setColumns");
  assert.deepStrictEqual(custom.sent[0], { columns: ["rep", "mainOrg.name", "affiliateOrgs.names", "player.title"] }, "toggle appends the catalog key");

  // Avatar toggles go through the bridge too.
  const avatarBoxes = walk(custom.byId["observed-columns-body"]).filter((e) => e.className && String(e.className).indexOf("observed-column-avatar") !== -1);
  assert.strictEqual(avatarBoxes.length, 2, "player + main org avatar toggles");
  const playerAvatarCb = walk(avatarBoxes[0]).find((e) => e.tagName === "input");
  assert.strictEqual(playerAvatarCb.checked, true, "player avatar toggle starts on");
  playerAvatarCb.checked = false; // simulate the user unchecking the box
  playerAvatarCb.listeners.change[0]();
  assert.deepStrictEqual(custom.sent[1], { playerAvatar: false }, "avatar toggle sends only its own key");
  console.log("settings.js Observed Players: default/custom columns, picker, avatar fallback: ok");
}

console.log("# done test_hud27b_table_view_ipc_and_control.js");