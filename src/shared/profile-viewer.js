// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: in-overlay SENTRY profile viewer helpers (v0.1.6,
 * SENTRY-HUD-Source issue #29).
 *
 * Pure UMD module (no Electron, no network). Shared by the main process
 * (profile shaping, click routing, auxiliary-window rule) and the renderer
 * pages (click-vs-drag detection, browsing history):
 *
 * - classifyPointerGesture: a small pointer movement between pointerdown
 *   and pointerup is a click (opens the profile); a larger one is a drag
 *   (moves the widget, as HUD-4 already does).
 * - profileOpenRequest: validates one overlay click request { kind, id }
 *   and only honours it in interact mode (play mode stays click-through).
 * - createProfileHistory: back/forward browsing history for the viewer.
 * - shapeCitizenProfile / shapeOrgProfile: turn the SENTRY-API answers
 *   (citizen, org, public reputation views, signed-in intel) into the
 *   full profile the viewer renders. Field labels come from the canonical
 *   catalog (SentryFieldCatalog).
 * - profileAuxiliaryAction: the lookup-window hide/restore rule for the
 *   profile window (hidden when interact mode ends, restored on re-entry
 *   only if it was still open).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./field-catalog.js"));
  } else {
    root.SentryProfileViewer = factory(root.SentryFieldCatalog);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (catalogIn) {
  "use strict";

  const catalog = catalogIn && typeof catalogIn === "object" ? catalogIn : null;

  // Movement (CSS px) up to which a press-and-release counts as a click.
  const CLICK_SLOP_PX = 6;
  const ID_MAX = 96;
  const TEXT_MAX = 4000;
  const LIST_MAX = 60;
  const MEMBERS_MAX = 100;

  function str(value, max) {
    const s = String(value == null ? "" : value).trim();
    return s.slice(0, max || TEXT_MAX);
  }

  function label(key, fallback) {
    if (catalog && typeof catalog.entryForKey === "function") {
      const e = catalog.entryForKey(key);
      if (e && e.label) return e.label;
    }
    return fallback;
  }

  // --- click vs drag ---------------------------------------------------------
  function classifyPointerGesture(start, end, slopPx) {
    const s = start && typeof start === "object" ? start : null;
    const e = end && typeof end === "object" ? end : null;
    if (!s || !e) return "click";
    const sx = Number(s.x);
    const sy = Number(s.y);
    const ex = Number(e.x);
    const ey = Number(e.y);
    if (![sx, sy, ex, ey].every(Number.isFinite)) return "click";
    const slop = Number.isFinite(Number(slopPx)) && Number(slopPx) >= 0 ? Number(slopPx) : CLICK_SLOP_PX;
    const dx = ex - sx;
    const dy = ey - sy;
    return Math.sqrt(dx * dx + dy * dy) <= slop ? "click" : "drag";
  }

  // --- overlay click routing -------------------------------------------------
  function normalizeKind(kind) {
    const k = String(kind == null ? "" : kind).trim().toLowerCase();
    if (k === "citizen" || k === "player") return "citizen";
    if (k === "org" || k === "organization") return "org";
    return "";
  }

  function normalizeId(id) {
    const s = String(id == null ? "" : id).trim();
    if (!s || s.length > ID_MAX) return "";
    if (/[\s<>"'\`\\\/]/.test(s)) return "";
    if (/^\[(HIDDEN|REDACTED)\]$/i.test(s)) return "";
    return s;
  }

  // profileOpenRequest(req, mode) -> { ok, kind, id, reason }
  function profileOpenRequest(req, mode) {
    if (mode !== "interact") return { ok: false, kind: "", id: "", reason: "not-interact" };
    const r = req && typeof req === "object" ? req : {};
    const kind = normalizeKind(r.kind == null ? "citizen" : r.kind);
    const id = normalizeId(r.id);
    if (!kind) return { ok: false, kind: "", id: "", reason: "bad-kind" };
    if (!id) return { ok: false, kind, id: "", reason: "bad-id" };
    return { ok: true, kind, id, reason: "" };
  }

  // The citizen handle an overlay name tag opens: the confirmed lookup
  // handle when present, else the displayed name. "" when neither usable.
  function tagProfileHandle(tag) {
    const t = tag && typeof tag === "object" ? tag : {};
    return normalizeId(t.repHandle) || normalizeId(t.handle) || normalizeId(t.display);
  }

  // The citizen handle a list row opens (overlay rows carry name = handle).
  function rowProfileHandle(row) {
    const r = row && typeof row === "object" ? row : {};
    return normalizeId(r.handle) || normalizeId(r.name);
  }

  // --- browsing history ------------------------------------------------------
  function sameEntry(a, b) {
    return Boolean(a && b) && a.kind === b.kind && String(a.id).toLowerCase() === String(b.id).toLowerCase();
  }

  function createProfileHistory(limit) {
    const max = Number(limit) > 0 ? Math.floor(Number(limit)) : 50;
    let stack = [];
    let index = -1;
    function current() {
      return index >= 0 && index < stack.length ? { ...stack[index] } : null;
    }
    // Navigate to a new entry: drops any forward entries. Re-opening the
    // current entry does not add a duplicate.
    function push(entry) {
      const kind = normalizeKind(entry && entry.kind);
      const id = normalizeId(entry && entry.id);
      if (!kind || !id) return current();
      const next = { kind, id };
      if (sameEntry(current(), next)) return current();
      stack = stack.slice(0, index + 1);
      stack.push(next);
      if (stack.length > max) stack = stack.slice(stack.length - max);
      index = stack.length - 1;
      return current();
    }
    function canBack() { return index > 0; }
    function canForward() { return index >= 0 && index < stack.length - 1; }
    function back() {
      if (canBack()) index -= 1;
      return current();
    }
    function forward() {
      if (canForward()) index += 1;
      return current();
    }
    function reset() {
      stack = [];
      index = -1;
    }
    function entries() {
      return stack.map((e) => ({ ...e }));
    }
    return {
      push, back, forward, canBack, canForward, current, reset, entries,
      get index() { return index; },
    };
  }

  // --- auxiliary-window rule -------------------------------------------------
  // Same rule as the lookup window (issue #22): entering interact mode
  // restores the profile window only if it was open when interact mode
  // ended; leaving interact mode hides it and remembers whether it was
  // visible. An explicit Close clears the flag (handled by the caller).
  function profileAuxiliaryAction(visible, wasOpen, isVisibleNow) {
    if (visible) return { show: Boolean(wasOpen), wasOpen: Boolean(wasOpen) };
    return { show: false, wasOpen: Boolean(wasOpen) || Boolean(isVisibleNow) };
  }

  // --- shaping ---------------------------------------------------------------
  function numOrNull(value) {
    if (value === null || value === undefined || value === "") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function boolOrNull(value) {
    return value === true ? true : value === false ? false : null;
  }

  function textList(list, pick) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const item of list) {
      const v = str(typeof pick === "function" ? pick(item) : item, 160);
      if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
      if (out.length >= LIST_MAX) break;
    }
    return out;
  }

  function orgSidOf(m) {
    return str(m && (m.organization_sid || m.sid || m.organizationSid), ID_MAX);
  }

  function visibleMembership(m) {
    if (!m || typeof m !== "object") return false;
    if (m.visibility === "hidden" || m.visibility === "redacted") return false;
    const sid = orgSidOf(m);
    return Boolean(sid) && !/^\[(HIDDEN|REDACTED)\]$/i.test(sid);
  }

  // Every visible membership (main + all affiliates, no cap: the profile
  // shows all org memberships like SENTRY Web).
  function allMemberships(record) {
    const rec = record && typeof record === "object" ? record : {};
    const out = [];
    const seen = new Set();
    const push = (arr) => {
      if (!Array.isArray(arr)) return;
      for (const m of arr) {
        if (!visibleMembership(m)) continue;
        const key = orgSidOf(m).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(m);
      }
    };
    push(rec.memberships);
    if (rec.profile) push(rec.profile.memberships);
    return out;
  }

  // conductDefs: { [tag_id]: definition } from the caller (entry or view
  // description first, else the local conduct copy). Only tags with a
  // non-empty definition get an entry; the label list is unchanged.
  function conductDefList(conduct, defs) {
    const list = Array.isArray(conduct) ? conduct : [];
    const map = defs && typeof defs === "object" ? defs : {};
    const out = [];
    for (const t of list) {
      const tag = t && typeof t === "object" ? t : null;
      if (!tag) continue;
      const id = String(tag.tag_id == null ? "" : tag.tag_id).trim();
      if (!id) continue;
      const desc = str(map[id], 500);
      if (!desc) continue;
      out.push({ tag_id: id, label: str(tag.label || id, 160), description: desc });
      if (out.length >= LIST_MAX) break;
    }
    return out;
  }

  function repBlock(view, defs) {
    const v = view && typeof view === "object" ? view : null;
    if (!v) return { available: false, score: null, label: "", confidence: "", quorumMet: null, conduct: [], conductDefs: [], playstyle: [], summary: "" };
    const tagLabel = (t) => (t && typeof t === "object" ? (t.label || t.tag_id) : t);
    return {
      available: true,
      score: numOrNull(v.score),
      label: str(v.scoreLabel || v.score_label, 80),
      confidence: str(v.confidence, 40),
      quorumMet: boolOrNull(v.quorumMet !== undefined ? v.quorumMet : v.quorum_met),
      conduct: textList(v.conduct, tagLabel),
      conductDefs: conductDefList(v.conduct, defs),
      playstyle: textList(v.playstyle, tagLabel),
      summary: str(v.summary, 200),
    };
  }

  // Private intel block. signedIn false -> nothing private, and the caller
  // never requested intel. intel null while signed in -> unavailable.
  function intelBlock(signedIn, intel) {
    if (!signedIn) {
      return { signedIn: false, available: false, tags: [], ownTags: [], sharedTags: [], privateRep: null, noteCount: null, message: "Sign in to see private intel." };
    }
    const i = intel && typeof intel === "object" ? intel : null;
    if (!i) {
      return { signedIn: true, available: false, tags: [], ownTags: [], sharedTags: [], privateRep: null, noteCount: null, message: "Private intel is not available right now." };
    }
    return {
      signedIn: true,
      available: true,
      tags: textList(i.privateTags),
      ownTags: textList(i.privateOwnTags),
      sharedTags: textList(i.privateSharedTags),
      privateRep: numOrNull(i.privateRep),
      noteCount: numOrNull(i.privateNoteCount),
      message: "",
    };
  }

  function field(key, fallbackLabel, value, type) {
    return { key, label: label(key, fallbackLabel), value, type: type || "text" };
  }

  function dateText(value) {
    return str(value, 40);
  }

  function membershipHistoryRows(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const e of list) {
      if (!e || typeof e !== "object") continue;
      if (e.visibility === "hidden" || e.visibility === "redacted") continue;
      const sid = str(e.organization_sid || e.sid, ID_MAX);
      if (sid && /^\[(HIDDEN|REDACTED)\]$/i.test(sid)) continue;
      const handle = normalizeId(e.citizen_handle || e.handle);
      out.push({
        sid,
        handle,
        displayName: str(e.display_name, 96),
        event: str(e.event_type || e.status, 40),
        status: str(e.status, 40),
        rank: str(e.current_rank || e.rank_to || e.member_rank, 60),
        rankFrom: str(e.rank_from, 60),
        rankTo: str(e.rank_to, 60),
        isMain: e.is_main === true,
        when: dateText(e.change_detected || e.join_detected || e.leave_detected),
      });
      if (out.length >= LIST_MAX) break;
    }
    return out;
  }

  function isStubRecord(record) {
    const rec = record && typeof record === "object" ? record : {};
    const meta = rec.metadata && typeof rec.metadata === "object" ? rec.metadata : {};
    const profile = rec.profile && typeof rec.profile === "object" ? rec.profile : {};
    return meta.is_stub === true || profile.is_stub === true;
  }

  function dataUriOrNull(value) {
    return typeof value === "string" && value.startsWith("data:image/") ? value : null;
  }

  /**
   * shapeCitizenProfile({ handle, record, repView, conductDefs, orgDetails,
   *                       orgRepViews, intel, signedIn, avatars })
   * conductDefs: { [tag_id]: definition } for the citizen's own conduct
   * tags (issue #73); orgDetails / orgRepViews: { [sidLower]: record|view }
   * avatars: { player: dataUri|null, orgs: { [sidLower]: dataUri|null } }
   */
  function shapeCitizenProfile(input) {
    const inp = input && typeof input === "object" ? input : {};
    const record = inp.record && typeof inp.record === "object" ? inp.record : {};
    const profile = record.profile && typeof record.profile === "object" ? record.profile : {};
    const meta = record.metadata && typeof record.metadata === "object" ? record.metadata : {};
    const handle = str(profile.handle, ID_MAX) || str(record.handle, ID_MAX) || str(inp.handle, ID_MAX);
    const avatars = inp.avatars && typeof inp.avatars === "object" ? inp.avatars : {};
    const orgAvatars = avatars.orgs && typeof avatars.orgs === "object" ? avatars.orgs : {};
    const orgDetails = inp.orgDetails && typeof inp.orgDetails === "object" ? inp.orgDetails : {};
    const orgRepViews = inp.orgRepViews && typeof inp.orgRepViews === "object" ? inp.orgRepViews : {};

    const details = [
      field("player.handle", "Handle", handle),
      field("player.displayName", "Display name", str(profile.display_name, 120)),
      field("player.citizenRecord", "Citizen record", str(profile.citizen_record, 60)),
      field("player.title", "Title", str(profile.title, 120)),
      field("player.enlisted", "Enlisted", str(profile.enlisted, 60)),
      field("player.location", "Location", str(profile.location, 160)),
      field("player.fluency", "Fluency", Array.isArray(profile.fluency) ? textList(profile.fluency).join(", ") : str(profile.fluency, 160)),
      field("player.website", "Website", str(profile.website, 300)),
      field("player.probation", "Probation", boolOrNull(profile.probation), "bool"),
      field("player.probationEnd", "Probation end", str(profile.probation_end, 60)),
      field("player.firstAdded", "First added", dateText(meta.first_added), "date"),
      field("player.lastFetched", "Last updated", dateText(meta.last_fetched), "date"),
      field("player.archived", "Archived", boolOrNull(meta.is_archived), "bool"),
    ];

    const memberships = allMemberships(record);
    const main = memberships.find((m) => m.is_main) || memberships[0] || null;
    const orgs = memberships.map((m) => {
      const sid = orgSidOf(m);
      const key = sid.toLowerCase();
      const detail = orgDetails[key] && typeof orgDetails[key] === "object" ? orgDetails[key] : null;
      const dp = detail && detail.profile && typeof detail.profile === "object" ? detail.profile : {};
      const rep = orgRepViews[key] && typeof orgRepViews[key] === "object" ? orgRepViews[key] : null;
      return {
        sid,
        name: str(dp.name || m.organization_name || m.name, 120) || sid,
        rank: str(m.member_rank, 60),
        rankNumber: numOrNull(m.rank_number),
        isMain: m === main,
        primaryActivity: str(dp.primary_activity, 80),
        memberCount: numOrNull(dp.member_count),
        repScore: rep ? numOrNull(rep.score) : null,
        avatar: dataUriOrNull(orgAvatars[key]),
      };
    });

    const renamed = [];
    if (Array.isArray(record.renamed_from)) {
      for (const r of record.renamed_from) {
        const h = str(r && typeof r === "object" ? r.handle : r, ID_MAX);
        if (!h) continue;
        renamed.push({ handle: h, renamedAt: r && typeof r === "object" ? dateText(r.renamed_at) : "" });
        if (renamed.length >= LIST_MAX) break;
      }
    }

    return {
      kind: "citizen",
      id: handle,
      title: str(profile.display_name, 120) || handle,
      avatar: dataUriOrNull(avatars.player),
      details,
      bio: str(profile.bio, TEXT_MAX),
      orgCount: memberships.length,
      orgs,
      reputation: repBlock(inp.repView, inp.conductDefs),
      intel: intelBlock(Boolean(inp.signedIn), inp.intel),
      membershipHistory: membershipHistoryRows(record.membership_history),
      renameHistory: renamed,
    };
  }

  function orgMembers(record) {
    const rec = record && typeof record === "object" ? record : {};
    const box = rec.memberships;
    let list = [];
    if (Array.isArray(box)) {
      list = box;
    } else if (box && typeof box === "object") {
      if (Array.isArray(box.members)) list = box.members;
      else if (Array.isArray(box.rows)) list = box.rows;
    }
    const out = [];
    for (const m of list) {
      if (!m || typeof m !== "object") continue;
      if (m.visibility === "hidden" || m.visibility === "redacted") continue;
      const handle = normalizeId(m.citizen_handle || m.handle);
      if (!handle) continue;
      out.push({
        handle,
        displayName: str(m.display_name, 96),
        rank: str(m.member_rank, 60),
        isMain: m.is_main === true,
      });
      if (out.length >= MEMBERS_MAX) break;
    }
    const total = box && typeof box === "object" && !Array.isArray(box) ? numOrNull(box.total) : null;
    return { members: out, total: total !== null ? total : out.length };
  }

  /**
   * shapeOrgProfile({ sid, record, repView, conductDefs, intel, signedIn,
   *                   avatar, membershipHistory })
   */
  function shapeOrgProfile(input) {
    const inp = input && typeof input === "object" ? input : {};
    const record = inp.record && typeof inp.record === "object" ? inp.record : {};
    const profile = record.profile && typeof record.profile === "object" ? record.profile : {};
    const sid = str(record.sid || profile.sid, ID_MAX) || str(inp.sid, ID_MAX);
    const activities = Array.isArray(profile.activities) ? textList(profile.activities) : [];
    const details = [
      field("org.sid", "SID", sid),
      field("org.name", "Name", str(profile.name || profile.display_name || record.name, 120)),
      field("mainOrg.primaryActivity", "Primary activity", str(profile.primary_activity, 80) || activities[0] || ""),
      field("mainOrg.secondaryActivity", "Secondary activity", str(profile.secondary_activity, 80)),
      field("org.status", "Status", str(profile.status, 60)),
      field("org.type", "Type", str(profile.org_type || profile.type, 60)),
      field("mainOrg.memberCount", "Member count", numOrNull(profile.member_count), "num"),
      field("org.enlisted", "Founded", str(profile.enlisted || profile.founded, 60)),
      field("org.website", "Homepage", str(profile.website || profile.homepage, 300)),
    ];
    const mem = orgMembers(record);
    return {
      kind: "org",
      id: sid,
      title: str(profile.name || profile.display_name || record.name, 120) || sid,
      avatar: dataUriOrNull(inp.avatar),
      details,
      description: str(profile.description || profile.about, TEXT_MAX),
      charter: str(profile.charter, TEXT_MAX),
      manifesto: str(profile.manifesto, TEXT_MAX),
      history: str(profile.history, TEXT_MAX),
      members: mem.members,
      memberTotal: mem.total,
      membershipHistory: membershipHistoryRows(inp.membershipHistory),
      reputation: repBlock(inp.repView, inp.conductDefs),
      intel: intelBlock(Boolean(inp.signedIn), inp.intel),
    };
  }

  return Object.freeze({
    CLICK_SLOP_PX,
    classifyPointerGesture,
    normalizeKind,
    normalizeId,
    profileOpenRequest,
    tagProfileHandle,
    rowProfileHandle,
    createProfileHistory,
    profileAuxiliaryAction,
    shapeCitizenProfile,
    shapeOrgProfile,
    isStubRecord,
    allMemberships,
  });
});
