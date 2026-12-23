// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: lookup window display model (HUD-7, ticket 1418).
 *
 * Pure UMD module, no network: turns one lookup answer (a citizen record
 * from GET /api/v1/citizens/{handle}, an org record from
 * GET /api/v1/orgs/{sid}, or a search results list) into the ordered rows
 * the lookup window shows, in the Overlay style. Only public fields the
 * API really returns are mapped; a signed-in player sees no extra data
 * (the signed-in extras the SENTRY Overlay shows come from signed-in-only
 * routes, which this window never calls - the ticket keeps it public).
 *
 * Never throws: junk input yields empty rows.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SentryLookupModel = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const TEXT_MAX = 96;

  function trimStr(value, max) {
    const s = String(value == null ? "" : value).trim();
    if (!s) return "";
    return s.length > max ? s.slice(0, max - 1) + "\u2026" : s;
  }

  function isStub(record) {
    const r = record && typeof record === "object" ? record : {};
    const meta = r.metadata && typeof r.metadata === "object" ? r.metadata : {};
    const profile = r.profile && typeof r.profile === "object" ? r.profile : {};
    return meta.is_stub === true || profile.is_stub === true;
  }

  // --- citizen answer -> rows ------------------------------------------------
  // The window reuses the widget field model's ids (contacts-settings.js
  // FIELD_FIELDS), so the user's picked fields drive what shows here too.
  function citizenRows(record, fields) {
    const rec = record && typeof record === "object" ? record : {};
    const rows = [];
    if (isStub(rec)) return rows;
    const profile = rec.profile && typeof rec.profile === "object" ? rec.profile : {};
    const list = (Array.isArray(fields) ? fields : []).filter((f) => typeof f === "string" && f);
    const push = (label, value) => {
      const t = trimStr(value, TEXT_MAX);
      if (t) rows.push({ label, value: t });
    };
    const handle = trimStr(profile.handle, 48);
    const displayName = trimStr(profile.display_name, 48);
    push("Handle", handle);
    if (displayName && displayName !== handle) push("Name", displayName);
    for (const field of list) {
      if (field === "mainOrg") {
        const mem = pickMain(rec);
        push("Main org", mem ? orgSid(mem) : "");
      } else if (field === "auxOrgs") {
        const sids = auxOrgSids(rec);
        if (sids.length) push("Other orgs", sids.join(" \u00b7 "));
      } else if (field === "title") {
        push("Title", profile.title);
      } else if (field === "enlisted") {
        push("Enlisted", profile.enlisted);
      } else if (field === "location") {
        push("Location", profile.location);
      } else if (field === "fluency") {
        push("Fluency", profile.fluency);
      }
      // Reputation / top tags are reputation-widget fields (HUD-6); the
      // lookup window never shows them - the report action covers that.
    }
    return rows;
  }

  function orgSid(m) {
    return String((m && (m.organization_sid || m.sid)) || "").trim();
  }

  function isHiddenSid(sid) {
    return !sid || /^\[(HIDDEN|REDACTED)\]$/i.test(sid);
  }

  function isVisibleMembership(m) {
    return Boolean(m) && typeof m === "object"
      && m.visibility !== "hidden" && m.visibility !== "redacted";
  }

  function pickMain(record) {
    const list = (Array.isArray(record.memberships) ? record.memberships : [])
      .concat(Array.isArray(record.profile && record.profile.memberships) ? record.profile.memberships : [])
      .filter((m) => isVisibleMembership(m) && !isHiddenSid(orgSid(m)));
    return list.find((m) => m.is_main) || list[0] || null;
  }

  function auxOrgSids(record) {
    const list = (Array.isArray(record.memberships) ? record.memberships : [])
      .concat(Array.isArray(record.profile && record.profile.memberships) ? record.profile.memberships : [])
      .filter((m) => isVisibleMembership(m) && !isHiddenSid(orgSid(m)));
    const main = list.find((m) => m.is_main) || list[0] || null;
    const out = [];
    for (const m of list) {
      if (main && m === main) continue;
      const sid = orgSid(m);
      if (out.indexOf(sid) === -1) out.push(sid);
      if (out.length >= 3) break;
    }
    return out;
  }

  // --- org answer -> rows -----------------------------------------------------
  function orgRows(record) {
    const rec = record && typeof record === "object" ? record : {};
    const rows = [];
    if (isStub(rec)) return rows;
    const profile = rec.profile && typeof rec.profile === "object" ? rec.profile : {};
    const push = (label, value) => {
      const t = trimStr(value, TEXT_MAX);
      if (t) rows.push({ label, value: t });
    };
    push("SID", rec.sid || profile.sid);
    push("Name", profile.name || profile.display_name || rec.name);
    push("Status", profile.status);
    push("Alliance", profile.alliance);
    push("Type", profile.org_type || profile.type);
    push("Members", profile.member_count);
    push("Enlisted", profile.enlisted || profile.founded);
    push("Homepage", profile.website || profile.homepage);
    push("Description", profile.description || profile.about);
    return rows;
  }

  // --- search results -> rows -------------------------------------------------
  // Each item becomes one result card: kind, display name, and the key the
  // lookup action targets (handle for citizens, sid for orgs).
  function resultRows(item) {
    const it = item && typeof item === "object" ? item : {};
    const kind = it.kind === "org" ? "org" : it.kind === "citizen" ? "citizen" : "";
    if (!kind) return null;
    const name = trimStr(it.name, 48);
    if (!name) return null;
    const out = {
      kind,
      name,
      label: kind === "org" ? "Organization" : "Citizen",
    };
    if (kind === "citizen") {
      out.target = { type: "citizen", id: trimStr(it.handle || it.name, 48) };
      const handle = trimStr(it.handle, 48);
      if (handle && handle !== name) out.sub = handle;
    } else {
      out.target = { type: "org", id: trimStr(it.sid || it.name, 48) };
      const sid = trimStr(it.sid, 48);
      if (sid && sid !== name) out.sub = sid;
    }
    return out;
  }

  // The reputation-report action target for one record (citizen only: the
  // report contract targets citizens and orgs, but the window only offers
  // the action on a citizen answer; orgs keep their own report path via
  // the target id the API returns).
  function reportTarget(record, kind) {
    const rec = record && typeof record === "object" ? record : {};
    if (isStub(rec)) return null;
    if (kind === "org") {
      const sid = trimStr(rec.sid || (rec.profile && rec.profile.sid), 48);
      return sid ? { type: "org", id: sid, display: trimStr((rec.profile && rec.profile.name) || rec.name || sid, 48) } : null;
    }
    const handle = trimStr(rec.profile && rec.profile.handle, 48);
    if (!handle) return null;
    return { type: "citizen", id: handle, display: trimStr((rec.profile && rec.profile.display_name) || handle, 48) };
  }

  return {
    citizenRows,
    orgRows,
    resultRows,
    reportTarget,
    pickMain,
    auxOrgSids,
    TEXT_MAX,
  };
});
