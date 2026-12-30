// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: citizen / hydrated fields -> name-tag info lines
 * (HUD-3 + v0.1.6 issue #26).
 *
 * Pure UMD module, no network. Prefer the flat hydrated `fields` map from
 * field-hydration.js (catalog keys). Fall back to the public citizen record
 * + repView for legacy nameplate ids when no fields map is present so older
 * callers and unit tests keep working.
 *
 * Entries are { field, text, tone }. Fields without data are skipped.
 * Image keys are never turned into text lines (avatars are drawn separately).
 * Never throws.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(
      typeof require === "function" ? require("../shared/field-catalog.js") : null,
    );
  } else {
    root.SentryCitizenFields = factory(root.SentryFieldCatalog || null);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (catalog) {
  const AUX_ORG_CAP = 3;
  const TEXT_MAX = 48;
  const LINE_CAP = 8;

  const LABEL_PREFIX = Object.freeze({
    "mainOrg.sid": "Main org",
    "mainOrg.name": "Main org",
    "mainOrg.primaryActivity": "Main org",
    "mainOrg.secondaryActivity": "Main org",
    "mainOrg.activities": "Main org",
    "mainOrg.rank": "Rank",
    "mainOrg.repScore": "Org rep",
    "mainOrg.repLabel": "Org rep",
    "mainOrg.conductTags": "Org conduct",
    "mainOrg.playstyleTags": "Org playstyle",
    "mainOrg.privateTags": "Org intel",
    "mainOrg.memberCount": "Org members",
    "mainOrg.description": "Org",
    "affiliateOrgs.sids": "Affiliate",
    "affiliateOrgs.names": "Affiliate",
    "affiliateOrgs.primaryActivities": "Affiliate",
    "affiliateOrgs.secondaryActivities": "Affiliate",
    "affiliateOrgs.activities": "Affiliate",
    "affiliateOrgs.ranks": "Affiliate rank",
    "affiliateOrgs.repScores": "Affiliate rep",
    "affiliateOrgs.conductTags": "Affiliate conduct",
    "affiliateOrgs.playstyleTags": "Affiliate playstyle",
    "affiliateOrgs.privateTags": "Affiliate intel",
    "player.repScore": "Rep",
    "player.repLabel": "Rep",
    "player.conductTags": "Conduct",
    "player.playstyleTags": "Playstyle",
    "player.privateTags": "Intel",
    "player.privateOwnTags": "My tags",
    "player.privateSharedTags": "Shared tags",
    "player.privateRep": "Private rep",
    "player.title": "Title",
    "player.enlisted": "Enlisted",
    "player.location": "Location",
    "player.fluency": "Fluency",
    "player.displayName": "Name",
    "player.bio": "Bio",
    "player.website": "Web",
    "player.citizenRecord": "Record",
    "player.orgCount": "Orgs",
    "player.probation": "Probation",
    "player.probationEnd": "Probation ends",
    "player.firstAdded": "First added",
    "player.lastFetched": "Updated",
    "player.archived": "Archived",
    "player.renamedFrom": "Was",
    "orgs.sids": "Orgs",
  });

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

  function displayName(record, handle) {
    try {
      const rec = record && typeof record === "object" ? record : {};
      const profile = rec.profile && typeof rec.profile === "object" ? rec.profile : {};
      const meta = rec.metadata && typeof rec.metadata === "object" ? rec.metadata : {};
      if (meta.is_stub === true || profile.is_stub === true) return "";
      const name = trimStr(profile.display_name, 24);
      if (name) return name;
      return trimStr(handle || profile.handle, 24);
    } catch {
      return trimStr(handle, 24);
    }
  }

  function formatSet(value) {
    if (!Array.isArray(value)) return "";
    const parts = [];
    for (const v of value) {
      if (Array.isArray(v)) {
        for (const inner of v) {
          const s = String(inner == null ? "" : inner).trim();
          if (s && parts.indexOf(s) === -1) parts.push(s);
        }
      } else {
        const s = String(v == null ? "" : v).trim();
        if (s && parts.indexOf(s) === -1) parts.push(s);
      }
      if (parts.length >= 4) break;
    }
    return parts.join(" · ");
  }

  function formatValue(entry, value) {
    if (value == null) return "";
    // SENTRY-HUD-Source#70: local nameplate Stance shows as the display
    // names (Hostile / Ally / Neutral); unknown stays blank. Accepts the
    // internal values (hostile/ally/neutral) or the display names.
    if (typeof value === "string") {
      const low = value.trim().toLowerCase();
      if (low === "hostile") return "Hostile";
      if (low === "ally") return "Ally";
      if (low === "neutral") return "Neutral";
    }
    if (!entry) return String(value).trim();
    if (entry.type === "image") return "";
    if (entry.type === "bool") {
      if (value === true) return "yes";
      if (value === false) return "no";
      return "";
    }
    if (entry.type === "num") {
      if (typeof value === "number" && Number.isFinite(value)) return String(value);
      const n = Number(value);
      return Number.isFinite(n) ? String(n) : "";
    }
    if (entry.type === "set") return formatSet(value);
    if (Array.isArray(value)) return formatSet(value);
    return String(value).trim();
  }

  function toneFor(key, value) {
    if (key === "player.repScore" || key === "mainOrg.repScore") {
      const n = Number(value);
      if (!Number.isFinite(n)) return "neutral";
      if (n >= 60) return "good";
      if (n <= 30) return "bad";
    }
    // SENTRY-HUD-Source#70: the local nameplate Stance carries its own tone
    // (hostile reads bad, ally reads good); neutral/unknown stay neutral.
    if (key === "player.stance" && typeof value === "string") {
      const low = value.trim().toLowerCase();
      if (low === "hostile") return "bad";
      if (low === "ally") return "good";
    }
    return "neutral";
  }

  // --- v0.1.6 issue #49: advanced custom name-tag template ---
  //
  // renderNameTagTemplate(template, fieldsMap) -> [{ field, text, tone }].
  // Pure, never throws. `%name%` placeholders (case-insensitive against
  // catalog keys and legacy aliases) are replaced with the RAW formatted
  // field value (no labeledText prefix); `%%` is one literal `%`; unknown
  // or unmatched `%` stays exactly as typed. Template lines split on \n.
  // A line that had a known placeholder and renders blank is skipped;
  // intentional blank lines (no placeholder, blank) are dropped too - the
  // overlay pipeline trims and drops blank lines in standard mode, and
  // keeping them would need a marker that must not change standard-mode
  // behavior (chosen tradeoff, noted in the issue comment).

  // Lower-cased lookup: catalog key -> key, legacy alias -> key(s).
  const TEMPLATE_TOKENS = (() => {
    const out = new Map();
    const add = (id, keys) => {
      const k = String(id || "").toLowerCase();
      if (k && !out.has(k)) out.set(k, Array.isArray(keys) ? keys.slice() : [keys]);
    };
    if (catalog) {
      for (const e of catalog.ENTRIES) add(e.key, [e.key]);
      for (const [id, mapped] of Object.entries(catalog.ALIASES)) add(id, mapped);
    }
    return out;
  })();

  // Every catalog key a template references (canonical keys only; image
  // keys are included so the avatar toggles stay the single source for
  // images - keysNeeded treats them as avatars, which is correct). Order
  // of first appearance. Never throws.
  function templateFieldKeys(template) {
    const keys = [];
    try {
      const src = typeof template === "string" ? template : "";
      const re = /%([A-Za-z0-9_.]+)%/g;
      let m;
      while ((m = re.exec(src)) !== null) {
        const resolved = TEMPLATE_TOKENS.get(m[1].toLowerCase());
        if (!resolved) continue;
        for (const k of resolved) {
          if (keys.indexOf(k) === -1) keys.push(k);
        }
      }
    } catch { /* never throw */ }
    return keys;
  }

  // Does any saved/known selection use reputation-group or intel keys? (The
  // main process uses this for the wantRep decision; template rep keys
  // count like picked reputation fields.)
  function templateNeedsReputation(template) {
    try {
      for (const k of templateFieldKeys(template)) {
        const entry = catalog && catalog.entryForKey ? catalog.entryForKey(k) : null;
        if (entry && (entry.group === "reputation" || entry.auth === true
          || k === "mainOrg.repScore" || k === "mainOrg.repLabel"
          || k === "mainOrg.conductTags" || k === "mainOrg.playstyleTags"
          || k === "affiliateOrgs.repScores" || k === "affiliateOrgs.conductTags"
          || k === "affiliateOrgs.playstyleTags")) return true;
      }
    } catch { /* never throw */ }
    return false;
  }

  // The single-placeholder shape: the whole line is exactly one `%token%`
  // for the given keys (nothing else). Used for the rep tone rule.
  function solePlaceholderKeys(line) {
    const m = /^%([A-Za-z0-9_.]+)%$/.exec(line);
    if (!m) return null;
    const resolved = TEMPLATE_TOKENS.get(m[1].toLowerCase());
    if (!resolved || resolved.length !== 1) return null;
    return resolved[0];
  }

  // Does this token resolve to the legacy %tags% alias (the multi-key
  // conduct + playstyle merge)? Only the alias itself, never a bare
  // player.conductTags key (that resolves to a single key).
  function isLegacyTagsToken(resolved) {
    return resolved.length > 1
      && resolved[0] === "player.conductTags"
      && resolved[1] === "player.playstyleTags";
  }

  // Substitute one template line. Returns { text, hadKnown, soleKey }.
  // hadKnown: the line contained at least one resolvable placeholder.
  // %% renders as one literal %; unknown tokens and a lone/unmatched %
  // stay exactly as typed. Character scanner (not a regex loop): a regex
  // match can start inside or after a %% pair and would skip the pair.
  function renderTemplateLine(line, fieldsMap) {
    const map = fieldsMap && typeof fieldsMap === "object" ? fieldsMap : {};
    let hadKnown = false;
    let out = "";
    let i = 0;
    while (i < line.length) {
      if (line.startsWith("%%", i)) {
        out += "%";
        i += 2;
        continue;
      }
      if (line[i] === "%") {
        const m = /^%([A-Za-z0-9_.]+)%/.exec(line.slice(i));
        if (m) {
          const resolved = TEMPLATE_TOKENS.get(m[1].toLowerCase());
          if (resolved) {
            hadKnown = true;
            if (isLegacyTagsToken(resolved)) {
              // Legacy %tags% alias: merge conduct + playstyle, max 3.
              const top = [];
              for (const tk of resolved) {
                const labels = formatSet(map[tk]).split(" \u00b7 ").filter(Boolean);
                for (const lab of labels) {
                  if (top.indexOf(lab) === -1) top.push(lab);
                  if (top.length >= 3) break;
                }
                if (top.length >= 3) break;
              }
              if (top.length) out += top.join(" \u00b7 ");
            } else {
              const parts = [];
              for (const key of resolved) {
                const entry = catalog && catalog.entryForKey ? catalog.entryForKey(key) : null;
                if (entry && entry.type === "image") continue; // avatars are toggles
                const raw = map[key];
                const text = formatValue(entry || { type: "text" }, raw);
                if (text) parts.push(text);
              }
              out += parts.join(" \u00b7 ");
            }
            i += m[0].length;
            continue;
          }
          // Unknown token (or an image key): keep it exactly as typed.
          out += m[0];
          i += m[0].length;
          continue;
        }
      }
      out += line[i];
      i += 1;
    }
    return { text: out, hadKnown, soleKey: solePlaceholderKeys(line) };
  }

  // Render one template into display lines. opts: { fields (legacy field
  // ids), record, repView, fieldsMap }. Never throws.
  function renderTemplate(template, opts) {
    try {
      const o = opts && typeof opts === "object" ? opts : {};
      const src = typeof template === "string" ? template : "";
      if (!src.trim()) return [];
      const normalized = src.replace(/\r\n?/g, "\n");
      // Prefer the hydrated map; fall back to the partial map the legacy
      // record + repView can answer (so the tone rule and the values work
      // on the pre-hydration path too). Never throws.
      let fieldsMap = o.fieldsMap && typeof o.fieldsMap === "object" ? o.fieldsMap : null;
      if (!fieldsMap) {
        try { fieldsMap = legacyTemplateFields(o.record || null, o.repView || null); }
        catch { fieldsMap = null; }
      }
      const lines = [];
      for (const rawLine of normalized.split("\n")) {
        if (lines.length >= LINE_CAP) break;
        const r = renderTemplateLine(rawLine, fieldsMap);
        const text = r.text.trim();
        // Known-placeholder line that rendered blank: skip (no blank gap
        // for a missing optional field). Blank no-placeholder line: drop
        // (standard-mode behavior kept; see module comment above).
        if (!text) continue;
        let tone = "neutral";
        if (r.soleKey && (r.soleKey === "player.repScore" || r.soleKey === "mainOrg.repScore")) {
          const raw = fieldsMap ? fieldsMap[r.soleKey] : null;
          tone = toneFor(r.soleKey, raw);
        }
        lines.push({ field: "template", text: r.text, tone });
      }
      return lines;
    } catch {
      return [];
    }
  }

  // Build the partial template field map the legacy path can answer
  // (public citizen record + repView) when no hydrated map exists yet.
  // Everything else stays missing (renders empty). Never throws.
  function legacyTemplateFields(record, repView) {
    const map = {};
    try {
      const rec = record && typeof record === "object" ? record : null;
      if (!rec) return map;
      const profile = rec.profile && typeof rec.profile === "object" ? rec.profile : {};
      if (profile.handle) map["player.handle"] = profile.handle;
      const name = displayName(rec, profile.handle);
      if (name) map["player.displayName"] = name;
      if (profile.title) map["player.title"] = profile.title;
      if (profile.enlisted) map["player.enlisted"] = profile.enlisted;
      if (profile.location) map["player.location"] = profile.location;
      if (profile.fluency) map["player.fluency"] = profile.fluency;
      const list = visibleMemberships(rec);
      const main = pickMainMembership(list);
      if (main) {
        const sid = orgSid(main);
        if (sid) {
          map["mainOrg.sid"] = sid;
          if (main.member_rank) map["mainOrg.rank"] = main.member_rank;
        }
      }
      const aux = [];
      for (const m of list) {
        if (!isVisibleMembership(m)) continue;
        const sid = orgSid(m);
        if (!sid || isHiddenSid(sid)) continue;
        if (main && m === main) continue;
        if (aux.indexOf(sid) === -1) aux.push(sid);
        if (aux.length >= AUX_ORG_CAP) break;
      }
      if (aux.length) map["affiliateOrgs.sids"] = aux;
      const rep = repView && typeof repView === "object" ? repView : null;
      if (rep) {
        if (rep.score !== null && rep.score !== undefined) map["player.repScore"] = rep.score;
        const conduct = Array.isArray(rep.conduct) ? rep.conduct.filter((t) => t && t.label).map((t) => String(t.label)) : [];
        const playstyle = Array.isArray(rep.playstyle) ? rep.playstyle.filter((t) => t && t.label).map((t) => String(t.label)) : [];
        if (conduct.length) map["player.conductTags"] = conduct;
        if (playstyle.length) map["player.playstyleTags"] = playstyle;
      }
    } catch { /* partial map only */ }
    return map;
  }

  function labeledText(key, text) {
    const prefix = LABEL_PREFIX[key];
    if (!prefix) return text;
    // Avoid "Main org: ACME" when the bare SID/name is enough for the classic fields.
    if (key === "mainOrg.sid" || key === "affiliateOrgs.sids") return text;
    if (key === "player.title" || key === "player.enlisted" || key === "player.location" || key === "player.fluency") {
      return text;
    }
    if (key === "player.repScore") return "Rep " + text;
    return prefix + ": " + text;
  }

  function linesFromFieldsMap(fieldsMap, fieldIds, showLabels) {
    const lines = [];
    const push = (field, text, tone) => {
      const t = trimStr(text, TEXT_MAX);
      if (t) lines.push({ field, text: t, tone: tone || "neutral" });
    };
    for (const id of fieldIds) {
      if (lines.length >= LINE_CAP) break;
      const keys = catalog && catalog.resolveKeys ? catalog.resolveKeys(id) : [id];
      if (!keys.length) continue;
      // Legacy "tags" alias: merge conduct + playstyle into one line (max 3).
      if (id === "tags" && keys.length > 1) {
        const top = [];
        for (const k of keys) {
          const labels = formatSet(fieldsMap[k]).split(" · ").filter(Boolean);
          for (const lab of labels) {
            if (top.indexOf(lab) === -1) top.push(lab);
            if (top.length >= 3) break;
          }
          if (top.length >= 3) break;
        }
        if (top.length) push(id, top.join(" · "), "neutral");
        continue;
      }
      for (const key of keys) {
        if (lines.length >= LINE_CAP) break;
        const entry = catalog && catalog.entryForKey ? catalog.entryForKey(key) : null;
        if (entry && entry.type === "image") continue;
        const raw = fieldsMap[key];
        const text = formatValue(entry || { type: "text" }, raw);
        if (!text) continue;
        // Issue #48: with the field labels off (default) every line shows
        // only the value - the trim then applies to the value itself, so a
        // hidden label never shortens it.
        push(id, showLabels === true ? labeledText(key, text) : text, toneFor(key, raw));
      }
    }
    return lines;
  }

  // Legacy path: public citizen record + optional repView (pre-hydration).
  function linesFromRecord(record, fieldIds, repView, showLabels) {
    const lines = [];
    const push = (field, text, tone) => {
      const t = trimStr(text, TEXT_MAX);
      if (t) lines.push({ field, text: t, tone: tone || "neutral" });
    };
    if (!record) return lines;
    const profile = record.profile && typeof record.profile === "object" ? record.profile : {};
    const meta = record.metadata && typeof record.metadata === "object" ? record.metadata : {};
    if (meta.is_stub === true || profile.is_stub === true) return lines;
    const list = visibleMemberships(record);
    const main = pickMainMembership(list);
    for (const field of fieldIds) {
      if (field === "mainOrg" || field === "mainOrg.sid") {
        push(field, main ? orgSid(main) : "");
      } else if (field === "auxOrgs" || field === "affiliateOrgs.sids") {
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
      } else if (field === "title" || field === "player.title") {
        push(field, profile.title);
      } else if (field === "enlisted" || field === "player.enlisted") {
        push(field, profile.enlisted);
      } else if (field === "location" || field === "player.location") {
        push(field, profile.location);
      } else if (field === "fluency" || field === "player.fluency") {
        push(field, profile.fluency);
      } else if (field === "reputation" || field === "player.repScore" || field === "tags"
        || field === "player.conductTags" || field === "player.playstyleTags") {
        const rep = repView && typeof repView === "object" ? repView : null;
        if (!rep) continue;
        if (field === "reputation" || field === "player.repScore") {
          if (rep.score !== null && rep.score !== undefined) {
            // Issue #48: "Rep " is a field-name prefix too - off by default.
            const repText = String(rep.score) + (rep.quorumMet ? "" : " (provisional)");
            push(field, showLabels === true ? "Rep " + repText : repText,
              rep.score >= 60 ? "good" : rep.score <= 30 ? "bad" : "neutral");
          } else if (rep.quorumMet === false) {
            push(field, "Rep: not enough ratings yet", "neutral");
          }
        } else if (field === "tags") {
          const top = [];
          for (const list2 of [rep.conduct, rep.playstyle]) {
            if (!Array.isArray(list2)) continue;
            for (const t of list2) {
              if (t && t.label && top.length < 3) top.push(String(t.label));
            }
          }
          if (top.length) push(field, top.join(" · "), "neutral");
        }
      } else if (catalog && catalog.isKnown(field)) {
        // Unknown-to-legacy but known-to-catalog: skip without a fields map.
        continue;
      }
    }
    return lines.slice(0, LINE_CAP);
  }

  /**
   * infoLines({ record, fields, repView, fieldsMap, showFieldLabels }) -> [{ field, text, tone }].
   * Prefer opts.fieldsMap (hydrated catalog map). Else use record + repView.
   * opts.showFieldLabels (issue #48) defaults to false: name-tag lines show
   * bare values; true keeps the today's prefixed rendering.
   */
  function infoLines(input) {
    try {
      const opts = input && typeof input === "object" ? input : {};
      const fieldIds = (Array.isArray(opts.fields) ? opts.fields : [])
        .filter((f) => typeof f === "string" && f.trim());
      const showLabels = opts.showFieldLabels === true;
      const fieldsMap = opts.fieldsMap && typeof opts.fieldsMap === "object" ? opts.fieldsMap : null;
      if (fieldsMap) return linesFromFieldsMap(fieldsMap, fieldIds, showLabels);
      const record = opts.record && typeof opts.record === "object" ? opts.record : null;
      return linesFromRecord(record, fieldIds, opts.repView || null, showLabels);
    } catch {
      return [];
    }
  }

  return {
    infoLines, displayName, AUX_ORG_CAP, TEXT_MAX, LINE_CAP, LABEL_PREFIX,
    renderNameTagTemplate: renderTemplate,
    templateFieldKeys,
    templateNeedsReputation,
    legacyTemplateFields,
  };
});
