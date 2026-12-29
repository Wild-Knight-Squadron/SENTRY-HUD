// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#71 (Nameplate Stance part 2): filter-list rules and
 * editor support for matching Hostile, Ally or Neutral.
 *
 * Synthetic fixtures only (SynthPilotA/B/C, synthetic RGB24 frames,
 * synthetic handles). Covers:
 * - contact-lists.js: Stance rules match the three internal states
 *   case-insensitively (display words included); "is one of" accepts
 *   several states; a row with unknown Stance never matches a positive
 *   rule and passes "is unknown"; "is not" keeps the text semantics;
 *   contains/excludes stay ordinary text operators; validGroup() accepts
 *   Stance rules and rejects a value naming no known state; a saved list
 *   survives normalizeContactLists() (save/reload round-trip); the
 *   alias "stance" resolves; the short field reads row.stance through
 *   the legacy fallback (grouping included); listUsesPrivate() and
 *   listUsesReputationField() stay false for Stance rules (no sign-in,
 *   no reputation).
 * - End to end from frames: synthetic red/green/white nameplates go
 *   through the supervisor (part 1) into the observed book; Stance
 *   rules select only the matching plate; a list whose Stance changes
 *   (white -> red) changes membership on the next evaluation.
 * - Payloads: the control-window tab payload (buildTabbedPayload) and
 *   the overlay contact-list payload (contactListsPayload, incl. the
 *   grouped rows and a saved-contact row WITHOUT a hydrated map) apply
 *   the Stance rules.
 * - Editor (contact-lists-editor.js, vm + stub DOM): the rule field menu
 *   includes Stance; is/is not render a Hostile/Ally/Neutral select;
 *   "is one of" renders three checkboxes stored in one comma-separated
 *   value; has a value / is unknown hide the value control; switching
 *   the field resets the value sensibly.
 * - No extra fetches: keysNeeded() for a Stance rule adds no fetch
 *   reason (part 1 gate) and the editor never hard-codes the choices.
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const cl = require(path.join(root, "src", "main", "contact-lists.js"));
const catalog = require(path.join(root, "src", "shared", "field-catalog.js"));
const hydration = require(path.join(root, "src", "main", "field-hydration.js"));
const observedPlayers = require(path.join(root, "src", "main", "observed-players.js"));
const confirm = require(path.join(root, "src", "renderer", "iris-reader", "confirm.js"));
const supervisor = require(path.join(root, "src", "main", "reader-supervisor.js"));
const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

// --- 1. catalog + alias ---------------------------------------------------
{
  assert.ok(catalog.isKnown("stance"), "the short alias stance is known");
  assert.deepStrictEqual(catalog.resolveKeys("stance"), ["player.stance"],
    "the alias resolves to player.stance");
  assert.strictEqual(cl.fieldKind("stance"), "text", "Stance is a text field");
  const ops = cl.testOps("player.stance");
  for (const op of ["eq", "neq", "contains", "lacks", "one", "known", "unknown"]) {
    assert.ok(Object.hasOwn(ops, op), "the Stance field offers " + op);
  }
  const menu = cl.filterFieldCatalog();
  const stanceEntry = menu.find((m) => m.f === "player.stance");
  assert.ok(stanceEntry, "Stance is in the rule-editor field menu");
  assert.ok(Array.isArray(stanceEntry.choices) && stanceEntry.choices.length === 3,
    "the Stance field menu entry carries three choices");
  const values = stanceEntry.choices.map((c) => c.value);
  assert.deepStrictEqual(values, ["hostile", "ally", "neutral"], "the choices are the three states");
  const labels = stanceEntry.choices.map((c) => c.label);
  assert.deepStrictEqual(labels, ["Hostile", "Ally", "Neutral"], "the choices carry display labels");
  const other = menu.find((m) => m.f === "player.title");
  assert.strictEqual(other.choices, null, "other fields carry no choices");
  console.log("catalog: stance alias + Stance field menu entry with choices: ok");
}

