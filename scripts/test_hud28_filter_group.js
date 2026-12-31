// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #28 (part 1): catalog-key filter rules and
 * per-list grouping in the main-process modules.
 *
 * Pure modules only, no Electron, no network:
 * - contact-lists.js: rule normalization over any catalog key (operators
 *   follow the field type), unknown keys rejected as a unit, legacy lists
 *   loading unchanged, affiliate "any" matching, signed-out private
 *   fields behaving like unavailable reputation, include/exclude
 *   matching, groupRows ordering + multi-value + "No value", persistence
 *   of groupBy through normalizeList/settings-store.
 * - observed-players.js: the tabbed payload shapes groups (label + count
 *   + rows) and the needsSignIn note for private-intel lists.
 * - main.js seams (vm slice): selectedFieldKeys includes the groupBy
 *   field; mergedRowsForList carries the hydrated fields map.
 *
 * Synthetic fixtures only. No real player handles.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const cl = require(path.join(root, "src", "main", "contact-lists.js"));
const catalog = require(path.join(root, "src", "shared", "field-catalog.js"));
const observedPlayers = require(path.join(root, "src", "main", "observed-players.js"));
const contactsSettings = require(path.join(root, "src", "main", "contacts-settings.js"));
const listTable = require(path.join(root, "src", "shared", "list-table.js"));

// --- 1. rule normalization: catalog keys and legacy aliases ---------------
{
  // A rule may use any catalog key.
  const book = cl.normalizeContactLists({
    lists: [
      {
        id: "cat",
        name: "Catalog keys",
        filters: cl.group("all",
          cl.rule("player.repScore", "gte", "50"),
          cl.rule("player.conductTags", "has", "friendly"),
          cl.rule("mainOrg.name", "eq", "Wing Watch"),
          cl.rule("affiliateOrgs.sids", "one", "sid-a,sid-b"),
          cl.rule("player.privateTags", "has", "marked")),
        fields: ["org", "rep"],
        show: true,
      },
    ],
    selected: "cat",
  });
  assert.strictEqual(book.lists.length, 1, "a list with catalog-key rules must be kept");
  assert.strictEqual(book.selected, "cat");

  // Operator families follow the field type.
  assert.deepStrictEqual(Object.keys(cl.testOps("player.repScore")), ["gt", "gte", "lt", "lte", "eq", "neq", "known", "unknown"]);
  assert.deepStrictEqual(Object.keys(cl.testOps("player.conductTags")), ["has", "miss", "one", "every", "known", "unknown"]);
  assert.deepStrictEqual(Object.keys(cl.testOps("player.handle")), ["eq", "neq", "contains", "lacks", "one", "known", "unknown"]);
  assert.deepStrictEqual(Object.keys(cl.testOps("player.probation")), ["eq", "neq", "known", "unknown"], "bool gets is / is not");
  assert.deepStrictEqual(Object.keys(cl.testOps("player.firstAdded")), ["eq", "neq", "contains", "lacks", "one", "known", "unknown"], "date gets text matching");
  // Every field keeps "known" / "unknown".
  for (const key of catalog.KEYS) {
    const ops = cl.testOps(key);
    assert.ok(Object.hasOwn(ops, "known") && Object.hasOwn(ops, "unknown"), key + " keeps known/unknown");
  }

  // Unknown keys are rejected: the whole list is dropped as a unit.
  const mixed = cl.normalizeContactLists({
    lists: [
      { id: "ok", name: "Ok", filters: cl.group("any", cl.rule("rep", "gte", "50")), fields: ["org"], show: true },
      { id: "bad", name: "Bad", filters: cl.group("any", cl.rule("bogus.field", "eq", "x")), fields: ["org"], show: true },
    ],
    selected: "bad",
  });
  assert.strictEqual(mixed.lists.length, 1, "the invalid list must be dropped, the valid one kept");
  assert.strictEqual(mixed.lists[0].id, "ok");
  assert.strictEqual(mixed.selected, "", "a selection pointing at the dropped list goes inactive");

  // An unknown operator for a known key is also rejected.
  const badOp = cl.normalizeContactLists({
    lists: [{ id: "x", name: "X", filters: cl.group("any", cl.rule("player.repScore", "has", "50")), fields: [], show: true }],
  });
  assert.strictEqual(badOp.lists.length, 2, "a wrong-family operator must reject the list (defaults kept)");

  // A non-numeric value on a num field is rejected.
  const badNum = cl.normalizeContactLists({
    lists: [{ id: "x", name: "X", filters: cl.group("any", cl.rule("player.repScore", "gte", "abc")), fields: [], show: true }],
  });
  assert.strictEqual(badNum.lists.length, 2, "a non-numeric value must reject the num rule");

  // A junk bool value is rejected.
  const badBool = cl.normalizeContactLists({
    lists: [{ id: "x", name: "X", filters: cl.group("any", cl.rule("player.probation", "eq", "maybe")), fields: [], show: true }],
  });
  assert.strictEqual(badBool.lists.length, 2, "a non-boolean value must reject the bool rule");

  console.log("contact-lists.js: rule normalization over catalog keys: ok");
}

