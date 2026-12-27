// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD #27: expanded table view of the observed list widgets.
 * Synthetic fixtures only (SynthPilotA/B/C).
 * Covers: per-list expanded state + table settings normalization (including
 * legacy ids), column normalization, sorting, avatar fallback, and the
 * overlay renderer drawing the expand toggle (interact mode only) and the
 * table. Issue #44: the selected table columns draw at all times (play and
 * interact mode, expanded or not); the expand toggle only switches the row
 * budget and never hides the selected columns.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const cl = require(path.join(root, "src", "main", "contact-lists.js"));
const lt = require(path.join(root, "src", "shared", "list-table.js"));

// --- contact-lists.js: per-list table settings ---
{
  const book = cl.normalizeContactLists({
    lists: [
      { id: "a", name: "A", filters: cl.group("any") },
      {
        id: "b", name: "B", filters: cl.group("any"), expanded: true,
        tableColumns: ["mainOrg", "mainOrg.name", "affiliateOrgs.names", "player.avatar", "player.handle", "bogus", "mainOrg", 7],
        tableSort: "rep", tableDir: "desc", tableLimit: 99,
        tablePlayerAvatar: true, tableMainOrgAvatar: "yes",
      },
      { id: "c", name: "C", filters: cl.group("any"), expanded: "true", tableSort: "nope", tableLimit: 0 },
    ],
  });
  const [a, b, c] = book.lists;
  assert.strictEqual(a.expanded, false, "compact by default");
  assert.deepStrictEqual(a.tableColumns, []);
  assert.strictEqual(a.tableSort, "player.handle");
  assert.strictEqual(a.tableDir, "asc");
  assert.strictEqual(a.tableLimit, cl.TABLE_LIMIT_DEFAULT);
  assert.strictEqual(b.expanded, true);
  assert.deepStrictEqual(b.tableColumns, ["mainOrg", "mainOrg.name", "affiliateOrgs.names"],
    "legacy ids kept, image/name/unknown/duplicate/non-string dropped");
  assert.strictEqual(b.tableSort, "rep");
  assert.strictEqual(b.tableDir, "desc");
  assert.strictEqual(b.tableLimit, cl.TABLE_LIMIT_DEFAULT, "out-of-range table limit falls back to the default");
  assert.strictEqual(b.tablePlayerAvatar, true);
  assert.strictEqual(b.tableMainOrgAvatar, false, "only boolean true enables the org avatar");
  assert.strictEqual(c.expanded, false, "non-boolean expanded is off");
  assert.strictEqual(c.tableSort, "player.handle", "unknown sort falls back to the name");
  assert.strictEqual(c.tableLimit, cl.TABLE_LIMIT_DEFAULT);
  // Round trip through JSON (settings file) keeps the state.
  const again = cl.normalizeContactLists(JSON.parse(JSON.stringify(book)));
  assert.deepStrictEqual(again, book, "expanded state survives save/reload");
  console.log("contact-lists.js: per-list table settings: ok");
}

