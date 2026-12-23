// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: persisted settings store (HUD-3, ticket 1414).
 *
 * Pure CommonJS module, no Electron: the control window's settings live in
 * one JSON file under app.getPath("userData"). The contacts widget block
 * (contactsSettings.SETTINGS_KEY) is normalized through contacts-settings.js
 * on every write, so a garbage file or a partial patch can never store an
 * invalid block.
 *
 * deps: { userDataPath: string, now() } - both injectable for tests.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const contactsSettings = require("./contacts-settings");

function createSettingsStore(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const dir = String(d.userDataPath || "");
  if (!dir) throw new Error("settings store needs userDataPath");
  const file = path.join(dir, "sentry-hud-settings.json");

  function readRaw() {
    try {
      const text = fs.readFileSync(file, "utf8");
      const data = JSON.parse(text);
      return data && typeof data === "object" ? data : {};
    } catch {
      return {};
    }
  }

  function writeRaw(data) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8");
  }

  // Full settings object with the normalized contacts widget block.
  function load() {
    const raw = readRaw();
    const out = { ...raw };
    out[contactsSettings.SETTINGS_KEY] = contactsSettings.normalizeContactsWidgets(
      raw[contactsSettings.SETTINGS_KEY],
    );
    return out;
  }

  // Apply a partial patch (only known keys survive) and persist. Returns
  // the full settings object after the write.
  function patch(p) {
    const next = load();
    const src = p && typeof p === "object" ? p : {};
    if (typeof src.enabled === "boolean" || Array.isArray(src.fields)
      || src.layout === "inline" || src.layout === "stacked"
      || typeof src.anchor === "string" || Number.isFinite(Number(src.gapPx))) {
      next[contactsSettings.SETTINGS_KEY] = contactsSettings.normalizeContactsWidgets({
        ...next[contactsSettings.SETTINGS_KEY],
        ...(typeof src.enabled === "boolean" ? { enabled: src.enabled } : {}),
        ...(Array.isArray(src.fields) ? { fields: src.fields } : {}),
        ...(src.layout === "inline" || src.layout === "stacked" ? { layout: src.layout } : {}),
        ...(typeof src.anchor === "string" ? { anchor: src.anchor } : {}),
        ...(Number.isFinite(Number(src.gapPx)) ? { gapPx: src.gapPx } : {}),
      });
    }
    writeRaw(next);
    return next;
  }

  // Reset the contacts widget block to defaults (field picker reset).
  function resetContactsWidgets() {
    const next = load();
    next[contactsSettings.SETTINGS_KEY] = contactsSettings.normalizeContactsWidgets(null);
    writeRaw(next);
    return next;
  }

  return { load, patch, resetContactsWidgets, file };
}

module.exports = { createSettingsStore };