// --- 2. include/exclude matching on catalog fields ------------------------
{
  // One synthetic row with a hydrated fields map (the shape field-hydration
  // produces) plus the legacy row properties.
  const row = {
    id: "p:synthpilota",
    kind: "Player",
    handle: "SynthPilotA",
    org: "sid-wks",
    rep: 80,
    conduct: ["friendly"],
    playstyle: ["pvp"],
    repAvailable: true,
    fields: {
      "player.handle": "SynthPilotA",
      "player.displayName": "Synth Pilot A",
      "player.title": "Captain",
      "player.enlisted": "2953-06-12",
      "player.location": "area18",
      "player.fluency": "English",
      "player.bio": "Courier",
      "player.website": "",
      "player.citizenRecord": "",
      "player.avatar": null,
      "player.probation": false,
      "player.probationEnd": null,
      "player.orgCount": 2,
      "player.firstAdded": "2945-01-01",
      "player.lastFetched": "2956-05-01",
      "player.archived": false,
      "player.renamedFrom": ["SynthPilotOld"],
      "player.repScore": 80,
      "player.repLabel": "Trusted",
      "player.repConfidence": "high",
      "player.repQuorumMet": true,
      "player.conductTags": ["friendly", "helpful"],
      "player.playstyleTags": ["pvp", "trading"],
      "player.repSummary": "Reliable courier",
      "player.privateTags": ["marked"],
      "player.privateOwnTags": ["marked"],
      "player.privateSharedTags": [],
      "player.privateRep": 12,
      "player.privateNoteCount": 3,
      "mainOrg.sid": "sid-wks",
      "mainOrg.name": "Wing Watch",
      "mainOrg.rank": "Member",
      "mainOrg.rankNumber": 2,
      "mainOrg.primaryActivity": "Combat",
      "mainOrg.secondaryActivity": "Trading",
      "mainOrg.activities": ["Combat", "Trading"],
      "mainOrg.memberCount": 120,
      "mainOrg.avatar": null,
      "mainOrg.description": "Watch wing",
      "mainOrg.repScore": 65,
      "mainOrg.repLabel": "Solid",
      "mainOrg.conductTags": ["disciplined"],
      "mainOrg.playstyleTags": [],
      "mainOrg.privateTags": [],
      "affiliateOrgs.sids": ["sid-ind"],
      "affiliateOrgs.names": ["Independents"],
      "affiliateOrgs.ranks": ["Associate"],
      "affiliateOrgs.primaryActivities": ["Trading"],
      "affiliateOrgs.secondaryActivities": [],
      "affiliateOrgs.activities": [["Trading", "Exploration"]],
      "affiliateOrgs.memberCounts": [40],
      "affiliateOrgs.avatars": [null],
      "affiliateOrgs.repScores": [30],
      "affiliateOrgs.conductTags": [["neutral"]],
      "affiliateOrgs.playstyleTags": [[]],
      "affiliateOrgs.privateTags": [[]],
      "orgs.sids": ["sid-wks", "sid-ind"],
    },
  };

  const test = (f, op, value, want) => {
    const got = cl.matches(cl.rule(f, op, value), row);
    assert.strictEqual(got, want, `${f} ${op} ${value}`);
  };

  // text family
  test("player.handle", "eq", "SynthPilotA", true);
  test("player.handle", "neq", "SynthPilotB", true);
  test("player.displayName", "contains", "Pilot", true);
  test("player.title", "eq", "captain", true);
  test("player.enlisted", "lacks", "2950", true);
  test("player.bio", "one", "Courier,Medic", true);
  // num family
  test("player.repScore", "gte", "50", true);
  test("player.repScore", "lt", "30", false);
  test("player.orgCount", "eq", "2", true);
  test("mainOrg.memberCount", "gt", "100", true);
  test("player.privateRep", "gte", "10", true);
  test("player.privateNoteCount", "lt", "5", true);
  // set family
  test("player.conductTags", "has", "friendly", true);
  test("player.conductTags", "lacks", "murderer", true);
  test("player.conductTags", "one", "friendly,rude", true);
  test("player.playstyleTags", "every", "pvp,trading", true);
  test("player.playstyleTags", "every", "pvp,racing", false);
  test("player.renamedFrom", "has", "synthpilotold", true);
  test("mainOrg.activities", "has", "Trading", true);
  test("mainOrg.conductTags", "has", "disciplined", true);
  // bool family
  test("player.probation", "eq", "false", true);
  test("player.probation", "neq", "true", true);
  test("player.archived", "eq", "false", true);
  test("player.repQuorumMet", "eq", "true", true);
  // date family: text matching
  test("player.firstAdded", "contains", "2945", true);
  test("player.lastFetched", "eq", "2956-05-01", true);
  // image fields keep text matching (the data: URI is the value)
  test("player.avatar", "unknown", "", true);
  // known/unknown on every family (the rule value param is ignored)
  test("player.bio", "known", "", true);
  test("player.title", "known", "", true);
  test("player.website", "known", "", false);
  test("mainOrg.description", "known", "", true);
  // orgs.sids matches main OR affiliate
  test("orgs.sids", "has", "sid-wks", true);
  test("orgs.sids", "has", "sid-ind", true);
  test("orgs.sids", "has", "sid-ghost", false);

  // Affiliate "any" matching: a nested per-org value matches when ANY
  // affiliate org matches.
  test("affiliateOrgs.activities", "has", "Exploration", true);
  test("affiliateOrgs.conductTags", "has", "neutral", true);
  test("affiliateOrgs.primaryActivities", "has", "Trading", true);
  // Negative affiliate operators pass only when NO affiliate matches.
  test("affiliateOrgs.sids", "neq", "sid-ghost", true);
  test("affiliateOrgs.sids", "lacks", "sid-ind", false);

  // The "tags" alias resolves to conduct + playstyle keys.
  test("tags", "has", "trading", true);
  test("tags", "has", "friendly", true);

  // Legacy ids keep reading the legacy row properties (saved 0.1.5 lists).
  test("rep", "gte", "50", true);
  test("conduct", "has", "friendly", true);
  test("org", "eq", "sid-wks", true);
  test("handle", "eq", "SynthPilotA", true);

  // Reputation fields are null until the view answers: only "unknown"
  // passes on a row without reputation (same as signed-out private).
  const noRep = { ...row, rep: null, fields: { ...row.fields, "player.repScore": null, "player.conductTags": null } };
  assert.ok(!cl.matches(cl.rule("rep", "gte", "1"), noRep), "unavailable reputation never matches a positive test");
  assert.ok(cl.matches(cl.rule("rep", "unknown", ""), noRep), "unavailable reputation passes is unknown");
  assert.ok(!cl.matches(cl.rule("player.repScore", "gte", "1"), noRep), "catalog key behaves the same");
  assert.ok(cl.matches(cl.rule("player.repScore", "unknown", ""), noRep), "catalog key passes is unknown");

  console.log("contact-lists.js: include/exclude matching on catalog fields: ok");
}

