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
 * HUD-7 (ticket 1418): the contacts book (CONTACTS_KEY) holds the locally
 * saved contacts (the lookup window's "Add to contacts" action). Plain
 * public identities only ({ type, id, name, addedAt }); no private data,
 * no tokens. loadContacts() returns the list; addContact() appends one
 * (dedupe by type+id, capped); removeContact() drops one.
 *
 * HUD-8 (ticket 1419): the filtered contact lists book
 * (contactLists.SETTINGS_KEY) holds the saved filtered lists through
 * contact-lists.js normalization on every write; loadLists() returns the
 * book, saveLists() replaces it (garbage falls back to defaults).
 *
 * HUD-5 (ticket 1416): the account book (authSession.AUTH_KEY) holds ONLY
 * the sign-in method, the display handle and the safeStorage ciphertext
 * (authEnc) - never a plain-text token or key. loadAuth() returns the book;
 * saveAuth() replaces it; clearAuth() removes it. The store itself never
 * decrypts (only the main process holds safeStorage).
 *
 * deps: { userDataPath: string, now() } - both injectable for tests.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const contactsSettings = require("./contacts-settings");
const widgetPositions = require("./widget-positions");
// Issue #43: the overlay layout block (tag offset/scale + list sizes)
// edited in the control window's Overlay Layout editor.
const overlayLayout = require("./overlay-layout");
const contactLists = require("./contact-lists");
const listTable = require("../shared/list-table.js");
const OBSERVED_TABLE_KEY = "observedTable";

// Issue #45: the grouped-lists options. Two booleans, both enabled by
// default: collapsedGroupNewPlayerPeek (temporarily show a new player
// under a collapsed group for 10 seconds) and collapsedGroupFlashNewPlayer
// (flash that temporary row). Kept in their own settings key, outside the
// per-list book, so saving lists never resets them.
const GROUPED_LISTS_KEY = "groupedLists";

function normalizeGroupedListsOptions(v) {
  const s = v && typeof v === "object" ? v : {};
  // A real boolean false turns an option off; anything missing or junk
  // falls back to the enabled default (true).
  return {
    collapsedGroupNewPlayerPeek: s.collapsedGroupNewPlayerPeek === false ? false : true,
    collapsedGroupFlashNewPlayer: s.collapsedGroupFlashNewPlayer === false ? false : true,
  };
}
const authSession = require("./auth-session");
const overlayVisibility = require("./overlay-visibility");
const windowMemory = require("./window-memory");

// HUD-7: the local contacts book. Capped so a stray write loop cannot grow
// the file without bound.
const CONTACTS_KEY = "contacts";
const CONTACTS_MAX = 200;

// Issue #16: the remembered Star Citizen window pick. Only the normalized
// match key ({ name, id, rememberedAt }) is stored; garbage -> null.
const REMEMBERED_WINDOW_KEY = "rememberedWindow";

function normalizeContactEntry(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  const type = e.type === "org" ? "org" : e.type === "citizen" ? "citizen" : "";
  const id = String(e.id == null ? "" : e.id).trim();
  if (!type || !id) return null;
  return {
    type,
    id: id.slice(0, 96),
    name: String(e.name == null ? "" : e.name).trim().slice(0, 96),
    addedAt: Number.isFinite(Number(e.addedAt)) ? Number(e.addedAt) : 0,
  };
}

function normalizeContacts(list) {
  const src = Array.isArray(list) ? list : [];
  const out = [];
  const seen = new Set();
  for (const raw of src) {
    const e = normalizeContactEntry(raw);
    if (!e) continue;
    const key = `${e.type}/${e.id.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
    if (out.length >= CONTACTS_MAX) break;
  }
  return out;
}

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

  // Full settings object with the normalized contacts widget block, the
  // normalized widget positions book and the normalized filtered-lists book.
  function load() {
    const raw = readRaw();
    const out = { ...raw };
    out[contactsSettings.SETTINGS_KEY] = contactsSettings.normalizeContactsWidgets(
      raw[contactsSettings.SETTINGS_KEY],
    );
    out[widgetPositions.POSITIONS_KEY] = widgetPositions.normalizePositions(
      raw[widgetPositions.POSITIONS_KEY],
    );
    out[contactLists.SETTINGS_KEY] = contactLists.normalizeContactLists(raw[contactLists.SETTINGS_KEY]);
    // Issue #43: the overlay layout block (garbage -> defaults).
    out[overlayLayout.LAYOUT_KEY] = overlayLayout.normalizeOverlayLayout(raw[overlayLayout.LAYOUT_KEY]);
    // HUD-13: the keep-visible choice persists as a real boolean only.
    out[overlayVisibility.KEEP_VISIBLE_KEY] = overlayVisibility.normalizeKeepOverlayVisible(
      raw[overlayVisibility.KEEP_VISIBLE_KEY],
    );
    // Issue #16: the remembered window pick (a name/id match key only, never
    // a capture token). Garbage falls back to null so the HUD asks once.
    out[REMEMBERED_WINDOW_KEY] = windowMemory.normalizeRemembered(raw[REMEMBERED_WINDOW_KEY]);
    // Issue #45: the grouped-lists options (both default on).
    out[GROUPED_LISTS_KEY] = normalizeGroupedListsOptions(raw[GROUPED_LISTS_KEY]);
    return out;
  }

  // Apply a partial patch (only known keys survive) and persist. Returns
  // the full settings object after the write. v0.1.6 (issues #48/#49):
  // the contacts widget block accepts BOTH the flat shape (what
  // widget-settings:set sends) and the nested { contactsWidgets: {...} }
  // shape (what contacts-widgets:set sends), and every key it recognizes
  // persists - including the avatar toggles, the field-label checkbox,
  // the field list and the #49 custom-template keys, which used to be
  // dropped. A patch that does not mention a key leaves the stored value
  // unchanged (merge-then-normalize, single write).
  function patch(p) {
    const next = load();
    const src = p && typeof p === "object" ? p : {};
    const nested = src[contactsSettings.SETTINGS_KEY] && typeof src[contactsSettings.SETTINGS_KEY] === "object"
      ? src[contactsSettings.SETTINGS_KEY]
      : null;
    const cwPatch = {};
    const take = (key, ok) => {
      if (nested && Object.hasOwn(nested, key) && ok(nested[key])) { cwPatch[key] = nested[key]; return; }
      if (Object.hasOwn(src, key) && ok(src[key])) { cwPatch[key] = src[key]; }
    };
    take("enabled", (v) => typeof v === "boolean");
    take("fields", (v) => Array.isArray(v));
    take("layout", (v) => v === "inline" || v === "stacked");
    take("anchor", (v) => typeof v === "string");
    take("gapPx", (v) => Number.isFinite(Number(v)));
    take("showPlayerAvatar", (v) => typeof v === "boolean");
    take("showMainOrgAvatar", (v) => typeof v === "boolean");
    // SENTRY-HUD-Source#42: avatar scale percent; issue #48: the
    // field-label checkbox. Both survive flat and nested patches.
    take("avatarScalePct", (v) => Number.isFinite(Number(v)));
    take("showNameTagFieldLabels", (v) => typeof v === "boolean");
    // Issue #49: the advanced custom name-tag template keys.
    take("useCustomNameTagTemplate", (v) => typeof v === "boolean");
    take("customNameTagTemplate", (v) => typeof v === "string");
    if (Object.keys(cwPatch).length > 0) {
      next[contactsSettings.SETTINGS_KEY] = contactsSettings.normalizeContactsWidgets({
        ...next[contactsSettings.SETTINGS_KEY],
        ...cwPatch,
      });
    }
    // HUD-4 correction: the positions book ({ id -> {x, y} }, 0..1
    // fractions). Only well-formed entries survive; a drag payload with
    // junk coordinates is ignored (the book is never corrupted).
    if (src[widgetPositions.POSITIONS_KEY] && typeof src[widgetPositions.POSITIONS_KEY] === "object") {
      const merged = { ...next[widgetPositions.POSITIONS_KEY] };
      const rawBook = src[widgetPositions.POSITIONS_KEY];
      for (const key of Object.keys(rawBook)) {
        const entry = widgetPositions.normalizePositionEntry({ id: key, x: rawBook[key] && rawBook[key].x, y: rawBook[key] && rawBook[key].y, wPct: rawBook[key] && rawBook[key].wPct, hPct: rawBook[key] && rawBook[key].hPct });
        if (entry) {
          merged[entry.id] = entry.wPct !== undefined
            ? { x: entry.x, y: entry.y, wPct: entry.wPct, hPct: entry.hPct }
            : { x: entry.x, y: entry.y };
        }
      }
      next[widgetPositions.POSITIONS_KEY] = widgetPositions.normalizePositions(merged);
    }
    // Issue #43: a partial overlay-layout patch (only the known keys of
    // the block are applied; the result is normalized as a unit).
    if (src[overlayLayout.LAYOUT_KEY] && typeof src[overlayLayout.LAYOUT_KEY] === "object") {
      next[overlayLayout.LAYOUT_KEY] = overlayLayout.applyPatch(
        next[overlayLayout.LAYOUT_KEY],
        src[overlayLayout.LAYOUT_KEY],
      );
    }
    writeRaw(next);
    return next;
  }

  // HUD-4 correction: store one dragged widget position. Validates the
  // entry, merges it into the book, persists. Returns the normalized book
  // after the write, or null when the entry was junk (nothing stored).
  function setPosition(id, x, y, size) {
    const entry = widgetPositions.normalizePositionEntry({ id, x, y, wPct: size && size.wPct, hPct: size && size.hPct });
    if (!entry) return null;
    const next = load();
    const book = { ...next[widgetPositions.POSITIONS_KEY] };
    book[entry.id] = entry.wPct !== undefined
      ? { x: entry.x, y: entry.y, wPct: entry.wPct, hPct: entry.hPct }
      : { x: entry.x, y: entry.y };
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

  // Issue #43: load / partial-patch / reset the overlay layout block.
  function loadOverlayLayout() {
    return overlayLayout.fromSettings(readRaw());
  }

  function patchOverlayLayout(patch) {
    const next = load();
    next[overlayLayout.LAYOUT_KEY] = overlayLayout.applyPatch(
      next[overlayLayout.LAYOUT_KEY],
      patch,
    );
    writeRaw(next);
    return next[overlayLayout.LAYOUT_KEY];
  }

  function resetOverlayLayout() {
    const next = load();
    next[overlayLayout.LAYOUT_KEY] = overlayLayout.defaults();
    writeRaw(next);
    return next[overlayLayout.LAYOUT_KEY];
  }

  // --- HUD-7: contacts book (public identities only) ---
  function loadContacts() {
    const raw = readRaw();
    return normalizeContacts(raw[CONTACTS_KEY]);
  }

  // Save one contact. Returns { ok, contacts, message }.
  function addContact(entry) {
    const e = normalizeContactEntry(entry);
    if (!e) return { ok: false, contacts: loadContacts(), message: "Not a valid contact." };
    const list = loadContacts();
    const key = `${e.type}/${e.id.toLowerCase()}`;
    const at = list.findIndex((c) => `${c.type}/${c.id.toLowerCase()}` === key);
    if (at !== -1) return { ok: true, contacts: list, message: "Already in contacts." };
    list.push(e);
    while (list.length > CONTACTS_MAX) list.shift();
    const next = load();
    next[CONTACTS_KEY] = list;
    writeRaw(next);
    return { ok: true, contacts: list, message: "Saved to contacts." };
  }

  function removeContact(type, id) {
    const key = `${type === "org" ? "org" : "citizen"}/${String(id == null ? "" : id).trim().toLowerCase()}`;
    const list = loadContacts().filter((c) => `${c.type}/${c.id.toLowerCase()}` !== key);
    const next = load();
    next[CONTACTS_KEY] = list;
    writeRaw(next);
    return { ok: true, contacts: list };
  }

  // --- HUD-8: filtered contact lists book (contact-lists.js) ---
  function loadLists() {
    const raw = readRaw();
    return contactLists.normalizeContactLists(raw[contactLists.SETTINGS_KEY]);
  }

  // Replace the whole book (normalized as a unit; an invalid list set
  // falls back to the defaults). Returns the book after the write.
  function saveLists(book) {
    const next = load();
    next[contactLists.SETTINGS_KEY] = contactLists.normalizeContactLists(book);
    writeRaw(next);
    return next[contactLists.SETTINGS_KEY];
  }

  // v0.1.6 (issue #27): Observed Players table columns (control window).
  // Kept apart from the lists book so saving the lists never resets them.
  function loadObservedTable() {
    const raw = readRaw();
    return listTable.normalizeObservedTable(raw[OBSERVED_TABLE_KEY]);
  }

  function saveObservedTable(value) {
    const next = load();
    next[OBSERVED_TABLE_KEY] = listTable.normalizeObservedTable(value);
    writeRaw(next);
    return next[OBSERVED_TABLE_KEY];
  }

  // HUD-13: persist the "Keep overlay visible even when Star Citizen is
  // not detected" choice. Only a real boolean survives; anything else is
  // stored as false. Returns the full settings object after the write.
  function setKeepOverlayVisible(enabled) {
    const next = load();
    next[overlayVisibility.KEEP_VISIBLE_KEY] = overlayVisibility.normalizeKeepOverlayVisible(enabled);
    writeRaw(next);
    return next;
  }

  // --- Issue #16: the remembered window pick (ask once, remember across launches) ---
  function loadRememberedWindow() {
    const raw = readRaw();
    return windowMemory.normalizeRemembered(raw[REMEMBERED_WINDOW_KEY]);
  }

  function saveRememberedWindow(entry) {
    const pick = windowMemory.normalizeRememberedWindow(entry);
    const next = load();
    if (pick) next[REMEMBERED_WINDOW_KEY] = pick;
    else delete next[REMEMBERED_WINDOW_KEY];
    writeRaw(next);
    return pick;
  }

  function clearRememberedWindow() {
    return saveRememberedWindow(null);
  }

  // --- Issue #45: grouped-lists options (two booleans, default on) ---
  function loadGroupedLists() {
    const raw = readRaw();
    return normalizeGroupedListsOptions(raw[GROUPED_LISTS_KEY]);
  }

  function saveGroupedLists(opts) {
    const next = load();
    next[GROUPED_LISTS_KEY] = normalizeGroupedListsOptions(opts);
    writeRaw(next);
    return next[GROUPED_LISTS_KEY];
  }

  // --- HUD-5: account book (method/handle + safeStorage ciphertext only) ---
  function loadAuth() {
    const raw = readRaw();
    const book = raw[authSession.AUTH_KEY];
    return book && typeof book === "object" ? book : null;
  }

  function saveAuth(book) {
    const next = load();
    const b = book && typeof book === "object" ? book : {};
    next[authSession.AUTH_KEY] = {
      method: authSession.normalizeMethod(b.method),
      handle: authSession.isHandle(b.handle) ? String(b.handle) : "",
      ...(b.authEnc ? { authEnc: String(b.authEnc) } : {}),
    };
    writeRaw(next);
    return next;
  }

  function clearAuth() {
    const next = load();
    delete next[authSession.AUTH_KEY];
    writeRaw(next);
    return next;
  }

  return {
    load, patch, setPosition, resetContactsWidgets, loadAuth, saveAuth, clearAuth,
    loadContacts, addContact, removeContact, loadLists, saveLists, setKeepOverlayVisible, file,
    loadRememberedWindow, saveRememberedWindow, clearRememberedWindow,
    loadObservedTable, saveObservedTable,
    loadOverlayLayout, patchOverlayLayout, resetOverlayLayout,
    loadGroupedLists, saveGroupedLists,
  };
}

module.exports = {
  createSettingsStore, normalizeContactEntry, normalizeContacts,
  CONTACTS_KEY, CONTACTS_MAX, GROUPED_LISTS_KEY, normalizeGroupedListsOptions,
};
