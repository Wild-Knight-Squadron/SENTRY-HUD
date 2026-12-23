// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD control window script (HUD-2, ticket 1413).
 *
 * Shows the reader status and, when Star Citizen runs in exclusive
 * fullscreen, the policy notice telling the user to switch the game to
 * borderless (windowed fullscreen) or windowed mode. The state arrives
 * over the hud:reader-state channel through the narrow control preload
 * bridge; this script only displays it.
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
