// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #73 regression tests: conduct tag definitions
 * plus the No Mercy, Miner and Hauler tags.
 *
 * Synthetic fixtures only. Covers:
 * - the frozen catalog carries No Mercy (conduct, negative), Miner and
 *   Hauler (playstyle, no polarity) and every conduct tag has a local
 *   plain-text definition;
 * - parseCatalog: the API's description always wins (trimmed, capped);
 *   a missing/empty/non-string description falls back to the local copy
 *   for conduct tags only; playstyle tags never carry a definition;
 *   unknown ids stay definitionless;
 * - the report form shows the definition of the hovered/focused conduct
 *   tag (falling back to the first conduct tag with a definition) as
 *   plain text, and reading a definition never toggles the tag;
 * - report.html carries the definition panel and the approved conduct
 *   note;
 * - the profile view carries per-tag conduct definitions through
 *   repBlock/shapeCitizenProfile/shapeOrgProfile and renders them as
 *   plain text lines.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

// --- reputation-reports.js: catalog, definitions, parseCatalog -------------
{
  const mod = require(path.join(root, "src", "main", "reputation-reports.js"));

  // The three new tags (contract order: appended at the end).
  const byId = new Map(mod.FALLBACK_CATALOG.map((t) => [t.tag_id, t]));
  assert.strictEqual(byId.size, mod.FALLBACK_CATALOG.length, "catalog ids are unique");
  const noMercy = byId.get("no_mercy");
  assert.ok(noMercy, "No Mercy must be in the catalog");
  assert.strictEqual(noMercy.kind, "conduct");
  assert.strictEqual(noMercy.polarity, "negative");
  assert.strictEqual(noMercy.label, "No Mercy");
  const miner = byId.get("miner");
  assert.ok(miner, "Miner must be in the catalog");
  assert.strictEqual(miner.kind, "playstyle");
  assert.strictEqual(miner.polarity, null);
  const hauler = byId.get("hauler");
  assert.ok(hauler, "Hauler must be in the catalog");
  assert.strictEqual(hauler.kind, "playstyle");
  assert.strictEqual(hauler.polarity, null);

  // Every conduct tag has a local fallback definition; no playstyle does.
  for (const t of mod.FALLBACK_CATALOG) {
    if (t.kind === "conduct") {
      const def = mod.definitionFor(t.tag_id);
      assert.ok(typeof def === "string" && def.trim().length > 0, `conduct tag ${t.tag_id} needs a definition`);
      assert.ok(!/https?:\/\//.test(def), "definitions never carry URLs");
    } else {
      assert.strictEqual(mod.definitionFor(t.tag_id), "", `playstyle tag ${t.tag_id} never carries a definition`);
    }
  }
  assert.strictEqual(mod.definitionFor("unknown_tag"), "");
  assert.strictEqual(mod.definitionFor(null), "");
  assert.strictEqual(mod.definitionFor(""), "");

  // parseCatalog: the API description always wins for conduct tags.
  const body = {
    tags: [
      { tag_id: "honorable", kind: "conduct", label: "Honorable", polarity: "positive", description: "  API copy wins.  " },
      { tag_id: "scammer", kind: "conduct", label: "Scammer", polarity: "negative", description: "   " },
      { tag_id: "harassment", kind: "conduct", label: "Harassment", polarity: "negative", description: 42 },
      { tag_id: "pvp", kind: "playstyle", label: "PvP-focused", polarity: null },
      { tag_id: "miner", kind: "playstyle", label: "Miner", polarity: null },
      { tag_id: "no_mercy", kind: "conduct", label: "No Mercy", polarity: "negative" },
      { tag_id: "unknown_tag", kind: "conduct", label: "Unknown", polarity: "negative" },
    ],
  };
  const parsed = mod.parseCatalog(body);
  assert.strictEqual(parsed.length, 7);
  const p = new Map(parsed.map((t) => [t.tag_id, t]));
  assert.strictEqual(p.get("honorable").description, "API copy wins.", "the API description wins, trimmed");
  // A blank or non-string description falls back to the local copy for
  // conduct tags only.
  assert.strictEqual(p.get("scammer").description, mod.definitionFor("scammer"));
  assert.strictEqual(p.get("harassment").description, mod.definitionFor("harassment"));
  assert.strictEqual(p.get("no_mercy").description, mod.definitionFor("no_mercy"));
  // Playstyle and unknown ids never carry a definition.
  assert.strictEqual(p.get("pvp").description, null);
  assert.strictEqual(p.get("miner").description, null);
  assert.strictEqual(p.get("unknown_tag").description, null);

  // parseCatalog(null) falls back to the frozen catalog with definitions.
  // The frozen catalog may grow (the issue forbids pinning the total): a
  // full fallback mirror plus the #73 additions is the floor.
  const fallback = mod.parseCatalog(null);
  assert.ok(fallback.length >= mod.FALLBACK_CATALOG.length, "the fallback mirrors the frozen catalog");
  const fp = new Map(fallback.map((t) => [t.tag_id, t]));
  assert.strictEqual(fp.get("honorable").description, mod.definitionFor("honorable"));
  assert.strictEqual(fp.get("pvp").description, null);

  // The contract order: the original 28 tags are the prefix, then
  // no_mercy, miner and hauler in that order.
  const ids = mod.FALLBACK_CATALOG.map((t) => t.tag_id);
  assert.strictEqual(ids[28], "no_mercy", "no_mercy is appended after the original 28");
  assert.strictEqual(ids[29], "miner");
  assert.strictEqual(ids[30], "hauler");

  // Long API descriptions are capped at 500 chars.
  const long = mod.parseCatalog({ tags: [{ tag_id: "honorable", kind: "conduct", label: "Honorable", polarity: "positive", description: "x".repeat(900) }] });
  assert.strictEqual(long[0].description.length, 500);

  // definitionsForEntries: entry description wins, else the local copy.
  const defs = mod.definitionsForEntries([
    { tag_id: "honorable", label: "Honorable", description: "entry copy" },
    { tag_id: "pvp", label: "PvP-focused", description: null },
    { tag_id: "scammer", label: "Scammer", description: "   " },
    { tag_id: "unknown_tag", label: "Unknown" },
  ]);
  assert.deepStrictEqual(Object.keys(defs).sort(), ["honorable", "scammer"]);
  assert.strictEqual(defs.honorable, "entry copy");
  assert.strictEqual(defs.scammer, mod.definitionFor("scammer"));

  // parsePublicView carries a conduct description when the answer has one.
  const view = mod.parsePublicView({
    reputation: { score: 40, score_label: "Low", confidence: "high", quorum_met: true },
    tags: {
      conduct: [{ tag_id: "no_mercy", label: "No Mercy", count: 2, description: "view copy" }, { tag_id: "harassment", label: "Harassment", count: 1 }],
      playstyle: [{ tag_id: "miner", label: "Miner", count: 5 }],
    },
    summary: "synthetic",
  });
  assert.strictEqual(view.conduct[0].description, "view copy");
  assert.strictEqual(view.conduct[1].description, null);
  assert.strictEqual(view.playstyle[0].description, undefined);
  console.log("reputation-reports.js: catalog + definitions: ok");
}

// --- report.js: the definition panel (vm slice) -----------------------------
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
  const scoreEl = el("rep-score");
  const scoreErrorEl = el("rep-score-error");
  const conductEl = el("rep-conduct-tags");
  const conductDefsEl = el("rep-conduct-definitions");
  const conductNoteEl = el("rep-conduct-note");
  const playstyleEl = el("rep-playstyle-tags");
  const anonEl = el("rep-anonymous");
  const resultEl = el("rep-result");
  const submitBtn = el("rep-submit");
  const cancelBtn = el("rep-cancel");
  const els = {
    "rep-target": targetEl, "rep-unavailable": unavailableEl, "rep-signin-prompt": signInPromptEl,
    "rep-score": scoreEl, "rep-score-error": scoreErrorEl, "rep-conduct-tags": conductEl,
    "rep-conduct-definitions": conductDefsEl, "rep-conduct-note": conductNoteEl,
    "rep-playstyle-tags": playstyleEl, "rep-anonymous": anonEl, "rep-result": resultEl,
    "rep-submit": submitBtn, "rep-cancel": cancelBtn,
  };
  // The stub's textContent setter does not clear children like a real
  // DOM, and renderTags() iterates container.children (the stub's array
  // must shrink when a chip list is replaced, or renderTags paints ghosts).
  // Clearing the children also drops their listeners: a replaced chip is
  // a new node, and the old click handlers must not fire on it.
  function resetContainer(el) {
    Object.defineProperty(el, "textContent", {
      configurable: true,
      get() { return this._text || ""; },
      set(v) {
        this._text = v;
        if (!v) {
          for (const child of this.children) child.listeners = {};
          this.children.length = 0;
        }
      },
    });
  }
  resetContainer(conductEl);
  resetContainer(playstyleEl);
  let catalogHandler = null;
  const sandbox = {
    window: {
      sentryHudReport: {
        onCatalog: (cb) => { catalogHandler = cb; },
        onAccount: () => {},
        onResult: () => {},
        submit: () => Promise.resolve({ ok: true, message: "" }),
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

  // A catalog with definitions (the shape parseCatalog emits).
  const catalog = {
    available: true,
    reason: "",
    tags: [
      { tag_id: "pvp", kind: "playstyle", label: "PvP-focused", polarity: null, description: null },
      { tag_id: "honorable", kind: "conduct", label: "Honorable", polarity: "positive", description: "Def A." },
      { tag_id: "no_mercy", kind: "conduct", label: "No Mercy", polarity: "negative", description: "Def B." },
      { tag_id: "unknown_tag", kind: "conduct", label: "Unknown", polarity: "negative", description: null },
    ],
  };
  catalogHandler(catalog);

  // Before any hover the panel shows the first conduct tag with a
  // definition (Honorable).
  assert.strictEqual(conductDefsEl.hidden, false, "the definition panel shows by default");
  assert.strictEqual(conductDefsEl.textContent, "Honorable: Def A.");

  // Hovering a conduct chip swaps the definition and NEVER selects.
  // conductEl holds only the conduct chips (honorable, no_mercy).
  const honorableChip = conductEl.children[0];
  const noMercyChip = conductEl.children[1];
  assert.strictEqual(honorableChip.getAttribute("data-tag-id"), "honorable");
  assert.strictEqual(noMercyChip.getAttribute("data-tag-id"), "no_mercy");
  assert.strictEqual(noMercyChip.getAttribute("tabindex"), "0", "conduct chips are keyboard-focusable");
  noMercyChip.fire("pointerenter");
  assert.strictEqual(conductDefsEl.textContent, "No Mercy: Def B.");
  assert.strictEqual(noMercyChip.attrs["data-selected"], "false", "hovering never selects a tag");
  // Keyboard focus does the same.
  honorableChip.fire("focus");
  assert.strictEqual(conductDefsEl.textContent, "Honorable: Def A.");
  // Leaving a chip falls back to the first definition.
  honorableChip.fire("pointerleave");
  assert.strictEqual(conductDefsEl.textContent, "Honorable: Def A.");

  // Clicking still selects (the definition handlers must not break it).
  noMercyChip.fire("click");
  assert.strictEqual(noMercyChip.attrs["data-selected"], "true", "click still selects a tag");

  // A catalog without any conduct definition hides the panel.
  catalogHandler({ available: true, reason: "", tags: [
    { tag_id: "pvp", kind: "playstyle", label: "PvP-focused", polarity: null, description: null },
    { tag_id: "unknown_tag", kind: "conduct", label: "Unknown", polarity: "negative", description: null },
  ] });
  assert.strictEqual(conductDefsEl.hidden, true, "no definition -> the panel stays hidden");

  // Markup in a description is rendered as literal text (textContent,
  // never innerHTML): the panel carries the raw string as text.
  catalogHandler({ available: true, reason: "", tags: [
    { tag_id: "scammer", kind: "conduct", label: "Scammer", polarity: "negative", description: "<b>bold</b> and <script>evil</script> stay text." },
  ] });
  assert.strictEqual(conductDefsEl.textContent, "Scammer: <b>bold</b> and <script>evil</script> stay text.");

  // Playstyle chips never carry a definition and never get the
  // definition handlers: clicking one still selects it.
  // (The stub's textContent setter does not clear children like a real
  // DOM, so reset the containers between catalogs.)
  conductEl.children.length = 0;
  playstyleEl.children.length = 0;
  catalogHandler({ available: true, reason: "", tags: [
    { tag_id: "miner", kind: "playstyle", label: "Miner", polarity: null, description: null },
    { tag_id: "honorable", kind: "conduct", label: "Honorable", polarity: "positive", description: "Def A." },
  ] });
  const minerChip = playstyleEl.children[0];
  assert.strictEqual(minerChip.getAttribute("data-tag-id"), "miner");
  assert.strictEqual(minerChip.getAttribute("tabindex"), null, "playstyle chips are not definition-focusable");
  minerChip.fire("click");
  assert.strictEqual(minerChip.attrs["data-selected"], "true", "playstyle chips still select");

  // The 8-tag cap still holds (clicks toggle). The form keeps its
  // selection across catalogs (a reopened form shows the same pick), so
  // deselect the earlier picks first, then with a 9-conduct-tag catalog
  // the first 8 chips select on one click each and the 9th click is
  // refused, leaving its chip unselected.
  catalogHandler({ available: true, reason: "", tags: [
    { tag_id: "no_mercy", kind: "conduct", label: "No Mercy", polarity: "negative", description: "Def B." },
    { tag_id: "honorable", kind: "conduct", label: "Honorable", polarity: "positive", description: "Def A." },
    { tag_id: "miner", kind: "playstyle", label: "Miner", polarity: null, description: null },
  ] });
  for (const chip of conductEl.children.concat(playstyleEl.children)) {
    if (chip.attrs["data-selected"] === "true") chip.fire("click");
  }
  const nine = [];
  for (let i = 0; i < 9; i += 1) {
    nine.push({ tag_id: "cap_tag_" + i, kind: "conduct", label: "Cap " + i, polarity: "negative", description: i === 0 ? "Def C." : null });
  }
  catalogHandler({ available: true, reason: "", tags: nine });
  assert.strictEqual(conductEl.children.length, 9);
  for (let i = 0; i < 8; i += 1) conductEl.children[i].fire("click");
  for (let i = 0; i < 8; i += 1) {
    assert.strictEqual(conductEl.children[i].attrs["data-selected"], "true", "the first 8 tags select");
  }
  assert.strictEqual(conductEl.children[8].fire("click"), undefined);
  assert.notStrictEqual(conductEl.children[8].attrs["data-selected"], "true", "the 9th tag is refused");
  // Toggling one selected tag off frees a slot for the refused one.
  conductEl.children[0].fire("click");
  conductEl.children[8].fire("click");
  assert.strictEqual(conductEl.children[8].attrs["data-selected"], "true", "a freed slot lets the next tag select");
  console.log("report.js: definition panel: ok");
}

// --- report.html: the panel and the approved note ---------------------------
{
  const html = fs.readFileSync(path.join(root, "src", "renderer", "report.html"), "utf8");
  assert.ok(/id="rep-conduct-definitions"/.test(html), "the definition panel element exists");
  assert.ok(/id="rep-conduct-note"/.test(html), "the conduct note exists");
  // The note is approved wording: in-game conduct only, real-world
  // threats/abuse go to RSI or the relevant platform. Synthetic-safe.
  const note = html.match(/id="rep-conduct-note"[^>]*>([^<]+)</);
  assert.ok(note, "the conduct note has plain text");
  assert.ok(/in-game conduct only/i.test(note[1]), "the note says the tags are in-game conduct only");
  assert.ok(/RSI/i.test(note[1]), "the note points real-world threats at RSI");
  console.log("report.html: conduct note: ok");
}

// --- profile-viewer.js: definitions through the shape functions ------------
{
  const mod = require(path.join(root, "src", "shared", "profile-viewer.js"));
  const repView = {
    score: 40, scoreLabel: "Low", confidence: "high", quorumMet: true,
    conduct: [
      { tag_id: "no_mercy", label: "No Mercy", count: 2 },
      { tag_id: "unknown_tag", label: "Unknown", count: 1 },
    ],
    playstyle: [{ tag_id: "miner", label: "Miner", count: 5 }],
    summary: "",
  };

  // Without a defs map the conduct list is unchanged and there are no defs.
  const plainCitizen = mod.shapeCitizenProfile({
    handle: "SynthPilotA",
    record: { profile: { handle: "SynthPilotA" } },
    repView,
  });
  assert.deepStrictEqual(plainCitizen.reputation.conduct, ["No Mercy", "Unknown"]);
  assert.deepStrictEqual(plainCitizen.reputation.conductDefs, []);

  // With defs (entry description wins, else the caller's map). Only tags
  // with a non-empty definition get one; the label list is unchanged.
  const withDefs = mod.shapeCitizenProfile({
    handle: "SynthPilotA",
    record: { profile: { handle: "SynthPilotA" } },
    repView,
    conductDefs: { no_mercy: "Local copy.", unknown_tag: "" },
  });
  assert.deepStrictEqual(withDefs.reputation.conduct, ["No Mercy", "Unknown"], "the label list is unchanged");
  assert.deepStrictEqual(withDefs.reputation.conductDefs, [{ tag_id: "no_mercy", label: "No Mercy", description: "Local copy." }], "only defined tags get a definition");

  // shapeOrgProfile passes conductDefs through the same way.
  const org = mod.shapeOrgProfile({ sid: "SYNTHORG", record: { profile: {} }, repView, conductDefs: { no_mercy: "Local copy." } });
  assert.deepStrictEqual(org.reputation.conductDefs, [{ tag_id: "no_mercy", label: "No Mercy", description: "Local copy." }]);
  console.log("profile-viewer.js: conduct definitions: ok");
}

console.log("# done test_hud73_conduct_definitions.js");