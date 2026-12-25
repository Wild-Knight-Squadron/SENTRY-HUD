// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: filtered contact lists (HUD-8, ticket 1419).
 *
 * Pure CommonJS module, no Electron, no network: the persisted shape of the
 * saved filtered lists plus the view/filter evaluation, ported from
 * SENTRY Overlay's contact view model (src/renderer/contact-views.js) and
 * its cross-view filter design (Overlay ticket 1408, branch
 * overlay-dev/t1408-cross-view-filter):
 *
 * - a list is { id, name, filters, crossView, fields, limit, sort, dir,
 *   show }; filters are groups of rules (join all/any), rules are
 *   { f, op, value } over the row fields (handle, org, rep, conduct,
 *   playstyle),
 * - an invalid list is dropped as a UNIT (never partially: dropping one
 *   predicate could expand a restricted list into everyone),
 * - the cross-view rule is { mode: "off" | "in" | "notIn", target: "" |
 *   "*" | <listId> }: "in" includes players that ARE on one other list or
 *   on ALL other lists (target "*"), "notIn" includes the players that are
 *   NOT on them. Every cross-view rule is evaluated against the OTHER
 *   lists' BASE memberships (their own rules only), so references can
 *   cycle and stay order-independent (cycle-safe, 1408 design).
 *
 * The persisted shape (settings.json):
 * {
 *   contactLists: {
 *     lists: [ ...normalized lists... ],
 *     selected: "<listId>" | ""
 *   }
 * }
 */

"use strict";

const SETTINGS_KEY = "contactLists";

// Observed-name fall-off choices (minutes, 1 min to 1 hour) and overlay list
// widget layout modes (one widget per filter list vs one combined widget).
const FALL_OFF_STEPS_MINUTES = Object.freeze([1, 2, 5, 10, 15, 30, 45, 60]);
const DEFAULT_FALL_OFF_MINUTES = 10;
const FALL_OFF_MIN_MINUTES = 1;
const FALL_OFF_MAX_MINUTES = 60;
const OVERLAY_LIST_LAYOUTS = Object.freeze(["per-list", "combined"]);

function normalizeFallOffMinutes(value, fallback) {
  const def = Number.isFinite(Number(fallback))
    ? Math.max(FALL_OFF_MIN_MINUTES, Math.min(FALL_OFF_MAX_MINUTES, Math.round(Number(fallback))))
    : DEFAULT_FALL_OFF_MINUTES;
  if (value === null || value === undefined || value === "") return def;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return def;
  return Math.max(FALL_OFF_MIN_MINUTES, Math.min(FALL_OFF_MAX_MINUTES, n));
}

function normalizeOverlayLayout(value) {
  return value === "combined" ? "combined" : "per-list";
}

// The row fields a rule can test. Same labels as SENTRY Overlay's
// contact-views props where the field exists there; reputation, conduct
// and playstyle come from the public reputation view (HUD-6 extension
// point) and are null on rows whose reputation is not available yet.
const PROPS = {
  handle: ["Handle", "text"],
  org: ["Main org", "text"],
  rep: ["Reputation", "num"],
  conduct: ["Conduct tags", "set"],
  playstyle: ["Playstyle tags", "set"],
};

const OPS = {
  text: { eq: "is", neq: "is not", contains: "contains", lacks: "excludes", one: "is one of" },
  num: { gt: "above", gte: "at least", lt: "below", lte: "at most", eq: "equals", neq: "not equal" },
  set: { has: "has", miss: "lacks", one: "has any of", every: "has all of" },
};

function testOps(f) {
  return { ...OPS[PROPS[f][1]], known: "has a value", unknown: "is unknown" };
}

function defaultValue(f) {
  return ({ rep: "50" })[f] || "";
}

function rule(f = "handle", op = Object.keys(testOps(f))[0], value = defaultValue(f)) {
  return { f, op, value };
}

function group(join = "all", ...items) {
  return { join, items };
}

function baseList(id, name, filters, fields, show = false, fallOffMinutes = DEFAULT_FALL_OFF_MINUTES) {
  return {
    id,
    name,
    filters,
    fields,
    show,
    limit: 8,
    sort: "handle",
    dir: "asc",
    fallOffMinutes: normalizeFallOffMinutes(fallOffMinutes, DEFAULT_FALL_OFF_MINUTES),
  };
}

