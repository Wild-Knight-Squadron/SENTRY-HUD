// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#69: "First seen" / "Last seen" fields for the overlay
 * filter lists + retained player data when a name falls off.
 * Synthetic fixtures only (SynthPilotA/B/C/D).
 * Covers:
 * - field-catalog: player.firstSeen / player.lastSeen are local-only
 *   (source "local:..."), never SENTRY-API keys; keysNeeded() ignores them.
 * - observed-players book: falling off only hides the player; the 200-entry
 *   cap moves the overflow into a retained store instead of deleting it;
 *   a returning player matches the retained record (including when the
 *   display name differs from the handle - issue #67 compatible keying);
 *   Clear still clears retained records.
 * - main.js seam: mergedRowsForList() carries the sighting times (observed
 *   times win for a saved contact + observed row); contactListsPayload()
 *   shapeRow() puts player.firstSeen / player.lastSeen on row.fields for
 *   flat AND grouped rows and for compact-row selections.
 * - SENTRY-HUD-Source#75: contactListsPayload(nowMs) takes an optional clock
 *   anchor (same seam shape as mergedRowsForList(list, nowMs)) so the
 *   fall-off check never ages a fixture epoch out against the real clock;
 *   block 8b pins the seam (source gate + anchored/unanchored behavior).
 * - list-table: the fields are offered by columnChoices(); cellText()
 *   renders readable local times (time of day today, date + time earlier),
 *   never "Invalid Date"/"0"/raw epoch; sortRows() sorts sighting keys by
 *   the underlying timestamp.
 * - main.js timer seam: the 15 s fall-off refresh calls sweepInactive().
 * - overlay.js: compact rows draw "First seen"/"Last seen" from the row's
 *   fields map when the fields are selected; the table cell path passes
 *   { now: Date.now() } to cellText().
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const catalog = require(path.join(root, "src", "shared", "field-catalog.js"));
const listTable = require(path.join(root, "src", "shared", "list-table.js"));
const cl = require(path.join(root, "src", "main", "contact-lists.js"));
const hydration = require(path.join(root, "src", "main", "field-hydration.js"));
const observedPlayers = require(path.join(root, "src", "main", "observed-players.js"));
const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");

const DAY_MS = 24 * 60 * 60 * 1000;
// A stable fake epoch so the formatting assertions are deterministic.
const T0 = Date.UTC(2026, 11, 29, 12, 0, 0);

// --- 1. catalog: the two fields exist, local-only, labels correct --------
{
  const first = catalog.entryForKey("player.firstSeen");
  const last = catalog.entryForKey("player.lastSeen");
  assert.ok(first && last, "player.firstSeen / player.lastSeen must be in the catalog");
  assert.strictEqual(first.label, "First seen");
  assert.strictEqual(last.label, "Last seen");
  assert.strictEqual(first.group, "player");
  assert.strictEqual(last.group, "player");
  assert.strictEqual(first.auth, false);
  assert.strictEqual(last.auth, false);
  assert.strictEqual(first.type, "date");
  assert.strictEqual(last.type, "date");
  assert.ok(String(first.source).indexOf("local:") === 0, "firstSeen source must be local:");
  assert.ok(String(last.source).indexOf("local:") === 0, "lastSeen source must be local:");
  // The SENTRY-API metadata keys are NOT reused or renamed (issue #69).
  assert.ok(catalog.entryForKey("player.firstAdded"), "player.firstAdded still exists");
  assert.ok(catalog.entryForKey("player.lastFetched"), "player.lastFetched still exists");
  console.log("catalog: firstSeen/lastSeen are local-only date fields: ok");
}

// --- 2. keysNeeded(): selecting them fetches nothing extra ---------------
{
  const only = hydration.keysNeeded(["player.firstSeen", "player.lastSeen"]);
  assert.deepStrictEqual(only, {
    player: false, reputation: false, orgDetails: false, orgRep: false,
    intel: false, avatars: false,
  }, "selecting only the sighting fields must not request any extra fetch");
  // A non-local key still triggers its normal need (the gate works).
  const withBio = hydration.keysNeeded(["player.firstSeen", "player.bio"]);
  assert.strictEqual(withBio.player, true, "player.bio still counts as an extra fetch");
  console.log("hydration: keysNeeded ignores local sighting fields: ok");
}

// --- 3. list-table: choices, formatting, sorting -------------------------
{
  const keys = listTable.columnChoices().map((c) => c.key);
  assert.ok(keys.indexOf("player.firstSeen") !== -1, "First seen is offered by the column picker");
  assert.ok(keys.indexOf("player.lastSeen") !== -1, "Last seen is offered by the column picker");

  // Time of day only for today; date + time for an earlier day.
  const today = listTable.formatSightTime(T0, T0);
  assert.ok(today.length > 0 && !today.includes("Invalid") && !today.includes("undefined"),
    "today renders a readable local time");
  const earlier = listTable.formatSightTime(T0 - 3 * DAY_MS, T0);
  assert.ok(earlier.length > today.length,
    "an earlier day adds the date to the time");
  assert.ok(!earlier.includes("Invalid") && !earlier.includes("undefined"),
    "an earlier day never renders Invalid/undefined");
  // Junk / non-positive renders as the empty placeholder, never junk text.
  assert.strictEqual(listTable.formatSightTime(0, T0), "");
  assert.strictEqual(listTable.formatSightTime(null, T0), "");
  assert.strictEqual(listTable.formatSightTime(undefined, T0), "");
  assert.strictEqual(listTable.formatSightTime(NaN, T0), "");
  assert.strictEqual(listTable.formatSightTime("junk", T0), "");

  // cellText reads the epoch off row.fields and formats it.
  const row = { id: "obs:synthpilota", name: "SynthPilotA",
    fields: { "player.firstSeen": T0 - DAY_MS, "player.lastSeen": T0 } };
  const f = listTable.cellText(row, "player.firstSeen", { now: T0 });
  const l = listTable.cellText(row, "player.lastSeen", { now: T0 });
  assert.ok(f.length > 0 && l.length > 0, "cellText renders both sighting columns");
  assert.ok(!f.includes("Invalid") && !l.includes("Invalid"), "never Invalid Date");
  assert.notStrictEqual(f, String(T0 - DAY_MS), "never a raw epoch number");
  assert.notStrictEqual(l, String(T0), "never a raw epoch number");
  // A never-observed row shows the empty placeholder.
  const plain = { id: "c:synthpilotb", name: "SynthPilotB" };
  assert.strictEqual(listTable.cellText(plain, "player.firstSeen", { now: T0 }), "");
  assert.strictEqual(listTable.cellText(plain, "player.lastSeen", { now: T0 }), "");

  // Sorting by a sighting key uses the underlying timestamp, not the text.
  // (Text order of the formatted strings would be a different order, so
  // this discriminates timestamp sorting from text sorting.)
  const rows = [
    { name: "SynthPilotA", fields: { "player.lastSeen": T0 } },
    { name: "SynthPilotB", fields: { "player.lastSeen": T0 - 2 * DAY_MS } },
    { name: "SynthPilotC", fields: { "player.lastSeen": T0 - DAY_MS } },
  ];
  const asc = listTable.sortRows(rows, "player.lastSeen", "asc", { now: T0 });
  assert.deepStrictEqual(asc.map((r) => r.name), ["SynthPilotB", "SynthPilotC", "SynthPilotA"],
    "asc sorts oldest-first by timestamp");
  const desc = listTable.sortRows(rows, "player.lastSeen", "desc", { now: T0 });
  assert.deepStrictEqual(desc.map((r) => r.name), ["SynthPilotA", "SynthPilotC", "SynthPilotB"],
    "desc sorts newest-first by timestamp");
  console.log("list-table: choices + readable formatting + timestamp sort: ok");
}

// --- 4. observed book: fall-off hides, cap retains, return matches -------
{
  const book = observedPlayers.createObservedPlayersBook({ maxEntries: 3, retainedMaxEntries: 5 });

  // A fresh sighting sets firstSeenAt = lastSeenAt, seenCount 1.
  book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA", state: "ready" }], T0);
  let rows = book.allRows();
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].firstSeenAt, T0);
  assert.strictEqual(rows[0].lastSeenAt, T0);
  assert.strictEqual(rows[0].seenCount, 1);

  // A later sighting updates lastSeenAt/seenCount, keeps firstSeenAt.
  book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA", state: "ready" }], T0 + 60000);
  rows = book.allRows();
  assert.strictEqual(rows[0].firstSeenAt, T0, "firstSeenAt is unchanged by a later sighting");
  assert.strictEqual(rows[0].lastSeenAt, T0 + 60000);
  assert.strictEqual(rows[0].seenCount, 2);

  // Enrichment writes org/rep/fields onto the entry.
  book.updateEnrichment("SynthPilotA", {
    org: "WKS", rep: 80, repAvailable: true,
    fields: { "player.title": "Commander" },
  }, "ready");
  rows = book.allRows();
  assert.strictEqual(rows[0].org, "WKS");
  assert.strictEqual(rows[0].rep, 80);
  assert.deepStrictEqual(rows[0].fields, { "player.title": "Commander" });

  // Fill past the active cap (3) with 4 more players. The overflow MUST be
  // retained, not deleted (issue #69 B.3). SynthPilotB/C/D are the newest;
  // A is the first to overflow into the retained store.
  book.recordObserved([{ id: "t2", handle: "SynthPilotB", display: "SynthPilotB" }], T0 + 120000);
  book.recordObserved([{ id: "t3", handle: "SynthPilotC", display: "SynthPilotC" }], T0 + 180000);
  book.recordObserved([{ id: "t4", handle: "SynthPilotD", display: "SynthPilotD" }], T0 + 240000);
  book.recordObserved([{ id: "t4b", handle: "SynthPilotE", display: "SynthPilotE" }], T0 + 260000);
  rows = book.allRows();
  assert.strictEqual(rows.length, 3, "the active book respects its cap");
  const retained = book.retainedRows();
  assert.ok(retained.length >= 1, "the overflow is retained, not deleted");
  // SynthPilotA has the oldest lastSeenAt, so it is the first to be retained.
  const aRetained = retained.find((r) => r.handle === "SynthPilotA");
  assert.ok(aRetained, "SynthPilotA fell into the retained store");
  assert.strictEqual(aRetained.firstSeenAt, T0, "the retained record keeps its original firstSeenAt");
  assert.strictEqual(aRetained.org, "WKS", "the retained record keeps its org");
  assert.deepStrictEqual(aRetained.fields, { "player.title": "Commander" },
    "the retained record keeps its hydrated fields");

  // A returning player matches the retained record and comes back whole.
  book.recordObserved([{ id: "t5", handle: "SynthPilotA", display: "SynthPilotA" }], T0 + 300000);
  rows = book.allRows();
  const aBack = rows.find((r) => r.handle === "SynthPilotA");
  assert.ok(aBack, "SynthPilotA is back in the active book");
  assert.strictEqual(aBack.firstSeenAt, T0, "the original firstSeenAt survives the fall-off");
  assert.strictEqual(aBack.lastSeenAt, T0 + 300000, "lastSeenAt is the new sighting");
  assert.strictEqual(aBack.org, "WKS", "the retained org comes back");
  assert.deepStrictEqual(aBack.fields, { "player.title": "Commander" },
    "the retained fields come back");
  assert.ok(book.retainedRows().every((r) => r.handle !== "SynthPilotA"),
    "the retained copy is pulled back, not duplicated");

  // Display name differs from the handle: the record is keyed by the stable
  // handle, so a returning player with the same handle still matches (issue
  // #67 compatible). SynthPilotB fell off with display "SynthPilotB"; a later
  // sighting under a DIFFERENT display name but the same handle must still
  // land on the same record.
  const bKey = book.retainedRows().concat(book.allRows()).find((r) => r.handle === "SynthPilotB");
  assert.ok(bKey, "SynthPilotB has a record somewhere");
  const bFirst = bKey.firstSeenAt;
  book.recordObserved([{ id: "t6", handle: "SynthPilotB", display: "DifferentName" }], T0 + 360000);
  const all = book.allRows().concat(book.retainedRows());
  const bRecords = all.filter((r) => r.handle === "SynthPilotB");
  assert.strictEqual(bRecords.length, 1,
    "a display name that differs from the handle does not create a duplicate");
  assert.strictEqual(bRecords[0].firstSeenAt, bFirst,
    "the retained record is matched by handle, keeping its firstSeenAt");

  // Clear clears everything, retained included (issue #69 B.4).
  assert.strictEqual(book.clear(), true, "clear reports that something was cleared");
  assert.strictEqual(book.allRows().length, 0, "Clear empties the active book");
  assert.strictEqual(book.retainedRows().length, 0, "Clear empties the retained store too");
  console.log("observed book: hide-not-delete, cap retains, return matches, clear: ok");
}

