// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #28 (part 2): the control-window UI for catalog
 * filter rules, the per-list groupBy selector and the grouped Observed
 * Players tab.
 *
 * - contact-lists.js: filterFieldCatalog serves every catalog key with its
 *   group, group label, kind and type-derived operators; groupBy survives
 *   normalizeList and junk clears it.
 * - main.js seam (vm slice): the contact-lists:catalog handler carries the
 *   grouped rule-field menu (fields) next to props/catalog.
 * - contact-lists-editor.js (vm + stub DOM): the rule field menu is grouped
 *   by catalog group (optgroups with the catalog group labels), the operator
 *   menu follows the field type (num/set/text/bool + has a value / is
 *   unknown, bool values are Yes/No), the per-list "Group by" selector lists
 *   every catalog key or none, and the choice is saved with the book.
 * - settings.js (vm + stub DOM): a tab carrying groupBy/groups renders group
 *   headers (label + count, "No value" last) with the shared row table;
 *   ungrouped tabs render flat as before; needsSignIn shows the short note.
 *
 * Synthetic fixtures only. No real player handles, no network.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const cl = require(path.join(root, "src", "main", "contact-lists.js"));
const catalogMod = require(path.join(root, "src", "shared", "field-catalog.js"));

// --- 1. filterFieldCatalog: groups, kinds and operators -------------------
{
  const fields = cl.filterFieldCatalog();
  assert.ok(Array.isArray(fields) && fields.length === catalogMod.KEYS.length,
    "the rule menu covers every catalog key");
  for (const e of fields) {
    assert.ok(e.f && e.label && e.group && e.groupLabel, "entry carries f/label/group/groupLabel");
    assert.ok(["text", "num", "set", "bool"].includes(e.kind), e.f + " has an operator family kind");
    const ops = e.ops.map((o) => o.op);
    assert.ok(ops.includes("known") && ops.includes("unknown"), e.f + " keeps has a value / is unknown");
    if (e.kind === "bool") {
      assert.deepStrictEqual(ops.filter((o) => !["known", "unknown"].includes(o)), ["eq", "neq"]);
    }
    if (e.kind === "num") {
      assert.deepStrictEqual(ops.filter((o) => !["known", "unknown"].includes(o)),
        ["gt", "gte", "lt", "lte", "eq", "neq"]);
    }
    if (e.kind === "set") {
      assert.deepStrictEqual(ops.filter((o) => !["known", "unknown"].includes(o)),
        ["has", "miss", "one", "every"]);
    }
    if (e.kind === "text") {
      assert.deepStrictEqual(ops.filter((o) => !["known", "unknown"].includes(o)),
        ["eq", "neq", "contains", "lacks", "one"]);
    }
  }
  // The issue's five groups are all served with readable labels.
  const labels = new Set(fields.map((e) => e.groupLabel));
  for (const want of ["Player", "Player reputation", "Private intel", "Main org", "Affiliate orgs"]) {
    assert.ok(labels.has(want), "group label present: " + want);
  }
  // groupBy: a catalog key persists; junk clears it but never drops the list.
  const book = cl.normalizeContactLists({
    lists: [{ id: "g", name: "G", show: true, groupBy: "mainOrg.name",
      filters: cl.group("any", cl.rule("handle", "eq", "x")) }],
    selected: "g",
  });
  assert.strictEqual(book.lists[0].groupBy, "mainOrg.name");
  const junk = cl.normalizeContactLists({
    lists: [{ id: "gj", name: "GJ", show: true, groupBy: "nope.key",
      filters: cl.group("any", cl.rule("handle", "eq", "x")) }],
    selected: "gj",
  });
  assert.ok(junk.lists.length === 1 && junk.lists[0].groupBy === "");
  console.log("contact-lists.js: #28 part 2 rule menu + groupBy: ok");
}

// --- 2. main.js seam: contact-lists:catalog carries the grouped menu ------
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  const start = mainSrc.indexOf('ipcMain.handle("contact-lists:catalog"');
  const end = mainSrc.indexOf('ipcMain.handle("contact-lists:set"');
  assert.ok(start > 0 && end > start, "the catalog handler block must be found");
  const endLine = mainSrc.lastIndexOf("\n", end) + 1;
  const block = mainSrc.slice(start, endLine);

  const handlers = new Map();
  const sandbox = {
    ipcMain: { handle: (ch, fn) => { handlers.set(ch, fn); } },
    contactLists: cl,
    fieldCatalog: catalogMod,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  const cat = handlers.get("contact-lists:catalog")({});
  assert.ok(Array.isArray(cat.fields) && cat.fields.length === catalogMod.KEYS.length,
    "the catalog IPC serves the full grouped rule menu");
  assert.ok(cat.fields.every((e) => e.group && e.groupLabel && Array.isArray(e.ops)),
    "every menu entry carries group + label + operators");
  assert.ok(Array.isArray(cat.props) && cat.props.length > 0, "legacy props stay");
  console.log("main.js: #28 part 2 catalog handler: ok");
}

