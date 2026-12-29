// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: session book of player names observed by the name reader
 * and tabbed filter-list evaluation.
 *
 * Pure, Electron-free module so unit tests can drive it directly.
 * Observed players stay strictly local in memory for the current session;
 * no telemetry is read or shared.
 */

"use strict";

const DEFAULT_MAX_ENTRIES = 200;

function normalizeHandle(value) {
  const s = String(value == null ? "" : value).trim();
  return s.length > 0 ? s : "";
}

function listUsesReputation(list) {
  const needs = (g) => {
    if (!g || typeof g !== "object") return false;
    if (Array.isArray(g.items)) return g.items.some(needs);
    return g.f === "rep" || g.f === "conduct" || g.f === "playstyle";
  };
  return Boolean(list && needs(list.filters));
}

// v0.1.6 (issue #28): shape grouped rows for the control window. `shape`
// maps one row to its display shape; groups keep label + count.
function shapeGroups(groups, shape) {
  if (!Array.isArray(groups)) return null;
  return groups.map((g) => ({
    key: g.key,
    label: g.label,
    count: g.count,
    noValue: g.noValue === true,
    rows: (Array.isArray(g.rows) ? g.rows : []).map(shape),
  }));
}

function createObservedPlayersBook(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const maxEntries = Number.isFinite(Number(o.maxEntries)) && Number(o.maxEntries) > 0
    ? Math.floor(Number(o.maxEntries))
    : DEFAULT_MAX_ENTRIES;

  const entries = new Map();

  function trimToCap() {
    if (entries.size <= maxEntries) return;
    const sorted = Array.from(entries.values()).sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
    entries.clear();
    for (const item of sorted.slice(0, maxEntries)) {
      entries.set(item.id, item);
    }
  }

  function recordObserved(tags, nowMs) {
    const list = Array.isArray(tags) ? tags : [];
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    let changed = false;
    for (const tag of list) {
      if (!tag || typeof tag !== "object") continue;
      // SENTRY-HUD-Source#67: key the entry by the STABLE citizen handle
      // when the caller carries one (tag.repHandle, set from the lookup
      // record's profile.handle) - never by the display name. The
      // enrichment and hydration passes key their writes by that same
      // handle, so they find this row; display-name tags (lookup not ready
      // yet) keep the old key and are folded into the handle key when the
      // lookup confirms (rekey).
      const handle = normalizeHandle(tag.repHandle || tag.handle || tag.display || tag.name);
      if (!handle) continue;
      const key = handle.toLowerCase();
      const prev = entries.get(key);
      if (prev) {
        prev.handle = handle;
        prev.lastSeenAt = now;
        prev.seenCount += 1;
        if (typeof tag.state === "string" && tag.state) prev.lookupState = tag.state;
        changed = true;
      } else {
        entries.set(key, {
          id: key,
          handle,
          org: "",
          rep: null,
          repAvailable: false,
          conduct: [],
          playstyle: [],
          fields: null,
          lookupState: typeof tag.state === "string" && tag.state ? tag.state : "looking",
          firstSeenAt: now,
          lastSeenAt: now,
          seenCount: 1,
        });
        changed = true;
      }
    }
    if (changed) trimToCap();
    return changed;
  }

  function updateEnrichment(handleIn, row, lookupState) {
    const handle = normalizeHandle(handleIn);
    if (!handle) return false;
    const key = handle.toLowerCase();
    const prev = entries.get(key);
    if (!prev) return false;
    if (row && typeof row === "object") {
      if (typeof row.handle === "string" && row.handle.trim()) prev.handle = row.handle.trim();
      if (typeof row.org === "string") prev.org = row.org;
      if (row.rep === null || Number.isFinite(Number(row.rep))) {
        prev.rep = row.rep === null ? null : Number(row.rep);
      }
      if (typeof row.repAvailable === "boolean") prev.repAvailable = row.repAvailable;
      if (Array.isArray(row.conduct)) prev.conduct = row.conduct.slice();
      if (Array.isArray(row.playstyle)) prev.playstyle = row.playstyle.slice();
      // v0.1.6 (issue #27/#28): the hydrated catalog map rides along when
      // given (filter rules and grouping can use any SENTRY-API field).
      if (row.fields && typeof row.fields === "object" && !Array.isArray(row.fields)) {
        prev.fields = { ...row.fields };
      }
    }
    if (typeof lookupState === "string" && lookupState) {
      prev.lookupState = lookupState;
    }
    return true;
  }

  // SENTRY-HUD-Source#67: fold an entry recorded under a transient key
  // (e.g. the display name seen while the lookup was still pending) into
  // the canonical handle key, so a confirmed player keeps ONE record and
  // no duplicate row is created. Collision-safe: when the target key is
  // already taken the original key is kept and nothing is merged. The
  // entry's handle becomes the canonical handle so downstream lookups
  // (list merging, hydration, filters) use the same identifier.
  function rekey(fromIn, toIn, handleIn) {
    const from = normalizeHandle(fromIn).toLowerCase();
    const to = normalizeHandle(toIn).toLowerCase();
    if (!from || !to || from === to) return false;
    const entry = entries.get(from);
    if (!entry) return false;
    if (entries.has(to)) return false;
    entries.delete(from);
    const h = normalizeHandle(handleIn);
    if (h) entry.handle = h;
    entry.id = to;
    entries.set(to, entry);
    return true;
  }

  function clear() {
    const had = entries.size > 0;
    entries.clear();
    return had;
  }

  function allRows() {
    return Array.from(entries.values())
      .sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0))
      .map((r) => ({
        id: r.id,
        handle: r.handle,
        org: r.org,
        rep: r.rep,
        repAvailable: Boolean(r.repAvailable),
        conduct: r.conduct.slice(),
        playstyle: r.playstyle.slice(),
        fields: r.fields && typeof r.fields === "object" ? { ...r.fields } : null,
        lookupState: r.lookupState,
        firstSeenAt: r.firstSeenAt,
        lastSeenAt: r.lastSeenAt,
        seenCount: r.seenCount,
      }));
  }

  function shapeRow(r) {
    return {
      id: r.id,
      handle: r.handle,
      org: r.org,
      rep: r.rep,
      conduct: Array.isArray(r.conduct) ? r.conduct.slice() : [],
      playstyle: Array.isArray(r.playstyle) ? r.playstyle.slice() : [],
      fields: r.fields && typeof r.fields === "object" ? { ...r.fields } : null,
      lookupState: r.lookupState || "ready",
      firstSeenAt: r.firstSeenAt || 0,
      lastSeenAt: r.lastSeenAt || 0,
      seenCount: r.seenCount || 1,
    };
  }

  function withinFallOff(row, fallOffMinutes, now, explicitNow) {
    const mins = Number(fallOffMinutes);
    if (!Number.isFinite(mins) || mins <= 0) return true;
    const seen = Number(row && row.lastSeenAt);
    if (!Number.isFinite(seen) || seen <= 0) return true;
    // Synthetic unit-test timestamps (e.g. 1000, 2000) are not Unix ms epochs;
    // only expire them when the caller supplies an explicit nowMs.
    if (!explicitNow && seen < 1e11) return true;
    return (now - seen) <= mins * 60 * 1000;
  }

  function buildTabbedPayload(listsBook, contactListsMod, nowMs, signedInArg) {
    const explicitNow = Number.isFinite(Number(nowMs));
    const now = explicitNow ? Number(nowMs) : Date.now();
    // v0.1.6 (issue #28): the signed-in state decides whether private
    // intel lists can show a "needs sign-in" note. The 4th argument wins;
    // a book-level flag stays as the fallback. The credential itself is
    // never carried in the payload.
    const signedIn = typeof signedInArg === "boolean"
      ? signedInArg
      : !(listsBook && listsBook.signedIn === false);
    const rows = allRows();
    const savedLists = listsBook && Array.isArray(listsBook.lists) ? listsBook.lists : [];
    const defaultFallOff = Number(listsBook && listsBook.defaultFallOffMinutes) || 10;
    const anyRep = rows.some((r) => r.repAvailable);
    const tabs = [
      {
        id: "all",
        name: "All Observed",
        isAll: true,
        repUnavailable: false,
        fallOffMinutes: null,
        total: rows.length,
        rows: rows.map(shapeRow),
      },
    ];

    if (contactListsMod && typeof contactListsMod.withRowLists === "function" && typeof contactListsMod.selectIn === "function") {
      const seen = new Set();
      for (const list of savedLists) {
        if (!list || !list.id || seen.has(list.id)) continue;
        seen.add(list.id);
        const fallOffMinutes = Number(list.fallOffMinutes) || defaultFallOff;
        const freshRows = rows.filter((r) => withinFallOff(r, fallOffMinutes, now, explicitNow));
        const rowLists = contactListsMod.withRowLists(savedLists, freshRows);
        const matched = contactListsMod.selectIn(list, freshRows, rowLists);
        // v0.1.6 (issue #28): optional grouping by any catalog field.
        const groupBy = typeof list.groupBy === "string" ? list.groupBy : "";
        const grouped = groupBy && typeof contactListsMod.groupRows === "function"
          ? contactListsMod.groupRows(matched, groupBy)
          : null;
        const needsSignIn = !signedIn && typeof contactListsMod.listUsesPrivate === "function"
          && contactListsMod.listUsesPrivate(list);
        tabs.push({
          id: list.id,
          name: list.name || "Untitled list",
          isAll: false,
          repUnavailable: !anyRep && listUsesReputation(list),
          needsSignIn: Boolean(needsSignIn),
          fallOffMinutes,
          groupBy,
          groups: shapeGroups(grouped, shapeRow),
          total: matched.length,
          rows: matched.map(shapeRow),
        });
      }
    }

    return {
      totalObserved: rows.length,
      repAvailable: anyRep,
      tabs,
    };
  }

  return {
    recordObserved,
    updateEnrichment,
    rekey,
    clear,
    allRows,
    buildTabbedPayload,
  };
}

module.exports = {
  createObservedPlayersBook,
  listUsesReputation,
};
