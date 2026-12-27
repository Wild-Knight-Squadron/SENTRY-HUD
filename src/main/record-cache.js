// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: shared 1-hour SENTRY-API record cache (issue #51, part 1 of
 * the #46 record cache).
 *
 * Pure CommonJS module, no Electron: ONE record cache shared by the citizen,
 * org, reputation view/batch/catalog, intel and search clients (the clients
 * are wired to it in issue #46 part 2; this module ships first). Successful
 * records are kept for an hour (RECORD_TTL_MS); 404-style negative answers
 * keep the short MISS_TTL_404_MS (persisted too, but never for an hour);
 * 5xx/429/timeout/network errors and placeholder (stub) answers are NEVER
 * kept for an hour - they stay in memory at most MISS_TTL_ERROR_MS (or not
 * at all), and they are never written to disk.
 *
 * Keys carry an auth partition: PUBLIC_PARTITION ("public") for public
 * endpoints, and for private intel "account:<stable account id + method>".
 * The credential/token is NEVER part of a key, never stored and never
 * logged.
 *
 * Persistence: the cache mirrors itself to
 * <userData>/sentry-api-record-cache.json so records survive restarts
 * within the hour. The file is written atomically (temp file + rename)
 * with a debounce, pruned on save; on load expired and malformed entries
 * are dropped and a corrupt file starts empty and never blocks startup.
 * Only successful records are persisted: public ones always, private intel
 * ones together with their account partition (so a different signed-in
 * account can never be served the previous account's private data).
 *
 * deps: {
 *   now(),                      // injectable clock (tests)
 *   fs,                         // injectable filesystem (tests)
 *   persistPath,                // the JSON file path (tests / main; empty
 *                               // disables persistence, as in unit tests)
 *   maxEntries,                 // LRU bound (default RECORD_CACHE_MAX)
 *   persistDebouncedMs,         // save debounce (default SAVE_DEBOUNCE_MS)
 *   setTimeout, clearTimeout    // injectable timers (tests)
 * }
 */

"use strict";

const fsDefault = require("fs");

const RECORD_TTL_MS = 60 * 60 * 1000;   // successful records: one hour
const MISS_TTL_404_MS = 10 * 60 * 1000; // negative "not found" answers
const MISS_TTL_ERROR_MS = 60 * 1000;    // transient failures (memory only)
const RECORD_CACHE_MAX = 1000;          // LRU bound for the shared map
const PERSIST_CACHE_MAX = 1000;         // LRU bound for the persisted file
const SAVE_DEBOUNCE_MS = 2000;          // debounced atomic save
const CACHE_FILE_NAME = "***";
const PUBLIC_PARTITION = "public";

const PERSIST_STATES = new Set(["ready", "ok", "not_found"]);
const PARTITION_RE = /^(public|account:[a-z0-9_.-]{1,64}(?:\+[a-z0-9_.-]{1,64})?)$/;

function nowDefault() {
  return Date.now();
}

// partitionForAccount({ method, handle, signedIn }) -> a stable partition id
// for the signed-in account, or null when signed out. NEVER includes any
// part of the credential: the method + display handle identify the account
// (the same values the renderer account payload carries).
function partitionForAccount(account) {
  const a = account && typeof account === "object" ? account : {};
  const method = String(a.method || "").trim();
  if (!a.signedIn || method === "none" || method === "") return null;
  const handle = String(a.handle || "").trim().toLowerCase() || "-";
  return "account:" + handle + "+" + method;
}

// isPrivatePartition(partition) -> true for "account:..." partitions.
function isPrivatePartition(partition) {
  return String(partition || "").indexOf("account:") === 0;
}

// cacheKey(partition, kind, id) -> "<partition>:<kind>:<id>" (the partition
// is validated by the callers through PARTITION_RE on load; the id is
// trimmed and lowercased by the caller's convention).
function cacheKey(partition, kind, id) {
  const p = String(partition || "").trim();
  const k = String(kind || "").trim();
  const i = String(id == null ? "" : id).trim();
  return p + ":" + k + ":" + i;
}

function isValidEntry(entry) {
  const e = entry && typeof entry === "object" ? entry : null;
  if (!e) return false;
  if (!Number.isFinite(Number(e.at)) || !Number.isFinite(Number(e.ttl))) return false;
  if (Number(e.ttl) <= 0) return false;
  if (!PERSIST_STATES.has(e.state)) return false;
  if (!PARTITION_RE.test(String(e.partition || ""))) return false;
  if (typeof e.value !== "object" || e.value === null) return false;
  return true;
}

// serializeCache(cache, nowMs, maxEntries) -> the JSON text for the file
// (pruned: expired entries and non-successful / oversized entries are
// dropped; the Map iteration order is LRU order, least recently used
// first, so the bound keeps the newest entries).
function serializeCache(cache, nowMs, maxEntries) {
  const max = Number.isFinite(Number(maxEntries)) ? Number(maxEntries) : PERSIST_CACHE_MAX;
  const at = Number.isFinite(Number(nowMs)) ? Number(nowMs) : nowDefault();
  const rows = [];
  for (const [key, entry] of cache) {
    if (rows.length >= max) break;
    if (!entry || typeof entry !== "object") continue;
    if (!PERSIST_STATES.has(entry.state)) continue; // errors are never persisted
    if (at - Number(entry.at) > Number(entry.ttl)) continue; // expired
    if (!PARTITION_RE.test(String(entry.partition || ""))) continue;
    rows.push({ key: String(key), entry });
  }
  return JSON.stringify({ version: 1, savedAt: at, entries: rows }, null, 2) + "\n";
}

/**
 * createRecordCache(deps) -> {
 *   get(key), set(key, { partition, state, value }, ttl), delete(key),
 *   has(key), partitionPrefix(partition),
 *   invalidatePartition(partition), clearAccount(scope), clearAll(),
 *   invalidateKindPrefix(prefix),
 *   reset(), load(), save(), flushSave(), filePath, size }
 */
function createRecordCache(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const now = typeof d.now === "function" ? d.now : nowDefault;
  const fs = d.fs && typeof d.fs === "object" ? d.fs : fsDefault;
  const filePath = String(d.persistPath || "").trim();
  const maxEntries = Number(d.maxEntries) > 0 ? Math.floor(Number(d.maxEntries)) : RECORD_CACHE_MAX;
  const debounceMs = Number(d.persistDebouncedMs) >= 0 ? Number(d.persistDebouncedMs) : SAVE_DEBOUNCE_MS;
  const setTimeoutFn = typeof d.setTimeout === "function" ? d.setTimeout : (fn, ms) => setTimeout(fn, ms);
  const clearTimeoutFn = typeof d.clearTimeout === "function" ? d.clearTimeout : (id) => clearTimeout(id);

  const cache = new Map();   // key -> { at, ttl, state, partition, value }
  const pending = new Map(); // key -> Promise (in-flight duplicate sharing)
  let saveTimer = null;
  let dirty = false;

  function pruneExpired() {
    const at = now();
    for (const [key, entry] of cache) {
      if (at - Number(entry.at) > Number(entry.ttl)) cache.delete(key);
    }
  }

  function touch(key) {
    // LRU: re-insert on read so the Map order stays least-recently-used
    // first (the bound evicts from the front).
    const entry = cache.get(key);
    if (!entry) return null;
    cache.delete(key);
    cache.set(key, entry);
    return entry;
  }

  function get(key) {
    const k = String(key || "");
    const hit = touch(k);
    if (!hit) return null;
    if (now() - Number(hit.at) > Number(hit.ttl)) {
      cache.delete(k);
      return null;
    }
    return hit.value;
  }

  function set(key, entryIn, ttl) {
    const k = String(key || "");
    const e = entryIn && typeof entryIn === "object" ? entryIn : {};
    const t = Number(ttl) > 0 ? Math.floor(Number(ttl)) : 0;
    if (!k || !t) return null;
    const entry = {
      at: now(),
      ttl: t,
      state: String(e.state || ""),
      partition: String(e.partition || ""),
      value: e.value === undefined ? null : e.value,
    };
    cache.delete(k);
    cache.set(k, entry);
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
    pruneExpired();
    scheduleSave();
    return entry;
  }

  function deleteKey(key) {
    cache.delete(String(key || ""));
  }

  function partitionPrefix(partition) {
    return String(partition || "") + ":";
  }

  function invalidatePartition(partition) {
    const prefix = partitionPrefix(partition);
    let dropped = 0;
    for (const key of Array.from(cache.keys())) {
      if (key.indexOf(prefix) === 0) {
        cache.delete(key);
        dropped += 1;
      }
    }
    if (dropped > 0) scheduleSave();
    return dropped;
  }

  // Issue #51 clear-on-auth surface: clearAccount(scope) drops one account's
  // private entries (the same operation as invalidatePartition, named for
  // the auth handlers); clearAll() drops every entry (memory + persisted
  // file on the next save).
  function clearAccount(scope) {
    const s = String(scope || "").trim();
    if (!s) return 0;
    return invalidatePartition(s);
  }

  function clearAll() {
    const dropped = cache.size;
    cache.clear();
    pending.clear();
    if (dropped > 0) scheduleSave();
    return dropped;
  }

  // Drop every cached entry whose key starts with "<partition>:<kind>:" -
  // used to invalidate one target's cached reputation view after a submit.
  function invalidateKindPrefix(prefix) {
    const p = String(prefix || "");
    let dropped = 0;
    for (const key of Array.from(cache.keys())) {
      if (key.indexOf(p) === 0) {
        cache.delete(key);
        dropped += 1;
      }
    }
    if (dropped > 0) scheduleSave();
    return dropped;
  }

  function reset() {
    cache.clear();
    pending.clear();
  }

  function scheduleSave() {
    dirty = true;
    if (!filePath || saveTimer !== null) return;
    saveTimer = setTimeoutFn(() => {
      saveTimer = null;
      save();
    }, debounceMs);
  }

  function save() {
    if (saveTimer !== null) {
      clearTimeoutFn(saveTimer);
      saveTimer = null;
    }
    if (!filePath) return false;
    dirty = false;
    try {
      const text = serializeCache(cache, now(), PERSIST_CACHE_MAX);
      // Atomic write: temp file + rename, so a crash mid-write can never
      // leave a half-written cache file behind.
      const tmp = filePath + ".tmp";
      fs.writeFileSync(tmp, text, "utf8");
      fs.renameSync(tmp, filePath);
      return true;
    } catch {
      // A failed write never blocks the app: the cache stays in memory.
      dirty = true;
      return false;
    }
  }

  // Flush a pending debounced save now (shutdown paths).
  function flushSave() {
    if (saveTimer !== null) {
      clearTimeoutFn(saveTimer);
      saveTimer = null;
    }
    if (dirty) save();
    return !dirty;
  }

  // Load the persisted file into the in-memory map (startup). Expired and
  // malformed entries are dropped; a corrupt file starts empty and never
  // throws. Returns the number of entries loaded.
  function load() {
    if (!filePath) return 0;
    let parsed = null;
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      parsed = JSON.parse(raw);
    } catch {
      return 0; // missing, unreadable or corrupt: start empty
    }
    const rows = parsed && Array.isArray(parsed.entries) ? parsed.entries : [];
    let loaded = 0;
    const at = now();
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const key = String(row.key || "");
      const entry = row.entry;
      if (!key || !isValidEntry(entry)) continue;
      if (at - Number(entry.at) > Number(entry.ttl)) continue; // expired
      if (!PARTITION_RE.test(String(entry.partition))) continue;
      if (loaded >= PERSIST_CACHE_MAX) break;
      cache.set(key, {
        at: Number(entry.at),
        ttl: Number(entry.ttl),
        state: String(entry.state),
        partition: String(entry.partition),
        value: entry.value,
      });
      loaded += 1;
    }
    pruneExpired();
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value);
    return loaded;
  }

  return {
    get,
    set,
    delete: deleteKey,
    has: (key) => cache.has(String(key || "")),
    partitionPrefix,
    invalidatePartition,
    clearAccount,
    clearAll,
    invalidateKindPrefix,
    reset,
    load,
    save,
    flushSave,
    get filePath() { return filePath; },
    get size() { return cache.size; },
    _cache: cache,
    _pending: pending,
  };
}

module.exports = {
  createRecordCache,
  partitionForAccount,
  isPrivatePartition,
  cacheKey,
  serializeCache,
  isValidEntry,
  RECORD_TTL_MS,
  MISS_TTL_404_MS,
  MISS_TTL_ERROR_MS,
  RECORD_CACHE_MAX,
  PERSIST_CACHE_MAX,
  SAVE_DEBOUNCE_MS,
  CACHE_FILE_NAME,
  PUBLIC_PARTITION,
};