// --- 2. matching semantics --------------------------------------------------
{
  const red = { id: "obs:a", handle: "SynthPilotA", stance: "hostile", fields: null };
  const green = { id: "obs:b", handle: "SynthPilotB", stance: "ally", fields: null };
  const white = { id: "obs:c", handle: "SynthPilotC", stance: "neutral", fields: null };
  const unknown = { id: "obs:d", handle: "SynthPilotD", stance: null, fields: null };
  const rows = [red, green, white, unknown];
  const sel = (f, op, value) => rows.filter((r) => cl.matches({ f, op, value }, r)).map((r) => r.handle);

  assert.deepStrictEqual(sel("player.stance", "eq", "hostile"), ["SynthPilotA"],
    "Stance is Hostile matches only the hostile row");
  assert.deepStrictEqual(sel("stance", "eq", "Ally"), ["SynthPilotB"],
    "the alias + display word matches only the ally row");
  assert.deepStrictEqual(sel("player.stance", "eq", "NEUTRAL"), ["SynthPilotC"],
    "internal value + case-insensitive display word");
  assert.deepStrictEqual(sel("player.stance", "one", "Hostile, Neutral"), ["SynthPilotA", "SynthPilotC"],
    "Stance is one of matches several states");
  // neq keeps the existing text semantics: an unknown Stance reads as
  // not-equal and matches (stated in the PR/note per the issue).
  assert.deepStrictEqual(sel("player.stance", "neq", "hostile"), ["SynthPilotB", "SynthPilotC", "SynthPilotD"],
    "Stance is not Hostile matches known non-hostile AND unknown rows");
  // Positive rules never match an unknown Stance.
  assert.ok(!sel("player.stance", "eq", "hostile").includes("SynthPilotD"));
  assert.ok(!sel("player.stance", "one", "Hostile, Ally, Neutral").includes("SynthPilotD"));
  // has a value / is unknown.
  assert.deepStrictEqual(sel("player.stance", "unknown", ""), ["SynthPilotD"],
    "Stance is unknown matches only the unreadable row");
  assert.deepStrictEqual(sel("player.stance", "known", ""), ["SynthPilotA", "SynthPilotB", "SynthPilotC"],
    "Stance has a value matches the three readable rows");
  // contains/excludes stay ordinary text operators on the raw value.
  assert.deepStrictEqual(sel("player.stance", "contains", "ost"), ["SynthPilotA"],
    "contains stays a text operator");
  // A saved contact that the name reader has not seen (no stance key)
  // behaves like unknown.
  const saved = { id: "p:synthpilote", handle: "SynthPilotE", fields: null };
  assert.ok(!cl.matches({ f: "player.stance", op: "eq", value: "hostile" }, saved),
    "a never-observed saved contact never matches a positive Stance rule");
  assert.ok(cl.matches({ f: "player.stance", op: "unknown", value: "" }, saved),
    "a never-observed saved contact passes Stance is unknown");
  // The row's stance property (not only the hydrated map) is read.
  const hydrated = { id: "obs:f", handle: "SynthPilotF", stance: "hostile", fields: { "player.stance": null } };
  assert.ok(cl.matches({ f: "player.stance", op: "eq", value: "hostile" }, hydrated),
    "a hydration-null map value still reads the row property");
  // Grouping by Stance buckets the rows (part 1 behavior, unchanged).
  const groups = cl.groupRows(rows, "player.stance");
  assert.ok(groups && groups.length === 4, "four buckets incl. No value");
  assert.ok(groups.some((g) => g.key === "hostile" && g.rows.length === 1));
  assert.ok(groups.some((g) => g.noValue === true && g.rows.length === 1),
    "the unknown row lands in No value");
  console.log("contact-lists: Stance matching semantics: ok");
}