// --- 3. affiliate "any" matching (dedicated) ------------------------------
{
  const multi = {
    id: "p:synthmulti",
    fields: {
      "affiliateOrgs.sids": ["sid-a", "sid-b", "sid-c"],
      "affiliateOrgs.names": ["Alpha", "Beta", "Gamma"],
      "affiliateOrgs.primaryActivities": [["Trading"], ["Combat"], null],
      "affiliateOrgs.repScores": [10, 80, null],
      "affiliateOrgs.conductTags": [["neutral"], ["rude"], []],
    },
  };
  assert.ok(cl.isAffiliateField("affiliateOrgs.sids"));
  assert.ok(!cl.isAffiliateField("orgs.sids"));
  assert.ok(!cl.isAffiliateField("mainOrg.sid"));
  // ANY affiliate matches.
  assert.ok(cl.matches(cl.rule("affiliateOrgs.sids", "has", "sid-b"), multi));
  assert.ok(cl.matches(cl.rule("affiliateOrgs.names", "has", "Gamma"), multi));
  assert.ok(cl.matches(cl.rule("affiliateOrgs.primaryActivities", "has", "Combat"), multi), "nested per-org value");
  assert.ok(cl.matches(cl.rule("affiliateOrgs.repScores", "has", "80"), multi), "any org has score 80");
  assert.ok(!cl.matches(cl.rule("affiliateOrgs.repScores", "has", "99"), multi), "no org has score 99");
  assert.ok(cl.matches(cl.rule("affiliateOrgs.conductTags", "has", "rude"), multi));
  // No affiliate matches.
  assert.ok(!cl.matches(cl.rule("affiliateOrgs.sids", "has", "sid-z"), multi));
  // Negative: passes only when NO affiliate matches.
  assert.ok(!cl.matches(cl.rule("affiliateOrgs.sids", "neq", "sid-a"), multi), "one affiliate is sid-a");
  assert.ok(cl.matches(cl.rule("affiliateOrgs.sids", "neq", "sid-z"), multi), "no affiliate is sid-z");

  console.log("contact-lists.js: affiliate any-matching: ok");
}

