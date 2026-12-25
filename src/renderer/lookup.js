// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: citizen/org lookup window script (HUD-7, ticket 1418).
 *
 * The lookup form: enter a citizen handle or an org SID and press "Look
 * up" (a direct citizen/org answer), or type a name and press "Search"
 * (public search results). The main process does every request and pushes
 * the shaped answer over hud:lookup-result; this script only displays it
 * through the narrow sentryHudLookup bridge. From a citizen answer the
 * window offers "Add to contacts" (a local save through the main process)
 * and, for signed-in players, "Add reputation report" (the step-6 report
 * window). Junk payloads never throw; the window always stays usable.
 */
"use strict";

(function () {
  const queryEl = document.getElementById("lk-query");
  const lookUpBtn = document.getElementById("lk-look-up");
  const searchBtn = document.getElementById("lk-search");
  const statusEl = document.getElementById("lk-status");
  const resultsSectionEl = document.getElementById("lk-results-section");
  const resultsEl = document.getElementById("lk-results");
  const answerSectionEl = document.getElementById("lk-answer-section");
  const answerTitleEl = document.getElementById("lk-answer-title");
  const rowsEl = document.getElementById("lk-rows");
  const addContactBtn = document.getElementById("lk-add-contact");
  const contactHelpEl = document.getElementById("lk-contact-help");
  const reportBtn = document.getElementById("lk-report");
  const messageEl = document.getElementById("lk-message");
  const closeBtn = document.getElementById("lk-close");
  if (!queryEl || !lookUpBtn || !searchBtn || !closeBtn) return;

  const model = window.SentryLookupModel && typeof window.SentryLookupModel.resultRows === "function"
    ? window.SentryLookupModel
    : null;

  let busy = false;
  // The last resolved answer: { kind: "citizen"|"org", target: {type,id,display} }
  // or null. Only a ready answer enables the actions.
  let answer = null;

  function setNotice(el, text, kind) {
    if (!el) return;
    if (!text) {
      el.hidden = true;
      el.textContent = "";
      el.className = "notice";
      return;
    }
    el.hidden = false;
    el.textContent = text;
    el.className = "notice" + (kind ? " " + kind : "");
  }

  function setBusy(next) {
    busy = Boolean(next);
    lookUpBtn.disabled = busy;
    searchBtn.disabled = busy;
  }

  function clearAnswer() {
    answer = null;
    if (answerSectionEl) answerSectionEl.hidden = true;
    if (rowsEl) rowsEl.textContent = "";
    if (reportBtn) reportBtn.hidden = true;
    if (addContactBtn) addContactBtn.disabled = false;
    if (contactHelpEl) contactHelpEl.textContent = "";
  }

  function clearResults() {
    if (resultsSectionEl) resultsSectionEl.hidden = true;
    if (resultsEl) resultsEl.textContent = "";
  }

  function readQuery() {
    return String(queryEl.value == null ? "" : queryEl.value).trim();
  }

  // Build one answer row list (label/value pairs) from the pushed payload.
  // The payload carries the rows the main process shaped through the
  // lookup model; junk rows are dropped here.
  function showAnswer(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    const rows = (Array.isArray(p.rows) ? p.rows : [])
      .filter((r) => r && typeof r === "object")
      .map((r) => ({ label: String(r.label == null ? "" : r.label).slice(0, 24), value: String(r.value == null ? "" : r.value).slice(0, 200) }))
      .filter((r) => r.label && r.value);
    if (!rows.length) {
      clearAnswer();
      setNotice(messageEl, p.message || "No public data found for that entry.", "");
      return;
    }
    const target = p.target && p.target.type && p.target.id
      ? { type: p.target.type === "org" ? "org" : "citizen", id: String(p.target.id).slice(0, 96) }
      : null;
    answer = target;
    setNotice(messageEl, "", "");
    if (answerTitleEl) {
      answerTitleEl.textContent = p.kind === "org" ? "Organization" : "Citizen";
    }
    if (rowsEl && typeof rowsEl.replaceChildren === "function") {
      rowsEl.replaceChildren();
      for (const r of rows) {
        const row = document.createElement("div");
        row.className = "row-item";
        const label = document.createElement("span");
        label.className = "row-label";
        label.textContent = r.label;
        const value = document.createElement("span");
        value.className = "row-value";
        value.textContent = r.value;
        row.appendChild(label);
        row.appendChild(value);
        rowsEl.appendChild(row);
      }
    }
    if (answerSectionEl) answerSectionEl.hidden = false;
    // The report action is signed-in only (step 6: NAVCOM-ID session).
    if (reportBtn) reportBtn.hidden = !(accountSignedIn && answer);
    if (addContactBtn) addContactBtn.disabled = false;
    if (contactHelpEl) {
      contactHelpEl.textContent = answer && answer.type === "org"
        ? "Saves this org locally on this computer (no server write). Saved org contacts stay in your local contacts book and are not player rows in filtered contact lists."
        : "Saves this player locally on this computer (no server write). Saved citizen contacts are the players your filtered contact lists are built from.";
    }
  }

  // Build the search results list. Each item becomes one clickable card.
  function showResults(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    const items = (Array.isArray(p.results) ? p.results : [])
      .filter((r) => r && typeof r === "object")
      .map((r) => (model ? model.resultRows(r) : null))
      .filter((r) => r && r.target && r.target.id);
    if (!items.length) {
      clearResults();
      setNotice(statusEl, p.message || "No public results for that search.", "");
      return;
    }
    setNotice(statusEl, "", "");
    if (resultsEl && typeof resultsEl.replaceChildren === "function") {
      resultsEl.replaceChildren();
      for (const item of items) {
        const card = document.createElement("div");
        card.className = "result-item";
        const label = document.createElement("span");
        label.className = "result-label";
        label.textContent = item.label;
        const name = document.createElement("span");
        name.className = "result-name";
        name.textContent = item.name;
        card.appendChild(label);
        card.appendChild(name);
        if (item.sub) {
          const sub = document.createElement("span");
          sub.className = "result-sub";
          sub.textContent = item.sub;
          card.appendChild(sub);
        }
        if (typeof card.addEventListener === "function") {
          card.addEventListener("click", () => resolveTarget(item.target));
        }
        resultsEl.appendChild(card);
      }
    }
    if (resultsSectionEl) resultsSectionEl.hidden = false;
  }

  // --- bridge actions --------------------------------------------------------
  function bridge() {
    const b = window.sentryHudLookup;
    return b && typeof b === "object" ? b : null;
  }

  function doLookUp() {
    const b = bridge();
    const query = readQuery();
    if (!b || typeof b.resolve !== "function") {
      setNotice(messageEl, "The lookup bridge is not available.", "error");
      return;
    }
    if (!query) {
      setNotice(messageEl, "Enter a citizen handle or an org SID first.", "");
      return;
    }
    setBusy(true);
    setNotice(statusEl, "Looking up...", "");
    clearAnswer();
    clearResults();
    setNotice(messageEl, "", "");
    // The kind is left open: the main process tries the citizen route and
    // falls back to the org route (a handle and an SID never collide).
    Promise.resolve(b.resolve(query, "")).then((res) => {
      setBusy(false);
      applyPayload(res);
    }, () => {
      setBusy(false);
      setNotice(messageEl, "The lookup could not be completed. Try again.", "error");
    });
  }

  function doSearch() {
    const b = bridge();
    const query = readQuery();
    if (!b || typeof b.search !== "function") {
      setNotice(messageEl, "The lookup bridge is not available.", "error");
      return;
    }
    if (!query) {
      setNotice(messageEl, "Type what to search for first.", "");
      return;
    }
    setBusy(true);
    setNotice(statusEl, "Searching public data...", "");
    clearAnswer();
    clearResults();
    setNotice(messageEl, "", "");
    Promise.resolve(b.search(query, "")).then((res) => {
      setBusy(false);
      applyPayload(res);
    }, () => {
      setBusy(false);
      setNotice(messageEl, "The search could not be completed. Try again.", "error");
    });
  }

  function resolveTarget(target) {
    const b = bridge();
    if (!b || typeof b.resolve !== "function" || !target || !target.id) return;
    setBusy(true);
    setNotice(statusEl, "Looking up...", "");
    clearResults();
    Promise.resolve(b.resolve(target.id, target.type)).then((res) => {
      setBusy(false);
      applyPayload(res);
    }, () => {
      setBusy(false);
      setNotice(messageEl, "The lookup could not be completed. Try again.", "error");
    });
  }

  // One payload from the main process: a search result, a citizen/org
  // answer, or an error state.
  function applyPayload(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    const state = String(p.state == null ? "" : p.state);
    if (state === "short") {
      setNotice(messageEl, "Type at least two characters to search.", "");
      return;
    }
    if (state === "error") {
      setNotice(messageEl, p.message || "The lookup service did not answer. Try again.", "error");
      return;
    }
    if (state === "not_found") {
      clearAnswer();
      clearResults();
      setNotice(messageEl, p.message || "No public data found for that entry.", "");
      return;
    }
    if (state === "results") {
      clearAnswer();
      showResults(p);
      setNotice(statusEl, "", "");
      return;
    }
    if (state === "ok") {
      clearResults();
      showAnswer(p);
      setNotice(statusEl, "", "");
      return;
    }
    // Unknown state: show nothing rather than guess.
    setNotice(messageEl, "The answer was not understood.", "error");
  }

  function doAddContact() {
    const b = bridge();
    if (!b || typeof b.addContact !== "function" || !answer) return;
    Promise.resolve(b.addContact(answer)).then((res) => {
      const r = res && typeof res === "object" ? res : {};
      if (r.ok) {
        setNotice(
          messageEl,
          answer && answer.type === "org"
            ? "Saved org locally on this computer (no server write; not a player row in filtered contact lists)."
            : "Saved citizen locally on this computer (no server write; feeds your filtered contact lists).",
          "ok"
        );
        if (addContactBtn) addContactBtn.disabled = true;
      } else {
        setNotice(messageEl, r.message || "Could not save the contact.", "error");
      }
    }, () => {
      setNotice(messageEl, "Could not save the contact.", "error");
    });
  }

  function doReport() {
    const b = bridge();
    if (!b || typeof b.report !== "function" || !answer) return;
    Promise.resolve(b.report(answer)).then((res) => {
      const r = res && typeof res === "object" ? res : {};
      if (!r.ok) {
        setNotice(messageEl, r.message || "The report window did not open.", "error");
      }
    }, () => {
      setNotice(messageEl, "The report window did not open.", "error");
    });
  }

  function doClose() {
    const b = bridge();
    if (b && typeof b.close === "function") {
      Promise.resolve(b.close()).catch(() => { /* never throw in the UI */ });
    }
  }

  // --- account state (the report action is signed-in only) --------------------
  let accountSignedIn = false;
  function applyAccount(payload) {
    const a = payload && typeof payload === "object" ? payload : {};
    accountSignedIn = Boolean(a.signedIn);
    if (reportBtn) reportBtn.hidden = !(accountSignedIn && answer);
  }

  if (typeof lookUpBtn.addEventListener === "function") lookUpBtn.addEventListener("click", doLookUp);
  if (typeof searchBtn.addEventListener === "function") searchBtn.addEventListener("click", doSearch);
  if (typeof addContactBtn !== "undefined" && addContactBtn && typeof addContactBtn.addEventListener === "function") {
    addContactBtn.addEventListener("click", doAddContact);
  }
  if (reportBtn && typeof reportBtn.addEventListener === "function") {
    reportBtn.addEventListener("click", doReport);
  }
  if (typeof closeBtn.addEventListener === "function") closeBtn.addEventListener("click", doClose);
  if (typeof queryEl.addEventListener === "function") {
    queryEl.addEventListener("keydown", (event) => {
      if (event && event.key === "Enter") doLookUp();
    });
  }

  const b = bridge();
  if (b && typeof b.onResult === "function") b.onResult(applyPayload);
  if (b && typeof b.onAccount === "function") b.onAccount(applyAccount);
  // Issue #22: when the main process shows or restores this focusable
  // window in interact mode, focus the query field so typing starts.
  if (b && typeof b.onFocusRequest === "function") {
    b.onFocusRequest(() => {
      if (queryEl && typeof queryEl.focus === "function") {
        try { queryEl.focus(); } catch { /* optional */ }
      }
    });
  }

  // Initial state: nothing resolved yet.
  applyAccount({ method: "none", signedIn: false, handle: "" });
  clearAnswer();
  clearResults();
})();
