// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#48: global "show field names before values" checkbox
 * on the overlay name tags (off by default).
 *
 * Regression coverage:
 *  1. citizen-fields.js infoLines(): off (default) gives bare values on
 *     both the hydrated-map and legacy paths; on keeps today's prefixed
 *     rendering (including the existing bare-key exceptions and
 *     "Rep <score>"); tones unchanged; the TEXT_MAX trim applies to the
 *     value itself when the label is hidden.
 *  2. contacts-settings.js normalizeContactsWidgets(): default false,
 *     only a literal true turns it on, garbage -> false, reset -> false.
 *  3. settings-store.js: the flag AND the two avatar toggles persist
 *     across a reload from both flat (widget-settings:set) and nested
 *     (contacts-widgets:set) patches; a patch that does not mention the
 *     flags leaves them unchanged; reset restores false.
 *  4. main.js wiring source gates: the three citizenInfoLines() call
 *     sites pass the stored flag and widgetSettingsPayload() returns it.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.join(__dirname, "..");
const citizenFields = require(path.join(root, "src", "renderer", "citizen-fields.js"));
const settings = require(path.join(root, "src", "main", "contacts-settings.js"));
const { createSettingsStore } = require(path.join(root, "src", "main", "settings-store.js"));

// --- 1. infoLines(): off (default) is bare, on is prefixed -----------------
{
  const map = {
    "mainOrg.sid": "SYNTHORG",
    "mainOrg.name": "SYNTH ORG NAME",
    "mainOrg.primaryActivity": "Transport",
    "mainOrg.activities": ["Racing", "Trading"],
    "mainOrg.rank": "Captain",
    "affiliateOrgs.names": ["OTHER OPS", "THIRD ORG"],
    "player.conductTags": ["Friendly", "Helpful"],
    "player.repScore": 72,
  };
  const fields = [
    "mainOrg.name",
    "mainOrg.primaryActivity",
    "mainOrg.activities",
    "mainOrg.rank",
    "affiliateOrgs.names",
    "player.conductTags",
    "player.repScore",
  ];

  // Default (off): every line is the bare value - no "Main org:", no
  // "Rank:", no "Rep " anywhere, and the bare-key exceptions never showed
  // a prefix anyway.
  const off = citizenFields.infoLines({ fieldsMap: map, fields });
  const offBy = Object.fromEntries(off.map((l) => [l.field, l]));
  assert.strictEqual(offBy["mainOrg.name"].text, "SYNTH ORG NAME");
  assert.strictEqual(offBy["mainOrg.primaryActivity"].text, "Transport");
  assert.strictEqual(offBy["mainOrg.activities"].text, "Racing \u00b7 Trading");
  assert.strictEqual(offBy["mainOrg.rank"].text, "Captain");
  assert.strictEqual(offBy["affiliateOrgs.names"].text, "OTHER OPS \u00b7 THIRD ORG");
  assert.strictEqual(offBy["player.conductTags"].text, "Friendly \u00b7 Helpful");
  assert.strictEqual(offBy["player.repScore"].text, "72");
  for (const l of off) {
    assert.ok(!/:/.test(l.text) && !/^Rep /.test(l.text), "no field-name prefix in " + l.field);
  }
  // Tones survive the flag (rep >= 60 stays good).
  assert.strictEqual(offBy["player.repScore"].tone, "good");

  // On: today's prefixed rendering, exceptions included.
  const on = citizenFields.infoLines({ fieldsMap: map, fields, showFieldLabels: true });
  const onBy = Object.fromEntries(on.map((l) => [l.field, l]));
  assert.strictEqual(onBy["mainOrg.name"].text, "Main org: SYNTH ORG NAME");
  assert.strictEqual(onBy["mainOrg.primaryActivity"].text, "Main org: Transport");
  assert.strictEqual(onBy["mainOrg.activities"].text, "Main org: Racing \u00b7 Trading");
  assert.strictEqual(onBy["mainOrg.rank"].text, "Rank: Captain");
  assert.strictEqual(onBy["affiliateOrgs.names"].text, "Affiliate: OTHER OPS \u00b7 THIRD ORG");
  assert.strictEqual(onBy["player.conductTags"].text, "Conduct: Friendly \u00b7 Helpful");
  assert.strictEqual(onBy["player.repScore"].text, "Rep 72");
  assert.strictEqual(onBy["player.repScore"].tone, "good");
  console.log("infoLines hydrated path: ok");
}

