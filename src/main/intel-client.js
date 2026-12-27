// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: private intel client (v0.1.6 foundation, issue #25).
 *
 * Pure module, no Electron: the signed-in-only GET
 * /api/v1/intel/target/{target_type}/{target_id} client. It needs a
 * signed-in NAVCOM-ID session or a SENTRY API key with intel.read; the
 * credential is passed per call by the main process (it lives in the main
 * process only and is NEVER exposed to a renderers, logged or cached).
 *
 * Rules:
 * - only request when an account is signed in AND a selected field,
 *   column, filter or group needs private intel,
 * - on 401/403 (signed out, or a key without intel.read) the private
 *   fields are marked unknown and everything else keeps working,
 * - paced (about one request per second), LRU + TTL cache with the signed-in
 *   account in every key (issue #51: one account can NEVER be served another
 *   account's private intel; the credential itself is never part of a key),
 *   429/503 Retry-After with jitter then backoff, never throws.
 */

"use strict";

const recordCacheModule = require("./record-cache");

const PACING_MIN_MS = 1000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const MISS_TTL_ERROR_MS = 60 * 1000;
const BACKOFF_CAP_MS = 60000;
const MAX_TARGETS_PER_BATCH = 1; // the intel route is one target per request
const CACHE_MAX_ENTRIES = 200;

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

function normalizeTargetType(value) {
  const t = String(value == null ? "" : value).trim().toLowerCase();
  return t === "org" || t === "organization" ? "organization" : t === "citizen" ? "citizen" : "";
}

// classifyOutcome(status, data, headers) -> pure decision.
// kind: "ok" | "unauthorized" (401/403: private fields stay unknown) |
//       "retry" (429/503/5xx) | "error".
function classifyOutcome(status, data, headers) {
  const code = Number(status) || 0;
  if (code === 200) return { kind: "ok", retryAfterMs: 0 };
  if (code === 401 || code === 403) return { kind: "unauthorized", retryAfterMs: 0 };
  if (code === 429 || code === 503 || code >= 500) {
    return { kind: "retry", retryAfterMs: parseRetryAfterMs(headers) };
  }
  return { kind: "error", retryAfterMs: 0 };
}

// Parse the intel answer into the fields the catalog needs. Shapes follow
// the Overlay intel contract: { own: { tags }, incoming: { tags: [{tag}] },
// org: { tags: [{tag}] }, summary: { effective_reputation, note_count } }.
function parseIntel(data) {
  const d = data && typeof data === "object" ? data : {};
  const own = d.own && typeof d.own === "object" ? d.own : {};
  const incoming = d.incoming && typeof d.incoming === "object" ? d.incoming : {};
  const org = d.org && typeof d.org === "object" ? d.org : {};
  const summary = d.summary && typeof d.summary === "object" ? d.summary : {};

  const ownTags = (Array.isArray(own.tags) ? own.tags : [])
    .map((t) => String(typeof t === "string" ? t : (t && t.tag) || "").trim())
    .filter(Boolean);
  const incomingTags = (Array.isArray(incoming.tags) ? incoming.tags : [])
    .map((t) => String(typeof t === "string" ? t : (t && t.tag) || "").trim())
    .filter(Boolean);
  const orgTags = (Array.isArray(org.tags) ? org.tags : [])
    .map((t) => String(typeof t === "string" ? t : (t && t.tag) || "").trim())
    .filter(Boolean);

  // privateTags = own + incoming + org tags, deduplicated, same order.
  const all = [];
  for (const t of ownTags.concat(incomingTags, orgTags)) {
    if (!all.some((x) => x.toLowerCase() === t.toLowerCase())) all.push(t);
  }

  // effective_reputation may be a number or { score } (the Overlay rule).
  let privateRep = null;
  const eff = summary.effective_reputation;
  if (eff !== null && eff !== undefined) {
    const n = Number(eff && typeof eff === "object" ? eff.score : eff);
    if (Number.isFinite(n)) privateRep = n;
  }
  const noteCount = Number(summary.note_count);
  return {
    privateTags: all,
    privateOwnTags: ownTags,
    privateSharedTags: incomingTags.concat(orgTags),
    privateRep,
    privateNoteCount: Number.isFinite(noteCount) ? noteCount : null,
  };
}

/**
 * createIntelClient(deps) -> { target(type, id, credential), reset }
 * deps: { fetch(url, init) -> Promise<{ ok, status, headers, json() }>,
 *         version, base,
 *         accountPartition(): string|null,  // the CURRENT signed-in account
 *                                       // partition (issue #51). Every
 *                                       // cache key carries it, so one
 *                                       // account is never served another
 *                                       // account's private intel. Without
 *                                       // it the client derives a stable,
 *                                       // credential-shape partition
 *                                       // (never the credential value).
 *         now(), sleep(ms), rand() }
 *
 * target(type, id, credential) -> Promise<{ state, intel }>:
 *   state "ok"          -> intel is the parsed { privateTags, ... }
 *   state "unauthorized"-> 401/403: private fields stay unknown
 *   state "error"       -> transient failure or no fetch wired
 *   state "no-credential" -> the caller is signed out (zero requests)
 * Never rejects.
 */
function createIntelClient(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const doFetch = typeof d.fetch === "function" ? d.fetch : null;
  const now = typeof d.now === "function" ? d.now : () => Date.now();
  const sleep = typeof d.sleep === "function" ? d.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = typeof d.rand === "function" ? d.rand : Math.random;
  const base = String(d.base || "").replace(/\/+$/, "");
  const version = String(d.version || "0.0.0");
  const userAgent = "SENTRY-HUD/" + version + " (+https://github.com/Wild-Knight-Squadron/SENTRY-HUD)";

  const cache = new Map(); // "<partition>:type/id" -> { at, ttl, value }
  const pending = new Map();
  let lastRequestAt = 0;
  let backoffUntil = 0;

  // Issue #51: the account partition every cache key carries. The injected
  // accountPartition() (the signed-in account from the main process) wins;
  // without it a stable, opaque partition is derived from the credential's
  // SHAPE - a non-reversible hash id, NEVER the credential value itself.
  // Same credential shape -> same partition (cached intel is reused); a
  // different account -> a different partition, so one account is never
  // served another account's private intel.
  const partitionFn = typeof d.accountPartition === "function" ? d.accountPartition : null;

  function accountPartitionFor(credential) {
    if (partitionFn) {
      const p = partitionFn();
      if (typeof p === "string" && p) return p;
    }
    const cred = String(credential == null ? "" : credential).trim();
    if (!cred) return "";
    let h = 0;
    for (let i = 0; i < cred.length; i += 1) {
      h = ((h * 31) + cred.charCodeAt(i)) | 0;
    }
    return "account:cred-" + (h >>> 0).toString(36);
  }

  function cacheGet(key) {
    const hit = cache.get(key);
    if (!hit) return null;
    if (now() - hit.at > hit.ttl) { cache.delete(key); return null; }
    return hit.value;
  }

  function cacheSet(key, ttl, value) {
    cache.delete(key);
    cache.set(key, { at: now(), ttl, value });
    while (cache.size > CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
  }

  async function pace() {
    const t = now();
    const wait = Math.max(0, lastRequestAt + PACING_MIN_MS - t, backoffUntil - t);
    if (wait > 0) await sleep(wait);
  }

  async function target(rawType, rawId, credential) {
    const type = normalizeTargetType(rawType);
    const id = String(rawId == null ? "" : rawId).trim();
    if (!type || !id) return { state: "error", intel: null };
    const cred = String(credential == null ? "" : credential).trim();
    if (!cred || !base || !doFetch) {
      // Signed out (or nothing wired): private fields stay unknown, zero
      // requests are made. A signed-out caller never reads a private
      // partition either.
      return { state: "no-credential", intel: null };
    }
    const partition = accountPartitionFor(cred);
    if (!partition) return { state: "error", intel: null };
    // Issue #51: the cache key carries the account partition; the
    // credential itself never rides in a key.
    const key = recordCacheModule.cacheKey(partition, "intel", type + "/" + id.toLowerCase());
    const cached = cacheGet(key);
    if (cached) return cached;
    if (pending.has(key)) return pending.get(key);
    const p = (async () => {
      const url = base + "/api/v1/intel/target/" + type + "/" + encodeURIComponent(id);
      let out;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        await pace();
        lastRequestAt = now();
        let res;
        try {
          res = await doFetch(url, {
            method: "GET",
            headers: {
              Accept: "application/json",
              Authorization: "Bearer " + cred,
              "User-Agent": userAgent,
            },
          });
        } catch (err) {
          if (process.env.HUD_INTEL_DEBUG) console.error("intel fetch error:", err && err.stack || err);
          out = { state: "error", intel: null };
          break;
        }
        const status = Number(res && res.status) || 0;
        let data = null;
        if (res && typeof res.json === "function") {
          try { data = await res.json(); } catch { data = null; }
        }
        const decision = classifyOutcome(status, data, res && res.headers);
        if (decision.kind === "ok") {
          const intel = parseIntel(data);
          out = { state: "ok", intel };
          cacheSet(key, CACHE_TTL_MS, out);
          break;
        }
        if (decision.kind === "unauthorized") {
          // Signed out or a key without intel.read: private fields stay
          // unknown; everything else keeps working. Cached briefly so a
          // burst of fields does not repeat the refused request.
          out = { state: "unauthorized", intel: null };
          cacheSet(key, MISS_TTL_ERROR_MS, out);
          break;
        }
        if (decision.kind === "retry") {
          const wait = jitter(Math.max(decision.retryAfterMs, PACING_MIN_MS), rand);
          backoffUntil = now() + wait;
          out = { state: "error", intel: null };
          if (attempt === 1) {
            await sleep(Math.min(BACKOFF_CAP_MS, wait));
            continue;
          }
          cacheSet(key, MISS_TTL_ERROR_MS, out);
          break;
        }
        out = { state: "error", intel: null };
        cacheSet(key, MISS_TTL_ERROR_MS, out);
        break;
      }
      pending.delete(key);
      return out;
    })();
    pending.set(key, p);
    return p;
  }

  function reset() {
    // Issue #51: a reset drops this client's own map only. The shared
    // record cache (when wired in part 2) is cleared through its explicit
    // clearAccount/clearAll surface on auth change, never here.
    cache.clear();
    pending.clear();
    lastRequestAt = 0;
    backoffUntil = 0;
  }

  return { target, reset, _cache: cache };
}

module.exports = {
  createIntelClient,
  classifyOutcome,
  parseIntel,
  normalizeTargetType,
  PACING_MIN_MS,
  CACHE_TTL_MS,
  MAX_TARGETS_PER_BATCH,
};