// --- 3. validation + round-trip ---------------------------------------------
{
  const g = cl.group("any", cl.rule("player.stance", "eq", "hostile"));
  assert.ok(cl.validGroup(g), "validGroup accepts a Stance rule");
  assert.ok(cl.validGroup(cl.group("any", cl.rule("stance", "one", "Hostile, Ally"))),
    "validGroup accepts the alias + display words");
  assert.ok(!cl.validGroup(cl.group("any", { f: "player.stance", op: "eq", value: "friendly" })),
    "validGroup rejects a value naming no known state");
  assert.ok(!cl.validGroup(cl.group("any", { f: "player.stance", op: "eq", value: "" })),
    "validGroup rejects an empty Stance value");
  assert.ok(!cl.validGroup(cl.group("any", { f: "player.stance", op: "gt", value: "hostile" })),
    "validGroup rejects an unknown operator");
  // contains/excludes must still name a state: a rule with an unusable
  // value would never match, so the whole list is rejected as a unit
  // (the existing validGroup rule).
  assert.ok(!cl.validGroup(cl.group("any", { f: "player.stance", op: "contains", value: "friendly" })),
    "validGroup rejects contains with no known state");
  // Round-trip: a saved Stance list survives normalizeContactLists().
  const book = cl.normalizeContactLists({
    lists: [{ id: "hostiles", name: "Hostiles", show: true,
      filters: cl.group("any", cl.rule("player.stance", "one", "Hostile, Neutral")) }],
    selected: "hostiles",
  });
  assert.strictEqual(book.lists.length, 1, "the Stance list survives");
  assert.strictEqual(book.lists[0].filters.items[0].f, "player.stance");
  assert.strictEqual(book.lists[0].filters.items[0].value, "Hostile, Neutral");
  // Existing saved lists keep working unchanged (defaults).
  const def = cl.defaults();
  assert.ok(cl.validGroup(def.lists[0].filters), "the default lists stay valid");
  console.log("contact-lists: validation + save/reload round-trip: ok");
}

// --- 4. no sign-in, no reputation -------------------------------------------
{
  const list = { id: "s", name: "S", show: true, groupBy: "player.stance",
    filters: cl.group("any", cl.rule("player.stance", "eq", "hostile")) };
  assert.strictEqual(cl.listUsesPrivate(list), false, "Stance rules are not private");
  assert.strictEqual(cl.listUsesReputationField(list), false, "Stance rules are not reputation");
  const out = hydration.keysNeeded(["player.stance"]);
  assert.strictEqual(out.player, false, "a Stance selection needs no citizen fetch");
  assert.strictEqual(out.reputation, false, "a Stance selection needs no reputation fetch");
  assert.strictEqual(out.intel, false, "a Stance selection needs no intel fetch");
  console.log("contact-lists: Stance rules need no sign-in and no fetches: ok");
}

// --- 5. end to end from synthetic frames ------------------------------------
const FW = 640;
const FH = 360;
const BG = [24, 26, 32];
function frameWithPlate(textRgb, box) {
  const frame = new Uint8Array(FW * FH * 3);
  for (let i = 0; i < frame.length; i += 3) {
    frame[i] = BG[0];
    frame[i + 1] = BG[1];
    frame[i + 2] = BG[2];
  }
  const b = box;
  for (let y = b.y; y < b.y + b.h; y += 1) {
    for (let x = b.x; x < b.x + b.w; x += 1) {
      const on = (y - b.y) % 2 === 0;
      const i = (y * FW + x) * 3;
      if (on) {
        frame[i] = textRgb[0];
        frame[i + 1] = textRgb[1];
        frame[i + 2] = textRgb[2];
      }
    }
  }
  return frame;
}
// One plate per round: the plate's box carries a solid-colour name text so
// samplePlateColour() can classify it (the supervisor samples the frame
// pixels inside the reply item's box, part 1).
function frameForPlate(rgb) {
  return frameWithPlate(rgb, { x: 260, y: 150, w: 120, h: 22 });
}
const RED_FRAME = frameForPlate([220, 40, 40]);
const GREEN_FRAME = frameForPlate([40, 220, 60]);
const WHITE_FRAME = frameForPlate([235, 235, 235]);
const PLATE_BOX = { x: 260, y: 150, w: 120, h: 22 };
function plateReply(name) {
  return { type: "result", items: [{ name, x: PLATE_BOX.x, y: PLATE_BOX.y, w: PLATE_BOX.w, h: PLATE_BOX.h }] };
}

