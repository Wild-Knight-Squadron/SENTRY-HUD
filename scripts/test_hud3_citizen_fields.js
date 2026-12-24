// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-3 (ticket 1414): citizen record -> info lines tests.
 *
 * Pure UMD module tests for src/renderer/citizen-fields.js with synthetic
 * fixtures only (SynthPilotA, SynthPilotB, SYNTHORG): field mapping,
 * visibility filtering, placeholder records, ordering, caps.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const fields = require(path.join(__dirname, "..", "src", "renderer", "citizen-fields.js"));

const ready = {
  profile: {
    display_name: "SynthPilotA",
    handle: "synthpilota",
    title: "Captain",
    enlisted: "2945",
    location: "Stanton",
    fluency: "English",
  },
  metadata: { finalized: true },
  memberships: [
    { organization_sid: "SYNTHORG", is_main: true, visibility: "visible" },
    { organization_sid: "SYNTHORG2", is_main: false, visibility: "visible" },
    { organization_sid: "SYNTHORG3", is_main: false, visibility: "hidden" },
  ],
};

// infoLines: field order, skips, caps.
{
  const lines = fields.infoLines({ record: ready, fields: ["mainOrg", "auxOrgs", "title", "enlisted", "location", "fluency"] });
  const byField = {};
  for (const l of lines) byField[l.field] = (byField[l.field] || 0) + 1;
  assert.strictEqual(byField.mainOrg, 1);
  assert.strictEqual(lines[0].field, "mainOrg");
  assert.strictEqual(lines[0].text, "SYNTHORG");
  // auxOrgs: visible non-main only (hidden SYNTHORG3 excluded), cap 3.
  assert.strictEqual(byField.auxOrgs, 1);
  assert.ok(lines.some((l) => l.field === "auxOrgs" && l.text === "SYNTHORG2"));
  assert.ok(!lines.some((l) => l.text === "SYNTHORG3"));
  assert.strictEqual(byField.title, 1);
  assert.strictEqual(byField.enlisted, 1);
  assert.strictEqual(byField.location, 1);
  assert.strictEqual(byField.fluency, 1);
  console.log("infoLines mapping: ok");
}

// Ordering follows the requested field order, not the catalog order.
{
  const lines = fields.infoLines({ record: ready, fields: ["title", "mainOrg"] });
  assert.deepStrictEqual(lines.map((l) => l.field), ["title", "mainOrg"]);
  console.log("infoLines ordering: ok");
}

// Unknown / extension field ids are skipped, never throw.
{
  const lines = fields.infoLines({ record: ready, fields: ["reputation", "tags", "mainOrg"] });
  assert.deepStrictEqual(lines.map((l) => l.field), ["mainOrg"]);
  console.log("extension fields skipped: ok");
}

// Placeholder (stub) records never feed info lines or a display name.
{
  const stub = { metadata: { is_stub: true }, profile: { display_name: "SynthPilotA" } };
  assert.deepStrictEqual(fields.infoLines({ record: stub, fields: ["mainOrg", "title"] }), []);
  assert.strictEqual(fields.displayName(stub, "synthpilota"), "");
  console.log("placeholder records: ok");
}

// Missing / odd input never throws.
{
  assert.deepStrictEqual(fields.infoLines(null), []);
  assert.deepStrictEqual(fields.infoLines({ record: null, fields: ["mainOrg"] }), []);
  assert.deepStrictEqual(fields.infoLines({ record: {}, fields: null }), []);
  assert.deepStrictEqual(fields.infoLines({ record: ready, fields: [] }), []);
  console.log("junk input: ok");
}

// displayName: display_name else handle, capped at 24 chars.
{
  assert.strictEqual(fields.displayName(ready, "synthpilota"), "SynthPilotA");
  const noName = { profile: { handle: "synthpilota" } };
  assert.strictEqual(fields.displayName(noName, "synthpilota"), "synthpilota");
  const long = { profile: { display_name: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } };
  assert.strictEqual(fields.displayName(long, "x").length, 24);
  assert.strictEqual(fields.displayName(null, null), "");
  console.log("displayName: ok");
}

// Long text is trimmed to TEXT_MAX with an ellipsis.
{
  const rec = { profile: { title: "T".repeat(100) } };
  const lines = fields.infoLines({ record: rec, fields: ["title"] });
  assert.strictEqual(lines.length, 1);
  assert.strictEqual(lines[0].text.length, fields.TEXT_MAX);
  assert.ok(lines[0].text.endsWith("\u2026"));
  console.log("text cap: ok");
}

// Aux org cap: at most AUX_ORG_CAP lines.
{
  const many = {
    memberships: [
      { organization_sid: "SYNTHMAIN", is_main: true },
      { organization_sid: "SYNTHA" }, { organization_sid: "SYNTHB" },
      { organization_sid: "SYNTHC" }, { organization_sid: "SYNTHD" },
    ],
  };
  const lines = fields.infoLines({ record: many, fields: ["auxOrgs"] });
  assert.strictEqual(lines.length, fields.AUX_ORG_CAP);
  console.log("aux org cap: ok");
}

console.log("# done test_hud3_citizen_fields.js");