// --- shared stub DOM -------------------------------------------------------
function makeEl(tag) {
  const el = {
    tagName: String(tag || "").toUpperCase(),
    children: [],
    hidden: false,
    dataset: {},
    attrs: {},
    className: "",
    _text: "",
    _value: "",
    checked: false,
    disabled: false,
    type: "",
    listeners: {},
    label: "",
    setAttribute(k, v) { this.attrs[k] = String(v); },
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v); this.children.length = 0; },
    get value() { return this._value; },
    set value(v) {
      this._value = String(v);
      // Stub selects: assigning a value selects the matching option (the
      // DOM behavior the editor relies on when it fills menus).
      if (this.tagName === "SELECT") {
        const match = this.children.find((o) => o.tagName === "OPTION" && o.value === String(v));
        if (match) this._selected = match;
      }
    },
    set innerHTML(v) { if (v === "") this.children.length = 0; },
    get innerHTML() { return ""; },
    appendChild(c) { this.children.push(c); return c; },
    addEventListener(type, cb) { (this.listeners[type] = this.listeners[type] || []).push(cb); },
    fire(type, event) { (this.listeners[type] || []).forEach((cb) => cb(event || {})); },
  };
  return el;
}

function collect(el, out) {
  for (const c of el.children || []) { out.push(c); collect(c, out); }
  return out;
}

function classed(el, cls) {
  return String(el.className || "").split(/\s+/).includes(cls);
}

