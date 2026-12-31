// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#67 regression test: the overlay filter-list widget and
 * the Observed Players list must show a player's org / reputation / field
 * values when the player's DISPLAY NAME differs from the citizen HANDLE.
 *
 * Root cause on main: enrichTagsForOverlay() records the observed row
 * under tag.display (which becomes the profile display name once the
 * lookup is ready), but writes the enrichment and hydrated fields under
 * tag.repHandle (the stable handle). When the two differ, the writes miss
 * the row and it keeps org "" and fields null.
 *
 * Fix under test:
 *  - observed-players.js: recordObserved() prefers tag.repHandle (the
 *    confirmed stable handle) as the row key; new rekey() folds a row
 *    recorded under the display name (lookup still pending) into the
 *    handle key so no duplicate row is created.
 *  - main.js: enrichTagsForOverlay() rekeys before recordObserved(), and
 *    pushes the overlay filter-list payload (pushContactListsToOverlay)
 *    after enrichment instead of only refreshing the control window.
 *
 * Synthetic fixtures only (handle SCTEST67 / display "Cool Player" / org
 * SID TESTORG). The real observed-players book, the real contact-lists
 * rowFromCitizen and the real citizen-fields module are used; the
 * enrichTagsForOverlay function is sliced out of src/main/main.js and run
 * in a vm sandbox with stubbed clients (same pattern as
 * test_hud_contact_lists_ipc.js). Star Citizen telemetry stays local.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const { createObservedPlayersBook } = require(path.join(root, "src", "main", "observed-players.js"));
const contactLists = require(path.join(root, "src", "main", "contact-lists.js"));
const citizenFields = require(path.join(root, "src", "renderer", "citizen-fields.js"));

const HANDLE = "SCTEST67";
const DISPLAY = "Cool Player";
const ORG_SID = "TESTORG";
const FIELDS_MAP = { "mainOrg.sid": ORG_SID, "player.handle": HANDLE };

// ---------------------------------------------------------------- section 1
// The book keys an entry by the confirmed stable handle (tag.repHandle),
// and the enrichment / fields writes keyed by that handle land on it.
{
  const book = createObservedPlayersBook({ maxEntries: 200 });
  book.recordObserved([{ id: "t1", display: DISPLAY, repHandle: HANDLE, state: "ready" }], 1000);
  let rows = book.allRows();
  assert.strictEqual(rows.length, 1, "ready tag records one observed row");
  assert.strictEqual(rows[0].handle, HANDLE, "row is keyed by the citizen handle, not the display name");

  const wrote = book.updateEnrichment(HANDLE, {
    handle: HANDLE, org: ORG_SID, rep: 90, repAvailable: true,
    conduct: ["helpful"], playstyle: ["combat"],
  }, "ready");
  assert.strictEqual(wrote, true, "enrichment keyed by the handle finds the row");
  rows = book.allRows();
  assert.strictEqual(rows[0].org, ORG_SID, "row carries the org");
  assert.strictEqual(rows[0].rep, 90, "row carries the reputation");

  const wroteFields = book.updateEnrichment(HANDLE, { fields: { ...FIELDS_MAP } });
  assert.strictEqual(wroteFields, true, "hydrated-fields write keyed by the handle finds the row");
  rows = book.allRows();
  assert.deepStrictEqual(rows[0].fields, FIELDS_MAP, "row carries the hydrated fields map");
}

// ---------------------------------------------------------------- section 2
// rekey(): a row recorded under the display name while the lookup was
// pending is folded into the handle key (no duplicate), collision-safe.
{
  const book = createObservedPlayersBook({ maxEntries: 200 });
  book.recordObserved([{ id: "t1", display: DISPLAY, state: "looking" }], 1000);
  assert.strictEqual(book.allRows()[0].handle, DISPLAY, "pending-lookup row is keyed by the detected name");
  assert.strictEqual(book.rekey(DISPLAY, HANDLE, HANDLE), true, "rekey moves the stranded row");
  book.recordObserved([{ id: "t1", display: DISPLAY, repHandle: HANDLE, state: "ready" }], 2000);
  const rows = book.allRows();
  assert.strictEqual(rows.length, 1, "confirmed sighting updates the same row, no duplicate");
  assert.strictEqual(rows[0].handle, HANDLE, "row handle is the canonical handle");
  assert.strictEqual(rows[0].firstSeenAt, 1000, "original first-seen time survives the rekey");
  assert.strictEqual(rows[0].seenCount, 2, "seen count accumulates across the rekey");
  assert.strictEqual(book.updateEnrichment(HANDLE, { org: ORG_SID }, "ready"), true, "enrichment lands after the rekey");
  assert.strictEqual(book.allRows()[0].org, ORG_SID, "org survives the rekey");

  // collision: the handle key is already taken -> keep both rows.
  const book2 = createObservedPlayersBook({ maxEntries: 200 });
  book2.recordObserved([{ id: "a", display: "Other", repHandle: "SCOTHER", state: "ready" }], 1000);
  book2.recordObserved([{ id: "b", display: DISPLAY, state: "looking" }], 1000);
  assert.strictEqual(book2.rekey(DISPLAY, "SCOTHER", "SCOTHER"), false, "rekey is a no-op on collision");
  assert.strictEqual(book2.allRows().length, 2, "both rows are kept on collision");

  // no-ops.
  assert.strictEqual(book2.rekey("", "SCX", "SCX"), false, "rekey with an empty source is a no-op");
  assert.strictEqual(book2.rekey("SCX", "SCX", "SCX"), false, "rekey with equal keys is a no-op");
  assert.strictEqual(book2.rekey("SCMISSING", "SCX", "SCX"), false, "rekey of a missing key is a no-op");
}

