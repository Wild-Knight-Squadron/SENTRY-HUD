// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: reputation report window script (HUD-6, ticket 1417;
 * tags-only per issue #74).
 *
 * The report form: conduct tags and playstyle tags from the catalog the
 * main process pushed, and an anonymous checkbox. There is no manual rep
 * value any more: SENTRY calculates the score from the conduct tags, so
 * a report must carry at least one tag and the request body never carries
 * a score. Submitting calls the main process (the credential stays there);
 * the outcome arrives over hud:report-result and is shown as a success /
 * error / sign-in-prompt state.
 *
 * Legacy reports: when the signed-in viewer already has a report on the
 * target, the main process pushes it over hud:report-existing and the
 * window offers "Manage your existing report": withdraw it or switch it
 * between named and anonymous, both without adding a tag (issue #74,
 * for legacy reports that carry no tags). The old stored score is never
 * read, shown or sent.
 *
 * Pure DOM logic, no network: everything comes through the narrow
 * sentryHudReport preload bridge. Junk payloads never throw; the window
 * always stays usable.
 */
"use strict";

(function () {
  const targetEl = document.getElementById("rep-target");
  const unavailableEl = document.getElementById("rep-unavailable");
  const signInPromptEl = document.getElementById("rep-signin-prompt");
  const conductEl = document.getElementById("rep-conduct-tags");
  const playstyleEl = document.getElementById("rep-playstyle-tags");
  const anonEl = document.getElementById("rep-anonymous");
  const resultEl = document.getElementById("rep-result");
  const submitBtn = document.getElementById("rep-submit");
  const cancelBtn = document.getElementById("rep-cancel");
  // The legacy-report management section (issue #74): hidden until the
  // main process pushes the viewer's existing report.
  const manageSectionEl = document.getElementById("rep-manage");
  const withdrawBtn = document.getElementById("rep-withdraw");
  const manageAnonEl = document.getElementById("rep-manage-anon");
  if (!targetEl || !submitBtn || !cancelBtn) return;

  const MAX_TAGS = 8; // the contract's MAX_TAGS_PER_ENTRY
  let available = true;
  let signedIn = false;
  let submitInFlight = false;
  let manageInFlight = false;
  let hasExisting = false;
  let existingEntryId = "";
  const selected = []; // tag ids in selection order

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

  function renderTags() {
    // Rebuild both tag lists from the catalog payload kept in the DOM
    // (the chips are created once by applyCatalog; selection only toggles).
    for (const el of [conductEl, playstyleEl]) {
      if (!el) continue;
      for (const chip of el.children) {
        const id = chip.getAttribute && chip.getAttribute("data-tag-id");
        if (!id) continue;
        const on = selected.indexOf(id) !== -1;
        if (typeof chip.setAttribute === "function") {
          chip.setAttribute("data-selected", on ? "true" : "false");
          chip.classList.toggle("selected", on);
        }
      }
    }
  }

  function toggleTag(id, chip) {
    const at = selected.indexOf(id);
    if (at !== -1) {
      selected.splice(at, 1);
    } else {
      if (selected.length >= MAX_TAGS) {
        setNotice(resultEl, "At most " + MAX_TAGS + " tags per report.", "error");
        return;
      }
      selected.push(id);
    }
    setNotice(resultEl, "", "");
    renderTags();
  }

  function buildTagChips(container, tags) {
    if (!container || typeof container.appendChild !== "function") return;
    container.textContent = "";
    for (const t of tags) {
      const chip = document.createElement("span");
      chip.className = "tag-chip";
      chip.textContent = t.label || t.tag_id;
      if (typeof chip.setAttribute === "function") chip.setAttribute("data-tag-id", t.tag_id);
      if (typeof chip.addEventListener === "function") {
        chip.addEventListener("click", () => toggleTag(t.tag_id, chip));
      }
      container.appendChild(chip);
    }
  }

  // The catalog from the main process: { tags, available, reason }.
  function applyCatalog(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    available = p.available !== false;
    const tags = Array.isArray(p.tags) ? p.tags : [];
    const conduct = tags.filter((t) => t && t.kind === "conduct");
    const playstyle = tags.filter((t) => t && t.kind === "playstyle");
    buildTagChips(conductEl, conduct);
    buildTagChips(playstyleEl, playstyle);
    if (!available) {
      setNotice(unavailableEl, p.reason || "Public reputation is not available yet.", "");
      if (submitBtn) submitBtn.disabled = true;
    } else {
      setNotice(unavailableEl, "", "");
      if (submitBtn && !submitBtn.disabled) submitBtn.disabled = false;
    }
    renderTags();
  }

  // The account state from the main process: { method, signedIn, handle }.
  function applyAccount(payload) {
    const a = payload && typeof payload === "object" ? payload : {};
    signedIn = Boolean(a.signedIn) && a.method === "navcom-id";
    if (signInPromptEl) signInPromptEl.hidden = signedIn;
    if (!signedIn) hideManage();
    refreshSubmitEnabled();
  }

  function refreshSubmitEnabled() {
    if (submitBtn) submitBtn.disabled = !signedIn || !available || submitInFlight;
  }

  function hideManage() {
    hasExisting = false;
    existingEntryId = "";
    if (manageSectionEl) manageSectionEl.hidden = true;
    if (withdrawBtn) withdrawBtn.disabled = false;
    if (manageAnonEl && typeof manageAnonEl.checked !== "undefined") manageAnonEl.checked = false;
  }

  // Full reset when the window is reused for another target or the signed-in
  // account changed (issue #74 review fix, pushed over hud:report-reset).
  // The window is reused, so without this the PREVIOUS target's management
  // section and its prefilled tags would stay visible - and a submit would
  // send those tags for the new target. Clears everything the previous
  // report left behind, including in-flight busy states.
  function resetReportForm() {
    submitInFlight = false;
    manageInFlight = false;
    hideManage();
    selected.length = 0;
    renderTags();
    if (anonEl && typeof anonEl.checked !== "undefined") anonEl.checked = false;
    setNotice(resultEl, "", "");
    refreshSubmitEnabled();
  }

  // The viewer's existing report on this target (issue #74), pushed by the
  // main process: { entryId, anonymous, tags }. Any stored score is
  // deliberately never read here; only the tags are offered, and a legacy
  // report with no tags can still be withdrawn or switched.
  function applyExistingReport(payload) {
    const e = payload && typeof payload === "object" ? payload : {};
    const entryId = String(e.entryId == null ? "" : e.entryId);
    if (!signedIn || !entryId || !available) {
      hideManage();
      return;
    }
    hasExisting = true;
    existingEntryId = entryId;
    if (manageAnonEl && typeof manageAnonEl.checked !== "undefined") manageAnonEl.checked = e.anonymous === true;
    if (manageSectionEl) manageSectionEl.hidden = false;
    // Prefill: show the existing report's tags as selected chips so the
    // author sees them (never its old number). Unknown ids are ignored.
    const known = [];
    for (const el of [conductEl, playstyleEl]) {
      if (!el) continue;
      for (const chip of el.children) {
        const id = chip.getAttribute && chip.getAttribute("data-tag-id");
        if (id) known.push(id);
      }
    }
    selected.length = 0;
    const tags = Array.isArray(e.tags) ? e.tags : [];
    for (const raw of tags) {
      const id = String(raw == null ? "" : raw);
      if (id && known.indexOf(id) !== -1 && selected.indexOf(id) === -1 && selected.length < MAX_TAGS) {
        selected.push(id);
      }
    }
    renderTags();
  }

  function setManageBusy(busy) {
    manageInFlight = Boolean(busy);
    if (withdrawBtn) withdrawBtn.disabled = manageInFlight || !hasExisting;
    if (manageAnonEl && typeof manageAnonEl.disabled !== "undefined") manageAnonEl.disabled = manageInFlight;
    refreshSubmitEnabled();
  }

  function doWithdraw() {
    if (manageInFlight || !hasExisting || !signedIn) return;
    setManageBusy(true);
    setNotice(resultEl, "", "");
    const bridge = window.sentryHudReport;
    if (!bridge || typeof bridge.withdraw !== "function") {
      setManageBusy(false);
      setNotice(resultEl, "The report bridge is not available.", "error");
      return;
    }
    Promise.resolve(bridge.withdraw({ entryId: existingEntryId })).then((res) => {
      setManageBusy(false);
      const r = res && typeof res === "object" ? res : {};
      if (r.ok) {
        hideManage();
        setNotice(resultEl, "Report withdrawn.", "ok");
      } else {
        setNotice(resultEl, String(r.message == null ? "" : r.message) || "The report could not be withdrawn. Try again.", "error");
      }
    }, () => {
      setManageBusy(false);
      setNotice(resultEl, "The report could not be withdrawn. Try again.", "error");
    });
  }

  function doManageAnonymity() {
    if (manageInFlight || !hasExisting || !signedIn) return;
    const anonymous = Boolean(manageAnonEl && manageAnonEl.checked);
    setManageBusy(true);
    setNotice(resultEl, "", "");
    const bridge = window.sentryHudReport;
    if (!bridge || typeof bridge.setAnonymous !== "function") {
      setManageBusy(false);
      setNotice(resultEl, "The report bridge is not available.", "error");
      return;
    }
    Promise.resolve(bridge.setAnonymous({ entryId: existingEntryId, anonymous })).then((res) => {
      setManageBusy(false);
      const r = res && typeof res === "object" ? res : {};
      if (r.ok) {
        setNotice(resultEl, anonymous ? "Report switched to anonymous." : "Report switched to named.", "ok");
      } else {
        setNotice(resultEl, String(r.message == null ? "" : r.message) || "The report could not be switched. Try again.", "error");
      }
    }, () => {
      setManageBusy(false);
      setNotice(resultEl, "The report could not be switched. Try again.", "error");
    });
  }

  function showResult(payload) {
    const r = payload && typeof payload === "object" ? payload : {};
    const text = String(r.message == null ? "" : r.message);
    if (r.ok) {
      setNotice(resultEl, text || "Report submitted.", "ok");
      // A successful submit ends the report: clear the form. The report
      // now exists, so the management section becomes available.
      selected.length = 0;
      renderTags();
      if (anonEl && typeof anonEl.checked !== "undefined") anonEl.checked = false;
      hideManage();
    } else if (r.state === "sign-in") {
      setNotice(resultEl, text || "Sign in with NAVCOM-ID to submit a report.", "");
      if (signInPromptEl) signInPromptEl.hidden = false;
    } else if (r.state === "unavailable") {
      setNotice(resultEl, text || "Public reputation is not available yet.", "error");
      available = false;
      hideManage();
      if (submitBtn) submitBtn.disabled = true;
    } else {
      setNotice(resultEl, text || "The report was not accepted.", "error");
    }
  }

  function doSubmit() {
    if (submitInFlight || !available) return;
    if (!signedIn) {
      if (signInPromptEl) signInPromptEl.hidden = false;
      setNotice(resultEl, "Sign in with NAVCOM-ID to submit a report.", "");
      return;
    }
    // Tags only (issue #74): a report must carry at least one tag, and the
    // request body never carries a score.
    if (selected.length < 1) {
      setNotice(resultEl, "Select at least one conduct or playstyle tag.", "error");
      return;
    }
    setNotice(resultEl, "", "");
    submitInFlight = true;
    refreshSubmitEnabled();
    const form = {
      tagIds: selected.slice(),
      anonymous: Boolean(anonEl && anonEl.checked),
    };
    const bridge = window.sentryHudReport;
    if (!bridge || typeof bridge.submit !== "function") {
      submitInFlight = false;
      if (submitBtn) submitBtn.disabled = false;
      setNotice(resultEl, "The report bridge is not available.", "error");
      return;
    }
    Promise.resolve(bridge.submit(form)).then((res) => {
      submitInFlight = false;
      refreshSubmitEnabled();
      // The main process also pushes hud:report-result; show this one too
      // when it carries a message (the invoke result and the push agree).
      if (res && typeof res === "object" && res.message) showResult(res);
    }, () => {
      submitInFlight = false;
      refreshSubmitEnabled();
      setNotice(resultEl, "The report could not be sent. Try again.", "error");
    });
  }

  function doCancel() {
    const bridge = window.sentryHudReport;
    if (bridge && typeof bridge.cancel === "function") {
      Promise.resolve(bridge.cancel()).catch(() => { /* never throw in the UI */ });
    }
  }

  if (typeof submitBtn.addEventListener === "function") submitBtn.addEventListener("click", doSubmit);
  if (typeof cancelBtn.addEventListener === "function") cancelBtn.addEventListener("click", doCancel);
  if (withdrawBtn && typeof withdrawBtn.addEventListener === "function") withdrawBtn.addEventListener("click", doWithdraw);
  if (manageAnonEl && typeof manageAnonEl.addEventListener === "function") manageAnonEl.addEventListener("change", doManageAnonymity);

  const bridge = window.sentryHudReport;
  if (bridge && typeof bridge.onCatalog === "function") bridge.onCatalog(applyCatalog);
  if (bridge && typeof bridge.onAccount === "function") bridge.onAccount(applyAccount);
  if (bridge && typeof bridge.onResult === "function") bridge.onResult(showResult);
  if (bridge && typeof bridge.onExistingReport === "function") bridge.onExistingReport(applyExistingReport);
  if (bridge && typeof bridge.onResetReport === "function") bridge.onResetReport(resetReportForm);

  // Initial state: no catalog yet, submit disabled until the account and
  // catalog arrive; no existing report until the main process pushes one.
  applyAccount({ method: "none", signedIn: false, handle: "" });
  hideManage();
})();