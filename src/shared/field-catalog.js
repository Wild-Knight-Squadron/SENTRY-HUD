// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: the canonical SENTRY-API field catalog (v0.1.6 foundation,
 * SENTRY-HUD-Source issue #25).
 *
 * Pure UMD module (no Electron, no network): the shared field-key
 * contract the v0.1.6 field issues build on. Every key HUD can show,
 * tabulate or filter on has one entry { key, label, group, type, source,
 * auth }; legacy nameplate/filter ids stay valid through ALIASES so saved
 * settings keep working unchanged.
 *
 * type is one of text, num, bool, date, set (list of strings), image.
 * auth: true means the field needs a signed-in account (private intel).
 *
 * Groups: player, reputation, intel, mainOrg, affiliateOrgs, orgs.
 * Affiliate values are lists (one per affiliate org, same order); a
 * text/set test on an affiliate field matches when ANY affiliate org
 * matches. Hidden/redacted memberships are never in the contract.
 *
 * This module is the single source of truth for the catalog shape; the
 * main process and the renderer pages both load it.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SentryFieldCatalog = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const TYPES = Object.freeze(["text", "num", "bool", "date", "set", "image"]);
  const GROUPS = Object.freeze(["player", "reputation", "intel", "mainOrg", "affiliateOrgs", "orgs"]);

  // --- the canonical contract -------------------------------------------
  // Each entry: { key, label, group, type, source, auth }.
  const ENTRIES = [
    // Player (citizen answer, GET /api/v1/citizens/{handle})
    { key: "player.handle", label: "Handle", group: "player", type: "text", source: "profile.handle", auth: false },
    { key: "player.displayName", label: "Display name", group: "player", type: "text", source: "profile.display_name", auth: false },
    { key: "player.title", label: "Title", group: "player", type: "text", source: "profile.title", auth: false },
    { key: "player.enlisted", label: "Enlisted", group: "player", type: "text", source: "profile.enlisted", auth: false },
    { key: "player.location", label: "Location", group: "player", type: "text", source: "profile.location", auth: false },
    { key: "player.fluency", label: "Fluency", group: "player", type: "text", source: "profile.fluency", auth: false },
    { key: "player.bio", label: "Bio", group: "player", type: "text", source: "profile.bio", auth: false },
    { key: "player.website", label: "Website", group: "player", type: "text", source: "profile.website", auth: false },
    { key: "player.citizenRecord", label: "Citizen record", group: "player", type: "text", source: "profile.citizen_record", auth: false },
    { key: "player.avatar", label: "Player avatar", group: "player", type: "image", source: "profile.avatar_url", auth: false },
    { key: "player.probation", label: "Probation", group: "player", type: "bool", source: "profile.probation", auth: false },
    { key: "player.probationEnd", label: "Probation end", group: "player", type: "text", source: "profile.probation_end", auth: false },
    { key: "player.orgCount", label: "Org count", group: "player", type: "num", source: "memberships", auth: false },
    { key: "player.firstAdded", label: "First added", group: "player", type: "date", source: "metadata.first_added", auth: false },
    { key: "player.lastFetched", label: "Last updated", group: "player", type: "date", source: "metadata.last_fetched", auth: false },
    { key: "player.archived", label: "Archived", group: "player", type: "bool", source: "metadata.is_archived", auth: false },
    { key: "player.renamedFrom", label: "Previous handles", group: "player", type: "set", source: "renamed_from[].handle", auth: false },
    // Local HUD sighting times (SENTRY-HUD-Source#69), NOT SENTRY-API
    // fields: the name reader's session book fills them from firstSeenAt /
    // lastSeenAt. They must never trigger a fetch (keysNeeded skips the
    // local-source entries) and never leave the machine.
    { key: "player.firstSeen", label: "First seen", group: "player", type: "date", source: "local:observed.firstSeenAt", auth: false },
    { key: "player.lastSeen", label: "Last seen", group: "player", type: "date", source: "local:observed.lastSeenAt", auth: false },
    // SENTRY-HUD-Source#70: LOCAL HUD nameplate data (IRIS nameplate colour
    // -> hostile/ally/neutral), NOT a SENTRY-API field. keysNeeded() never
    // fetches for it; the value is merged onto rows at payload time, after
    // hydration, because hydrateFields resets every catalog key to null.
    { key: "player.stance", label: "Stance", group: "player", type: "text", source: "local: IRIS nameplate colour", auth: false },

    // Player public reputation (GET /api/v1/public/reputation/citizens/{handle})
    { key: "player.repScore", label: "Public rep score", group: "reputation", type: "num", source: "reputation.score", auth: false },
    { key: "player.repLabel", label: "Rep score label", group: "reputation", type: "text", source: "reputation.score_label", auth: false },
    { key: "player.repConfidence", label: "Rep confidence", group: "reputation", type: "text", source: "reputation.confidence", auth: false },
    { key: "player.repQuorumMet", label: "Enough ratings", group: "reputation", type: "bool", source: "reputation.quorum_met", auth: false },
    { key: "player.conductTags", label: "Public conduct tags", group: "reputation", type: "set", source: "tags.conduct[].label", auth: false },
    { key: "player.playstyleTags", label: "Public playstyle tags", group: "reputation", type: "set", source: "tags.playstyle[].label", auth: false },
    { key: "player.repSummary", label: "Rep summary", group: "reputation", type: "text", source: "summary", auth: false },

    // Player private intel (GET /api/v1/intel/target/citizen/{handle}, signed in only)
    { key: "player.privateTags", label: "Private intel tags", group: "intel", type: "set", source: "own.tags + incoming.tags[].tag + org.tags[].tag", auth: true },
    { key: "player.privateOwnTags", label: "My intel tags", group: "intel", type: "set", source: "own.tags", auth: true },
    { key: "player.privateSharedTags", label: "Shared intel tags", group: "intel", type: "set", source: "incoming.tags[].tag and org.tags[].tag", auth: true },
    { key: "player.privateRep", label: "Private intel reputation", group: "intel", type: "num", source: "summary.effective_reputation", auth: true },
    { key: "player.privateNoteCount", label: "Intel note count", group: "intel", type: "num", source: "summary.note_count", auth: true },

    // Main org (membership entry + GET /api/v1/orgs/{sid} + org public reputation + intel)
    { key: "mainOrg.sid", label: "Main org SID", group: "mainOrg", type: "text", source: "membership.organization_sid", auth: false },
    { key: "mainOrg.name", label: "Main org name", group: "mainOrg", type: "text", source: "org profile.name", auth: false },
    { key: "mainOrg.rank", label: "Main org rank", group: "mainOrg", type: "text", source: "membership.member_rank", auth: false },
    { key: "mainOrg.rankNumber", label: "Main org rank number", group: "mainOrg", type: "num", source: "membership.rank_number", auth: false },
    { key: "mainOrg.primaryActivity", label: "Main org primary activity", group: "mainOrg", type: "text", source: "org profile.primary_activity", auth: false },
    { key: "mainOrg.secondaryActivity", label: "Main org secondary activity", group: "mainOrg", type: "text", source: "org profile.secondary_activity", auth: false },
    { key: "mainOrg.activities", label: "Main org activities", group: "mainOrg", type: "set", source: "org profile.activities", auth: false },
    { key: "mainOrg.memberCount", label: "Main org member count", group: "mainOrg", type: "num", source: "org profile.member_count", auth: false },
    { key: "mainOrg.avatar", label: "Main org avatar", group: "mainOrg", type: "image", source: "org profile.avatar_url", auth: false },
    { key: "mainOrg.description", label: "Main org description", group: "mainOrg", type: "text", source: "org profile.description", auth: false },
    { key: "mainOrg.repScore", label: "Main org rep score", group: "mainOrg", type: "num", source: "org reputation.reputation.score", auth: false },
    { key: "mainOrg.repLabel", label: "Main org rep label", group: "mainOrg", type: "text", source: "org reputation.reputation.score_label", auth: false },
    { key: "mainOrg.conductTags", label: "Main org conduct tags", group: "mainOrg", type: "set", source: "org reputation.tags.conduct[].label", auth: false },
    { key: "mainOrg.playstyleTags", label: "Main org playstyle tags", group: "mainOrg", type: "set", source: "org reputation.tags.playstyle[].label", auth: false },
    { key: "mainOrg.privateTags", label: "Main org private intel tags", group: "mainOrg", type: "set", source: "intel organization/{sid}", auth: true },

    // Affiliate orgs (same sources, for each non-main visible membership;
    // values are lists, one per affiliate org, same order).
    { key: "affiliateOrgs.sids", label: "Affiliate org SIDs", group: "affiliateOrgs", type: "set", source: "memberships", auth: false },
    { key: "affiliateOrgs.names", label: "Affiliate org names", group: "affiliateOrgs", type: "set", source: "org profile.name", auth: false },
    { key: "affiliateOrgs.ranks", label: "Affiliate org ranks", group: "affiliateOrgs", type: "set", source: "memberships member_rank", auth: false },
    { key: "affiliateOrgs.primaryActivities", label: "Affiliate org primary activities", group: "affiliateOrgs", type: "set", source: "org profile.primary_activity", auth: false },
    { key: "affiliateOrgs.secondaryActivities", label: "Affiliate org secondary activities", group: "affiliateOrgs", type: "set", source: "org profile.secondary_activity", auth: false },
    { key: "affiliateOrgs.activities", label: "Affiliate org activities", group: "affiliateOrgs", type: "set", source: "org profile.activities", auth: false },
    { key: "affiliateOrgs.memberCounts", label: "Affiliate org member counts", group: "affiliateOrgs", type: "set", source: "org profile.member_count", auth: false },
    { key: "affiliateOrgs.avatars", label: "Affiliate org avatars", group: "affiliateOrgs", type: "image", source: "org profile.avatar_url", auth: false },
    { key: "affiliateOrgs.repScores", label: "Affiliate org rep scores", group: "affiliateOrgs", type: "set", source: "org reputation.reputation.score", auth: false },
    { key: "affiliateOrgs.conductTags", label: "Affiliate org conduct tags", group: "affiliateOrgs", type: "set", source: "org reputation.tags.conduct[].label", auth: false },
    { key: "affiliateOrgs.playstyleTags", label: "Affiliate org playstyle tags", group: "affiliateOrgs", type: "set", source: "org reputation.tags.playstyle[].label", auth: false },
    { key: "affiliateOrgs.privateTags", label: "Affiliate org private intel tags", group: "affiliateOrgs", type: "set", source: "intel organization/{sid}", auth: true },

    // Any org membership.
    { key: "orgs.sids", label: "Org SIDs", group: "orgs", type: "set", source: "memberships (main + affiliate)", auth: false },
  ];

  // Legacy nameplate/filter ids stay valid as aliases so saved settings
  // keep working unchanged. A list value means the id maps to several
  // catalog keys ("tags" -> conduct + playstyle).
  const ALIASES = Object.freeze({
    mainOrg: "mainOrg.sid",
    auxOrgs: "affiliateOrgs.sids",
    title: "player.title",
    enlisted: "player.enlisted",
    location: "player.location",
    fluency: "player.fluency",
    handle: "player.handle",
    // SENTRY-HUD-Source#71: short alias for the local nameplate Stance so
    // saved rules can use either id.
    stance: "player.stance",
    org: "mainOrg.sid",
    rep: "player.repScore",
    reputation: "player.repScore",
    conduct: "player.conductTags",
    playstyle: "player.playstyleTags",
    tags: Object.freeze(["player.conductTags", "player.playstyleTags"]),
  });

  // The row fields the filter rule editor offers today (the PROPS set in
  // contact-lists.js). The v0.1.6 field issues grow this from the catalog.
  const FILTER_FIELDS = Object.freeze(["handle", "org", "rep", "conduct", "playstyle"]);

  const BY_KEY = Object.freeze(Object.fromEntries(ENTRIES.map((e) => [e.key, Object.freeze(e)])));
  const KEYS = Object.freeze(ENTRIES.map((e) => e.key));

  // Resolve one id (a catalog key or a legacy alias) to the catalog keys
  // it stands for. Unknown ids resolve to []. Never throws.
  function resolveKeys(id) {
    if (typeof id !== "string") return [];
    const raw = id.trim();
    if (!raw) return [];
    if (Object.hasOwn(BY_KEY, raw)) return [raw];
    if (Object.hasOwn(ALIASES, raw)) {
      const mapped = ALIASES[raw];
      return Array.isArray(mapped) ? mapped.slice() : [mapped];
    }
    return [];
  }

  // True when `id` is a catalog key or a known legacy alias.
  function isKnown(id) {
    return resolveKeys(id).length > 0;
  }

  // The entry for one key (or null for an unknown id).
  function entryForKey(key) {
    return Object.hasOwn(BY_KEY, String(key == null ? "" : key)) ? BY_KEY[String(key)] : null;
  }

  // Every catalog entry (frozen copies).
  function allEntries() {
    return ENTRIES.map((e) => ({ ...e }));
  }

  // The catalog keys of one group, in catalog order.
  function keysForGroup(group) {
    return ENTRIES.filter((e) => e.group === group).map((e) => e.key);
  }

  // The keys that need a signed-in account (private intel).
  function authKeys() {
    return ENTRIES.filter((e) => e.auth === true).map((e) => e.key);
  }

  return Object.freeze({
    TYPES,
    GROUPS,
    ENTRIES,
    ALIASES,
    FILTER_FIELDS,
    KEYS,
    BY_KEY,
    resolveKeys,
    isKnown,
    entryForKey,
    allEntries,
    keysForGroup,
    authKeys,
  });
});