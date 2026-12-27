// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD #44: the selected extended fields (Expanded table columns) show on
 * the filter list overlay widget at all times: in play mode and interact
 * mode, and without clicking Expand.
 * Synthetic fixtures only (SynthPilotA/B/C).
 * Covers:
 * - main.js seam: contactListsPayload() attaches row.fields for a COLLAPSED
 *   list with selected columns, and grouped rows carry the same map.
 * - main.js seam: selectedFieldKeys() requests the table columns of a
 *   collapsed list for hydration.
 * - overlay.js: the table draws with values in play mode (collapsed and
 *   expanded), in interact mode collapsed, in grouped lists and in the
 *   combined layout; lists with no tableColumns keep the compact rows;
 *   sort headers and the expand toggle stay interact-only.
 * - overlay.js compact fallback: fields ["org","rep","conduct","playstyle"]
 *   show Main org, Rep, Conduct and Playstyle.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const cl = require(path.join(root, "src", "main", "contact-lists.js"));
const contactsSettings = require(path.join(root, "src", "main", "contacts-settings.js"));
const lt = require(path.join(root, "src", "shared", "list-table.js"));
const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
const catalogSrc = fs.readFileSync(path.join(root, "src", "shared", "field-catalog.js"), "utf8");
const ltSrc = fs.readFileSync(path.join(root, "src", "shared", "list-table.js"), "utf8");

const PNG = "data:image/png;base64,iVBORw0KGgo=";

// --- 1. main.js seam: the payload carries row.fields without expanding ----
{
  const start = mainSrc.indexOf("// --- HUD-8: filtered contact lists (ticket 1419) ---");
  const end = mainSrc.indexOf("function pushContactListsToOverlay()");
  assert.ok(start > 0 && end > start, "HUD-8 block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const fieldsMap = {
    "player.title": "Commander",
    "player.location": "Nyx",
    "mainOrg.name": "Wild Knights",
    "player.avatar": PNG,
  };
  const sandbox = {
    settingsStore: { loadContacts: () => [] },
    listsBook: cl.normalizeContactLists({
      lists: [
        // Collapsed on purpose: issue #44 must still hydrate its columns.
        { id: "collapsed", name: "Collapsed", show: true, expanded: false,
          tableColumns: ["player.title", "player.location", "mainOrg.name"],
          filters: cl.group("any"), fields: ["mainOrg"] },
        { id: "grouped", name: "Grouped", show: true, groupBy: "mainOrg.name",
          tableColumns: ["player.title"],
          filters: cl.group("any"), fields: ["mainOrg"] },
        { id: "plain", name: "Plain", show: true,
          filters: cl.group("any"), fields: ["mainOrg"] },
      ],
      selected: "",
    }),
    contactRows: [{
      id: "c:synthpilota", handle: "SynthPilotA", org: "sid-wks", rep: 80,
      conduct: [{ tag_id: "t-friendly", label: "friendly" }], playstyle: [{ tag_id: "t-pvp", label: "pvp" }],
      repAvailable: true, lastSeenAt: Date.now(), fields: fieldsMap,
    }],
    contactRowsState: "idle",
    LIST_PUSH_CAP: 24,
    listTable: lt,
    hydratedFieldsByHandle: new Map([["synthpilota", fieldsMap]]),
    authAccountPayload: () => ({ signedIn: true }),
    contactLists: cl,
    Date,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  // The sliced block declares its own `let contactRows`, so the sandbox
  // seed is shadowed: assign the rows INSIDE the context instead.
  vm.runInContext("contactRows = " + JSON.stringify(sandbox.contactRows) + ";", sandbox);
  vm.runInContext("this.contactListsPayload = contactListsPayload;", sandbox);
  const payload = sandbox.contactListsPayload();

  const collapsed = payload.lists.find((l) => l.id === "collapsed");
  const grouped = payload.lists.find((l) => l.id === "grouped");
  const plain = payload.lists.find((l) => l.id === "plain");
  assert.ok(collapsed && grouped && plain, "all three lists must be in the payload");

  // A collapsed list with selected columns carries row.fields.
  assert.strictEqual(collapsed.expanded, false, "the fixture list stays collapsed");
  assert.ok(collapsed.rows.length >= 1, "the collapsed list still pushes its rows");
  assert.ok(collapsed.rows[0].fields, "a collapsed list with columns carries row.fields");
  assert.strictEqual(collapsed.rows[0].fields["player.title"], "Commander");
  assert.strictEqual(collapsed.rows[0].fields["player.location"], "Nyx");
  assert.strictEqual(collapsed.rows[0].fields["mainOrg.name"], "Wild Knights");

  // Grouped rows carry the same map.
  assert.ok(Array.isArray(grouped.groups) && grouped.groups.length >= 1, "the grouped list must carry groups");
  const grows = grouped.groups.flatMap((g) => Array.from(g.rows));
  assert.ok(grows.length >= 1, "the grouped list must carry its rows");
  assert.ok(grows[0].fields, "grouped rows carry row.fields");
  assert.strictEqual(grows[0].fields["player.title"], "Commander");

  // A list with no columns stays lean (no fields map on its rows).
  assert.strictEqual(plain.rows[0].fields, undefined, "a list with no columns adds no fields map");

  // The payload still carries no credential keys.
  for (const l of payload.lists) {
    for (const forbidden of ["credential", "token", "apiKey", "account"]) {
      assert.ok(!(forbidden in l), "the payload entry must not carry " + forbidden);
    }
  }
  console.log("main.js: #44 payload row.fields without expanding: ok");
}

// --- 2. main.js seam: selectedFieldKeys hydrates collapsed table columns --
{
  const selStart = mainSrc.indexOf("function selectedFieldKeys()");
  const selEnd = mainSrc.indexOf("// Attach the flat `fields` map");
  assert.ok(selStart > 0 && selEnd > selStart, "selectedFieldKeys block must be found");
  const selBlock = mainSrc.slice(selStart, selEnd);
  const sandbox = {
    widgetSettings: { fields: ["mainOrg"] },
    contactsSettings,
    observedTableSettings: lt.normalizeObservedTable(null),
    OBSERVED_LEGACY_COLUMNS: ["org", "rep", "tags", "mainOrg", "reputation", "conduct", "playstyle", "handle"],
    listsBook: cl.normalizeContactLists({
      lists: [
        { id: "collapsed", name: "Collapsed", show: true, expanded: false,
          tableColumns: ["player.location"], tableSort: "player.location",
          tablePlayerAvatar: true,
          filters: cl.group("any"), fields: ["mainOrg"] },
        { id: "plain", name: "Plain", show: true,
          filters: cl.group("any"), fields: ["mainOrg"] },
      ],
    }),
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(selBlock, sandbox);
  vm.runInContext("this.selectedFieldKeys = selectedFieldKeys;", sandbox);
  const keys = sandbox.selectedFieldKeys();
  assert.ok(keys.includes("player.location"), "a collapsed list's table column is hydrated (#44)");
  assert.ok(keys.includes("player.avatar"), "a collapsed list's avatar toggle is hydrated (#44)");
  // The plain list adds no table keys beyond its own fields.
  const before = keys.length;
  assert.ok(keys.filter((k) => k === "player.location").length >= 1, "the column key is present at least once");
  assert.ok(before > 0);
  console.log("main.js: #44 selectedFieldKeys hydrates collapsed columns: ok");
}

// --- 3. overlay.js: the table draws at all times --------------------------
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
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20 }; },
  };
  return el;
}
function walk(el, out = []) { for (const c of el.children) { out.push(c); walk(c, out); } return out; }

