// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the control/settings window
 * (HUD-2 reader state, ticket 1413; HUD-3 contacts widget settings,
 * ticket 1414).
 *
 * Two surfaces, nothing else:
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