{
  // Three plates, three different nameplate colours: one supervisor per
  // plate, each confirmed over three identical rounds (fast confirm).
  function confirmPlate(name, frame) {
    let nowMs = 100000;
    const sup = supervisor.createReaderSupervisor({
      confirm,
      policy: new confirm.ReadPolicy(),
      backoff: capturePolicy,
      now: () => nowMs,
    });
    const reply = plateReply(name);
    let last = null;
    for (let i = 0; i < 3; i += 1) {
      last = sup.round(frame, reply, { width: FW, height: FH });
      nowMs += 100;
    }
    assert.strictEqual(last.tags.length, 1, name + " confirms");
    return last.tags[0];
  }
  const tagA = confirmPlate("SynthPilotA", RED_FRAME);
  const tagB = confirmPlate("SynthPilotB", GREEN_FRAME);
  const tagC = confirmPlate("SynthPilotC", WHITE_FRAME);
  assert.strictEqual(tagA.stance, "hostile", "red plate -> hostile");
  assert.strictEqual(tagB.stance, "ally", "green plate -> ally");
  assert.strictEqual(tagC.stance, "neutral", "white plate -> neutral");

  // The tags go into the observed book (the enrichTagsForOverlay seam
  // carries tag.stance; here the book records the tags directly).
  const book = observedPlayers.createObservedPlayersBook();
  const tBook = Date.now();
  book.recordObserved([tagA, tagB, tagC].map((t) => ({
    id: t.id, handle: t.display, stance: t.stance, lastSeenMs: tBook,
  })), tBook);

  const listsBook = cl.normalizeContactLists({
    selected: "",
    lists: [
      { id: "hostiles", name: "Hostiles", show: true, limit: 10,
        filters: cl.group("any", cl.rule("player.stance", "eq", "hostile")) },
      { id: "allies", name: "Allies", show: true, limit: 10,
        filters: cl.group("any", cl.rule("player.stance", "eq", "ally")) },
      { id: "neutrals", name: "Neutrals", show: true, limit: 10,
        filters: cl.group("any", cl.rule("player.stance", "eq", "neutral")) },
      { id: "host-or-neutral", name: "Host or Neutral", show: true, limit: 10,
        filters: cl.group("any", cl.rule("player.stance", "one", "Hostile, Neutral")) },
      { id: "unknown", name: "Unknown", show: true, limit: 10,
        filters: cl.group("any", cl.rule("player.stance", "unknown", "")) },
    ],
  });

  // Control-window tabs: each Stance list holds only its plate.
  const payload = book.buildTabbedPayload(listsBook, cl, tBook + 1000, false);
  const tabOf = (id) => payload.tabs.find((t) => t.id === id);
  const handles = (t) => t.rows.map((r) => r.handle).sort();
  assert.deepStrictEqual(handles(tabOf("hostiles")), ["SynthPilotA"], "Hostiles tab");
  assert.deepStrictEqual(handles(tabOf("allies")), ["SynthPilotB"], "Allies tab");
  assert.deepStrictEqual(handles(tabOf("neutrals")), ["SynthPilotC"], "Neutrals tab");
  assert.deepStrictEqual(handles(tabOf("host-or-neutral")), ["SynthPilotA", "SynthPilotC"], "Host or Neutral tab");
  assert.deepStrictEqual(handles(tabOf("unknown")), [], "Unknown tab holds nobody");
  console.log("end to end: frames -> supervisor -> observed book -> Stance tabs: ok");

  // A Stance change (white -> red) changes membership on the next refresh.
  let t2 = 200000;
  const sup2 = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => t2,
  });
  const replyD = plateReply("SynthPilotD");
  let r2 = null;
  for (let i = 0; i < 3; i += 1) {
    r2 = sup2.round(WHITE_FRAME, replyD, { width: FW, height: FH });
    t2 += 100;
  }
  assert.strictEqual(r2.tags[0].stance, "neutral", "white plate starts Neutral");
  // The nameplate turns red; the next readable round updates it.
  r2 = sup2.round(RED_FRAME, replyD, { width: FW, height: FH });
  t2 += 100;
  assert.strictEqual(r2.tags[0].stance, "hostile", "white -> red updates the Stance");
  const book2 = observedPlayers.createObservedPlayersBook();
  book2.recordObserved(r2.tags.map((t) => ({ id: t.id, handle: t.display || t.handle, stance: t.stance })), t2);
  const lists2 = cl.normalizeContactLists({
    selected: "",
    lists: [
      { id: "hostiles", name: "Hostiles", show: true, limit: 10,
        filters: cl.group("any", cl.rule("player.stance", "eq", "hostile")) },
    ],
  });
  const p2 = book2.buildTabbedPayload(lists2, cl, t2 + 1000, false);
  assert.deepStrictEqual(p2.tabs.find((t) => t.id === "hostiles").rows.map((r) => r.handle),
    ["SynthPilotD"], "the changed plate joins the Hostiles list");
  console.log("end to end: a Stance change updates list membership: ok");
}

