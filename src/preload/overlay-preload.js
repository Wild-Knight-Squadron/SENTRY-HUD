// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the overlay window (HUD-2, ticket 1413).
 *
 * The overlay renderer receives the confirmed reader output over one channel
 * only: hud:tags -> { tags: [{ id, display, x, y }] } with x/y as 0..1
 * fractions of the game window. No other main-process surface is exposed to
 * the overlay window (nodeIntegration false, contextIsolation true).
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sentryHud", {
  onTags: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:tags", (_event, payload) => callback(payload));
  },
});
