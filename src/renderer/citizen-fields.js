// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: public citizen record -> name-tag info lines (HUD-3, ticket 1414).
 *
 * Pure UMD module, no network: turns one public citizen record (the
 * GET /api/v1/citizens/{handle} answer) into the ordered list of info
 * lines a name tag shows, for the fields the user picked. Extension point:
 * reputation and tags fields slot into FIELD_FIELDS (contacts-settings.js)
 * and are mapped here when the public reputation work lands.
 *
 * Only public fields the API really returns are mapped. Entries are
 * { field, text, tone }; fields without data are skipped. Never throws.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SentryCitizenFields = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const AUX_ORG_CAP = 3;
  const TEXT_MAX = 48;

  function trimStr(value, max) {
    const s = String(value == null ? "" : value).trim();
    if (!s) return "";
    return s.length > max ? s.slice(0, max - 1) + "\u2026" : s;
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

  // Same pick as SENTRY Overlay: first visible is_main, else first visible.
  function pickMainMembership(memberships) {
    const list = (Array.isArray(memberships) ? memberships : []).filter(
      (m) => isVisibleMembership(m) && !isHiddenSid(orgSid(m)),
    );
    return list.find((m) => m.is_main) || list[0] || null;
  }

  function visibleMemberships(record) {
    if (!record || typeof record !== "object") return [];
    const out = [];
    const push = (arr) => { if (Array.isArray(arr)) out.push.apply(out, arr); };
    push(record.memberships);
    if (record.profile) push(record.profile.memberships);
    return out;
  }

  /**
   * infoLines({ record, fields }) -> [{ field, text, tone }].
   * Entries come back in the order of `fields`; fields without data are
   * skipped. record: the citizen answer { profile, metadata, memberships }.
   * Never throws; returns [] on missing or odd input.
   */
  function infoLines(input) {
    try {
      const opts = input && typeof input === "object" ? input : {};
      const fields = (Array.isArray(opts.fields) ? opts.fields : []).filter((f) => typeof f === "string" && f);
      const record = opts.record && typeof opts.record === "object" ? opts.record : null;
      const lines = [];
      const push = (field, text, tone) => {
        const t = trimStr(text, TEXT_MAX);
        if (t) lines.push({ field, text: t, tone: tone || "neutral" });
      };
      if (!record) return lines;
      const profile = record.profile && typeof record.profile === "object" ? record.profile : {};
      const meta = record.metadata && typeof record.metadata === "object" ? record.metadata : {};
      // A placeholder record never feeds info lines.
      if (meta.is_stub === true || profile.is_stub === true) return lines;
      const list = visibleMemberships(record);
      const main = pickMainMembership(list);
      for (const field of fields) {
        if (field === "mainOrg") {
          const sid = main ? orgSid(main) : "";
          push(field, sid);
        } else if (field === "auxOrgs") {
          const aux = [];
          for (const m of list) {
            if (!isVisibleMembership(m)) continue;
            const sid = orgSid(m);
            if (isHiddenSid(sid)) continue;
            if (main && m === main) continue;
            if (aux.indexOf(sid) === -1) aux.push(sid);
            if (aux.length >= AUX_ORG_CAP) break;
          }
          for (const sid of aux) push(field, sid);
        } else if (field === "title") {
          push(field, profile.title);
        } else if (field === "enlisted") {
          push(field, profile.enlisted);
        } else if (field === "location") {
          push(field, profile.location);
        } else if (field === "fluency") {
          push(field, profile.fluency);
        } else if (field === "reputation" || field === "tags") {
          // HUD-6 extension point (ticket 1417): the public reputation view
          // carried on the tag payload as repView. When the API does not
          // return it (flag off, not live, or a lookup that predates the
          // feature) there is simply no line - never a failure.
          const rep = opts.repView && typeof opts.repView === "object" ? opts.repView : null;
          if (rep) {
            if (field === "reputation") {
              if (rep.score !== null && rep.score !== undefined) {
                push(field, "Rep " + rep.score + (rep.quorumMet ? "" : " (provisional)"), rep.score >= 60 ? "good" : rep.score <= 30 ? "bad" : "neutral");
              } else if (rep.quorumMet === false) {
                push(field, "Rep: not enough ratings yet", "neutral");
              }
            } else if (field === "tags") {
              const top = [];
              const lists = [rep.conduct, rep.playstyle];
              for (const list of lists) {
                if (!Array.isArray(list)) continue;
                for (const t of list) {
                  if (t && t.label && top.length < 3) top.push(String(t.label));
                }
              }
              if (top.length) push(field, top.join(" · "), "neutral");
            }
          }
        }
        // Unknown field ids are skipped, never throw.
      }
      return lines;
    } catch {
      return [];
    }
  }

  // The display name a tag shows for one citizen answer: profile.display_name
  // when present, else the handle. Empty for junk or placeholder records.
  function displayName(record, handle) {
    const rec = record && typeof record === "object" ? record : {};
    const profile = rec.profile && typeof rec.profile === "object" ? rec.profile : {};
    const meta = rec.metadata && typeof rec.metadata === "object" ? rec.metadata : {};
    if (meta.is_stub === true || profile.is_stub === true) return "";
    const name = trimStr(profile.display_name, 24);
    if (name) return name;
    return trimStr(handle || profile.handle, 24);
  }

  return { infoLines, displayName, AUX_ORG_CAP, TEXT_MAX };
});
