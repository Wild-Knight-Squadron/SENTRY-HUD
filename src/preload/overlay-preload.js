// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the overlay window (HUD-2, ticket
 * 1413; HUD-3 contacts widgets, ticket 1414).
 *
 * The overlay renderer receives three channels only:
 * - hud:tags -> { tags: [{ id, display, x, y, state, lines }] } with x/y as
 *   0..1 fractions of the game window (state: ready|looking|not_found|error,
 *   lines: info lines from the public citizen lookup),
 * - hud:widget-settings -> { enabled, fields, layout, anchor, gapPx }
 *   placement + field-picker settings broadcast by the main process,
 * - hud:mode -> "play" | "interact" (HUD-4, ticket 1415): the overlay
 *   window's mode; the renderer shows/hides the interact-mode chrome and
 *   asks the main process to leave interact mode (Done / Esc) via
 *   sentryHud.exitInteract().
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
  // HUD-4: the mode channel (play/interact) and the leave-interact action
  // (Done button / Esc) routed through the main process.
  onMode: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:mode", (_event, payload) => callback(payload));
  },
  exitInteract: () => ipcRenderer.invoke("hud:exit-interact"),
  // HUD-4 correction: report one dragged contacts-widget position to the
  // main process (interact mode only; the window is click-through outside
  // it, so no drag can reach the renderer there). The payload is
  // { id, x, y } with 0..1 fractions of the game window.
  moveWidget: (entry) => ipcRenderer.invoke("hud:widget-move", entry),
});
