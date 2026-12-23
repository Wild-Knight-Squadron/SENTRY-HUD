// SPDX-License-Identifier: GPL-3.0-only
/*
 * In-game overlay host page script (HUD-2 scaffold, ticket 1413; HUD-3
 * contacts widgets, ticket 1414; HUD-4 interact mode, ticket 1415).
 *
 * Loads the drop-in overlay module (packages/sentry-overlay-ui) and draws
 * the name tags the main process pushes over the hud:tags IPC channel.
 * The tags carry { id, display, x, y } (0..1 fractions of the game window)
 * plus HUD-3 lookup state:
 *   state: "ready" | "looking" | "not_found" | "error"
 *   lines: [{ text, tone }] info lines built from the public citizen record
 * The module never calls reader or lookup code; the data contract is
 * documented in the package README.
 *
 * HUD-3 placement/field settings arrive over hud:widget-settings (one
 * broadcast from the main process, same shape every time) and are applied
 * to the render call: { enabled, fields, layout, anchor, gapPx }.
 *
 * HUD-4: the mode arrives over hud:mode ("play" | "interact"). The main
 * process owns the mode (hotkey / Esc / Done all go through it); this
 * script only shows/hides the interact-mode chrome (grid, "Interact mode"
 * badge, Done button), passes the mode into every render (interact mode
 * draws the sample contacts widgets with made-up names) and asks the main
 * process to leave interact mode on Esc or Done. The renderer never flips
 * the window's click-through state itself.
 */
"use strict";

