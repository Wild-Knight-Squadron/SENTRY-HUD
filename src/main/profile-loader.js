// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: profile viewer loader (v0.1.6, SENTRY-HUD-Source issue #29).
 *
 * Main-process only, no Electron: loads one full SENTRY profile (citizen or
 * org) for the in-overlay profile viewer through the existing paced, cached
 * clients (citizen lookup, org lookup, public reputation, signed-in intel,
 * avatar data: URI cache) and shapes it with the shared profile-viewer
 * module. The renderer never does network.
 *
 * Private intel is requested ONLY when a signed-in credential exists; a
 * signed-out viewer makes zero intel requests.
 *
 * load(kind, id) -> Promise<answer>:
 *   { state: "ready", kind, id, profile }
 *   { state: "looking", kind, id, message: "Looking up...", retryInMs }
 *   { state: "not_found" | "error", kind, id, message }
 * Never rejects.
 */

"use strict";

const profileViewer = require("../shared/profile-viewer.js");
const reputationReports = require("./reputation-reports.js");

const ORG_DETAIL_CAP = 12; // org details fetched per citizen profile (paced + cached)
const STUB_RECHECK_MS = 4000;

function createProfileLoader(deps) {
  const d = deps && typeof deps === "object" ? deps : {};

  async function safe(fn) {
    try {
      return await fn();
    } catch {
      return null;
    }
  }

  function credential() {
    if (typeof d.credential !== "function") return "";
    try { return String(d.credential() || ""); } catch { return ""; }
  }

  async function repView(type, id) {
    if (!d.reputation || typeof d.reputation.publicView !== "function") return null;
    const res = await safe(() => d.reputation.publicView(type, id));
    if (!res || typeof res !== "object") return null;
    if (res.view && typeof res.view === "object") return res.view;
    if (res.state === "ready" || res.score !== undefined) return res.state && res.state !== "ready" ? null : res;
    return null;
  }

  // Issue #73 review: conduct definitions for a profile come from the API
  // tag catalog (looked up by tag_id through the cached catalog client);
  // the locally stored approved definitions are used only when the catalog
  // carries no usable description (missing, null, empty or not a string).
  // Never a network fetch of its own: the catalog client is cached and
  // paced, and a failure answers the local fallback (or no definition).
  async function conductDefsFor(conduct) {
    const list = Array.isArray(conduct) ? conduct : [];
    if (!list.length) return {};
    let catalogTags = [];
    if (d.reputation && typeof d.reputation.catalog === "function") {
      const res = await safe(() => d.reputation.catalog());
      if (res && Array.isArray(res.tags)) catalogTags = res.tags;
    }
    const byId = new Map();
    for (const t of catalogTags) {
      if (t && typeof t === "object") byId.set(String(t.tag_id == null ? "" : t.tag_id).trim(), t);
    }
    const out = {};
    for (const raw of list) {
      const t = raw && typeof raw === "object" ? raw : null;
      if (!t) continue;
      const id = String(t.tag_id == null ? "" : t.tag_id).trim();
      if (!id) continue;
      const entry = byId.get(id);
      const api = entry != null && typeof entry.description === "string" ? entry.description.trim() : "";
      const def = api || (typeof reputationReports.definitionFor === "function" ? reputationReports.definitionFor(id) : "");
      if (def) out[id] = def;
    }
    return out;
  }

  async function intelFor(type, id, cred) {
    if (!cred || !d.intel || typeof d.intel.target !== "function") return null;
    const res = await safe(() => d.intel.target(type, id, cred));
    return res && res.state === "ok" && res.intel ? res.intel : null;
  }

  async function avatarFor(url) {
    const u = String(url == null ? "" : url).trim();
    if (!u || !d.avatars || typeof d.avatars.get !== "function") return null;
    const data = await safe(() => d.avatars.get(u));
    return typeof data === "string" && data.startsWith("data:image/") ? data : null;
  }

  function stateAnswer(kind, id, res) {
    const state = res && typeof res === "object" ? res.state : "error";
    if (state === "looking" || (state === "ready" && profileViewer.isStubRecord(res.record))) {
      const retry = Number(res && (res.retryInMs || res.stubRetryAfterMs));
      return { state: "looking", kind, id, message: "Looking up...", retryInMs: Number.isFinite(retry) && retry > 0 ? retry : STUB_RECHECK_MS };
    }
    if (state === "not_found") {
      return { state: "not_found", kind, id, message: kind === "org" ? "No public data found for that organization." : "No public data found for that citizen." };
    }
    return { state: "error", kind, id, message: "The lookup service did not answer. Try again." };
  }

  async function loadCitizen(handle) {
    if (!d.citizen || typeof d.citizen.lookup !== "function") return stateAnswer("citizen", handle, null);
    const res = await safe(() => d.citizen.lookup(handle));
    if (!res || res.state !== "ready" || !res.record || profileViewer.isStubRecord(res.record)) {
      return stateAnswer("citizen", handle, res);
    }
    const record = res.record;
    const confirmed = String((record.profile && record.profile.handle) || handle).trim() || handle;
    const cred = credential();
    const signedIn = Boolean(cred);

    const memberships = profileViewer.allMemberships(record).slice(0, ORG_DETAIL_CAP);
    const orgDetails = {};
    const orgRepViews = {};
    const orgAvatars = {};
    for (const m of memberships) {
      const sid = String(m.organization_sid || m.sid || "").trim();
      if (!sid) continue;
      const key = sid.toLowerCase();
      if (d.org && typeof d.org.lookup === "function") {
        const o = await safe(() => d.org.lookup(sid));
        if (o && o.state === "ready" && o.record) {
          orgDetails[key] = o.record;
          const url = o.record.profile && o.record.profile.avatar_url;
          const av = await avatarFor(url);
          if (av) orgAvatars[key] = av;
        }
      }
      const rv = await repView("org", sid);
      if (rv) orgRepViews[key] = rv;
    }

    const [playerRep, intel] = await Promise.all([
      repView("citizen", confirmed),
      intelFor("citizen", confirmed, cred),
    ]);
    const playerAvatar = await avatarFor(record.profile && record.profile.avatar_url);

    const profile = profileViewer.shapeCitizenProfile({
      handle: confirmed,
      record,
      repView: playerRep,
      // Issue #73: conduct definitions for the viewer (the API catalog's
      // description wins; the local approved copy is the fallback); plain
      // text only.
      conductDefs: playerRep ? await conductDefsFor(playerRep.conduct) : {},
      orgDetails,
      orgRepViews,
      intel,
      signedIn,
      avatars: { player: playerAvatar, orgs: orgAvatars },
    });
    return { state: "ready", kind: "citizen", id: profile.id || confirmed, profile };
  }

  async function loadOrg(sid) {
    if (!d.org || typeof d.org.lookup !== "function") return stateAnswer("org", sid, null);
    const res = await safe(() => d.org.lookup(sid));
    if (!res || res.state !== "ready" || !res.record || profileViewer.isStubRecord(res.record)) {
      return stateAnswer("org", sid, res);
    }
    const record = res.record;
    const cred = credential();
    const signedIn = Boolean(cred);
    const [rep, intel, avatar] = await Promise.all([
      repView("org", sid),
      intelFor("organization", sid, cred),
      avatarFor(record.profile && record.profile.avatar_url),
    ]);
    const profile = profileViewer.shapeOrgProfile({
      sid,
      record,
      repView: rep,
      conductDefs: rep ? await conductDefsFor(rep.conduct) : {},
      intel,
      signedIn,
      avatar,
    });
    return { state: "ready", kind: "org", id: profile.id || sid, profile };
  }

  async function load(kindIn, idIn) {
    const kind = profileViewer.normalizeKind(kindIn);
    const id = profileViewer.normalizeId(idIn);
    if (!kind || !id) return { state: "error", kind, id, message: "Nothing to show for that entry." };
    try {
      return kind === "org" ? await loadOrg(id) : await loadCitizen(id);
    } catch {
      return { state: "error", kind, id, message: "The lookup service did not answer. Try again." };
    }
  }

  return { load };
}

module.exports = { createProfileLoader, ORG_DETAIL_CAP, STUB_RECHECK_MS };
