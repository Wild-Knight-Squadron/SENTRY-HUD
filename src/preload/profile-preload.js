// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the in-overlay SENTRY profile
 * viewer window (v0.1.6, SENTRY-HUD-Source issue #29).
 *
 * The profile window receives these channels only:
 * - hud:profile-show -> { kind: "citizen"|"org", id }: open/navigate to one
 *   profile (from an overlay widget click, or a new click while open),
 * - hud:profile-account -> { method, signedIn, handle }: renderer-safe
 *   account state (never a token or key).
 *
 * It may call these actions only:
 * - sentryHudProfile.load(kind, id) -> one shaped full profile (the main
 *   process does every SENTRY-API request; avatars are data: URIs),
 * - sentryHudProfile.close() -> hide the window (explicit Close / Esc).
 *
 * No other main-process surface is exposed (nodeIntegration false,
 * contextIsolation true, sandbox true).
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sentryHudProfile", {
  onShow: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:profile-show", (_event, payload) => callback(payload));
  },
  onAccount: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:profile-account", (_event, payload) => callback(payload));
  },
  load: (kind, id) => ipcRenderer.invoke("profile:load", { kind, id }),
  close: () => ipcRenderer.invoke("profile:close"),
});
