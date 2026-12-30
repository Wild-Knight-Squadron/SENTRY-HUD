// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the reputation report window
 * (HUD-6, ticket 1417).
 *
 * The report window receives these channels only:
 * - hud:report-catalog -> { tags, available, reason }: the tag catalog
 *   (from the contract's catalog route or the frozen fallback) plus the
 *   feature-availability state (flag off -> report actions disabled).
 *   Each tag carries tag_id, kind, label, polarity and a validated
 *   plain-text description for conduct tags (null for playstyle tags and
 *   unknown ids); the description never carries markup and the renderer
 *   renders it as a text node.
 * - hud:report-account -> { method, signedIn, handle }: the renderer-safe
 *   account state (never a token or key),
 * - hud:report-result -> { ok, state, message }: the outcome of one submit
 *   attempt (success, sign-in prompt, validation, rate limit, unavailable).
 *
 * It may call these actions only:
 * - sentryHudReport.submit(form) -> the main process submits one report
 *   (the credential stays in the main process; the renderer never sees it),
 * - sentryHudReport.cancel() -> close/cancel the pending report.
 *
 * No other main-process surface is exposed to this window (nodeIntegration
 * false, contextIsolation true, sandbox true).
 */

"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sentryHudReport", {
  onCatalog: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:report-catalog", (_event, payload) => callback(payload));
  },
  onAccount: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:report-account", (_event, payload) => callback(payload));
  },
  onResult: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:report-result", (_event, payload) => callback(payload));
  },
  submit: (form) => ipcRenderer.invoke("rep:submit", form),
  cancel: () => ipcRenderer.invoke("rep:cancel"),
});