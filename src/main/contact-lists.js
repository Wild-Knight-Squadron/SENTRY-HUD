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

// SENTRY-HUD-Source#71 (Nameplate Stance part 2): the three Stance states
// a rule may match. Rules on player.stance compare these internal values
// case-insensitively; the editor offers them as the display words
// (Hostile / Ally / Neutral) from a picker instead of free text.
const STANCE_FIELD = "player.stance";
const STANCE_VALUES = Object.freeze(["hostile", "ally", "neutral"]);
const STANCE_LABELS = Object.freeze({ hostile: "Hostile", ally: "Ally", neutral: "Neutral" });

// The Stance values a rule value (comma-separated for "is one of", a
// single value otherwise) resolves to, lower-cased; [] when it names no
// known Stance.
function stanceTerms(value) {
  if (typeof value !== "string") return [];
  return value.split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => STANCE_VALUES.includes(t));
}

// v0.1.6 (issue #28): a rule may use any canonical catalog key (or a
// legacy alias). The operator family follows the catalog field type:
// num -> numeric comparisons, set -> tag matching, text/date/image ->
// text matching, bool -> is / is not. Every field also gets
// "has a value" / "is unknown".
const catalog = require("../shared/field-catalog.js");

const BOOL_OPS = { eq: "is", neq: "is not" };

const GROUP_LABELS = Object.freeze({
  player: "Player",
  reputation: "Player reputation",
  intel: "Private intel",
  mainOrg: "Main org",
  affiliateOrgs: "Affiliate orgs",
  orgs: "Any org membership",
});

// The catalog keys one rule field stands for ([] when unknown).
function fieldKeys(f) {
  return typeof f === "string" ? catalog.resolveKeys(f) : [];
}

function fieldKnown(f) {
  return fieldKeys(f).length > 0;
}

// Operator family for one rule field: text | num | set | bool.
function fieldKind(f) {
  if (typeof f === "string" && Object.hasOwn(PROPS, f)) return PROPS[f][1];
  const keys = fieldKeys(f);
  if (!keys.length) return null;
  if (keys.length > 1) return "set"; // "tags" = conduct + playstyle
  const e = catalog.entryForKey(keys[0]);
  if (!e) return null;
  if (e.type === "num") return "num";
  if (e.type === "set") return "set";
  if (e.type === "bool") return "bool";
  return "text"; // text, date, image
}

function isAffiliateField(f) {
  const keys = fieldKeys(f);
  if (keys.length !== 1) return false;
  const e = catalog.entryForKey(keys[0]);
  return Boolean(e && e.group === "affiliateOrgs");
}

function isAuthField(f) {
  return fieldKeys(f).some((k) => {
    const e = catalog.entryForKey(k);
    return Boolean(e && e.auth);
  });
}

function testOps(f) {
  const kind = fieldKind(f);
  const base = kind === "bool" ? BOOL_OPS : (kind && OPS[kind]) || {};
  return { ...base, known: "has a value", unknown: "is unknown" };
}

function defaultValue(f) {
  if (f === "rep" || f === "player.repScore" || f === "reputation") return "50";
  if (fieldKind(f) === "bool") return "true";
  return "";
}

// The rule-editor field menu: every catalog key, grouped by catalog group.
function filterFieldCatalog() {
  return catalog.allEntries().map((e) => ({
    f: e.key,
    key: e.key,
    label: e.label,
    group: e.group,
    groupLabel: GROUP_LABELS[e.group] || e.group,
    kind: fieldKind(e.key),
    type: e.type,
    auth: e.auth === true,
    // SENTRY-HUD-Source#71: Stance rules pick their value from this list
    // instead of a free-text input (the editor renders a select for
    // eq/neq and checkboxes for one). null on every other field.
    choices: e.key === STANCE_FIELD
      ? STANCE_VALUES.map((v) => ({ value: v, label: STANCE_LABELS[v] }))
      : null,
    ops: Object.keys(testOps(e.key)).map((op) => ({ op, label: testOps(e.key)[op] })),
  }));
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
    groupBy: "",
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
  return g.items.every((r) => {
    if (!r || ++count.n > 64) return false;
    if (r.items) return validGroup(r, depth + 1, count);
    if (typeof r.f !== "string" || !fieldKnown(r.f)) return false;
    if (typeof r.op !== "string" || !Object.hasOwn(testOps(r.f), r.op)) return false;
    if (typeof r.value !== "string" || r.value.length > 120) return false;
    if (["known", "unknown"].includes(r.op)) return true;
    const v = r.value.trim();
    if (v === "") return false;
    const kind = fieldKind(r.f);
    if (kind === "num" && !Number.isFinite(Number(v))) return false;
    if (kind === "bool" && !["true", "false"].includes(v.toLowerCase())) return false;
    // SENTRY-HUD-Source#71: a Stance rule's value must name at least one
    // of the three Stance states (the picker only offers them, but a
    // hand-edited settings file could carry anything).
    if (r.f === STANCE_FIELD || catalog.resolveKeys(r.f).includes(STANCE_FIELD)) {
      if (!stanceTerms(v).length) return false;
    }
    return true;
  });
}

