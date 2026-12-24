// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: Star Citizen window capture round (HUD-2, ticket 1413).
 *
 * The Electron surface (desktopCapturer) and the IRIS reader factory are
 * INJECTED, so plain node unit tests drive the real round logic with
 * synthetic sources and frames. Series hard rules honored: capture is of
 * the Star Citizen window only (never the whole desktop), no telemetry, no
 * game memory reads, no injection, no input into the game.
 *
 * Capture source rules (same as capture-policy.js):
 * - only window sources whose name identifies Star Citizen are acceptable;
 * - "screen:" rows (whole desktop) are never used;
 * - when no game window source exists, the round pauses (no frame).
 */

"use strict";

// List desktop-capturer sources. Window types only: whole-desktop rows are
// never requested here, and the policy rejects them anyway. Returns an
// array (possibly empty); a capturer failure yields [].
async function listCaptureSources(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const capturer = d.desktopCapturer;
  if (!capturer || typeof capturer.getSources !== "function") return [];
  let rows;
  try {
    rows = await capturer.getSources({
      types: ["window"],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    });
  } catch (err) {
    return [];
  }
  return Array.isArray(rows) ? rows : [];
}

// Grab one frame of the game window source as raw RGB24 bytes plus its
// dimensions. The frame is produced by the injected capturer surface: on
// X11/Windows the capture host runs getUserMedia on the source id; on
// Wayland it asks the portal via getDisplayMedia (the single share dialog,
// issue #16 v2) - and in both cases the frame is drawn from that same
// approved session to an OffscreenCanvas -> getImageData -> RGB24. Returns
// { bytes, width, height, label } (label = the picked window's name, "" if
// unknown) or null when the source cannot be captured (pause path, never a
// throw).
async function grabGameWindowFrame(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const sourceId = String(d.sourceId || "");
  if (!sourceId) return null;
  const grab = d.grabSourceFrame;
  if (typeof grab !== "function") return null;
  let frame;
  try {
    frame = await grab({ sourceId });
  } catch (err) {
    return null;
  }
  if (!frame || !(frame.bytes instanceof Uint8Array) || frame.bytes.length === 0) return null;
  const width = Number(frame.width);
  const height = Number(frame.height);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return null;
  if (frame.bytes.length !== width * height * 3) return null;
  return { bytes: frame.bytes, width, height, label: String(frame.label || "") };
}

module.exports = {
  listCaptureSources,
  grabGameWindowFrame,
};
