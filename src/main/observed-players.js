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
// SENTRY-HUD-Source#69: fallen-off ("inactive") records move to a separate
// retained store that the active book does not count against, so passing
// the 200-entry active cap never throws away a player's first-seen time or
// retained data while they are merely out of the view window. The retained
// bound is generous (a session keeps every fallen-off player up to this
// many distinct handles; only the oldest inactive records are evicted when
// it is exceeded). Local, in memory, session-only, like the book itself.
const DEFAULT_RETAINED_MAX_ENTRIES = 2000;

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
  const retainedMaxEntries = Number.isFinite(Number(o.retainedMaxEntries)) && Number(o.retainedMaxEntries) > 0
    ? Math.floor(Number(o.retainedMaxEntries))
    : DEFAULT_RETAINED_MAX_ENTRIES;

  const entries = new Map();
  const retained = new Map();

  function trimToCap() {
    if (entries.size <= maxEntries) return;
    const sorted = Array.from(entries.values()).sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
    const kept = sorted.slice(0, maxEntries);
    // Issue #69: the overflow is NOT deleted. Players pushed out of the
    // active book by the cap are inactive (they fell off the view or the
    // cap), so they move to the retained store and their record - including
    // firstSeenAt, seenCount and any retained org/rep/fields - survives.
    const overflow = sorted.slice(maxEntries);
    for (const item of overflow) {
      const prev = retained.get(item.id);
      if (!prev || (item.lastSeenAt || 0) >= (prev.lastSeenAt || 0)) retained.set(item.id, item);
    }
    entries.clear();
    for (const item of kept) {
      entries.set(item.id, item);
    }
    trimRetainedToCap();
  }

  function trimRetainedToCap() {
    if (retained.size <= retainedMaxEntries) return;
    const sorted = Array.from(retained.values()).sort((a, b) => (b.lastSeenAt || 0) - (a.lastSeenAt || 0));
    for (const item of sorted.slice(retainedMaxEntries)) retained.delete(item.id);
  }

  // SENTRY-HUD-Source#69: a returning player must match the retained
  // record by the same canonical handle key (lowercase handle), even when
  // the display name differs from the handle. Keys are handle-first, so a
  // record stored under the handle is found by any later sighting.
  // Issue #67 compatibility: when a sighting later confirms the player's
  // canonical handle and the entry was recorded under a different key (a
  // display name), the record is moved under the canonical handle so the
  // retained data can never be stranded under a key the enrichment lookups
  // will not use. The display name may still be the row label.
  function rekeyEntry(fromKeyIn, toKeyIn, handleIn) {
    const fromKey = normalizeHandle(fromKeyIn).toLowerCase();
    const toKey = normalizeHandle(toKeyIn).toLowerCase();
    if (!fromKey || !toKey || fromKey === toKey) return false;
    const entry = entries.get(fromKey);
    if (entry) {
      entries.delete(fromKey);
      if (!entries.has(toKey)) {
        entry.handle = normalizeHandle(handleIn) || entry.handle;
        entries.set(toKey, entry);
        return true;
      }
      entries.set(fromKey, entry); // collision: keep the original key
      return false;
    }
    const ret = retained.get(fromKey);
    if (ret) {
      retained.delete(fromKey);
      if (!retained.has(toKey) && !entries.has(toKey)) {
        ret.handle = normalizeHandle(handleIn) || ret.handle;
        retained.set(toKey, ret);
        return true;
      }
      retained.set(fromKey, ret); // collision: keep the original key
      return false;
    }
    return false;
  }

  function findEntry(key) {
    const hit = entries.get(key);
    if (hit) return hit;
    const ret = retained.get(key);
    if (ret) return ret;
    return null;
  }

  function recordObserved(tags, nowMs) {
    const list = Array.isArray(tags) ? tags : [];
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    let changed = false;
    for (const tag of list) {
      if (!tag || typeof tag !== "object") continue;
      // SENTRY-HUD-Source#67 + #69: key observed entries by the confirmed
      // citizen handle (tag.repHandle, set from the lookup record's
      // profile.handle), which is also the key the enrichment and hydration
      // passes write to. Otherwise use an explicit handle, and fall back to
      // the detected/display name only while no handle is confirmed.
      // Returning retained players then match the same canonical key.
      const handle = normalizeHandle(tag.repHandle || tag.handle || tag.name || tag.display);
      if (!handle) continue;
      const key = handle.toLowerCase();
      const prev = findEntry(key);
      if (prev) {
        // The retained copy is the same record: pull it back into the
        // active book so firstSeenAt, seenCount and the retained data
        // (org, rep, conduct, playstyle, fields, lookupState) come back.
        // Remove it from retained FIRST, then always (re)add it to the
        // active book - the old `else if` left the record in neither map
        // when it came from retained, silently losing it.
        const fromRetained = retained.has(key);
        if (fromRetained) retained.delete(key);
        if (!entries.has(key)) entries.set(key, prev);
        prev.handle = handle;
        prev.lastSeenAt = now;
        prev.seenCount += 1;
        if (typeof tag.state === "string" && tag.state) prev.lookupState = tag.state;
        // SENTRY-HUD-Source#70: the tag's readable Stance updates the row;
        // a tag without one keeps the previous value (never wiped).
        if (typeof tag.stance === "string" && tag.stance) prev.stance = tag.stance;
        changed = true;
      } else {
        // Issue #69 + #67: the entry may be stranded under a display name
        // recorded before the handle was confirmed. Move it under the
        // canonical handle so this sighting updates the retained record
        // instead of creating a duplicate.
        const displayKey = normalizeHandle(tag.display).toLowerCase();
        if (displayKey && displayKey !== key) rekeyEntry(displayKey, key, handle);
        entries.set(key, {
          id: key,
          handle,
          org: "",
          rep: null,
          repAvailable: false,
          conduct: [],
          playstyle: [],
          fields: null,
          // SENTRY-HUD-Source#70: local nameplate Stance ("hostile" |
          // "ally" | "neutral" | null). Session-local screen data; never
          // uploaded, never sent to SENTRY-API.
          stance: typeof tag.stance === "string" && tag.stance ? tag.stance : null,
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
    // Issue #69: enrichment may also land on a retained (fallen-off)
    // record; keep updating it there instead of dropping the write.
    let prev = findEntry(key);
    if (!prev && row && typeof row === "object" && typeof row.handle === "string") {
      // Issue #69 + #67: the row carries the citizen's handle while the
      // entry was recorded under the display name before the handle was
      // confirmed. Move it under the canonical handle so the enrichment
      // write lands on the same record instead of stranded data.
      const stranded = normalizeHandle(row.handle).toLowerCase();
      if (stranded && stranded !== key) {
        if (rekeyEntry(stranded, key, handle)) prev = findEntry(key);
      }
    }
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
    // Issue #69: the explicit Clear action clears everything, retained
    // inactive records included.
    const had = entries.size > 0 || retained.size > 0;
    entries.clear();
    retained.clear();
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
        // SENTRY-HUD-Source#70: local nameplate Stance rides with the row
        // (not inside the hydrated fields map - updateEnrichment replaces
        // that map, and hydrateFields resets every catalog key to null).
        stance: typeof r.stance === "string" && r.stance ? r.stance : null,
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
      // SENTRY-HUD-Source#70: local nameplate Stance on the shaped row too
      // (Observed Players payload rows).
      stance: typeof r.stance === "string" && r.stance ? r.stance : null,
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

  // Issue #69: retained inactive records (fallen off the view or pushed
  // out of the active cap). Kept separately so the control window and the
  // overlay lists do NOT show them; the cap never deletes them. Exposed
  // for tests and diagnostics only.
  function retainedRows() {
    return Array.from(retained.values())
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

  // Issue #69 part 2: mark entries whose sighting aged out of EVERY active
  // list's fall-off window as inactive and move them to the retained store.
  // "All Observed" keeps its today behavior (every active entry stays
  // listed there); an entry only leaves the active book when it has fallen
  // off every list tab that uses it. Rows inside the synthetic-timestamp
  // guard (withinFallOff) are never moved.
  function sweepInactive(listsBookIn, nowMs) {
    const explicitNow = Number.isFinite(Number(nowMs));
    const now = explicitNow ? Number(nowMs) : Date.now();
    const lists = listsBookIn && Array.isArray(listsBookIn.lists) ? listsBookIn.lists : [];
    const defaultFallOff = Number(listsBookIn && listsBookIn.defaultFallOffMinutes) || 10;
    const windows = new Map();
    for (const list of lists) {
      if (!list || !list.id) continue;
      const mins = Number(list.fallOffMinutes) || defaultFallOff;
      if (Number.isFinite(mins) && mins > 0) windows.set(String(list.id), mins);
    }
    let changed = false;
    for (const [key, entry] of Array.from(entries.entries())) {
      const seen = Number(entry.lastSeenAt);
      if (!Number.isFinite(seen) || seen <= 0) continue;
      if (!explicitNow && seen < 1e11) continue; // synthetic timestamps: keep
      let fallenOffEverywhere = windows.size > 0;
      if (fallenOffEverywhere) {
        for (const mins of windows.values()) {
          if ((now - seen) <= mins * 60 * 1000) { fallenOffEverywhere = false; break; }
        }
      }
      if (!fallenOffEverywhere) continue;
      entries.delete(key);
      const prev = retained.get(key);
      if (!prev || (entry.lastSeenAt || 0) >= (prev.lastSeenAt || 0)) retained.set(key, entry);
      changed = true;
    }
    if (changed) trimRetainedToCap();
    return changed;
  }

  return {
    recordObserved,
    updateEnrichment,
    rekey,
    clear,
    allRows,
    retainedRows,
    sweepInactive,
    rekeyEntry,
    buildTabbedPayload,
  };
}

module.exports = {
  createObservedPlayersBook,
  listUsesReputation,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_RETAINED_MAX_ENTRIES,
};
