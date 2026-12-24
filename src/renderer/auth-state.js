// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: sign-in state model for the renderer surfaces (HUD-5,
 * ticket 1416).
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

  function statusText(account) {
    const a = normalizeAccount(account);
    if (!a.signedIn) {
      return "Signed out. Public lookups only; sign in to unlock signed-in data later.";
    }
    if (a.method === METHOD_NAVCOM) {
      return a.handle ? "Signed in with NAVCOM-ID as " + a.handle + "." : "Signed in with NAVCOM-ID.";
    }
    return a.handle
      ? "Signed in with a SENTRY-API key as " + a.handle + "."
      : "Signed in with a SENTRY-API key.";
  }

  function methodVisibility(account) {
    const a = normalizeAccount(account);
    return {
      navcom: !a.signedIn || a.method !== METHOD_NAVCOM,
      apiKey: !a.signedIn || a.method !== METHOD_API_KEY,
      signOut: a.signedIn,
    };
  }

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