// --- 5. sweepInactive moves aged-out entries to the retained store -------
{
  const book = observedPlayers.createObservedPlayersBook({ maxEntries: 100, retainedMaxEntries: 100 });
  const now = T0 + 10 * DAY_MS; // a real epoch so withinFallOff expires rows
  book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA" }], now);
  book.recordObserved([{ id: "t2", handle: "SynthPilotB", display: "SynthPilotB" }], now);
  const listsBook = { lists: [{ id: "l1", name: "L1", fallOffMinutes: 10 }], defaultFallOffMinutes: 10 };

  // Within the window: nothing is swept.
  assert.strictEqual(book.sweepInactive(listsBook, now + 5 * 60 * 1000), false,
    "a fresh entry is not swept");
  assert.strictEqual(book.retainedRows().length, 0);

  // Past every list's window: swept into the retained store, not deleted.
  assert.strictEqual(book.sweepInactive(listsBook, now + 30 * 60 * 1000), true,
    "an aged-out entry is swept");
  assert.strictEqual(book.allRows().length, 0, "swept entries leave the active book");
  const retained = book.retainedRows();
  assert.strictEqual(retained.length, 2, "both aged-out entries are retained");
  assert.ok(retained.every((r) => r.firstSeenAt === now),
    "the retained records keep their firstSeenAt");

  // A returning player comes back with the full record.
  book.recordObserved([{ id: "t3", handle: "SynthPilotA", display: "SynthPilotA" }], now + 60 * 60 * 1000);
  const back = book.allRows().find((r) => r.handle === "SynthPilotA");
  assert.ok(back, "the returned player is back in the active book");
  assert.strictEqual(back.firstSeenAt, now, "the original firstSeenAt survives the sweep");
  console.log("sweepInactive: aged-out entries are retained, not deleted: ok");
}

