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
 *   body: { visibility, anonymous, score, tag_ids }  -> the Entry shape
 *   (NAVCOM-ID session auth only: the draft contract refuses sen_ API
 *   tokens with 403; flag off answers 404 like an unknown route;
 *   per-account rate limits answer 429 + Retry-After)
 *
 * Rules encoded here (from the draft contract):
 * - score: null (tags only) or an integer 0..100;
 * - tag ids must come from the catalog (free text is never accepted),
 *   at most MAX_TAGS_PER_ENTRY (8) tags per entry, no duplicates;
 * - playstyle tags never affect the score (the client only groups them
 *   for display; the server decides);
 * - a 404 on any reputation route means "feature unavailable" (flag off
 *   is indistinguishable from an unknown route): the caller disables
 *   report actions with a short message, never fails loudly;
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
const SCORE_MIN = 0;
const SCORE_MAX = 100;

// The frozen tag catalog: mirrors the contract's single source of truth
// (the draft branch's reputation tag catalog module). Used when the
// catalog API is unreachable or the feature flag is off, so the report
// UI can still list tags. Carries ids/labels/kinds/polarities plus the
// locally stored plain-text definition of every CONDUCT tag (issue #73):
// the live API's description always wins; a conduct tag whose description
// is missing, empty or not a string falls back to its local copy here.
// Playstyle tags never carry a definition.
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
  // Issue #73 batch (contract order: appended after new_player_friendly).
  { tag_id: "no_mercy", kind: "conduct", label: "No Mercy", polarity: "negative" },
  { tag_id: "miner", kind: "playstyle", label: "Miner", polarity: null },
  { tag_id: "hauler", kind: "playstyle", label: "Hauler", polarity: null },
  // Issue #76 batch (contract order: appended after hauler; all three are
  // the mildest negative conduct tags and active at cutover).
  { tag_id: "poor_teamwork", kind: "conduct", label: "Poor teamwork", polarity: "negative" },
  { tag_id: "unreliable", kind: "conduct", label: "Unreliable", polarity: "negative" },
  { tag_id: "bad_sport", kind: "conduct", label: "Bad sport", polarity: "negative" },
];

// The locally stored conduct definitions (issue #73, approved wording).
// Used ONLY when the catalog answer carries no usable description for a
// known conduct tag; the API value always wins. Plain text only.
const CONDUCT_DEFINITIONS = {
  no_mercy: "Reported for killing a player in-game who was clearly out of the fight, such as a crippled ship trying to leave or a player who had surrendered.",
  honorable: "Community-reported honest, decent conduct in-game, such as keeping one's word.",
  reliable: "Community-reported dependable participation in-game, such as showing up and following through.",
  helpful: "Community-reported willingness to assist other players in-game.",
  scammer: "Reported for deceiving other players out of in-game currency, cargo or items in an in-game deal. In-game conduct only.",
  exploiter: "Reported for abusing bugs or glitches within the game to harm other players or gain an unfair advantage in-game. Not for real-world hacking or account compromise.",
  safe_zone_abuse: "Reported for attacking others or misusing protection in or around in-game safe zones or armistice zones.",
  stream_sniper: "Reported for using another player's live stream to find and target them in-game.",
  harassment: "Reported for persistently targeting or abusing another player in-game beyond ordinary PvP. In-game conduct only.",
  spy: "Reported for joining or befriending an in-game group to pass its in-game information to rivals. In-game conduct only.",
  murderhobo: "Reported for a repeated pattern of killing other players on sight in-game without an in-game reason. Not for ordinary or organized PvP, piracy, bounty hunting, missions, self-defense or a one-off fight.",
  betrayer_teamkiller: "Reported for attacking or looting allies or party members in-game.",
  beacon_trapper: "Reported for ambushing medical or transport service beacons in-game.",
  ransom_breaker: "Reported for taking a ransom payment and killing the victim anyway in-game.",
  combat_logger: "Reported for disconnecting or menu-logging to avoid an in-game engagement.",
  suspected_impersonator: "Reported for claiming to represent another in-game player or org without authorization — in-game conduct only.",
  fair_pvp_good_sport: "Community-reported clean PvP conduct and good sportsmanship in-game.",
  reliable_trader_broker: "Community-reported positive in-game trade experience — not verified or endorsed by SENTRY.",
  good_leader_fc: "Community-reported strong squad or fleet leadership in-game.",
  new_player_friendly: "Community-reported patience and helpfulness teaching newer players in-game.",
  // Issue #76 batch (draft wording, awaiting NAVCOM - Legal review).
  poor_teamwork: "Reported for repeated unwillingness to cooperate with teammates in-game, such as ignoring an agreed plan or failing to help with a shared task.",
  unreliable: "Reported for not following through on an agreed in-game activity, such as missing a group event without notice. Not for absences caused by crashes or server problems.",
  bad_sport: "Reported for unsportsmanlike conduct in-game, such as mocking another player after a fair fight. Not for ordinary PvP.",
};

// Cap the stored/forwarded definition text; the approved wording is far
// below this, the cap only stops a hostile catalog answer from carrying
// a very long string through the cache and the IPC bridge.
const DEFINITION_MAX = 500;

