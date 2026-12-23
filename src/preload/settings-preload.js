// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the control/settings window
 * (HUD-3, ticket 1414).
 *
 * Exposes only the contacts widget settings surface:
 * - sentryHudSettings.get() -> current settings payload,
 * - sentryHudSettings.set(patch) -> persists + returns the new payload,
 * - sentryHudSettings.reset() -> defaults (field picker reset),
 * - sentryHudSettings.onFieldCatalog(cb) -> the field picker catalog.
 * No other main-process surface is exposed (nodeIntegration false,
 * contextIsolation true, sandbox true).
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sentryHudSettings", {
  get: () => ipcRenderer.invoke("widget-settings:get"),
  set: (patch) => ipcRenderer.invoke("widget-settings:set", patch),
  reset: () => ipcRenderer.invoke("widget-settings:reset"),
  getFieldCatalog: () => ipcRenderer.invoke("widget-field-catalog"),
});