// ---------------------------------------------------------------- section 3
// The real enrichTagsForOverlay() from main.js, sliced into a vm sandbox
// with the real book + real rowFromCitizen + fake lookup clients.
const mainSrc = read("src/main/main.js");

function sliceEnrichTagsForOverlay() {
  const start = mainSrc.indexOf("async function enrichTagsForOverlay(");
  const end = mainSrc.indexOf("\n// Collect every selected/needed catalog key", start);
  assert.ok(start > 0 && end > start, "enrichTagsForOverlay region must be found in main.js");
  return mainSrc.slice(start, end).trim() + "\n";
}

function makeSandbox({ record, lookupScript }) {
  const book = createObservedPlayersBook({ maxEntries: 200 });
  const hydratedFieldsByHandle = new Map();
  const lookups = [];
  let overlayPushes = 0;
  const controlPushes = { n: 0 };
  const fakeClient = {
    async lookup(q) {
      lookups.push(String(q));
      if (lookupScript.length === 0) return { state: "not_found", record: null };
      const step = lookupScript.shift();
      if (step === "looking") return { state: "looking", record: null };
      return { state: "ready", record };
    },
  };
  const sandbox = {
    widgetSettings: {
      enabled: true,
      fields: ["org"],
      showNameTagFieldLabels: false,
      useCustomNameTagTemplate: false,
    },
    citizenLookupClient: () => fakeClient,
    citizenFieldsDisplayName: (rec, fallback) => {
      const name = citizenFields.displayName(rec, fallback);
      return name || fallback;
    },
    citizenInfoLines: (rec, fields, repView, fieldsMap, showFieldLabels) =>
      citizenFields.infoLines({
        record: rec,
        fields: Array.isArray(fields) ? fields : [],
        repView: repView || null,
        fieldsMap: fieldsMap && typeof fieldsMap === "object" ? fieldsMap : null,
        showFieldLabels: showFieldLabels === true,
      }),
    observedBook: book,
    listsBook: { lists: [], defaultFallOffMinutes: 10, selected: "", overlayLayout: "per-list" },
    listsNeedReputation: () => false,
    customTemplateRepNeeded: () => false,
    reputationReportsClient: () => ({
      publicViewsBatch: async () => ({ views: {} }),
      publicView: async () => null,
    }),
    contactLists,
    // Mirrors the real hydrateOverlayTags() write: one hydrated map per
    // ready tag, keyed by the tag's confirmed handle.
    hydrateOverlayTags: async (tags) => {
      for (const tag of Array.isArray(tags) ? tags : []) {
        if (tag && tag.state === "ready" && tag.repHandle) {
          const hk = String(tag.repHandle).trim().toLowerCase();
          if (hk) hydratedFieldsByHandle.set(hk, { ...FIELDS_MAP });
        }
      }
    },
    hydratedFieldsByHandle,
    hydrateListRows: async () => {},
    pushObservedPlayersToControl: () => { controlPushes.n += 1; },
    pushContactListsToOverlay: () => { overlayPushes += 1; },
  };
  vm.createContext(sandbox);
  vm.runInContext(sliceEnrichTagsForOverlay(), sandbox);
  return { sandbox, book, lookups, overlayPushes: () => overlayPushes, controlPushes };
}

const citizenRecord = () => ({
  profile: { handle: HANDLE, display_name: DISPLAY },
  memberships: [{ is_main: true, sid: ORG_SID }],
});