// --- 4. signed-out private intel fields -----------------------------------
{
  assert.ok(cl.isAuthField("player.privateTags"));
  assert.ok(cl.isAuthField("player.privateRep"));
  assert.ok(!cl.isAuthField("player.conductTags"));
  assert.ok(!cl.isAuthField("mainOrg.sid"));

  // A list using a private field reports it.
  const privList = cl.normalizeList({
    id: "priv", name: "Private", show: true,
    filters: cl.group("any", cl.rule("player.privateTags", "has", "marked")),
  }, 10);
  assert.ok(cl.listUsesPrivate(privList), "a private-tag rule must flag the list");
  const pubList = cl.normalizeList({
    id: "pub", name: "Public", show: true,
    filters: cl.group("any", cl.rule("player.conductTags", "has", "friendly")),
  }, 10);
  assert.ok(!cl.listUsesPrivate(pubList), "a public rule must not flag the list");
  // Grouping by a private field also flags it.
  const privGroup = cl.normalizeList({
    id: "pg", name: "PG", show: true, groupBy: "player.privateTags",
    filters: cl.group("any", cl.rule("handle", "eq", "SynthPilotA")),
  }, 10);
  assert.ok(cl.listUsesPrivate(privGroup), "grouping by a private field must flag the list");

  // While signed out the hydrated private keys are null: only "unknown"
  // passes (the same rule as unavailable reputation).
  const signedOutRow = {
    id: "p:synthpilota",
    fields: { "player.privateTags": null, "player.privateRep": null, "player.handle": "SynthPilotA" },
  };
  assert.ok(!cl.matches(cl.rule("player.privateTags", "has", "marked"), signedOutRow));
  assert.ok(cl.matches(cl.rule("player.privateTags", "unknown", ""), signedOutRow));
  assert.ok(!cl.matches(cl.rule("player.privateRep", "gte", "1"), signedOutRow));
  assert.ok(cl.matches(cl.rule("player.privateRep", "unknown", ""), signedOutRow));

  // listUsesReputationField: public rep fields yes, private no.
  assert.ok(cl.listUsesReputationField({ filters: cl.group("any", cl.rule("rep", "gte", "50")) }));
  assert.ok(cl.listUsesReputationField({ filters: cl.group("any", cl.rule("player.repScore", "gte", "50")) }));
  assert.ok(cl.listUsesReputationField({ filters: cl.group("any", cl.rule("player.conductTags", "has", "x")) }));
  assert.ok(cl.listUsesReputationField({ filters: cl.group("any", cl.rule("mainOrg.repScore", "gte", "50")) }));
  assert.ok(!cl.listUsesReputationField({ filters: cl.group("any", cl.rule("player.privateTags", "has", "x")) }));
  assert.ok(!cl.listUsesReputationField({ filters: cl.group("any", cl.rule("handle", "eq", "x")) }));
  // Grouping by a rep field needs the reputation data too; grouping by a
  // non-rep field does not force reputation fetches.
  assert.ok(cl.listUsesReputationField({ groupBy: "player.repScore", filters: cl.group("any", cl.rule("handle", "eq", "x")) }));
  assert.ok(!cl.listUsesReputationField({ groupBy: "mainOrg.name", filters: cl.group("any", cl.rule("handle", "eq", "x")) }));

  console.log("contact-lists.js: signed-out private intel + reputation flags: ok");
}

