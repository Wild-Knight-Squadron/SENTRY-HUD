// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the control/settings window
 * (HUD-2 reader state, ticket 1413; HUD-3 contacts widget settings,
 * ticket 1414).
 *
 * Two surfaces, nothing else:
 * - sentryHud (reader state): onReaderState(cb) subscribes to
 *   hud:reader-state -> { readerEnabled, readerUnloaded, delayMs, state,
 *   notice }; getReaderState() asks for the current state once.
 * - sentryHudSettings (contacts widgets): get() -> current settings
 *   payload, set(patch) -> persists + returns the new payload, reset() ->
 *   defaults (field picker reset), getFieldCatalog() -> the field picker
 *   catalog.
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
});

contextBridge.exposeInMainWorld("sentryHudSettings", {
  get: () => ipcRenderer.invoke("widget-settings:get"),
  set: (patch) => ipcRenderer.invoke("widget-settings:set", patch),
  reset: () => ipcRenderer.invoke("widget-settings:reset"),
  getFieldCatalog: () => ipcRenderer.invoke("widget-field-catalog"),
});
