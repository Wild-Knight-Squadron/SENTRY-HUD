// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD v0.1.6 (SENTRY-HUD-Source#27): pure helpers for the expanded
 * observed-player table view of the overlay list widgets and the Observed
 * Players table in the control window.
 *
 * UMD so the main process (payload shaping) and the renderer pages can
 * both load it. No DOM, no Electron, no network. Never throws.
 */
"use strict";

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./field-catalog.js"));
  } else {
    root.SentryHudListTable = factory(root.SentryFieldCatalog || root.SentryHudFieldCatalog);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (catalog) {
  const NAME_KEYS = ["player.handle"];

  // Resolve one saved column id (catalog key or legacy alias) to the
  // catalog keys it stands for, dropping image keys (avatars are toggles)
  // and the player handle (always the first column).
  function columnKeys(id) {
    if (!catalog || typeof catalog.resolveKeys !== "function") return [];
    return catalog.resolveKeys(id).filter((k) => {
      const e = catalog.entryForKey(k);
      return e && e.type !== "image" && NAME_KEYS.indexOf(k) === -1;
    });
  }

  // Normalize a saved column list: strings only, known ids only, keep the
  // saved spelling (legacy aliases survive), dedupe, cap at 16.
  function normalizeColumns(arr) {
    const seen = new Set();
    const out = [];
    for (const f of Array.isArray(arr) ? arr : []) {
      if (typeof f !== "string") continue;
      const id = f.trim();
      if (!id || seen.has(id) || !columnKeys(id).length) continue;
      seen.add(id);
      out.push(id);
      if (out.length >= 16) break;
    }
    return out;
  }

  // SENTRY-HUD-Source#72: move one id in a saved column/field list by one
  // position (Move up / Move down). Returns a NEW array; the input is never
  // mutated. An unknown id (not in the list) or an out-of-range move
  // (first item up, last item down, junk) returns a copy of the input
  // unchanged, so repeated clicks at the ends are inert.
  function moveInList(arr, id, delta) {
    const list = Array.isArray(arr) ? arr : [];
    const out = list.slice();
    const i = list.indexOf(id);
    const step = delta === -1 || delta === 1 ? delta : 0;
    if (!step || i < 0) return out;
    const j = i + step;
    if (j < 0 || j >= list.length) return out;
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
    return out;
  }

  // A sort key is "player.handle" (the name column) or any known column id.
  function normalizeSortKey(value) {
    if (typeof value !== "string") return "player.handle";
    const id = value.trim();
    if (!id || id === "handle" || id === "player.handle" || id === "name") return "player.handle";
    return columnKeys(id).length ? id : "player.handle";
  }

  function labelFor(id) {
    if (id === "player.handle" || id === "handle" || id === "name") return "Player";
    const keys = catalog ? catalog.resolveKeys(id) : [];
    if (id === "tags") return "Tags";
    if (!keys.length) return String(id);
    const e = catalog.entryForKey(keys[0]);
    if (!e) return String(id);
    // Legacy aliases keep their short 0.1.5 labels.
    const legacy = { mainOrg: "Main org", org: "Main org", auxOrgs: "Affiliate orgs", reputation: "Rep", rep: "Rep", conduct: "Conduct", playstyle: "Playstyle" };
    if (Object.hasOwn(legacy, id)) return legacy[id];
    return e.label;
  }

  function columnsFor(ids) {
    return normalizeColumns(ids).map((id) => ({ id, label: labelFor(id), keys: columnKeys(id) }));
  }

  function isDataUri(v) {
    return typeof v === "string" && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(v);
  }

  function flatten(value, out) {
    if (Array.isArray(value)) {
      for (const v of value) flatten(v, out);
      return out;
    }
    if (value == null) return out;
    const s = String(value).trim();
    if (s) out.push(s);
    return out;
  }

  // Legacy fallbacks when a row has no hydrated fields map.
  function legacyValue(row, key) {
    if (!row || typeof row !== "object") return null;
    const name = row.name != null ? row.name : row.handle;
    switch (key) {
      case "player.handle": return name == null ? null : String(name);
      case "mainOrg.sid": return row.org ? String(row.org) : null;
      case "player.repScore": return row.rep === null || row.rep === undefined ? null : row.rep;
      case "player.conductTags": return Array.isArray(row.conduct) && row.conduct.length ? row.conduct : null;
      case "player.playstyleTags": return Array.isArray(row.playstyle) && row.playstyle.length ? row.playstyle : null;
      default: return null;
    }
  }

  function rawValue(row, key) {
    const f = row && row.fields && typeof row.fields === "object" ? row.fields : null;
    if (f && Object.hasOwn(f, key) && f[key] !== null && f[key] !== undefined) return f[key];
    return legacyValue(row, key);
  }

  // Issue #69: readable local rendering of a sighting epoch-ms value.
  // Time of day only for today (like the control window's Last Seen
  // column); date + time for an earlier day in a long session. Junk and
  // non-positive values render as "" (the empty-cell placeholder), never
  // "Invalid Date", "0" or a raw epoch number.
  function formatSightTime(value, nowMs) {
    const ts = Number(value);
    if (!Number.isFinite(ts) || ts <= 0) return "";
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    let now;
    if (Number.isFinite(Number(nowMs)) && Number(nowMs) > 0) now = new Date(Number(nowMs));
    else now = new Date();
    try {
      const sameDay = d.getFullYear() === now.getFullYear()
        && d.getMonth() === now.getMonth()
        && d.getDate() === now.getDate();
      if (sameDay) {
        return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      }
      return d.toLocaleString([], {
        month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
      });
    } catch {
      return "";
    }
  }

  function formatOne(key, value, opts) {
    if (value == null) return "";
    // SENTRY-HUD-Source#70: local nameplate Stance cell text shows the
    // display names (Hostile / Ally / Neutral); unknown -> "".
    if (key === "player.stance" && typeof value === "string") {
      const low = value.trim().toLowerCase();
      if (low === "hostile") return "Hostile";
      if (low === "ally") return "Ally";
      if (low === "neutral") return "Neutral";
      return "";
    }
    const e = catalog ? catalog.entryForKey(key) : null;
    const type = e ? e.type : "text";
    if (type === "image") return "";
    // Issue #69: local HUD sighting times (source "local:...") render as
    // readable local times; anything else keeps the raw-value behavior.
    if (e && typeof e.source === "string" && e.source.indexOf("local:") === 0) {
      return formatSightTime(value, opts && opts.now);
    }
    if (type === "bool") return value === true ? "yes" : value === false ? "no" : "";
    if (type === "num") {
      if (Array.isArray(value)) return flatten(value, []).join(" · ");
      const n = Number(value);
      return Number.isFinite(n) && value !== "" ? String(n) : "";
    }
    if (Array.isArray(value)) return flatten(value, []).join(" · ");
    return String(value).trim();
  }

  // Display text for one column id on one row. Legacy "tags" merges
  // conduct + playstyle. Missing -> "". opts.now (epoch ms) anchors the
  // today-vs-earlier-day decision for sighting times (issue #69).
  function cellText(row, id, opts) {
    const keys = id === "player.handle" ? ["player.handle"] : (catalog ? catalog.resolveKeys(id) : []);
    const parts = [];
    for (const k of keys) {
      const t = formatOne(k, rawValue(row, k), opts);
      if (t && parts.indexOf(t) === -1) parts.push(t);
    }
    return parts.join(" · ");
  }

  function rowName(row) {
    const n = row && (row.name != null ? row.name : row.handle);
    return String(n == null ? "" : n);
  }

  // Comparable value for sorting: numbers compare numerically, everything
  // else as text. Missing values sort last in both directions. Issue #69:
  // the local sighting keys sort by the underlying epoch timestamp, not
  // the formatted text.
  function sortValue(row, id, opts) {
    const keys = id === "player.handle" ? ["player.handle"] : (catalog ? catalog.resolveKeys(id) : []);
    if (id === "player.handle") return rowName(row) || null;
    for (const k of keys) {
      const v = rawValue(row, k);
      if (v == null || v === "" || (Array.isArray(v) && !v.length)) continue;
      const e = catalog ? catalog.entryForKey(k) : null;
      if (e && typeof e.source === "string" && e.source.indexOf("local:") === 0) {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : null;
      }
      if (e && e.type === "num" && !Array.isArray(v)) {
        const n = Number(v);
        if (Number.isFinite(n)) return n;
      }
      if (e && e.type === "bool") return v === true ? 1 : v === false ? 0 : null;
      const t = formatOne(k, v, opts);
      if (t) return t;
    }
    if (keys.length > 1) {
      const t = cellText(row, id, opts);
      return t || null;
    }
    return null;
  }

  function sortRows(rows, sortKey, dir, opts) {
    const key = normalizeSortKey(sortKey);
    const sign = dir === "desc" ? -1 : 1;
    const list = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === "object");
    return list.map((r, i) => ({ r, i, v: sortValue(r, key, opts) })).sort((a, b) => {
      const am = a.v === null || a.v === undefined;
      const bm = b.v === null || b.v === undefined;
      if (am || bm) return am && bm ? a.i - b.i : am ? 1 : -1;
      let c;
      if (typeof a.v === "number" && typeof b.v === "number") c = a.v - b.v;
      else c = String(a.v).localeCompare(String(b.v), undefined, { numeric: true, sensitivity: "base" });
      if (c === 0) c = rowName(a.r).localeCompare(rowName(b.r), undefined, { sensitivity: "base" });
      return c === 0 ? a.i - b.i : sign * c;
    }).map((x) => x.r);
  }

  // Avatar sources for the optional avatar column left of the name.
  // Only data: URIs pass; anything missing is simply omitted (fallback).
  function avatarsFor(row, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const out = [];
    const f = row && row.fields && typeof row.fields === "object" ? row.fields : {};
    if (o.player === true && isDataUri(f["player.avatar"])) out.push({ kind: "player", src: f["player.avatar"] });
    if (o.mainOrg === true && isDataUri(f["mainOrg.avatar"])) out.push({ kind: "org", src: f["mainOrg.avatar"] });
    return out;
  }

  // Clicking a header: same column flips direction, a new column starts asc.
  function nextSort(current, clicked) {
    const cur = current && typeof current === "object" ? current : {};
    const key = normalizeSortKey(clicked);
    const same = normalizeSortKey(cur.sort) === key;
    return { sort: key, dir: same && cur.dir !== "desc" ? "desc" : "asc" };
  }

  // v0.1.6 (issue #27): the control window's Observed Players table.
  // Defaults reproduce the fixed 0.1.5 columns (Player, Org, Rep, Tags,
  // Last Seen); Last Seen always stays as the final column.
  const OBSERVED_DEFAULT_COLUMNS = Object.freeze(["org", "rep", "tags"]);

  function normalizeObservedTable(raw) {
    const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    return {
      columns: Object.hasOwn(src, "columns") ? normalizeColumns(src.columns) : OBSERVED_DEFAULT_COLUMNS.slice(),
      playerAvatar: src.playerAvatar === true,
      mainOrgAvatar: src.mainOrgAvatar === true,
    };
  }

  // Catalog keys offered by the column pickers, grouped in catalog order.
  // Image keys (avatars are separate toggles) and the handle are left out.
  function columnChoices() {
    if (!catalog || typeof catalog.allEntries !== "function") return [];
    return catalog.allEntries()
      .filter((e) => e && e.type !== "image" && NAME_KEYS.indexOf(e.key) === -1)
      .map((e) => ({ key: e.key, label: e.label, group: e.group, auth: e.auth === true }));
  }

  // True when a saved column list (possibly legacy aliases) covers a key.
  function columnsInclude(ids, key) {
    const want = catalog ? catalog.resolveKeys(key) : [];
    if (!want.length) return false;
    for (const id of Array.isArray(ids) ? ids : []) {
      const have = catalog.resolveKeys(id);
      if (want.every((k) => have.indexOf(k) !== -1)) return true;
    }
    return false;
  }

  // Toggle one catalog key in a saved column list. Turning off removes
  // every saved id (legacy aliases included) that covers the key.
  function toggleColumn(ids, key, on) {
    const list = Array.isArray(ids) ? ids.filter((x) => typeof x === "string") : [];
    if (on === true) {
      if (columnsInclude(list, key)) return normalizeColumns(list);
      return normalizeColumns(list.concat([key]));
    }
    const want = catalog ? catalog.resolveKeys(key) : [];
    return normalizeColumns(list.filter((id) => {
      const have = catalog ? catalog.resolveKeys(id) : [];
      return !(want.length && want.every((k) => have.indexOf(k) !== -1));
    }));
  }

  return Object.freeze({
    OBSERVED_DEFAULT_COLUMNS,
    normalizeObservedTable,
    columnChoices,
    columnsInclude,
    toggleColumn,
    normalizeColumns,
    moveInList,
    normalizeSortKey,
    labelFor,
    columnsFor,
    cellText,
    formatSightTime,
    rowName,
    sortRows,
    avatarsFor,
    nextSort,
    isDataUri,
  });
});