// --- 3a: display name differs from the handle (the bug) ---------------
(async () => {
  const { sandbox, book, lookups, overlayPushes } = makeSandbox({
    record: citizenRecord(),
    lookupScript: ["ready"],
  });
  const out = await sandbox.enrichTagsForOverlay([{ id: "t1", display: DISPLAY, x: 0.4, y: 0.3 }]);

  assert.strictEqual(out[0].display, DISPLAY, "name tag still shows the display name");
  assert.strictEqual(out[0].repHandle, HANDLE, "tag carries the confirmed handle");
  assert.ok(lookups.length >= 1, "the lookup client was used");

  const rows = book.allRows();
  assert.strictEqual(rows.length, 1, "exactly one observed row for the player");
  assert.strictEqual(rows[0].handle, HANDLE, "observed row keyed by the citizen handle (not the display name)");
  assert.strictEqual(rows[0].org, ORG_SID, "observed row carries the org (was blank on main)");
  assert.deepStrictEqual(rows[0].fields, FIELDS_MAP, "observed row carries the hydrated fields (was null on main)");
  assert.ok(overlayPushes() >= 1, "overlay filter-list payload is pushed after enrichment (was only the control window on main)");

  // The overlay widget rows come from mergedRowsForList() -> the pool row
  // must carry the same org (it is merged by the row handle key).
  const poolSlice = mainSrc.indexOf("function mergedRowsForList(list, nowMs)");
  assert.ok(poolSlice > 0, "mergedRowsForList must exist in main.js");
  const poolEnd = mainSrc.indexOf("function contactListsPayload(nowMs)", poolSlice);
  assert.ok(poolEnd > poolSlice, "mergedRowsForList region must be found in main.js");
  const poolSandbox = {
    contactRows: [],
    listsBook: sandbox.listsBook,
    observedBook: book,
    Date,
    String, Number, Array, Map, Set, Boolean,
  };
  vm.createContext(poolSandbox);
  vm.runInContext(mainSrc.slice(poolSlice, poolEnd).trim(), poolSandbox);
  const pool = poolSandbox.mergedRowsForList({ fallOffMinutes: 10 }, Date.now());
  assert.strictEqual(pool.length, 1, "the overlay list pool has the observed player");
  assert.strictEqual(pool[0].handle, HANDLE, "pool row keyed by the handle (merges with saved contact rows)");
  assert.strictEqual(pool[0].org, ORG_SID, "overlay list pool row carries the org (was blank on main)");

  // --- 3b: control - display name equals the handle -------------------
  const same = {
    profile: { handle: "SAMEGUY", display_name: "SAMEGUY" },
    memberships: [{ is_main: true, sid: "CTRLORG" }],
  };
  const s2 = makeSandbox({ record: same, lookupScript: ["ready"] });
  const out2 = await s2.sandbox.enrichTagsForOverlay([{ id: "t2", display: "SAMEGUY", x: 0.4, y: 0.3 }]);
  assert.strictEqual(out2[0].repHandle, "SAMEGUY", "control: handle equals display name");
  const rows2 = s2.book.allRows();
  assert.strictEqual(rows2.length, 1, "control: one observed row");
  assert.strictEqual(rows2[0].handle, "SAMEGUY", "control: row keyed by the handle");
  assert.strictEqual(rows2[0].org, "CTRLORG", "control: row carries the org");

  // --- 3c: lookup pending first, confirmed on the next round ----------
  const s3 = makeSandbox({ record: citizenRecord(), lookupScript: ["looking", "ready"] });
  const o1 = await s3.sandbox.enrichTagsForOverlay([{ id: "t3", display: DISPLAY, x: 0.4, y: 0.3 }]);
  assert.strictEqual(o1[0].state, "looking", "first round: lookup still pending");
  assert.strictEqual(s3.book.allRows().length, 1, "first round: one row under the detected name");
  const o2 = await s3.sandbox.enrichTagsForOverlay([{ id: "t3", display: DISPLAY, x: 0.4, y: 0.3 }]);
  assert.strictEqual(o2[0].state, "ready", "second round: lookup ready");
  const rows3 = s3.book.allRows();
  assert.strictEqual(rows3.length, 1, "confirmed round: still exactly one row (no duplicate)");
  assert.strictEqual(rows3[0].handle, HANDLE, "confirmed round: row folded into the handle key");
  assert.strictEqual(rows3[0].org, ORG_SID, "confirmed round: row carries the org");
  assert.deepStrictEqual(rows3[0].fields, FIELDS_MAP, "confirmed round: row carries the hydrated fields");

  // --- 3d: the control-window readout is still refreshed ---------------
  // pushContactListsToOverlay() in main.js refreshes the control window's
  // Observed Players readout before the overlay push, so the call added in
  // 3a covers both surfaces.
  const pushStart = mainSrc.indexOf("function pushContactListsToOverlay()");
  const pushEnd = mainSrc.indexOf("// Rebuild the rows and push", pushStart);
  assert.ok(pushStart > 0 && pushEnd > pushStart, "pushContactListsToOverlay must exist in main.js");
  const pushBody = mainSrc.slice(pushStart, pushEnd);
  assert.ok(pushBody.indexOf("hud:contact-lists") !== -1, "pushContactListsToOverlay sends the overlay channel");
  assert.ok(pushBody.indexOf("pushObservedPlayersToControl();") !== -1, "pushContactListsToOverlay also refreshes the control window");

  // --- 3e: the enrichment tail uses the overlay push -------------------
  const tail = mainSrc.slice(mainSrc.indexOf("async function enrichTagsForOverlay("), mainSrc.indexOf("function selectedFieldKeys()"));
  assert.ok(tail.indexOf("pushContactListsToOverlay();") !== -1, "enrichment pushes the overlay filter-list payload");
  assert.ok(tail.slice(tail.indexOf("await hydrateListRows();")).indexOf("pushObservedPlayersToControl();") === -1,
    "enrichment no longer pushes only the control window");

  console.log("# done test_hud67_handle_keying.js");
})().catch((e) => {
  console.error("test_hud67 FAIL:", e && e.message);
  if (e && e.stack) console.error(e.stack);
  process.exit(1);
});