(function () {
  const stage = document.getElementById("hud-stage");
  if (!stage) return;
  const ui = window.SentryOverlayUi && typeof window.SentryOverlayUi.create === "function"
    ? window.SentryOverlayUi.create()
    : null;
  if (!ui) return;

  let tags = [];
  // HUD-3 placement options; defaults match the settings model.
  let widgetCfg = { enabled: true, layout: "stacked", anchor: "right", gapPx: 4 };
  // HUD-4: the mode the main process last sent ("play" | "interact").
  let mode = "play";

  const grid = document.getElementById("hud-grid");
  const badge = document.getElementById("hud-mode-badge");
  const done = document.getElementById("hud-done");
  // HUD-5: the account status chip (interact mode only, read-only).
  const accountEl = document.getElementById("hud-account");
  // HUD-6: the "Add reputation report" action (interact mode only).
  const repOpenEl = document.getElementById("hud-rep-open");
  // HUD-7 (ticket 1418): the "Look up citizen / org" action (interact mode
  // only). It opens the lookup window (a step-4 auxiliary window, invisible
  // outside interact mode) through the main process.
  const lookupOpenEl = document.getElementById("hud-lookup-open");
  // HUD-8 (ticket 1419): the filtered contact lists panel. The lists are
  // arranged in interact mode; in play mode the list widgets stay visible
  // and click-through (the main process owns the window state).
  const listsPanelEl = document.getElementById("hud-lists");
  // The last contact-lists payload from the main process (one entry per
  // shown list: { id, name, selected, repUnavailable, fields, rows, total }).
  let contactListsPayloadData = null;

  function hostSize() {
    return { width: window.innerWidth || 1, height: window.innerHeight || 1 };
  }

  // HUD-8: draw the filtered contact lists into the panel (interact mode
  // only). Each shown list becomes one widget: the list name as the header
  // and one row per matching player (handle + the picked fields). A list
  // whose reputation filters cannot be answered yet shows the explicit
  // "Reputation not available yet" state instead of rows; the other
  // filters keep working. No inline style attributes anywhere (the CSP
  // refuses them); placement is the CSS class default.
  function renderContactLists() {
    if (!listsPanelEl) return;
    listsPanelEl.textContent = "";
    const data = contactListsPayloadData;
    const lists = data && Array.isArray(data.lists) ? data.lists : [];
    for (const v of lists) {
      if (!v || typeof v !== "object") continue;
      const card = document.createElement("section");
      card.className = "overlay-lists-card";
      card.dataset.list = String(v.id == null ? "" : v.id);
      if (v.selected) card.setAttribute("data-selected", "1");
      const head = document.createElement("h3");
      head.className = "overlay-lists-name";
      head.textContent = String(v.name == null ? v.id : v.name);
      card.appendChild(head);
      if (v.repUnavailable) {
        const note = document.createElement("p");
        note.className = "overlay-lists-note";
        note.textContent = "Reputation not available yet";
        card.appendChild(note);
      }
      const ul = document.createElement("ul");
      ul.className = "overlay-lists-rows";
      const fields = Array.isArray(v.fields) ? v.fields : [];
      const rows = Array.isArray(v.rows) ? v.rows : [];
      for (const r of rows) {
        if (!r || typeof r !== "object") continue;
        const li = document.createElement("li");
        li.className = "overlay-lists-row";
        const nameEl = document.createElement("span");
        nameEl.className = "overlay-lists-handle";
        nameEl.textContent = String(r.name == null ? "" : r.name);
        li.appendChild(nameEl);
        const detail = [];
        if (fields.indexOf("mainOrg") !== -1 && r.org) detail.push(String(r.org));
        if (fields.indexOf("reputation") !== -1 && r.rep !== null && r.rep !== undefined) {
          detail.push("Rep " + String(r.rep));
        }
        if (detail.length) {
          const meta = document.createElement("span");
          meta.className = "overlay-lists-meta";
          meta.textContent = detail.join(" · ");
          li.appendChild(meta);
        }
        ul.appendChild(li);
      }
      if (!rows.length && !v.repUnavailable) {
        const li = document.createElement("li");
        li.className = "overlay-lists-empty";
        li.textContent = "No matching players yet.";
        ul.appendChild(li);
      }
      card.appendChild(ul);
      const count = document.createElement("p");
      count.className = "overlay-lists-count";
      const total = Number(v.total);
      count.textContent = Number.isFinite(total) ? String(total) + " player" + (total === 1 ? "" : "s") : "";
      card.appendChild(count);
      listsPanelEl.appendChild(card);
    }
  }

  // HUD-8: the main process pushes one payload per change (and on window
  // load). Junk falls back to the empty state; the render never throws.
  function applyContactLists(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    contactListsPayloadData = p;
    renderContactLists();
  }

  function repaint() {
    ui.render(stage, { mode: mode, tags: tags }, hostSize(), widgetCfg);
  }

  // HUD-4: show the interact-mode visuals only in interact mode (grid,
  // "Interact mode" badge, Done button). body data-mode drives the CSS
  // (raised opacity of the contacts widgets in interact mode).
  function applyChrome(nextMode) {
    const interact = nextMode === "interact";
    if (document.body && typeof document.body.setAttribute === "function") {
      document.body.setAttribute("data-mode", interact ? "interact" : "play");
    }
    if (grid) grid.hidden = !interact;
    if (badge) badge.hidden = !interact;
    if (done) done.hidden = !interact;
    if (accountEl) accountEl.hidden = !interact || !accountSignedIn;
    // HUD-6: the report action needs interact mode AND a confirmed contact
    // tag to report on (the last ready tag).
    if (repOpenEl) repOpenEl.hidden = !interact || !lastReportTarget;
    // HUD-7: the lookup action needs interact mode only (a search or a
    // direct handle/SID lookup needs no confirmed tag).
    if (lookupOpenEl) lookupOpenEl.hidden = !interact;
    // HUD-8: the filtered contact lists stay visible in BOTH modes: they
    // are arranged (brighter, full opacity) in interact mode and stay
    // visible but dimmed and click-through in play mode (the main process
    // owns the window's click-through state). The panel is never hidden by
    // the mode; only its look changes (see overlay.css body[data-mode]).
    if (listsPanelEl) listsPanelEl.hidden = false;
  }

  // HUD-4: leave interact mode through the main process (the single entry
  // point; the window's click-through state is the main process's job).
  function exitInteract() {
    if (mode !== "interact") return;
    if (window.sentryHud && typeof window.sentryHud.exitInteract === "function") {
      window.sentryHud.exitInteract().catch(() => { /* never throw in the UI */ });
    }
  }

  // HUD-6: the contact the report action targets: the last tag whose
  // lookup resolved (a confirmed citizen handle). Junk payloads never set
  // it; a missing handle keeps the action hidden.
  let lastReportTarget = null;

  function updateReportTarget() {
    let target = null;
    for (let i = tags.length - 1; i >= 0; i -= 1) {
      const t = tags[i];
      if (t && t.state === "ready" && t.display) {
        target = { type: "citizen", id: t.display, display: t.display };
        break;
      }
    }
    const changed = JSON.stringify(target) !== JSON.stringify(lastReportTarget);
    lastReportTarget = target;
    if (changed) applyChrome(mode);
  }

  // HUD-6: open the reputation report window through the main process (the
  // window is a step-4 auxiliary window: invisible outside interact mode).
  function openReport() {
    if (!lastReportTarget) return;
    if (window.sentryHud && typeof window.sentryHud.openReport === "function") {
      window.sentryHud.openReport(lastReportTarget).catch(() => { /* never throw in the UI */ });
    }
  }

  // HUD-7: open the citizen/org lookup window through the main process (the
  // window is a step-4 auxiliary window: invisible outside interact mode).
  function openLookup() {
    if (mode !== "interact") return;
    if (window.sentryHud && typeof window.sentryHud.openLookup === "function") {
      window.sentryHud.openLookup().catch(() => { /* never throw in the UI */ });
    }
  }

  // HUD-2: the main process sends confirmed names { tags: [...] }; junk is
  // dropped here (never trust a foreign payload shape). HUD-3 keeps the
  // lookup state and info lines so the tag can show "Looking up..." or the
  // picked public fields.
  function applyTagsPayload(payload) {
    const list = payload && Array.isArray(payload.tags) ? payload.tags : [];
    tags = list
      .filter((t) => t && typeof t === "object")
      .filter((t) => typeof t.display === "string" && t.display.length > 0)
      .filter((t) => Number.isFinite(Number(t.x)) && t.x !== "" && Number.isFinite(Number(t.y)) && t.y !== "")
      .map((t) => {
        const state = ["ready", "looking", "not_found", "error"].indexOf(t.state) !== -1 ? t.state : "ready";
        const lines = (Array.isArray(t.lines) ? t.lines : [])
          .filter((l) => l && typeof l === "object" && String(l.text || "").trim())
          .slice(0, 6)
          .map((l) => ({ text: String(l.text).trim().slice(0, 80), tone: String(l.tone || "neutral") }));
        return {
          id: String(t.id == null ? t.display : t.id),
          display: t.display,
          x: Number(t.x),
          y: Number(t.y),
          state,
          lines,
        };
      });
    updateReportTarget();
    repaint();
  }

  // HUD-3: placement + field settings from the main process. Junk in the
  // payload falls back to the defaults; the render never throws.
  function applyWidgetSettings(payload) {
    const s = payload && typeof payload === "object" ? payload : {};
    widgetCfg = {
      enabled: s.enabled !== false,
      layout: s.layout === "inline" ? "inline" : "stacked",
      anchor: typeof s.anchor === "string" ? s.anchor : "right",
      gapPx: Number.isFinite(Number(s.gapPx)) ? Number(s.gapPx) : 4,
    };
    repaint();
  }

  // HUD-4: the mode from the main process. Junk falls back to play mode
  // (the safe default: click-through, contacts widgets only).
  function applyMode(payload) {
    mode = payload === "interact" ? "interact" : "play";
    applyChrome(mode);
    repaint();
  }

  // HUD-5: the account state from the main process. The chip is shown in
  // interact mode only and carries the safe status text (never a token or
  // key). Junk falls back to the signed-out text.
  let accountSignedIn = false;
  function applyAccount(payload) {
    const auth = window.SentryHudAuth && typeof window.SentryHudAuth.normalizeAccount === "function"
      ? window.SentryHudAuth
      : null;
    const a = auth ? auth.normalizeAccount(payload) : { signedIn: false, method: "none", handle: "" };
    accountSignedIn = Boolean(a.signedIn);
    if (accountEl) {
      accountEl.textContent = auth ? auth.statusText(a) : "";
    }
    applyChrome(mode);
  }

  if (window.sentryHud && typeof window.sentryHud.onTags === "function") {
    window.sentryHud.onTags(applyTagsPayload);
  }
  if (window.sentryHud && typeof window.sentryHud.onWidgetSettings === "function") {
    window.sentryHud.onWidgetSettings(applyWidgetSettings);
  }
  if (window.sentryHud && typeof window.sentryHud.onMode === "function") {
    window.sentryHud.onMode(applyMode);
  }
  if (window.sentryHud && typeof window.sentryHud.onAccount === "function") {
    window.sentryHud.onAccount(applyAccount);
  }
  // HUD-8: the filtered contact lists payload from the main process.
  if (window.sentryHud && typeof window.sentryHud.onContactLists === "function") {
    window.sentryHud.onContactLists(applyContactLists);
  }

  // HUD-4: Done button and Esc leave interact mode (main-process entry).
  if (done && typeof done.addEventListener === "function") {
    done.addEventListener("click", exitInteract);
  }
  // HUD-6: the "Add reputation report" action opens the report window.
  if (repOpenEl && typeof repOpenEl.addEventListener === "function") {
    repOpenEl.addEventListener("click", openReport);
  }
  // HUD-7: the "Look up citizen / org" action opens the lookup window.
  if (lookupOpenEl && typeof lookupOpenEl.addEventListener === "function") {
    lookupOpenEl.addEventListener("click", openLookup);
  }
  if (typeof window.addEventListener === "function") {
    window.addEventListener("keydown", (event) => {
      if (event && event.key === "Escape") exitInteract();
    });
  }

  // Initial paint: empty payload so the layer exists.
  applyChrome(mode);
  repaint();
})();