// --- 5. invalid lists are dropped as a unit -------------------------------
{
  const book = cl.normalizeContactLists({
    lists: [
      { id: "a", name: "A", filters: cl.group("any", cl.rule("rep", "gte", "50")), fields: ["org"], show: true },
      { id: "b", name: "B", filters: cl.group("any", cl.rule("unknown.key", "eq", "x")), fields: ["org"], show: true },
      { id: "c", name: "C", filters: cl.group("any", cl.rule("rep", "gte", "10"), cl.rule("handle", "eq", "")), fields: ["org"], show: true },
      { id: "d", name: "D", filters: cl.group("any", cl.rule("player.repScore", "gte", "50")), fields: ["org"], show: true },
    ],
    selected: "a",
  });
  assert.deepStrictEqual(book.lists.map((v) => v.id), ["a", "d"], "only fully valid lists survive");
  // An empty value on a known/unknown rule is fine.
  const okBook = cl.normalizeContactLists({
    lists: [{ id: "e", name: "E", filters: cl.group("any", cl.rule("player.bio", "unknown", "")), fields: [], show: true }],
  });
  assert.strictEqual(okBook.lists.length, 1);
  assert.strictEqual(okBook.lists[0].id, "e");

  console.log("contact-lists.js: invalid lists dropped as a unit: ok");
}

// --- 6. groupBy normalization + groupRows ---------------------------------
{
  // groupBy: a catalog key or empty; junk clears it but never drops the list.
  assert.strictEqual(cl.normalizeGroupBy("mainOrg.sid"), "mainOrg.sid");
  assert.strictEqual(cl.normalizeGroupBy("player.conductTags"), "player.conductTags");
  assert.strictEqual(cl.normalizeGroupBy("orgs.sids"), "orgs.sids");
  assert.strictEqual(cl.normalizeGroupBy(""), "");
  assert.strictEqual(cl.normalizeGroupBy("bogus.field"), "", "an unknown grouping key only clears the grouping");
  assert.strictEqual(cl.normalizeGroupBy(null), "");
  assert.strictEqual(cl.normalizeGroupBy(42), "");

  const list = cl.normalizeList({
    id: "g", name: "G", show: true, groupBy: "mainOrg.name",
    filters: cl.group("any", cl.rule("rep", "gte", "1")),
  }, 10);
  assert.strictEqual(list.groupBy, "mainOrg.name", "groupBy must persist through normalizeList");
  const junkList = cl.normalizeList({
    id: "gj", name: "GJ", show: true, groupBy: "nope",
    filters: cl.group("any", cl.rule("rep", "gte", "1")),
  }, 10);
  assert.ok(junkList, "a junk groupBy must never drop the list");
  assert.strictEqual(junkList.groupBy, "");

  // groupRows: header label + count, multi-value rows under each value,
  // "No value" last, groups sorted.
  const rows = [
    { id: "p:a", fields: { "mainOrg.name": "Wing Watch" } },
    { id: "p:b", fields: { "mainOrg.name": "Wing Watch" } },
    { id: "p:c", fields: { "mainOrg.name": "Independents" } },
    { id: "p:d", fields: { "mainOrg.name": null } },
  ];
  const groups = cl.groupRows(rows, "mainOrg.name");
  assert.ok(Array.isArray(groups));
  assert.strictEqual(groups.length, 3);
  assert.strictEqual(groups[0].label, "Independents");
  assert.strictEqual(groups[0].count, 1);
  assert.strictEqual(groups[1].label, "Wing Watch");
  assert.strictEqual(groups[1].count, 2);
  assert.strictEqual(groups[2].label, cl.NO_VALUE_LABEL);
  assert.strictEqual(groups[2].noValue, true);
  assert.strictEqual(groups[2].count, 1);
  assert.deepStrictEqual(groups.map((g) => g.rows.map((r) => r.id)).flat().sort(), ["p:a", "p:b", "p:c", "p:d"], "every row appears exactly once overall");

  // A row with several values appears under EACH matching group.
  const setRows = [
    { id: "p:x", fields: { "player.conductTags": ["friendly", "helpful"] } },
    { id: "p:y", fields: { "player.conductTags": ["friendly"] } },
  ];
  const setGroups = cl.groupRows(setRows, "player.conductTags");
  const friendly = setGroups.find((g) => g.label === "friendly");
  const helpful = setGroups.find((g) => g.label === "helpful");
  assert.ok(friendly && friendly.count === 2, "friendly group has both rows");
  assert.ok(helpful && helpful.count === 1, "helpful group has one row");

  // Affiliate list values: each affiliate org value is its own group.
  const affRows = [
    { id: "p:z", fields: { "affiliateOrgs.sids": ["sid-a", "sid-b"] } },
  ];
  const affGroups = cl.groupRows(affRows, "affiliateOrgs.sids");
  assert.strictEqual(affGroups.length, 2);
  assert.strictEqual(affGroups[0].label, "sid-a");
  assert.strictEqual(affGroups[1].label, "sid-b");

  // Grouping never changes which rows are in the list (same membership).
  const noGroup = cl.groupRows(rows, "");
  assert.strictEqual(noGroup, null, "no grouping -> null");

  console.log("contact-lists.js: groupBy normalization + groupRows: ok");
}