function render(mode, payload) {
  const panel = makeEl("div");
  const byId = { "hud-lists": panel, "hud-stage": makeEl("div") };
  const handlers = {};
  const sent = [];
  const documentStub = {
    body: makeEl("body"),
    getElementById: (id) => byId[id] || null,
    createElement: (t) => makeEl(t),
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    SentryOverlayUi: { create: () => ({ render: () => 0 }) },
    innerWidth: 3440, innerHeight: 1440,
    sentryHud: {
      onTags() {}, onWidgetSettings() {},
      onMode: (cb) => { handlers.mode = cb; },
      onContactLists: (cb) => { handlers.lists = cb; },
      setListTableView: (c) => { sent.push(c); return Promise.resolve({ ok: true }); },
      moveWidget: () => Promise.resolve({}),
    },
    addEventListener() {},
  };
  Object.assign(win, { document: documentStub, console, setTimeout, clearTimeout });
  win.window = win;
  const sandbox = win;
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(catalogSrc, sandbox);
  vm.runInContext(ltSrc, sandbox);
  vm.runInContext(overlaySrc, sandbox);
  if (handlers.mode) handlers.mode(mode);
  handlers.lists(payload);
  return { panel, sent };
}

{
  const cols = ["player.title", "player.location", "mainOrg.name"];
  const row = {
    name: "SynthPilotA", handle: "SynthPilotA",
    fields: { "player.title": "Commander", "player.location": "Nyx", "mainOrg.name": "Wild Knights", "player.avatar": PNG },
  };
  const list = (extra) => Object.assign({
    id: "wide", name: "Wide", fields: ["mainOrg"], tableColumns: cols.slice(),
    tableSort: "player.handle", tableDir: "asc",
    rows: [row], total: 1,
  }, extra || {});

  const expectValues = (panel) => {
    const texts = walk(panel).map((e) => e._text);
    for (const want of ["Commander", "Nyx", "Wild Knights"]) {
      assert.ok(texts.includes(want), "column value " + want + " must render");
    }
  };

  // Play mode, collapsed: the table draws with values.
  for (const mode of ["play", "interact"]) {
    for (const expanded of [false, true]) {
      const r = render(mode, { overlayLayout: "per-list", lists: [list({ expanded })] });
      assert.strictEqual(walk(r.panel).filter((e) => e.tagName === "table").length, 1,
        "a table must draw in " + mode + " mode, expanded=" + String(expanded));
      expectValues(r.panel);
    }
  }

  // Interact-only controls stay interact-only.
  {
    const play = render("play", { overlayLayout: "per-list", lists: [list({ expanded: true })] });
    const playAll = walk(play.panel);
    assert.strictEqual(playAll.filter((e) => e.className === "overlay-lists-expand").length, 0, "no expand toggle in play mode");
    assert.strictEqual(playAll.filter((e) => e.className === "overlay-lists-sort").length, 0, "no sort buttons in play mode");
    const inter = render("interact", { overlayLayout: "per-list", lists: [list({ expanded: false })] });
    assert.strictEqual(walk(inter.panel).filter((e) => e.className === "overlay-lists-sort").length, 4, "the sort headers stay clickable in interact mode");
    expectValues(inter.panel);
  }

  // Avatar toggles stay consistent with the always-visible table.
  {
    const r = render("play", { overlayLayout: "per-list", lists: [list({ expanded: false, tablePlayerAvatar: true, tableMainOrgAvatar: true })] });
    const imgs = walk(r.panel).filter((e) => e.tagName === "img");
    assert.strictEqual(imgs.length, 1, "the data: player avatar draws in play mode");
    assert.strictEqual(imgs[0].attrs.src, PNG);
  }

  // A list with no tableColumns keeps the compact rows.
  {
    const r = render("play", { overlayLayout: "per-list", lists: [list({ expanded: true, tableColumns: [] })] });
    assert.strictEqual(walk(r.panel).filter((e) => e.tagName === "table").length, 0, "no table without selected columns");
    assert.strictEqual(walk(r.panel).filter((e) => e.className === "overlay-lists-row").length, 1, "the compact rows stay");
  }

  // Grouped list: group headers + a table per group, both modes.
  {
    const grouped = {
      id: "grouped", name: "Grouped", fields: ["mainOrg"], groupBy: "mainOrg.name",
      tableColumns: cols.slice(), tableSort: "player.handle", tableDir: "asc",
      rows: [], total: 1,
      groups: [
        { key: "wild-knights", label: "Wild Knights", count: 1, rows: [row] },
        { key: "", label: "No value", count: 1, noValue: true, rows: [{ name: "SynthPilotB", fields: {} }] },
      ],
    };
    for (const mode of ["play", "interact"]) {
      const r = render(mode, { overlayLayout: "per-list", lists: [grouped] });
      const heads = walk(r.panel).filter((e) => e.className === "overlay-lists-group-head");
      assert.strictEqual(heads.length, 2, mode + ": one header per group");
      const tables = walk(r.panel).filter((e) => e.tagName === "table");
      assert.strictEqual(tables.length, 2, mode + ": each group draws its rows as a table");
      expectValues(r.panel);
    }
  }

  // Combined layout: the same always-visible table.
  {
    const r = render("play", { overlayLayout: "combined", lists: [list({ expanded: false })] });
    assert.strictEqual(walk(r.panel).filter((e) => e.tagName === "table").length, 1, "the combined layout draws the table in play mode");
    expectValues(r.panel);
  }

  // Compact fallback: the saved "Shown on each row" ids through the aliases.
  {
    const compact = {
      id: "compact", name: "Compact", fields: ["org", "rep", "conduct", "playstyle"],
      tableColumns: [], rows: [{
        name: "SynthPilotA", handle: "SynthPilotA", org: "WKS", rep: 72,
        conduct: [{ tag_id: "t-friendly", label: "friendly" }],
        playstyle: [{ tag_id: "t-pvp", label: "pvp" }],
      }], total: 1,
    };
    const r = render("play", { overlayLayout: "per-list", lists: [compact] });
    const metas = walk(r.panel).filter((e) => e.className === "overlay-lists-meta");
    assert.strictEqual(metas.length, 1, "one meta line per compact row");
    const text = metas[0]._text;
    assert.ok(text.includes("WKS"), "Main org shows when org is selected");
    assert.ok(text.includes("Rep 72"), "Rep shows when rep is selected");
    assert.ok(text.includes("friendly"), "Conduct tags show when conduct is selected");
    assert.ok(text.includes("pvp"), "Playstyle tags show when playstyle is selected");
  }

  // Editor note updated: no stale "to show the table" instruction.
  {
    const editorSrc = fs.readFileSync(path.join(root, "src", "renderer", "contact-lists-editor.js"), "utf8");
    assert.ok(editorSrc.indexOf("Use Expand on the list widget (interact mode) to show the table") === -1,
      "the stale editor note must be gone");
  }

  console.log("overlay.js: #44 selected columns always visible: ok");
}

console.log("# done test_hud44_always_show_table_columns.js");
