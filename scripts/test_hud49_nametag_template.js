// SPDX-License-Identifier: GPL-3.0-only
/*
 * v0.1.6 issue #49: advanced custom name-tag template regression tests.
 *
 * Covers:
 *  - contacts-settings.js: normalizeContactsWidgets template keys,
 *    normalizeTemplate (line endings, control chars, cap, text kept).
 *  - citizen-fields.js: renderNameTagTemplate (placeholders case-
 *    insensitive, raw values, %% literal, unknown tokens kept, blank
 *    placeholder lines skipped, line cap, rep tone), templateFieldKeys,
 *    templateNeedsReputation, legacyTemplateFields.
 *  - settings-store.js: patch() persists the template keys (and the
 *    avatar toggles / fields, the persistence gap #48 reports) from BOTH
 *    flat and nested patches; unmentioned keys keep stored values; reset
 *    restores false / "".
 *  - sentry-overlay-ui.js: layoutTag keepLineBreaks keeps template lines
 *    separate in inline layout; standard mode keeps the " · " join.
 *  - Source gates: main.js citizenInfoLines template branch + handler
 *    acceptance + payload keys + selectedFieldKeys/wantRep wiring;
 *    overlay.js keepLineBreaks pass-through; settings.html/picker
 *    textContent-only preview (no innerHTML).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const repo = path.join(__dirname, "..");
const cs = require(path.join(repo, "src", "main", "contacts-settings.js"));
const cf = require(path.join(repo, "src", "renderer", "citizen-fields.js"));
const ui = require(path.join(repo, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));
const { createSettingsStore } = require(path.join(repo, "src", "main", "settings-store.js"));

const read = (rel) => fs.readFileSync(path.join(repo, rel), "utf8");

// --- contacts-settings.js: the two new keys ------------------------------
{
  const w = cs.normalizeContactsWidgets(null);
  assert.strictEqual(w.useCustomNameTagTemplate, false);
  assert.strictEqual(w.customNameTagTemplate, "");
  // Only literal true turns the flag on; garbage falls back.
  assert.strictEqual(cs.normalizeContactsWidgets({ useCustomNameTagTemplate: "yes" }).useCustomNameTagTemplate, false);
  assert.strictEqual(cs.normalizeContactsWidgets({ useCustomNameTagTemplate: 1 }).useCustomNameTagTemplate, false);
  assert.strictEqual(cs.normalizeContactsWidgets({ useCustomNameTagTemplate: true }).useCustomNameTagTemplate, true);
  // Non-string template -> "".
  assert.strictEqual(cs.normalizeContactsWidgets({ customNameTagTemplate: 42 }).customNameTagTemplate, "");
  // Line endings normalized; control chars dropped; user text otherwise kept.
  const t = cs.normalizeTemplate("A\r\nB\rC\nD\tE\u0000F\u007fG");
  assert.strictEqual(t, "A\nB\nC\nD\tEFG");
  // Leading/trailing spaces and blank lines are kept exactly as typed.
  assert.strictEqual(cs.normalizeTemplate("  keep  \n\n  me  "), "  keep  \n\n  me  ");
  // Cap.
  assert.strictEqual(cs.normalizeTemplate("x".repeat(cs.TEMPLATE_MAX + 100)).length, cs.TEMPLATE_MAX);
  assert.strictEqual(cs.normalizeTemplate("y".repeat(cs.TEMPLATE_MAX + 100)), "y".repeat(cs.TEMPLATE_MAX));
  // normalizeContactsWidgets normalizes the stored template the same way.
  const w2 = cs.normalizeContactsWidgets({ customNameTagTemplate: "a\r\nb\u0001c" });
  assert.strictEqual(w2.customNameTagTemplate, "a\nbc");
  console.log("contacts-settings template keys: ok");
}

// --- citizen-fields.js: renderNameTagTemplate ----------------------------
{
  const neverThrows = [null, undefined, 42, {}, []];
  for (const junk of neverThrows) {
    assert.deepStrictEqual(cf.renderNameTagTemplate(junk, null), []);
    assert.deepStrictEqual(cf.renderNameTagTemplate("ok %handle%", junk), cf.renderNameTagTemplate("ok %handle%", null));
  }
  // Blank/whitespace-only templates render nothing.
  assert.deepStrictEqual(cf.renderNameTagTemplate("", null), []);
  assert.deepStrictEqual(cf.renderNameTagTemplate("   \n  ", null), []);

  const map = {
    "player.displayName": "Synth Pilot",
    "player.handle": "SynthPilotA",
    "mainOrg.name": "Example Org",
    "mainOrg.rank": "Operative",
    "player.repScore": 72,
    "player.conductTags": ["Helpful", "Friendly"],
    "player.playstyleTags": ["Exploration"],
    "mainOrg.repScore": 25,
  };
  const lines = cf.renderNameTagTemplate(
    "%player.displayName% (%player.handle%)\n%mainOrg.name% | Rank: %mainOrg.rank%\nRep %player.repScore% - %player.conductTags%",
    { fieldsMap: map },
  );
  assert.deepStrictEqual(lines.map((l) => l.text), [
    "Synth Pilot (SynthPilotA)",
    "Example Org | Rank: Operative",
    "Rep 72 - Helpful · Friendly",
  ]);
  // Raw values: no labeledText prefixes anywhere.
  for (const l of lines) assert.ok(!/^(Main org|Rank|Rep |Conduct|Name):/.test(l.text), "no prefix on " + l.text);
  console.log("template basic rendering: ok");
}

// Case-insensitive matching against keys and legacy aliases.
{
  const map = { "mainOrg.sid": "ABCD", "player.handle": "SynthPilotA", "player.repScore": 61 };
  const lines = cf.renderNameTagTemplate("%MAINORG.SID% %mainorg.sid% %org% %handle% %rep%", { fieldsMap: map });
  assert.strictEqual(lines.length, 1);
  assert.strictEqual(lines[0].text, "ABCD ABCD ABCD SynthPilotA 61");
  console.log("template case-insensitive + aliases: ok");
}

// %% is one literal percent; unknown tokens and lone % stay as typed.
{
  const lines = cf.renderNameTagTemplate("100% done %% really %nope% %player.handle%", { fieldsMap: { "player.handle": "SynthPilotA" } });
  assert.strictEqual(lines.length, 1);
  assert.strictEqual(lines[0].text, "100% done % really %nope% SynthPilotA");
  // A %% pair never starts a token match: %%x%% keeps both percents.
  const l2 = cf.renderNameTagTemplate("%%x%%", { fieldsMap: {} });
  assert.strictEqual(l2[0].text, "%x%");
  console.log("template %% and unknown tokens: ok");
}

// Empty/missing values and blank-line handling.
{
  const map = { "player.handle": "SynthPilotA" };
  // Line with a known placeholder that renders blank is skipped.
  const lines = cf.renderNameTagTemplate("%player.handle%\n%mainOrg.name%\n%nope%", { fieldsMap: map });
  assert.deepStrictEqual(lines.map((l) => l.text), ["SynthPilotA", "%nope%"]);
  // Literal text on a line is kept even when the placeholder is empty
  // (the trailing space the template typed stays; the overlay's own
  // normalizeTag trims it at draw time).
  const l2 = cf.renderNameTagTemplate("Rank: %mainOrg.rank%", { fieldsMap: map });
  assert.strictEqual(l2[0].text, "Rank: ");
  // Intentional blank lines are dropped (chosen tradeoff, issue note).
  const l3 = cf.renderNameTagTemplate("A\n\nB", { fieldsMap: map });
  assert.deepStrictEqual(l3.map((l) => l.text), ["A", "B"]);
  // Booleans format yes/no; numbers as text; sets de-duplicated.
  const l4 = cf.renderNameTagTemplate("%player.probation% %player.orgCount% %player.renamedFrom%", {
    fieldsMap: { "player.probation": true, "player.orgCount": 3, "player.renamedFrom": ["OldA", "OldA", "OldB"] },
  });
  assert.strictEqual(l4[0].text, "yes 3 OldA · OldB");
  // Legacy %tags% merges conduct + playstyle, max 3, de-duplicated.
  const l5 = cf.renderNameTagTemplate("%tags%", {
    fieldsMap: { "player.conductTags": ["A", "B", "C", "D"], "player.playstyleTags": ["B", "E"] },
  });
  assert.strictEqual(l5[0].text, "A · B · C");
  // A bare conduct key is NOT the merged tags alias: formatValue caps
  // the set at 4 (the same cap the standard picker lines use).
  const l6 = cf.renderNameTagTemplate("%player.conductTags%", {
    fieldsMap: { "player.conductTags": ["A", "B", "C", "D"] },
  });
  assert.strictEqual(l6[0].text, "A · B · C · D");
  console.log("template empty values + tags: ok");
}

// Tone: exactly one %player.repScore% / %mainOrg.repScore% line gets the
// toneFor tone; everything else neutral.
{
  const map = { "player.repScore": 72, "mainOrg.repScore": 25, "player.handle": "SynthPilotA" };
  const lines = cf.renderNameTagTemplate("%player.repScore%\nRep %player.repScore%\n%mainOrg.repScore%\n%player.handle%", { fieldsMap: map });
  assert.deepStrictEqual(lines.map((l) => l.tone), ["good", "neutral", "bad", "neutral"]);
  // Tone works on the legacy record path too (no hydrated map).
  const rec = {
    profile: { handle: "SynthPilotA", display_name: "Synth Pilot" },
    memberships: [{ organization_sid: "ABCD", member_rank: "Operative", is_main: true }],
  };
  const repView = { score: 72, quorumMet: true, conduct: [{ label: "Helpful" }], playstyle: [] };
  const l2 = cf.renderNameTagTemplate("%player.repScore%", { record: rec, repView });
  assert.strictEqual(l2[0].tone, "good");
  const l3 = cf.renderNameTagTemplate("%player.displayName% (%player.handle%) - %mainOrg.name% %player.repScore%", { record: rec, repView });
  assert.strictEqual(l3[0].text, "Synth Pilot (SynthPilotA) -  72");
  console.log("template tone + legacy path: ok");
}

// Cap: more than 8 lines keeps the first 8; \r\n and lone \r split lines.
{
  const tpl = Array.from({ length: 12 }, (_, i) => "L" + i).join("\n");
  const lines = cf.renderNameTagTemplate(tpl, { fieldsMap: {} });
  assert.strictEqual(lines.length, 8);
  assert.strictEqual(lines[0].text, "L0");
  assert.strictEqual(lines[7].text, "L7");
  const crlf = cf.renderNameTagTemplate("A\r\nB\rC", { fieldsMap: {} });
  assert.deepStrictEqual(crlf.map((l) => l.text), ["A", "B", "C"]);
  console.log("template caps: ok");
}

// templateFieldKeys: canonical keys in first-appearance order; image keys
// included (avatars stay toggle-controlled); unknown tokens ignored.
{
  const keys = cf.templateFieldKeys("%handle% %mainorg.name% %player.avatar% %bogus% %mainOrg.name%");
  assert.deepStrictEqual(keys, ["player.handle", "mainOrg.name", "player.avatar"]);
  assert.deepStrictEqual(cf.templateFieldKeys(null), []);
  assert.deepStrictEqual(cf.templateFieldKeys(42), []);
  console.log("templateFieldKeys: ok");
}

// templateNeedsReputation: reputation-group and intel keys count.
{
  assert.strictEqual(cf.templateNeedsReputation("%player.repScore%"), true);
  assert.strictEqual(cf.templateNeedsReputation("%mainOrg.repScore%"), true);
  assert.strictEqual(cf.templateNeedsReputation("%player.privateTags%"), true);
  assert.strictEqual(cf.templateNeedsReputation("%mainOrg.privateTags%"), true);
  assert.strictEqual(cf.templateNeedsReputation("%player.handle% %mainOrg.name%"), false);
  assert.strictEqual(cf.templateNeedsReputation(""), false);
  assert.strictEqual(cf.templateNeedsReputation(null), false);
  console.log("templateNeedsReputation: ok");
}

// legacyTemplateFields: the partial map the legacy path can answer.
{
  const rec = {
    profile: { handle: "SynthPilotA", display_name: "Synth Pilot", title: "Cadet" },
    memberships: [
      { organization_sid: "ABCD", member_rank: "Operative", is_main: true },
      { organization_sid: "EFGH" },
    ],
  };
  const map = cf.legacyTemplateFields(rec, { score: 72, conduct: [{ label: "Helpful" }], playstyle: [{ label: "Exploration" }] });
  assert.strictEqual(map["player.handle"], "SynthPilotA");
  assert.strictEqual(map["player.displayName"], "Synth Pilot");
  assert.strictEqual(map["mainOrg.sid"], "ABCD");
  assert.strictEqual(map["mainOrg.rank"], "Operative");
  assert.deepStrictEqual(map["affiliateOrgs.sids"], ["EFGH"]);
  assert.strictEqual(map["player.repScore"], 72);
  assert.deepStrictEqual(map["player.conductTags"], ["Helpful"]);
  assert.deepStrictEqual(cf.legacyTemplateFields(null, null), {});
  assert.deepStrictEqual(cf.legacyTemplateFields(42, "x"), {});
  console.log("legacyTemplateFields: ok");
}

// --- settings-store.js: patch() persistence (the gap the issue flags) ----
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud-settings49-"));
  try {
    const store = createSettingsStore({ userDataPath: dir });

    // Flat patch (what widget-settings:set sends): template + avatars persist.
    const s1 = store.patch({
      showPlayerAvatar: true,
      showMainOrgAvatar: true,
      useCustomNameTagTemplate: true,
      customNameTagTemplate: "%player.displayName%\n%mainOrg.name%",
    });
    assert.strictEqual(s1[cs.SETTINGS_KEY].showPlayerAvatar, true);
    assert.strictEqual(s1[cs.SETTINGS_KEY].showMainOrgAvatar, true);
    assert.strictEqual(s1[cs.SETTINGS_KEY].useCustomNameTagTemplate, true);
    assert.strictEqual(s1[cs.SETTINGS_KEY].customNameTagTemplate, "%player.displayName%\n%mainOrg.name%");
    // Reload from disk: same values (the pre-#49 patch() dropped these).
    const s2 = store.load();
    assert.strictEqual(s2[cs.SETTINGS_KEY].showPlayerAvatar, true);
    assert.strictEqual(s2[cs.SETTINGS_KEY].useCustomNameTagTemplate, true);
    assert.strictEqual(s2[cs.SETTINGS_KEY].customNameTagTemplate, "%player.displayName%\n%mainOrg.name%");

    // Nested patch (what contacts-widgets:set sends): accepted too,
    // including fields (also dropped before this fix).
    const s3 = store.patch({ [cs.SETTINGS_KEY]: { fields: ["title", "mainOrg"], useCustomNameTagTemplate: false, customNameTagTemplate: "" } });
    assert.deepStrictEqual(s3[cs.SETTINGS_KEY].fields, ["title", "mainOrg"]);
    assert.strictEqual(s3[cs.SETTINGS_KEY].useCustomNameTagTemplate, false);
    assert.strictEqual(s3[cs.SETTINGS_KEY].customNameTagTemplate, "");
    const s4 = store.load();
    assert.deepStrictEqual(s4[cs.SETTINGS_KEY].fields, ["title", "mainOrg"]);

    // Unmentioned keys keep their stored values.
    const s5 = store.patch({ layout: "inline" });
    assert.strictEqual(s5[cs.SETTINGS_KEY].layout, "inline");
    assert.deepStrictEqual(s5[cs.SETTINGS_KEY].fields, ["title", "mainOrg"]);
    assert.strictEqual(s5[cs.SETTINGS_KEY].showPlayerAvatar, true);
    const s6 = store.load();
    assert.strictEqual(s6[cs.SETTINGS_KEY].showPlayerAvatar, true);

    // Garbage values are ignored; the block stays valid.
    const before = store.load()[cs.SETTINGS_KEY];
    const after = store.patch({ useCustomNameTagTemplate: "yes", customNameTagTemplate: 7 });
    assert.deepStrictEqual(after[cs.SETTINGS_KEY], before);

    // Template text survives a save round-trip exactly (spaces, blank line).
    store.patch({ customNameTagTemplate: "  keep  \n\n  me  " });
    assert.strictEqual(store.load()[cs.SETTINGS_KEY].customNameTagTemplate, "  keep  \n\n  me  ");

    // Reset restores false / "".
    const r = store.resetContactsWidgets();
    assert.strictEqual(r[cs.SETTINGS_KEY].useCustomNameTagTemplate, false);
    assert.strictEqual(r[cs.SETTINGS_KEY].customNameTagTemplate, "");
    const r2 = store.load();
    assert.strictEqual(r2[cs.SETTINGS_KEY].useCustomNameTagTemplate, false);
    assert.strictEqual(r2[cs.SETTINGS_KEY].customNameTagTemplate, "");
    console.log("settings-store patch persistence: ok");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// --- sentry-overlay-ui.js: keepLineBreaks in inline layout ---------------
{
  const HOST = { width: 1000, height: 600 };
  const tag = { id: "t1", name: "SynthPilotA", x: 0.5, y: 0.5, lines: [{ text: "A" }, { text: "B" }] };
  // Standard mode (no flag): inline still joins with " · ".
  const std = ui.layoutTag(tag, HOST, { layout: "inline", gapPx: 4 });
  assert.strictEqual(std.lines.length, 1);
  assert.strictEqual(std.lines[0].text, "A \u00b7 B");
  // Template mode: the host's line breaks stay separate lines.
  const tmpl = ui.layoutTag(tag, HOST, { layout: "inline", gapPx: 4, keepLineBreaks: true });
  assert.strictEqual(tmpl.lines.length, 2);
  assert.strictEqual(tmpl.lines[0].text, "A");
  assert.strictEqual(tmpl.lines[1].text, "B");
  // Stacked is unchanged either way.
  const stacked = ui.layoutTag(tag, HOST, { layout: "stacked", gapPx: 4, keepLineBreaks: true });
  assert.strictEqual(stacked.lines.length, 2);
  // Junk flag falls back to the standard join.
  const junk = ui.layoutTag(tag, HOST, { layout: "inline", gapPx: 4, keepLineBreaks: "yes" });
  assert.strictEqual(junk.lines.length, 1);
  console.log("layoutTag keepLineBreaks: ok");
}

// --- Source gates: main.js wiring ----------------------------------------
{
  const main = read("src/main/main.js");

  // citizenInfoLines has the template branch and still calls infoLines.
  const cif = main.slice(main.indexOf("function citizenInfoLines("), main.indexOf("\n}", main.indexOf("function citizenInfoLines(")) + 2);
  assert.ok(cif.includes("useCustomNameTagTemplate === true"), "citizenInfoLines gates on the flag");
  assert.ok(cif.includes("renderNameTagTemplate("), "citizenInfoLines renders the template");
  assert.ok(cif.includes("mod.infoLines("), "citizenInfoLines keeps the standard path");

  // Both set handlers accept the two keys.
  const handlerKeys = (name) => {
    const start = main.indexOf(`ipcMain.handle("${name}"`);
    assert.ok(start !== -1, name + " handler exists");
    const end = main.indexOf("});", start);
    const body = main.slice(start, end);
    assert.ok(body.includes("useCustomNameTagTemplate"), name + " accepts the flag");
    assert.ok(body.includes("customNameTagTemplate"), name + " accepts the template");
    return body;
  };
  handlerKeys("widget-settings:set");
  handlerKeys("contacts-widgets:set");

  // widgetSettingsPayload returns both keys.
  const pay = main.slice(main.indexOf("function widgetSettingsPayload()"), main.indexOf("\n}", main.indexOf("function widgetSettingsPayload()")) + 2);
  assert.ok(pay.includes("useCustomNameTagTemplate: widgetSettings.useCustomNameTagTemplate === true"));
  assert.ok(pay.includes("customNameTagTemplate: String(widgetSettings.customNameTagTemplate"));

  // selectedFieldKeys adds template keys only when the flag is on.
  const sfk = main.slice(main.indexOf("function selectedFieldKeys()"), main.indexOf("\n}", main.indexOf("function selectedFieldKeys()")) + 2);
  assert.ok(sfk.includes("useCustomNameTagTemplate === true"), "selectedFieldKeys gates on the flag");
  assert.ok(sfk.includes("citizenTemplateFieldKeys("), "selectedFieldKeys collects template keys");

  // wantRep counts the template.
  assert.ok(main.includes("|| customTemplateRepNeeded();"), "wantRep counts the template");

  // No template-driven innerHTML anywhere in main.js.
  assert.ok(!/innerHTML[^;]*customNameTagTemplate/.test(main), "no innerHTML from the template");
  console.log("main.js wiring gates: ok");
}

// --- Source gates: overlay.js keepLineBreaks pass-through ----------------
{
  const overlay = read("src/renderer/overlay.js");
  assert.ok(overlay.includes("useCustomNameTagTemplate: s.useCustomNameTagTemplate === true"), "overlay stores the flag");
  assert.ok(overlay.includes("keepLineBreaks: widgetCfg.useCustomNameTagTemplate === true"), "overlay passes keepLineBreaks");
  // Standard mode unchanged: the join still happens in the package default.
  assert.ok(overlay.includes("layout: s.layout === \"inline\" ? \"inline\" : \"stacked\""), "overlay layout default kept");
  console.log("overlay.js keepLineBreaks gate: ok");
}

// --- Source gates: settings UI (textContent only, no innerHTML) ----------
{
  const picker = read("src/renderer/contacts-widget-picker.js");
  const html = read("src/renderer/settings.html");
  assert.ok(html.includes("cw-template-enabled"), "settings.html has the template checkbox");
  assert.ok(html.includes("cw-template-text"), "settings.html has the template textarea");
  assert.ok(html.includes("cw-template-preview"), "settings.html has the preview element");
  // The picker saves both keys through widget-settings:set.
  assert.ok(picker.includes("useCustomNameTagTemplate: templateBox ? templateBox.checked === true : useCustomNameTagTemplate"), "picker sends the flag");
  assert.ok(picker.includes("customNameTagTemplate: templateText ? String(templateText.value) : customNameTagTemplate"), "picker sends the template");
  // The preview uses textContent only; no innerHTML in the picker at all.
  assert.ok(picker.includes("templatePreview.textContent"), "preview uses textContent");
  assert.ok(!/\.innerHTML\s*=/.test(picker), "picker never assigns innerHTML");
  // CSP of the settings page is untouched (script-src 'self').
  assert.ok(html.includes("script-src 'self'"), "settings CSP kept");
  console.log("settings UI gates: ok");
}

console.log("# done test_hud49_nametag_template.js");