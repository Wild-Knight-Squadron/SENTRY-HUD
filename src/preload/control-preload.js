// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the control window (HUD-2, ticket
 * 1413).
 *
 * The control/settings window receives the reader state (including the
 * exclusive-fullscreen notice) over one channel only:
 * hud:reader-state -> { readerEnabled, readerUnloaded, delayMs, state,
 * notice }. It can also ask for the current state once with
 * sentryHud.getReaderState(). No other main-process surface is exposed to
 * the control window (nodeIntegration false, contextIsolation true).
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