// Defaults: two starter lists, same shape as the Overlay defaults but with
// the HUD's public fields only.
function defaults() {
  return {
    lists: [
      baseList("friends", "Friends", group("any", rule("rep", "gte", "50")), ["org", "rep"], true, DEFAULT_FALL_OFF_MINUTES),
      baseList("watch", "Watchlist", group("any", rule("rep", "lt", "30")), ["org", "rep", "conduct"], false, DEFAULT_FALL_OFF_MINUTES),
    ],
    selected: "",
    overlayLayout: "per-list",
    defaultFallOffMinutes: DEFAULT_FALL_OFF_MINUTES,
  };
}

function bounded(n, min, max, def) {
  return Number.isInteger(n) && n >= min && n <= max ? n : def;
}

// Cross-view rule: { mode: "off" | "in" | "notIn", target: "" | "*" |
// <listId> }. "" target with mode off is the only inactive form; a rule
// without a usable target goes inactive (target "" is kept only with
// mode off - an in/notIn rule needs "*" or a list id).
function normalizeCrossView(x) {
  const modes = { off: 0, in: 0, notIn: 0 };
  if (!x || typeof x !== "object" || typeof x.mode !== "string" || !Object.hasOwn(modes, x.mode)) {
    return { mode: "off", target: "" };
  }
  if (x.mode !== "off") {
    if (x.target === "*") return { mode: x.mode, target: "*" };
    if (typeof x.target === "string" && /^[a-z0-9_-]{1,64}$/i.test(x.target) && x.target.trim()) {
      return { mode: x.mode, target: x.target.trim() };
    }
    return { mode: "off", target: "" };
  }
  return { mode: "off", target: "" };
}

// Reject an invalid group as a unit (depth cap, 64-rule cap, known fields
// and operators, bounded values). Same rule as the Overlay's validGroup.
function validGroup(g, depth = 0, count = { n: 0 }) {
  if (depth > 5 || !g || !["all", "any"].includes(g.join) || !Array.isArray(g.items)
    || (depth > 0 && !g.items.length)) return false;
  return g.items.every((r) => r && ++count.n <= 64 && (r.items
    ? validGroup(r, depth + 1, count)
    : typeof r.f === "string"
      && Object.hasOwn(PROPS, r.f)
      && typeof r.op === "string"
      && Object.hasOwn(testOps(r.f), r.op)
      && typeof r.value === "string"
      && r.value.length <= 120
      && (["known", "unknown"].includes(r.op)
        || (r.value.trim() !== "" && (PROPS[r.f][1] !== "num" || Number.isFinite(Number(r.value)))))));
}

// Only the widget fields the public citizen lookup really returns (the
// HUD-3 catalog minus the reputation widget fields, which are filters
// here, not tag fields). v0.1.6 (issue #25): saved choices are validated
// through the shared field catalog, so legacy filter ids such as org,
// rep and conduct survive save/reload (they used to be wiped here).
const catalog = require("../shared/field-catalog.js");
const listTable = require("../shared/list-table.js");
// Expanded tables may show more rows than the compact list (issue #27).
const TABLE_LIMIT_DEFAULT = 20;
const TABLE_LIMIT_MAX = 24;
const LIST_FIELD_IDS = ["mainOrg", "auxOrgs", "title", "enlisted", "location", "fluency"];