// --- 6. main.js seam: mergedRowsForList carries the sighting times ------
{
  const start = mainSrc.indexOf("function mergedRowsForList(list, nowMs) {");
  assert.ok(start > 0, "mergedRowsForList must be found in main.js");
  // End at the closing brace of the function (the line before the next
  // top-level declaration), so the slice is a complete, parseable function.
  const endMarker = mainSrc.indexOf("// v0.1.6 (issue #27/#28): last hydrated catalog map per player handle", start);
  assert.ok(endMarker > start, "the mergedRowsForList block end must be found");
  const block = mainSrc.slice(start, endMarker);

  // A real observed book drives the block's module-scope `observedBook`.
  const book = observedPlayers.createObservedPlayersBook();
  book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA" }], T0);
  book.recordObserved([{ id: "t2", handle: "SynthPilotB", display: "SynthPilotB" }], T0 + 60000);
  book.updateEnrichment("SynthPilotA", { org: "WKS", rep: 80, repAvailable: true,
    fields: { "player.title": "Commander" } }, "ready");
  // A saved contact that is ALSO an observed row: the observed times win.
  const savedContact = { id: "c:synthpilota", handle: "SynthPilotA", org: "", rep: null,
    conduct: [], playstyle: [], repAvailable: false, fields: null,
    firstSeenAt: 0, lastSeenAt: 0 };
  const sandbox = {
    contactRows: [savedContact],
    observedBook: book,
    listsBook: { defaultFallOffMinutes: 10 },
    fieldsForRow: (r) => (r && r.fields) || null,
    Date,
    console,
  };
  vm.createContext(sandbox);
  // The real withStanceField helper lives just after mergedRowsForList (#70).
  const wsStart = mainSrc.indexOf("function withStanceField(row, fields) {");
  assert.ok(wsStart > 0, "withStanceField must be found in main.js");
  const wsEnd = mainSrc.indexOf("function contactListsPayload(nowMs) {", wsStart);
  assert.ok(wsEnd > wsStart, "withStanceField end must be found");
  vm.runInContext(mainSrc.slice(wsStart, wsEnd) + "\nthis.withStanceField = withStanceField;", sandbox);
  // The sliced block's free variables (contactRows, observedBook, listsBook,
  // fieldsForRow) resolve to the context globals, which are the sandbox's
  // own properties. No separate seeding script is needed.
  vm.runInContext(block, sandbox);
  vm.runInContext("this.mergedRowsForList = mergedRowsForList;", sandbox);
  const merged = sandbox.mergedRowsForList({ fallOffMinutes: 10 }, T0 + 120000);

  const a = merged.find((r) => String(r.handle).toLowerCase() === "synthpilota");
  const b = merged.find((r) => String(r.handle).toLowerCase() === "synthpilotb");
  assert.ok(a, "the observed row is in the merged pool");
  assert.strictEqual(a.firstSeenAt, T0, "the observed firstSeenAt rides along");
  assert.strictEqual(a.lastSeenAt, T0, "the observed lastSeenAt rides along");
  assert.ok(b, "SynthPilotB is in the merged pool");
  assert.strictEqual(b.firstSeenAt, T0 + 60000);
  assert.strictEqual(b.lastSeenAt, T0 + 60000);
  // A saved contact that is ALSO observed uses the observed sighting times
  // (issue #69 A.4), not its own zeros. The saved contact keeps its own id
  // (it is the same player); only the timestamps come from the observation.
  assert.strictEqual(a.id, "c:synthpilota", "the saved contact keeps its id");
  assert.strictEqual(a.firstSeenAt, T0, "the observed firstSeenAt wins over the contact zeros");
  assert.strictEqual(a.lastSeenAt, T0, "the observed lastSeenAt wins over the contact zeros");
  // A saved contact with no sighting times keeps 0 (placeholder downstream).
  const contactOnly = { id: "c:synthpilotc", handle: "SynthPilotC", org: "", rep: null,
    conduct: [], playstyle: [], repAvailable: false, fields: null };
  vm.runInContext("contactRows = " + JSON.stringify([contactOnly]) + ";", sandbox);
  const merged2 = sandbox.mergedRowsForList({ fallOffMinutes: 10 }, T0 + 120000);
  const c = merged2.find((r) => String(r.handle).toLowerCase() === "synthpilotc");
  assert.ok(c, "a contact-only row is in the merged pool");
  assert.ok(!("firstSeenAt" in c) || c.firstSeenAt === 0,
    "a never-observed contact carries no sighting time");
  console.log("main.js: mergedRowsForList carries sighting times: ok");
}

