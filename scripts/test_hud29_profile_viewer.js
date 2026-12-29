// SPDX-License-Identifier: GPL-3.0-only
/*
 * Issue #29 regression tests: clickable overlay widgets in interact mode
 * and the browsable in-overlay SENTRY profile viewer.
 *
 * Pure-module coverage (no Electron):
 * - src/shared/profile-viewer.js: profileOpenRequest validation (play mode
 *   never opens), normalizeKind/normalizeId, orgMembers input shapes,
 *   createProfileHistory back/forward.
 * - src/main/profile-loader.js: load() states (ready / looking /
 *   not_found / error), no-intel-when-signed-out, deps never throw.
 * - src/preload/profile-preload.js: the narrow bridge (load/close/show).
 * - src/renderer/overlay.js: the click-vs-drag classification helpers and
 *   the interact-mode-only openProfile routing (source-level + vm slice of
 *   the pure helpers).
 *
 * Synthetic fixtures only. Star Citizen telemetry stays local.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

// Run section 3 first (it is async), then the sync sections, then done.
section3ProfileLoader()
  .then(() => {
    section1RequestValidation();
    section2Normalize();
    section4Preload();
    section5Overlay();
    section6Wiring();
    console.log("# done test_hud29_profile_viewer.js");
  })
  .catch((e) => { console.error(e); process.exit(1); });

function section1RequestValidation() {
  const viewer = require(path.join(root, "src", "shared", "profile-viewer.js"));
  // Play mode never opens the profile window (click-through stays).
  const blocked = viewer.profileOpenRequest({ kind: "citizen", id: "TestPlayer" }, "play");
  assert.strictEqual(blocked.ok, false);
  assert.ok(String(blocked.reason || "").length > 0, "the refusal must carry a reason");
  // Interact mode accepts a citizen.
  const okC = viewer.profileOpenRequest({ kind: "citizen", id: "TestPlayer" }, "interact");
  assert.strictEqual(okC.ok, true);
  assert.strictEqual(okC.kind, "citizen");
  assert.strictEqual(okC.id, "TestPlayer");
  // An org is accepted too.
  const okO = viewer.profileOpenRequest({ kind: "org", id: "abc-123" }, "interact");
  assert.strictEqual(okO.ok, true);
  assert.strictEqual(okO.kind, "org");
  // Junk is refused: missing id, junk kind, non-object, missing mode.
  assert.strictEqual(viewer.profileOpenRequest({ kind: "citizen" }, "interact").ok, false);
  assert.strictEqual(viewer.profileOpenRequest({ kind: "widget", id: "x" }, "interact").ok, false);
  assert.strictEqual(viewer.profileOpenRequest(null, "interact").ok, false);
  assert.strictEqual(viewer.profileOpenRequest({ kind: "citizen", id: "TestPlayer" }, null).ok, false);
  console.log("profile-viewer.js: profileOpenRequest validation: ok");
}

function section2Normalize() {
  const viewer = require(path.join(root, "src", "shared", "profile-viewer.js"));
  assert.strictEqual(viewer.normalizeKind("CITIZEN"), "citizen");
  assert.strictEqual(viewer.normalizeKind("Org"), "org");
  assert.ok(!viewer.normalizeKind("junk"), "normalizeKind(junk) is falsy");
  assert.strictEqual(viewer.normalizeId("  TestPlayer  "), "TestPlayer");
  assert.strictEqual(viewer.normalizeId(""), "");
  assert.ok(!viewer.normalizeId(null), "normalizeId(null) is falsy");

  // The click handles: tag repHandle > handle > display; row handle > name.
  assert.strictEqual(viewer.tagProfileHandle({ repHandle: "Rep1", handle: "H1", display: "D1" }), "Rep1");
  assert.strictEqual(viewer.tagProfileHandle({ handle: "H2" }), "H2");
  assert.strictEqual(viewer.tagProfileHandle({ display: "D3" }), "D3");
  assert.ok(!viewer.tagProfileHandle(null));
  assert.strictEqual(viewer.rowProfileHandle({ handle: "Rh" }), "Rh");
  assert.strictEqual(viewer.rowProfileHandle({ name: "Rn" }), "Rn");

  // allMemberships: visible org memberships only, deduped by sid.
  const mems = viewer.allMemberships({
    memberships: [
      { organization_sid: "sid-a", citizen_handle: "A" },
      { organization_sid: "sid-a", citizen_handle: "A2" }, // duplicate sid
      { organization_sid: "sid-b" },
      { organization_sid: "[HIDDEN]" }, // hidden sids are dropped
      null, "junk", 42,
    ],
  });
  assert.strictEqual(mems.length, 2, "visible memberships are deduped and junk is dropped");

  // createProfileHistory: push, back, forward, cap.
  const h = viewer.createProfileHistory(3);
  h.push({ kind: "citizen", id: "One" });
  h.push({ kind: "citizen", id: "Two" });
  h.push({ kind: "org", id: "Three" });
  h.push({ kind: "org", id: "Four" }); // cap 3: the oldest entry drops
  assert.strictEqual(h.current().id, "Four");
  assert.strictEqual(h.canBack(), true);
  assert.strictEqual(h.back().id, "Three");
  assert.strictEqual(h.back().id, "Two");
  assert.strictEqual(h.canBack(), false, "no further back");
  assert.strictEqual(h.canForward(), true);
  assert.strictEqual(h.forward().id, "Three");
  // Re-opening the current entry does not duplicate it.
  h.push({ kind: "org", id: "three" });
  assert.strictEqual(h.entries().length, 3);
  console.log("profile-viewer.js: normalize, handles, memberships, history: ok");
}

// --- 3. main/profile-loader.js: load states (async, awaited in main) -------
async function section3ProfileLoader() {
  const mod = require(path.join(root, "src", "main", "profile-loader.js"));
  const loader = mod.createProfileLoader({
    citizen: { lookup: async (handle) => ({ state: "ready", record: { profile: { name: handle } } }) },
    org: { lookup: async () => ({ state: "not_found" }) },
    reputation: { publicView: async () => ({ view: { score: 12 } }) },
    intel: { target: async () => ({ state: "ok", intel: { note: "private" } }) },
    avatars: { get: async () => "data:image/png;base64,AA==" },
    credential: () => "cred-token",
  });

  const ready = await loader.load("citizen", "TestPlayer");
  assert.strictEqual(ready.state, "ready");
  assert.strictEqual(ready.kind, "citizen");
  assert.strictEqual(ready.id, "TestPlayer");
  assert.ok(ready.profile, "a ready answer carries the shaped profile");

  // Issue #76: the loader passes the new conduct tags' definitions
  // through to the profile (the view answer carries no description, so
  // the local copies answer); the renderer draws them as plain text.
  const tagLoader = mod.createProfileLoader({
    citizen: { lookup: async (handle) => ({ state: "ready", record: { profile: { handle } } }) },
    reputation: { publicView: async () => ({ view: {
      score: 38,
      conduct: [
        { tag_id: "poor_teamwork", label: "Poor teamwork", count: 1 },
        { tag_id: "unreliable", label: "Unreliable", count: 1 },
        { tag_id: "bad_sport", label: "Bad sport", count: 1 },
      ],
      playstyle: [],
    } }) },
    credential: () => "",
  });
  const tagged = await tagLoader.load("citizen", "TestPlayer");
  assert.strictEqual(tagged.state, "ready");
  const defs = tagged.profile.reputation.conductDefs;
  assert.deepStrictEqual(defs.map((d) => d.tag_id), ["poor_teamwork", "unreliable", "bad_sport"], "the three new tags carry their definitions through the loader");
  for (const d of defs) {
    assert.ok(typeof d.description === "string" && d.description.length > 0, `${d.tag_id} carries a definition`);
  }
  // A view answer carrying its own description wins over the local copy.
  const viewLoader = mod.createProfileLoader({
    citizen: { lookup: async (handle) => ({ state: "ready", record: { profile: { handle } } }) },
    reputation: { publicView: async () => ({ view: {
      score: 38,
      conduct: [{ tag_id: "poor_teamwork", label: "Poor teamwork", count: 1, description: "View copy." }],
      playstyle: [],
    } }) },
    credential: () => "",
  });
  const viewTagged = await viewLoader.load("citizen", "TestPlayer");
  assert.strictEqual(viewTagged.profile.reputation.conductDefs[0].description, "View copy.", "the view answer's description wins");

  const nf = await loader.load("org", "abc");
  assert.strictEqual(nf.state, "not_found");

  // A throwing client never rejects load(): it degrades to looking/error.
  const boom = mod.createProfileLoader({
    citizen: { lookup: async () => { throw new Error("network down"); } },
  });
  const err = await boom.load("citizen", "X");
  assert.ok(err.state === "error" || err.state === "looking", "a throwing client degrades, never rejects");

  // Empty deps: never throws, always answers.
  const empty = mod.createProfileLoader({});
  const res = await empty.load("citizen", "X");
  assert.ok(res && typeof res.state === "string");

  // Signed out: zero intel requests (credential() returns "").
  let intelCalls = 0;
  const signedOut = mod.createProfileLoader({
    citizen: { lookup: async () => ({ state: "ready", record: { profile: { name: "X" } } }) },
    intel: { target: async () => { intelCalls += 1; return { state: "ok", intel: {} }; } },
    credential: () => "",
  });
  await signedOut.load("citizen", "X");
  assert.strictEqual(intelCalls, 0, "a signed-out viewer makes zero intel requests");

  // Missing id is refused by the loader too.
  const bad = await loader.load("citizen", "");
  assert.ok(bad.state === "error" || bad.state === "not_found");
  console.log("main/profile-loader.js: load states and signed-out intel rule: ok");
}

function section4Preload() {
  const preloadSrc = fs.readFileSync(path.join(root, "src", "preload", "profile-preload.js"), "utf8");
  const channels = [];
  let exposed = null;
  const contextBridge = {
    exposeInMainWorld: (key, api) => { exposed = { key, api }; },
  };
  const ipcRenderer = {
    invoke: (channel, ...args) => { channels.push([channel, args]); return Promise.resolve({ ok: true }); },
    on: (channel, cb) => { channels.push([channel, "on"]); return cb; },
  };
  const sandbox = {
    require: (name) => {
      if (name === "electron") return { contextBridge, ipcRenderer };
      throw new Error("unexpected require: " + name);
    },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(preloadSrc, sandbox);
  assert.ok(exposed && exposed.key === "sentryHudProfile", "the bridge exposes sentryHudProfile");
  const keys = Object.keys(exposed.api);
  assert.ok(keys.includes("load"), "the bridge exposes load()");
  assert.ok(keys.includes("close"), "the bridge exposes close()");
  // The narrow bridge never exposes generic ipcRenderer access.
  assert.ok(!preloadSrc.includes("ipcRenderer.invoke(\"profile:open\""), "the profile bridge does not open windows (that is the overlay bridge)");
  console.log("preload/profile-preload.js: narrow bridge: ok");
}

function section5Overlay() {
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");

  // The pure helpers exist at module scope (issue #29).
  assert.ok(overlaySrc.includes("function classifyPointerGesture("), "overlay.js must classify press/release gestures");
  assert.ok(overlaySrc.includes("CLICK_SLOP_PX"), "the click slop threshold must exist");
  assert.ok(overlaySrc.includes("function openProfileForTag("), "overlay.js must open the profile for a tag click");
  assert.ok(overlaySrc.includes("function openProfileForCitizen("), "overlay.js must open the profile for a list-row click");

  // Play mode never opens: the open path checks the mode.
  assert.ok(overlaySrc.includes("mode === \"interact\""), "the profile click routing must check interact mode");
  // The action routes through the bridge to the main process.
  assert.ok(overlaySrc.includes("window.sentryHud.openProfile("), "the click must route through the bridge");
  // List rows and name tags are both wired.
  assert.ok(overlaySrc.includes("openProfileForTag("), "name tags must be clickable");
  assert.ok(overlaySrc.includes("pointerup"), "list rows must handle pointerup");

  // Run the pure classifier helpers in a vm sandbox and check behaviour.
  const start = overlaySrc.indexOf("const CLICK_SLOP_PX");
  const end = overlaySrc.indexOf("function openProfileForCitizen(");
  assert.ok(start > 0 && end > start, "the helper block must be found in overlay.js");
  const block = overlaySrc.slice(start, end);
  const sandbox = { console };
  vm.createContext(sandbox);
  vm.runInContext(block + "\nthis.classifyPointerGesture = classifyPointerGesture;", sandbox);
  const classify = sandbox.classifyPointerGesture;
  // A press/release at the same spot is a click.
  assert.strictEqual(classify({ x: 100, y: 100 }, { x: 100, y: 100 }), "click");
  // A small jitter within the slop is still a click.
  assert.strictEqual(classify({ x: 100, y: 100 }, { x: 104, y: 102 }), "click");
  // A long move is a drag, not a click.
  assert.strictEqual(classify({ x: 100, y: 100 }, { x: 200, y: 150 }), "drag");
  console.log("overlay.js: click-vs-drag classification and routing: ok");
}

function section6Wiring() {
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  assert.ok(mainSrc.includes('auxiliaryWindows.set("profile", profileWindow)'), "the profile window must be an auxiliary window (hidden outside interact mode)");
  assert.ok(mainSrc.includes('ipcMain.handle("profile:open"'), "main.js must handle profile:open");
  assert.ok(mainSrc.includes('ipcMain.handle("profile:load"'), "main.js must handle profile:load");
  assert.ok(mainSrc.includes('ipcMain.handle("profile:close"'), "main.js must handle profile:close");
  // The profile window loads profile.html with the profile preload.
  assert.ok(mainSrc.includes('rendererPath("profile.html")'), "the window must load profile.html");
  assert.ok(mainSrc.includes('"profile-preload.js"'), "the window must load the profile preload");
  // The renderer page is well-formed (script tags are real, not escaped).
  const html = fs.readFileSync(path.join(root, "src", "renderer", "profile.html"), "utf8");
  assert.ok(html.includes("</script>"), "profile.html must close its script tags");
  assert.ok(!html.includes("<\\/script>"), "profile.html must not keep escaped script tags");
  assert.ok(html.includes("profile.js"), "profile.html must load the viewer renderer script");
  const js = fs.readFileSync(path.join(root, "src", "renderer", "profile.js"), "utf8");
  assert.ok(js.includes("createProfileHistory"), "the renderer must use the shared history");
  assert.ok(js.includes("onShow"), "the renderer must subscribe to profile opens via the bridge");
  console.log("profile window wiring: ok");
}
