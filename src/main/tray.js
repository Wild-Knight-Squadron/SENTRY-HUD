// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY HUD tray icon.
 *
 * Every running HUD instance puts one icon in the system tray so the user
 * can see that a copy is running, including an older copy left in the
 * background. The tooltip and the menu header show the version of THAT
 * instance ("SENTRY HUD 0.1.3"), so two copies of different versions can be
 * told apart. The menu can show that instance's control window or quit
 * that instance only.
 *
 * Linux: Electron's Tray uses the StatusNotifierItem (D-Bus) protocol.
 * KDE Plasma shows StatusNotifier items natively. Desktops that only have
 * the old XEmbed tray and no StatusNotifier host will not show the icon.
 *
 * The tray is best effort: if it cannot be created (no tray host, missing
 * icon, platform error) the app still starts normally.
 *
 * All Electron objects are injected so the wiring can be unit tested
 * without a display.
 */

"use strict";

const path = require("path");

const TRAY_ICON_FILE = path.join(__dirname, "assets", "tray-icon.png");

function trayLabel(version) {
  const v = String(version == null ? "" : version).trim();
  return v ? "SENTRY HUD " + v : "SENTRY HUD";
}

function trayTooltip(version, pid) {
  const label = trayLabel(version);
  const p = Number(pid);
  return Number.isInteger(p) && p > 0 ? label + " (process " + p + ")" : label;
}

function trayMenuTemplate(version, pid, actions) {
  const a = actions || {};
  const call = (fn) => () => { try { if (typeof fn === "function") fn(); } catch { /* never crash from the menu */ } };
  return [
    { label: trayTooltip(version, pid), enabled: false },
    { type: "separator" },
    { label: "Show control window", click: call(a.showControlWindow) },
    { type: "separator" },
    { label: "Quit " + trayLabel(version), click: call(a.quit) },
  ];
}

function loadTrayIcon(nativeImage, iconPath) {
  const file = iconPath || TRAY_ICON_FILE;
  if (!nativeImage || typeof nativeImage.createFromPath !== "function") return null;
  const img = nativeImage.createFromPath(file);
  if (!img || (typeof img.isEmpty === "function" && img.isEmpty())) return null;
  return img;
}

/*
 * deps: {
 *   Tray, Menu, nativeImage,   // from require("electron")
 *   version,                  // app.getVersion()
 *   pid,                      // process.pid (optional; tells identical versions apart)
 *   platform,                 // process.platform (optional)
 *   iconPath,                 // optional override
 *   showControlWindow(),      // show/focus this instance's control window
 *   quit(),                   // quit this instance
 *   log(msg),                 // optional logger
 * }
 * Returns { ok: true, tray, label } or { ok: false, reason }. Never throws.
 */
function createHudTray(deps) {
  const d = deps || {};
  const log = typeof d.log === "function" ? d.log : () => {};
  try {
    if (typeof d.Tray !== "function") return { ok: false, reason: "tray-unavailable" };
    const icon = loadTrayIcon(d.nativeImage, d.iconPath);
    if (!icon) {
      log("tray icon image missing; starting without a tray icon");
      return { ok: false, reason: "icon-missing" };
    }
    const tray = new d.Tray(icon);
    if (!tray) return { ok: false, reason: "tray-not-created" };
    const label = trayLabel(d.version);
    try { if (typeof tray.setToolTip === "function") tray.setToolTip(trayTooltip(d.version, d.pid)); } catch { /* optional */ }
    try { if (typeof tray.setTitle === "function" && d.platform === "darwin") tray.setTitle(label); } catch { /* optional */ }
    const template = trayMenuTemplate(d.version, d.pid, {
      showControlWindow: d.showControlWindow,
      quit: d.quit,
    });
    if (d.Menu && typeof d.Menu.buildFromTemplate === "function" && typeof tray.setContextMenu === "function") {
      try { tray.setContextMenu(d.Menu.buildFromTemplate(template)); } catch (err) {
        log("tray menu failed: " + (err && err.message));
      }
    }
    // Left click / activate: bring this instance's control window up.
    if (typeof tray.on === "function") {
      const show = () => { try { if (typeof d.showControlWindow === "function") d.showControlWindow(); } catch { /* ignore */ } };
      try { tray.on("click", show); } catch { /* optional */ }
      try { tray.on("double-click", show); } catch { /* optional */ }
    }
    log("tray icon created: " + trayTooltip(d.version, d.pid));
    return { ok: true, tray, label, template };
  } catch (err) {
    log("tray icon could not be created; continuing without it: " + (err && err.message));
    return { ok: false, reason: String((err && err.message) || err) };
  }
}

function destroyHudTray(tray) {
  try {
    if (tray && typeof tray.destroy === "function" && !(typeof tray.isDestroyed === "function" && tray.isDestroyed())) {
      tray.destroy();
    }
  } catch { /* never crash the quit */ }
}

module.exports = {
  TRAY_ICON_FILE,
  trayLabel,
  trayTooltip,
  trayMenuTemplate,
  loadTrayIcon,
  createHudTray,
  destroyHudTray,
};
