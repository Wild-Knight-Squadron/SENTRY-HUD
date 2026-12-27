// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: contacts widget settings model (HUD-3 + v0.1.6 issue #26).
 *
 * Pure module, no Electron, no network: normalizes the persisted settings
 * for the in-game name tags and the field picker. The field catalog comes
 * from src/shared/field-catalog.js (issue #25); legacy nameplate ids stay
 * valid through the catalog aliases so saved 0.1.5 settings keep working.
 *
 * Persisted shape (settings.json):
 * {
 *   contactsWidgets: {
 *     enabled: true,
 *     fields: ["mainOrg"],          // ordered catalog keys or legacy ids
 *     layout: "stacked"|"inline",
 *     anchor: "right",
 *     gapPx: 4,
 *     showPlayerAvatar: false,
 *     showMainOrgAvatar: false,
 *     avatarScalePct: 100,          // SENTRY-HUD-Source#42: 25..200
 *     showNameTagFieldLabels: false, // v0.1.6 issue #48: show "Main org: " etc. prefixes
 *     // v0.1.6 issue #49: advanced custom name-tag template. When the flag
 *     // is on and the template is non-blank, name-tag lines come from the
 *     // template instead of the field picker (both persist; garbage falls
 *     // back to false / "").
 *     useCustomNameTagTemplate: false,
 *     customNameTagTemplate: ""
 *   }
 * }
 */

"use strict";

const catalog = require("../shared/field-catalog.js");

const SETTINGS_KEY = "contactsWidgets";

const ANCHORS = ["top", "topLeft", "topRight", "left", "right", "bottom", "bottomLeft", "bottomRight"];
const DEFAULT_ANCHOR = "right";
const DEFAULT_LAYOUT = "stacked";
const DEFAULT_GAP_PX = 4;
const GAP_MIN = 0;
const GAP_MAX = 24;

// SENTRY-HUD-Source#42: avatar scale option. avatarScalePct is a persisted
// integer percent, default 100 (= the 42 px default avatar), allowed range
// 25..200 (about 11..84 px). Missing or garbage values fall back to 100.
const DEFAULT_AVATAR_SCALE_PCT = 100;
const AVATAR_SCALE_MIN = 25;
const AVATAR_SCALE_MAX = 200;
// The base player-tag avatar size in CSS px at 100% scale (matches the
// overlay-ui module default: 25% of the ~167 px intrinsic draw).
const AVATAR_BASE_PX = 42;

function normalizeAvatarScalePct(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_AVATAR_SCALE_PCT;
  return clamp(Math.trunc(n), AVATAR_SCALE_MIN, AVATAR_SCALE_MAX);
}

// round(42 * pct / 100) with the scale percent normalized first.
function avatarScaleToPx(pct) {
  return Math.round((AVATAR_BASE_PX * normalizeAvatarScalePct(pct)) / 100);
}

// Issue #49: the custom template is user free text. Cap the stored length
// and drop control characters other than \n and \t; keep the user's text
// otherwise exactly as typed (leading/trailing spaces, blank lines).
const TEMPLATE_MAX = 2000;

function normalizeTemplate(raw) {
  if (typeof raw !== "string") return "";
  // Normalize line endings, then drop control characters other than \n and
  // \t (C0 controls below space, DEL, and the C1 range). The user's text is
  // otherwise kept exactly as typed, including spaces and blank lines.
  let s = raw.replace(/\r\n?/g, "\n");
  let out = "";
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (ch === "\n" || ch === "\t") { out += ch; continue; }
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) continue;
    out += ch;
  }
  return out.slice(0, TEMPLATE_MAX);
}

// Group labels for the picker UI (issue #26). Order matches the catalog.
const GROUP_LABELS = Object.freeze({
  player: "Player",
  reputation: "Player reputation",
  intel: "Private intel",
  mainOrg: "Main org",
  affiliateOrgs: "Affiliate orgs",
  orgs: "Any org",
});

// Image keys are drawn via avatar toggles, not as text lines on the tag.
const IMAGE_KEYS = new Set(
  catalog.ENTRIES.filter((e) => e.type === "image").map((e) => e.key),
);