// --- 7. main.js seam: contactListsPayload shapeRow puts the times on the
//        row fields map (flat, grouped and compact-row selections) --------
{
  // Slice the whole HUD-8 block so contactListsPayload + mergedRowsForList +
  // their helpers are all present, exactly like the #44 test does.
  const start = mainSrc.indexOf("// --- HUD-8: filtered contact lists (ticket 1419) ---");
  const end = mainSrc.indexOf("function pushContactListsToOverlay()");
  assert.ok(start > 0 && end > start, "the HUD-8 block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const book = observedPlayers.createObservedPlayersBook();
  book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA" }], T0);
  book.updateEnrichment("SynthPilotA", { org: "WKS", rep: 80, repAvailable: true,
    fields: { "player.title": "Commander" } }, "ready");
  book.recordObserved([{ id: "t2", handle: "SynthPilotB", display: "SynthPilotB" }], T0 + 60000);

  const listsBook = cl.normalizeContactLists({
    lists: [
      { id: "table", name: "Table", show: true, tableColumns: ["player.title", "player.firstSeen", "player.lastSeen"],
        filters: cl.group("any"), fields: ["mainOrg"] },
      { id: "grouped", name: "Grouped", show: true, groupBy: "player.firstSeen",
        tableColumns: ["player.title"], filters: cl.group("any"), fields: ["mainOrg"] },
      { id: "compact", name: "Compact", show: true,
        filters: cl.group("any"), fields: ["mainOrg", "player.firstSeen", "player.lastSeen"] },
    ],
    selected: "",
  });

  // SENTRY-HUD-Source#75: anchor the payload clock to the fixture epoch so
  // this check never ages out with the real clock (the 0.1.9-era version of
  // this block seeded T0 and read Date.now(), so the 10-minute fall-off
  // window dropped the observed rows ~10 minutes after the fixture date).
  const fixtureNow = T0 + 120000;
  const sandbox = {
    settingsStore: { loadContacts: () => [] },
    listsBook,
    contactRows: [],
    contactRowsState: "idle",
    LIST_PUSH_CAP: 24,
    listTable,
    observedBook: book,
    hydratedFieldsByHandle: new Map([["synthpilota", { "player.title": "Commander" }]]),
    authAccountPayload: () => ({ signedIn: true }),
    contactLists: cl,
    Date,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.contactListsPayload = contactListsPayload;", sandbox);
  const payload = sandbox.contactListsPayload(fixtureNow);

  const table = payload.lists.find((l) => l.id === "table");
  const grouped = payload.lists.find((l) => l.id === "grouped");
  const compact = payload.lists.find((l) => l.id === "compact");
  assert.ok(table && grouped && compact, "all three lists are in the payload");

  const ta = table.rows.find((r) => r.name === "SynthPilotA");
  assert.ok(ta && ta.fields, "a table row carries row.fields");
  assert.strictEqual(ta.fields["player.firstSeen"], T0, "firstSeen rides on row.fields");
  assert.strictEqual(ta.fields["player.lastSeen"], T0, "lastSeen rides on row.fields");

  const grows = grouped.groups.flatMap((g) => Array.from(g.rows));
  const ga = grows.find((r) => r.name === "SynthPilotA");
  assert.ok(ga, "the grouped list carries SynthPilotA");
  assert.strictEqual(ga.fields["player.firstSeen"], T0, "grouped rows carry firstSeen too");
  assert.strictEqual(ga.fields["player.lastSeen"], T0, "grouped rows carry lastSeen too");

  const ca = compact.rows.find((r) => r.name === "SynthPilotA");
  assert.ok(ca && ca.fields, "a compact-row selection also carries the times");
  assert.strictEqual(ca.fields["player.firstSeen"], T0);
  assert.strictEqual(ca.fields["player.lastSeen"], T0);

  // A never-observed saved contact has no sighting keys on its row.
  const contactOnly2 = { id: "c:synthpilotc", handle: "SynthPilotC", org: "WKS", rep: 10,
    conduct: [], playstyle: [], repAvailable: true, fields: null, firstSeenAt: 0, lastSeenAt: 0 };
  vm.runInContext("contactRows = " + JSON.stringify([contactOnly2]) + ";", sandbox);
  const payload2 = sandbox.contactListsPayload(fixtureNow);
  const t2 = payload2.lists.find((l) => l.id === "table");
  const tc = t2.rows.find((r) => r.name === "SynthPilotC");
  assert.ok(tc, "the contact-only row is present");
  assert.ok(!("player.firstSeen" in (tc.fields || {})), "a never-observed row has no firstSeen key");
  assert.ok(!("player.lastSeen" in (tc.fields || {})), "a never-observed row has no lastSeen key");

  // Regression (issue #69, review finding on 78d411a): a saved contact
  // that carries a NON-ZERO lastSeenAt-like property of its own must still
  // show the placeholder when the name reader never saw that player. The
  // timestamps ride only on rows the observed book produced; the #44
  // "no columns stays lean" fixture depends on this.
  const contactWithProp = { id: "c:synthpilotd", handle: "SynthPilotD", org: "WKS", rep: 10,
    conduct: [], playstyle: [], repAvailable: true, fields: null,
    lastSeenAt: Date.now() };
  vm.runInContext("contactRows = " + JSON.stringify([contactWithProp]) + ";", sandbox);
  const payload3 = sandbox.contactListsPayload(fixtureNow);
  const t3 = payload3.lists.find((l) => l.id === "table");
  const td = t3.rows.find((r) => r.name === "SynthPilotD");
  assert.ok(td, "the contact-only row with its own property is present");
  assert.ok(!("player.lastSeen" in (td.fields || {})),
    "a never-observed saved contact does not fabricate a Last seen value");
  console.log("main.js: shapeRow puts the sighting times on flat/grouped/compact rows: ok");
}

// --- 8. main.js timer seam: the 15 s refresh calls sweepInactive ---------
{
  const marker = mainSrc.indexOf("fallOffRefreshTimer = setInterval(() => {");
  assert.ok(marker > 0, "the fall-off refresh timer must be found");
  const slice = mainSrc.slice(marker, marker + 1400);
  assert.ok(slice.indexOf("sweepInactive") !== -1,
    "the fall-off refresh sweep calls observedBook.sweepInactive()");
  assert.ok(slice.indexOf("15000") !== -1, "the fall-off refresh stays on its 15 s interval");
  console.log("main.js: the fall-off refresh sweeps inactive entries: ok");
}

// --- 8b. SENTRY-HUD-Source#75: contactListsPayload takes a nowMs anchor --
// The 0.1.9-era version of this test seeded the observed book with a fixed
// epoch (T0) but let contactListsPayload() read Date.now(), so ~10 minutes
// after the fixture date the fall-off window dropped the observed rows and
// block 7 failed with "a table row carries row.fields" - under any TZ, the
// failure was wall-clock aging, not a timezone bug. The fix anchors the
// payload clock: contactListsPayload(nowMs). This block pins the seam so it
// cannot regress back to a bare Date.now() read.
{
  // Source gate: the function declares the optional anchor parameter.
  const sig = mainSrc.indexOf("function contactListsPayload(nowMs) {");
  assert.ok(sig > 0, "contactListsPayload must declare the nowMs anchor (issue #75)");
  const head = mainSrc.slice(sig, sig + 700);
  assert.ok(head.indexOf("Date.now()") !== -1,
    "the no-argument production path still reads Date.now()");
  assert.ok(head.indexOf("Number(nowMs)") !== -1,
    "the anchor is validated as a number, not trusted blindly");

  // Behavior: the same fixture book produces the SAME payload shape whether
  // the real clock is far past the fixture epoch or anchored to it. The
  // observed rows survive the fall-off window only with the anchor.
  const start = mainSrc.indexOf("// --- HUD-8: filtered contact lists (ticket 1419) ---");
  const end = mainSrc.indexOf("function pushContactListsToOverlay()");
  assert.ok(start > 0 && end > start, "the HUD-8 block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const fixtureNow = T0 + 120000;
  function buildSandbox() {
    const book = observedPlayers.createObservedPlayersBook();
    book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA" }], T0);
    book.updateEnrichment("SynthPilotA", { org: "WKS", rep: 80, repAvailable: true,
      fields: { "player.title": "Commander" } }, "ready");
    const listsBook2 = cl.normalizeContactLists({
      lists: [
        { id: "table", name: "Table", show: true,
          tableColumns: ["player.title", "player.firstSeen", "player.lastSeen"],
          filters: cl.group("any"), fields: ["mainOrg"] },
      ],
      selected: "",
    });
    const sb = {
      settingsStore: { loadContacts: () => [] },
      listsBook: listsBook2,
      contactRows: [],
      contactRowsState: "idle",
      LIST_PUSH_CAP: 24,
      listTable,
      observedBook: book,
      hydratedFieldsByHandle: new Map([["synthpilota", { "player.title": "Commander" }]]),
      authAccountPayload: () => ({ signedIn: true }),
      contactLists: cl,
      Date,
      console,
    };
    vm.createContext(sb);
    vm.runInContext(block, sb);
    vm.runInContext("this.contactListsPayload = contactListsPayload;", sb);
    return sb;
  }

  // Anchored: the observed row is inside the fall-off window and carries
  // its sighting times.
  const anchored = buildSandbox().contactListsPayload(fixtureNow);
  const aRow = anchored.lists[0].rows.find((r) => r.name === "SynthPilotA");
  assert.ok(aRow && aRow.fields, "the anchored payload keeps the observed row");
  assert.strictEqual(aRow.fields["player.firstSeen"], T0);
  assert.strictEqual(aRow.fields["player.lastSeen"], T0);

  // Unanchored (production path, real clock far past the fixture epoch):
  // the fall-off window drops the row - this is exactly the 0.1.9-era test
  // failure mode, now proven to be clock aging and not a payload bug.
  const bare = buildSandbox().contactListsPayload();
  const bRow = bare.lists[0].rows.find((r) => r.name === "SynthPilotA");
  assert.ok(!bRow, "the unanchored payload ages the fixture row out (Date.now path)");

  // A junk anchor falls back to Date.now() (never NaN-poisons the payload).
  const junk = buildSandbox().contactListsPayload("junk");
  assert.ok(Array.isArray(junk.lists) && junk.lists.length === 1,
    "a junk anchor still produces a valid payload");
  console.log("main.js: contactListsPayload(nowMs) anchor survives the aging failure: ok");
}

// --- 9. overlay.js: compact rows draw First/Last seen; table passes now --
{
  const catalogSrc = fs.readFileSync(path.join(root, "src", "shared", "field-catalog.js"), "utf8");
  const ltSrc = fs.readFileSync(path.join(root, "src", "shared", "list-table.js"), "utf8");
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

  const first = listTable.formatSightTime(T0, Date.now());
  const last = listTable.formatSightTime(T0 + 60000, Date.now());
  assert.ok(first && last, "sighting fixtures format as readable times");
  for (const mode of ["play", "interact"]) {
    const check = (fields, rowFields, expected) => {
      const row = { name: "SynthPilotA", handle: "SynthPilotA", org: "WKS", fields: rowFields };
      const r = render(mode, { overlayLayout: "per-list", lists: [
        { id: "compact", name: "Compact", fields, tableColumns: [], rows: [row], total: 1 },
      ] });
      assert.deepStrictEqual(metaTexts(r.panel), expected ? [expected] : [],
        mode + ": compact rows draw selected sighting times in order: " + fields.join(","));
    };
    const seen = { "player.firstSeen": T0, "player.lastSeen": T0 + 60000 };
    check(["org", "player.firstSeen", "player.lastSeen"], seen,
      "WKS · First seen " + first + " · Last seen " + last);
    check(["player.lastSeen", "org", "player.firstSeen"], seen,
      "Last seen " + last + " · WKS · First seen " + first);
    check(["player.firstSeen"], seen, "First seen " + first);
    check(["player.lastSeen"], seen, "Last seen " + last);
    check(["org"], seen, "WKS");
    check(["player.firstSeen", "player.lastSeen"], {}, "");
  }
  assert.ok(overlaySrc.indexOf("formatSightTime") !== -1,
    "compact rows format through listTable.formatSightTime");
  assert.ok(overlaySrc.indexOf("listTable.cellText(r, c.id, { now: Date.now() })") !== -1,
    "the table cell path passes { now: Date.now() } to cellText");
  console.log("overlay.js: compact First/Last seen + table now anchor: ok");
}

console.log("# done test_hud69_first_last_seen.js");
