// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-3 (ticket 1414): settings store persistence tests.
 *
 * Tests src/main/settings-store.js against a real temp directory: load
 * defaults, patch persistence, normalization on write, reset, garbage file
 * recovery. Uses os.tmpdir() under the test runner's own temp space.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createSettingsStore } = require(path.join(__dirname, "..", "src", "main", "settings-store.js"));
const cs = require(path.join(__dirname, "..", "src", "main", "contacts-settings.js"));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sentry-hud-settings-"));

try {
  const store = createSettingsStore({ userDataPath: dir });

  // Fresh store: defaults.
  {
    const s = store.load();
    assert.deepStrictEqual(s[cs.SETTINGS_KEY], cs.normalizeContactsWidgets(null));
    assert.strictEqual(s[cs.SETTINGS_KEY].fields.length, 1);
    console.log("fresh defaults: ok");
  }

  // Patch persists and normalizes.
  {
    const s = store.patch({ fields: ["title", "mainOrg"], layout: "inline", gapPx: 99 });
    assert.deepStrictEqual(s[cs.SETTINGS_KEY].fields, ["title", "mainOrg"]);
    assert.strictEqual(s[cs.SETTINGS_KEY].layout, "inline");
    assert.strictEqual(s[cs.SETTINGS_KEY].gapPx, cs.GAP_MAX); // clamped
    // Reload from disk: same values.
    const s2 = store.load();
    assert.deepStrictEqual(s2[cs.SETTINGS_KEY].fields, ["title", "mainOrg"]);
    assert.strictEqual(s2[cs.SETTINGS_KEY].layout, "inline");
    console.log("patch persists: ok");
  }

  // Garbage patch values are ignored (block unchanged).
  {
    const before = store.load()[cs.SETTINGS_KEY];
    const after = store.patch({ fields: "nope", layout: 5, anchor: 7, gapPx: "x" });
    assert.deepStrictEqual(after[cs.SETTINGS_KEY], before);
    console.log("garbage patch ignored: ok");
  }

  // Reset returns to defaults.
  {
    const s = store.resetContactsWidgets();
    assert.deepStrictEqual(s[cs.SETTINGS_KEY], cs.normalizeContactsWidgets(null));
    const s2 = store.load();
    assert.deepStrictEqual(s2[cs.SETTINGS_KEY], cs.normalizeContactsWidgets(null));
    console.log("reset: ok");
  }

  // Garbage file on disk recovers to defaults.
  {
    fs.writeFileSync(store.file, "{not json", "utf8");
    const s = store.load();
    assert.deepStrictEqual(s[cs.SETTINGS_KEY], cs.normalizeContactsWidgets(null));
    console.log("garbage file recovery: ok");
  }

  // The file is valid JSON after a write.
  {
    store.patch({ enabled: false });
    const raw = JSON.parse(fs.readFileSync(store.file, "utf8"));
    assert.strictEqual(raw[cs.SETTINGS_KEY].enabled, false);
    console.log("file is valid json: ok");
  }
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("# done test_hud3_settings_store.js");
