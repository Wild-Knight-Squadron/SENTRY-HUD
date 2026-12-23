// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: contacts widget settings model (HUD-3, ticket 1414).
 *
 * Pure module, no Electron, no network: normalizes the persisted settings
 * for the in-game name tags and the field picker, and is the single place
 * the defaults live. The field picker's field list (FIELD_FIELDS) is the
 * documented extension point: reputation and tags fields slot in here when
 * the public reputation work lands (a later series step); today only the
 * public citizen fields the API really returns are listed.
 *
 * Persisted shape (settings.json):
 * {
 *   contactsWidgets: {
 *     enabled: true,
 *     fields: ["mainOrg"],          // ordered, shown on the tag
 *     layout: "stacked"|"inline",
 *     anchor: "right",              // one of ANCHORS (eight)
 *     gapPx: 4                      // 0..24
 *   }
 * }
 */

"use strict";

const SETTINGS_KEY = "contactsWidgets";

// Eight anchors (same semantics as SENTRY Overlay name tags: the anchor
// places the name box around the detected point; the info block sits on
// the right and falls back to the left when the right side is out of host).
const ANCHORS = ["top", "topLeft", "topRight", "left", "right", "bottom", "bottomLeft", "bottomRight"];
const DEFAULT_ANCHOR = "right";
const DEFAULT_LAYOUT = "stacked";
const DEFAULT_GAP_PX = 4;
const GAP_MIN = 0;
const GAP_MAX = 24;

// The field picker catalog: every field the public citizen lookup really
// returns (GET /api/v1/citizens/{handle}, public SENTRY-API OpenAPI).
// Extension point: reputation/tags fields are appended here (and mapped in
// src/renderer/citizen-fields.js) when that work lands; nothing else needs
// to change. Fields with no data on a record are skipped at render time.
const FIELD_FIELDS = [
  { id: "mainOrg", label: "Main org", source: "memberships" },
  { id: "auxOrgs", label: "Other orgs", source: "memberships" },
  { id: "title", label: "Title", source: "profile" },
  { id: "enlisted", label: "Enlisted", source: "profile" },
  { id: "location", label: "Location", source: "profile" },
  { id: "fluency", label: "Fluency", source: "profile" },
  // HUD-6 (ticket 1417): the public reputation extension point. These two
  // fields are fed from the public reputation view (GET /api/v1/public/
  // reputation/citizens/{handle}) carried on the tag payload as repView;
  // when the API does not return them (flag off, not live) the tag simply
  // shows no reputation line - basic lookups never depend on this.
  { id: "reputation", label: "Reputation", source: "reputation" },
  { id: "tags", label: "Top tags", source: "reputation" },
];
const FIELD_IDS = FIELD_FIELDS.map((f) => f.id);
const DEFAULT_FIELDS = ["mainOrg"];

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// Normalize one field list: drop unknown/duplicate/non-string entries,
// keep the given order. Never throws.
function normalizeFields(list) {
  const src = Array.isArray(list) ? list : [];
  const out = [];
  for (const f of src) {
    if (typeof f !== "string") continue;
    if (FIELD_IDS.indexOf(f) === -1) continue;
    if (out.indexOf(f) !== -1) continue;
    out.push(f);
  }
  return out;
}

// Normalize the persisted block. Missing key or garbage -> defaults.
// An explicit empty fields list is respected (the user cleared it).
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
  };
}

// Read the block out of a full settings object (missing -> defaults).
function fromSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  return normalizeContactsWidgets(s[SETTINGS_KEY]);
}

module.exports = {
  SETTINGS_KEY,
  ANCHORS,
  DEFAULT_ANCHOR,
  DEFAULT_LAYOUT,
  DEFAULT_GAP_PX,
  GAP_MIN,
  GAP_MAX,
  FIELD_FIELDS,
  FIELD_IDS,
  DEFAULT_FIELDS,
  normalizeFields,
  normalizeContactsWidgets,
  fromSettings,
};
