// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: sign-in state model for the renderer surfaces (HUD-5,
 * ticket 1416).
 *
 * UMD classic script: loads in the control window (settings.js) and, when
 * the overlay shows sign-in controls, in the overlay host too. Pure
 * display logic - no network, no storage. The main process owns the real
 * state (auth-session.js); these helpers only map the renderer-safe
 * account payload ({ method, signedIn, handle }) to what the UI shows.
 */

"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.SentryHudAuth = api;
})(globalThis, function () {
  const METHOD_NONE = "***";
  const METHOD_NAVCOM = "navcom-id";
  const METHOD_API_KEY = "api-key";

  // Normalize a renderer-safe account payload. Anything unexpected is
  // signed-out (the safe default: public lookups only).
  function normalizeAccount(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    const method = p.method === METHOD_NAVCOM || p.method === METHOD_API_KEY ? p.method : METHOD_NONE;
    const signedIn = Boolean(p.signedIn) && method !== METHOD_NONE;
    return {
      method: signedIn ? method : METHOD_NONE,
      signedIn,
      handle: typeof p.handle === "string" && /^[A-Za-z0-9_.-]{2,48}$/.test(p.handle) ? p.handle : "",
    };
  }

  // Status line shown in the Account section. Never contains a token, key,
  // pickup or any part of one.
  function statusText(account) {
    const a = normalizeAccount(account);
    if (!a.signedIn) {
      return "Signed out. Public lookups only; sign in to unlock signed-in data later.";
    }
    if (a.method === METHOD_NAVCOM) {
      return a.handle ? `Signed in with NAVCOM-ID (${a.handle}).` : "Signed in with NAVCOM-ID.";
    }
    return "Signed in with a SENTRY-API key.";
  }

  // Which sign-in methods are offered. Exactly one method is active at a
  // time (the same rule SENTRY Overlay uses); the active one is hidden
  // behind "Sign out" instead.
  function methodVisibility(account) {
    const a = normalizeAccount(account);
    return {
      navcom: !a.signedIn || a.method !== METHOD_NAVCOM,
      apiKey: !a.signedIn || a.method !== METHOD_API_KEY,
      signOut: a.signedIn,
    };
  }

  // Validate a pasted SENTRY-API key for the input (same shape rule as the
  // main-process model: 16-128 chars of letters/digits/underscore/dot/dash).
  function validApiKey(value) {
    return /^[A-Za-z0-9_.-]{16,128}$/.test(String(value == null ? "" : value).trim());
  }

  return {
    METHOD_NONE,
    METHOD_NAVCOM,
    METHOD_API_KEY,
    normalizeAccount,
    statusText,
    methodVisibility,
    validApiKey,
  };
});
