// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: optional sign-in state and credential storage (HUD-5,
 * ticket 1416).
 *
 * Pure module, no Electron: the account state for the HUD is one of
 * signed-out / NAVCOM-ID session / SENTRY-API key, and only ONE method is
 * active at a time (the same rule SENTRY Overlay uses for its account).
 *
 * Credential storage follows SENTRY Overlay's rule:
 * - the session token / API key is encrypted with the operating system's
 *   secure storage (Electron safeStorage, injected as deps.safeStorage)
 *   and stored as base64 ciphertext ("authEnc");
 * - the plain-text value is NEVER written to the settings file; when no
 *   secure storage is available the credential is kept in memory only
 *   (the user signs in again next launch) - never a plain-text fallback;
 * - no token, key, pickup or poll value is ever logged or returned to a
 *   renderer: the account payload carries only method/signedIn/handle.
 *
 * deps: {
 *   safeStorage: { isEncryptionAvailable(), encryptString(), decryptString() }
 *                | null,
 *   now(): number (defaults to Date.now)
 * }
 */

"use strict";

const AUTH_KEY = "***";
const METHOD_NONE = "none";
const METHOD_NAVCOM = "navcom-id";
const METHOD_API_KEY = "api-key";

const HANDLE_RE = /^[A-Za-z0-9_.-]{2,48}$/;
const API_KEY_RE = /^[A-Za-z0-9_.-]{16,128}$/;

function isHandle(value) {
  return HANDLE_RE.test(String(value == null ? "" : value));
}

function isApiKeyShape(value) {
  return API_KEY_RE.test(String(value == null ? "" : value));
}

function normalizeMethod(value) {
  const m = String(value == null ? "" : value);
  if (m === METHOD_NAVCOM || m === METHOD_API_KEY) return m;
  return METHOD_NONE;
}

// The renderer-safe account payload. Never contains a token, a key, a
// pickup, a poll token or any part of them.
function accountPayload(state) {
  const s = state && typeof state === "object" ? state : {};
  const method = normalizeMethod(s.method);
  const signedIn = method !== METHOD_NONE && Boolean(String(s.token || ""));
  return {
    method: signedIn ? method : METHOD_NONE,
    signedIn,
    handle: signedIn && isHandle(s.handle) ? String(s.handle) : "",
  };
}

// Persistable book (the settings file only ever sees this shape). The
// credential itself is present ONLY as ciphertext under authEnc; authPlain
// is never produced here.
function persistableBook(state, safeStorage) {
  const payload = accountPayload(state);
  const out = {
    method: payload.method,
    handle: payload.handle,
  };
  if (payload.signedIn) {
    const enc = safeStorage && typeof safeStorage.isEncryptionAvailable === "function"
      && safeStorage.isEncryptionAvailable();
    if (enc) {
      try {
        out.authEnc = String(safeStorage.encryptString(String(state.token))).toString("base64");
        return out;
      } catch {
        // Encryption failed: keep the credential in memory only.
      }
    }
    // No secure storage: nothing secret is persisted (memory-only session).
  }
  return out;
}

// Restore the in-memory state from the persisted book. authEnc is decrypted
// with safeStorage; garbage or a failed decrypt yields signed-out.
function restoreFromBook(book, safeStorage) {
  const b = book && typeof book === "object" ? book : {};
  const method = normalizeMethod(b.method);
  if (method === METHOD_NONE) return { method: METHOD_NONE, token: "", handle: "" };
  const enc = String(b.authEnc || "");
  let token = "";
  if (enc && safeStorage && typeof safeStorage.isEncryptionAvailable === "function"
    && safeStorage.isEncryptionAvailable()) {
    try {
      token = String(safeStorage.decryptString(Buffer.from(enc, "base64")) || "");
    } catch {
      token = "";
    }
  }
  if (!token) return { method: METHOD_NONE, token: "", handle: "" };
  return {
    method,
    token,
    handle: isHandle(b.handle) ? String(b.handle) : "",
  };
}

/**
 * createAuthSession({ safeStorage, now })
 *
 * The account state machine. Every mutation returns the renderer-safe
 * account payload; nothing here ever throws on bad input.
 */
function createAuthSession(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const safeStorage = d.safeStorage || null;
  const now = typeof d.now === "function" ? d.now : Date.now;
  let state = { method: METHOD_NONE, token: "", handle: "" };
  let lastEvent = null; // { event, at } - status text only, never a secret

  function persist() {
    return persistableBook(state, safeStorage);
  }

  function setStatus(method, token, handle) {
    state = { method, token: String(token || ""), handle: String(handle || "") };
    lastEvent = { event: method === METHOD_NONE ? "signed-out" : "signed-in", at: now() };
    return accountPayload(state);
  }

  return {
    // Sign in with a NAVCOM-ID session token (redeemed from the one-time
    // pickup by the sign-in flow). handle is optional display info.
    signInNavcom(token, handle) {
      const t = String(token == null ? "" : token).trim();
      if (!t) return { ok: false, error: "missing token", account: accountPayload(state) };
      const h = isHandle(handle) ? String(handle) : "";
      return { ok: true, account: setStatus(METHOD_NAVCOM, t, h) };
    },
    // Sign in with a SENTRY-API key (validated shape only; the live
    // check against the API happens in the sign-in wiring).
    signInApiKey(key) {
      const k = String(key == null ? "" : key).trim();
      if (!isApiKeyShape(k)) return { ok: false, error: "invalid key format", account: accountPayload(state) };
      return { ok: true, account: setStatus(METHOD_API_KEY, k, "") };
    },
    // Sign out: the credential is dropped from memory; the persisted book
    // is cleared through persist() (the caller writes it).
    signOut() {
      return { ok: true, account: setStatus(METHOD_NONE, "", "") };
    },
    setHandle(handle) {
      if (!isHandle(handle)) return { ok: false, account: accountPayload(state) };
      if (state.method === METHOD_NONE) return { ok: false, account: accountPayload(state) };
      state = { ...state, handle: String(handle) };
      return { ok: true, account: accountPayload(state) };
    },
    // Replace the token of an existing NAVCOM session (session-expiry
    // refresh keeps the same method; a cleared token signs out).
    refreshNavcomToken(token) {
      const t = String(token == null ? "" : token).trim();
      if (!t) return { ok: true, account: setStatus(METHOD_NONE, "", "") };
      if (state.method !== METHOD_NAVCOM) return { ok: false, error: "no active session", account: accountPayload(state) };
      return { ok: true, account: setStatus(METHOD_NAVCOM, t, state.handle) };
    },
    // The in-memory account when a secure storage is unavailable (memory
    // only; nothing is written to disk for the credential).
    state,
    account: () => accountPayload(state),
    persist,
    restore(book) {
      state = restoreFromBook(book, safeStorage);
      return accountPayload(state);
    },
    lastEvent: () => lastEvent,
    isSignedIn: () => state.method !== METHOD_NONE && Boolean(state.token),
    // The credential for main-process API calls ONLY. Never exposed to a
    // renderer, never logged, never persisted in plain text.
    credential: () => String(state.token || ""),
  };
}

module.exports = {
  AUTH_KEY,
  METHOD_NONE,
  METHOD_NAVCOM,
  METHOD_API_KEY,
  accountPayload,
  createAuthSession,
  isApiKeyShape,
  isHandle,
  normalizeMethod,
  persistableBook,
  restoreFromBook,
};