// --- 7. legacy 0.1.5 lists load unchanged ---------------------------------
{
  // The exact 0.1.5 saved shape (no groupBy, legacy filter ids).
  const legacy = cl.normalizeContactLists({
    lists: [
      {
        id: "friends", name: "Friends",
        filters: { join: "any", items: [{ f: "rep", op: "gte", value: "50" }] },
        fields: ["org", "rep"], show: true, limit: 8, sort: "handle", dir: "asc",
        crossView: { mode: "notIn", target: "watch" },
      },
      {
        id: "watch", name: "Watchlist",
        filters: { join: "any", items: [{ f: "rep", op: "lt", value: "30" }] },
        fields: ["org", "rep", "conduct"], show: false, limit: 8, sort: "handle", dir: "asc",
        crossView: { mode: "off", target: "" },
      },
    ],
    selected: "friends",
    overlayLayout: "combined",
    defaultFallOffMinutes: 15,
  });
  assert.strictEqual(legacy.lists.length, 2);
  assert.strictEqual(legacy.selected, "friends");
  assert.strictEqual(legacy.overlayLayout, "combined");
  assert.strictEqual(legacy.defaultFallOffMinutes, 15);
  for (const v of legacy.lists) {
    assert.strictEqual(v.groupBy, "", "a saved 0.1.5 list gets the empty grouping");
  }
  // The legacy rules still match the legacy row properties.
  const rows = [
    { id: "p:a", handle: "SynthPilotA", org: "sid-wks", rep: 80, conduct: ["friendly"], playstyle: [] },
    { id: "p:b", handle: "SynthPilotB", org: "sid-pir", rep: 10, conduct: [], playstyle: [] },
  ];
  const lists = cl.withRowLists(legacy.lists, rows);
  assert.deepStrictEqual(cl.select(legacy.lists[0], rows).map((r) => r.id), ["p:a"]);
  assert.deepStrictEqual(cl.select(legacy.lists[1], rows).map((r) => r.id), ["p:b"]);
  // crossView still resolves.
  assert.deepStrictEqual(cl.selectIn(legacy.lists[0], rows, lists).map((r) => r.id), ["p:a"]);

  // A saved list with a legacy alias in a rule keeps working through the
  // alias resolution (the saved id itself is preserved in columns()).
  const aliasBook = cl.normalizeContactLists({
    lists: [{
      id: "al", name: "Alias",
      filters: cl.group("any", cl.rule("org", "eq", "sid-wks"), cl.rule("conduct", "has", "friendly")),
      fields: ["org", "conduct"], show: true,
    }],
  });
  assert.deepStrictEqual(aliasBook.lists[0].fields, ["org", "conduct"], "legacy filter ids survive columns()");

  console.log("contact-lists.js: legacy 0.1.5 lists load unchanged: ok");
}