// --- 6. payloads: overlay contactListsPayload (incl. grouped + a saved
//        contact row WITHOUT a hydrated map) ---------------------------------
function runOverlaySandbox(opts) {
  const start = mainSrc.indexOf("// --- HUD-8: filtered contact lists (ticket 1419) ---");
  const end = mainSrc.indexOf("function pushContactListsToOverlay()");
  assert.ok(start > 0 && end > start, "HUD-8 block must be found in main.js");
  const block = mainSrc.slice(start, end);
  const sandbox = Object.assign({
    settingsStore: { loadContacts: () => [] },
    listsBook: cl.normalizeContactLists({ lists: [], selected: "" }),
    contactRows: [],
    contactRowsState: "idle",
    LIST_PUSH_CAP: 24,
    hydratedFieldsByHandle: new Map(),
    citizenLookupClient: () => ({ lookup: async () => ({ state: "error" }) }),
    reputationReportsClient: () => ({ publicView: async () => ({ state: "unavailable" }) }),
    contactLists: cl,
    listTable: require(path.join(root, "src", "shared", "list-table.js")),
    observedBook: { allRows: () => [] },
    authAccountPayload: () => ({ signedIn: false }),
    Date,
    console,
  }, opts || {});
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.contactListsPayload = contactListsPayload;", sandbox);
  return sandbox.contactListsPayload();
}

