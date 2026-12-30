// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #72: let users reorder the selected fields and
 * table columns of the overlay filter-list widgets.
 * Synthetic fixtures only (SynthPilotA/B). No real player handles, no
 * network, no Electron.
 *
 * Covers:
 * - list-table.js: the pure moveInList helper (swap, bounds, unknown id,
 *   no input mutation) and normalizeColumns() still preserving a reordered
 *   array plus the legacy aliases.
 * - contact-lists.js: columns() (the "Shown on each row" normalizer) still
 *   preserving a reordered array and the legacy aliases.
 * - overlay.js: the compact rows (appendListRows) follow the saved fields
 *   order instead of the fixed org/rep/conduct/playstyle sequence, while
 *   rendering ONLY the values HUD 0.1.9 drew (org, reputation, conduct,
 *   playstyle, First seen, Last seen) - any other saved id renders nothing,
 *   exactly as on main; a default-order list renders unchanged; the table headers and cells
 *   (buildTableContent) follow a reordered tableColumns in flat lists,
 *   grouped lists and the combined layout; the handle stays the first
 *   column and avatar toggles stay left of the name.
 * - contact-lists-editor.js: the ordered "Selected" lists render the saved
 *   items in order with Move up / Move down buttons (accessible names,
 *   disabled ends, focus kept on the moved item's button) and the click
 *   produces the expected reordered array.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const cl = require(path.join(root, "src", "main", "contact-lists.js"));
const lt = require(path.join(root, "src", "shared", "list-table.js"));
const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
const catalogSrc = fs.readFileSync(path.join(root, "src", "shared", "field-catalog.js"), "utf8");
const ltSrc = fs.readFileSync(path.join(root, "src", "shared", "list-table.js"), "utf8");
const editorSrc = fs.readFileSync(path.join(root, "src", "renderer", "contact-lists-editor.js"), "utf8");

// --- 1. list-table.js: moveInList is pure and bounded ---------------------
{
  const input = ["player.title", "player.location", "mainOrg.name"];
  const frozen = input.slice();

  // Move down swaps with the next item.
  assert.deepStrictEqual(Array.from(lt.moveInList(input, "player.title", 1)),
    ["player.location", "player.title", "mainOrg.name"]);
  // Move up swaps with the previous item.
  assert.deepStrictEqual(Array.from(lt.moveInList(input, "mainOrg.name", -1)),
    ["player.title", "mainOrg.name", "player.location"]);
  // The input is never mutated.
  assert.deepStrictEqual(input, frozen, "moveInList must not mutate the input");

  // Bounds: the first item cannot move up, the last cannot move down.
  assert.deepStrictEqual(Array.from(lt.moveInList(input, "player.title", -1)), frozen);
  assert.deepStrictEqual(Array.from(lt.moveInList(input, "mainOrg.name", 1)), frozen);

  // Unknown id / junk id / junk delta: a copy of the input, unchanged.
  assert.deepStrictEqual(Array.from(lt.moveInList(input, "nope", 1)), frozen);
  assert.deepStrictEqual(Array.from(lt.moveInList(input, "player.title", 0)), frozen);
  assert.deepStrictEqual(Array.from(lt.moveInList(input, "player.title", "up")), frozen);
  assert.deepStrictEqual(Array.from(lt.moveInList(null, "x", 1)), []);
  assert.deepStrictEqual(Array.from(lt.moveInList("junk", "x", 1)), []);

  // The helper is exported.
  assert.strictEqual(typeof lt.moveInList, "function", "moveInList is exported");
  console.log("list-table.js: moveInList pure + bounded: ok");
}

// --- 2. normalizeColumns() and columns() keep a reordered array -----------
{
  // A reordered array survives normalization in the saved order, legacy
  // aliases keep their saved spelling, and the 16-column cap holds.
  const reordered = ["mainOrg.name", "player.title", "player.location"];
  assert.deepStrictEqual(Array.from(lt.normalizeColumns(reordered)), reordered);

  const withAliases = ["org", "rep", "conduct", "tags"];
  assert.deepStrictEqual(Array.from(lt.normalizeColumns(withAliases)), withAliases,
    "legacy aliases survive save/reload in their saved order");

  // Unknown ids are dropped, the saved order of the known ones holds.
  assert.deepStrictEqual(Array.from(lt.normalizeColumns(["player.location", "nope", "player.title"])),
    ["player.location", "player.title"]);

  // The "Shown on each row" normalizer (columns via normalizeList) keeps
  // the saved order and the legacy ids.
  const book = cl.normalizeContactLists({
    lists: [{
      id: "ordered", name: "Ordered", show: true,
      filters: cl.group("any"),
      fields: ["playstyle", "org", "rep", "conduct"],
      tableColumns: ["player.location", "player.title", "mainOrg.name"],
    }],
    selected: "",
  });
  const list = book.lists[0];
  assert.deepStrictEqual(Array.from(list.fields), ["playstyle", "org", "rep", "conduct"],
    "the saved fields order survives normalizeList");
  assert.deepStrictEqual(Array.from(list.tableColumns), ["player.location", "player.title", "mainOrg.name"],
    "the saved tableColumns order survives normalizeList");
  console.log("contact-lists.js + list-table.js: saved order survives normalization: ok");
}

// --- 3. overlay.js: the compact rows follow the saved fields order --------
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

function metaTexts(panel) {
  return walk(panel).filter((e) => e.className === "overlay-lists-meta").map((e) => e._text);
}

{
  const row = {
    name: "SynthPilotA", handle: "SynthPilotA", org: "WKS", rep: 72,
    conduct: [{ tag_id: "t-friendly", label: "friendly" }],
    playstyle: [{ tag_id: "t-pvp", label: "pvp" }],
  };
  const compact = (fields) => ({
    id: "compact", name: "Compact", fields, tableColumns: [],
    rows: [row], total: 1,
  });

  // Default order: the meta line is unchanged from the pre-#72 rendering.
  {
    const r = render("play", { overlayLayout: "per-list", lists: [compact(["org", "rep", "conduct", "playstyle"])] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas.length, 1, "one meta line per compact row");
    assert.strictEqual(metas[0], "WKS · Rep 72 · friendly · pvp",
      "the default order renders exactly as before");
  }

  // Reordered: playstyle before org (the #72 acceptance case).
  {
    const r = render("play", { overlayLayout: "per-list", lists: [compact(["playstyle", "org", "rep", "conduct"])] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas.length, 1);
    assert.strictEqual(metas[0], "pvp · WKS · Rep 72 · friendly",
      "the compact detail follows the saved fields order");
  }

  // A single reordered field moves on its own.
  {
    const r = render("play", { overlayLayout: "per-list", lists: [compact(["rep", "org"])] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas[0], "Rep 72 · WKS");
  }

  // Legacy aliases still work in any order (org/mainOrg, rep/reputation).
  {
    const r = render("play", { overlayLayout: "per-list", lists: [compact(["mainOrg", "reputation"])] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas[0], "WKS · Rep 72");
  }

  // The handle is never drawn in the meta line (the name already shows).
  {
    const r = render("play", { overlayLayout: "per-list", lists: [compact(["handle", "org"])] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas[0], "WKS", "the handle stays covered by the name line");
  }

  // Review finding 2 (r2) + review blocking finding (r3): compact rows
  // render ONLY the values HUD 0.1.9 rendered - org, reputation, conduct,
  // playstyle and the two sighting times - and nothing else. A saved list
  // carrying any OTHER id (a canonical catalog key the six values do not
  // cover, a private-intel key, a legacy alias) renders nothing on compact
  // rows, exactly as on main, even when the row carries a hydrated value.
  // The canonical ids that DO cover one of the six values (mainOrg.sid,
  // player.repScore, player.conductTags, player.playstyleTags) are their
  // aliases and draw like them (columns() preserves them, so a saved list
  // carrying them must render their values).
  {
    const canon = {
      name: "SynthPilotA", handle: "SynthPilotA", org: "WKS", rep: 72,
      conduct: [{ tag_id: "t-friendly", label: "friendly" }],
      playstyle: [{ tag_id: "t-pvp", label: "pvp" }],
    };
    const r = render("play", { overlayLayout: "per-list", lists: [{
      id: "canon", name: "Canon", fields: ["mainOrg.sid", "player.repScore",
        "player.conductTags", "player.playstyleTags"], tableColumns: [],
      rows: [canon], total: 1,
    }] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas.length, 1);
    assert.strictEqual(metas[0], "WKS · Rep 72 · friendly · pvp",
      "canonical saved fields that cover one of the six values draw like their legacy aliases (finding 2)");
  }

  // r3 blocking finding: saved fields the six values do NOT cover render
  // NOTHING on compact rows, even with hydrated values on the row. Saved
  // ["player.stance", "org"], ["title", "org"] and
  // ["player.privateTags", "org"] render only WKS on main; the branch must
  // match, not draw Stance / Title / private tags.
  {
    const hydrated = {
      name: "SynthPilotA", handle: "SynthPilotA", org: "WKS", rep: 72,
      conduct: [{ tag_id: "t-friendly", label: "friendly" }],
      playstyle: [{ tag_id: "t-pvp", label: "pvp" }],
      fields: {
        "player.stance": "hostile",
        "player.title": "Commander",
        "player.privateTags": ["ptag"],
        "player.location": "Nyx",
        "mainOrg.name": "Wild Knights",
      },
    };
    const onlyOrg = (fields) => render("play", { overlayLayout: "per-list", lists: [{
      id: "vset", name: "VSet", fields, tableColumns: [], rows: [hydrated], total: 1,
    }] });
    {
      const metas = metaTexts(onlyOrg(["player.stance", "org"]).panel);
      assert.strictEqual(metas[0], "WKS",
        "player.stance + org renders only WKS on compact rows (r3 blocking finding)");
    }
    {
      const metas = metaTexts(onlyOrg(["title", "org"]).panel);
      assert.strictEqual(metas[0], "WKS",
        "legacy title + org renders only WKS on compact rows (r3 blocking finding)");
    }
    {
      const metas = metaTexts(onlyOrg(["player.privateTags", "org"]).panel);
      assert.strictEqual(metas[0], "WKS",
        "player.privateTags + org renders only WKS on compact rows (r3 blocking finding)");
    }
    // The same holds for the other catalog keys 0.1.9 never drew on
    // compact rows: location, mainOrg.name and the bio never render.
    {
      const metas = metaTexts(onlyOrg(["player.location", "mainOrg.name", "player.bio", "org"]).panel);
      assert.strictEqual(metas[0], "WKS",
        "location / mainOrg.name / bio never render on compact rows (r3)");
    }
  }

  // Review finding 3: duplicate aliases draw their value ONCE, exactly
  // as the pre-#72 fixed sequence did. ["org", "mainOrg"] previously
  // rendered the organization once; ["conduct", "tags"] previously
  // rendered conduct only (tags never added playstyle on its own).
  {
    const r = render("play", { overlayLayout: "per-list", lists: [compact(["org", "mainOrg"])] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas[0], "WKS", "org + mainOrg draws the organization once (finding 3)");
  }
  {
    const r = render("play", { overlayLayout: "per-list", lists: [compact(["conduct", "tags"])] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas[0], "friendly",
      "conduct + tags draws conduct once without adding playstyle (finding 3)");
  }
  {
    // The same pair in the other order: main drew playstyle ONLY here
    // ("tags" covers two catalog keys so its gate never fired for the
    // single-key conduct value). Keep that exactly - no merged value.
    const r = render("play", { overlayLayout: "per-list", lists: [compact(["tags", "playstyle"])] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas[0], "pvp",
      "tags + playstyle draws playstyle only, as on main (finding 3)");
  }

  // A reordered list in the grouped rendering keeps the same order.
  {
    const g = {
      id: "grouped", name: "Grouped", fields: ["playstyle", "org"], groupBy: "mainOrg.name",
      groups: [{ key: "wing-watch", label: "Wing Watch", count: 1, noValue: false, rows: [row] }],
      rows: [], total: 1,
    };
    const r = render("play", { overlayLayout: "per-list", lists: [g] });
    const metas = metaTexts(r.panel);
    assert.strictEqual(metas.length, 1);
    assert.strictEqual(metas[0], "pvp · WKS", "grouped compact rows follow the saved order");
  }

  console.log("overlay.js: compact rows follow the saved fields order: ok");
}

// --- 4. overlay.js: the table follows a reordered tableColumns ------------
{
  const cols = ["player.title", "player.location", "mainOrg.name"];
  const row = {
    name: "SynthPilotA", handle: "SynthPilotA",
    fields: {
      "player.title": "Commander", "player.location": "Nyx", "mainOrg.name": "Wild Knights",
      "player.avatar": "data:image/png;base64,iVBORw0KGgo=",
      "mainOrg.avatar": "data:image/png;base64,iVBORw0KGgo=",
    },
  };
  const list = (tableColumns, extra) => Object.assign({
    id: "wide", name: "Wide", fields: ["mainOrg"], tableColumns,
    tableSort: "player.handle", tableDir: "asc", rows: [row], total: 1,
  }, extra || {});

  // The header labels follow the saved column order (player first).
  {
    const r = render("play", { overlayLayout: "per-list", lists: [list(["player.location", "player.title", "mainOrg.name"])] });
    const ths = walk(r.panel).filter((e) => e.tagName === "th");
    const labels = ths.map((th) => th._text);
    assert.deepStrictEqual(labels, ["Player \u25b2", "Location", "Title", "Main org name"],
      "the headers follow the reordered tableColumns");
    const tds = walk(r.panel).filter((e) => e.tagName === "td");
    // First row: the name cell (name in a child span) + the three reordered cells.
    assert.strictEqual(tds[0].children[0]._text, "SynthPilotA", "the name stays in the first cell");
    assert.deepStrictEqual(tds.slice(1, 4).map((td) => td._text),
      ["Nyx", "Commander", "Wild Knights"],
      "the cells follow the reordered tableColumns");
  }

  // Grouped lists draw each group's rows through the same order.
  {
    const g = list(["player.location", "player.title", "mainOrg.name"], {
      groupBy: "mainOrg.name",
      groups: [{ key: "wing-watch", label: "Wing Watch", count: 1, noValue: false, rows: [row] }],
      rows: [],
    });
    const r = render("play", { overlayLayout: "per-list", lists: [g] });
    const ths = walk(r.panel).filter((e) => e.tagName === "th");
    assert.deepStrictEqual(ths.map((th) => th._text), ["Player \u25b2", "Location", "Title", "Main org name"],
      "the grouped table keeps the reordered columns");
  }

  // The combined layout draws the same order.
  {
    const r = render("play", { overlayLayout: "combined", lists: [list(["player.location", "player.title", "mainOrg.name"])] });
    const ths = walk(r.panel).filter((e) => e.tagName === "th");
    assert.deepStrictEqual(ths.map((th) => th._text), ["Player \u25b2", "Location", "Title", "Main org name"],
      "the combined layout keeps the reordered columns");
  }

  // The player name stays the first column and the avatar toggles stay
  // left of the name (issue #72 acceptance).
  {
    const r = render("play", { overlayLayout: "per-list", lists: [list(["player.location", "player.title"], {
      tablePlayerAvatar: true, tableMainOrgAvatar: true,
    })] });
    const firstRow = walk(r.panel).filter((e) => e.tagName === "tr")[1];
    assert.ok(firstRow, "a data row must draw");
    const firstTd = firstRow.children[0];
    assert.ok(firstTd.children.some((c) => c.tagName === "img"), "the avatar stays in the name cell");
    assert.ok(firstTd.children.some((c) => c._text === "SynthPilotA"), "the name stays in the first cell");
  }

  console.log("overlay.js: the table follows a reordered tableColumns: ok");
}

// --- 5. contact-lists-editor.js: the ordered selected lists ---------------
async function testEditor() {
  const els = {};
  const makeElStub = (tag) => {
    const el = {
      tagName: tag, children: [], attrs: {}, dataset: {}, className: "", _text: "",
      hidden: false, disabled: false, listeners: {}, type: "", _value: "",
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); this.children.length = 0; },
      get value() { return this._value; },
      set value(v) { this._value = String(v); },
      set innerHTML(v) { if (v === "") this.children.length = 0; },
      get innerHTML() { return ""; },
      appendChild(c) { this.children.push(c); return c; },
      addEventListener(t, cb) { (this.listeners[t] = this.listeners[t] || []).push(cb); },
      fire(t, ev) { (this.listeners[t] || []).forEach((cb) => cb(ev || {})); },
      focus() { this._focused = true; },
    };
    return el;
  };
  const byId = (id) => els[id] || (els[id] = makeElStub("div"));
  els["lists-editor"] = makeElStub("section");
  els["lists-book"] = makeElStub("div");
  els["lists-add"] = makeElStub("button");
  els["lists-save"] = makeElStub("button");
  els["lists-refresh"] = makeElStub("button");
  els["lists-error"] = makeElStub("p");

  const savedBook = {
    lists: [{
      id: "ordered", name: "Ordered", show: true,
      filters: { join: "any", items: [] },
      fields: ["org", "rep", "conduct"],
      tableColumns: ["player.title", "player.location", "mainOrg.name"],
    }],
    selected: "ordered",
  };
  const cat = {
    props: [
      { f: "handle", label: "Handle", kind: "text", ops: [] },
      { f: "org", label: "Main org", kind: "text", ops: [] },
      { f: "rep", label: "Reputation", kind: "num", ops: [] },
      { f: "conduct", label: "Conduct tags", kind: "set", ops: [] },
      { f: "playstyle", label: "Playstyle tags", kind: "set", ops: [] },
    ],
    fields: cl.filterFieldCatalog(),
    fallOffSteps: [10],
  };
  let savedBookArg = null;
  const sandbox = {
    window: { SentryHudListTable: lt },
    document: {
      getElementById: (id) => (id in els ? els[id] : null),
      createElement: (tag) => makeElStub(tag),
    },
    Promise,
    console,
  };
  sandbox.window.sentryHudLists = {
    book: () => Promise.resolve(JSON.parse(JSON.stringify(savedBook))),
    catalog: () => Promise.resolve(JSON.parse(JSON.stringify(cat))),
    set: (book) => { savedBookArg = book; return Promise.resolve({ lists: [], selected: "" }); },
    refresh: () => Promise.resolve({}),
  };
  vm.createContext(sandbox);
  vm.runInContext(editorSrc, sandbox);
  await new Promise((resolve) => setImmediate(resolve));

  const collect = (el, out) => {
    for (const c of el.children || []) { out.push(c); collect(c, out); }
    return out;
  };
  const classed = (el, cls) => String(el.className || "").split(/\s+/).includes(cls);

  // The two ordered lists render: one for the fields, one for the columns.
  const bookEl = els["lists-book"];
  const orderedFields = collect(bookEl, []).find((e) => classed(e, "cl-selected-fields"));
  const orderedCols = collect(bookEl, []).find((e) => classed(e, "cl-selected-columns"));
  assert.ok(orderedFields, "the ordered fields list renders");
  assert.ok(orderedCols, "the ordered table columns list renders");

  // The fields render in their saved order with Move up / Move down.
  const fieldItems = orderedFields.children[0].children;
  assert.deepStrictEqual(fieldItems.map((li) => li.attrs["data-id"]), ["org", "rep", "conduct"],
    "the selected fields render in saved order");
  const firstUp = fieldItems[0].children.find((b) => classed(b, "cl-move-up"));
  const firstDown = fieldItems[0].children.find((b) => classed(b, "cl-move-down"));
  assert.strictEqual(firstUp.disabled, true, "Move up is disabled on the first item");
  assert.strictEqual(firstDown.disabled, false, "Move down is enabled on the first item");
  assert.strictEqual(firstUp.attrs["aria-label"], "Move Main org up", "the accessible name carries the label");
  const lastDown = fieldItems[fieldItems.length - 1].children.find((b) => classed(b, "cl-move-down"));
  assert.strictEqual(lastDown.disabled, true, "Move down is disabled on the last item");

  // Clicking Move down on "org" reorders the saved array.
  firstDown.fire("click");
  const afterDown = collect(bookEl, []).find((e) => classed(e, "cl-selected-fields")).children[0].children;
  assert.deepStrictEqual(afterDown.map((li) => li.attrs["data-id"]), ["rep", "org", "conduct"],
    "Move down swaps the item with the next one");

  // Clicking Move up on "conduct" reorders it back.
  const conductItem = afterDown.find((li) => li.attrs["data-id"] === "conduct");
  const conductUp = conductItem.children.find((b) => classed(b, "cl-move-up"));
  conductUp.fire("click");
  const afterUp = collect(bookEl, []).find((e) => classed(e, "cl-selected-fields")).children[0].children;
  assert.deepStrictEqual(afterUp.map((li) => li.attrs["data-id"]), ["rep", "conduct", "org"],
    "Move up swaps the item with the previous one");

  // The keyboard focus stays on the moved item's button: assert on the
  // NEWLY RENDERED button (the old object is detached after the re-render,
  // so an assertion on it would always pass - review finding 4).
  const conductItemAfter = afterUp.find((li) => li.attrs["data-id"] === "conduct");
  assert.ok(conductItemAfter, "the moved item re-rendered");
  const conductUpAfter = conductItemAfter.children.find((b) => classed(b, "cl-move-up"));
  assert.ok(conductUpAfter._focused === true, "the newly rendered moved item's button keeps focus");

  // The table columns render in their saved order too.
  const colItems = orderedCols.children[0].children;
  assert.deepStrictEqual(colItems.map((li) => li.attrs["data-id"]),
    ["player.title", "player.location", "mainOrg.name"],
    "the selected columns render in saved order");

  // Saving sends the whole book with the reordered arrays.
  els["lists-save"].fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(savedBookArg && Array.isArray(savedBookArg.lists), "save sends the whole book");
  assert.deepStrictEqual(Array.from(savedBookArg.lists[0].fields), ["rep", "conduct", "org"],
    "the reordered fields are saved with the book");
  assert.deepStrictEqual(Array.from(savedBookArg.lists[0].tableColumns),
    ["player.title", "player.location", "mainOrg.name"],
    "the table columns are saved with the book");

  // --- review finding 1: the ordered lists follow the checkboxes ---------
  // Find the "Playstyle tags" checkbox in the grouped field picker and tick
  // it: the ordered list must show the newly added item right away, even
  // though it was added from a non-empty selection. Then untick a field and
  // the ordered list must drop it.
  const allEls = collect(bookEl, []);
  // Find the checkbox whose <li> label is "Playstyle tags" (grouped picker,
  // not the ordered list).
  let playBox = null;
  for (const li of allEls.filter((e) => classed(e, "cl-field-item"))) {
    const box = li.children.find((c) => c.tagName === "input");
    const lab = li.children.find((c) => c.tagName === "span");
    if (box && lab && lab._text === "Playstyle tags" && !classed(li, "cl-ordered-item")) { playBox = box; break; }
  }
  assert.ok(playBox, "the Playstyle tags checkbox renders");
  playBox.checked = true;
  playBox.fire("change");
  const afterCheck = collect(bookEl, []).find((e) => classed(e, "cl-selected-fields")).children[0].children;
  assert.deepStrictEqual(afterCheck.map((li) => li.attrs["data-id"]), ["rep", "conduct", "org", "playstyle"],
    "a newly checked box appears in the ordered list without a rebuild (finding 1)");

  // Unchecking an item removes it from the ordered list too.
  let orgBox = null;
  for (const li of collect(bookEl, []).filter((e) => classed(e, "cl-field-item"))) {
    const box = li.children.find((c) => c.tagName === "input");
    const lab = li.children.find((c) => c.tagName === "span");
    if (box && lab && lab._text === "Main org" && !classed(li, "cl-ordered-item")) { orgBox = box; break; }
  }
  assert.ok(orgBox, "the Main org checkbox renders");
  orgBox.checked = false;
  orgBox.fire("change");
  const afterUncheck = collect(bookEl, []).find((e) => classed(e, "cl-selected-fields")).children[0].children;
  assert.deepStrictEqual(afterUncheck.map((li) => li.attrs["data-id"]), ["rep", "conduct", "playstyle"],
    "an unchecked box leaves the ordered list (finding 1)");

  // The same for the table columns: tick a new column box, the ordered
  // column list shows it. The picker checkbox starts in its saved state;
  // player.location is already selected in the saved book, so tick a
  // column that is NOT saved yet (player.enlisted) and the ordered list
  // must show it without a rebuild.
  let colBox = null;
  for (const li of collect(bookEl, []).filter((e) => classed(e, "cl-table-col"))) {
    const box = li.children.find((c) => c.tagName === "input");
    if (box && li.attrs["data-key"] === "player.enlisted") { colBox = box; break; }
  }
  assert.ok(colBox, "a table column checkbox renders");
  assert.strictEqual(colBox.checked, false, "an unsaved column box starts unchecked");
  colBox.checked = true;
  colBox.fire("change");
  const colsAfterToggle = collect(bookEl, []).find((e) => classed(e, "cl-selected-columns")).children[0].children;
  assert.ok(colsAfterToggle.some((li) => li.attrs["data-id"] === "player.enlisted"),
    "the column checkbox change reaches the ordered column list (finding 1)");

  console.log("contact-lists-editor.js: ordered selected lists + move buttons: ok");
}

// --- review finding 4: focus falls back to the other enabled button ------
// Moving an item to the first position with Move up re-renders with that
// item's Move up button DISABLED; focusing a disabled button drops focus in
// a real browser, so the code must focus the item's (enabled) Move down
// button instead. Same at the last position after Move down.
async function testFocusAtEnds() {
  const els = {};
  const makeElStub = (tag) => {
    const el = {
      tagName: tag, children: [], attrs: {}, dataset: {}, className: "", _text: "",
      hidden: false, disabled: false, listeners: {}, type: "", _value: "", _focused: false,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k]; },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); this.children.length = 0; },
      get value() { return this._value; },
      set value(v) { this._value = String(v); },
      set innerHTML(v) { if (v === "") this.children.length = 0; },
      get innerHTML() { return ""; },
      appendChild(c) { this.children.push(c); return c; },
      addEventListener(t, cb) { (this.listeners[t] = this.listeners[t] || []).push(cb); },
      fire(t, ev) { (this.listeners[t] || []).forEach((cb) => cb(ev || {})); },
      focus() { this._focused = true; },
    };
    return el;
  };
  const byId = (id) => els[id] || (els[id] = makeElStub("div"));
  els["lists-editor"] = makeElStub("section");
  els["lists-book"] = makeElStub("div");
  els["lists-add"] = makeElStub("button");
  els["lists-save"] = makeElStub("button");
  els["lists-refresh"] = makeElStub("button");
  els["lists-error"] = makeElStub("p");

  const savedBook = {
    lists: [{
      id: "ends", name: "Ends", show: true,
      filters: { join: "any", items: [] },
      fields: ["org", "rep", "conduct", "playstyle"],
      tableColumns: [],
    }],
    selected: "ends",
  };
  const cat = {
    props: [
      { f: "handle", label: "Handle", kind: "text", ops: [] },
      { f: "org", label: "Main org", kind: "text", ops: [] },
      { f: "rep", label: "Reputation", kind: "num", ops: [] },
      { f: "conduct", label: "Conduct tags", kind: "set", ops: [] },
      { f: "playstyle", label: "Playstyle tags", kind: "set", ops: [] },
    ],
    fields: [],
    fallOffSteps: [10],
  };
  const sandbox = {
    window: { SentryHudListTable: lt },
    document: {
      getElementById: (id) => (id in els ? els[id] : null),
      createElement: (tag) => makeElStub(tag),
    },
    Promise,
    console,
  };
  sandbox.window.sentryHudLists = {
    book: () => Promise.resolve(JSON.parse(JSON.stringify(savedBook))),
    catalog: () => Promise.resolve(JSON.parse(JSON.stringify(cat))),
    set: () => Promise.resolve({ lists: [], selected: "" }),
    refresh: () => Promise.resolve({}),
  };
  vm.createContext(sandbox);
  vm.runInContext(editorSrc, sandbox);
  await new Promise((resolve) => setImmediate(resolve));

  const collect = (el, out) => {
    for (const c of el.children || []) { out.push(c); collect(c, out); }
    return out;
  };
  const classed = (el, cls) => String(el.className || "").split(/\s+/).includes(cls);
  const itemsOf = () => collect(els["lists-book"], []).find((e) => classed(e, "cl-selected-fields")).children[0].children;

  // Move "rep" to the FIRST position: items are org, rep, conduct,
  // playstyle, so Move up on "rep" (index 1) swaps it with "org" and
  // rep lands on index 0. The NEW Move up button there is disabled, so
  // focus must land on the NEW Move down.
  const itemOf = (id) => itemsOf().find((li) => li.attrs["data-id"] === id);
  itemOf("rep").children.find((b) => classed(b, "cl-move-up")).fire("click");
  const topItem = itemsOf()[0];
  assert.strictEqual(topItem.attrs["data-id"], "rep", "rep moved to the first position");
  const topUp = topItem.children.find((b) => classed(b, "cl-move-up"));
  const topDown = topItem.children.find((b) => classed(b, "cl-move-down"));
  assert.strictEqual(topUp.disabled, true, "the first item's Move up is disabled");
  assert.ok(topDown._focused === true,
    "focus falls back to the enabled Move down at the first position (finding 4)");

  // Move "rep" to the LAST position: rep is now at index 0 of
  // rep, org, conduct, playstyle. Each Move down click on rep swaps it
  // with the item below it, so three clicks walk it to the end. At the
  // last position the NEW Move down is disabled, so focus must land on
  // the NEW Move up.
  let guard = itemsOf().length;
  while (itemsOf()[itemsOf().length - 1].attrs["data-id"] !== "rep" && guard-- > 0) {
    itemOf("rep").children.find((b) => classed(b, "cl-move-down")).fire("click");
  }
  const lastItem = itemsOf()[itemsOf().length - 1];
  assert.strictEqual(lastItem.attrs["data-id"], "rep", "rep moved to the last position");
  const lastUp = lastItem.children.find((b) => classed(b, "cl-move-up"));
  const lastDown = lastItem.children.find((b) => classed(b, "cl-move-down"));
  assert.strictEqual(lastDown.disabled, true, "the last item's Move down is disabled");
  assert.ok(lastUp._focused === true,
    "focus falls back to the enabled Move up at the last position (finding 4)");

  console.log("contact-lists-editor.js: focus falls back at both ends: ok");
}

async function main() {
  await testEditor();
  await testFocusAtEnds();
  console.log("# done test_hud72_reorder_fields.js");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});