// Only the widget fields the public citizen lookup really returns (the
// HUD-3 catalog minus the reputation widget fields, which are filters
// here, not tag fields). v0.1.6 (issue #25): saved choices are validated
// through the shared field catalog, so legacy filter ids such as org,
// rep and conduct survive save/reload (they used to be wiped here).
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
    // v0.1.6 (issue #28): optional per-list grouping field (catalog key or
    // ""). An unknown value only clears the grouping; it never drops the
    // list (the filters decide membership).
    groupBy: normalizeGroupBy(v.groupBy),
  };
}

function normalizeGroupBy(value) {
  if (typeof value !== "string") return "";
  const raw = value.trim();
  if (!raw || !catalog.isKnown(raw)) return "";
  return raw;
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

// Reverse legacy fallbacks: a canonical key can read the legacy row
// property while the hydrated fields map is missing or not filled yet.
const LEGACY_FALLBACK = {
  "player.handle": "handle",
  "mainOrg.sid": "org",
  "player.repScore": "rep",
  "player.conductTags": "conduct",
  "player.playstyleTags": "playstyle",
  // Issue #69: the local sighting times fall back to the row's own
  // timestamp properties (0/absent means never observed -> null).
  "player.firstSeen": "firstSeenAt",
  "player.lastSeen": "lastSeenAt",
  // SENTRY-HUD-Source#70: local nameplate Stance reads from the row's own
  // stance property when no hydrated map covers the key (grouping, filter
  // values and rule tests all read through readKey).
  "player.stance": "stance",
};

function fieldsMap(row) {
  return row && row.fields && typeof row.fields === "object" && !Array.isArray(row.fields) ? row.fields : null;
}

// Read one catalog key from a row: the hydrated fields map first (any
// non-null value wins, so an explicit null in the map still falls through
// to the legacy property), then the legacy row property when that key has
// one. Legacy ids never read a same-named row property directly (the
// hydration map is the only other source).
function readKey(row, key) {
  const fields = fieldsMap(row);
  if (fields && Object.hasOwn(fields, key) && fields[key] !== null && fields[key] !== undefined) return fields[key];
  const legacy = LEGACY_FALLBACK[key];
  if (legacy && row && row[legacy] !== undefined && row[legacy] !== null) {
    // Issue #69: the sighting fallbacks carry 0 for "never observed";
    // 0 is not a time, so it stays null (placeholder) like missing data.
    if (key === "player.firstSeen" || key === "player.lastSeen") {
      const n = Number(row[legacy]);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
    return row[legacy];
  }
  return null;
}

// The value a rule field tests on one row. Legacy ids read their legacy
// row property first (saved 0.1.5 lists behave exactly as before), then
// the hydrated fields map. "tags" is the union of conduct + playstyle.
function fieldValue(row, f) {
  if (!row || typeof row !== "object") return null;
  if (typeof f === "string" && Object.hasOwn(PROPS, f)) {
    if (row[f] !== undefined && row[f] !== null) return row[f];
    const keys = fieldKeys(f);
    return keys.length === 1 ? readKey(row, keys[0]) : null;
  }
  const keys = fieldKeys(f);
  if (!keys.length) return null;
  if (keys.length === 1) return readKey(row, keys[0]);
  const out = [];
  let any = false;
  for (const k of keys) {
    const v = readKey(row, k);
    if (v === null || v === undefined) continue;
    any = true;
    for (const item of Array.isArray(v) ? v : [v]) if (item !== null && item !== undefined) out.push(item);
  }
  return any ? out : null;
}

// SENTRY-HUD-Source#71: the Stance a row carries, as one of the three
// internal values or null when the colour could not be read. Reads the
// hydrated map first, then the row's own stance property (the observed
// book stores Stance on the ROW - part 1, #70 - because hydration
// replaces the map). Display words and case are accepted; anything that
// is not one of the three states reads as unknown.
function stanceValue(row) {
  const raw = fieldValue(row, STANCE_FIELD);
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return STANCE_VALUES.includes(v) ? v : null;
}

// Flatten one level of nested affiliate lists (e.g. activities per
// affiliate org) into single values; drops null/empty entries.
function flatValues(x) {
  if (x === null || x === undefined || x === "") return [];
  if (!Array.isArray(x)) return [x];
  const out = [];
  for (const item of x) {
    if (Array.isArray(item)) {
      for (const inner of item) if (inner !== null && inner !== undefined && inner !== "") out.push(inner);
    } else if (item !== null && item !== undefined && item !== "") {
      out.push(item);
    }
  }
  return out;
}

function asBool(x) {
  if (x === true || x === false) return x;
  if (typeof x === "number") return x === 1 ? true : x === 0 ? false : null;
  if (typeof x === "string") {
    const v = x.trim().toLowerCase();
    if (v === "true" || v === "1" || v === "yes") return true;
    if (v === "false" || v === "0" || v === "no") return false;
  }
  return null;
}

// Positive counterpart of a negative operator (affiliate "any" matching:
// a negative test passes only when NO affiliate org matches the positive).
const NEGATIVE_OF = { neq: "eq", lacks: "contains", miss: "has" };

// One scalar/flat value against one operator (the original 0.1.5 logic).
function testValue(kind, x, op, n) {
  if (kind === "bool") {
    const a = asBool(x);
    const b = asBool(n);
    if (a === null || b === null) return false;
    return op === "eq" ? a === b : op === "neq" ? a !== b : false;
  }
  if (kind === "num") {
    const a = Number(x), b = Number(n);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return { gt: a > b, lt: a < b, gte: a >= b, lte: a <= b, eq: a === b, neq: a !== b }[op] === true;
  }
  const val = low(x);
  const terms = n.split(",").map(low).filter(Boolean);
  const all = Array.isArray(x) ? flatValues(x).map(low) : [val];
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
}

// Affiliate org fields match when ANY affiliate org matches. Values are
// lists (one per affiliate org; nested for per-org tag lists). Negative
// operators pass only when no affiliate org matches their positive form.
function testAffiliate(kind, x, op, n) {
  const list = Array.isArray(x) ? x : [x];
  const candidates = [];
  for (const item of list) {
    if (item === null || item === undefined || item === "") continue;
    if (Array.isArray(item) && !item.length) continue;
    candidates.push(item);
  }
  if (!candidates.length) return false;
  if (Object.hasOwn(NEGATIVE_OF, op)) {
    const pos = NEGATIVE_OF[op];
    return !candidates.some((c) => testAffiliatePositive(kind, c, pos, n));
  }
  return candidates.some((c) => testAffiliatePositive(kind, c, op, n));
}

function testAffiliatePositive(kind, c, op, n) {
  if (kind === "num") return testValue("num", c, op, n);
  if (kind === "bool") return testValue("bool", c, op, n);
  // Text/set: a per-org value may itself be a list (activities, tags).
  const vals = Array.isArray(c) ? flatValues(c).map(low) : [low(c)];
  const terms = n.split(",").map(low).filter(Boolean);
  switch (op) {
    case "eq": return vals.some((v) => v === n);
    case "contains": return vals.some((v) => v.includes(n));
    case "has": return vals.includes(n);
    case "one": return !!terms.length && terms.some((t) => vals.includes(t));
    case "every": return !!terms.length && terms.every((t) => vals.includes(t));
    default: return false;
  }
}

// One rule against one row. Reputation fields are null until the public
// reputation view answers for that handle: an "unknown" test passes, every
// other test fails (the row simply does not match yet). Private intel
// fields behave the same while signed out. Never throws.
function matches(r, row) {
  try {
    if (r.items) {
      if (!r.items.length) return true;
      return r.join === "all"
        ? r.items.every((child) => matches(child, row))
        : r.items.some((child) => matches(child, row));
    }
    const kind = fieldKind(r.f);
    if (!kind) return false;
    const x = fieldValue(row, r.f), n = low(r.value), op = r.op;
    if (op === "unknown") return empty(x);
    if (op === "known") return !empty(x);
    // SENTRY-HUD-Source#71: Stance rules match the three nameplate states
    // case-insensitively (display words included). A row with an unknown
    // Stance never matches a positive rule (eq / one); "is not Hostile"
    // keeps the existing text semantics (an unknown Stance reads as
    // not-equal and matches). "contains"/"excludes" stay ordinary text
    // operators on the raw value.
    if (r.f === STANCE_FIELD || catalog.resolveKeys(r.f).includes(STANCE_FIELD)) {
      const s = stanceValue(row);
      if (s === null) return op === "neq";
      if (op === "eq") return s === n;
      if (op === "one") return stanceTerms(r.value).includes(s);
      if (op === "neq") return s !== n;
    }
    if (empty(x) || !n) return false;
    if (isAffiliateField(r.f)) return testAffiliate(kind, x, op, n);
    if (kind === "set" && Array.isArray(x) && x.some((v) => Array.isArray(v))) {
      return testValue("set", flatValues(x), op, n);
    }
    return testValue(kind, x, op, n);
  } catch {
    return false;
  }
}

// --- grouping (issue #28) --------------------------------------------------

const NO_VALUE_LABEL = "No value";

function displayValue(v) {
  if (typeof v === "boolean") return v ? "Yes" : "No";
  return String(v).trim();
}

// Group already-matched rows by one catalog field. Returns null when no
// grouping is set. A row with several values (set fields, affiliate orgs)
// appears under each of its values; rows with no value go in "No value"
// (last). Grouping never changes which rows are in the list.
function groupRows(rows, groupBy) {
  const key = normalizeGroupBy(groupBy);
  if (!key) return null;
  const list = Array.isArray(rows) ? rows : [];
  const buckets = new Map();
  const none = [];
  for (const row of list) {
    const raw = fieldValue(row, key);
    const vals = [];
    const seen = new Set();
    for (const v of flatValues(raw)) {
      if (typeof v === "object") continue;
      const label = displayValue(v);
      if (!label) continue;
      const id = label.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      vals.push([id, label]);
    }
    if (!vals.length) { none.push(row); continue; }
    for (const [id, label] of vals) {
      if (!buckets.has(id)) buckets.set(id, { key: id, label, rows: [] });
      buckets.get(id).rows.push(row);
    }
  }
  const groups = Array.from(buckets.values()).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
  if (none.length) groups.push({ key: "", label: NO_VALUE_LABEL, rows: none, noValue: true });
  return groups.map((g) => ({ key: g.key, label: g.label, count: g.rows.length, rows: g.rows, noValue: g.noValue === true }));
}

// True when a list's rules (or its grouping) use a signed-in-only field.
function listUsesPrivate(list) {
  const walk = (g) => {
    if (!g || typeof g !== "object") return false;
    if (Array.isArray(g.items)) return g.items.some(walk);
    return typeof g.f === "string" && isAuthField(g.f);
  };
  if (!list || typeof list !== "object") return false;
  return walk(list.filters) || (typeof list.groupBy === "string" && list.groupBy !== "" && isAuthField(list.groupBy));
}

// True when a list's rules or grouping use a public reputation field.
function listUsesReputationField(list) {
  const isRep = (f) => fieldKeys(f).some((k) => {
    const e = catalog.entryForKey(k);
    return Boolean(e && !e.auth && (e.group === "reputation" || /rep|conductTags|playstyleTags/i.test(k)));
  });
  const walk = (g) => {
    if (!g || typeof g !== "object") return false;
    if (Array.isArray(g.items)) return g.items.some(walk);
    return typeof g.f === "string" && isRep(g.f);
  };
  if (!list || typeof list !== "object") return false;
  return walk(list.filters) || (typeof list.groupBy === "string" && list.groupBy !== "" && isRep(list.groupBy));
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
  fieldKeys,
  fieldKind,
  fieldKnown,
  fieldValue,
  isAffiliateField,
  isAuthField,
  filterFieldCatalog,
  normalizeGroupBy,
  groupRows,
  listUsesPrivate,
  listUsesReputationField,
  GROUP_LABELS,
  NO_VALUE_LABEL,
  // SENTRY-HUD-Source#71: the Stance surface (states, labels, reading one
  // row's Stance, resolving a rule value's terms).
  STANCE_FIELD,
  STANCE_VALUES,
  STANCE_LABELS,
  stanceValue,
  stanceTerms,
};