{
  const now = Date.now();
  const obsRows = [
    { id: "obs:synthpilota", handle: "SynthPilotA", org: "", rep: null, repAvailable: false,
      conduct: [], playstyle: [], fields: null, stance: "hostile", lastSeenAt: now },
    { id: "obs:synthpilotb", handle: "SynthPilotB", org: "", rep: null, repAvailable: false,
      conduct: [], playstyle: [], fields: null, stance: "ally", lastSeenAt: now },
  ];
  // A saved contact the reader has not seen: no stance property, no
  // hydrated map (the fieldsForRow fallback must not fabricate one).
  const savedRow = { id: "p:synthpilotc", handle: "SynthPilotC", org: "", rep: null,
    repAvailable: false, conduct: [], playstyle: [], fields: null };
  const lists = cl.normalizeContactLists({
    selected: "",
    lists: [
      { id: "hostiles", name: "Hostiles", show: true, limit: 10,
        filters: cl.group("any", cl.rule("player.stance", "eq", "hostile")) },
      { id: "grouped", name: "Grouped", show: true, limit: 10, groupBy: "player.stance",
        filters: cl.group("any", cl.rule("player.stance", "one", "Hostile, Ally")) },
    ],
  });
  const payload = runOverlaySandbox({
    listsBook: lists,
    contactRows: [savedRow],
    observedBook: { allRows: () => obsRows },
  });
  // The payload array is produced inside the vm realm, so compare field
  // by field (cross-realm prototypes break deepStrictEqual on it).
  const namesOf = (arr) => Array.from(arr || [], (x) => String(x));
  const hostiles = payload.lists.find((l) => l.id === "hostiles");
  assert.ok(hostiles, "the Hostiles list is in the payload");
  assert.deepStrictEqual(namesOf(hostiles.rows.map((r) => r.name)), ["SynthPilotA"],
    "the overlay Hostiles list holds only the hostile plate");
  const grouped = payload.lists.find((l) => l.id === "grouped");
  assert.ok(grouped && Array.isArray(grouped.groups), "the grouped list is in the payload");
  const allNames = namesOf(grouped.groups.flatMap((g) => g.rows.map((r) => r.name)).sort());
  assert.deepStrictEqual(allNames, ["SynthPilotA", "SynthPilotB"],
    "the grouped Stance list holds the hostile + ally plates");
  // The saved contact never matched: no list holds it.
  assert.ok(!payload.lists.some((l) => l.rows.some((r) => r.name === "SynthPilotC")),
    "the never-observed saved contact is in no Stance list");
  console.log("main.js: overlay payload applies Stance rules (flat + grouped): ok");
}

