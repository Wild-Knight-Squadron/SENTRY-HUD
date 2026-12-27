// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the control/settings window.
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sentryHud", {
  onReaderState: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:reader-state", (_event, payload) => callback(payload));
  },
  getReaderState: () => ipcRenderer.invoke("reader:state"),
  setReaderEnabled: (enabled) => ipcRenderer.invoke("reader:set-enabled", Boolean(enabled)),
  retryCapture: () => ipcRenderer.invoke("reader:retry-capture"),
  setMode: (mode) => ipcRenderer.invoke("hud:set-mode", mode),
  onMode: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:mode", (_event, mode) => callback(mode));
  },
  getOverlayStatus: () => ipcRenderer.invoke("hud:overlay-status"),
  onOverlayStatus: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:overlay-status", (_event, payload) => callback(payload));
  },
  setKeepOverlayVisible: (enabled) => ipcRenderer.invoke("hud:set-keep-visible", Boolean(enabled)),
});

contextBridge.exposeInMainWorld("sentryHudSettings", {
  get: () => ipcRenderer.invoke("widget-settings:get"),
  set: (patch) => ipcRenderer.invoke("widget-settings:set", patch),
  reset: () => ipcRenderer.invoke("widget-settings:reset"),
  getFieldCatalog: () => ipcRenderer.invoke("widget-field-catalog"),
});

// Issue #43: the overlay layout block (name-tag offset/scale + list widget
// sizes) edited in the control window's Overlay Layout editor.
contextBridge.exposeInMainWorld("sentryHudOverlayLayout", {
  get: () => ipcRenderer.invoke("overlay-layout:get"),
  set: (patch) => ipcRenderer.invoke("overlay-layout:set", patch),
  reset: () => ipcRenderer.invoke("overlay-layout:reset"),
  moveWidget: (entry) => ipcRenderer.invoke("hud:widget-move", entry),
  // Issue #43: the editor also reads the widget settings (name-tag layout,
  // anchor, gap, avatar toggles) and the arranged positions book so the
  // live demonstration matches the real overlay exactly.
  widgetSettings: () => ipcRenderer.invoke("widget-settings:get"),
  lists: () => ipcRenderer.invoke("contact-lists:get"),
  positions: () => ipcRenderer.invoke("widget-positions:get"),
});

contextBridge.exposeInMainWorld("sentryHudLists", {
  get: () => ipcRenderer.invoke("contact-lists:get"),
  book: () => ipcRenderer.invoke("contact-lists:book"),
  catalog: () => ipcRenderer.invoke("contact-lists:catalog"),
  set: (book) => ipcRenderer.invoke("contact-lists:set", book),
  refresh: () => ipcRenderer.invoke("contact-lists:refresh"),
  groupOptionsGet: () => ipcRenderer.invoke("grouped-lists:options-get"),
  groupOptionsSet: (opts) => ipcRenderer.invoke("grouped-lists:options-set", opts),
});

contextBridge.exposeInMainWorld("sentryHudObserved", {
  get: () => ipcRenderer.invoke("observed-players:get"),
  clear: () => ipcRenderer.invoke("observed-players:clear"),
  refresh: () => ipcRenderer.invoke("observed-players:refresh"),
  setColumns: (change) => ipcRenderer.invoke("observed-players:columns-set", change),
  onUpdate: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:observed-players", (_event, payload) => callback(payload));
  },
});

contextBridge.exposeInMainWorld("sentryHudUpdates", {
  check: () => ipcRenderer.invoke("updates:check"),
  openRelease: (url) => ipcRenderer.invoke("updates:open-release", String(url == null ? "" : url)),
});

contextBridge.exposeInMainWorld("sentryHudAccount", {
  status: () => ipcRenderer.invoke("account:status"),
  signInNavcom: () => ipcRenderer.invoke("account:signin-navcom"),
  signInApiKey: (key) => ipcRenderer.invoke("account:signin-api-key", String(key == null ? "" : key)),
  signOut: () => ipcRenderer.invoke("account:signout"),
  cancelSignIn: () => ipcRenderer.invoke("account:cancel-signin"),
  openVerification: () => ipcRenderer.invoke("account:open-verification"),
  copyText: (text) => ipcRenderer.invoke("account:copy-text", String(text == null ? "" : text)),
  onAccount: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:account", (_event, payload) => callback(payload));
  },
  onDeviceSignIn: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:device-signin", (_event, payload) => callback(payload));
  },
});
