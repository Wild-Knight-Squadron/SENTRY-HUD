// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD control window script (HUD-2, ticket 1413; HUD-4 interact
 * mode toggle, ticket 1415).
 *
 * Shows the reader status and, when Star Citizen runs in exclusive
 * fullscreen, the policy notice telling the user to switch the game to
 * borderless (windowed fullscreen) or windowed mode. The state arrives
 * over the hud:reader-state channel through the narrow control preload
 * bridge; this script only displays it.
 *
 * HUD-4: the Mode section's "Toggle interact mode" button routes through
 * sentryHud.setMode("toggle") (the same single entry point the hotkey
 * uses). This script never touches the overlay window directly.
 *
 * HUD-5 (ticket 1416): the Account section. "Sign in with NAVCOM-ID"
 * starts the device-code flow (the code + verification address are shown
 * while it runs), "Use a SENTRY-API key" checks a pasted key once, and
 * "Sign out" clears the session. The state arrives through the
 * sentryHudAccount bridge; the display mapping lives in auth-state.js.
 * The key input is a password field and its value is never kept after the
 * attempt (no token, key, pickup or poll value is stored or logged).
 */
"use strict";

(function () {
  let noticeEl = document.getElementById("reader-notice");
  let statusEl = document.getElementById("reader-status");
  let subscribed = false;

  function subscribe() {
    if (subscribed) return;
    if (window.sentryHud && typeof window.sentryHud.onReaderState === "function") {
      window.sentryHud.onReaderState(applyReaderState);
    }
    if (window.sentryHud && typeof window.sentryHud.getReaderState === "function") {
      Promise.resolve(window.sentryHud.getReaderState()).then(applyReaderState).catch(() => {});
    }
    subscribed = true;
  }

  // The script tag runs after the reader elements in the document, but if
  // it ever runs before them (or they are missing), wait for
  // DOMContentLoaded instead of dropping the subscription for good.
  function start() {
    noticeEl = document.getElementById("reader-notice");
    statusEl = document.getElementById("reader-status");
    if (!noticeEl && !statusEl) return false;
    subscribe();
    return true;
  }

  if (!start() && typeof document.addEventListener === "function") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  }

  // HUD-4: the Mode section toggle routes through the main process's
  // single entry point (the hotkey does the same from anywhere). It is
  // bound in the SAME deferred boot path as the reader subscription, so
  // the script keeps exactly one DOMContentLoaded registration.
  function bindModeToggle() {
    const btn = document.getElementById("mode-toggle");
    if (!btn || typeof btn.addEventListener !== "function") return false;
    btn.addEventListener("click", () => {
      if (window.sentryHud && typeof window.sentryHud.setMode === "function") {
        Promise.resolve(window.sentryHud.setMode("toggle")).catch(() => { /* never throw in the UI */ });
      }
    });
    return true;
  }

  function bootAll() {
    const readerOk = start();
    const toggleOk = bindModeToggle();
    const accountOk = bindAccount();
    return readerOk && toggleOk && accountOk;
  }
  if (!bootAll() && typeof document.addEventListener === "function") {
    document.addEventListener("DOMContentLoaded", bootAll, { once: true });
  }

  // --- HUD-5: Account section (ticket 1416) ---
  function bindAccount() {
    const accountStatusEl = document.getElementById("account-status");
    const navcomBtn = document.getElementById("account-navcom");
    const apiKeyBtn = document.getElementById("account-api-key-go");
    const apiKeyInput = document.getElementById("account-api-key");
    const signOutBtn = document.getElementById("account-signout");
    const cancelBtn = document.getElementById("account-cancel");
    const deviceRow = document.getElementById("account-device");
    const deviceCode = document.getElementById("account-device-code");
    const deviceUrlRow = document.getElementById("account-device-url");
    const deviceUrlText = document.getElementById("account-device-url-text");
    const errorEl = document.getElementById("account-error");
    if (!accountStatusEl && !navcomBtn) return false;

    const auth = window.SentryHudAuth && typeof window.SentryHudAuth.normalizeAccount === "function"
      ? window.SentryHudAuth
      : null;
    const bridge = window.sentryHudAccount && typeof window.sentryHudAccount.status === "function"
      ? window.sentryHudAccount
      : null;
    if (!auth || !bridge) return false;

    let busy = false;

    function showError(text) {
      if (!errorEl) return;
      const msg = String(text || "");
      errorEl.textContent = msg;
      errorEl.hidden = msg === "";
    }

    function applyAccount(payload) {
      const a = auth.normalizeAccount(payload);
      if (accountStatusEl) {
        accountStatusEl.textContent = auth.statusText(a);
      }
      const vis = auth.methodVisibility(a);
      if (navcomBtn) navcomBtn.hidden = busy || !vis.navcom;
      if (apiKeyBtn) apiKeyBtn.hidden = busy || !vis.apiKey;
      if (apiKeyInput) apiKeyInput.hidden = busy || !vis.apiKey;
      if (signOutBtn) signOutBtn.hidden = busy || !vis.signOut;
      if (cancelBtn) cancelBtn.hidden = !busy;
      if (deviceRow) deviceRow.hidden = !busy || !lastDeviceCode;
      if (deviceCode) deviceCode.textContent = lastDeviceCode;
      if (deviceUrlRow) deviceUrlRow.hidden = !busy || !lastDeviceUrl;
      if (deviceUrlText) deviceUrlText.textContent = lastDeviceUrl;
    }

    let lastDeviceCode = "";
    let lastDeviceUrl = "";

    // The main process sends the user code + verification display address
    // while a NAVCOM-ID device-code sign-in runs (never a poll token, a
    // pickup or a session token); an empty payload clears the row.
    function applyDeviceSignIn(payload) {
      const p = payload && typeof payload === "object" ? payload : {};
      lastDeviceCode = busy ? String(p.userCode || "") : "";
      lastDeviceUrl = busy ? String(p.verificationDisplay || "") : "";
      if (deviceCode) deviceCode.textContent = lastDeviceCode;
      if (deviceUrlText) deviceUrlText.textContent = lastDeviceUrl;
      if (deviceRow) deviceRow.hidden = !busy || !lastDeviceCode;
      if (deviceUrlRow) deviceUrlRow.hidden = !busy || !lastDeviceUrl;
    }

    function setBusy(next) {
      busy = Boolean(next);
      if (!busy) {
        lastDeviceCode = "";
        lastDeviceUrl = "";
        if (deviceCode) deviceCode.textContent = "";
        if (deviceUrlText) deviceUrlText.textContent = "";
        if (deviceRow) deviceRow.hidden = true;
        if (deviceUrlRow) deviceUrlRow.hidden = true;
      }
    }

    function finishSignIn(result) {
      setBusy(false);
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
            // The key is cleared right after the attempt; never kept.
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
    const state = payload && typeof payload === "object" ? String(payload.state || "") : "";
    const notice = payload && typeof payload === "object" && typeof payload.notice === "string"
      ? payload.notice
      : "";
    if (statusEl) {
      statusEl.textContent = STATE_TEXT[state] || "Reader state unknown.";
    }
    if (noticeEl) {
      const show = state === "fullscreen-blocked" && notice !== "";
      noticeEl.textContent = show ? notice : "";
      noticeEl.hidden = !show;
    }
  }
})();
