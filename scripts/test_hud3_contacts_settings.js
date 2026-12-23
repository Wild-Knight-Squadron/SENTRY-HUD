// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-3 (ticket 1414): contacts widget settings model tests.
 *
 * Pure module tests for src/main/contacts-settings.js: defaults,
 * normalization of garbage input, field catalog sanity, clamping.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const cs = require(path.join(__dirname, "..", "src", "main", "contacts-settings.js"));

// Defaults.
{
  const d = cs.normalizeContactsWidgets(null);
  assert.strictEqual(d.enabled, true);
  assert.deepStrictEqual(d.fields, cs.DEFAULT_FIELDS);
  assert.strictEqual(d.layout, "stacked");
  assert.strictEqual(d.anchor, "right");
  assert.strictEqual(d.gapPx, 4);
  assert.deepStrictEqual(cs.fromSettings({}), d);
  assert.deepStrictEqual(cs.fromSettings(null), d);
  console.log("defaults: ok");
}

// Field catalog sanity: ids unique, labels present, default field valid.
{
  const ids = cs.FIELD_FIELDS.map((f) => f.id);
  assert.strictEqual(new Set(ids).size, ids.length, "field ids unique");
  for (const f of cs.FIELD_FIELDS) {
    assert.ok(typeof f.label === "string" && f.label, "label present for " + f.id);
    assert.ok(typeof f.source === "string" && f.source, "source present for " + f.id);
  }
  for (const id of cs.DEFAULT_FIELDS) {
    assert.ok(ids.indexOf(id) !== -1, "default field " + id + " in catalog");
  }
  console.log("field catalog: ok");
}

// normalizeFields: drops unknown, duplicates, non-strings; keeps order.
{
  const out = cs.normalizeFields(["title", "nope", "title", 5, "mainOrg", null, "auxOrgs"]);
  assert.deepStrictEqual(out, ["title", "mainOrg", "auxOrgs"]);
  assert.deepStrictEqual(cs.normalizeFields(null), []);
  assert.deepStrictEqual(cs.normalizeFields("mainOrg"), []);
  console.log("normalizeFields: ok");
}

// Garbage input never throws and falls back to defaults or clamped values.
{
  const g1 = cs.normalizeContactsWidgets({ layout: "weird", anchor: "middle", gapPx: 999 });
  assert.strictEqual(g1.layout, "stacked");
  assert.strictEqual(g1.anchor, "right");
  assert.strictEqual(g1.gapPx, cs.GAP_MAX);
  const g2 = cs.normalizeContactsWidgets({ gapPx: -5 });
  assert.strictEqual(g2.gapPx, cs.GAP_MIN);
  const g3 = cs.normalizeContactsWidgets({ enabled: false });
  assert.strictEqual(g3.enabled, false);
  // An explicit empty field list is respected (the user cleared it).
  const g4 = cs.normalizeContactsWidgets({ fields: [] });
  assert.deepStrictEqual(g4.fields, []);
  // Every anchor in the model is accepted.
  for (const a of cs.ANCHORS) {
    assert.strictEqual(cs.normalizeContactsWidgets({ anchor: a }).anchor, a);
  }
  console.log("garbage handling: ok");
}

console.log("# done test_hud3_contacts_settings.js");