// definitionFor(tagId) -> the local conduct definition, "" when the id is
// unknown, junk or a playstyle tag (playstyle never carries one).
function definitionFor(tagId) {
  const id = String(tagId == null ? "" : tagId).trim();
  return Object.prototype.hasOwnProperty.call(CONDUCT_DEFINITIONS, id) ? CONDUCT_DEFINITIONS[id] : "";
}

// normalizeDescription(value) -> trimmed plain text or "" (junk -> "").
function normalizeDescription(value) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, DEFINITION_MAX);
}

// conductDescription(raw, tagId) -> the definition to store on a parsed
// conduct tag: the API copy when usable, else the local fallback, else
// null. Playstyle tags and unknown conduct ids get null (never a
// definition): the UI shows only the label for those.
function conductDescription(raw, tagId) {
  const api = normalizeDescription(raw && raw.description);
  if (api) return api;
  const local = definitionFor(tagId);
  return local ? local : null;
}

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
// back to the frozen catalog (the UI always has tags to offer). Each entry
// keeps a validated `description`: the API copy always wins for conduct
// tags; a missing, empty or non-string description falls back to the
// locally stored copy for known conduct tags; playstyle tags and unknown
// ids carry null (never a definition). The description rides the 30-minute
// cache and the IPC bridge with the rest of the normalized entry; the
// renderer never fetches anything itself.
// fallbackCatalog() -> a fresh copy of the frozen catalog with the local
// conduct definitions attached (issue #76: every fallback path delivers
// the definitions; the API value always wins when the catalog is live).
function fallbackCatalog() {
  return FALLBACK_CATALOG.map((t) => ({ ...t, description: t.kind === "conduct" ? definitionFor(t.tag_id) || null : null }));
}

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
    const description = kind === "conduct" ? conductDescription(t, id) : null;
    out.push({ tag_id: id, kind, label: String(t.label == null ? id : t.label), polarity, description });
  }
  if (!out.length) return fallbackCatalog();
  return out;
}

// definitionsForEntries(entries) -> { [tag_id]: definition } for the tags
// that have one (an entry's own description wins, else the local copy).
// Used to attach definitions to an already recorded conduct tag list.
function definitionsForEntries(entries) {
  const out = {};
  const list = Array.isArray(entries) ? entries : [];
  for (const raw of list) {
    const t = raw && typeof raw === "object" ? raw : null;
    if (!t) continue;
    const id = String(t.tag_id == null ? "" : t.tag_id).trim();
    if (!id) continue;
    const api = normalizeDescription(t.description);
    const def = api || definitionFor(id);
    if (def) out[id] = def;
  }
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
    .map((t) => ({ tag_id: String(t.tag_id || ""), label: String(t.label || t.tag_id || ""), count: Number(t.count) || 0, description: normalizeDescription(t.description) || null }))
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

// Parse the Entry answer of a successful submit.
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
 * submit({ token, targetType, targetId, score, tagIds, anonymous })
 *   -> Promise<{ ok, state, message, entry }>:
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
  // Issue #76: EVERY fallback path (network failure, flag-off 404, any
  // other answer) must deliver the locally stored conduct definitions with
  // the frozen catalog, so the report form can show them before selection
  // even when the API is unreachable. The API copy always wins over the
  // local one; a live catalog that simply does not list these tags is left
  // untouched (they are never added to a successfully loaded answer).
  async function catalog() {
    if (catalogCache && now() - catalogCache.at <= CATALOG_TTL_MS) {
      return { tags: catalogCache.tags, source: "api" };
    }
    const res = await request(`${base}/api/v1/reputation/tags/catalog`, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": userAgent },
    });
    if (!res) return { tags: fallbackCatalog(), source: "fallback" };
    const decision = classifyOutcome(res.status, res.data, res.headers);
    if (decision.kind === "unavailable") {
      markUnavailable("Public reputation is not available.");
      return { tags: fallbackCatalog(), source: "fallback" };
    }
    if (decision.kind !== "ok") {
      return { tags: fallbackCatalog(), source: "fallback" };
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
    const score = normalizeScore(o.score);
    if (o.score !== null && o.score !== undefined && o.score !== "" && score === null) {
      return { ok: false, state: "invalid", message: `Rep value must be a whole number from ${SCORE_MIN} to ${SCORE_MAX}.`, entry: null };
    }
    const cat = await catalog();
    const known = cat.tags.map((t) => t.tag_id);
    const tags = normalizeTagIds(o.tagIds, known);
    if (!tags.ok) {
      return { ok: false, state: "invalid", message: tags.error === "too many tags"
        ? `At most ${MAX_TAGS_PER_ENTRY} tags per report.`
        : "Tags must come from the catalog.", entry: null };
    }
    const body = {
      visibility: "public",
      anonymous: o.anonymous === true,
      score,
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
  CONDUCT_DEFINITIONS,
  DEFINITION_MAX,
  definitionFor,
  definitionsForEntries,
  fallbackCatalog,
  MAX_TAGS_PER_ENTRY,
  SCORE_MIN,
  SCORE_MAX,
  PACING_MIN_MS,
  CATALOG_TTL_MS,
  VIEW_TTL_MS,
};