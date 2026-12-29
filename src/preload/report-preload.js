// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: narrow preload bridge for the reputation report window
 * (HUD-6, ticket 1417).
 *
 * The report window receives these channels only:
 * - hud:report-catalog -> { tags, available, reason }: the tag catalog
 *   (from the contract's catalog route or the frozen fallback) plus the
 *   feature-availability state (flag off -> report actions disabled),
 * - hud:report-account -> { method, signedIn, handle }: the renderer-safe
 *   account state (never a token or key),
 * - hud:report-result -> { ok, state, message }: the outcome of one submit
 *   attempt (success, sign-in prompt, validation, rate limit, unavailable).
 *
 * It may call these actions only:
 * - sentryHudReport.submit(form) -> the main process submits one report
 *   (the credential stays in the main process; the renderer never sees it),
 * - sentryHudReport.withdraw() -> withdraw the viewer's own existing entry
 *   on the pending target (issue #74; no tags, no score),
 * - sentryHudReport.setAnonymous({ anonymous }) -> switch the viewer's own
 *   existing entry between named and anonymous (issue #74),
 * - sentryHudReport.cancel() -> close/cancel the pending report.
 *
 * The main process may also push hud:report-existing -> { entryId,
 * anonymous, tags }: the viewer's own entry on the pending target, if any
 * (issue #74). It carries NO score - a legacy entry's stored number is
 * never forwarded to the window.
 *
 * hud:report-reset -> {}: the report window is being reused for another
 * target or the account changed (issue #74 review fix). The renderer
 * clears everything the previous report left behind: the management
 * section and any tags prefilled from the previous report.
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
  onExistingReport: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:report-existing", (_event, payload) => callback(payload));
  },
  onResetReport: (callback) => {
    if (typeof callback !== "function") return;
    ipcRenderer.on("hud:report-reset", (_event) => callback({}));
  },
  submit: (form) => ipcRenderer.invoke("rep:submit", form),
  withdraw: (opts) => ipcRenderer.invoke("rep:withdraw-entry", opts && typeof opts === "object" ? { entryId: String(opts.entryId == null ? "" : opts.entryId) } : {}),
  setAnonymous: (opts) => ipcRenderer.invoke("rep:set-anonymous", opts && typeof opts === "object" ? { entryId: String(opts.entryId == null ? "" : opts.entryId), anonymous: opts.anonymous === true } : { anonymous: false }),
  cancel: () => ipcRenderer.invoke("rep:cancel"),
});