// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the control/settings window
 * (HUD-2 reader state, ticket 1413; HUD-3 contacts widget settings,
 * ticket 1414; HUD-5 account sign-in, ticket 1416).
 *
 * Three surfaces, nothing else:
 * - sentryHud (reader state + mode): onReaderState(cb) subscribes to
 *   hud:reader-state -> { readerEnabled, readerUnloaded, delayMs, state,
 *   notice }; getReaderState() asks for the current state once;
 *   setMode(mode) (HUD-4) invokes hud:set-mode - "toggle" flips the
 *   overlay's interact mode, so the control window can enter/leave it
 *   without the hotkey.
 * - sentryHudSettings (contacts widgets): get() -> current settings
 *   payload, set(patch) -> persists + returns the new payload, reset() ->
 *   defaults (field picker reset), getFieldCatalog() -> the field picker
 *   catalog.
 * - sentryHudAccount (HUD-5): status() -> the renderer-safe account
 *   payload { method, signedIn, handle } (never a token or key),
 *   signInNavcom() -> starts the NAVCOM-ID device-code sign-in and
 *   resolves the final account payload, signInApiKey(key) -> checks the
 *   key once and resolves the account payload, signOut() -> clears the
 *   session and resolves the account payload, onAccount(cb) -> subscribes
 *   to hud:account broadcasts, onDeviceSignIn(cb) -> subscribes to
 *   hud:device-signin (the user code + verification display address shown
 *   while a NAVCOM-ID device-code sign-in runs; never a token, pickup or
 *   poll value).
 * No other main-process surface is exposed (nodeIntegration false,
 * contextIsolation true, sandbox true).
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sentryHud", {
  onReaderState: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:reader-state", (_event, payload) => callback(payload));
  },
  getReaderState: () => ipcRenderer.invoke("reader:state"),
  // HUD-4: enter/leave interact mode from the control window (the Mode
  // section toggle; the hotkey does the same from anywhere).
  setMode: (mode) => ipcRenderer.invoke("hud:set-mode", mode),
});

contextBridge.exposeInMainWorld("sentryHudSettings", {
  get: () => ipcRenderer.invoke("widget-settings:get"),
  set: (patch) => ipcRenderer.invoke("widget-settings:set", patch),
  reset: () => ipcRenderer.invoke("widget-settings:reset"),
  getFieldCatalog: () => ipcRenderer.invoke("widget-field-catalog"),
});

// HUD-8 (ticket 1419): the filtered contact lists surface. The lists are
// saved books of filter rules (org, reputation, conduct, playstyle,
// handle) plus the cross-view rule (include/exclude players on one other
// list or on all other lists, cycle-safe). The rows are built in the main
// process; this surface never carries a token or key.
contextBridge.exposeInMainWorld("sentryHudLists", {
  get: () => ipcRenderer.invoke("contact-lists:get"),
  book: () => ipcRenderer.invoke("contact-lists:book"),
  catalog: () => ipcRenderer.invoke("contact-lists:catalog"),
  set: (book) => ipcRenderer.invoke("contact-lists:set", book),
  refresh: () => ipcRenderer.invoke("contact-lists:refresh"),
});

// HUD-5 (ticket 1416): the account surface. The payloads never carry a
// token, an API key, a pickup or a poll value - only
// { method, signedIn, handle }. The device-code sign-in resolves when the
// user approves (or the flow ends); the control window can also cancel it.
contextBridge.exposeInMainWorld("sentryHudAccount", {
  status: () => ipcRenderer.invoke("account:status"),
  signInNavcom: () => ipcRenderer.invoke("account:signin-navcom"),
  signInApiKey: (key) => ipcRenderer.invoke("account:signin-api-key", String(key == null ? "" : key)),
  signOut: () => ipcRenderer.invoke("account:signout"),
  cancelSignIn: () => ipcRenderer.invoke("account:cancel-signin"),
  onAccount: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:account", (_event, payload) => callback(payload));
  },
  // While a NAVCOM-ID device-code sign-in runs, the main process sends the
  // user code and the verification display address here ({ userCode,
  // verificationDisplay }); an empty payload clears them. Never a poll
  // token, a pickup or a session token.
  onDeviceSignIn: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:device-signin", (_event, payload) => callback(payload));
  },
});