// --- 3. contact-lists-editor.js: grouped menu, typed operators, groupBy ---
async function testEditor() {
  const editorSrc = fs.readFileSync(path.join(root, "src", "renderer", "contact-lists-editor.js"), "utf8");
  const els = {};
  const byId = (id) => els[id] || (els[id] = makeEl("div"));
  els["lists-editor"] = makeEl("section");
  els["lists-book"] = makeEl("div");
  els["lists-add"] = makeEl("button");
  els["lists-save"] = makeEl("button");
  els["lists-refresh"] = makeEl("button");
  els["lists-error"] = makeEl("p");
  const sandbox = {
    window: {},
    document: {
      getElementById: (id) => (id in els ? els[id] : null),
      createElement: (tag) => makeEl(tag),
    },
    Promise,
    console,
  };
  const savedBook = {
    lists: [
      { id: "friends", name: "Friends",
        filters: { join: "any", items: [{ f: "rep", op: "gte", value: "50" }] },
        fields: ["org", "rep"], show: true, limit: 8, sort: "handle", dir: "asc",
        crossView: { mode: "off", target: "" } },
    ],
    selected: "friends",
  };
  const cat = {
    props: [
      { f: "handle", label: "Handle", kind: "text", ops: [{ op: "contains", label: "contains" }] },
      { f: "rep", label: "Reputation", kind: "num", ops: [{ op: "gte", label: "at least" }] },
    ],
    fields: cl.filterFieldCatalog(),
    fallOffSteps: cl.FALL_OFF_STEPS_MINUTES.slice(),
  };
  let savedBookArg = null;
  sandbox.window.sentryHudLists = {
    book: () => Promise.resolve(JSON.parse(JSON.stringify(savedBook))),
    catalog: () => Promise.resolve(JSON.parse(JSON.stringify(cat))),
    set: (book) => { savedBookArg = book; return Promise.resolve({ lists: [], selected: "" }); },
    refresh: () => Promise.resolve({}),
  };
  vm.createContext(sandbox);
  vm.runInContext(editorSrc, sandbox);
  await new Promise((resolve) => setImmediate(resolve));

  const bookEl = els["lists-book"];
  // The rule field menu is grouped by catalog group (optgroups).
  const fieldSel = collect(bookEl, []).find((e) => classed(e, "cl-field"));
  assert.ok(fieldSel, "the rule field select renders");
  const optgroups = fieldSel.children.filter((c) => c.tagName === "OPTGROUP");
  assert.ok(optgroups.length >= 5, "the field menu groups by catalog group (found " + optgroups.length + ")");
  const groupLabels = optgroups.map((og) => og.label);
  for (const want of ["Player", "Player reputation", "Private intel", "Main org", "Affiliate orgs"]) {
    assert.ok(groupLabels.includes(want), "optgroup label present: " + want);
  }
  const optionCount = optgroups.reduce((n, og) => n + og.children.length, 0);
  assert.strictEqual(optionCount, catalogMod.KEYS.length, "every catalog key is a menu option");
  // The saved legacy rule (rep gte 50) still selects its field.
  assert.strictEqual(fieldSel.value, "rep", "the saved rule field stays selected");

  // Operators follow the field type: switch to a bool field.
  const boolOpt = collect(fieldSel, []).find((o) => o.value === "player.probation");
  assert.ok(boolOpt, "the bool field is in the menu");
  fieldSel.value = "player.probation";
  fieldSel.fire("change");
  await new Promise((resolve) => setImmediate(resolve));
  let row = collect(els["lists-book"], []).find((e) => classed(e, "cl-rule"));
  let opSel = row.children.find((c) => classed(c, "cl-op"));
  assert.deepStrictEqual(opSel.children.map((o) => o.value), ["eq", "neq", "known", "unknown"],
    "bool gets is / is not + has a value / is unknown");
  let valEl = row.children.find((c) => classed(c, "cl-value"));
  assert.ok(valEl && valEl.tagName === "SELECT", "bool values are a Yes/No select");
  assert.deepStrictEqual(valEl.children.map((o) => o.value), ["true", "false"]);

  // A num field gets the numeric comparisons.
  const fieldSel2 = collect(els["lists-book"], []).find((e) => classed(e, "cl-field"));
  assert.ok(collect(fieldSel2, []).some((o) => o.value === "player.repScore"),
    "the rep field is in the menu");
  fieldSel2.value = "player.repScore";
  fieldSel2.fire("change");
  await new Promise((resolve) => setImmediate(resolve));
  row = collect(els["lists-book"], []).find((e) => classed(e, "cl-rule"));
  opSel = row.children.find((c) => classed(c, "cl-op"));
  assert.deepStrictEqual(opSel.children.map((o) => o.value),
    ["gt", "gte", "lt", "lte", "eq", "neq", "known", "unknown"]);
  valEl = row.children.find((c) => classed(c, "cl-value"));
  assert.ok(valEl && valEl.tagName === "INPUT", "num values are a text input");

  // The per-list groupBy selector: none + every catalog key; saved with the book.
  const groupBySel = collect(els["lists-book"], []).find((e) => classed(e, "cl-groupby"));
  assert.ok(groupBySel, "the Group by selector renders");
  const gbValues = collect(groupBySel, []).filter((o) => o.tagName === "OPTION").map((o) => o.value);
  assert.ok(gbValues.includes(""), "none/empty is an option");
  for (const key of ["mainOrg.name", "player.repScore", "affiliateOrgs.names"]) {
    assert.ok(gbValues.includes(key), "catalog key is groupable: " + key);
  }
  groupBySel.value = "mainOrg.name";
  groupBySel.fire("change");
  els["lists-save"].fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(savedBookArg && Array.isArray(savedBookArg.lists), "save sends the whole book");
  assert.strictEqual(savedBookArg.lists[0].groupBy, "mainOrg.name",
    "the groupBy choice is saved with the list");

  // Legacy catalogs (props only, no fields) still render a flat menu.
  const els2 = {};
  const sandbox2 = {
    window: {},
    document: {
      getElementById: (id) => (els2[id] || (els2[id] = id === "lists-editor" ? makeEl("section") : makeEl("div"))),
      createElement: (tag) => makeEl(tag),
    },
    Promise,
    console,
  };
  sandbox2.window.sentryHudLists = {
    book: () => Promise.resolve(JSON.parse(JSON.stringify(savedBook))),
    catalog: () => Promise.resolve({ props: cat.props, fallOffSteps: [10] }),
    set: () => Promise.resolve({ lists: [], selected: "" }),
    refresh: () => Promise.resolve({}),
  };
  vm.createContext(sandbox2);
  vm.runInContext(editorSrc, sandbox2);
  await new Promise((resolve) => setImmediate(resolve));
  const fieldSel3 = collect(els2["lists-book"], []).find((e) => classed(e, "cl-field"));
  assert.ok(fieldSel3, "the legacy menu still renders");
  assert.ok(!fieldSel3.children.some((c) => c.tagName === "OPTGROUP"),
    "a props-only catalog stays a flat menu");

  console.log("contact-lists-editor.js: #28 part 2 grouped menu + typed ops + groupBy: ok");
}

