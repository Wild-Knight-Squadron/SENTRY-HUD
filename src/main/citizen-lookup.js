// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: public citizen lookup client (HUD-3, ticket 1414).
 *
 * Pure module, no Electron: one public GET /api/v1/citizens/{handle} client
 * for the in-game name tags, following the public SENTRY-API rules:
 * - no sign-in, no token; stored-data-only option (DB/cache-only, the
 *   public API's own query parameter name is kept on the request),
 * - User-Agent names SENTRY-HUD and its version,
 * - about one request per second (pacing floor),
 * - local cache: successful records ride the shared 1-hour record cache
 *   (issue #46 part 2: record-cache.js, persisted across restarts under
 *   the public partition); 404s keep the short 10-minute negative TTL;
 *   errors stay in memory at most 60 s and are never persisted,
 * - placeholder records (metadata.is_stub) get a "Looking up..." state and
 *   are re-checked after retry_after_hint, never faster than STUB_POLL_MIN_MS,
 * - 404: remembered for MISS_TTL_404_MS; 429/503: Retry-After plus jitter,
 *   then exponential backoff; network errors: bounded retries with jitter.
 *
 * The fetch function is injected (deps.fetch) so tests drive it with mocked
 * responses; the module itself never throws on API or network failures.
 */

"use strict";

const STUB_POLL_MIN_MS = 15000;   // ticket: never poll a placeholder faster
const STUB_POLL_MAX_MS = 30000;
const PACING_MIN_MS = 1000;       // about one request per second
// Issue #46 part 2: successful records use the shared record cache TTL
// (1 hour, persisted); the miss TTLs come from the shared module too.
const recordCacheModule = require("./record-cache");
const CACHE_TTL_MS = recordCacheModule.RECORD_TTL_MS;
const CACHE_MAX = 200;
const MISS_TTL_404_MS = recordCacheModule.MISS_TTL_404_MS;
const MISS_TTL_ERROR_MS = recordCacheModule.MISS_TTL_ERROR_MS;
const MAX_ATTEMPTS = 3;
const BACKOFF_CAP_MS = 60000;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function jitter(base, rand) {
  // Retry-After plus random jitter, per the API client rules.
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

// classifyOutcome(status, data, headers) -> pure decision, testable alone.
// Returns { kind: "ready"|"stub"|"not_found"|"retry"|"error",
//           retryAfterMs, stubRetryAfterMs, cacheMs }.
function classifyOutcome(status, data, headers) {
  const code = Number(status) || 0;
  const body = data && typeof data === "object" ? data : {};
  const meta = body.metadata && typeof body.metadata === "object" ? body.metadata : {};
  if (code === 200) {
    if (meta.is_stub === true) {
      const hint = Number(meta.retry_after_hint);
      const stubMs = clamp(
        Number.isFinite(hint) && hint > 0 ? Math.round(hint * 1000) : STUB_POLL_MIN_MS,
        STUB_POLL_MIN_MS,
        STUB_POLL_MAX_MS,
      );
      return { kind: "stub", retryAfterMs: 0, stubRetryAfterMs: stubMs, cacheMs: 0 };
    }
    return { kind: "ready", retryAfterMs: 0, stubRetryAfterMs: 0, cacheMs: CACHE_TTL_MS };
  }
  if (code === 404) {
    return { kind: "not_found", retryAfterMs: 0, stubRetryAfterMs: 0, cacheMs: MISS_TTL_404_MS };
  }
  if (code === 429 || code === 503 || code >= 500) {
    return { kind: "retry", retryAfterMs: parseRetryAfterMs(headers), stubRetryAfterMs: 0, cacheMs: MISS_TTL_ERROR_MS };
  }
  return { kind: "error", retryAfterMs: 0, stubRetryAfterMs: 0, cacheMs: MISS_TTL_ERROR_MS };
}

/**
 * createCitizenLookup(deps) -> { lookup(handle), state, reset, _cache }
 * deps: { fetch(url, init) -> Promise<{ ok, status, headers, json() }>,
 *         version: string,             // for the User-Agent
 *         base: string,                // API base (default the public API)
 *         storedOnly: boolean,         // true = stored-data-only option (no live RSI checks)
 *         cache: recordCache instance,  // shared record cache (issue #46
 *                                       // part 2); without it the client
 *                                       // keeps its own in-memory LRU
 *                                       // (the pure-module test path)
 *         now(), sleep(ms), rand() }   // injectable for tests
 *
 * lookup(handle) -> Promise<{ handle, state, record }>:
 *   state "ready"    -> record is the confirmed citizen answer
 *   state "looking"  -> placeholder; re-check scheduled after stubRetryAfterMs
 *   state "not_found"-> RSI reported no public profile (cached)
 *   state "error"    -> transient failure; retried after miss TTL
 * Never rejects. Cached answers (including stub/not_found/error misses) are
 * served within their TTL; in-flight duplicates share one request.
 */
function createCitizenLookup(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const doFetch = typeof d.fetch === "function" ? d.fetch : null;
  const now = typeof d.now === "function" ? d.now : () => Date.now();
  const sleep = typeof d.sleep === "function" ? d.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const setTimer = typeof d.setTimer === "function" ? d.setTimer : (fn, ms) => setTimeout(fn, ms);
  const clearTimer = typeof d.clearTimer === "function" ? d.clearTimer : (id) => clearTimeout(id);
  const rand = typeof d.rand === "function" ? d.rand : Math.random;
  const base = String(d.base || "https://sentry.wildknightsquadron.com").replace(/\/+$/, "");
  const version = String(d.version || "0.0.0");
  const storedOnly = d.storedOnly === true; // default: live lookup allowed
  const userAgent = `SENTRY-HUD/${version} (+https://github.com/Wild-Knight-Squadron/SENTRY-HUD)`;

  // Issue #46 part 2: the shared record cache (public partition). When no
  // shared cache is injected the client keeps its own in-memory LRU so the
  // pure module stays testable alone.
  const shared = d.cache && typeof d.cache.get === "function" && typeof d.cache.set === "function"
    ? d.cache
    : null;
  const cache = new Map();       // handle(lower) -> { at, ttl, value: entry }
  const pending = new Map();     // handle(lower) -> Promise
  const stubTimers = new Map();  // handle(lower) -> timeout id
  let lastRequestAt = 0;
  let backoffUntil = 0;

  function sharedKey(handleKey) {
    return recordCacheModule.cacheKey(recordCacheModule.PUBLIC_PARTITION, "citizen", handleKey);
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
      // Errors are never persisted and never cached for the hour: the
      // shared record cache only keeps ready/not_found (its persist set);
      // an error miss stays in this client's memory map for MISS_TTL_ERROR_MS.
      if (shared && value && (value.state === "ready" || value.state === "not_found")) {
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

  function entry(handle, state, record, extra) {
    const out = { handle, state, record: record || null };
    if (extra) Object.assign(out, extra);
    return out;
  }

  async function pace() {
    // About one request per second, and never inside a server backoff.
    const t = now();
    const waitPacing = Math.max(0, lastRequestAt + PACING_MIN_MS - t);
    const waitBackoff = Math.max(0, backoffUntil - t);
    const wait = Math.max(waitPacing, waitBackoff);
    if (wait > 0) await sleep(wait);
  }

  function scheduleStubRecheck(key, handle, delayMs) {
    if (stubTimers.has(key)) return;
    const id = setTimer(() => {
      stubTimers.delete(key);
      // A placeholder is never cached, so the re-check always asks again
      // (paced; never faster than the stub floor by construction).
      pending.delete(key);
      runLookup(key, handle).then((res) => {
        if (onEntry) {
          try { onEntry(res); } catch { /* observer never breaks a lookup */ }
        }
      }, () => {});
    }, delayMs);
    stubTimers.set(key, id);
  }

  let onEntry = null; // optional observer: (entry) => void after each lookup

  async function fetchOnce(key, handle) {
    const url = `${base}/api/v1/citizens/${encodeURIComponent(handle)}${storedOnly ? "?scrape=false" : ""}`;
    await pace();
    lastRequestAt = now();
    let res;
    try {
      res = await doFetch(url, {
        method: "GET",
        headers: { Accept: "application/json", "User-Agent": userAgent },
      });
    } catch (err) {
      // Network error: bounded exponential backoff with jitter, then error.
      backoffUntil = now() + jitter(BACKOFF_CAP_MS / 4, rand);
      return entry(handle, "error", null, { reason: "network" });
    }
    const status = Number(res && res.status) || 0;
    let data = null;
    if (res && typeof res.json === "function") {
      try { data = await res.json(); } catch { data = null; }
    }
    const decision = classifyOutcome(status, data, res && res.headers);
    if (decision.kind === "retry") {
      const wait = jitter(Math.max(decision.retryAfterMs, PACING_MIN_MS), rand);
      backoffUntil = now() + wait;
      return entry(handle, "error", null, { reason: "status-" + status, retryInMs: wait });
    }
    if (decision.kind === "stub") {
      const e = entry(handle, "looking", data, { retryInMs: decision.stubRetryAfterMs });
      scheduleStubRecheck(key, handle, decision.stubRetryAfterMs);
      return e;
    }
    if (decision.kind === "not_found") {
      return entry(handle, "not_found", null);
    }
    if (decision.kind === "error") {
      return entry(handle, "error", null, { reason: "status-" + status });
    }
    return entry(handle, "ready", data);
  }

  async function runLookup(key, handle) {
    // Up to MAX_ATTEMPTS transient retries (429/503/network), each paced.
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const res = await fetchOnce(key, handle);
      if (res.state === "ready" || res.state === "not_found") {
        cacheSet(key, res.state === "ready" ? CACHE_TTL_MS : MISS_TTL_404_MS, res);
        return res;
      }
      if (res.state === "looking") {
        // A placeholder is not cached: its own re-check timer decides when
        // to ask again (never faster than STUB_POLL_MIN_MS).
        return res;
      }
      if (attempt < MAX_ATTEMPTS) {
        await sleep(Math.min(BACKOFF_CAP_MS, res.retryInMs || PACING_MIN_MS));
      }
    }
    const res = entry(handle, "error", null, { reason: "exhausted" });
    cacheSet(key, MISS_TTL_ERROR_MS, res);
    return res;
  }

  async function lookup(rawHandle) {
    const handle = String(rawHandle == null ? "" : rawHandle).trim();
    if (!handle) return entry("", "error", null, { reason: "bad-handle" });
    const key = handle.toLowerCase();
    const cached = cacheGet(key);
    if (cached) return cached;
    if (pending.has(key)) return pending.get(key);
    const p = runLookup(key, handle).then((res) => {
      pending.delete(key);
      if (onEntry) {
        try { onEntry(res); } catch { /* observer never breaks a lookup */ }
      }
      return res;
    }, (err) => {
      pending.delete(key);
      return entry(key, "error", null, { reason: "internal" });
    });
    pending.set(key, p);
    return p;
  }

  function reset() {
    // Issue #46 part 2: a reader reset must NOT wipe the shared 1-hour
    // record cache (the records stay valid for the hour); only this
    // client's own memory map (error misses) and in-flight state drop.
    if (!shared) cache.clear();
    else {
      for (const key of Array.from(cache.keys())) cache.delete(key);
    }
    pending.clear();
    for (const id of stubTimers.values()) clearTimer(id);
    stubTimers.clear();
    lastRequestAt = 0;
    backoffUntil = 0;
  }

  return {
    lookup,
    reset,
    get pacingMinMs() { return PACING_MIN_MS; },
    set onEntry(fn) { onEntry = typeof fn === "function" ? fn : null; },
    _cache: cache,
    _pending: pending,
  };
}

module.exports = {
  createCitizenLookup,
  classifyOutcome,
  STUB_POLL_MIN_MS,
  STUB_POLL_MAX_MS,
  PACING_MIN_MS,
  CACHE_TTL_MS,
  CACHE_MAX,
  MISS_TTL_404_MS,
  MISS_TTL_ERROR_MS,
  MAX_ATTEMPTS,
};
