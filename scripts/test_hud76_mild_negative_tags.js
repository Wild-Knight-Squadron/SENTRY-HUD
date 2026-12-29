// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #76 regression tests: the three mildest
 * negative conduct tags (Poor teamwork, Unreliable, Bad sport).
 *
 * Synthetic fixtures only. Covers:
 * - the frozen fallback catalog appends the three tags in contract order
 *   (poor_teamwork, unreliable, bad_sport; conduct/negative) after every
 *   earlier tag keeps its id, label, kind, polarity and order;
 * - the local definitions (CONDUCT_DEFINITIONS / definitionFor) carry the
 *   approved draft wording for all three;
 * - normalizeTagIds accepts all three with BOTH the live-catalog id list
 *   and the frozen-catalog default (no knownIds);
 * - a live catalog whose description is missing/empty/non-string falls
 *   back to the local copy; the API copy always wins when usable;
 * - a successfully loaded live catalog WITHOUT the three tags is never
 *   augmented (they are not added to the live answer);
 * - every client fallback path (network failure, flag-off 404, other
 *   error) delivers the frozen catalog WITH the three definitions;
 * - the 30-minute cache keeps the definitions on a cached live catalog;
 * - submitting the three tags posts the exact tag ids;
 * - the report window shows the three definitions before selection
 *   (vm slice) and the profile view carries them (shapeCitizenProfile /
 *   shapeOrgProfile).
 *
 * No test pins the total tag count or requires an earlier tag to stay
 * last (the catalog may grow). Scoring weights are internal and never
 * appear in the client.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const API_BASE = "https://sentry.wildknightsquadron.com";
const TOKEN = "session_token_synthpilota_fixture_0001";
const _pending = [];

const NEW_TAGS = ["poor_teamwork", "unreliable", "bad_sport"];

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

// A live-catalog answer that DOES carry the three new tags (the
// cutover shape, descriptions included).
const LIVE_BODY_WITH_NEW = {
  schema: "sentry.reputation.public.v1",
  tags: [
    { tag_id: "pvp", kind: "playstyle", label: "PvP-focused", polarity: null },
    { tag_id: "honorable", kind: "conduct", label: "Honorable", polarity: "positive", description: "Live honorable copy." },
    { tag_id: "scammer", kind: "conduct", label: "Scammer", polarity: "negative", description: "Live scammer copy." },
    { tag_id: "poor_teamwork", kind: "conduct", label: "Poor teamwork", polarity: "negative", description: "Live poor teamwork copy." },
    { tag_id: "unreliable", kind: "conduct", label: "Unreliable", polarity: "negative", description: "Live unreliable copy." },
    { tag_id: "bad_sport", kind: "conduct", label: "Bad sport", polarity: "negative", description: "Live bad sport copy." },
  ],
};

// A live-catalog answer WITHOUT the three new tags (scoring off / older
// API): the client must never add them to a successfully loaded answer.
const LIVE_BODY_WITHOUT_NEW = {
  schema: "sentry.reputation.public.v1",
  tags: [
    { tag_id: "pvp", kind: "playstyle", label: "PvP-focused", polarity: null },
    { tag_id: "honorable", kind: "conduct", label: "Honorable", polarity: "positive", description: "Live honorable copy." },
  ],
};

