// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: remembered window pick (GitHub issue #16).
 *
 * Pure CommonJS module, no Electron. The HUD must ask the desktop to pick
 * the Star Citizen window ONCE and remember it across HUD and game
 * relaunches, instead of re-prompting (the Wayland ScreenCast portal opens
 * a dialog for every capture that needs approval).
 *
 * What is stored is a MATCH KEY only, not a capture token:
 *   { name, id, rememberedAt }
 * - name: the window title (or the Wayland portal display name) of the
 *   window the user approved, lowercased for matching.
 * - id: the desktop-capturer source id it was approved with. Used ONLY as
 *   a fast-path hint while it still appears in the source list; a stale
 *   id is always ignored and the pick falls back to the name match.
 *
 * The id is NEVER used to open a capture stream directly: only sources
 * returned by the current list call are capturable (that is what keeps the
 * "never capture the whole desktop" rule - a remembered screen: id can
 * never match). Restoring a pick skips the chooser when the desktop's own
 * saved screen-share permission still grants it (the portal remembers);
 * when the permission is gone or refused, the chooser asks again and the
 * normal cancel guard takes over (never a prompt loop).
 */

"use strict";

// One remembered pick. Returns { name, id, rememberedAt } or null.
function normalizeRememberedWindow(entry) {
  const e = entry && typeof entry === "object" ? entry : {};
  const name = String(e.name == null ? "" : e.name).trim().toLowerCase().slice(0, 120);
  if (!name) return null;
  const id = String(e.id == null ? "" : e.id).trim().slice(0, 160);
  if (/^screen:/i.test(id)) return null; // whole desktop is never acceptable
  const rememberedAt = Number.isFinite(Number(e.rememberedAt)) ? Number(e.rememberedAt) : 0;
  return { name, id, rememberedAt };
}

// The stored pick or null (garbage/junk falls back to null: the HUD then
// asks once, the normal behavior).
function normalizeRemembered(raw) {
  return normalizeRememberedWindow(raw);
}

// Find the source row matching a remembered pick among current sources.
// Prefers the remembered source id when it still exists, else falls back
// to a window source whose name matches (case-insensitive, trimmed).
// Returns the source row or null. Whole-desktop ("screen:") rows are
// never returned, even when a remembered pick somehow carried one.
function findMatchedSource(sources, remembered) {
  const rows = Array.isArray(sources) ? sources : [];
  const pick = normalizeRemembered(remembered);
  if (!pick) return null;
  const idOk = rows.filter((row) => row && typeof row === "object" && !/^screen:/i.test(String(row.id || "")));
  if (pick.id) {
    const byId = idOk.find((row) => String(row.id || "") === pick.id);
    if (byId) return byId;
  }
  return idOk.find((row) => String(row.name == null ? "" : row.name).trim().toLowerCase() === pick.name) || null;
}

module.exports = {
  normalizeRemembered,
  normalizeRememberedWindow,
  findMatchedSource,
};
