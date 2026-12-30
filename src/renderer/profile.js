// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: in-overlay SENTRY profile viewer script (v0.1.6,
 * SENTRY-HUD-Source issue #29).
 *
 * The dedicated focusable floating profile window (profile.html, opened
 * through the main process from an overlay widget click in interact mode).
 * This script only displays: the main process loads every full profile
 * through the paced, cached SENTRY-API clients (citizen, org, public
 * reputation, signed-in intel, avatar data: URI cache) and pushes the
 * shaped answer over the narrow sentryHudProfile bridge. Browsing history
 * (back/forward, mouse back/forward too) lives here; clicking an org opens
 * the org profile and clicking a member opens that player's profile.
 * Placeholder answers show "Looking up..." and re-check; errors show a
 * short message. Never throws; the window stays usable.
 */
"use strict";

(function () {
  const backEl = document.getElementById("pv-back");
  const forwardEl = document.getElementById("pv-forward");
  const crumbEl = document.getElementById("pv-crumb");
  const closeEl = document.getElementById("pv-close");
  const bodyEl = document.getElementById("pv-body");
  if (!bodyEl) return;

  const pv = window.SentryProfileViewer && typeof window.SentryProfileViewer === "object"
    ? window.SentryProfileViewer
    : null;
  const history = pv && typeof pv.createProfileHistory === "function" ? pv.createProfileHistory(50) : null;

  const LOOKING_TEXT = "Looking up...";
  const RECHECK_MAX_MS = 30000;

  let busy = false;
  // The entry being displayed ({ kind, id }), null before the first show.
  let current = null;
  let recheckTimer = null;

  function bridge() {
    const b = window.sentryHudProfile;
    return b && typeof b === "object" ? b : null;
  }

  function clearRecheck() {
    if (recheckTimer !== null) {
      clearTimeout(recheckTimer);
      recheckTimer = null;
    }
  }

  function setNav() {
    if (backEl) backEl.disabled = !history || !history.canBack();
    if (forwardEl) forwardEl.disabled = !history || !history.canForward();
    if (crumbEl) {
      const c = history && history.current ? history.current() : null;
      crumbEl.textContent = c
        ? (c.kind === "org" ? "Organization: " : "Citizen: ") + String(c.id)
        : "SENTRY profile";
    }
  }

  function clearBody() {
    if (typeof bodyEl.replaceChildren === "function") {
      bodyEl.replaceChildren();
    } else if (typeof bodyEl.textContent !== "undefined") {
      bodyEl.textContent = "";
    }
  }

  function renderNotice(text, kind) {
    clearBody();
    const box = document.createElement("div");
    box.className = "pv-notice" + (kind === "error" ? " pv-notice-error" : "");
    box.textContent = String(text == null ? "" : text).slice(0, 300);
    bodyEl.appendChild(box);
  }

  function renderLooking(message) {
    clearBody();
    const box = document.createElement("div");
    box.className = "pv-notice";
    box.textContent = String(message == null || !String(message).trim() ? LOOKING_TEXT : message).slice(0, 300);
    bodyEl.appendChild(box);
  }

  function heading(text) {
    const h = document.createElement("h2");
    h.textContent = String(text == null ? "" : text).slice(0, 120);
    bodyEl.appendChild(h);
  }

  function paragraph(text, className) {
    if (!text) return;
    const p = document.createElement("p");
    p.className = className || "pv-text";
    p.textContent = String(text).slice(0, 4000);
    bodyEl.appendChild(p);
  }

  function detailGrid(fields) {
    const dl = document.createElement("dl");
    dl.className = "pv-fields";
    for (const f of Array.isArray(fields) ? fields : []) {
      if (!f || typeof f !== "object") continue;
      let value = f.value;
      if (value === null || value === undefined || value === "") continue;
      if (f.type === "bool") value = value === true ? "Yes" : "No";
      const dt = document.createElement("dt");
      dt.textContent = String(f.label == null ? "" : f.label).slice(0, 60);
      const dd = document.createElement("dd");
      dd.textContent = String(value).slice(0, 3000);
      dl.appendChild(dt);
      dl.appendChild(dd);
    }
    if (dl.childNodes.length) bodyEl.appendChild(dl);
  }

  function tagRow(tags, privateTag) {
    if (!Array.isArray(tags) || !tags.length) return;
    const box = document.createElement("div");
    box.className = "pv-tags";
    for (const t of tags) {
      const span = document.createElement("span");
      span.className = "pv-tag" + (privateTag ? " pv-tag-private" : "");
      span.textContent = String(t == null ? "" : t).slice(0, 160);
      box.appendChild(span);
    }
    bodyEl.appendChild(box);
  }

  function avatarNode(avatar) {
    if (typeof avatar === "string" && avatar.startsWith("data:image/")) {
      const img = document.createElement("img");
      img.className = "pv-avatar";
      img.alt = "";
      img.src = avatar;
      return img;
    }
    return null;
  }

  function renderHead(profile) {
    const head = document.createElement("div");
    head.className = "pv-head";
    const av = avatarNode(profile.avatar);
    if (av) head.appendChild(av);
    const box = document.createElement("div");
    const title = document.createElement("h1");
    title.className = "pv-title";
    title.textContent = String(profile.title == null ? "" : profile.title).slice(0, 120)
      || String(profile.id == null ? "" : profile.id).slice(0, 96);
    box.appendChild(title);
    const sub = document.createElement("div");
    sub.className = "pv-sub";
    sub.textContent = profile.kind === "org"
      ? "Organization · " + String(profile.id == null ? "" : profile.id).slice(0, 96)
      : "Citizen · " + String(profile.id == null ? "" : profile.id).slice(0, 96);
    box.appendChild(sub);
    head.appendChild(box);
    bodyEl.appendChild(head);
  }

  function reputationBlock(rep) {
    if (!rep || typeof rep !== "object") return;
    if (!rep.available) return;
    heading("Public reputation");
    const score = rep.score === null || rep.score === undefined ? "not available" : String(rep.score);
    paragraph(score + (rep.label ? " · " + String(rep.label).slice(0, 80) : ""), "pv-meta");
    tagRow(rep.conduct, false);
    // Issue #73: plain-text definitions for the recorded conduct tags
    // (the entry/view description won, else the local copy). Text nodes
    // only; tags without a definition simply do not appear.
    if (Array.isArray(rep.conductDefs)) {
      for (const d of rep.conductDefs) {
        if (!d || typeof d !== "object") continue;
        const desc = String(d.description == null ? "" : d.description).trim();
        if (!desc) continue;
        const label = String(d.label == null ? d.tag_id == null ? "" : d.tag_id : d.label).slice(0, 160);
        paragraph((label ? label + ": " : "") + desc.slice(0, 500), "pv-muted");
      }
    }
    tagRow(rep.playstyle, false);
  }

  function intelBlock(intel) {
    if (!intel || typeof intel !== "object") return;
    heading("Private intel");
    if (!intel.available) {
      paragraph(intel.message || "Private intel is not available.", "pv-muted");
      return;
    }
    if (intel.privateRep !== null && intel.privateRep !== undefined) {
      paragraph("Effective reputation " + String(intel.privateRep), "pv-meta");
    }
    if (intel.noteCount !== null && intel.noteCount !== undefined) {
      paragraph(String(intel.noteCount) + " note" + (intel.noteCount === 1 ? "" : "s"), "pv-meta");
    }
    tagRow(intel.tags, true);
  }

  function orgRow(org) {
    const li = document.createElement("li");
    if (org.avatar && typeof org.avatar === "string" && org.avatar.startsWith("data:image/")) {
      const img = document.createElement("img");
      img.className = "pv-org-avatar";
      img.alt = "";
      img.src = org.avatar;
      li.appendChild(img);
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pv-link";
    let label = String(org.name == null ? "" : org.name).slice(0, 120) || String(org.sid == null ? "" : org.sid);
    if (org.rank) label += " · " + String(org.rank).slice(0, 60);
    if (org.isMain) label += " (main)";
    if (org.repScore !== null && org.repScore !== undefined) label += " · Rep " + String(org.repScore);
    btn.textContent = label;
    if (typeof btn.addEventListener === "function") {
      btn.addEventListener("click", () => navigate("org", org.sid));
    }
    li.appendChild(btn);
    return li;
  }

  function memberRow(member) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pv-link";
    let label = String(member.handle == null ? "" : member.handle).slice(0, 96);
    if (member.displayName) label += " · " + String(member.displayName).slice(0, 96);
    if (member.rank) label += " · " + String(member.rank).slice(0, 60);
    btn.textContent = label;
    if (typeof btn.addEventListener === "function") {
      btn.addEventListener("click", () => navigate("citizen", member.handle));
    }
    li.appendChild(btn);
    return li;
  }

  function listSection(titleText, rows) {
    if (!rows || !rows.length) return;
    heading(titleText);
    const ul = document.createElement("ul");
    ul.className = "pv-list";
    for (const li of rows) ul.appendChild(li);
    bodyEl.appendChild(ul);
  }

  function renderCitizen(profile) {
    renderHead(profile);
    detailGrid(profile.details);
    paragraph(profile.bio, "pv-text");
    listSection("Organizations", (Array.isArray(profile.orgs) ? profile.orgs : []).map(orgRow));
    if (Array.isArray(profile.membershipHistory) && profile.membershipHistory.length) {
      heading("Membership history");
      const ul = document.createElement("ul");
      ul.className = "pv-list";
      for (const h of profile.membershipHistory) {
        const li = document.createElement("li");
        const parts = [String(h.sid || "").slice(0, 96)];
        if (h.event || h.status) parts.push(String(h.event || h.status).slice(0, 40));
        if (h.rank) parts.push(String(h.rank).slice(0, 60));
        if (h.when) parts.push(String(h.when).slice(0, 40));
        li.textContent = parts.join(" · ");
        ul.appendChild(li);
      }
      bodyEl.appendChild(ul);
    }
    if (Array.isArray(profile.renameHistory) && profile.renameHistory.length) {
      heading("Rename history");
      const ul = document.createElement("ul");
      ul.className = "pv-list";
      for (const r of profile.renameHistory) {
        const li = document.createElement("li");
        li.textContent = r.renamedAt ? String(r.handle).slice(0, 96) + " · " + String(r.renamedAt).slice(0, 40) : String(r.handle == null ? "" : r.handle).slice(0, 96);
        ul.appendChild(li);
      }
      bodyEl.appendChild(ul);
    }
    reputationBlock(profile.reputation);
    intelBlock(profile.intel);
  }

  function renderOrg(profile) {
    renderHead(profile);
    detailGrid(profile.details);
    if (profile.description) { heading("Description"); paragraph(profile.description, "pv-text"); }
    if (profile.charter) { heading("Charter"); paragraph(profile.charter, "pv-text"); }
    if (profile.manifesto) { heading("Manifesto"); paragraph(profile.manifesto, "pv-text"); }
    if (profile.history) { heading("History"); paragraph(profile.history, "pv-text"); }
    const members = Array.isArray(profile.members) ? profile.members : [];
    if (members.length) {
      heading("Members (" + String(profile.memberTotal == null ? members.length : profile.memberTotal) + ")");
      const ul = document.createElement("ul");
      ul.className = "pv-list";
      for (const m of members) ul.appendChild(memberRow(m));
      bodyEl.appendChild(ul);
    }
    if (Array.isArray(profile.membershipHistory) && profile.membershipHistory.length) {
      heading("Membership history");
      const ul = document.createElement("ul");
      ul.className = "pv-list";
      for (const h of profile.membershipHistory) {
        const li = document.createElement("li");
        const parts = [String(h.handle || h.sid || "").slice(0, 96)];
        if (h.event || h.status) parts.push(String(h.event || h.status).slice(0, 40));
        if (h.when) parts.push(String(h.when).slice(0, 40));
        li.textContent = parts.join(" · ");
        ul.appendChild(li);
      }
      bodyEl.appendChild(ul);
    }
    reputationBlock(profile.reputation);
    intelBlock(profile.intel);
  }

  function renderProfile(profile) {
    clearBody();
    if (!profile || typeof profile !== "object") {
      renderNotice("The profile was not understood.", "error");
      return;
    }
    if (profile.kind === "org") renderOrg(profile);
    else renderCitizen(profile);
  }

  function applyAnswer(entry, res) {
    const r = res && typeof res === "object" ? res : {};
    const state = String(r.state == null ? "" : r.state);
    if (state === "ready" && r.profile && typeof r.profile === "object") {
      renderProfile(r.profile);
    } else if (state === "looking") {
      renderLooking(r.message);
      const retry = Number(r.retryInMs);
      const wait = Number.isFinite(retry) && retry > 0 ? Math.min(retry, RECHECK_MAX_MS) : 4000;
      clearRecheck();
      recheckTimer = setTimeout(() => {
        recheckTimer = null;
        if (current && current.kind === entry.kind && current.id === entry.id) loadEntry(entry);
      }, wait);
    } else if (state === "not_found") {
      renderNotice(r.message || "No public data found for that entry.", "");
    } else {
      renderNotice(r.message || "The lookup service did not answer. Try again.", "error");
    }
    setNav();
  }

  function loadEntry(entry) {
    if (!entry || !entry.kind || !entry.id) return;
    clearRecheck();
    current = { kind: entry.kind, id: entry.id };
    const b = bridge();
    if (!b || typeof b.load !== "function") {
      renderNotice("The profile bridge is not available.", "error");
      setNav();
      return;
    }
    busy = true;
    renderLooking(LOOKING_TEXT);
    setNav();
    Promise.resolve(b.load(entry.kind, entry.id)).then((res) => {
      busy = false;
      // A navigation during the load wins: only the latest entry renders.
      if (!current || current.kind !== entry.kind || current.id !== entry.id) return;
      applyAnswer(entry, res);
    }, () => {
      busy = false;
      if (!current || current.kind !== entry.kind || current.id !== entry.id) return;
      renderNotice("The lookup could not be completed. Try again.", "error");
      setNav();
    });
  }

  // Open one profile (pushes the browsing history). The same entry twice
  // does not add a duplicate (the history handles it).
  function navigate(kind, id) {
    if (!history) return;
    const entry = history.push({ kind, id });
    if (!entry) return;
    loadEntry(entry);
  }

  function goBack() {
    if (!history || !history.canBack()) return;
    const entry = history.back();
    if (entry) loadEntry(entry);
  }

  function goForward() {
    if (!history || !history.canForward()) return;
    const entry = history.forward();
    if (entry) loadEntry(entry);
  }

  function doClose() {
    const b = bridge();
    if (b && typeof b.close === "function") {
      Promise.resolve(b.close()).catch(() => { /* never throw in the UI */ });
    }
  }

  // --- account state (renderer-safe; the intel gating lives in main) -------
  let accountSignedIn = false;
  function applyAccount(payload) {
    const a = payload && typeof payload === "object" ? payload : {};
    accountSignedIn = Boolean(a.signedIn);
  }

  if (backEl && typeof backEl.addEventListener === "function") backEl.addEventListener("click", goBack);
  if (forwardEl && typeof forwardEl.addEventListener === "function") forwardEl.addEventListener("click", goForward);
  if (closeEl && typeof closeEl.addEventListener === "function") closeEl.addEventListener("click", doClose);
  // Esc closes the viewer (same behavior as the lookup window).
  if (typeof window.addEventListener === "function") {
    window.addEventListener("keydown", (event) => {
      if (event && event.key === "Escape") doClose();
    });
    // Mouse back/forward buttons when the platform reports them.
    window.addEventListener("mouseup", (event) => {
      if (!event) return;
      if (event.button === 3) goBack();
      else if (event.button === 4) goForward();
    });
  }

  const b = bridge();
  if (b && typeof b.onShow === "function") {
    b.onShow((payload) => {
      const p = payload && typeof payload === "object" ? payload : {};
      const kind = pv && typeof pv.normalizeKind === "function" ? pv.normalizeKind(p.kind) : (p.kind === "org" ? "org" : "citizen");
      const id = pv && typeof pv.normalizeId === "function" ? pv.normalizeId(p.id) : String(p.id == null ? "" : p.id).trim();
      if (!kind || !id) return;
      navigate(kind, id);
    });
  }
  if (b && typeof b.onAccount === "function") b.onAccount(applyAccount);

  // Initial state: nothing shown yet.
  applyAccount({ method: "none", signedIn: false, handle: "" });
  renderNotice("Click a player or an organization in the overlay to open its SENTRY profile.", "");
  setNav();
})();