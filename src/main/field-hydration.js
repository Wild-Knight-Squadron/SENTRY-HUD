// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: field hydration (v0.1.6 foundation, issue #25).
 *
 * Pure CommonJS module, no Electron: builds the flat `fields` map for one
 * player from the citizen record, the citizen public reputation view,
 * cached org details for the main org and each affiliate org, cached org
 * public reputation, and (only when signed in) intel tags for the player
 * and orgs. The map is carried on overlay tags and observed/list rows as
 * `fields`; missing data is null, never an error.
 *
 * Rate-limit hygiene lives in the callers (the paced/cached clients):
 * this module only shapes what it is given. Org details are fetched only
 * for orgs actually needed (the main org + the first AFFILIATE_CAP
 * visible affiliates), cached per SID by the org client, and reputation
 * views can be fetched in one batch through the reputation client.
 *
 * Reputation rules respected here: org public conduct/playstyle tags are
 * the majority of members' public tags (the server decides; the client
 * only passes the view through); private intel tags stay separate from
 * public conduct/playstyle tags; org reputation is never fed back into a
 * player's score; public reports about an org do not exist.
 */

"use strict";

const catalog = require("../shared/field-catalog.js");

// Cap the affiliate orgs hydrated per player (the first N visible
// affiliates, in membership order). Keeps the request count bounded.
const AFFILIATE_CAP = 5;

function str(value) {
  const s = String(value == null ? "" : value).trim();
  return s;
}

function orgSid(m) {
  return str(m && (m.organization_sid || m.sid));
}

function isHiddenSid(sid) {
  return !sid || /^\[(HIDDEN|REDACTED)\]$/i.test(sid);
}

function isVisibleMembership(m) {
  return Boolean(m) && typeof m === "object"
    && m.visibility !== "hidden" && m.visibility !== "redacted";
}

// Visible memberships of one citizen answer (record.memberships and
// record.profile.memberships), hidden/redacted SIDs excluded.
function visibleMemberships(record) {
  const rec = record && typeof record === "object" ? record : {};
  const out = [];
  const push = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const m of arr) {
      if (!isVisibleMembership(m) || isHiddenSid(orgSid(m))) continue;
      if (out.some((x) => x === m)) continue;
      out.push(m);
    }
  };
  push(rec.memberships);
  if (rec.profile) push(rec.profile.memberships);
  return out;
}

// The main org membership: first visible is_main, else first visible
// (the same pick HUD uses today). Null when the player is in no org.
function pickMainMembership(record) {
  const list = visibleMemberships(record);
  return list.find((m) => m.is_main) || list[0] || null;
}

// The affiliate memberships: every other visible membership, capped at
// AFFILIATE_CAP, in membership order.
function affiliateMemberships(record) {
  const list = visibleMemberships(record);
  const main = pickMainMembership(record);
  const out = [];
  for (const m of list) {
    if (main && m === main) continue;
    if (out.some((x) => x === m)) continue;
    out.push(m);
    if (out.length >= AFFILIATE_CAP) break;
  }
  return out;
}

// The org SIDs a hydration pass needs: the main org + the capped
// affiliates (deduplicated, membership order).
function neededOrgSids(record) {
  const out = [];
  const seen = new Set();
  for (const m of visibleMemberships(record).slice(0, AFFILIATE_CAP + 1)) {
    const sid = orgSid(m);
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    out.push(sid);
  }
  return out;
}

function textOf(value) {
  const s = str(value);
  return s || null;
}

