// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the citizen/org lookup window
 * (HUD-7, ticket 1418).
 *
 * The lookup window receives these channels only:
 * - hud:lookup-result -> { query, kind, state, rows, target, message }:
 *   one resolved answer (citizen or org) or a search results list, already
 *   shaped for display by the main process (the renderer does no network),
 * - hud:lookup-account -> { method, signedIn, handle }: the renderer-safe
 *   account state (never a token or key),
 * - hud:lookup-focus (issue #22): focus the query field when the window is
 *   shown or restored in interact mode (the window is created focusable:true
 *   from birth, so KWin Wayland grants it real keyboard focus).
 *
 * It may call these actions only:
 * - sentryHudLookup.search(query, type) -> public search results,
 * - sentryHudLookup.resolve(query, kind) -> one citizen/org answer,
 * - sentryHudLookup.addContact(target) -> save one contact locally,
 * - sentryHudLookup.report(target) -> open the reputation report window
 *   (step 6) for the answer,
 * - sentryHudLookup.close() -> hide the window.
 *
 * No other main-process surface is exposed to this window (nodeIntegration
 * false, contextIsolation true, sandbox true).
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sentryHudLookup", {
  onResult: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:lookup-result", (_event, payload) => callback(payload));
  },
  onAccount: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:lookup-account", (_event, payload) => callback(payload));
  },
  // Issue #22: the main process tells the window to focus its query field
  // when it is shown or restored in interact mode.
  onFocusRequest: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:lookup-focus", (_event) => callback());
  },
  search: (query, type) => ipcRenderer.invoke("lookup:search", { query, type }),
  resolve: (query, kind) => ipcRenderer.invoke("lookup:resolve", { query, kind }),
  addContact: (target) => ipcRenderer.invoke("lookup:add-contact", target),
  report: (target) => ipcRenderer.invoke("lookup:report", target),
  close: () => ipcRenderer.invoke("lookup:close"),
});
