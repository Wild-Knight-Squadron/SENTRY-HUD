// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the hidden capture-host window
 * (HUD-13 review correction 3, issue #13).
 *
 * The capture host page runs with contextIsolation true and sandbox true,
 * so it needs a bridge to tell the main process that the kept-alive capture
 * stream ended (the user stopped sharing through the portal, or the
 * captured window went away). That is a ONE-WAY, single-purpose signal:
 * only the source id may cross, and nothing is invoked back into the page.
 * The main process treats an ended track as "the game window is gone": the
 * process-only detection row stops counting as on screen and the overlay
 * hides (HUD-13). No other surface is exposed here.
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("__sentryCaptureEnded", (sourceId) => {
  const id = typeof sourceId === "string" ? sourceId : "";
  if (!id || id.length > 256) return;
  ipcRenderer.send("hud:capture-stream-ended", id);
});