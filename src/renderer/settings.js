// SPDX-License-Identifier: GPL-3.0-only
/*
 * Control/settings window script for SENTRY-HUD.
 *
 * Manages:
 * - Top-level tabbed options navigation
 * - Overlay status, interact-mode toggle, and Wayland fallback notice
 * - Name reader enable/disable toggle and status/notice display
 * - Tabbed Observed Players readout following saved filter lists
 * - Account sign-in section (NAVCOM-ID and SENTRY-API key)
 * - GitHub Releases update checker
 */
"use strict";

(function () {
  let statusEl = null;
  let noticeEl = null;
  let readerToggleEl = null;
  let currentReaderEnabled = false;
  let activeObservedTabId = "all";
  let lastObservedPayload = null;
  let latestUpdateUrl = "";

  function initTabs() {
    if (typeof document.querySelectorAll !== "function") return;
    const buttons = Array.from(document.querySelectorAll(".tab-btn[data-tab]"));
    const panels = Array.from(document.querySelectorAll(".tab-panel[data-tab-panel]"));
    if (!buttons.length || !panels.length) return;

    function activate(tabId) {
      for (const b of buttons) {
        const active = b.getAttribute("data-tab") === tabId;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      }
      for (const p of panels) {
        p.hidden = p.getAttribute("data-tab-panel") !== tabId;
      }
    }

    for (const b of buttons) {
      b.addEventListener("click", () => {
        const id = b.getAttribute("data-tab");
        if (id) activate(id);
      });
    }
  }

  function applyModeDisplay(mode) {
    const isInteract = String(mode || "") === "interact";
    const badge = document.getElementById("header-mode-badge");
    const modeBtn = document.getElementById("mode-toggle");
    if (badge) {
      badge.textContent = isInteract ? "Interact mode" : "Play mode";
      if (badge.classList && typeof badge.classList.toggle === "function") {
        badge.classList.toggle("badge-interact", isInteract);
      }
    }
    if (modeBtn) {
      modeBtn.textContent = isInteract ? "Exit interact mode" : "Enter interact mode";
    }
  }

  function applyOverlayStatus(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    const statusLine = document.getElementById("overlay-status-text");
    const waylandNote = document.getElementById("wayland-note");
    const keepCheck = document.getElementById("overlay-keep-visible");
    const verBadge = document.getElementById("header-version-badge");
    if (verBadge && p.version) verBadge.textContent = "v" + String(p.version);
    if (waylandNote) {
      if (p.shortcutStatus && p.shortcutStatus.detail) {
        waylandNote.textContent = p.shortcutStatus.detail;
        waylandNote.hidden = !p.isWayland && p.shortcutStatus.active;
      } else {
        waylandNote.hidden = !p.isWayland;
      }
    }
    if (keepCheck) keepCheck.checked = Boolean(p.keepOverlayVisible);
    if (p.mode) applyModeDisplay(p.mode);
    if (statusLine) {
      let gameTxt = "Star Citizen not detected.";
      if (p.gameFound) {
        gameTxt = p.detectedVia === "proc-wayland"
          ? "Star Citizen detected (Wayland display attach)."
          : "Star Citizen window detected.";
      }
      const visTxt = p.overlayVisible ? "Overlay visible." : "Overlay hidden.";
      statusLine.textContent = gameTxt + " " + visTxt;
    }
  }

  function formatTime(ts) {
    if (!Number.isFinite(Number(ts)) || Number(ts) <= 0) return "";
    try {
      return new Date(Number(ts)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    } catch {
      return "";
    }
  }

  // --- v0.1.6 (issue #27): selectable Observed Players table columns ---
  const OBS_GROUP_ORDER = ["player", "reputation", "intel", "mainOrg", "affiliateOrgs", "orgs"];
  const OBS_GROUP_LABELS = {
    player: "Player",
    reputation: "Player reputation",
    intel: "Private intel (signed in)",
    mainOrg: "Main org",
    affiliateOrgs: "Affiliate orgs",
    orgs: "Any org",
  };
  const OBS_DEFAULT_COLUMNS = ["org", "rep", "tags"];
  let observedColumnsSig = "";

  function observedTableSettings(payload) {
    const t = payload && typeof payload.observedTable === "object" && payload.observedTable ? payload.observedTable : null;
    const lt = window.SentryHudListTable;
    if (lt && typeof lt.normalizeObservedTable === "function") return lt.normalizeObservedTable(t);
    return {
      columns: t && Array.isArray(t.columns) ? t.columns.slice() : OBS_DEFAULT_COLUMNS.slice(),
      playerAvatar: Boolean(t && t.playerAvatar === true),
      mainOrgAvatar: Boolean(t && t.mainOrgAvatar === true),
    };
  }

  function saveObservedColumns(change) {
    const bridge = window.sentryHudObserved;
    if (!bridge || typeof bridge.setColumns !== "function") return;
    Promise.resolve(bridge.setColumns(change)).then((payload) => {
      if (payload && typeof payload === "object") renderObservedPlayers(payload);
    }).catch(() => {});
  }

  function renderObservedColumnPicker(settings) {
    const body = document.getElementById("observed-columns-body");
    const lt = window.SentryHudListTable;
    if (!body || !lt || typeof lt.columnChoices !== "function") return;
    const sig = JSON.stringify(settings);
    if (sig === observedColumnsSig && body.childNodes && body.childNodes.length) return;
    observedColumnsSig = sig;
    body.textContent = "";
    const choices = lt.columnChoices();
    for (const group of OBS_GROUP_ORDER) {
      const inGroup = choices.filter((c) => c.group === group);
      if (!inGroup.length) continue;
      const head = document.createElement("div");
      head.className = "observed-columns-group";
      head.textContent = OBS_GROUP_LABELS[group] || group;
      body.appendChild(head);
      const ul = document.createElement("ul");
      ul.className = "observed-columns-list";
      for (const c of inGroup) {
        const li = document.createElement("li");
        li.className = "observed-column-item";
        li.setAttribute("data-key", c.key);
        const label = document.createElement("label");
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = lt.columnsInclude(settings.columns, c.key);
        cb.addEventListener("change", () => {
          saveObservedColumns({ columns: lt.toggleColumn(settings.columns, c.key, cb.checked) });
        });
        label.appendChild(cb);
        const t = document.createElement("span");
        t.textContent = " " + c.label;
        label.appendChild(t);
        li.appendChild(label);
        ul.appendChild(li);
      }
      body.appendChild(ul);
    }
    const avatar = (cls, text, prop) => {
      const label = document.createElement("label");
      label.className = "observed-column-avatar " + cls;
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = settings[prop] === true;
      cb.addEventListener("change", () => {
        const change = {};
        change[prop] = cb.checked;
        saveObservedColumns(change);
      });
      label.appendChild(cb);
      const t = document.createElement("span");
      t.textContent = " " + text;
      label.appendChild(t);
      body.appendChild(label);
    };
    avatar("observed-player-avatar", "Show the player avatar left of the name", "playerAvatar");
    avatar("observed-org-avatar", "Show the main org avatar left of the name", "mainOrgAvatar");
  }

  function observedAvatarCell(row, settings, lt) {
    const td = document.createElement("td");
    td.className = "observed-avatars";
    const avs = lt && typeof lt.avatarsFor === "function"
      ? lt.avatarsFor(row, { player: settings.playerAvatar === true, mainOrg: settings.mainOrgAvatar === true })
      : [];
    for (const a of avs) {
      const img = document.createElement("img");
      img.className = "observed-avatar observed-avatar-" + a.kind;
      img.alt = "";
      img.src = a.src;
      td.appendChild(img);
    }
    return td;
  }

  function renderObservedPlayers(payload) {
    lastObservedPayload = payload && typeof payload === "object" ? payload : { totalObserved: 0, tabs: [] };
    const tabsEl = document.getElementById("observed-tabs");
    const bodyEl = document.getElementById("observed-body");
    const noteEl = document.getElementById("observed-note");
    const badgeEl = document.getElementById("observed-count-badge");
    const tabs = Array.isArray(lastObservedPayload.tabs) ? lastObservedPayload.tabs : [];
    const total = Number(lastObservedPayload.totalObserved) || 0;
    const tableSettings = observedTableSettings(lastObservedPayload);
    renderObservedColumnPicker(tableSettings);

    if (badgeEl) badgeEl.textContent = String(total);
    if (!tabsEl || !bodyEl) return;

    if (!tabs.some((t) => t.id === activeObservedTabId)) {
      activeObservedTabId = tabs.length ? tabs[0].id : "all";
    }

    tabsEl.textContent = "";
    for (const tab of tabs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "subtab-btn" + (tab.id === activeObservedTabId ? " is-active" : "");
      btn.textContent = tab.name + " (" + String(tab.total || 0) + ")";
      btn.addEventListener("click", () => {
        activeObservedTabId = tab.id;
        renderObservedPlayers(lastObservedPayload);
      });
      tabsEl.appendChild(btn);
    }

    const activeTab = tabs.find((t) => t.id === activeObservedTabId) || tabs[0] || null;
    if (noteEl) {
      if (activeTab && activeTab.needsSignIn) {
        // v0.1.6 (issue #28 part 2): a list whose rules or grouping use a
        // signed-in-only field shows this short note while signed out.
        noteEl.textContent = "This list needs sign-in for private intel; sign in to see its players.";
        noteEl.hidden = false;
      } else if (activeTab && activeTab.repUnavailable) {
        noteEl.textContent = "Reputation data is not available yet for observed players; other filters still apply.";
        noteEl.hidden = false;
      } else {
        noteEl.textContent = "";
        noteEl.hidden = true;
      }
    }

    bodyEl.textContent = "";
    const groups = activeTab && Array.isArray(activeTab.groups) ? activeTab.groups : null;
    const hasGroups = Boolean(groups && groups.length);
    if (!activeTab || (!hasGroups && (!Array.isArray(activeTab.rows) || activeTab.rows.length === 0))) {
      const empty = document.createElement("div");
      empty.className = "observed-empty";
      empty.textContent = total === 0
        ? "No player names observed yet. Start Star Citizen with the name reader enabled to populate this readout."
        : "No observed players match this filter list yet.";
      bodyEl.appendChild(empty);
      return;
    }

    // v0.1.6 (issue #28 part 2): a tab carrying groups renders one table
    // per group under a group header (label + count, "No value" last);
    // an ungrouped tab keeps the single flat table unchanged.
    if (hasGroups) {
      for (const group of groups) {
        const head = document.createElement("div");
        head.className = "observed-group-head";
        const title = document.createElement("span");
        title.className = "observed-group-title";
        title.textContent = String(group && group.label != null ? group.label : "");
        head.appendChild(title);
        const count = document.createElement("span");
        count.className = "observed-group-count";
        count.textContent = String(group && Number.isFinite(Number(group.count)) ? Number(group.count) : 0);
        head.appendChild(count);
        bodyEl.appendChild(head);
        bodyEl.appendChild(makeObservedTable(Array.isArray(group && group.rows) ? group.rows : []));
      }
      return;
    }

    bodyEl.appendChild(makeObservedTable(activeTab.rows));
  }

  // One observed-players table for a row list (flat tab or one group).
  // v0.1.6 (issue #27): honors the shared observed-table settings (column
  // picker + avatar toggles) for every table; the settings are module-scope
  // state driven by lastObservedPayload, so each group table reads them here.
  function makeObservedTable(rows) {
    const tableSettings = observedTableSettings(lastObservedPayload);
    const lt = window.SentryHudListTable || null;
    const custom = JSON.stringify(tableSettings.columns) !== JSON.stringify(OBS_DEFAULT_COLUMNS);
    const cols = lt && typeof lt.columnsFor === "function" ? lt.columnsFor(tableSettings.columns) : [];
    const showAvatars = tableSettings.playerAvatar === true || tableSettings.mainOrgAvatar === true;
    const table = document.createElement("table");
    table.className = "observed-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    if (showAvatars) {
      const th = document.createElement("th");
      th.className = "observed-avatars";
      th.textContent = "";
      hr.appendChild(th);
    }
    const headers = custom ? ["Player"].concat(cols.map((c) => c.label)).concat(["Last Seen"]) : ["Player", "Org", "Rep", "Tags", "Last Seen"];
    for (const col of headers) {
      const th = document.createElement("th");
      th.textContent = col;
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (const row of rows) {
      const tr = document.createElement("tr");
      if (showAvatars) tr.appendChild(observedAvatarCell(row, tableSettings, lt));

      const tdHandle = document.createElement("td");
      tdHandle.textContent = row.handle || row.id || "";
      tr.appendChild(tdHandle);

      if (custom) {
        for (const c of cols) {
          const td = document.createElement("td");
          const text = lt.cellText({ ...row, name: row.handle }, c.id);
          td.textContent = text || (row.lookupState === "looking" ? "Looking up..." : "-");
          tr.appendChild(td);
        }
        const tdSeenC = document.createElement("td");
        tdSeenC.textContent = formatTime(row.lastSeenAt) || "-";
        tr.appendChild(tdSeenC);
        tbody.appendChild(tr);
        continue;
      }

      const tdOrg = document.createElement("td");
      tdOrg.textContent = row.org || (row.lookupState === "looking" ? "Looking up..." : "-");
      tr.appendChild(tdOrg);

      const tdRep = document.createElement("td");
      tdRep.textContent = row.rep !== null && row.rep !== undefined && Number.isFinite(Number(row.rep))
        ? String(row.rep)
        : "-";
      tr.appendChild(tdRep);

      const tdTags = document.createElement("td");
      const allTags = []
        .concat(Array.isArray(row.conduct) ? row.conduct : [])
        .concat(Array.isArray(row.playstyle) ? row.playstyle : []);
      if (allTags.length) {
        for (const t of allTags) {
          const span = document.createElement("span");
          span.className = "observed-tag";
          span.textContent = String(t);
          tdTags.appendChild(span);
        }
      } else {
        tdTags.textContent = "-";
      }
      tr.appendChild(tdTags);

      const tdSeen = document.createElement("td");
      tdSeen.textContent = formatTime(row.lastSeenAt) || "-";
      tr.appendChild(tdSeen);

      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    return table;
  }

  function wireObserved() {
    const bridge = window.sentryHudObserved;
    if (!bridge) return;
    if (typeof bridge.onUpdate === "function") {
      bridge.onUpdate((payload) => renderObservedPlayers(payload));
    }
    if (typeof bridge.get === "function") {
      Promise.resolve(bridge.get()).then(renderObservedPlayers).catch(() => {});
    }
    const refreshBtn = document.getElementById("observed-refresh");
    if (refreshBtn && typeof refreshBtn.addEventListener === "function") {
      refreshBtn.addEventListener("click", () => {
        if (typeof bridge.refresh === "function") {
          Promise.resolve(bridge.refresh()).then(renderObservedPlayers).catch(() => {});
        }
      });
    }
    const clearBtn = document.getElementById("observed-clear");
    if (clearBtn && typeof clearBtn.addEventListener === "function") {
      clearBtn.addEventListener("click", () => {
        if (typeof bridge.clear === "function") {
          Promise.resolve(bridge.clear()).then(renderObservedPlayers).catch(() => {});
        }
      });
    }
  }

  function wireUpdates() {
    const bridge = window.sentryHudUpdates;
    const checkBtn = document.getElementById("update-check-btn");
    const openBtn = document.getElementById("update-open-btn");
    const statusText = document.getElementById("update-status");
    if (!bridge || !checkBtn) return;

    checkBtn.addEventListener("click", () => {
      checkBtn.disabled = true;
      if (statusText) statusText.textContent = "Checking for updates...";
      Promise.resolve(bridge.check())
        .then((res) => {
          checkBtn.disabled = false;
          const r = res && typeof res === "object" ? res : {};
          if (statusText) statusText.textContent = r.message || "Update check finished.";
          latestUpdateUrl = r.updateAvailable && r.releaseUrl ? String(r.releaseUrl) : "";
          if (openBtn) openBtn.hidden = !latestUpdateUrl;
        })
        .catch(() => {
          checkBtn.disabled = false;
          if (statusText) statusText.textContent = "Could not check for updates.";
          latestUpdateUrl = "";
          if (openBtn) openBtn.hidden = true;
        });
    });

    if (openBtn) {
      openBtn.addEventListener("click", () => {
        if (latestUpdateUrl && typeof bridge.openRelease === "function") {
          Promise.resolve(bridge.openRelease(latestUpdateUrl)).catch(() => {});
        }
      });
    }
  }

  function wire() {
    statusEl = document.getElementById("reader-status");
    noticeEl = document.getElementById("reader-notice");
    readerToggleEl = document.getElementById("reader-toggle");
    const modeBtnEarly = document.getElementById("mode-toggle");
    if (!statusEl && !noticeEl && !modeBtnEarly) return false;

    initTabs();

    if (window.sentryHud) {
      if (typeof window.sentryHud.onReaderState === "function") {
        window.sentryHud.onReaderState(applyReaderState);
      }
      if (typeof window.sentryHud.getReaderState === "function") {
        Promise.resolve(window.sentryHud.getReaderState())
          .then(applyReaderState)
          .catch(() => { /* leave unknown until the main process answers */ });
      }
      if (readerToggleEl && typeof readerToggleEl.addEventListener === "function" && typeof window.sentryHud.setReaderEnabled === "function") {
        readerToggleEl.addEventListener("click", () => {
          Promise.resolve(window.sentryHud.setReaderEnabled(!currentReaderEnabled))
            .then(applyReaderState)
            .catch(() => {});
        });
      }
      if (typeof window.sentryHud.onMode === "function") {
        window.sentryHud.onMode(applyModeDisplay);
      }
      if (typeof window.sentryHud.onOverlayStatus === "function") {
        window.sentryHud.onOverlayStatus(applyOverlayStatus);
      }
      if (typeof window.sentryHud.getOverlayStatus === "function") {
        Promise.resolve(window.sentryHud.getOverlayStatus())
          .then(applyOverlayStatus)
          .catch(() => {});
      }
      const modeBtn = document.getElementById("mode-toggle");
      if (modeBtn && typeof modeBtn.addEventListener === "function" && typeof window.sentryHud.setMode === "function") {
        modeBtn.addEventListener("click", () => {
          Promise.resolve(window.sentryHud.setMode("toggle"))
            .then((res) => { if (res && res.mode) applyModeDisplay(res.mode); })
            .catch(() => { /* the main process owns the mode */ });
        });
      }
      const keepCheck = document.getElementById("overlay-keep-visible");
      if (keepCheck && typeof keepCheck.addEventListener === "function" && typeof window.sentryHud.setKeepOverlayVisible === "function") {
        keepCheck.addEventListener("change", () => {
          Promise.resolve(window.sentryHud.setKeepOverlayVisible(Boolean(keepCheck.checked)))
            .then(applyOverlayStatus)
            .catch(() => {});
        });
      }
    }

    wireObserved();
    wireUpdates();
    wireAccount();
    initOverlayLayoutEditor();
    return true;
  }

  // Issue #43: the Overlay Layout editor (compositor-style live demo).
  // The editor module is loaded before settings.js; when the bridge or the
  // module is missing (older preload) the tab simply stays inert.
  let overlayLayoutEditor = null;
  function initOverlayLayoutEditor() {
    if (overlayLayoutEditor) return;
    const editor = window.SentryHudOverlayEditor;
    const bridge = window.sentryHudOverlayLayout;
    if (!editor || typeof editor.createEditor !== "function" || !bridge) return;
    const canvas = document.getElementById("ole-canvas");
    const stage = document.getElementById("ole-stage");
    if (!canvas || !stage) return;
    overlayLayoutEditor = editor.createEditor({
      document: document,
      bridge: bridge,
      canvas: canvas,
      stage: stage,
      status: document.getElementById("ole-status"),
      error: document.getElementById("ole-error"),
      snap: document.getElementById("ole-snap"),
      reset: document.getElementById("ole-reset"),
    });
    overlayLayoutEditor.bind();
    overlayLayoutEditor.refresh();
    // The demo follows the panel width (the canvas keeps the 16:9 aspect
    // ratio); re-measure on resize so the placed boxes stay inside.
    if (typeof window.addEventListener === "function") {
      window.addEventListener("resize", () => {
        if (!overlayLayoutEditor) return;
        const panel = canvas.parentElement;
        const w = panel && typeof panel.clientWidth === "number" ? panel.clientWidth : 0;
        const h = panel && typeof panel.clientHeight === "number" ? panel.clientHeight : 0;
        if (w > 0) overlayLayoutEditor.resize(w, h > 0 ? h : Math.round(w / 1.7778));
      });
    }
  }

  let accountWired = false;
  function tryWireAccount() {
    if (accountWired) return;
    if (wireAccount()) accountWired = true;
  }

  if (!wire()) {
    if (typeof document.addEventListener === "function") {
      document.addEventListener("DOMContentLoaded", () => { wire(); tryWireAccount(); }, { once: true });
    }
  } else {
    accountWired = Boolean(document.getElementById("account-status") && window.sentryHudAccount && window.SentryHudAuth);
    if (!accountWired && typeof document.addEventListener === "function") {
      document.addEventListener("DOMContentLoaded", tryWireAccount, { once: true });
    }
  }

  function wireAccount() {
    const statusText = document.getElementById("account-status");
    const bridge = window.sentryHudAccount;
    const auth = window.SentryHudAuth;
    if (!statusText || !bridge || !auth) return false;
    const navcomBtn = document.getElementById("account-navcom");
    const signOutBtn = document.getElementById("account-signout");
    const cancelBtn = document.getElementById("account-cancel");
    const apiKeyInput = document.getElementById("account-api-key");
    const apiKeyBtn = document.getElementById("account-api-key-go");
    const deviceRow = document.getElementById("account-device");
    const deviceCode = document.getElementById("account-device-code");
    const deviceUrlRow = document.getElementById("account-device-url");
    const deviceUrlText = document.getElementById("account-device-url-text");
    const copyCodeBtn = document.getElementById("account-copy-code");
    const openBrowserBtn = document.getElementById("account-open-browser");
    const errEl = document.getElementById("account-error");

    let busy = false;

    function showError(message) {
      if (!errEl) return;
      const text = String(message || "");
      errEl.textContent = text;
      errEl.hidden = text === "";
    }

    function setBusy(on) {
      busy = Boolean(on);
      if (navcomBtn) navcomBtn.disabled = busy;
      if (apiKeyBtn) apiKeyBtn.disabled = busy;
      if (apiKeyInput) apiKeyInput.disabled = busy;
      if (cancelBtn) cancelBtn.hidden = !busy;
    }

    function applyAccount(payload) {
      const a = auth.normalizeAccount(payload);
      statusText.textContent = auth.statusText(a);
      const vis = auth.methodVisibility(a);
      if (navcomBtn) navcomBtn.hidden = !vis.navcom;
      if (apiKeyBtn) apiKeyBtn.hidden = !vis.apiKey;
      if (apiKeyInput) apiKeyInput.hidden = !vis.apiKey;
      if (signOutBtn) signOutBtn.hidden = !vis.signOut;
    }

    function applyDeviceSignIn(payload) {
      const p = payload && typeof payload === "object" ? payload : {};
      const code = typeof p.userCode === "string" ? p.userCode : "";
      const url = typeof p.verificationDisplay === "string" ? p.verificationDisplay : "";
      if (busy && code && url) {
        if (deviceCode) deviceCode.textContent = code;
        if (deviceUrlText) deviceUrlText.textContent = url;
        if (deviceRow) deviceRow.hidden = false;
        if (deviceUrlRow) deviceUrlRow.hidden = false;
      } else {
        if (deviceCode) deviceCode.textContent = "";
        if (deviceUrlText) deviceUrlText.textContent = "";
        if (deviceRow) deviceRow.hidden = true;
        if (deviceUrlRow) deviceUrlRow.hidden = true;
      }
      // HUD-41: progress/note lines (requesting code, busy server,
      // browser-launch failure) show in the status line while the flow
      // runs; the account repaint resets it when the flow ends.
      if (busy && typeof p.status === "string" && p.status && statusText) {
        statusText.textContent = p.status;
      }
    }

    function finishSignIn(result) {
      setBusy(false);
      applyDeviceSignIn(null);
      showError(result && result.error ? result.error : "");
      applyAccount(result && result.account ? result.account : { signedIn: false });
    }

    if (typeof bridge.onAccount === "function") {
      bridge.onAccount((payload) => { applyAccount(payload); });
    }
    if (typeof bridge.onDeviceSignIn === "function") {
      bridge.onDeviceSignIn((payload) => { applyDeviceSignIn(payload); });
    }
    Promise.resolve(bridge.status()).then(applyAccount).catch(() => { applyAccount({ signedIn: false }); });

    if (navcomBtn && typeof navcomBtn.addEventListener === "function") {
      navcomBtn.addEventListener("click", () => {
        if (busy) return;
        setBusy(true);
        showError("");
        applyAccount({ signedIn: false, method: "none" });
        // HUD-41: immediate feedback the moment the click lands; the
        // retries for a busy/unreachable server then update this line.
        if (statusText) statusText.textContent = "Requesting sign-in code…";
        Promise.resolve(bridge.signInNavcom())
          .then(finishSignIn)
          .catch(() => finishSignIn({ error: "Sign-in could not start. Try again.", account: { signedIn: false } }));
      });
    }

    if (apiKeyBtn && typeof apiKeyBtn.addEventListener === "function") {
      apiKeyBtn.addEventListener("click", () => {
        if (busy) return;
        const key = apiKeyInput && typeof apiKeyInput.value === "string" ? apiKeyInput.value.trim() : "";
        if (!auth.validApiKey(key)) {
          showError("Enter a valid SENTRY-API key.");
          return;
        }
        showError("");
        setBusy(true);
        applyAccount({ signedIn: false, method: "none" });
        Promise.resolve(bridge.signInApiKey(key))
          .then((result) => {
            if (apiKeyInput) apiKeyInput.value = "";
            finishSignIn(result);
          })
          .catch(() => {
            if (apiKeyInput) apiKeyInput.value = "";
            finishSignIn({ error: "Key check could not run. Try again.", account: { signedIn: false } });
          });
      });
    }

    if (signOutBtn && typeof signOutBtn.addEventListener === "function") {
      signOutBtn.addEventListener("click", () => {
        if (busy) return;
        Promise.resolve(bridge.signOut())
          .then((result) => { showError(""); applyAccount(result && result.account ? result.account : { signedIn: false }); })
          .catch(() => applyAccount({ signedIn: false }));
      });
    }

    if (cancelBtn && typeof cancelBtn.addEventListener === "function") {
      cancelBtn.addEventListener("click", () => {
        Promise.resolve(bridge.cancelSignIn()).catch(() => {});
      });
    }

    // HUD-41: Copy code puts the user code on the clipboard (only display
    // values ever touch the renderer; the credential never does).
    function copyDeviceCode() {
      const code = deviceCode && typeof deviceCode.textContent === "string" ? deviceCode.textContent.trim() : "";
      if (!code) return Promise.resolve(false);
      if (bridge && typeof bridge.copyText === "function") {
        return Promise.resolve(bridge.copyText(code)).then((r) => Boolean(r && r.ok));
      }
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        return Promise.resolve(navigator.clipboard.writeText(code)).then(() => true).catch(() => false);
      }
      return Promise.resolve(false);
    }

    if (copyCodeBtn && typeof copyCodeBtn.addEventListener === "function") {
      copyCodeBtn.addEventListener("click", () => {
        Promise.resolve(copyDeviceCode())
          .then((ok) => {
            if (copyCodeBtn) copyCodeBtn.textContent = ok ? "Copied" : "Copy failed";
            setTimeout(() => { if (copyCodeBtn) copyCodeBtn.textContent = "Copy code"; }, 1500);
          })
          .catch(() => { if (copyCodeBtn) copyCodeBtn.textContent = "Copy failed"; });
      });
    }

    // HUD-41: Open browser re-launches the verification address through
    // the main process (sanitized AppImage launch on Linux).
    if (openBrowserBtn && typeof openBrowserBtn.addEventListener === "function") {
      openBrowserBtn.addEventListener("click", () => {
        Promise.resolve(bridge.openVerification())
          .then((result) => {
            if (result && result.ok) {
              if (statusText) statusText.textContent = "Opening the sign-in page in your browser…";
              showError("");
            } else {
              showError((result && result.error) ? result.error : "The browser did not open. Copy the code and enter it at the Verify at address.");
            }
          })
          .catch(() => showError("The browser did not open. Copy the code and enter it at the Verify at address."));
      });
    }

    return true;
  }

  const STATE_TEXT = {
    idle: "Reader off.",
    waiting: "Waiting for the Star Citizen window (reading paused).",
    capturing: "Reading player names from the Star Citizen window.",
    "fullscreen-blocked": "Star Citizen is in exclusive fullscreen.",
    error: "Reader error; reading paused.",
  };

  function applyReaderState(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    const state = String(p.state || "");
    const notice = typeof p.notice === "string" ? p.notice : "";
    if (typeof p.readerEnabled === "boolean") {
      currentReaderEnabled = p.readerEnabled;
    } else if (state) {
      currentReaderEnabled = state !== "idle";
    }
    if (readerToggleEl) {
      readerToggleEl.textContent = currentReaderEnabled ? "Turn name reader off" : "Turn name reader on";
    }
    if (statusEl) {
      statusEl.textContent = STATE_TEXT[state] || "Reader state unknown.";
    }
    const retryBtn = document.getElementById("reader-retry");
    if (retryBtn) retryBtn.hidden = !Boolean(p.canRetryCapture);
    if (noticeEl) {
      const show = notice !== "" && (state === "fullscreen-blocked" || state === "waiting" || state === "error");
      noticeEl.textContent = show ? notice : "";
      noticeEl.hidden = !show;
    }
  }
})();