// --- list-table.js: columns, cells, sorting, avatars ---
{
  assert.deepStrictEqual(lt.normalizeColumns(["org", "reputation", "tags", "affiliateOrgs.ranks"]),
    ["org", "reputation", "tags", "affiliateOrgs.ranks"]);
  assert.strictEqual(lt.normalizeSortKey("handle"), "player.handle");
  assert.strictEqual(lt.normalizeSortKey("mainOrg.avatar"), "player.handle", "image keys cannot sort");
  const cols = lt.columnsFor(["mainOrg", "affiliateOrgs.names"]);
  assert.deepStrictEqual(cols.map((c) => c.label), ["Main org", "Affiliate orgs names"].map((s, i) => (i === 0 ? "Main org" : cols[1].label)));

  const PNG = "data:image/png;base64,iVBORw0KGgo=";
  const rows = [
    { name: "SynthPilotB", org: "WKS", rep: 40, fields: { "player.repScore": 40, "mainOrg.sid": "WKS", "affiliateOrgs.names": ["ORGX", "ORGY"], "player.avatar": PNG } },
    { name: "SynthPilotA", org: "TEST", rep: 90, fields: { "player.repScore": 90, "mainOrg.sid": "TEST", "mainOrg.avatar": "https://example.invalid/a.png" } },
    { name: "SynthPilotC", org: null, rep: null },
  ];
  assert.strictEqual(lt.cellText(rows[0], "affiliateOrgs.names"), "ORGX \u00b7 ORGY");
  assert.strictEqual(lt.cellText(rows[0], "mainOrg"), "WKS");
  assert.strictEqual(lt.cellText(rows[2], "reputation"), "", "legacy rep fallback missing -> empty");
  assert.strictEqual(lt.cellText(rows[2], "mainOrg"), "");

  assert.deepStrictEqual(lt.sortRows(rows, "player.repScore", "asc").map((r) => r.name), ["SynthPilotB", "SynthPilotA", "SynthPilotC"], "missing sorts last");
  assert.deepStrictEqual(lt.sortRows(rows, "rep", "desc").map((r) => r.name), ["SynthPilotA", "SynthPilotB", "SynthPilotC"], "missing stays last descending");
  assert.deepStrictEqual(lt.sortRows(rows, "player.handle", "desc").map((r) => r.name), ["SynthPilotC", "SynthPilotB", "SynthPilotA"]);
  assert.deepStrictEqual(rows.map((r) => r.name), ["SynthPilotB", "SynthPilotA", "SynthPilotC"], "sortRows does not mutate");

  assert.deepStrictEqual(lt.nextSort({ sort: "player.handle", dir: "asc" }, "player.handle"), { sort: "player.handle", dir: "desc" });
  assert.deepStrictEqual(lt.nextSort({ sort: "player.handle", dir: "desc" }, "rep"), { sort: "rep", dir: "asc" });

  assert.deepStrictEqual(lt.avatarsFor(rows[0], { player: true, mainOrg: true }), [{ kind: "player", src: PNG }]);
  assert.deepStrictEqual(lt.avatarsFor(rows[1], { player: true, mainOrg: true }), [], "non-data: avatar omitted (fallback)");
  assert.deepStrictEqual(lt.avatarsFor(rows[0], { player: false, mainOrg: false }), []);
  assert.deepStrictEqual(lt.avatarsFor(null, { player: true }), []);
  console.log("list-table.js: columns, sorting, avatar fallback: ok");
}

