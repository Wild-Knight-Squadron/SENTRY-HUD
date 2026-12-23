// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the overlay window (HUD-2, ticket
 * 1413; HUD-3 contacts widgets, ticket 1414).
 *
 * The overlay renderer receives two channels only:
 * - hud:tags -> { tags: [{ id, display, x, y, state, lines }] } with x/y as
 *   0..1 fractions of the game window (state: ready|looking|not_found|error,
 *   lines: info lines from the public citizen lookup),
 * - hud:widget-settings -> { enabled, fields, layout, anchor, gapPx }
 *   placement + field-picker settings broadcast by the main process.
 * No other main-process surface is exposed to the overlay window
 * (nodeIntegration false, contextIsolation true).
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sentryHud", {
  onTags: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:tags", (_event, payload) => callback(payload));
  },
  onWidgetSettings: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:widget-settings", (_event, payload) => callback(payload));
  },
});
