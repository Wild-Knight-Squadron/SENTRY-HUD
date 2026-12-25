// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the overlay window (HUD-2, ticket
 * 1413; HUD-3 contacts widgets, ticket 1414; HUD-5 account status,
 * ticket 1416).
 *
 * The overlay renderer receives these channels only:
 * - hud:tags -> { tags: [{ id, display, x, y, state, lines }] } with x/y as
 *   0..1 fractions of the game window (state: ready|looking|not_found|error,
 *   lines: info lines from the public citizen lookup),
 * - hud:widget-settings -> { enabled, fields, layout, anchor, gapPx }
 *   placement + field-picker settings broadcast by the main process,
 * - hud:mode -> "play" | "interact" (HUD-4, ticket 1415): the overlay
 *   window's mode; the renderer shows/hides the interact-mode chrome and
 *   asks the main process to leave interact mode (Done / Esc) via
 *   sentryHud.exitInteract().
 * - hud:account -> { method, signedIn, handle } (HUD-5, ticket 1416):
 *   the renderer-safe account state (never a token or key) broadcast by
 *   the main process on sign-in / sign-out. The overlay only shows the
 *   account status; the sign-in actions live in the control window.
 * No other main-process surface is exposed to the overlay window
 * (nodeIntegration false, contextIsolation true).
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

// In-overlay citizen/org lookup bridge (exposed before sentryHud).
contextBridge.exposeInMainWorld("sentryHudLookup", {
  onResult: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:lookup-result", (_event, payload) => callback(payload));
  },
  onAccount: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:lookup-account", (_event, payload) => callback(payload));
  },
  search: (query, type) => ipcRenderer.invoke("lookup:search", { query, type }),
  resolve: (query, kind) => ipcRenderer.invoke("lookup:resolve", { query, kind }),
  addContact: (target) => ipcRenderer.invoke("lookup:add-contact", target),
  report: (target) => ipcRenderer.invoke("lookup:report", target),
  close: () => ipcRenderer.invoke("lookup:close"),
});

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
  // v0.1.6 (issue #27): expand/collapse and column sort for one list.
  setListTableView: (change) => ipcRenderer.invoke("contact-lists:table-view", change),
  // HUD-5 (ticket 1416): the account status channel. Read-only in the
  // overlay: the sign-in actions stay in the control window.
  onAccount: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:account", (_event, payload) => callback(payload));
  },
  // The device-code user + verification display while a NAVCOM-ID
  // sign-in runs (never a token, pickup or poll value); empty clears it.
  onDeviceSignIn: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:device-signin", (_event, payload) => callback(payload));
  },
  // HUD-6 (ticket 1417): open the reputation report window for one
  // confirmed contact target { type, id, display }. The report window is
  // a step-4 auxiliary window (invisible outside interact mode); the
  // credential never passes through this bridge.
  openReport: (target) => ipcRenderer.invoke("rep:open-report", target),
  // HUD-7 (ticket 1418): open the citizen/org lookup window (a step-4
  // auxiliary window: invisible outside interact mode). All lookups go
  // through the main process; the overlay renderer does no network.
  openLookup: () => ipcRenderer.invoke("lookup:open"),
  // v0.1.6 (issue #29): open the in-overlay SENTRY profile viewer for one
  // target { kind, id } (a name tag or list-row click in interact mode).
  // The main process validates it and refuses outside interact mode; the
  // profile window is a step-4 auxiliary window and does every network call.
  openProfile: (target) => ipcRenderer.invoke("profile:open", target),
  // GitHub issue #14: ask the main process to take keyboard focus for the
  // overlay window. The in-page field focus alone is not enough when the
  // mode was entered from the control window (the control window keeps
  // keyboard focus on some compositors); the main process re-activates the
  // overlay window (interact mode only). The main process validates it.
  requestOverlayKeyboard: () => ipcRenderer.invoke("hud:overlay-keyboard"),
  // HUD-8 (ticket 1419): the filtered contact lists payload channel
  // (hud:contact-lists): one entry per shown list, built in the main
  // process from the contacts book + the public lookups. The renderer
  // never does network and never sees a token or key.
  onContactLists: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:contact-lists", (_event, payload) => callback(payload));
  },
});
