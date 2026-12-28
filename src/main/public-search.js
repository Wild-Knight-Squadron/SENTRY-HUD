// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: public search client (HUD-7, ticket 1418).
 *
 * Pure module, no Electron: one public GET /api/v1/search client for the
 * interact-mode lookup windows ("search or enter a citizen handle or an
 * org SID/name"). The public SENTRY-API docs list GET /api/v1/search as a
 * public lookup (no sign-in); the Overlay uses the same route. Rules are
 * the same as the citizen/org clients: User-Agent names SENTRY-HUD, about
 * one request per second, never throws.
 *
 * Issue #46 part 2 (#61): successful results ride the shared 1-hour
 * record cache (record-cache.js, persisted across restarts under the
 * public partition); 404s keep the short 10-minute negative TTL; errors
 * stay in memory at most 60 s and are never persisted.
 *
 * The response shape is parsed defensively: only the fields the public
 * docs guarantee are used; unknown items are dropped.
 */

"use strict";

const PACING_MIN_MS = 1000;       // about one request per second
// Issue #46 part 2 (#61): the TTLs come from the shared record cache
// module (1-hour records, short 404 negative, 60 s memory-only errors).
const recordCacheModule = require("./record-cache");
const CACHE_TTL_MS = recordCacheModule.RECORD_TTL_MS;
const CACHE_MAX = 50;
const MISS_TTL_404_MS = recordCacheModule.MISS_TTL_404_MS;
const MISS_TTL_ERROR_MS = recordCacheModule.MISS_TTL_ERROR_MS;
const MAX_ATTEMPTS = 3;
const BACKOFF_CAP_MS = 60000;
const MIN_QUERY_LEN = 2;
const MAX_PER_PAGE = 20;

function jitter(base, rand) {
  const r = typeof rand === "function" ? rand() : Math.random();
  return base + Math.round(base * 0.25 * r);
}

function parseRetryAfterMs(headers) {
  const h = headers && typeof headers.get === "function" ? headers : null;
  if (!h) return 0;
  let raw = "";
  try { raw = String(h.get("retry-after") || "").trim(); } catch { raw = ""; }
  if (!/^\d+(\.\d+)?$/.test(raw)) return 0;
  const secs = Number(raw);
  return Number.isFinite(secs) && secs > 0 ? Math.min(BACKOFF_CAP_MS, Math.round(secs * 1000)) : 0;
}

// One search item -> a renderer-safe { kind, handle, sid, name } or null.
// Junk items are dropped, never kept as blank rows.
function normalizeItem(item) {
  const it = item && typeof item === "object" ? item : {};
  const kind = it.type === "organization" || it.type === "org"
    ? "org"
    : it.type === "citizen" || it.type === "player"
      ? "citizen"
      : "";
  const handle = String(it.handle == null ? "" : it.handle).trim();
  const sid = String(it.sid == null ? "" : it.sid).trim();
  const name = String(it.name == null ? "" : it.name).trim();
  if (!kind) return null;
  if (kind === "citizen" && !handle && !name) return null;
  if (kind === "org" && !sid && !name) return null;
  return { kind, handle, sid, name: name || handle || sid };
}

// parseResults(body) -> [{ kind, handle, sid, name }] (defensive: the
// public docs guarantee a results list; anything else yields []).
function parseResults(body) {
  const b = body && typeof body === "object" ? body : {};
  let list = [];
  if (Array.isArray(b.results)) list = b.results;
  else if (Array.isArray(b.items)) list = b.items;
  else if (Array.isArray(b)) list = b;
  const out = [];
  for (const item of list) {
    if (out.length >= MAX_PER_PAGE) break;
    const n = normalizeItem(item);
    if (n) out.push(n);
  }
  return out;
}

/**
 * createPublicSearch(deps) -> { search(query, opts), reset, _cache }
 * deps: { fetch, version, base,
 *         cache: recordCache instance,  // shared record cache (issue #46
 *                                       // part 2); without it the client
 *                                       // keeps its own in-memory LRU
 *                                       // (the pure-module test path)
 *         now(), sleep(ms), rand() }
 *
 * search(query, opts) -> Promise<{ query, state, results }>:
 *   state "ready"     -> results: renderer-safe items (possibly empty)
 *   state "not_found" -> the API answered 404
 *   state "error"     -> transient failure (retryInMs names the wait)
 *   state "short"     -> the query is shorter than the minimum (no request)
 * Never rejects.
 */
function createPublicSearch(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const doFetch = typeof d.fetch === "function" ? d.fetch : null;
  const now = typeof d.now === "function" ? d.now : () => Date.now();
  const sleep = typeof d.sleep === "function" ? d.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = typeof d.rand === "function" ? d.rand : Math.random;
  const base = String(d.base || "https://sentry.wildknightsquadron.com").replace(/\/+$/, "");
  const version = String(d.version || "0.0.0");
  const userAgent = `SENTRY-HUD/${version} (+https://github.com/Wild-Knight-Squadron/SENTRY-HUD)`;

  // Issue #46 part 2 (#61): the shared record cache (public partition).
  // When no shared cache is injected the client keeps its own in-memory
  // LRU so the pure module stays testable alone.
  const shared = d.cache && typeof d.cache.get === "function" && typeof d.cache.set === "function"
    ? d.cache
    : null;
  const cache = new Map();
  const pending = new Map();
  let lastRequestAt = 0;
  let backoffUntil = 0;

  function sharedKey(key) {
    return recordCacheModule.cacheKey(recordCacheModule.PUBLIC_PARTITION, "search", key);
  }

  function cacheGet(key) {
    if (shared) {
      const hit = shared.get(sharedKey(key));
      return hit && typeof hit === "object" ? hit : null;
    }
    const hit = cache.get(key);
    if (!hit) return null;
    if (now() - hit.at > hit.ttl) {
      cache.delete(key);
      return null;
    }
    cache.delete(key);
    cache.set(key, hit);
    return hit.value;
  }

  function cacheSet(key, ttl, value) {
    if (shared) {
      // Only ready/not_found answers ride the shared record cache (its
      // persist set); an error miss stays in this client's memory map for
      // MISS_TTL_ERROR_MS and is never persisted.
      if (value && (value.state === "ready" || value.state === "not_found")) {
        shared.set(sharedKey(key), {
          state: value.state,
          partition: recordCacheModule.PUBLIC_PARTITION,
          value,
        }, ttl);
      }
      if (value && value.state === "error") {
        cache.delete(key);
        cache.set(key, { at: now(), ttl, value });
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      }
      return;
    }
    cache.delete(key);
    cache.set(key, { at: now(), ttl, value });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }

  async function pace() {
    const t = now();
    const wait = Math.max(0, lastRequestAt + PACING_MIN_MS - t, backoffUntil - t);
    if (wait > 0) await sleep(wait);
  }

  async function fetchOnce(key, query, type) {
    const params = new URLSearchParams({ query });
    if (type === "citizen" || type === "organization") params.set("type", type);
    const url = `${base}/api/v1/search?${params.toString()}`;
    await pace();
    lastRequestAt = now();
    let res;
    try {
      res = await doFetch(url, {
        method: "GET",
        headers: { Accept: "application/json", "User-Agent": userAgent },
      });
    } catch {
      backoffUntil = now() + jitter(BACKOFF_CAP_MS / 4, rand);
      return { state: "error", reason: "network" };
    }
    const status = Number(res && res.status) || 0;
    let data = null;
    if (res && typeof res.json === "function") {
      try { data = await res.json(); } catch { data = null; }
    }
    if (status === 200) {
      const out = { state: "ready", results: parseResults(data) };
      cacheSet(key, CACHE_TTL_MS, out);
      return out;
    }
    if (status === 404) {
      const out = { state: "not_found", results: [] };
      // The 404 keeps the short negative TTL (the shared 10 minutes, not
      // the hour) - the same rule as the citizen/org clients.
      cacheSet(key, MISS_TTL_404_MS, out);
      return out;
    }
    if (status === 429 || status === 503 || status >= 500) {
      const wait = jitter(Math.max(parseRetryAfterMs(res && res.headers), PACING_MIN_MS), rand);
      backoffUntil = now() + wait;
      return { state: "error", reason: "status-" + status, retryInMs: wait };
    }
    return { state: "error", reason: "status-" + status };
  }

  async function runSearch(key, query, type) {
    let lastRetryInMs = 0;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const res = await fetchOnce(key, query, type);
      if (res.state === "ready" || res.state === "not_found") return res;
      if (Number.isFinite(Number(res.retryInMs))) lastRetryInMs = Math.max(lastRetryInMs, Number(res.retryInMs));
      if (attempt < MAX_ATTEMPTS) {
        await sleep(Math.min(BACKOFF_CAP_MS, res.retryInMs || PACING_MIN_MS));
      }
    }
    const out = { state: "error", results: [], reason: "exhausted" };
    if (lastRetryInMs > 0) out.retryInMs = lastRetryInMs;
    cacheSet(key, MISS_TTL_ERROR_MS, out);
    return out;
  }

  async function search(rawQuery, opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const query = String(rawQuery == null ? "" : rawQuery).trim();
    const type = o.type === "citizen" || o.type === "organization" ? o.type : "";
    if (query.length < MIN_QUERY_LEN) {
      return { query, state: "short", results: [] };
    }
    const key = `${type}|${query.toLowerCase()}`;
    const cached = cacheGet(key);
    if (cached) return cached;
    if (pending.has(key)) return pending.get(key);
    const p = runSearch(key, query, type).then((res) => {
      pending.delete(key);
      return res;
    }, () => {
      pending.delete(key);
      return { query, state: "error", results: [], reason: "internal" };
    });
    pending.set(key, p);
    return p;
  }

  function reset() {
    // Issue #46 part 2 (#61): a reader reset must NOT wipe the shared
    // 1-hour record cache (records stay valid for the hour); only this
    // client's own memory map (error misses) and in-flight state drop.
    if (!shared) cache.clear();
    else {
      for (const key of Array.from(cache.keys())) cache.delete(key);
    }
    pending.clear();
    lastRequestAt = 0;
    backoffUntil = 0;
  }

  return {
    search,
    reset,
    get pacingMinMs() { return PACING_MIN_MS; },
    _cache: cache,
    _pending: pending,
  };
}

module.exports = {
  createPublicSearch,
  parseResults,
  normalizeItem,
  MIN_QUERY_LEN,
  MAX_PER_PAGE,
  PACING_MIN_MS,
  CACHE_TTL_MS,
  MISS_TTL_404_MS,
  MISS_TTL_ERROR_MS,
};