// The picker catalog: every non-image catalog entry, plus the legacy
// nameplate ids for settings that still store them. Image fields are
// controlled by the avatar toggles instead.
const FIELD_FIELDS = (() => {
  const out = [];
  const seen = new Set();
  for (const e of catalog.ENTRIES) {
    if (e.type === "image") continue;
    out.push({ id: e.key, label: e.label, group: e.group, type: e.type, auth: Boolean(e.auth), source: e.source });
    seen.add(e.key);
  }
  // Keep legacy ids selectable too so old settings round-trip visibly.
  for (const [id, mapped] of Object.entries(catalog.ALIASES)) {
    if (seen.has(id)) continue;
    const keys = Array.isArray(mapped) ? mapped : [mapped];
    const first = catalog.entryForKey(keys[0]);
    out.push({
      id,
      label: id === "mainOrg" ? "Main org"
        : id === "auxOrgs" ? "Other orgs"
        : id === "tags" ? "Top tags"
        : id === "reputation" ? "Reputation"
        : (first && first.label) || id,
      group: first ? first.group : "player",
      type: first ? first.type : "text",
      auth: false,
      source: "legacy-alias",
      legacy: true,
    });
  }
  return out;
})();

const FIELD_IDS = FIELD_FIELDS.map((f) => f.id);
const DEFAULT_FIELDS = ["mainOrg"];

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// Normalize one field list: drop unknown/duplicate/non-string/image entries,
// keep the given order. Accepts catalog keys and legacy aliases. Never throws.
function normalizeFields(list) {
  const src = Array.isArray(list) ? list : [];
  const out = [];
  for (const f of src) {
    if (typeof f !== "string") continue;
    const id = f.trim();
    if (!id) continue;
    if (!catalog.isKnown(id)) continue;
    // Image keys are toggles, not text lines.
    const resolved = catalog.resolveKeys(id);
    if (resolved.length && resolved.every((k) => IMAGE_KEYS.has(k))) continue;
    if (out.indexOf(id) !== -1) continue;
    out.push(id);
  }
  return out;
}

function normalizeContactsWidgets(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const layout = src.layout === "inline" ? "inline" : DEFAULT_LAYOUT;
  const anchor = ANCHORS.indexOf(src.anchor) !== -1 ? src.anchor : DEFAULT_ANCHOR;
  let gap = DEFAULT_GAP_PX;
  if (Number.isFinite(Number(src.gapPx))) {
    gap = clamp(Math.trunc(Number(src.gapPx)), GAP_MIN, GAP_MAX);
  }
  return {
    enabled: src.enabled !== false,
    fields: Array.isArray(src.fields) ? normalizeFields(src.fields) : DEFAULT_FIELDS.slice(),
    layout,
    anchor,
    gapPx: gap,
    showPlayerAvatar: src.showPlayerAvatar === true,
    showMainOrgAvatar: src.showMainOrgAvatar === true,
    avatarScalePct: normalizeAvatarScalePct(src.avatarScalePct),
    // Issue #48: one global checkbox for the field-name prefixes on the
    // name-tag lines ("Main org: ...", "Rank: ...", "Rep <score>"). Off by
    // default; only a literal true turns it on (garbage -> false).
    showNameTagFieldLabels: src.showNameTagFieldLabels === true,
    // Issue #49: the advanced custom name-tag template (default off; only
    // a literal true turns it on, garbage -> false / "").
    useCustomNameTagTemplate: src.useCustomNameTagTemplate === true,
    customNameTagTemplate: normalizeTemplate(src.customNameTagTemplate),
  };
}

function fromSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  return normalizeContactsWidgets(s[SETTINGS_KEY]);
}

// Selections the hydration layer should fetch for (fields + avatar toggles).
function selectionIds(widgets) {
  const w = widgets && typeof widgets === "object" ? widgets : {};
  const ids = Array.isArray(w.fields) ? w.fields.slice() : [];
  if (w.showPlayerAvatar === true) ids.push("player.avatar");
  if (w.showMainOrgAvatar === true) ids.push("mainOrg.avatar");
  return ids;
}

module.exports = {
  SETTINGS_KEY,
  ANCHORS,
  DEFAULT_ANCHOR,
  DEFAULT_LAYOUT,
  DEFAULT_GAP_PX,
  GAP_MIN,
  GAP_MAX,
  DEFAULT_AVATAR_SCALE_PCT,
  AVATAR_SCALE_MIN,
  AVATAR_SCALE_MAX,
  AVATAR_BASE_PX,
  normalizeAvatarScalePct,
  avatarScaleToPx,
  TEMPLATE_MAX,
  GROUP_LABELS,
  FIELD_FIELDS,
  FIELD_IDS,
  DEFAULT_FIELDS,
  IMAGE_KEYS,
  normalizeFields,
  normalizeTemplate,
  normalizeContactsWidgets,
  fromSettings,
  selectionIds,
};