function numOf(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function boolOf(value) {
  return value === true ? true : value === false ? false : null;
}

// One reputation view (the parsed public view shape) -> tag label sets.
function repTagLabels(view, kind) {
  const v = view && typeof view === "object" ? view : null;
  if (!v || !Array.isArray(v[kind])) return null;
  const out = [];
  for (const t of v[kind]) {
    const label = str(t && typeof t === "object" ? (t.label || t.tag_id) : t);
    if (label) out.push(label);
  }
  return out.length ? out : [];
}

function repScoreOf(view) {
  const v = view && typeof view === "object" ? view : null;
  if (!v) return null;
  const n = numOf(v.score);
  return n;
}

// --- the pure field map ---------------------------------------------------

/**
 * hydrateFields({ record, repView, orgDetails, orgRepViews, intel })
 *   -> { [catalogKey]: value }  (missing = null)
 *
 * record:      the citizen answer (GET /api/v1/citizens/{handle}).
 * repView:     the citizen public reputation view or null.
 * orgDetails:  { [sid]: orgRecord } cached org answers (GET /api/v1/orgs/
 *              {sid}); missing SIDs hydrate from the membership alone.
 * orgRepViews: { [sid]: view } cached org public reputation views.
 * intel:       { player, mainOrg, affiliateOrgs: { [sid] } } parsed intel
 *              answers; only present when signed in. Missing = unknown.
 *
 * Main Org and Affiliate Org values stay separated: affiliate values are
 * lists (one per affiliate org, same order as the capped affiliations).
 * Never throws.
 */
function hydrateFields(input) {
  try {
    const inp = input && typeof input === "object" ? input : {};
    const record = inp.record && typeof inp.record === "object" ? inp.record : null;
    const repView = inp.repView && typeof inp.repView === "object" ? inp.repView : null;
    const fields = {};
    // Every catalog key starts null; only real data overwrites it.
    for (const key of catalog.KEYS) fields[key] = null;
    if (!record) return fields;

    const profile = record.profile && typeof record.profile === "object" ? record.profile : {};
    const meta = record.metadata && typeof record.metadata === "object" ? record.metadata : {};

    // --- player -----------------------------------------------------------
    fields["player.handle"] = textOf(profile.handle) || textOf(record.handle);
    fields["player.displayName"] = textOf(profile.display_name);
    fields["player.title"] = textOf(profile.title);
    fields["player.enlisted"] = textOf(profile.enlisted);
    fields["player.location"] = textOf(profile.location);
    fields["player.fluency"] = textOf(profile.fluency);
    fields["player.bio"] = textOf(profile.bio);
    fields["player.website"] = textOf(profile.website);
    fields["player.citizenRecord"] = textOf(profile.citizen_record);
    // The avatar URL itself; the main process swaps it for the cached
    // data: URI before the payload leaves it.
    fields["player.avatar"] = textOf(profile.avatar_url);
    fields["player.probation"] = boolOf(profile.probation);
    fields["player.probationEnd"] = textOf(profile.probation_end);
    fields["player.firstAdded"] = textOf(meta.first_added) || null;
    fields["player.lastFetched"] = textOf(meta.last_fetched) || null;
    fields["player.archived"] = boolOf(meta.is_archived);
    if (Array.isArray(record.renamed_from)) {
      const names = [];
      for (const r of record.renamed_from) {
        const h = str(r && typeof r === "object" ? r.handle : r);
        if (h) names.push(h);
      }
      fields["player.renamedFrom"] = names.length ? names : [];
    }

    // --- org memberships ----------------------------------------------------
    const members = visibleMemberships(record);
    fields["player.orgCount"] = members.length;
    const main = pickMainMembership(record);
    const affiliates = affiliateMemberships(record);
    const orgDetails = inp.orgDetails && typeof inp.orgDetails === "object" ? inp.orgDetails : {};
    const orgRepViews = inp.orgRepViews && typeof inp.orgRepViews === "object" ? inp.orgRepViews : {};
    const intel = inp.intel && typeof inp.intel === "object" ? inp.intel : null;

    const allSids = [];
    if (main) {
      const mainSid = orgSid(main);
      allSids.push(mainSid);
      fields["mainOrg.sid"] = mainSid || null;
      fields["mainOrg.rank"] = textOf(main.member_rank);
      fields["mainOrg.rankNumber"] = numOf(main.rank_number);
      const detail = orgDetails[mainSid] && typeof orgDetails[mainSid] === "object" ? orgDetails[mainSid] : null;
      const dprofile = detail && detail.profile && typeof detail.profile === "object" ? detail.profile : {};
      fields["mainOrg.name"] = textOf(dprofile.name);
      fields["mainOrg.primaryActivity"] = textOf(dprofile.primary_activity);
      fields["mainOrg.secondaryActivity"] = textOf(dprofile.secondary_activity);
      if (Array.isArray(dprofile.activities)) {
        const acts = dprofile.activities.map((a) => str(a)).filter(Boolean);
        fields["mainOrg.activities"] = acts.length ? acts : [];
      }
      fields["mainOrg.memberCount"] = numOf(dprofile.member_count);
      fields["mainOrg.avatar"] = textOf(dprofile.avatar_url);
      fields["mainOrg.description"] = textOf(dprofile.description);
      const mainRep = orgRepViews[mainSid];
      if (mainRep && typeof mainRep === "object") {
        fields["mainOrg.repScore"] = repScoreOf(mainRep);
        fields["mainOrg.repLabel"] = textOf(mainRep.scoreLabel || mainRep.score_label);
        fields["mainOrg.conductTags"] = repTagLabels(mainRep, "conduct");
        fields["mainOrg.playstyleTags"] = repTagLabels(mainRep, "playstyle");
      }
      if (intel && intel.mainOrg && typeof intel.mainOrg === "object") {
        fields["mainOrg.privateTags"] = Array.isArray(intel.mainOrg.privateTags) ? intel.mainOrg.privateTags.slice() : null;
      }
    }

    // Affiliate lists: one value per affiliate org, same order.
    const aff = {
      sids: [], names: [], ranks: [], primaryActivities: [], secondaryActivities: [],
      activities: [], memberCounts: [], avatars: [], repScores: [],
      conductTags: [], playstyleTags: [], privateTags: [],
    };
    for (const m of affiliates) {
      const sid = orgSid(m);
      aff.sids.push(sid || null);
      aff.ranks.push(textOf(m.member_rank));
      const detail = orgDetails[sid] && typeof orgDetails[sid] === "object" ? orgDetails[sid] : null;
      const dprofile = detail && detail.profile && typeof detail.profile === "object" ? detail.profile : {};
      aff.names.push(textOf(dprofile.name));
      aff.primaryActivities.push(textOf(dprofile.primary_activity));
      aff.secondaryActivities.push(textOf(dprofile.secondary_activity));
      aff.activities.push(Array.isArray(dprofile.activities) ? dprofile.activities.map((a) => str(a)).filter(Boolean) : []);
      aff.memberCounts.push(numOf(dprofile.member_count));
      aff.avatars.push(textOf(dprofile.avatar_url));
      const aRep = orgRepViews[sid];
      aff.repScores.push(aRep && typeof aRep === "object" ? repScoreOf(aRep) : null);
      aff.conductTags.push(aRep && typeof aRep === "object" ? repTagLabels(aRep, "conduct") : []);
      aff.playstyleTags.push(aRep && typeof aRep === "object" ? repTagLabels(aRep, "playstyle") : []);
      const aIntel = intel && intel.affiliateOrgs && typeof intel.affiliateOrgs === "object" ? intel.affiliateOrgs[sid] : null;
      aff.privateTags.push(aIntel && Array.isArray(aIntel.privateTags) ? aIntel.privateTags.slice() : []);
      allSids.push(sid);
    }
    fields["affiliateOrgs.sids"] = aff.sids.some((s) => s) ? aff.sids : [];
    fields["affiliateOrgs.names"] = aff.names;
    fields["affiliateOrgs.ranks"] = aff.ranks;
    fields["affiliateOrgs.primaryActivities"] = aff.primaryActivities;
    fields["affiliateOrgs.secondaryActivities"] = aff.secondaryActivities;
    fields["affiliateOrgs.activities"] = aff.activities;
    fields["affiliateOrgs.memberCounts"] = aff.memberCounts;
    fields["affiliateOrgs.avatars"] = aff.avatars;
    fields["affiliateOrgs.repScores"] = aff.repScores;
    fields["affiliateOrgs.conductTags"] = aff.conductTags;
    fields["affiliateOrgs.playstyleTags"] = aff.playstyleTags;
    fields["affiliateOrgs.privateTags"] = aff.privateTags;
    // "Is in org X" matches main or affiliate.
    fields["orgs.sids"] = allSids.filter(Boolean);

    // --- public reputation (player) ----------------------------------------
    if (repView && typeof repView === "object") {
      fields["player.repScore"] = repScoreOf(repView);
      fields["player.repLabel"] = textOf(repView.scoreLabel || repView.score_label);
      fields["player.repConfidence"] = textOf(repView.confidence);
      fields["player.repQuorumMet"] = boolOf(repView.quorumMet !== undefined ? repView.quorumMet : repView.quorum_met);
      fields["player.conductTags"] = repTagLabels(repView, "conduct");
      fields["player.playstyleTags"] = repTagLabels(repView, "playstyle");
      fields["player.repSummary"] = textOf(repView.summary);
    }

    // --- private intel (player): only present when signed in ---------------
    if (intel && intel.player && typeof intel.player === "object") {
      const p = intel.player;
      fields["player.privateTags"] = Array.isArray(p.privateTags) ? p.privateTags.slice() : null;
      fields["player.privateOwnTags"] = Array.isArray(p.privateOwnTags) ? p.privateOwnTags.slice() : null;
      fields["player.privateSharedTags"] = Array.isArray(p.privateSharedTags) ? p.privateSharedTags.slice() : null;
      fields["player.privateRep"] = numOf(p.privateRep);
      fields["player.privateNoteCount"] = numOf(p.privateNoteCount);
    }

    return fields;
  } catch (err) {
    if (process.env.HUD_HYDRATE_DEBUG) console.error("hydrateFields error:", err && err.stack || err);
    // A hydration failure never breaks a lookup: the map stays null-filled.
    const fields = {};
    for (const key of catalog.KEYS) fields[key] = null;
    return fields;
  }
}

/**
 * keysNeeded(selections) -> { player, reputation, orgDetails, orgRep, intel }
 *
 * The pure "what does this need" decision for a set of selected catalog
 * keys / legacy ids (widget fields, list row fields, filter fields,
 * groups). The callers only fetch what comes back true, so the default
 * behavior and request counts stay as today. Never throws.
 */
// Org keys already present on the citizen membership entry (no GET /api/v1/orgs/{sid} needed).
const MEMBERSHIP_ONLY_ORG_KEYS = new Set([
  "mainOrg.sid",
  "mainOrg.rank",
  "mainOrg.rankNumber",
  "affiliateOrgs.sids",
  "affiliateOrgs.ranks",
  "orgs.sids",
]);

// Org keys answered solely by public reputation views (no GET /api/v1/orgs/{sid} needed).
const ORG_REP_ONLY_KEYS = new Set([
  "mainOrg.repScore",
  "mainOrg.repLabel",
  "mainOrg.conductTags",
  "mainOrg.playstyleTags",
  "affiliateOrgs.repScores",
  "affiliateOrgs.conductTags",
  "affiliateOrgs.playstyleTags",
]);

// SENTRY-HUD-Source#70: local-only catalog keys (HUD nameplate data, not a
// SENTRY-API field). Selecting them must NEVER cause a fetch: no citizen,
// reputation, org or intel request. The value is merged onto rows at payload
// time, after hydration (hydrateFields resets every catalog key to null).
const LOCAL_ONLY_KEYS = new Set([
  "player.stance",
]);

function keysNeeded(selections) {
  const keys = [];
  for (const id of Array.isArray(selections) ? selections : []) {
    for (const k of catalog.resolveKeys(id)) {
      if (keys.indexOf(k) === -1) keys.push(k);
    }
  }
  const out = {
    player: false,       // citizen answer fields beyond what lookups already fetch
    reputation: false,   // public reputation views (player)
    orgDetails: false,   // cached org details (GET /api/v1/orgs/{sid})
    orgRep: false,       // org public reputation views
    intel: false,        // private intel (signed in only)
    avatars: false,      // avatar image fetches (main-process data: URIs)
  };
  for (const k of keys) {
    if (LOCAL_ONLY_KEYS.has(k)) continue; // local HUD data: never a fetch reason
    const entry = catalog.entryForKey(k);
    if (!entry) continue;
    // Issue #69: local HUD sighting times (source "local:...") are filled
    // from the session observed-player book, never from SENTRY-API data.
    // Selecting them must not ask for any extra fetch.
    if (typeof entry.source === "string" && entry.source.indexOf("local:") === 0) continue;
    if (entry.type === "image") out.avatars = true;
    if (entry.auth) { out.intel = true; continue; }
    switch (entry.group) {
      case "player":
        // The citizen record is fetched anyway for tags/rows; only fields
        // it alone answers are "extra".
        out.player = out.player || ["player.bio", "player.website", "player.citizenRecord",
          "player.avatar", "player.probation", "player.probationEnd",
          "player.firstAdded", "player.lastFetched", "player.archived", "player.renamedFrom"].indexOf(k) !== -1;
        break;
      case "reputation":
        out.reputation = true;
        break;
      case "mainOrg":
      case "affiliateOrgs":
        if (MEMBERSHIP_ONLY_ORG_KEYS.has(k)) {
          // SID and rank come from the citizen membership: no org lookup.
          break;
        }
        if (ORG_REP_ONLY_KEYS.has(k)) {
          out.orgRep = true;
          break;
        }
        out.orgDetails = true;
        break;
      case "orgs":
        // orgs.sids comes from the memberships the citizen answer already
        // carries: no extra fetch.
        break;
      default:
        break;
    }
  }
  return out;
}

module.exports = {
  AFFILIATE_CAP,
  LOCAL_ONLY_KEYS,
  hydrateFields,
  keysNeeded,
  visibleMemberships,
  pickMainMembership,
  affiliateMemberships,
  neededOrgSids,
};