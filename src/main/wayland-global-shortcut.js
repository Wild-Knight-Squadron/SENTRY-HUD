// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: Linux Wayland GlobalShortcuts portal bridge.
 *
 * Electron 31's globalShortcut.register() uses an X11 grab that KWin on
 * Wayland does not deliver while fullscreen Star Citizen has focus. This
 * module spawns a lightweight Python3 Gio.DBus helper talking to
 * org.freedesktop.portal.GlobalShortcuts so Ctrl+Shift+S works globally on
 * KDE Plasma Wayland (and other portals implementing GlobalShortcuts).
 *
 * Pure helpers (parseHelperLine, formatShortcutStatus) are exported for
 * unit tests without needing a live D-Bus session.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const HELPER_PATH = path.join(__dirname, "wayland-shortcut-helper.py");

function parseHelperLine(line) {
  const s = String(line == null ? "" : line).trim();
  if (!s || s[0] !== "{") return null;
  try {
    const parsed = JSON.parse(s);
    if (!parsed || typeof parsed !== "object" || typeof parsed.type !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

function formatShortcutStatus(info) {
  const s = info && typeof info === "object" ? info : {};
  if (s.portalBound) {
    const trig = String(s.portalTrigger || "Ctrl+Shift+S").trim() || "Ctrl+Shift+S";
    return {
      backend: "wayland-portal",
      active: true,
      trigger: trig,
      detail: trig + " active via Wayland GlobalShortcuts portal.",
    };
  }
  if (s.x11Registered) {
    if (s.isWayland) {
      return {
        backend: "x11-on-wayland",
        active: true,
        trigger: "Ctrl+Shift+S",
        detail: "Ctrl+Shift+S registered via X11 grab (Wayland may block it while Star Citizen is focused; use the portal or the button below).",
      };
    }
    return {
      backend: "global",
      active: true,
      trigger: "Ctrl+Shift+S",
      detail: "Ctrl+Shift+S active.",
    };
  }
  if (s.x11InUse) {
    return {
      backend: "in-use",
      active: false,
      trigger: "Ctrl+Shift+S",
      detail: "Ctrl+Shift+S is already in use by another app or an older SENTRY HUD instance. Close extra HUD instances or use Toggle Interact Mode below.",
    };
  }
  return {
    backend: "local-only",
    active: false,
    trigger: "Ctrl+Shift+S",
    detail: "Global Ctrl+Shift+S unavailable; press Ctrl+Shift+S while a HUD window is focused or use Toggle Interact Mode below.",
  };
}

function createWaylandGlobalShortcutClient(opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  const shortcutId = String(o.shortcutId || "interact-mode");
  const preferredTrigger = String(o.preferredTrigger || "CTRL+SHIFT+s");
  const description = String(o.description || "Toggle SENTRY HUD interact mode");
  const onActivate = typeof o.onActivate === "function" ? o.onActivate : () => {};
  const onStatus = typeof o.onStatus === "function" ? o.onStatus : () => {};
  const spawnImpl = typeof o.spawn === "function" ? o.spawn : spawn;
  const readScript = typeof o.readScript === "function"
    ? o.readScript
    : () => fs.readFileSync(HELPER_PATH, "utf8");

  let child = null;
  let stopped = false;
  let stdoutBuf = "";

  function start() {
    if (child || stopped) return false;
    let scriptText;
    try {
      scriptText = readScript();
    } catch (err) {
      onStatus({ ok: false, error: err && err.message ? err.message : "helper-missing" });
      return false;
    }
    try {
      // Pipe script over stdin so this works identically inside an AppImage's app.asar.
      child = spawnImpl("python3", ["-u", "-", shortcutId, preferredTrigger, description], {
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (err) {
      onStatus({ ok: false, error: err && err.message ? err.message : "spawn-failed" });
      child = null;
      return false;
    }
    if (child.stdin) {
      try {
        child.stdin.write(scriptText);
        child.stdin.end();
      } catch {
        /* ignore broken pipe */
      }
    }
    if (child.stdout && typeof child.stdout.on === "function") {
      child.stdout.on("data", (chunk) => {
        stdoutBuf += String(chunk || "");
        let idx = stdoutBuf.indexOf("\n");
        while (idx !== -1) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          const msg = parseHelperLine(line);
          if (msg) {
            if (msg.type === "activated" && (!msg.id || msg.id === shortcutId)) {
              onActivate(msg);
            } else if (msg.type === "bound") {
              onStatus({
                ok: Boolean(msg.ok),
                trigger: String(msg.trigger || ""),
                restored: Boolean(msg.restored),
                message: String(msg.message || ""),
              });
            } else if (msg.type === "error") {
              onStatus({ ok: false, error: String(msg.code || "error"), message: String(msg.message || "") });
            }
          }
          idx = stdoutBuf.indexOf("\n");
        }
      });
    }
    if (typeof child.on === "function") {
      child.on("error", (err) => {
        onStatus({ ok: false, error: err && err.message ? err.message : "child-error" });
        child = null;
      });
      child.on("exit", () => {
        child = null;
      });
    }
    return true;
  }

  function stop() {
    stopped = true;
    if (child) {
      try { child.kill("SIGTERM"); } catch { /* already exited */ }
      child = null;
    }
  }

  return { start, stop };
}

module.exports = {
  parseHelperLine,
  formatShortcutStatus,
  createWaylandGlobalShortcutClient,
};
