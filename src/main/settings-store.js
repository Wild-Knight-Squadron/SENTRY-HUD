// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: persisted settings store (HUD-3, ticket 1414).
 *
 * Pure CommonJS module, no Electron: the control window's settings live in
 * one JSON file under app.getPath("userData"). The contacts widget block
 * (contactsSettings.SETTINGS_KEY) is normalized through contacts-settings.js
 * on every write, so a garbage file or a partial patch can never store an
 * invalid block. The widget positions book (widgetPositions.POSITIONS_KEY,
 * HUD-4 correction) is normalized through widget-positions.js the same way.
 *
 * deps: { userDataPath: string, now() } - both injectable for tests.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const contactsSettings = require("./contacts-settings");
const widgetPositions = require("./widget-positions");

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

  // Full settings object with the normalized contacts widget block and the
  // normalized widget positions book.
  function load() {
    const raw = readRaw();
    const out = { ...raw };
    out[contactsSettings.SETTINGS_KEY] = contactsSettings.normalizeContactsWidgets(
      raw[contactsSettings.SETTINGS_KEY],
    );
    out[widgetPositions.POSITIONS_KEY] = widgetPositions.normalizePositions(
      raw[widgetPositions.POSITIONS_KEY],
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
    // HUD-4 correction: the positions book ({ id -> {x, y} }, 0..1
    // fractions). Only well-formed entries survive; a drag payload with
    // junk coordinates is ignored (the book is never corrupted).
    if (src[widgetPositions.POSITIONS_KEY] && typeof src[widgetPositions.POSITIONS_KEY] === "object") {
      const merged = { ...next[widgetPositions.POSITIONS_KEY] };
      const rawBook = src[widgetPositions.POSITIONS_KEY];
      for (const key of Object.keys(rawBook)) {
        const entry = widgetPositions.normalizePositionEntry({ id: key, x: rawBook[key] && rawBook[key].x, y: rawBook[key] && rawBook[key].y });
        if (entry) merged[entry.id] = { x: entry.x, y: entry.y };
      }
      next[widgetPositions.POSITIONS_KEY] = widgetPositions.normalizePositions(merged);
    }
    writeRaw(next);
    return next;
  }

  // HUD-4 correction: store one dragged widget position. Validates the
  // entry, merges it into the book, persists. Returns the normalized book
  // after the write, or null when the entry was junk (nothing stored).
  function setPosition(id, x, y) {
    const entry = widgetPositions.normalizePositionEntry({ id, x, y });
    if (!entry) return null;
    const next = load();
    const book = { ...next[widgetPositions.POSITIONS_KEY] };
    book[entry.id] = { x: entry.x, y: entry.y };
    next[widgetPositions.POSITIONS_KEY] = widgetPositions.normalizePositions(book);
    writeRaw(next);
    return next[widgetPositions.POSITIONS_KEY];
  }

  // Reset the contacts widget block and the positions book to defaults
  // (field picker reset; the arrangement is cleared with it).
  function resetContactsWidgets() {
    const next = load();
    next[contactsSettings.SETTINGS_KEY] = contactsSettings.normalizeContactsWidgets(null);
    next[widgetPositions.POSITIONS_KEY] = widgetPositions.normalizePositions(null);
    writeRaw(next);
    return next;
  }

  return { load, patch, setPosition, resetContactsWidgets, file };
}

module.exports = { createSettingsStore };
