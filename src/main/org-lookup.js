// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: public org lookup client (HUD-7, ticket 1418).
 *
 * Pure module, no Electron: one public GET /api/v1/orgs/{sid} client for
 * the interact-mode lookup windows, following the public SENTRY-API rules
 * (the same rules the citizen client follows):
 * - no sign-in, no token,
 * - User-Agent names SENTRY-HUD and its version,
 * - about one request per second (pacing floor),
 * - local cache (LRU, TTL),
 * - 404: remembered for MISS_TTL_404_MS; 429/503: Retry-After plus jitter,
 *   then exponential backoff; network errors: bounded retries with jitter.
 *
 * The fetch function is injected (deps.fetch) so tests drive it with mocked
 * responses; the module itself never throws on API or network failures.
 * Placeholder records (metadata.is_stub) surface a "looking" state with a
 * re-check delay like the citizen client, but without the automatic
 * re-check timer (the lookup window re-asks when the user retries).
 */

"use strict";

const STUB_POLL_MIN_MS = 15000;   // never poll a placeholder faster
const STUB_POLL_MAX_MS = 30000;
const PACING_MIN_MS = 1000;       // about one request per second
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 100;
const MISS_TTL_404_MS = 10 * 60 * 1000;
const MISS_TTL_ERROR_MS = 60 * 1000;
const MAX_ATTEMPTS = 3;
const BACKOFF_CAP_MS = 60000;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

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

// classifyOutcome(status, data, headers) -> pure decision, testable alone.
function classifyOutcome(status, data, headers) {
  const code = Number(status) || 0;
  const body = data && typeof data === "object" ? data : {};
  const meta = body.metadata && typeof body.metadata === "object" ? body.metadata : {};
  const profile = body.profile && typeof body.profile === "object" ? body.profile : {};
  if (code === 200) {
    if (meta.is_stub === true || profile.is_stub === true) {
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
 * createOrgLookup(deps) -> { lookup(sid), reset, _cache }
 * deps: { fetch(url, init) -> Promise<{ ok, status, headers, json() }>,
 *         version: string, base: string,
 *         now(), sleep(ms), rand() }
 *
 * lookup(sid) -> Promise<{ sid, state, record }>:
 *   state "ready"     -> record is the confirmed org answer
 *   state "looking"   -> placeholder; retryInMs names the re-check delay
 *   state "not_found" -> no public org answer (cached)
 *   state "error"     -> transient failure (cached briefly)
 * Never rejects.
 */
function createOrgLookup(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const doFetch = typeof d.fetch === "function" ? d.fetch : null;
  const now = typeof d.now === "function" ? d.now : () => Date.now();
  const sleep = typeof d.sleep === "function" ? d.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = typeof d.rand === "function" ? d.rand : Math.random;
  const base = String(d.base || "https://sentry.wildknightsquadron.com").replace(/\/+$/, "");
  const version = String(d.version || "0.0.0");
  const userAgent = `SENTRY-HUD/${version} (+https://github.com/Wild-Knight-Squadron/SENTRY-HUD)`;

  const cache = new Map();  // sid(lower) -> { at, ttl, value }
  const pending = new Map(); // sid(lower) -> Promise
  let lastRequestAt = 0;
  let backoffUntil = 0;

  function cacheGet(key) {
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
    cache.delete(key);
    cache.set(key, { at: now(), ttl, value });
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  }

  function entry(sid, state, record, extra) {
    const out = { sid, state, record: record || null };
    if (extra) Object.assign(out, extra);
    return out;
  }

  async function pace() {
    const t = now();
    const wait = Math.max(0, lastRequestAt + PACING_MIN_MS - t, backoffUntil - t);
    if (wait > 0) await sleep(wait);
  }

  async function fetchOnce(key, sid) {
    const url = `${base}/api/v1/orgs/${encodeURIComponent(sid)}`;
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
      return entry(sid, "error", null, { reason: "network" });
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
      return entry(sid, "error", null, { reason: "status-" + status, retryInMs: wait });
    }
    if (decision.kind === "stub") {
      return entry(sid, "looking", data, { retryInMs: decision.stubRetryAfterMs });
    }
    if (decision.kind === "not_found") {
      return entry(sid, "not_found", null);
    }
    if (decision.kind === "error") {
      return entry(sid, "error", null, { reason: "status-" + status });
    }
    return entry(sid, "ready", data);
  }

  async function runLookup(key, sid) {
    let lastRetryInMs = 0;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const res = await fetchOnce(key, sid);
      if (res.state === "ready" || res.state === "not_found") {
        cacheSet(key, res.state === "ready" ? CACHE_TTL_MS : MISS_TTL_404_MS, res);
        return res;
      }
      if (res.state === "looking") return res; // never cached; the user retries
      if (Number.isFinite(Number(res.retryInMs))) lastRetryInMs = Math.max(lastRetryInMs, Number(res.retryInMs));
      if (attempt < MAX_ATTEMPTS) {
        await sleep(Math.min(BACKOFF_CAP_MS, res.retryInMs || PACING_MIN_MS));
      }
    }
    const res = entry(sid, "error", null, { reason: "exhausted" });
    if (lastRetryInMs > 0) res.retryInMs = lastRetryInMs;
    cacheSet(key, MISS_TTL_ERROR_MS, res);
    return res;
  }

  async function lookup(rawSid) {
    const sid = String(rawSid == null ? "" : rawSid).trim();
    if (!sid) return entry("", "error", null, { reason: "bad-sid" });
    const key = sid.toLowerCase();
    const cached = cacheGet(key);
    if (cached) return cached;
    if (pending.has(key)) return pending.get(key);
    const p = runLookup(key, sid).then((res) => {
      pending.delete(key);
      return res;
    }, () => {
      pending.delete(key);
      return entry(key, "error", null, { reason: "internal" });
    });
    pending.set(key, p);
    return p;
  }

  function reset() {
    cache.clear();
    pending.clear();
    lastRequestAt = 0;
    backoffUntil = 0;
  }

  return {
    lookup,
    reset,
    get pacingMinMs() { return PACING_MIN_MS; },
    _cache: cache,
    _pending: pending,
  };
}

module.exports = {
  createOrgLookup,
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