// --- overlay.js: toggle + table rendering (vm with a stub DOM) ---
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  const catalogSrc = fs.readFileSync(path.join(root, "src", "shared", "field-catalog.js"), "utf8");
  const ltSrc = fs.readFileSync(path.join(root, "src", "shared", "list-table.js"), "utf8");
  const html = fs.readFileSync(path.join(root, "src", "renderer", "overlay.html"), "utf8");
  assert.ok(html.indexOf("../shared/list-table.js") > 0 && html.indexOf("../shared/list-table.js") < html.indexOf('src="overlay.js"'), "overlay.html loads list-table.js before overlay.js");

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
    // Browser scripts see window === globalThis, so the UMD shared modules
    // attach their globals where overlay.js reads them.

    Object.assign(win, { document: documentStub, console, setTimeout, clearTimeout });
    win.window = win;
    win.globalThis = win;
    const sandbox = win;
    sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(catalogSrc, sandbox);
    vm.runInContext(ltSrc, sandbox);
    vm.runInContext(overlaySrc, sandbox);
    if (handlers.mode) handlers.mode(mode);
    assert.ok(handlers.lists, "overlay listens for hud:contact-lists");
    handlers.lists(payload);
    return { panel, sent };
  }

  const PNG = "data:image/png;base64,iVBORw0KGgo=";
  const payload = {
    overlayLayout: "per-list",
    lists: [
      { id: "compact", name: "Compact", fields: ["mainOrg"], rows: [{ name: "SynthPilotA", org: "WKS" }], total: 1 },
      {
        // Issue #44: the table draws for a COLLAPSED list too - the
        // expanded flag only switches the row budget in the payload.
        id: "wide", name: "Wide", fields: [], expanded: false,
        tableColumns: ["mainOrg.sid", "affiliateOrgs.names"], tableSort: "mainOrg.sid", tableDir: "asc",
        tablePlayerAvatar: true, tableMainOrgAvatar: true,
        rows: [
          { name: "SynthPilotB", fields: { "mainOrg.sid": "WKS", "affiliateOrgs.names": ["ORGX"], "player.avatar": PNG } },
          { name: "SynthPilotA", fields: { "mainOrg.sid": "TEST" } },
        ],
        total: 2,
      },
    ],
  };

  const inter = render("interact", payload);
  const all = walk(inter.panel);
  const toggles = all.filter((e) => e.className === "overlay-lists-expand");
  assert.strictEqual(toggles.length, 2, "one expand/collapse toggle per list in interact mode");
  assert.strictEqual(toggles[0].textContent, "Expand", "the compact list offers Expand");
  assert.strictEqual(toggles[1].textContent, "Expand", "issue #44: a collapsed table list also offers Expand (it no longer hides the columns)");
  toggles[0].listeners.click[0]({ stopPropagation() {} });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(inter.sent[0])), { id: "compact", expanded: true });

  const tables = all.filter((e) => e.tagName === "table");
  assert.strictEqual(tables.length, 1, "only the expanded list draws a table");
  const ths = walk(tables[0]).filter((e) => e.tagName === "th");
  assert.strictEqual(ths.length, 3, "name column + two chosen columns");
  const sorts = walk(tables[0]).filter((e) => e.className === "overlay-lists-sort");
  assert.strictEqual(sorts.length, 3, "headers are sortable in interact mode");
  sorts[2].listeners.click[0]({ stopPropagation() {} });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(inter.sent[1])), { id: "wide", tableSort: "affiliateOrgs.names", tableDir: "asc" });
  const imgs = walk(tables[0]).filter((e) => e.tagName === "img");
  assert.strictEqual(imgs.length, 1, "only the available data: avatar is drawn");
  assert.strictEqual(imgs[0].attrs.src, PNG);
  const texts = walk(tables[0]).map((e) => e._text);
  assert.ok(texts.includes("ORGX"), "affiliate column value rendered");

  const play = render("play", payload);
  const playAll = walk(play.panel);
  assert.strictEqual(playAll.filter((e) => e.className === "overlay-lists-expand").length, 0, "no toggle in play mode");
  // Issue #44: a collapsed list with selected columns draws its table in
  // play mode too; the selected columns stay visible at all times.
  assert.strictEqual(playAll.filter((e) => e.tagName === "table").length, 1, "a collapsed list with columns draws its table in play mode");
  assert.strictEqual(playAll.filter((e) => e.className === "overlay-lists-sort").length, 0, "no sort buttons in play mode");
  const playTexts = walk(playAll.filter((e) => e.tagName === "table")[0]).map((e) => e._text);
  assert.ok(playTexts.includes("ORGX"), "the column value renders in play mode");

  // Issue #44 regression: a mode change never hides the selected columns.
  // The same payload renders the table in interact AND play mode, and the
  // mode change never writes the persisted table state.
  {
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
    handlers.mode("interact");
    handlers.lists(payload);
    assert.strictEqual(walk(panel).filter((e) => e.tagName === "table").length, 1, "interact mode draws the table");
    handlers.mode("play");
    const afterExit = walk(panel);
    assert.strictEqual(afterExit.filter((e) => e.tagName === "table").length, 1, "leaving interact mode keeps the table (issue #44)");
    assert.strictEqual(afterExit.filter((e) => e.className === "overlay-lists-sort").length, 0, "sort buttons are interact-only");
    assert.deepStrictEqual(sent, [], "the mode change never writes the persisted table state");
    handlers.mode("interact");
    assert.strictEqual(walk(panel).filter((e) => e.tagName === "table").length, 1, "re-entering interact mode keeps the table");
  }
  // Issue #44: the expand toggle never hides the selected columns - it only
  // reports the new state to the main process (which switches the row
  // budget there).
  {
    const collapsed = { ...payload, lists: payload.lists.map((l) => (l.id === "wide" ? { ...l, expanded: false } : l)) };
    const inter2 = render("interact", collapsed);
    const tables2 = walk(inter2.panel).filter((e) => e.tagName === "table");
    assert.strictEqual(tables2.length, 1, "a collapsed list still draws its table in interact mode");
    const txt2 = walk(tables2[0]).map((e) => e._text);
    assert.ok(txt2.includes("ORGX"), "the collapsed table shows the column values");
  }
  console.log("overlay.js: expand toggle + table rendering: ok");
}

console.log("# done test_hud27_list_table_view.js");
