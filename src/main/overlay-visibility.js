// SPDX-License-Identifier: GPL-3.0-only
/*
 * Pure helpers for SENTRY-HUD overlay visibility (HUD-13, issue #13).
 *
 * Electron-free. The rule in one sentence: the overlay shows only when
 * Star Citizen is actually detected, when interact mode is on, or when the
 * persisted "Keep overlay visible even when Star Citizen is not detected"
 * option is on. Keeping the overlay visible is a persisted setting (it
 * survives restarts); game detection is never persisted.
 *
 * Before this module the visibility rule lived inline in main.js three
 * times with a stale-state hazard at startup (the window loaded before the
 * first game check and a process-only detection could attach it to the
 * whole display while the game was still booting) and the keep-visible
 * option was in-memory only (unchecked every launch).
 *
 * Review corrections 2-4 (issue #13): a process-only detection row must not
 * be rejected outright either. On KDE Wayland the window list (wmctrl)
 * cannot see the game window, so a RUNNING Star Citizen session is detected
 * only as the process-only row. The follow poll never calls getSources and
 * never opens a capture of its own (a getSources call on Wayland opens a
 * new ScreenCast portal session - the repeating prompt of issue #9). The
 * row is judged by evidence that does NOT need a capture or a prompt:
 *
 *   - A kept-alive capture stream that was opened and has NOT ended proves
 *     the window is there (the user approved the share and the track is
 *     still live), no matter whether reader rounds run. This also covers a
 *     cancelled portal prompt: if the prompt was cancelled there is no
 *     stream, and the next rule applies.
 *   - A failed grab through the stream (the window went away) proves the
 *     window is gone.
 *   - The game process exiting (no row at all) proves the game is gone.
 *   - The gone proof is ONE-WAY (correction 5): once proved, the window
 *     stays gone until a fresh successful grab or a new approved kept-alive
 *     stream proves it is BACK. Stopping the reader, stopping reader rounds
 *     or stopping the capture stream never clears it, so a leftover process
 *     with no game window keeps the overlay hidden even when the reader is
 *     toggled afterwards.
 *
 *   With NO stream evidence either way (reader off, never approved, prompt
 *   cancelled) and NO earlier gone proof there is no signal that separates a
 *   RUNNING game from a leftover/booting/shutting-down process without a
 *   capture. That is stated in the hand-in: the HUD prefers NOT to hide a
 *   running game, so the process-only row counts as on screen (documented
 *   trade-off, same as the pre-ticket behavior). The trade-off does NOT
 *   apply once a gone proof exists: the ended-track report, the process-exit
 *   path and a failed grab keep the overlay hidden even when the reader is
 *   later turned off, until a fresh approved capture proves the window is
 *   back.
 *
 * Row geometry alone is NOT a signal: the process-only row carries the
 * primary-display bounds by construction.
 */

"use strict";

const KEEP_VISIBLE_KEY = "***";

// Only a real boolean persists; anything else is off (never guess).
function normalizeKeepOverlayVisible(value) {
  return value === true;
}

// Pure visibility rule shared by every call site:
//   show = gameDetected || interactMode || keepOverlayVisible
// A missing gameDetected is false (never show on unknown state).
function overlayShouldShow(options) {
  const o = options && typeof options === "object" ? options : {};
  const gameDetected = o.gameDetected === true;
  const interact = o.interact === true;
  const keep = normalizeKeepOverlayVisible(o.keepVisible);
  return gameDetected || interact || keep;
}

// Whether a detection row names a process-only fallback rather than a real
// matched game window. On Wayland the window list cannot see the game
// window, so the poll falls back to the StarCitizen.exe process existing
// (/proc). Those rows carry via "proc"/"proc-wayland" and the marker id
// "wayland-proc".
function isProcessOnlyRow(row) {
  if (!row || typeof row !== "object") return false;
  const via = String(row.via || "");
  if (via === "proc" || via === "proc-wayland") return true;
  return String(row.id || "") === "wayland-proc";
}

// How long a successful grab of the game window source counts as positive
// "the window is on screen" evidence. It must outlive the slowest reader
// backoff (the supervisor caps rounds at READER_BACKOFF_CAP_MS = 10 s), so a
// still screen never lets the stamp go stale between rounds and blink the
// overlay off. It is NOT the only signal: a live, un-ended kept-alive stream
// keeps the row on screen on its own, and a failed grab / ended track /
// process exit clears it immediately.
const LIVENESS_FRESH_MS = 15000;

// Whether a liveness timestamp is still fresh (within LIVENESS_FRESH_MS of
// now). A missing/invalid timestamp is never fresh; a future timestamp is
// treated as fresh (clock skew, never a false hide).
function livenessIsFresh(liveAt, now) {
  const at = Number(liveAt);
  const t = Number(now);
  if (!Number.isFinite(at) || !Number.isFinite(t)) return false;
  if (t - at > LIVENESS_FRESH_MS) return false;
  return true;
}

// Positive on-screen verdict for a process-only row.
//   provenGone === true: a signal PROVES the game window is gone - the
//   kept-alive stream's track ended (hud:capture-stream-ended) or a grab
//   through the stream failed. Hidden until a fresh approved capture proves
//   the window is back (a successful grab clears the flags).
//   streamLive === true: a kept-alive capture stream was opened for the game
//   window source and has not ended. That proves the window is there, with
//   no capture listing or prompt of its own - the poll only reads the flag.
//   liveFrame: the timestamp (ms) of the last successful grab through that
//   stream (0 = no grab yet). A fresh stamp is positive evidence; it goes
//   stale after LIVENESS_FRESH_MS (longer than the slowest reader backoff).
//   With NO signal either way (reader off, never approved, prompt
//   cancelled) AND no earlier gone proof: no evidence either way. The HUD
//   must not hide a running game it cannot prove otherwise, so the row
//   counts (documented trade-off - a leftover/booting/shutdown process with
//   no window cannot be told apart on Wayland without a capture). The
//   trade-off does NOT apply once provenGone is set: the ended-track report,
//   the process-exit path and a failed grab keep the overlay hidden even
//   when the reader is later turned off, until a fresh approved capture
//   proves the window is back.
function processRowIsOnScreen(row, opts) {
  if (!row || typeof row !== "object") return false;
  const o = opts && typeof opts === "object" ? opts : {};
  if (o.provenGone === true) return false;
  if (o.streamLive === true) return true;
  if (livenessIsFresh(o.liveFrame, Date.now())) return true;
  return true; // no evidence either way: never hide a possibly-running game
}

// Whether a detected game window row counts as "game running" (and the
// overlay may show for it).
// - A real matched window (wmctrl/xprop) is on screen unless it explicitly
//   reports hidden (minimized/withdrawn).
// - A process-only row (Wayland /proc fallback) is judged by the evidence
//   above: an ended track or a failed grab (provenGone) proves the window is
//   gone; a live stream or a fresh grab proves it is there; with no signal
//   the row counts (see processRowIsOnScreen).
function gameRowIsOnScreen(row, opts) {
  if (!row || typeof row !== "object") return false;
  if (isProcessOnlyRow(row)) {
    return processRowIsOnScreen(row, opts);
  }
  const hidden = row.hidden === true || String(row.state || "") === "hidden";
  if (hidden) return false;
  return true;
}

module.exports = {
  KEEP_VISIBLE_KEY,
  LIVENESS_FRESH_MS,
  normalizeKeepOverlayVisible,
  overlayShouldShow,
  isProcessOnlyRow,
  livenessIsFresh,
  processRowIsOnScreen,
  gameRowIsOnScreen,
};