// mainOrg.sid / affiliateOrgs.sids stay bare in BOTH states (existing
// exceptions), and the off-state trim is the value itself.
{
  const longName = "A".repeat(60);
  const map = { "mainOrg.sid": "SYNTHORG", "mainOrg.name": longName };
  const off = citizenFields.infoLines({
    fieldsMap: map, fields: ["mainOrg.sid", "mainOrg.name"],
  });
  const on = citizenFields.infoLines({
    fieldsMap: map, fields: ["mainOrg.sid", "mainOrg.name"], showFieldLabels: true,
  });
  assert.strictEqual(off[0].text, "SYNTHORG");
  assert.strictEqual(on[0].text, "SYNTHORG", "sid stays bare even when labels are on");
  // Off: the whole TEXT_MAX goes to the value (an old label would have
  // eaten prefix + separator chars out of it).
  assert.strictEqual(off[1].text.length, citizenFields.TEXT_MAX);
  assert.ok(off[1].text.endsWith("\u2026"));
  // On: label + value, still trimmed to TEXT_MAX overall.
  assert.ok(on[1].text.startsWith("Main org: "));
  assert.strictEqual(on[1].text.length, citizenFields.TEXT_MAX);
  console.log("exceptions and trim: ok");
}

// Legacy record path: the reputation "Rep " prefix follows the flag; the
// "not enough ratings" status line stays as-is in both states.
{
  const rec = { profile: { display_name: "SynthPilotA", handle: "SynthPilotA" }, metadata: {}, memberships: [] };
  const rep = {
    score: 62, quorumMet: true,
    conduct: [{ label: "Helpful" }], playstyle: [{ label: "PvP-focused" }],
  };
  const off = citizenFields.infoLines({ record: rec, fields: ["reputation"], repView: rep });
  assert.strictEqual(off[0].text, "62");
  const on = citizenFields.infoLines({ record: rec, fields: ["reputation"], repView: rep, showFieldLabels: true });
  assert.strictEqual(on[0].text, "Rep 62");
  assert.strictEqual(on[0].tone, "good");
  assert.strictEqual(off[0].tone, "good", "tone is flag-independent");
  const quorumOff = citizenFields.infoLines({
    record: rec, fields: ["reputation"],
    repView: { score: null, quorumMet: false, conduct: [], playstyle: [] },
  });
  assert.strictEqual(quorumOff[0].text, "Rep: not enough ratings yet", "status line never changes");
  console.log("infoLines legacy path: ok");
}

// --- 2. normalizeContactsWidgets(): default false, literal true only -------
{
  const d = settings.normalizeContactsWidgets(null);
  assert.strictEqual(d.showNameTagFieldLabels, false, "default is off");
  assert.strictEqual(settings.normalizeContactsWidgets({ showNameTagFieldLabels: true }).showNameTagFieldLabels, true);
  assert.strictEqual(settings.normalizeContactsWidgets({ showNameTagFieldLabels: false }).showNameTagFieldLabels, false);
  for (const junk of ["yes", 1, "true", null, {}, []]) {
    assert.strictEqual(
      settings.normalizeContactsWidgets({ showNameTagFieldLabels: junk }).showNameTagFieldLabels,
      false, "junk -> false: " + JSON.stringify(junk));
  }
  console.log("normalize flag: ok");
}