// --- reputation-reports.js: catalog entries, order, definitions ------------
{
  const mod = require(path.join(root, "src", "main", "reputation-reports.js"));

  // The three tags are in the frozen catalog, conduct/negative, in the
  // contract order, each after the tag that preceded it in the catalog.
  const ids = mod.FALLBACK_CATALOG.map((t) => t.tag_id);
  assert.strictEqual(new Set(ids).size, ids.length, "catalog ids are unique");
  for (const id of NEW_TAGS) {
    const t = mod.FALLBACK_CATALOG.find((x) => x.tag_id === id);
    assert.ok(t, `${id} must be in the frozen catalog`);
    assert.strictEqual(t.kind, "conduct", `${id} is a conduct tag`);
    assert.strictEqual(t.polarity, "negative", `${id} is negative`);
  }
  // Contract order: poor_teamwork, then unreliable, then bad_sport, and
  // all three come after every pre-existing tag (the earlier tags keep
  // their relative order; only their absolute position may shift).
  assert.ok(ids.indexOf("poor_teamwork") < ids.indexOf("unreliable"), "poor_teamwork precedes unreliable");
  assert.ok(ids.indexOf("unreliable") < ids.indexOf("bad_sport"), "unreliable precedes bad_sport");
  for (const old of ["no_mercy", "miner", "hauler", "new_player_friendly", "scammer", "honorable"]) {
    assert.ok(ids.indexOf(old) < ids.indexOf("poor_teamwork"), `${old} stays before the #76 batch`);
  }
  // Labels per the approved wording table.
  assert.strictEqual(mod.FALLBACK_CATALOG.find((t) => t.tag_id === "poor_teamwork").label, "Poor teamwork");
  assert.strictEqual(mod.FALLBACK_CATALOG.find((t) => t.tag_id === "unreliable").label, "Unreliable");
  assert.strictEqual(mod.FALLBACK_CATALOG.find((t) => t.tag_id === "bad_sport").label, "Bad sport");

  // The local definitions carry the approved draft wording.
  for (const id of NEW_TAGS) {
    const def = mod.definitionFor(id);
    assert.ok(typeof def === "string" && def.trim().length > 0, `${id} needs a local definition`);
    assert.ok(!/https?:\/\//.test(def), "definitions never carry URLs");
    assert.ok(def.length <= mod.DEFINITION_MAX, "definitions stay within the cap");
  }
  assert.ok(mod.CONDUCT_DEFINITIONS.poor_teamwork.startsWith("Reported for repeated unwillingness to cooperate"));
  assert.ok(mod.CONDUCT_DEFINITIONS.unreliable.includes("crashes or server problems"));
  assert.ok(mod.CONDUCT_DEFINITIONS.bad_sport.includes("ordinary PvP"));
  // No scoring weight leaks into the client: the definitions are plain
  // user-facing wording only.
  for (const id of NEW_TAGS) {
    assert.ok(!/\b\d{2,}\b\s*points?\b/i.test(mod.CONDUCT_DEFINITIONS[id]), "no point values in definitions");
  }

  // parseCatalog: the live API description always wins for the three;
  // missing/empty/non-string falls back to the local copy.
  const parsed = mod.parseCatalog(LIVE_BODY_WITH_NEW);
  const p = new Map(parsed.map((t) => [t.tag_id, t]));
  assert.strictEqual(p.get("poor_teamwork").description, "Live poor teamwork copy.");
  assert.strictEqual(p.get("unreliable").description, "Live unreliable copy.");
  assert.strictEqual(p.get("bad_sport").description, "Live bad sport copy.");
  const parsedNoDesc = mod.parseCatalog({ tags: LIVE_BODY_WITH_NEW.tags.map((t) => (
    NEW_TAGS.includes(t.tag_id) ? { tag_id: t.tag_id, kind: t.kind, label: t.label, polarity: t.polarity } : t
  )) });
  const q = new Map(parsedNoDesc.map((t) => [t.tag_id, t]));
  assert.strictEqual(q.get("poor_teamwork").description, mod.definitionFor("poor_teamwork"));
  assert.strictEqual(q.get("unreliable").description, mod.definitionFor("unreliable"));
  assert.strictEqual(q.get("bad_sport").description, mod.definitionFor("bad_sport"));
  const parsedJunkDesc = mod.parseCatalog({ tags: LIVE_BODY_WITH_NEW.tags.map((t) => (
    t.tag_id === "unreliable" ? { ...t, description: 42 } : t.tag_id === "bad_sport" ? { ...t, description: "   " } : t
  )) });
  const j = new Map(parsedJunkDesc.map((t) => [t.tag_id, t]));
  assert.strictEqual(j.get("unreliable").description, mod.definitionFor("unreliable"));
  assert.strictEqual(j.get("bad_sport").description, mod.definitionFor("bad_sport"));

  // A successfully loaded live catalog WITHOUT the three tags is never
  // augmented: the answer stays exactly what the API offered.
  const without = mod.parseCatalog(LIVE_BODY_WITHOUT_NEW);
  const withoutIds = without.map((t) => t.tag_id);
  for (const id of NEW_TAGS) {
    assert.strictEqual(withoutIds.includes(id), false, `${id} is never added to a loaded live catalog`);
  }

  // The fallback copy carries the definitions on every conduct tag.
  const fb = mod.fallbackCatalog();
  const fbm = new Map(fb.map((t) => [t.tag_id, t]));
  for (const id of NEW_TAGS) {
    assert.strictEqual(fbm.get(id).description, mod.definitionFor(id), `the fallback copy of ${id} carries its definition`);
  }
  assert.strictEqual(fbm.get("pvp").description, null, "playstyle never carries a definition");

  // normalizeTagIds accepts all three with the live-catalog id list AND
  // with the frozen-catalog default (no knownIds).
  const liveIds = parsed.map((t) => t.tag_id);
  assert.deepStrictEqual(mod.normalizeTagIds(NEW_TAGS, liveIds), { ok: true, tagIds: NEW_TAGS, error: "" });
  assert.deepStrictEqual(mod.normalizeTagIds(NEW_TAGS), { ok: true, tagIds: NEW_TAGS, error: "" });
  // The 8-tag cap still holds with the three included.
  const mixed = ["pvp", "honorable", "scammer", "poor_teamwork", "unreliable", "bad_sport", "no_mercy", "miner", "hauler"];
  assert.strictEqual(mod.normalizeTagIds(mixed, liveIds).ok, false, "the 8-tag cap holds with the new tags");
  // Eight known ids (including the three) pass; the fallback catalog
  // carries all of them.
  const eight = ["pvp", "honorable", "scammer", "poor_teamwork", "unreliable", "bad_sport", "no_mercy", "miner"];
  const eightRes = mod.normalizeTagIds(eight);
  assert.strictEqual(eightRes.ok, true, "eight tags including the three is fine");
  assert.deepStrictEqual(eightRes.tagIds, eight);
  console.log("reputation-reports.js: catalog + definitions: ok");
}

// --- reputation-reports.js: client fallback paths, cache, submit ------------
{
  const mod = require(path.join(root, "src", "main", "reputation-reports.js"));

  // Network failure (fetch rejects): the fallback catalog carries the
  // three definitions.
  {
    const client = mod.createReputationReports({ base: API_BASE, fetch: () => Promise.reject(new Error("network down")), sleep: () => Promise.resolve() });
    const res = client.catalog().then((r) => {
      assert.strictEqual(r.source, "fallback");
      const m = new Map(r.tags.map((t) => [t.tag_id, t]));
      for (const id of NEW_TAGS) {
        assert.ok(m.get(id), `${id} appears on the network-failure fallback`);
        assert.strictEqual(m.get(id).description, mod.definitionFor(id));
      }
      console.log("client: network-failure fallback carries the definitions: ok");
    });
    _pending.push(res);
  }

  // Flag-off 404: the fallback catalog carries the three definitions.
  {
    const fetch = mockFetch([{ status: 404, body: { detail: "Not Found" } }]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.catalog().then((r) => {
      assert.strictEqual(r.source, "fallback");
      const m = new Map(r.tags.map((t) => [t.tag_id, t]));
      for (const id of NEW_TAGS) {
        assert.ok(m.get(id), `${id} appears on the flag-off fallback`);
        assert.strictEqual(m.get(id).description, mod.definitionFor(id));
      }
      console.log("client: flag-off fallback carries the definitions: ok");
    });
    _pending.push(res);
  }

  // A non-ok answer (500): still the fallback catalog with definitions.
  {
    const fetch = mockFetch([{ status: 500, body: {} }]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.catalog().then((r) => {
      assert.strictEqual(r.source, "fallback");
      const m = new Map(r.tags.map((t) => [t.tag_id, t]));
      for (const id of NEW_TAGS) {
        assert.strictEqual(m.get(id).description, mod.definitionFor(id));
      }
      console.log("client: error fallback carries the definitions: ok");
    });
    _pending.push(res);
  }

  // The live catalog's descriptions ride the 30-minute cache: a second
  // catalog() answer within the TTL is served from the cache with the
  // live copies (no second request). The two calls are chained so the
  // second one starts after the first has cached its answer.
  {
    const fetch = mockFetch([
      { status: 200, body: LIVE_BODY_WITH_NEW },
      { status: 200, body: LIVE_BODY_WITH_NEW },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.catalog().then(() => client.catalog()).then((r) => {
      assert.strictEqual(fetch.calls.filter((c) => c.url.includes("/tags/catalog")).length, 1, "the cached catalog answers without a second request");
      const m = new Map(r.tags.map((t) => [t.tag_id, t]));
      assert.strictEqual(m.get("poor_teamwork").description, "Live poor teamwork copy.");
      assert.strictEqual(m.get("bad_sport").description, "Live bad sport copy.");
      console.log("client: the cached catalog keeps the live definitions: ok");
    });
    _pending.push(res);
  }

  // Submit: the three exact tag ids post through the entry route with a
  // live catalog that carries them.
  {
    const fetch = mockFetch([
      { status: 200, body: LIVE_BODY_WITH_NEW },
      { status: 200, body: { entry_id: "e-76", visibility: "public", anonymous: false, score: null, tag_ids: NEW_TAGS, updated_at: "2026-12-29T00:00:00+00:00" } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.submit({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", score: null, tagIds: NEW_TAGS, anonymous: false }).then((r) => {
      assert.strictEqual(r.ok, true, "the three new tags submit successfully");
      const post = fetch.calls[fetch.calls.length - 1];
      assert.strictEqual(post.init.method, "POST");
      const body = JSON.parse(post.init.body);
      assert.deepStrictEqual(body.tag_ids, NEW_TAGS, "the exact tag ids are submitted");
      assert.strictEqual(body.score, null, "tags-only submit carries no score");
      console.log("client: submit with the new tags (live catalog): ok");
    });
    _pending.push(res);
  }

  // Submit with a live catalog WITHOUT the three tags: refused locally
  // (the ids are not in the loaded answer; they are never injected).
  {
    const fetch = mockFetch([{ status: 200, body: LIVE_BODY_WITHOUT_NEW }]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const res = client.submit({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", score: null, tagIds: NEW_TAGS, anonymous: false }).then((r) => {
      assert.strictEqual(r.ok, false);
      assert.strictEqual(r.state, "invalid", "a live catalog without the tags refuses them");
      assert.strictEqual(fetch.calls.filter((c) => c.init.method === "POST").length, 0, "no entry is posted");
      console.log("client: live catalog without the new tags refuses them: ok");
    });
    _pending.push(res);
  }

  // Submit on the fallback path (flag off): the client is unavailable,
  // the submit reports it - the definitions still ride the catalog copy
  // shown in the window.
  {
    const fetch = mockFetch([
      { status: 404, body: { detail: "Not Found" } },
      { status: 404, body: { detail: "Not Found" } },
    ]);
    const client = mod.createReputationReports({ fetch, base: API_BASE, sleep: () => Promise.resolve() });
    const cat = client.catalog();
    const res = cat.then(() => client.submit({ token: TOKEN, targetType: "citizen", targetId: "SynthPilotA", score: null, tagIds: NEW_TAGS, anonymous: false })).then((r) => {
      assert.strictEqual(r.state, "unavailable", "flag off disables the report actions");
      console.log("client: flag-off submit stays unavailable: ok");
    });
    _pending.push(res);
  }
}

// --- report.js: the three definitions show before selection (vm slice) -----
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
  const conductEl = el("rep-conduct-tags");
  const conductDefsEl = el("rep-conduct-definitions");
  const playstyleEl = el("rep-playstyle-tags");
  const els = {
    "rep-target": el("rep-target"),
    "rep-unavailable": el("rep-unavailable"),
    "rep-signin-prompt": el("rep-signin-prompt"),
    "rep-score": el("rep-score"),
    "rep-score-error": el("rep-score-error"),
    "rep-conduct-tags": conductEl,
    "rep-conduct-definitions": conductDefsEl,
    "rep-conduct-note": el("rep-conduct-note"),
    "rep-playstyle-tags": playstyleEl,
    "rep-anonymous": el("rep-anonymous"),
    "rep-result": el("rep-result"),
    "rep-submit": el("rep-submit"),
    "rep-cancel": el("rep-cancel"),
  };
  // The stub's textContent setter does not clear children like a real
  // DOM; shrink the child list when a chip list is replaced.
  function resetContainer(node) {
    Object.defineProperty(node, "textContent", {
      configurable: true,
      get() { return this._text || ""; },
      set(v) {
        this._text = v;
        if (!v) {
          for (const child of node.children) child.listeners = {};
          node.children.length = 0;
        }
      },
    });
  }
  resetContainer(conductEl);
  resetContainer(playstyleEl);
  let catalogHandler = null;
  let accountHandler = null;
  let submits = [];
  const sandbox = {
    window: {
      sentryHudReport: {
        onCatalog: (cb) => { catalogHandler = cb; },
        onAccount: (cb) => { accountHandler = cb; },
        onResult: () => {},
        submit: (form) => { submits.push(form); return Promise.resolve({ ok: true, message: "Report submitted." }); },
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

  // A signed-in NAVCOM account so the submit click posts.
  accountHandler({ method: "navcom-id", signedIn: true, handle: "SynthPilotA" });

  // The fallback-shaped catalog (frozen catalog + definitions) reaches
  // the form: the three chips exist, keyboard-focusable, and their
  // definitions show on hover/focus WITHOUT selecting the tag.
  const mod = require(path.join(root, "src", "main", "reputation-reports.js"));
  catalogHandler({ available: true, reason: "", tags: mod.fallbackCatalog() });
  const chips = new Map();
  for (const chip of conductEl.children) chips.set(chip.getAttribute("data-tag-id"), chip);
  for (const id of NEW_TAGS) {
    const chip = chips.get(id);
    assert.ok(chip, `${id} has a conduct chip in the report form`);
    assert.strictEqual(chip.getAttribute("tabindex"), "0", `${id} is keyboard-focusable (it has a definition)`);
  }
  const pt = chips.get("poor_teamwork");
  pt.fire("pointerenter");
  assert.strictEqual(conductDefsEl.textContent, "Poor teamwork: " + mod.definitionFor("poor_teamwork"));
  assert.strictEqual(conductDefsEl.hidden, false);
  assert.notStrictEqual(pt.attrs["data-selected"], "true", "reading a definition never selects the tag");
  pt.fire("focus");
  assert.strictEqual(conductDefsEl.textContent, "Poor teamwork: " + mod.definitionFor("poor_teamwork"));
  chips.get("unreliable").fire("pointerenter");
  assert.strictEqual(conductDefsEl.textContent, "Unreliable: " + mod.definitionFor("unreliable"));
  chips.get("bad_sport").fire("pointerenter");
  assert.strictEqual(conductDefsEl.textContent, "Bad sport: " + mod.definitionFor("bad_sport"));

  // Clicking selects and submits the exact ids.
  pt.fire("click");
  chips.get("unreliable").fire("click");
  chips.get("bad_sport").fire("click");
  assert.strictEqual(pt.attrs["data-selected"], "true");
  els["rep-submit"].fire("click");
  assert.strictEqual(submits.length, 1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(submits[0].tagIds)), NEW_TAGS, "the exact tag ids submit");
  console.log("report.js: the three definitions before selection: ok");
}

// --- profile view: the definitions ride the shape functions -----------------
{
  const mod = require(path.join(root, "src", "shared", "profile-viewer.js"));
  const repReports = require(path.join(root, "src", "main", "reputation-reports.js"));
  const repView = {
    score: 38, scoreLabel: "Low", confidence: "high", quorumMet: true,
    conduct: NEW_TAGS.map((id) => ({ tag_id: id, label: repReports.FALLBACK_CATALOG.find((t) => t.tag_id === id).label, count: 1 })),
    playstyle: [],
    summary: "",
  };

  // definitionsForEntries: the local copies answer for the three.
  const defs = repReports.definitionsForEntries(repView.conduct);
  for (const id of NEW_TAGS) {
    assert.strictEqual(defs[id], repReports.definitionFor(id), `${id} gets its local definition`);
  }

  // The citizen and org profiles carry the three definitions as plain
  // text lines, and the label list is unchanged.
  const citizen = mod.shapeCitizenProfile({ handle: "SynthPilotA", record: { profile: { handle: "SynthPilotA" } }, repView, conductDefs: defs });
  assert.deepStrictEqual(citizen.reputation.conduct, ["Poor teamwork", "Unreliable", "Bad sport"], "the label list is unchanged");
  assert.strictEqual(citizen.reputation.conductDefs.length, 3);
  assert.deepStrictEqual(citizen.reputation.conductDefs.map((d) => d.tag_id), NEW_TAGS);
  for (const d of citizen.reputation.conductDefs) {
    assert.strictEqual(d.description, repReports.definitionFor(d.tag_id));
  }
  const org = mod.shapeOrgProfile({ sid: "SYNTHORG", record: { profile: {} }, repView, conductDefs: defs });
  assert.strictEqual(org.reputation.conductDefs.length, 3);

  // A view answer carrying its own description wins over the local copy.
  const viewDefs = repReports.definitionsForEntries([
    { tag_id: "poor_teamwork", label: "Poor teamwork", description: "View copy." },
    { tag_id: "unreliable", label: "Unreliable", description: "  " },
  ]);
  assert.strictEqual(viewDefs.poor_teamwork, "View copy.");
  assert.strictEqual(viewDefs.unreliable, repReports.definitionFor("unreliable"));
  console.log("profile-viewer.js: the three definitions through the shape functions: ok");
}

Promise.all(_pending).then(() => {
  console.log("# done " + path.basename(__filename));
}, (err) => {
  console.error(err);
  process.exit(1);
});