// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: reputation report window script (HUD-6, ticket 1417).
 *
 * The report form: a rep value (0..100 or empty for tags-only), conduct
 * tags and playstyle tags from the catalog the main process pushed, and an
 * anonymous checkbox. Conduct tags carry a plain-text definition shown
 * before the user picks a tag (an info control on each defined chip,
 * plus hover and keyboard focus; reading a definition never selects the
 * tag). Submitting calls the main process
 * (the credential stays there); the outcome arrives over
 * hud:report-result and is shown as a success / error / sign-in-prompt
 * state.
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
  const scoreEl = document.getElementById("rep-score");
  const scoreErrorEl = document.getElementById("rep-score-error");
  const conductEl = document.getElementById("rep-conduct-tags");
  const conductDefsEl = document.getElementById("rep-conduct-definitions");
  const playstyleEl = document.getElementById("rep-playstyle-tags");
  const anonEl = document.getElementById("rep-anonymous");
  const resultEl = document.getElementById("rep-result");
  const submitBtn = document.getElementById("rep-submit");
  const cancelBtn = document.getElementById("rep-cancel");
  if (!targetEl || !submitBtn || !cancelBtn) return;

  const MAX_TAGS = 8; // the contract's MAX_TAGS_PER_ENTRY
  let available = true;
  let signedIn = false;
  let submitInFlight = false;
  const selected = []; // tag ids in selection order
  // Issue #73: conduct tag definitions (plain text, from the catalog the
  // main process pushed). The panel shows one definition at a time; the
  // default is the first conduct tag that has one.
  let conductDefs = []; // [{ tag_id, label, description }]

  function defText(tagId) {
    for (const d of conductDefs) {
      if (d.tag_id === tagId) return d.description;
    }
    return "";
  }

  function firstDef() {
    return conductDefs.length ? conductDefs[0] : null;
  }

  // Show one conduct definition as plain text (never a tag toggle).
  function showDefinition(tagId) {
    if (!conductDefsEl) return;
    const d = tagId ? conductDefs.find((x) => x.tag_id === tagId) : null;
    const pick = d || firstDef();
    if (!pick || !pick.description) {
      conductDefsEl.hidden = true;
      conductDefsEl.textContent = "";
      return;
    }
    conductDefsEl.hidden = false;
    conductDefsEl.textContent = pick.label + ": " + pick.description;
  }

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
        setNotice(scoreErrorEl, "At most " + MAX_TAGS + " tags per report.", "error");
        return;
      }
      selected.push(id);
    }
    setNotice(scoreErrorEl, "", "");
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

  // Issue #73 review: every conduct tag with a definition also carries a
  // dedicated info control (a real <button type="button">) inside its
  // chip, so mouse, keyboard AND touch users can open every definition
  // without selecting the tag. The control activates the definition with
  // stopPropagation, so pressing it never toggles the selection. Hover
  // and focus on the chip itself keep working as a shortcut.
  function buildConductChips(container, tags) {
    if (!container || typeof container.appendChild !== "function") return;
    container.textContent = "";
    for (const t of tags) {
      const chip = document.createElement("span");
      chip.className = "tag-chip";
      const hasDef = Boolean(defText(t.tag_id));
      if (hasDef && typeof document.createElement === "function") {
        const label = document.createElement("button");
        label.type = "button";
        label.className = "tag-def-btn";
        label.textContent = "i";
        if (typeof label.setAttribute === "function") {
          label.setAttribute("data-def-for", t.tag_id);
          label.setAttribute("aria-label", "What " + (t.label || t.tag_id) + " means");
        }
        if (typeof label.addEventListener === "function") {
          label.addEventListener("click", (ev) => {
            if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
            showDefinition(t.tag_id);
          });
          label.addEventListener("pointerenter", () => showDefinition(t.tag_id));
          label.addEventListener("focus", () => showDefinition(t.tag_id));
        }
        chip.appendChild(label);
      }
      chip.appendChild(document.createTextNode(t.label || t.tag_id));
      if (typeof chip.setAttribute === "function") {
        chip.setAttribute("data-tag-id", t.tag_id);
        if (hasDef) chip.setAttribute("tabindex", "0");
      }
      if (typeof chip.addEventListener === "function") {
        chip.addEventListener("click", () => toggleTag(t.tag_id, chip));
        if (hasDef) {
          chip.addEventListener("pointerenter", () => showDefinition(t.tag_id));
          chip.addEventListener("pointerleave", () => showDefinition(""));
          chip.addEventListener("focus", () => showDefinition(t.tag_id));
          chip.addEventListener("blur", () => showDefinition(""));
        }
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
    // Issue #73: collect the conduct definitions (plain text only; a
    // missing, null, empty or non-string description means the tag shows
    // only its label).
    conductDefs = [];
    for (const t of conduct) {
      const desc = typeof t.description === "string" ? t.description.trim() : "";
      if (desc) conductDefs.push({ tag_id: t.tag_id, label: t.label || t.tag_id, description: desc });
    }
    buildConductChips(conductEl, conduct);
    buildTagChips(playstyleEl, playstyle);
    showDefinition("");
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
    if (submitBtn) submitBtn.disabled = !signedIn || !available || submitInFlight;
  }

  function readScore() {
    if (!scoreEl) return { ok: true, score: null };
    const raw = String(scoreEl.value == null ? "" : scoreEl.value).trim();
    if (!raw) return { ok: true, score: null };
    const n = Number(raw);
    if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > 100) {
      return { ok: false, score: null };
    }
    return { ok: true, score: n };
  }

  function showResult(payload) {
    const r = payload && typeof payload === "object" ? payload : {};
    const text = String(r.message == null ? "" : r.message);
    if (r.ok) {
      setNotice(resultEl, text || "Report submitted.", "ok");
      // A successful submit ends the report: clear the form.
      selected.length = 0;
      renderTags();
      if (scoreEl) scoreEl.value = "";
      if (anonEl && typeof anonEl.checked !== "undefined") anonEl.checked = false;
    } else if (r.state === "sign-in") {
      setNotice(resultEl, text || "Sign in with NAVCOM-ID to submit a report.", "");
      if (signInPromptEl) signInPromptEl.hidden = false;
    } else if (r.state === "unavailable") {
      setNotice(resultEl, text || "Public reputation is not available yet.", "error");
      available = false;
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
    const score = readScore();
    if (!score.ok) {
      setNotice(scoreErrorEl, "Rep value must be a whole number from 0 to 100.", "error");
      return;
    }
    setNotice(scoreErrorEl, "", "");
    setNotice(resultEl, "", "");
    submitInFlight = true;
    if (submitBtn) submitBtn.disabled = true;
    const form = {
      score: score.score,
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
      if (submitBtn) submitBtn.disabled = !signedIn || !available;
      // The main process also pushes hud:report-result; show this one too
      // when it carries a message (the invoke result and the push agree).
      if (res && typeof res === "object" && res.message) showResult(res);
    }, () => {
      submitInFlight = false;
      if (submitBtn) submitBtn.disabled = !signedIn || !available;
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

  const bridge = window.sentryHudReport;
  if (bridge && typeof bridge.onCatalog === "function") bridge.onCatalog(applyCatalog);
  if (bridge && typeof bridge.onAccount === "function") bridge.onAccount(applyAccount);
  if (bridge && typeof bridge.onResult === "function") bridge.onResult(showResult);

  // Initial state: no catalog yet, submit disabled until the account and
  // catalog arrive.
  applyAccount({ method: "none", signedIn: false, handle: "" });
})();