// --- 3. settings store: persistence of the three booleans ------------------
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud48-settings-"));
  try {
    const store = createSettingsStore({ userDataPath: dir });

    // Flat patch (what widget-settings:set sends after main.js applies it):
    // all three booleans persist across a brand-new store instance.
    store.patch({
      fields: ["mainOrg"],
      showPlayerAvatar: true,
      showMainOrgAvatar: true,
      showNameTagFieldLabels: true,
    });
    const reloaded = createSettingsStore({ userDataPath: dir }).load();
    assert.strictEqual(reloaded[settings.SETTINGS_KEY].showPlayerAvatar, true);
    assert.strictEqual(reloaded[settings.SETTINGS_KEY].showMainOrgAvatar, true);
    assert.strictEqual(reloaded[settings.SETTINGS_KEY].showNameTagFieldLabels, true);
    console.log("flat patch persists: ok");

    // A patch that does not mention the flags leaves them unchanged.
    store.patch({ gapPx: 8 });
    const reloaded2 = createSettingsStore({ userDataPath: dir }).load();
    assert.strictEqual(reloaded2[settings.SETTINGS_KEY].showNameTagFieldLabels, true);
    assert.strictEqual(reloaded2[settings.SETTINGS_KEY].gapPx, 8);
    console.log("unmentioned flags unchanged: ok");

    // Nested patch (what contacts-widgets:set sends): same persistence.
    store.patch({ [settings.SETTINGS_KEY]: {
      enabled: true,
      fields: ["mainOrg"],
      showPlayerAvatar: false,
      showMainOrgAvatar: false,
      showNameTagFieldLabels: true,
    } });
    const reloaded3 = createSettingsStore({ userDataPath: dir }).load();
    assert.strictEqual(reloaded3[settings.SETTINGS_KEY].showNameTagFieldLabels, true);
    assert.strictEqual(reloaded3[settings.SETTINGS_KEY].showPlayerAvatar, false);
    // A garbage flag value in a nested patch never turns it on.
    store.patch({ [settings.SETTINGS_KEY]: { showNameTagFieldLabels: "yes" } });
    const reloaded4 = createSettingsStore({ userDataPath: dir }).load();
    assert.strictEqual(reloaded4[settings.SETTINGS_KEY].showNameTagFieldLabels, true,
      "nested garbage keeps the stored true");
    console.log("nested patch persists: ok");

    // Reset restores false for all three.
    store.patch({ showPlayerAvatar: true, showMainOrgAvatar: true, showNameTagFieldLabels: true });
    const reset = store.resetContactsWidgets();
    assert.strictEqual(reset[settings.SETTINGS_KEY].showNameTagFieldLabels, false);
    assert.strictEqual(reset[settings.SETTINGS_KEY].showPlayerAvatar, false);
    assert.strictEqual(reset[settings.SETTINGS_KEY].showMainOrgAvatar, false);
    const reloaded5 = createSettingsStore({ userDataPath: dir }).load();
    assert.strictEqual(reloaded5[settings.SETTINGS_KEY].showNameTagFieldLabels, false);
    console.log("reset restores off: ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// --- 4. main.js wiring source gates ----------------------------------------
{
  const src = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
  // All three citizenInfoLines() call sites pass the stored flag.
  const sites = src.match(/citizenInfoLines\(/g) || [];
  const withFlag = src.match(/citizenInfoLines\([\s\S]{0,200}?widgetSettings\.showNameTagFieldLabels[^)]*\)/g) || [];
  // Subtract the helper definition site (it passes showFieldLabels through).
  assert.ok(sites.length >= 4, "three call sites + helper expected, found " + sites.length);
  assert.strictEqual(withFlag.length, 3, "all three call sites pass the flag");
  assert.ok(src.includes("showNameTagFieldLabels: widgetSettings.showNameTagFieldLabels === true"),
    "widgetSettingsPayload returns the flag");
  assert.ok(src.includes("showFieldLabels: showFieldLabels === true"),
    "citizenInfoLines forwards the flag to infoLines()");
  // Both set handlers accept the boolean patch key.
  assert.strictEqual((src.match(/typeof p\.showNameTagFieldLabels === "boolean"/g) || []).length, 2,
    "both contacts-widgets:set and widget-settings:set accept the flag");
  // settings.html carries the checkbox, picker wires it.
  const html = fs.readFileSync(path.join(root, "src", "renderer", "settings.html"), "utf8");
  assert.ok(html.includes('id="cw-field-labels"'), "Name Tags tab has the checkbox");
  const picker = fs.readFileSync(path.join(root, "src", "renderer", "contacts-widget-picker.js"), "utf8");
  assert.ok(picker.includes('persist({ showNameTagFieldLabels: fieldLabelsBox.checked })'),
    "picker saves the checkbox through persist()");
  console.log("main/picker wiring: ok");
}

console.log("# done test_hud48_nametag_field_labels.js");