function columns(arr) {
  const seen = new Set();
  const out = [];
  for (const f of Array.isArray(arr) ? arr : []) {
    if (typeof f !== "string") continue;
    const id = f.trim();
    if (!id || !catalog.isKnown(id)) continue;
    // Keep the saved id itself when it is a valid catalog key or known
    // alias (saved settings keep working unchanged); deduplicate by id.
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function normalizeList(v, defaultFallOff) {
  if (!v || typeof v !== "object"
    || typeof v.id !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(v.id)
    || typeof v.name !== "string" || !v.name.trim()
    || !validGroup(v.filters)) return null;
  return {
    id: v.id,
    name: v.name.trim().slice(0, 38),
    filters: v.filters,
    fields: columns(v.fields),
    show: v.show === true,
    limit: bounded(v.limit, 1, 12, 8),
    sort: typeof v.sort === "string" && Object.hasOwn(PROPS, v.sort) ? v.sort : "handle",
    dir: v.dir === "desc" ? "desc" : "asc",
    crossView: normalizeCrossView(v.crossView),
    fallOffMinutes: normalizeFallOffMinutes(v.fallOffMinutes, defaultFallOff),
    // v0.1.6 (issue #27): expanded table view, remembered per list.
    expanded: v.expanded === true,
    tableColumns: listTable.normalizeColumns(v.tableColumns),
    tableSort: listTable.normalizeSortKey(v.tableSort),
    tableDir: v.tableDir === "desc" ? "desc" : "asc",
    tableLimit: bounded(v.tableLimit, 1, TABLE_LIMIT_MAX, TABLE_LIMIT_DEFAULT),
    tablePlayerAvatar: v.tablePlayerAvatar === true,
    tableMainOrgAvatar: v.tableMainOrgAvatar === true,
  };
}

// Normalize the persisted block. Missing key or garbage -> defaults. An
// explicit empty lists array is respected as empty (the user cleared it);
// a corrupt/invalid list set falls back to the defaults as a unit.
function normalizeContactLists(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const defaultFallOffMinutes = normalizeFallOffMinutes(src.defaultFallOffMinutes, DEFAULT_FALL_OFF_MINUTES);
  const overlayLayout = normalizeOverlayLayout(src.overlayLayout);
  const ids = new Set();
  const lists = [];
  if (Array.isArray(src.lists)) {
    for (const v of src.lists.slice(0, 32)) {
      const list = normalizeList(v, defaultFallOffMinutes);
      if (!list || ids.has(list.id)) continue;
      ids.add(list.id);
      lists.push(list);
    }
  }
  return {
    lists: lists.length ? lists : defaults().lists,
    selected: ids.has(src.selected) ? src.selected : "",
    overlayLayout,
    defaultFallOffMinutes,
  };
}

// Read the block out of a full settings object (missing -> defaults).
function fromSettings(settings) {
  const s = settings && typeof settings === "object" ? settings : {};
  return normalizeContactLists(s[SETTINGS_KEY]);
}

// --- row evaluation ------------------------------------------------------

const empty = (x) => x == null || x === "" || (Array.isArray(x) && !x.length);
const low = (x) => String(x).trim().toLowerCase();

// One rule against one row. Reputation fields are null until the public
// reputation view answers for that handle: an "unknown" test passes, every
// other test fails (the row simply does not match yet). Never throws.
function matches(r, row) {
  try {
    if (r.items) {
      if (!r.items.length) return true;
      return r.join === "all"
        ? r.items.every((child) => matches(child, row))
        : r.items.some((child) => matches(child, row));
    }
    const x = row[r.f], n = low(r.value), op = r.op;
    if (op === "unknown") return empty(x);
    if (op === "known") return !empty(x);
    if (empty(x) || !n) return false;
    if (PROPS[r.f][1] === "num") {
      const a = Number(x), b = Number(n);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      return { gt: a > b, lt: a < b, gte: a >= b, lte: a <= b, eq: a === b, neq: a !== b }[op] === true;
    }
    const val = low(x);
    const terms = n.split(",").map(low).filter(Boolean);
    const all = Array.isArray(x) ? x.map(low) : [val];
    if (op === "one" || op === "every") {
      return !!terms.length && (op === "one" ? terms.some((t) => all.includes(t)) : terms.every((t) => all.includes(t)));
    }
    return {
      eq: val === n,
      neq: val !== n,
      contains: val.includes(n),
      lacks: !val.includes(n),
      has: all.includes(n),
      miss: !all.includes(n),
    }[op] === true;
  } catch {
    return false;
  }
}

// Base membership: the list's own rules only (no cross-view). This is the
// set every cross-view rule compares against, so references can cycle.
function include(list, row) {
  return matches(list.filters, row);
}

function baseIds(list, rows) {
  const set = new Set();
  for (const r of Array.isArray(rows) ? rows : []) if (include(list, r)) set.add(r.id);
  return set;
}

// The set a cross-view rule compares against: one other list's base
// membership, or the union of every other saved list's base membership.
// A missing target, a self-target and "*" with no other lists make the
// rule inactive (null): the list behaves as if crossView were off.
function crossSet(list, lists) {
  const cv = normalizeCrossView(list.crossView);
  if (cv.mode === "off" || !cv.target) return null;
  if (cv.target === "*") {
    if (!lists.some((o) => o.id !== list.id)) return null;
    const set = new Set();
    for (const o of lists) {
      if (o.id === list.id) continue;
      for (const id of baseIds(o, o.rows)) set.add(id);
    }
    return set;
  }
  const t = lists.find((o) => o.id === cv.target);
  return t && t.id !== list.id ? baseIds(t, t.rows) : null;
}

// One row against one list with the cross-view rule applied.
function includeIn(list, row, lists) {
  if (!include(list, row)) return false;
  const set = crossSet(list, lists);
  if (!set) return true;
  return list.crossView.mode === "in" ? set.has(row.id) : !set.has(row.id);
}

function bySort(list) {
  return (a, b) => {
    const x = a[list.sort], y = b[list.sort];
    if (empty(x) || empty(y)) return Number(empty(x)) - Number(empty(y));
    const dir = list.dir === "asc" ? 1 : -1;
    return dir * (PROPS[list.sort][1] === "num"
      ? x - y
      : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" }));
  };
}

function select(list, rows) {
  return (Array.isArray(rows) ? rows : []).filter((r) => include(list, r)).sort(bySort(list));
}

function selectIn(list, rows, lists) {
  return (Array.isArray(rows) ? rows : []).filter((r) => includeIn(list, r, lists)).sort(bySort(list));
}

// Attach one shared row list to every list (so each base set is computed
// once per evaluation, not per row).
function withRowLists(lists, rows) {
  return (Array.isArray(lists) ? lists : []).map((o) => ({ ...o, rows: Array.isArray(rows) ? rows : [] }));
}

// --- building rows from lookups ------------------------------------------

function orgSid(m) {
  return String((m && (m.organization_sid || m.sid)) || "").trim();
}

function isHiddenSid(sid) {
  return !sid || /^\[(HIDDEN|REDACTED)\]$/i.test(sid);
}

function isVisibleMembership(m) {
  return Boolean(m) && typeof m === "object"
    && m.visibility !== "hidden" && m.visibility !== "redacted";
}

// Main org from one citizen answer (same pick as the widget fields:
// first visible is_main, else first visible).
function mainOrgSid(record) {
  const rec = record && typeof record === "object" ? record : {};
  const list = []
    .concat(Array.isArray(rec.memberships) ? rec.memberships : [],
      Array.isArray(rec.profile && rec.profile.memberships) ? rec.profile.memberships : [])
    .filter((m) => isVisibleMembership(m) && !isHiddenSid(orgSid(m)));
  const main = list.find((m) => m.is_main) || list[0] || null;
  return main ? orgSid(main) : "";
}

// One filter row from a citizen answer + its public reputation view.
// rep/conduct/playstyle are null while the reputation view is unavailable
// (flag off, not live, or the lookup predates the feature): the
// reputation filters then simply never match this row, and every other
// filter keeps working.
function rowFromCitizen(handle, record, repView) {
  const h = String(handle == null ? "" : handle).trim();
  if (!h) return null;
  const rec = record && typeof record === "object" ? record : {};
  const rep = repView && typeof repView === "object" ? repView : null;
  const tagsOf = (kind) => {
    if (!rep || !Array.isArray(rep[kind])) return null;
    const out = rep[kind]
      .map((t) => String(typeof t === "string" ? t : (t && (t.label || t.tag_id)) || "").trim().toLowerCase())
      .filter(Boolean);
    return out.length ? out : [];
  };
  return {
    id: `p:${low(h)}`,
    kind: "Player",
    handle: h,
    org: mainOrgSid(rec) || "",
    rep: rep && rep.score !== null && rep.score !== undefined ? rep.score : null,
    conduct: tagsOf("conduct"),
    playstyle: tagsOf("playstyle"),
    repAvailable: Boolean(rep && (rep.score !== null && rep.score !== undefined || rep.quorumMet)),
  };
}

module.exports = {
  SETTINGS_KEY,
  FALL_OFF_STEPS_MINUTES,
  DEFAULT_FALL_OFF_MINUTES,
  OVERLAY_LIST_LAYOUTS,
  normalizeFallOffMinutes,
  normalizeOverlayLayout,
  TABLE_LIMIT_DEFAULT,
  TABLE_LIMIT_MAX,
  PROPS,
  OPS,
  LIST_FIELD_IDS,
  testOps,
  rule,
  group,
  baseList,
  defaults,
  normalizeContactLists,
  normalizeList,
  normalizeCrossView,
  fromSettings,
  validGroup,
  columns,
  matches,
  include,
  baseIds,
  crossSet,
  includeIn,
  select,
  selectIn,
  withRowLists,
  rowFromCitizen,
  mainOrgSid,
};