// --- 4. settings.js: grouped Observed Players tab + needsSignIn note ------
async function testObserved() {
  const settingsSrc = fs.readFileSync(path.join(root, "src", "renderer", "settings.js"), "utf8");
  const els = {};
  const byId = (id) => els[id] || (els[id] = makeEl("div"));
  let observedCb = null;
  const payload = {
    totalObserved: 3,
    repAvailable: true,
    tabs: [
      { id: "all", name: "All Observed", isAll: true, repUnavailable: false, total: 3,
        rows: [
          { id: "obs:a", handle: "SynthPilotA", org: "", rep: 80, conduct: [], playstyle: [], lookupState: "ready", lastSeenAt: 2000, seenCount: 1 },
          { id: "obs:b", handle: "SynthPilotB", org: "", rep: 40, conduct: [], playstyle: [], lookupState: "ready", lastSeenAt: 1500, seenCount: 1 },
          { id: "obs:c", handle: "SynthPilotC", org: "", rep: null, conduct: [], playstyle: [], lookupState: "ready", lastSeenAt: 1000, seenCount: 1 },
        ] },
      { id: "grp", name: "Grouped", isAll: false, repUnavailable: false, total: 3,
        groupBy: "mainOrg.name",
        groups: [
          { key: "wing watch", label: "Wing Watch", count: 2, noValue: false,
            rows: [payloadRow("obs:a"), payloadRow("obs:b")] },
          { key: "", label: "No value", count: 1, noValue: true, rows: [payloadRow("obs:c")] },
        ],
        rows: [] },
      { id: "priv", name: "Private", isAll: false, repUnavailable: false, needsSignIn: true, total: 0,
        groupBy: "", groups: null, rows: [] },
    ],
  };
  function payloadRow(id) {
    return { id, handle: id.toUpperCase().replace("OBS:", "SynthPilot"), org: "", rep: null,
      conduct: [], playstyle: [], lookupState: "ready", lastSeenAt: 1000, seenCount: 1 };
  }
  const sandbox = {
    window: {
      sentryHud: { onReaderState: () => {}, getReaderState: () => Promise.resolve({}) },
      sentryHudObserved: {
        get: () => Promise.resolve(payload),
        onUpdate: (cb) => { observedCb = cb; },
        refresh: () => Promise.resolve(payload),
        clear: () => Promise.resolve({ totalObserved: 0, tabs: [] }),
      },
    },
    document: {
      getElementById: (id) => byId(id),
      createElement: (tag) => makeEl(tag),
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    Promise,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(settingsSrc, sandbox);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  const bodyEl = byId("observed-body");
  const noteEl = byId("observed-note");
  const tabsEl = byId("observed-tabs");

  // Flat "All Observed" tab: one table, no group headers (unchanged shape).
  assert.ok(!collect(bodyEl, []).some((e) => classed(e, "observed-group-head")),
    "an ungrouped tab renders no group headers");
  assert.ok(collect(bodyEl, []).filter((e) => e.tagName === "TABLE").length === 1, "one flat table");
  assert.strictEqual(noteEl.hidden, true, "no note on the flat tab");

  // Switch to the grouped tab: headers with label + count, "No value" last.
  const grpBtn = collect(tabsEl, []).find((b) => b.textContent === "Grouped (3)");
  assert.ok(grpBtn, "the grouped tab shows as a subtab");
  grpBtn.fire("click");
  const heads = collect(bodyEl, []).filter((e) => classed(e, "observed-group-head"));
  assert.strictEqual(heads.length, 2, "two group headers render");
  const titles = heads.map((h) => collect(h, []).find((c) => classed(c, "observed-group-title")).textContent);
  const counts = heads.map((h) => collect(h, []).find((c) => classed(c, "observed-group-count")).textContent);
  assert.deepStrictEqual(titles, ["Wing Watch", "No value"], "group titles render in payload order");
  assert.deepStrictEqual(counts, ["2", "1"], "group counts render");
  assert.strictEqual(collect(bodyEl, []).filter((e) => e.tagName === "TABLE").length, 2,
    "one table per group");
  // Rows still render inside each group table.
  const handleCells = collect(bodyEl, []).filter((e) => e.tagName === "TD").map((e) => e.textContent);
  assert.ok(handleCells.includes("SynthPilotA"), "grouped rows render their players");

  // The needsSignIn tab shows the short note.
  const privBtn = collect(tabsEl, []).find((b) => b.textContent === "Private (0)");
  assert.ok(privBtn);
  privBtn.fire("click");
  assert.strictEqual(noteEl.hidden, false, "the needs-sign-in note shows");
  assert.ok(noteEl.textContent.toLowerCase().includes("sign in"), "the note asks to sign in");

  // Back to the flat tab: the note hides again.
  const allBtn = collect(tabsEl, []).find((b) => b.textContent.indexOf("All Observed") === 0);
  allBtn.fire("click");
  assert.strictEqual(noteEl.hidden, true, "the note hides on other tabs");

  // A late grouped payload through onUpdate repaints the grouped tab.
  observedCb(payload);
  const heads2 = collect(byId("observed-body"), []).filter((e) => classed(e, "observed-group-head"));
  assert.strictEqual(heads2.length, 0, "the flat tab repaints without headers");

  console.log("settings.js: #28 part 2 grouped Observed Players + needsSignIn: ok");
}

async function main() {
  await testEditor();
  await testObserved();
  console.log("# done test_hud28_control_ui.js");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});