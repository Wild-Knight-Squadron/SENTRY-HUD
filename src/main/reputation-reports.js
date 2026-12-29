// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: public reputation report client (HUD-6, ticket 1417).
 *
 * Pure module, no Electron: the SENTRY-HUD client for the public
 * reputation feature, coded against the SENTRY-API draft contract
 * (branch astra/public-reputation-api, schema id sentry.reputation.public.v1):
 *
 * - GET  /api/v1/reputation/tags/catalog            -> the tag catalog
 *   (no auth; the frozen FALLBACK_CATALOG below mirrors the contract's
 *   single source of truth so the UI works when the API is unreachable
 *   or the feature flag is off)
 * - GET  /api/v1/public/reputation/citizens/{handle}
 *   GET  /api/v1/public/reputation/orgs/{sid}       -> the public view
 *   (no auth; optional widget display, never blocks basic lookups)
 * - POST /api/v1/reputation/target/{target_type}/{target_id}/entries
 *   body: { visibility, anonymous, tag_ids }  -> the Entry shape
 *   (NAVCOM-ID session auth only: the draft contract refuses sen_ API
 *   tokens with 403; flag off answers 404 like an unknown route;
 *   per-account rate limits answer 429 + Retry-After).
 *   Issue #74: the body NEVER carries a score - the HUD no longer takes a
 *   manual rep value and the API computes scores from the conduct tags.
 *   The API's own score answers (null after the cutover, a number before)
 *   are tolerated everywhere they are read.
 * - DELETE /api/v1/reputation/target/{target_type}/{target_id}/entries/{entry_id}
 *   withdraws the signed-in viewer's own entry (issue #74: legacy reports
 *   with no tags must be withdrawable without adding one; success answers
 *   204 No Content with an empty body)
 * - PUT /api/v1/reputation/target/{target_type}/{target_id}/entries/{entry_id}
 *   body: { anonymous } only -> switches the viewer's own entry between
 *   named and anonymous, also without adding a tag (issue #74)
 * - GET /api/v1/reputation/target/{target_type}/{target_id}?view=public
 *   the target's public view; with a NAVCOM session it carries the
 *   viewer's own entries under your_entries.public (issue #74 review:
 *   the ".../entries" list route is POST-only, a GET there is 405)
 * - GET /api/v1/reputation/entries/mine (paged)
 *   Review fix (Dec 2026): each item carries a nested
 *   target: { type, id }, and pagination uses the response field
 *   next_before_id with the query parameter before_id.
 *   the viewer's own entries; the fallback used to find the viewer's
 *   entry on one target when the public view does not carry it
 *
 * Rules encoded here (from the draft contract):
 * - tags only: every entry carries at least one catalog tag id (issue
 *   #74); no score is ever sent or validated. Responses may carry
 *   score: null (after the cutover) or a stored number (a legacy report);
 *   the client keeps parseEntry/parsePublicView tolerant of both and the
 *   report UI never displays the number;
 * - tag ids must come from the catalog (free text is never accepted),
 *   at most MAX_TAGS_PER_ENTRY (8) tags per entry, no duplicates;
 * - playstyle tags never affect the score (the client only groups them
 *   for display; the server decides);
 * - a 404 on a reputation route means "feature unavailable" (flag off
 *   is indistinguishable from an unknown route): the caller disables
 *   report actions with a short message, never fails loudly. Exception
 *   (issue #74 review): on the per-entry route (DELETE/PUT one entry) a
 *   404 also means "this entry no longer exists" - it is reported as
 *   such and never marks the feature unavailable;
 * - the catalog is cached (TTL); public views are cached per target;
 * - requests are paced (about one per second) with Retry-After + jitter
 *   backoff; the module never throws on API or network failures.
 *
 * The fetch function is injected (deps.fetch) so tests drive it with
 * mocked responses; the account credential is passed per call and is
 * NEVER logged, cached or returned to a renderer.
 */

"use strict";

const PACING_MIN_MS = 1000;       // about one request per second
// Issue #46 part 2: successful public reputation views ride the shared
// record cache TTL (1 hour, persisted under the public partition); the
// catalog keeps its 30-minute in-memory cache (never persisted: it is
// config data, not a record lookup).
const recordCacheModule = require("./record-cache");
const CATALOG_TTL_MS = 30 * 60 * 1000;
const VIEW_TTL_MS = recordCacheModule.RECORD_TTL_MS;
const MISS_TTL_ERROR_MS = recordCacheModule.MISS_TTL_ERROR_MS;
const BACKOFF_CAP_MS = 60000;
const MAX_TAGS_PER_ENTRY = 8;     // the contract's MAX_TAGS_PER_ENTRY
const MY_ENTRIES_MAX_PAGES = 10;  // cap for the entries/mine fallback paging
const SCORE_MIN = 0;
const SCORE_MAX = 100;

// The frozen tag catalog: mirrors the contract's single source of truth
// (the draft branch's reputation tag catalog module). Used when the
// catalog API is unreachable or the feature flag is off, so the report
// UI can still list tags. Ids/labels/kinds/polarities only; the contract
// keeps internal descriptions out of every API response and this module
// never carries them.
const FALLBACK_CATALOG = [
  // Playstyle: neutral, never affects the score.
  { tag_id: "pvp", kind: "playstyle", label: "PvP-focused", polarity: null },
  { tag_id: "pirate", kind: "playstyle", label: "Pirate", polarity: null },
  { tag_id: "bounty_hunter", kind: "playstyle", label: "Bounty hunter", polarity: null },
  { tag_id: "mercenary", kind: "playstyle", label: "Mercenary", polarity: null },
  { tag_id: "trader", kind: "playstyle", label: "Trader", polarity: null },
  { tag_id: "medic", kind: "playstyle", label: "Medic", polarity: null },
  { tag_id: "escort", kind: "playstyle", label: "Escort", polarity: null },
  { tag_id: "salvager", kind: "playstyle", label: "Salvager", polarity: null },
  { tag_id: "explorer", kind: "playstyle", label: "Explorer", polarity: null },
  // Conduct positive: raises the score.
  { tag_id: "honorable", kind: "conduct", label: "Honorable", polarity: "positive" },
  { tag_id: "reliable", kind: "conduct", label: "Reliable", polarity: "positive" },
  { tag_id: "helpful", kind: "conduct", label: "Helpful", polarity: "positive" },
  // Conduct negative: lowers the score.
  { tag_id: "scammer", kind: "conduct", label: "Scammer", polarity: "negative" },
  { tag_id: "exploiter", kind: "conduct", label: "Exploiter", polarity: "negative" },
  { tag_id: "safe_zone_abuse", kind: "conduct", label: "Safe-zone abuse", polarity: "negative" },
  { tag_id: "stream_sniper", kind: "conduct", label: "Stream sniping", polarity: "negative" },
  { tag_id: "harassment", kind: "conduct", label: "Harassment", polarity: "negative" },
  { tag_id: "spy", kind: "conduct", label: "Spy", polarity: "negative" },
  { tag_id: "murderhobo", kind: "conduct", label: "Murderhobo", polarity: "negative" },
  // Conduct negative (appended by the contract's #1393 batch).
  { tag_id: "betrayer_teamkiller", kind: "conduct", label: "Betrayer / Teamkiller", polarity: "negative" },
  { tag_id: "beacon_trapper", kind: "conduct", label: "Beacon Trapper", polarity: "negative" },
  { tag_id: "ransom_breaker", kind: "conduct", label: "Ransom Breaker", polarity: "negative" },
  { tag_id: "combat_logger", kind: "conduct", label: "Combat Logger", polarity: "negative" },
  { tag_id: "suspected_impersonator", kind: "conduct", label: "Suspected Impersonator", polarity: "negative" },
  // Conduct positive (appended by the contract's #1393 batch).
  { tag_id: "fair_pvp_good_sport", kind: "conduct", label: "Fair PvP / Good Sport", polarity: "positive" },
  { tag_id: "reliable_trader_broker", kind: "conduct", label: "Reliable Trader / Broker", polarity: "positive" },
  { tag_id: "good_leader_fc", kind: "conduct", label: "Good Leader / FC", polarity: "positive" },
  { tag_id: "new_player_friendly", kind: "conduct", label: "New-Player Friendly / Guide", polarity: "positive" },
];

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

function normalizeTargetType(value) {
  const t = String(value == null ? "" : value).trim().toLowerCase();
  return t === "org" ? "org" : t === "citizen" ? "citizen" : "";
}

// Case-insensitive target-id comparison (issue #74 review round 3). The
// API stores citizen handles in lowercase and organization SIDs in
// uppercase, but a report target can be opened with either casing (a
// search result, a contact book entry). Org SIDs never differ only by
// case between two distinct orgs, so a case-insensitive compare is safe
// for both kinds. Trim only: the API never pads ids.
function sameTargetId(a, b) {
  return String(a == null ? "" : a).trim().toLowerCase()
    === String(b == null ? "" : b).trim().toLowerCase();
}

// normalizeScore(value) -> integer 0..100 or null (tags only). Junk -> null.
function normalizeScore(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const i = Math.trunc(n);
  if (i < SCORE_MIN || i > SCORE_MAX) return null;
  return i;
}

// normalizeTagIds(list, knownIds) -> { ok, tagIds, error }.
// Drops unknown/duplicate/non-string ids; enforces the 8-tag cap.
function normalizeTagIds(list, knownIds) {
  const known = Array.isArray(knownIds) && knownIds.length ? knownIds : FALLBACK_CATALOG.map((t) => t.tag_id);
  const src = Array.isArray(list) ? list : [];
  const out = [];
  for (const raw of src) {
    const id = String(raw == null ? "" : raw).trim();
    if (!id) continue;
    if (known.indexOf(id) === -1) return { ok: false, error: "unknown tag" };
    if (out.indexOf(id) !== -1) return { ok: false, error: "duplicate tag" };
    out.push(id);
  }
  if (out.length > MAX_TAGS_PER_ENTRY) return { ok: false, error: "too many tags" };
  return { ok: true, tagIds: out, error: "" };
}

// classifyOutcome(status, data, headers) -> pure decision, testable alone.
// Returns { kind, detail, retryAfterMs, cacheMs }:
//   kind "ok"        -> data is the answer
//   kind "unavailable" -> 404: feature flag off / unknown route (the
//     contract makes both indistinguishable); the caller disables the
//     report actions with a short message
//   kind "retry"     -> 429/5xx: Retry-After plus jitter backoff
//   kind "error"     -> anything else (401/403/422/other)
function classifyOutcome(status, data, headers) {
  const code = Number(status) || 0;
  const body = data && typeof data === "object" ? data : {};
  let detail = "";
  if (body && typeof body.detail === "string") detail = body.detail.slice(0, 160);
  if (code === 200 || code === 201) {
    return { kind: "ok", detail: "", retryAfterMs: 0, cacheMs: 0 };
  }
  if (code === 404) {
    return { kind: "unavailable", detail: "", retryAfterMs: 0, cacheMs: MISS_TTL_ERROR_MS };
  }
  if (code === 429 || code === 503 || code >= 500) {
    return { kind: "retry", detail, retryAfterMs: parseRetryAfterMs(headers), cacheMs: MISS_TTL_ERROR_MS };
  }
  return { kind: "error", detail, retryAfterMs: 0, cacheMs: MISS_TTL_ERROR_MS };
}

// Parse the catalog answer into tag entries. Junk or an empty list falls
// back to the frozen catalog (the UI always has tags to offer).
function parseCatalog(data) {
  const items = data && Array.isArray(data.tags) ? data.tags : [];
  const out = [];
  for (const raw of items) {
    const t = raw && typeof raw === "object" ? raw : {};
    const id = String(t.tag_id == null ? "" : t.tag_id).trim();
    const kind = t.kind === "conduct" || t.kind === "playstyle" ? t.kind : "";
    if (!id || !kind) continue;
    const polarity = kind === "conduct"
      ? (t.polarity === "positive" || t.polarity === "negative" ? t.polarity : null)
      : null;
    out.push({ tag_id: id, kind, label: String(t.label == null ? id : t.label), polarity });
  }
  if (!out.length) return FALLBACK_CATALOG.map((t) => ({ ...t }));
  return out;
}

// Parse one public reputation view answer (the contract's public object).
function parsePublicView(data) {
  const d = data && typeof data === "object" ? data : {};
  const rep = d.reputation && typeof d.reputation === "object" ? d.reputation : {};
  const tags = d.tags && typeof d.tags === "object" ? d.tags : {};
  const score = normalizeScore(rep.score);
  const conduct = (Array.isArray(tags.conduct) ? tags.conduct : [])
    .filter((t) => t && typeof t === "object")
    .map((t) => ({ tag_id: String(t.tag_id || ""), label: String(t.label || t.tag_id || ""), count: Number(t.count) || 0 }))
    .filter((t) => t.tag_id);
  const playstyle = (Array.isArray(tags.playstyle) ? tags.playstyle : [])
    .filter((t) => t && typeof t === "object")
    .map((t) => ({ tag_id: String(t.tag_id || ""), label: String(t.label || t.tag_id || ""), count: Number(t.count) || 0 }))
    .filter((t) => t.tag_id);
  return {
    score,
    scoreLabel: typeof rep.score_label === "string" ? rep.score_label.slice(0, 80) : "",
    confidence: typeof rep.confidence === "string" ? rep.confidence.slice(0, 40) : "",
    quorumMet: rep.quorum_met === true,
    conduct,
    playstyle,
    summary: typeof d.summary === "string" ? d.summary.slice(0, 160) : "",
  };
}

// Parse the Entry answer of a successful submit, withdraw or switch.
// Issue #74: `score` is tolerated as null, missing or a stored number -
// the API ignores/returns null after the cutover, legacy entries may
// still carry their old number, and the HUD never displays it.
function parseEntry(data) {
  const d = data && typeof data === "object" ? data : {};
  return {
    entryId: String(d.entry_id == null ? "" : d.entry_id),
    visibility: d.visibility === "private" ? "private" : "public",
    anonymous: d.anonymous === true,
    score: normalizeScore(d.score),
    tagIds: (Array.isArray(d.tag_ids) ? d.tag_ids : []).map((t) => String(t)),
  };
}

/**
 * createReputationReports(deps) -> {
 *   catalog(), publicView(type, id), publicViewsBatch(targets),
 *   submit(opts), invalidateTarget(type, id), reset,
 *   isAvailable(), unavailableReason() }
 *
 * deps: { fetch(url, init) -> Promise<{ ok, status, headers, json() }>,
 *         version: string,           // for the User-Agent
 *         base: string,              // API base (default the public API)
 *         cache: recordCache instance,  // shared record cache (issue #46
 *                                       // part 2); without it the client
 *                                       // keeps its own in-memory view
 *                                       // cache (the pure-module test path)
 *         now(), sleep(ms), rand() } // injectable for tests
 *
 * submit({ token, targetType, targetId, tagIds, anonymous })
 *   -> Promise<{ ok, state, message, entry }>:
 *   Issue #74: tags only - the request body never carries a score and a
 *   report with no tags is refused here (state "invalid"), before any
 *   request. A stray `score` in opts is ignored, never forwarded.
 *   state "ok"          -> the entry was stored (entry is the Entry shape)
 *   state "sign-in"     -> 401: the session is missing/expired; prompt to
 *                          sign in (never a failure of the report itself)
 *   state "refused"     -> 403: API key or unverified account; the draft
 *                          contract needs a NAVCOM-ID session
 *   state "unavailable" -> 404: the public_reputation flag is off (or the
 *                          target is unknown); report actions disabled
 *   state "invalid"     -> 422: validation refusal (detail message)
 *   state "rate-limited"-> 429: Retry-After honored (message names the wait)
 *   state "error"       -> anything else
 * Never rejects. The token is used for this one call and never stored.
 */
function createReputationReports(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const doFetch = typeof d.fetch === "function" ? d.fetch : null;
  const now = typeof d.now === "function" ? d.now : () => Date.now();
  const sleep = typeof d.sleep === "function" ? d.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = typeof d.rand === "function" ? d.rand : Math.random;
  const base = String(d.base || "https://sentry.wildknightsquadron.com").replace(/\/+$/, "");
  const version = String(d.version || "0.0.0");
  const userAgent = `SENTRY-HUD/${version} (+https://github.com/Wild-Knight-Squadron/SENTRY-HUD)`;

  // Issue #46 part 2: the shared record cache (public partition) serves the
  // public reputation views (single, batch) and their hits. Without an
  // injected shared cache the client keeps its own in-memory view cache so
  // the pure module stays testable alone.
  const shared = d.cache && typeof d.cache.get === "function" && typeof d.cache.set === "function"
    ? d.cache
    : null;
  let catalogCache = null;   // { at, tags }
  const viewCache = new Map(); // "type/id" -> { at, ttl, value } (memory-only error misses)
  let lastRequestAt = 0;
  let backoffUntil = 0;
  let unavailable = false; // sticky until reset or a live catalog answer
  let unavailableReason = "";

  function cacheGet(key) {
    if (shared) {
      const hit = shared.get(key);
      return hit && typeof hit === "object" ? hit : null;
    }
    const hit = viewCache.get(key);
    if (!hit) return null;
    if (now() - hit.at > hit.ttl) { viewCache.delete(key); return null; }
    return hit.value;
  }

  function cacheSet(key, ttl, value) {
    if (shared) {
      // Only successful public views ride the shared record cache (its
      // persist set); a transient error view stays in this client's
      // memory map for MISS_TTL_ERROR_MS and is never persisted.
      if (value && value.state === "ok") {
        shared.set(key, {
          state: "ok",
          partition: recordCacheModule.PUBLIC_PARTITION,
          value,
        }, ttl);
      }
      if (value && value.state !== "ok") {
        viewCache.delete(key);
        viewCache.set(key, { at: now(), ttl, value });
        while (viewCache.size > 64) viewCache.delete(viewCache.keys().next().value);
      }
      return;
    }
    viewCache.delete(key);
    viewCache.set(key, { at: now(), ttl, value });
    while (viewCache.size > 64) viewCache.delete(viewCache.keys().next().value);
  }

  async function pace() {
    const t = now();
    const wait = Math.max(0, lastRequestAt + PACING_MIN_MS - t, backoffUntil - t);
    if (wait > 0) await sleep(wait);
  }

  async function request(url, init) {
    await pace();
    lastRequestAt = now();
    let res;
    try {
      res = await doFetch(url, init);
    } catch {
      backoffUntil = now() + jitter(BACKOFF_CAP_MS / 4, rand);
      return null; // network failure: caller sees a null answer
    }
    const status = Number(res && res.status) || 0;
    let data = null;
    if (res && typeof res.json === "function") {
      try { data = await res.json(); } catch { data = null; }
    }
    return { status, data, headers: res && res.headers };
  }

  function markUnavailable(detail) {
    unavailable = true;
    unavailableReason = detail || "Reputation is not available right now.";
  }

  // --- the tag catalog ---------------------------------------------------
  async function catalog() {
    if (catalogCache && now() - catalogCache.at <= CATALOG_TTL_MS) {
      return { tags: catalogCache.tags, source: "api" };
    }
    const res = await request(`${base}/api/v1/reputation/tags/catalog`, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": userAgent },
    });
    if (!res) return { tags: FALLBACK_CATALOG.map((t) => ({ ...t })), source: "fallback" };
    const decision = classifyOutcome(res.status, res.data, res.headers);
    if (decision.kind === "unavailable") {
      markUnavailable("Public reputation is not available.");
      return { tags: FALLBACK_CATALOG.map((t) => ({ ...t })), source: "fallback" };
    }
    if (decision.kind !== "ok") {
      return { tags: FALLBACK_CATALOG.map((t) => ({ ...t })), source: "fallback" };
    }
    const tags = parseCatalog(res.data);
    catalogCache = { at: now(), tags };
    unavailable = false;
    unavailableReason = "";
    return { tags, source: "api" };
  }

  function viewCacheKey(type, id) {
    return `${type}/${String(id || "").trim().toLowerCase()}`;
  }

  // The shared-cache key for one target's public view (issue #46 part 2):
  // partition + "repview" + "type/id", so the persisted record never
  // carries a credential and one kind's entries are invalidatable.
  function viewSharedKey(type, id) {
    return recordCacheModule.cacheKey(recordCacheModule.PUBLIC_PARTITION, "repview", viewCacheKey(type, id));
  }

  // --- the public reputation view (optional widget display) ---------------
  async function publicView(targetType, targetId) {
    const type = normalizeTargetType(targetType);
    const id = String(targetId == null ? "" : targetId).trim();
    if (!type || !id) return { state: "error", view: null };
    const key = shared ? viewSharedKey(type, id) : viewCacheKey(type, id);
    const cached = cacheGet(key);
    if (cached) return cached;
    const seg = type === "org" ? `orgs/${encodeURIComponent(id)}` : `citizens/${encodeURIComponent(id)}`;
    const res = await request(`${base}/api/v1/public/reputation/${seg}`, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": userAgent },
    });
    if (!res) return { state: "error", view: null };
    const decision = classifyOutcome(res.status, res.data, res.headers);
    if (decision.kind === "retry") {
      const wait = jitter(Math.max(decision.retryAfterMs, PACING_MIN_MS), rand);
      backoffUntil = now() + wait;
      return { state: "error", view: null };
    }
    if (decision.kind === "unavailable") {
      // Flag off: the view is simply not shown (never a failure of the
      // basic citizen lookup - that route is independent).
      return { state: "unavailable", view: null };
    }
    if (decision.kind !== "ok") {
      return { state: "unavailable", view: null };
    }
    const view = parsePublicView(res.data);
    const out = { state: "ok", view };
    cacheSet(key, VIEW_TTL_MS, out);
    return out;
  }

  // --- batch public reputation views (POST /api/v1/public/reputation/batch) ---
  // Fetches up to 50 uncached targets per POST request, serving cached hits
  // immediately without network calls and falling back to single GET for 1 target.
  async function publicViewsBatch(targets) {
    const views = {};
    const list = Array.isArray(targets) ? targets : [];
    const missing = [];
    const seen = new Set();
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const type = normalizeTargetType(raw.type || raw.targetType);
      const id = String(raw.id != null ? raw.id : (raw.targetId != null ? raw.targetId : "")).trim();
      if (!type || !id) continue;
      // The views map keeps the local "type/id" keys (callers read them);
      // the cache lookup itself uses the shared-cache key when wired.
      const localKey = viewCacheKey(type, id);
      const key = shared ? viewSharedKey(type, id) : localKey;
      if (seen.has(localKey)) continue;
      seen.add(localKey);
      const cached = cacheGet(key);
      if (cached) {
        if (cached.state === "ok" && cached.view) views[localKey] = cached.view;
        continue;
      }
      missing.push({ type, id, key, localKey });
    }
    if (!missing.length) return { state: "ok", views };
    if (missing.length === 1) {
      const one = missing[0];
      const res = await publicView(one.type, one.id);
      if (res.state === "ok" && res.view) views[one.localKey] = res.view;
      return { state: res.state, views };
    }
    const BATCH_MAX = 50;
    let lastState = "ok";
    for (let i = 0; i < missing.length; i += BATCH_MAX) {
      const chunk = missing.slice(i, i + BATCH_MAX);
      const body = { targets: chunk.map((t) => ({ type: t.type, id: t.id })) };
      const res = await request(`${base}/api/v1/public/reputation/batch`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": userAgent,
        },
        body: JSON.stringify(body),
      });
      if (!res) { lastState = "error"; continue; }
      const decision = classifyOutcome(res.status, res.data, res.headers);
      if (decision.kind === "retry") {
        const wait = jitter(Math.max(decision.retryAfterMs, PACING_MIN_MS), rand);
        backoffUntil = now() + wait;
        lastState = "error";
        continue;
      }
      if (decision.kind === "unavailable") {
        lastState = "unavailable";
        break;
      }
      if (decision.kind !== "ok") {
        lastState = "error";
        continue;
      }
      const results = res.data && Array.isArray(res.data.results) ? res.data.results : [];
      for (const item of results) {
        if (!item || typeof item !== "object") continue;
        const rType = normalizeTargetType(item.target_type || item.type);
        const rId = String(item.target_id != null ? item.target_id : (item.id != null ? item.id : "")).trim();
        if (!rType || !rId) continue;
        const rLocalKey = viewCacheKey(rType, rId);
        const rKey = shared ? viewSharedKey(rType, rId) : rLocalKey;
        const view = parsePublicView(item);
        cacheSet(rKey, VIEW_TTL_MS, { state: "ok", view });
        views[rLocalKey] = view;
      }
    }
    return { state: lastState, views };
  }

  // --- submit one public report -------------------------------------------
  async function submit(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const token = String(o.token == null ? "" : o.token).trim();
    const type = normalizeTargetType(o.targetType);
    const id = String(o.targetId == null ? "" : o.targetId).trim();
    if (!token) {
      return { ok: false, state: "sign-in", message: "Sign in with NAVCOM-ID to submit a report.", entry: null };
    }
    if (!type || !id) {
      return { ok: false, state: "invalid", message: "Pick a contact to report first.", entry: null };
    }
    const cat = await catalog();
    const known = cat.tags.map((t) => t.tag_id);
    const tags = normalizeTagIds(o.tagIds, known);
    if (!tags.ok) {
      return { ok: false, state: "invalid", message: tags.error === "too many tags"
        ? `At most ${MAX_TAGS_PER_ENTRY} tags per report.`
        : "Tags must come from the catalog.", entry: null };
    }
    // Issue #74: tags-only reports. A report must carry at least one tag;
    // the body never carries a score (any o.score is ignored).
    if (tags.tagIds.length < 1) {
      return { ok: false, state: "invalid", message: "Select at least one conduct or playstyle tag.", entry: null };
    }
    const body = {
      visibility: "public",
      anonymous: o.anonymous === true,
      tag_ids: tags.tagIds,
    };
    const seg = type === "org" ? `orgs/${encodeURIComponent(id)}` : `citizens/${encodeURIComponent(id)}`;
    const url = `${base}/api/v1/reputation/target/${type}/${encodeURIComponent(id)}/entries`;
    const res = await request(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "User-Agent": userAgent,
      },
      body: JSON.stringify(body),
    });
    if (!res) {
      return { ok: false, state: "error", message: "Could not reach the reputation service. Try again.", entry: null };
    }
    const decision = classifyOutcome(res.status, res.data, res.headers);
    if (decision.kind === "ok") {
      return { ok: true, state: "ok", message: "Report submitted.", entry: parseEntry(res.data) };
    }
    if (res.status === 401) {
      return { ok: false, state: "sign-in", message: "Your session expired. Sign in again to submit.", entry: null };
    }
    if (res.status === 403) {
      return { ok: false, state: "refused", message: "Reputation reports need a NAVCOM-ID sign-in (an API key cannot submit them).", entry: null };
    }
    if (decision.kind === "unavailable") {
      markUnavailable("Public reputation is not available.");
      return { ok: false, state: "unavailable", message: "Public reputation is not available yet.", entry: null };
    }
    if (res.status === 429) {
      const wait = jitter(Math.max(decision.retryAfterMs, PACING_MIN_MS), rand);
      backoffUntil = now() + wait;
      const secs = Math.max(1, Math.round(wait / 1000));
      return { ok: false, state: "rate-limited", message: `Too many reports. Try again in about ${secs} ${secs === 1 ? "second" : "seconds"}.`, entry: null, retryAfterMs: wait };
    }
    if (res.status === 422) {
      return { ok: false, state: "invalid", message: decision.detail || "The report was refused. Check the value and tags.", entry: null };
    }
    return { ok: false, state: "error", message: decision.detail || "The report was not accepted. Try again.", entry: null };
  }

  // --- the viewer's own entry on one target (issue #74) ---------------------
  // Loads the signed-in viewer's OWN public entry on the target so the
  // report window can prefill its tags (never its score) and offer
  // withdraw / anonymous switch on a legacy report with no tags.
  //
  // Route (review fix, Dec 2026): the target's public view route answers
  // with the session's own entries under your_entries -
  //   GET /api/v1/reputation/target/{target_type}/{target_id}?view=public
  //     -> { ..., your_entries: { public: <Entry|null> } }
  // The ".../entries" list route is POST-only in the API (a GET there is
  // 405 Method Not Allowed), so it is never called. Fallback: page
  // through GET /api/v1/reputation/entries/mine and keep the entry that
  // matches this target and public visibility (the session guarantees
  // ownership; another player's entry is never picked). A stored score
  // on a legacy entry is tolerated and never surfaced. A lookup that
  // does not answer simply yields no entry: the window stays usable.
  async function myEntry(opts) {
    const o = opts && typeof opts === "object" ? opts : {};
    const token = String(o.token == null ? "" : o.token).trim();
    const type = normalizeTargetType(o.targetType);
    const id = String(o.targetId == null ? "" : o.targetId).trim();
    if (!token || !type || !id) {
      return { ok: false, state: "invalid", entry: null };
    }
    const headers = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "User-Agent": userAgent,
    };
    // Issue #74 review round 3: citizen handles compare case-insensitively.
    // The API stores them in lowercase, but an opened target can carry
    // another casing (a search result, a contact book entry). The primary
    // lookup addresses the canonical lowercase citizen route so a mixed-case
    // handle still resolves; org SIDs keep the passed casing.
    const lookupId = type === "citizen" ? id.toLowerCase() : id;
    // Primary: the target's public view carries the viewer's own entries.
    const res = await request(`${base}/api/v1/reputation/target/${type}/${encodeURIComponent(lookupId)}?view=public`, {
      method: "GET",
      headers,
    });
    if (res) {
      const decision = classifyOutcome(res.status, res.data, res.headers);
      if (decision.kind === "ok") {
        const d = res.data && typeof res.data === "object" ? res.data : {};
        const ye = d.your_entries && typeof d.your_entries === "object" ? d.your_entries : {};
        const own = ye.public && typeof ye.public === "object" ? ye.public : null;
        if (own) {
          const entry = parseEntry(own);
          if (entry.entryId) return { ok: true, state: "ok", entry };
        }
        // Authoritative: the session says the viewer has no public entry
        // on this target. Never fall through to the mine route.
        return { ok: true, state: "ok", entry: null };
      }
      // A failed primary answer (network, 5xx, 404/403): try the mine
      // route before giving up. A per-entry lookup failure is never a
      // sticky "unavailable".
    }
    // Fallback: page through the viewer's own entries and match the target.
    // Real contract (review fix, Dec 2026): each item carries a nested
    // target: { type, id }; pagination answers next_before_id and is
    // continued with the before_id query parameter.
    let beforeId = "";
    for (let page = 0; page < MY_ENTRIES_MAX_PAGES; page += 1) {
      const url = beforeId
        ? `${base}/api/v1/reputation/entries/mine?before_id=${encodeURIComponent(beforeId)}`
        : `${base}/api/v1/reputation/entries/mine`;
      const mine = await request(url, { method: "GET", headers });
      if (!mine) break;
      const decision = classifyOutcome(mine.status, mine.data, mine.headers);
      if (decision.kind !== "ok") break;
      const d = mine.data && typeof mine.data === "object" ? mine.data : {};
      const list = Array.isArray(d.entries) ? d.entries : Array.isArray(mine.data) ? mine.data : [];
      for (const raw of list) {
        const e = raw && typeof raw === "object" ? raw : {};
        const t = e.target && typeof e.target === "object" ? e.target : {};
        const eType = normalizeTargetType(t.type != null ? t.type : e.target_type);
        const eId = String(t.id != null ? t.id : e.target_id != null ? e.target_id : "").trim();
        // Match target and visibility: another player's entry, or a
        // private entry of the viewer's, is never managed here. The id
        // compares case-insensitively (the API stores citizen handles
        // in lowercase; the opened target may carry another casing).
        if (eType !== type) continue;
        if (!sameTargetId(eId, id)) continue;
        if (e.visibility !== undefined && e.visibility !== null && e.visibility !== "public") continue;
        const entry = parseEntry(e);
        if (entry.entryId) return { ok: true, state: "ok", entry };
      }
      const nextRaw = d.next_before_id;
      beforeId = typeof nextRaw === "string" ? nextRaw.trim() : "";
      if (!beforeId) break;
    }
    return { ok: true, state: "ok", entry: null };
  }

  // --- withdraw / switch anonymity of the viewer's own entry (issue #74) ---
  // Both act on one existing entry through the contract's entry route:
  // DELETE withdraws it, PUT { anonymous } switches it between named and
  // anonymous. Neither sends tags, and a legacy report with no tags needs
  // no tag to be managed. The credential is used for this one call only.
  async function manageEntryAction(opts, method) {
    const o = opts && typeof opts === "object" ? opts : {};
    const token = String(o.token == null ? "" : o.token).trim();
    const type = normalizeTargetType(o.targetType);
    const id = String(o.targetId == null ? "" : o.targetId).trim();
    const entryId = String(o.entryId == null ? "" : o.entryId).trim();
    if (!token) {
      return { ok: false, state: "sign-in", message: "Sign in with NAVCOM-ID to manage your report.", entry: null };
    }
    if (!type || !id || !entryId) {
      return { ok: false, state: "invalid", message: "This report cannot be managed.", entry: null };
    }
    if (method === "PUT") {
      const anonymous = o.anonymous === true;
      const res = await request(`${base}/api/v1/reputation/target/${type}/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}`, {
        method: "PUT",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "User-Agent": userAgent,
        },
        body: JSON.stringify({ anonymous }),
      });
      return settleEntryAnswer(res, anonymous
        ? "Report switched to anonymous."
        : "Report switched to named.",
      "The report could not be switched. Try again.", false);
    }
    const res = await request(`${base}/api/v1/reputation/target/${type}/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}`, {
      method: "DELETE",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        "User-Agent": userAgent,
      },
    });
    return settleEntryAnswer(res, "Report withdrawn.", "The report could not be withdrawn. Try again.", true);
  }

  // Shared settlement of a DELETE / PUT entry answer: same state mapping as
  // submit, minus the tag validation. Any score in the answer is tolerated
  // (null after the cutover, a number for a legacy entry) and only feeds
  // the Entry shape; the HUD never displays it.
  //
  // Review fixes (Dec 2026):
  // - a successful withdrawal answers 204 No Content with an empty body:
  //   204 is success for the WITHDRAWAL only (DELETE). The switch route
  //   answers with an Entry body (200/201); a 204 there is not treated as
  //   success. classifyOutcome itself stays 200/201-only, so a submit
  //   never treats 204 as an accepted Entry;
  // - a 404 on a per-entry action does NOT mean the whole reputation
  //   feature is off: the API also answers 404 when that entry no longer
  //   exists. It is reported as "no longer exists" and never marks the
  //   client unavailable.
  function settleEntryAnswer(res, okMessage, failMessage, allowNoContent) {
    if (!res) {
      return { ok: false, state: "error", message: "Could not reach the reputation service. Try again.", entry: null };
    }
    const code = Number(res.status) || 0;
    if (allowNoContent === true && code === 204) {
      return { ok: true, state: "ok", message: okMessage, entry: null };
    }
    const decision = classifyOutcome(res.status, res.data, res.headers);
    if (decision.kind === "ok") {
      return { ok: true, state: "ok", message: okMessage, entry: parseEntry(res.data) };
    }
    if (res.status === 401) {
      return { ok: false, state: "sign-in", message: "Your session expired. Sign in again.", entry: null };
    }
    if (res.status === 403) {
      return { ok: false, state: "refused", message: "Only the report's author can manage it (a NAVCOM-ID sign-in is required).", entry: null };
    }
    if (code === 404) {
      return { ok: false, state: "invalid", message: "This report no longer exists. It may already have been withdrawn.", entry: null };
    }
    if (res.status === 429) {
      const wait = jitter(Math.max(decision.retryAfterMs, PACING_MIN_MS), rand);
      backoffUntil = now() + wait;
      const secs = Math.max(1, Math.round(wait / 1000));
      return { ok: false, state: "rate-limited", message: `Too many requests. Try again in about ${secs} ${secs === 1 ? "second" : "seconds"}.`, entry: null, retryAfterMs: wait };
    }
    return { ok: false, state: decision.kind === "retry" ? "error" : "invalid", message: decision.detail || failMessage, entry: null };
  }

  // withdrawEntry({ token, targetType, targetId, entryId }) -> Promise
  function withdrawEntry(opts) {
    return manageEntryAction(opts, "DELETE");
  }

  // setEntryAnonymous({ token, targetType, targetId, entryId, anonymous }) -> Promise
  function setEntryAnonymous(opts) {
    return manageEntryAction(opts, "PUT");
  }

  // --- invalidate one target's cached public view (issue #46 part 5) --------
  // After a successful report submission the target's cached reputation
  // view must not hide the new report: drop it from the shared record
  // cache (or this client's own map) so the next view fetch asks again.
  function invalidateTarget(targetType, targetId) {
    const type = normalizeTargetType(targetType);
    const id = String(targetId == null ? "" : targetId).trim();
    if (!type || !id) return 0;
    if (shared) {
      return shared.invalidateKindPrefix(viewSharedKey(type, id));
    }
    const key = viewCacheKey(type, id);
    const had = viewCache.has(key);
    viewCache.delete(key);
    return had ? 1 : 0;
  }

  function reset() {
    // Issue #46 part 2: a reset must NOT wipe the shared 1-hour record
    // cache; only this client's own view cache (error misses) drops.
    if (!shared) viewCache.clear();
    else {
      for (const key of Array.from(viewCache.keys())) viewCache.delete(key);
    }
    catalogCache = null;
    lastRequestAt = 0;
    backoffUntil = 0;
    unavailable = false;
    unavailableReason = "";
  }

  return {
    catalog,
    publicView,
    publicViewsBatch,
    submit,
    myEntry,
    withdrawEntry,
    setEntryAnonymous,
    invalidateTarget,
    reset,
    isAvailable: () => !unavailable,
    unavailableReason: () => unavailableReason,
    _viewCache: viewCache,
  };
}

module.exports = {
  createReputationReports,
  classifyOutcome,
  normalizeScore,
  normalizeTagIds,
  parseCatalog,
  parsePublicView,
  parseEntry,
  FALLBACK_CATALOG,
  MAX_TAGS_PER_ENTRY,
  SCORE_MIN,
  SCORE_MAX,
  PACING_MIN_MS,
  CATALOG_TTL_MS,
  VIEW_TTL_MS,
};