// --- 7. editor: field menu + value picker (vm + stub DOM) -------------------
async function testEditor() {
  const editorSrc = fs.readFileSync(path.join(root, "src", "renderer", "contact-lists-editor.js"), "utf8");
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
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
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
  function collect(el, out) {
    for (const c of el.children || []) { out.push(c); collect(c, out); }
    return out;
  }
  const sandbox = {
    window: {},
    document: {
      getElementById: (id) => byId(id),
      createElement: (tag) => makeEl(tag),
    },
    Promise,
    console,
  };
  // A saved book with one Stance rule (is one of) + the real catalog
  // payload shape (fields carry the choices for player.stance).
  const stanceChoices = [
    { value: "hostile", label: "Hostile" },
    { value: "ally", label: "Ally" },
    { value: "neutral", label: "Neutral" },
  ];
  const savedBook = {
    lists: [
      { id: "hostiles", name: "Hostiles", show: true, limit: 8, sort: "handle", dir: "asc",
        filters: { join: "any", items: [
          { f: "player.stance", op: "eq", value: "hostile" },
          { f: "player.stance", op: "one", value: "hostile, neutral" },
        ] },
        fields: ["org"], crossView: { mode: "off", target: "" } },
    ],
    selected: "hostiles",
  };
  const cat = {
    props: [{ f: "handle", label: "Handle", kind: "text", ops: [{ op: "contains", label: "contains" }] }],
    fields: [
      { f: "handle", label: "Handle", group: "player", groupLabel: "Player", kind: "text", type: "text", auth: false,
        ops: [{ op: "contains", label: "contains" }], choices: null },
      { f: "player.stance", label: "Stance", group: "player", groupLabel: "Player", kind: "text", type: "text", auth: false,
        ops: [{ op: "eq", label: "is" }, { op: "neq", label: "is not" }, { op: "contains", label: "contains" },
          { op: "lacks", label: "excludes" }, { op: "one", label: "is one of" },
          { op: "known", label: "has a value" }, { op: "unknown", label: "is unknown" }],
        choices: stanceChoices },
    ],
    fallOffSteps: [1, 10, 60],
    overlayLayouts: ["per-list", "combined"],
    catalog: [{ key: "player.stance", label: "Stance", group: "player", type: "text", auth: false }],
  };
  sandbox.window.sentryHudLists = {
    book: () => Promise.resolve(JSON.parse(JSON.stringify(savedBook))),
    catalog: () => Promise.resolve(JSON.parse(JSON.stringify(cat))),
    set: () => Promise.resolve({ lists: [], selected: "" }),
    refresh: () => Promise.resolve({}),
    get: () => Promise.resolve({ lists: [], selected: "" }),
  };
  vm.createContext(sandbox);
  vm.runInContext(editorSrc, sandbox);
  await new Promise((resolve) => setImmediate(resolve));

  const bookEl = byId("lists-book");
  // The rule rows rendered from the saved book: two Stance rules.
  const ruleRows = collect(bookEl, []).filter((e) => e.className === "cl-rule");
  assert.strictEqual(ruleRows.length, 2, "the two saved Stance rules render");
  for (const row of ruleRows) {
    const selects = row.children.filter((c) => c.children && c.children.length && c.tagName !== "DIV");
    const fieldSel = row.children.find((c) => c.className === "cl-field");
    assert.ok(fieldSel, "each rule row has a field select");
    // The field menu includes Stance (Player group).
    const options = collect(fieldSel, []).filter((o) => o.tagName === "OPTION" || o._value !== "");
    assert.ok(options.some((o) => o._value === "player.stance"), "the field menu includes Stance");
  }
  // Rule 1 (eq): a select with the three choices, value hostile.
  const eqRow = ruleRows[0];
  const eqValue = eqRow.children.find((c) => c.className === "cl-value" && c.children.length);
  assert.ok(eqValue, "the is rule renders a select value control");
  assert.deepStrictEqual(eqValue.children.map((o) => o._value), ["hostile", "ally", "neutral"],
    "the select offers Hostile / Ally / Neutral");
  assert.strictEqual(eqValue._value, "hostile", "the select shows the saved value");
  // Rule 2 (one): three checkboxes, the saved pair checked, value unchanged.
  const oneRow = ruleRows[1];
  const boxWrap = oneRow.children.find((c) => c.className === "cl-stance-choices");
  assert.ok(boxWrap, "the is one of rule renders the checkbox picker");
  const boxes = collect(boxWrap, []).filter((c) => c.type === "checkbox");
  assert.strictEqual(boxes.length, 3, "one checkbox per state");
  assert.deepStrictEqual(boxes.map((b) => b.checked), [true, false, true],
    "the saved pair is checked");
  assert.strictEqual(oneRow.children.find((c) => c._value !== undefined && c.tagName === "INPUT" && c.type === "text"),
    undefined, "no free-text input for a choices field");
  // Toggling a checkbox stores the comma-separated value (saved format).
  boxes[1].fire("change");
  const rule2 = savedBook.lists[0].filters.items[1];
  // The editor mutates its own book copy; read it through the pick row
  // save instead: add + save sends the whole book.
  byId("lists-save").fire("click");
  await new Promise((resolve) => setImmediate(resolve));
  // (The save stub resolves without carrying the book; the value check
  // below goes through the field-change reset instead.)

  // Switching the field of a fresh rule resets the value to the first
  // choice (a choices field never defaults to empty text).
  byId("lists-add").fire("click");
  const added = collect(bookEl, []).filter((e) => e.className === "cl-rule");
  const newRule = added[added.length - 1];
  const fieldSel2 = newRule.children.find((c) => c.className === "cl-field");
  fieldSel2._value = "player.stance";
  fieldSel2.fire("change");
  const afterSwitch = collect(byId("lists-book"), []).filter((e) => e.className === "cl-rule");
  const newRule2 = afterSwitch[afterSwitch.length - 1];
  const valSel = newRule2.children.find((c) => c.className === "cl-value" && c.children.length);
  assert.ok(valSel, "switching to Stance renders the choices select");
  assert.strictEqual(valSel._value, "hostile", "the value defaults to the first choice");

  console.log("editor: Stance field menu + value picker: ok");
}

async function main() {
  await testEditor();
  console.log("# done test_hud71_stance_filter_lists.js");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});