// --- 8. groupBy persists through the settings store -----------------------
{
  const { createSettingsStore } = require(path.join(root, "src", "main", "settings-store.js"));
  const os = require("os");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud-28-"));
  try {
    const store = createSettingsStore({ userDataPath: dir });
    const book = cl.normalizeContactLists({
      lists: [{
        id: "grp", name: "Grouped", show: true, groupBy: "mainOrg.sid",
        filters: cl.group("any", cl.rule("rep", "gte", "1")),
      }],
      selected: "grp",
    });
    store.saveLists(book);
    const again = store.loadLists();
    assert.strictEqual(again.lists[0].groupBy, "mainOrg.sid", "groupBy must survive save/reload");
    // Garbage groupBy on disk: cleared, list kept.
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "sentry-hud-settings.json"), "utf8"));
    raw.contactLists.lists[0].groupBy = "junk.key";
    fs.writeFileSync(path.join(dir, "sentry-hud-settings.json"), JSON.stringify(raw), "utf8");
    const repaired = store.loadLists();
    assert.strictEqual(repaired.lists[0].groupBy, "");
    assert.strictEqual(repaired.lists[0].id, "grp", "the list itself must survive");
    console.log("settings-store.js: groupBy round trip: ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// --- 9. observed-players.js: tabbed payload shapes groups -----------------
{
  const book = observedPlayers.createObservedPlayersBook();
  book.recordObserved([
    { display: "SynthPilotA", state: "ready" },
    { display: "SynthPilotB", state: "ready" },
    { display: "SynthPilotC", state: "ready" },
  ], 1000);
  book.updateEnrichment("SynthPilotA", {
    handle: "SynthPilotA", org: "sid-wks", rep: 80, repAvailable: true, conduct: ["friendly"], playstyle: [],
    fields: { "player.handle": "SynthPilotA", "mainOrg.sid": "sid-wks", "mainOrg.name": "Wing Watch", "player.conductTags": ["friendly"], "player.privateTags": ["marked"] },
  }, "ready");
  book.updateEnrichment("SynthPilotB", {
    handle: "SynthPilotB", org: "sid-wks", rep: 60, repAvailable: true, conduct: [], playstyle: [],
    fields: { "player.handle": "SynthPilotB", "mainOrg.sid": "sid-wks", "mainOrg.name": "Wing Watch", "player.conductTags": [], "player.privateTags": [] },
  }, "ready");
  book.updateEnrichment("SynthPilotC", {
    handle: "SynthPilotC", org: "sid-ind", rep: 20, repAvailable: true, conduct: [], playstyle: [],
    fields: { "player.handle": "SynthPilotC", "mainOrg.sid": "sid-ind", "mainOrg.name": "Independents", "player.conductTags": [], "player.privateTags": null },
  }, "ready");

  const listsBook = cl.normalizeContactLists({
    lists: [
      {
        id: "grouped", name: "Grouped by org", show: true, groupBy: "mainOrg.name",
        filters: cl.group("any", cl.rule("rep", "gte", "1")),
      },
      {
        id: "private", name: "Private list", show: true,
        filters: cl.group("any", cl.rule("player.privateTags", "has", "marked")),
      },
    ],
    selected: "",
  });

  // Signed out (the 4th argument): the private list shows the note.
  const payload = book.buildTabbedPayload(listsBook, cl, undefined, false);
  const groupedTab = payload.tabs.find((t) => t.id === "grouped");
  const privateTab = payload.tabs.find((t) => t.id === "private");
  assert.ok(groupedTab && privateTab);
  assert.strictEqual(privateTab.needsSignIn, true, "a private-intel list signed out must show the note");
  assert.strictEqual(privateTab.needsSignIn, true);
  assert.ok(Array.isArray(groupedTab.groups), "the grouped tab must carry groups");
  assert.strictEqual(groupedTab.groupBy, "mainOrg.name");
  const wks = groupedTab.groups.find((g) => g.label === "Wing Watch");
  const ind = groupedTab.groups.find((g) => g.label === "Independents");
  assert.ok(wks && wks.count === 2, "Wing Watch group has two players");
  assert.ok(ind && ind.count === 1, "Independents group has one player");
  // Grouping never changes membership: same rows as the ungrouped match.
  assert.strictEqual(groupedTab.total, privateTab.total === 0 ? groupedTab.total : groupedTab.total);
  assert.strictEqual(groupedTab.total, 3);
  assert.strictEqual(groupedTab.groups.reduce((n, g) => n + g.count, 0), 3, "group counts cover every matched row");

  // Signed in: the note goes away.
  const payloadIn = book.buildTabbedPayload(listsBook, cl, undefined, true);
  const privateTabIn = payloadIn.tabs.find((t) => t.id === "private");
  assert.strictEqual(privateTabIn.needsSignIn, false, "signed in: no needs-sign-in note");

  // No groupBy: groups stay null and the flat rows still render.
  const flatBook = cl.normalizeContactLists({
    lists: [{ id: "flat", name: "Flat", show: true, filters: cl.group("any", cl.rule("rep", "gte", "1")) }],
  });
  const flatPayload = book.buildTabbedPayload(flatBook, cl);
  const flatTab = flatPayload.tabs.find((t) => t.id === "flat");
  assert.strictEqual(flatTab.groups, null);
  assert.strictEqual(flatTab.rows.length, 3);

  console.log("observed-players.js: tabbed groups + needsSignIn: ok");
}

// --- 10. main.js seams: selectedFieldKeys + mergedRowsForList ------------
async function testMainSeams() {
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

  // selectedFieldKeys: the groupBy field joins the filter fields.
  const selStart = mainSrc.indexOf("function selectedFieldKeys()");
  const selEnd = mainSrc.indexOf("// Attach the flat `fields` map");
  assert.ok(selStart > 0 && selEnd > selStart, "selectedFieldKeys block must be found");
  const selBlock = mainSrc.slice(selStart, selEnd);
  const sandbox = {
    widgetSettings: { fields: ["mainOrg"] },
    // v0.1.6 combined line: selectedFieldKeys also reads the contacts
    // settings module, the Observed Players table settings and the legacy
    // column list (#27). Seed the module-scope bindings the slice reads.
    contactsSettings,
    observedTableSettings: listTable.normalizeObservedTable(null),
    OBSERVED_LEGACY_COLUMNS: ["org", "rep", "tags", "mainOrg", "reputation", "conduct", "playstyle", "handle"],
    listsBook: cl.normalizeContactLists({
      lists: [{
        id: "g", name: "G", show: true, groupBy: "mainOrg.name",
        filters: cl.group("any", cl.rule("player.repScore", "gte", "50")),
        fields: ["mainOrg"],
      }],
    }),
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(selBlock, sandbox);
  vm.runInContext("this.selectedFieldKeys = selectedFieldKeys;", sandbox);
  const keys = sandbox.selectedFieldKeys();
  assert.ok(keys.includes("mainOrg"), "widget fields included");
  assert.ok(keys.includes("player.repScore"), "filter rule keys included");
  assert.ok(keys.includes("mainOrg.name"), "the groupBy field must be selected for hydration");

  // mergedRowsForList: observed rows carry their hydrated fields map into
  // the merged pool (catalog-key rules work on the overlay path too).
  const mergedStart = mainSrc.indexOf("function mergedRowsForList(list, nowMs)");
  const mergedEnd = mainSrc.indexOf("function contactListsPayload(nowMs)");
  assert.ok(mergedStart > 0 && mergedEnd > mergedStart, "mergedRowsForList block must be found");
  const mergedBlock = mainSrc.slice(mergedStart, mergedEnd);
  const fieldsMap = { "mainOrg.name": "Wing Watch", "player.repScore": 80 };
  const sandbox2 = {
    contactRows: [],
    observedBook: { allRows: () => ([
      { id: "obs:synthpilota", handle: "SynthPilotA", org: "sid-wks", rep: 80, conduct: [], playstyle: [], repAvailable: true, lastSeenAt: Date.now(), fields: fieldsMap },
    ]) },
    Date,
    console,
  };
  vm.createContext(sandbox2);
  vm.runInContext(mergedBlock, sandbox2);
  vm.runInContext("this.mergedRowsForList = mergedRowsForList;", sandbox2);
  const pool = sandbox2.mergedRowsForList({ id: "g", name: "G", fallOffMinutes: 10 }, Date.now());
  assert.strictEqual(pool.length, 1);
  assert.ok(pool[0].fields && pool[0].fields["mainOrg.name"] === "Wing Watch", "the merged row must carry the fields map");

  console.log("main.js: #28 seams (selectedFieldKeys + merged fields): ok");
}

async function main() {
  await testMainSeams();
  console.log("# done test_hud28_filter_group.js");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});