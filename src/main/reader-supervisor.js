// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: IRIS name-reader output pipeline (HUD-2, ticket 1413).
 *
 * Pure helpers, no Electron, so plain node can unit-test them.
 *
 * The reader itself is the wasm module in native/iris-wasm (finder-R9f +
 * reader-B2-x1, unmodified model files). This module decides:
 * - how frames from the Star Citizen window capture are fingerprinted, so
 *   the supervisor can back off when the picture is not changing;
 * - how a detect_and_read reply becomes confirmed names with positions,
 *   through the IRIS confirmation rules (src/renderer/iris-reader/confirm.js
 *   confirmFromTags, a byte-for-byte copy from SENTRY Overlay);
 * - what the supervisor state machine does on each capture round.
 *
 * Output contract to the overlay module (packages/sentry-overlay-ui):
 *   { id, display, x, y }  where x/y are 0..1 fractions of the game window.
 * The overlay module never calls reader code.
 */

"use strict";

const crypto = require("crypto");
const nameRules = require("../renderer/iris-reader/name-rules.js");
const isContactCode = typeof nameRules.isContactCode === "function" ? nameRules.isContactCode : () => false;

// Fingerprint one raw RGB24 frame (the capture path hands us exactly these
// bytes). A cheap hash of a sample of bytes keeps the check fast on 1080p
// frames; identical pictures hash identically, and the backoff only needs
// "same / different", not collision resistance.
function frameFingerprint(frameBytes, width, height) {
  if (!(frameBytes instanceof Uint8Array) || frameBytes.length === 0) return "";
  const step = Math.max(3, Math.floor(frameBytes.length / 4096) * 3);
  const hash = crypto.createHash("sha256");
  const sample = new Uint8Array(Math.ceil(frameBytes.length / step));
  let n = 0;
  for (let i = 0; i < frameBytes.length; i += step) {
    sample[n++] = frameBytes[i];
  }
  hash.update(sample.subarray(0, n));
  // Fold in the dimensions: a resize with an identical picture must count
  // as a change (the overlay must re-place the window).
  hash.update(Buffer.from(String(width) + "x" + String(height), "utf8"));
  return hash.digest("hex");
}

// Map one detect_and_read reply into the overlay module's tag shape.
// reply: { type: "result", items: [...] } from iris-worker.js.
// items entries carry { x, y, w, h, score, rows, name_top, dist_right } in
// frame pixels (native/iris-wasm/src/wasm.rs CandidateOut).
// Returns [{ id, display, x, y }] with x/y as 0..1 fractions; junk in the
// reply is dropped defensively, never throws.
function replyToOverlayTags(reply, frameWidth, frameHeight) {
  const out = [];
  if (!reply || reply.type !== "result" || !Array.isArray(reply.items)) return out;
  const w = Number(frameWidth);
  const h = Number(frameHeight);
  if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) return out;
  for (const item of reply.items) {
    const it = item && typeof item === "object" ? item : {};
    const name = String(it.name == null ? "" : it.name).trim();
    if (!name || isContactCode(name)) continue;
    const x = Number(it.x);
    const y = Number(it.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const fx = x / w;
    const fy = y / h;
    if (fx < 0 || fx > 1 || fy < 0 || fy > 1) continue;
    out.push({ id: name.toLowerCase(), display: name, x: fx, y: fy });
  }
  return out;
}

// Small supervisor state object the main process drives. Keeps:
// - the last frame fingerprint + unchanged-round count (backoff),
// - the confirmation state map (confirm.js PlateState per tag key),
// - the confirmed names to push to the overlay module (kept in the output
//   on every round while the plate is still being seen, issue #17).
// Pure logic; capture and reader calls are injected.
// Default on-screen callout hold window after a confirmed plate is missed
// on a changed frame (SENTRY-HUD-Source#24). Prevents single-frame OCR
// misses/flickers from wiping positional callouts while still clearing
// plates promptly once a player leaves the view.
const DEFAULT_HOLD_MS = 3500;
const POSITION_MATCH_RADIUS = 0.06;

function clamp01(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

// True when two handles are identical or differ by at most one character
// (single substitution/insertion/deletion), used to match a jittered read
// to an already-held plate at the same screen position.
function isNearHandle(a, b) {
  const sa = String(a || "").toLowerCase();
  const sb = String(b || "").toLowerCase();
  if (!sa || !sb) return false;
  if (sa === sb) return true;
  if (Math.abs(sa.length - sb.length) > 1) return false;
  if (sa.length === sb.length) {
    let diff = 0;
    for (let i = 0; i < sa.length; i += 1) {
      if (sa[i] !== sb[i]) diff += 1;
      if (diff > 1) return false;
    }
    return diff <= 1;
  }
  const shorter = sa.length < sb.length ? sa : sb;
  const longer = sa.length < sb.length ? sb : sa;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) { i += 1; j += 1; }
    else {
      diffs += 1;
      if (diffs > 1) return false;
      j += 1;
    }
  }
  return true;
}

// Issue #30: cap unchanged-frame backoff while any plate is still unconfirmed
// so a steady nameplate confirms in < 5s instead of waiting through 2s/4s/8s/10s.
const UNCONFIRMED_BACKOFF_CAP_MS = 1500;
const UNCONFIRMED_STALE_MS = 10000;

function createReaderSupervisor(deps) {
  const d = deps && typeof deps === "object" ? deps : {};
  const confirm = d.confirm;
  const policy = d.policy;
  const backoff = d.backoff;
  const holdMs = Number.isFinite(Number(d.holdMs)) && Number(d.holdMs) >= 0
    ? Number(d.holdMs)
    : DEFAULT_HOLD_MS;
  const isKnownCitizen = typeof d.isKnownCitizen === "function" ? d.isKnownCitizen : null;
  let lastFingerprint = "";
  let unchangedRounds = 0;
  let states = null;
  if (confirm && typeof confirm.createPlateStates === "function") {
    states = confirm.createPlateStates();
  } else if (d.states && typeof d.states.get === "function" && typeof d.states.set === "function") {
    states = d.states;
  } else {
    states = new Map();
  }
  // Per-plate callout hold table: id -> { id, display, x, y, lastSeenMs }.
  const heldPlates = new Map();
  let confirmed = [];

  function rebuildConfirmed() {
    confirmed = Array.from(heldPlates.values()).map((entry) => {
      // SENTRY-HUD-Source#50: additive plate box size (0..1 fractions).
      const out = { id: entry.id, display: entry.display, x: entry.x, y: entry.y };
      if (Number.isFinite(entry.w) && entry.w > 0) out.w = entry.w;
      if (Number.isFinite(entry.h) && entry.h > 0) out.h = entry.h;
      return out;
    });
  }

  function countUnconfirmed(nowMs) {
    if (!states || typeof states.values !== "function") return 0;
    let count = 0;
    for (const plate of states.values()) {
      if (!plate || plate.status !== "unconfirmed") continue;
      if (nowMs - (plate.lastReadMs || 0) <= UNCONFIRMED_STALE_MS) count += 1;
    }
    return count;
  }

  function reset() {
    lastFingerprint = "";
    unchangedRounds = 0;
    heldPlates.clear();
    confirmed = [];
    if (states && typeof states.clear === "function") states.clear();
  }

  // One capture round result. frameBytes: raw RGB24 | null (no frame).
  // reply: detect_and_read reply | null. frame: { width, height }.
  // Returns { delayMs, tags, stats, debug } where tags are confirmed/held
  // overlay tags.
  function round(frameBytes, reply, frame) {
    const nowMs = d.now ? d.now() : Date.now();
    const frameW = frame && Number.isFinite(frame.width) ? frame.width : 0;
    const frameH = frame && Number.isFinite(frame.height) ? frame.height : 0;
    if (!frameBytes || !frameW || !frameH) {
      unchangedRounds += 1;
      const delayMs = backoff ? backoff.backoffDelay(unchangedRounds, 1000, 10000) : 1000;
      return {
        delayMs,
        tags: [],
        stats: { confirmedRead: 0, heldCount: 0, sentCount: 0 },
        debug: { frameW, frameH, unchanged: true, delayMs, candidateCount: 0, readNamesCount: 0, unconfirmedCount: countUnconfirmed(nowMs), confirmedCount: 0 },
      };
    }
    const fp = frameFingerprint(frameBytes, frameW, frameH);
    const unchanged = fp === lastFingerprint;
    if (unchanged) {
      unchangedRounds += 1;
    } else {
      unchangedRounds = 0;
      lastFingerprint = fp;
    }
    // HUD fix (issue #17 + #24): an unchanged picture still shows every plate
    // that was seen on the last changed round, so keep their hold fresh and
    // keep them in the overlay output instead of blinking them off.
    if (unchangedRounds > 0) {
      for (const entry of heldPlates.values()) entry.lastSeenMs = nowMs;
    }

    const hadUnconfirmed = countUnconfirmed(nowMs) > 0;
    const hasFreshReply = Boolean(reply && reply.type === "result" && confirm && typeof confirm.confirmFromTags === "function");

    // Issue #30: when the picture is unchanged AND no plates are waiting to
    // confirm (or no fresh reply was supplied), skip confirmation and keep
    // already-confirmed names (#17 retention). When plates ARE still
    // unconfirmed and a fresh reply arrived, keep feeding confirmation so a
    // steady nameplate confirms within a few seconds.
    if (unchanged && (!hadUnconfirmed || !hasFreshReply)) {
      const rawDelay = backoff ? backoff.backoffDelay(unchangedRounds, 1000, 10000) : 1000;
      const delayMs = hadUnconfirmed ? Math.min(rawDelay, UNCONFIRMED_BACKOFF_CAP_MS) : rawDelay;
      return {
        delayMs,
        tags: confirmed.slice(),
        stats: { confirmedRead: 0, heldCount: confirmed.length, sentCount: confirmed.length },
        debug: { frameW, frameH, unchanged: true, delayMs, candidateCount: 0, readNamesCount: 0, unconfirmedCount: countUnconfirmed(nowMs), confirmedCount: confirmed.length },
      };
    }
    let confirmedRead = 0;
    let candidateCount = 0;
    let readNamesCount = 0;
    if (hasFreshReply) {
      const items = Array.isArray(reply.items) ? reply.items : [];
      candidateCount = items.length;
      const ocrTags = items
        .filter((it) => it && typeof it === "object")
        .map((it) => ({
          handle: String(it.name == null ? "" : it.name).trim(),
          x: Number(it.x) / Math.max(1, frameW),
          y: Number(it.y) / Math.max(1, frameH),
          w: Number(it.w) / Math.max(1, frameW),
          h: Number(it.h) / Math.max(1, frameH),
          frameMs: nowMs,
        }))
        .filter((t) => t.handle && !isContactCode(t.handle) && Number.isFinite(t.x) && Number.isFinite(t.y));
      readNamesCount = ocrTags.length;
      const results = confirm.confirmFromTags(ocrTags, states, policy, nowMs);
      // Issue #30: position-grouped single-character flicker consensus across
      // sibling unconfirmed plates at the same screen location.
      if (typeof confirm.confirmNearMatchConsensus === "function") {
        const promoted = confirm.confirmNearMatchConsensus(states, policy);
        for (const p of promoted) results.push(p);
      }

      // Issue #30: optional fast confirmation when a cached SENTRY-API record
      // already validates the exact handle (stored-data-only, zero extra HTTP).
      if (isKnownCitizen && states && typeof states.values === "function") {
        for (const r of results) {
          if (!r || r.event !== "none" || !r.tag || !r.tag.handle) continue;
          try {
            if (isKnownCitizen(r.tag.handle) === true) {
              const handleLower = r.tag.handle.toLowerCase();
              for (const plate of states.values()) {
                if (plate && plate.handle === handleLower && plate.status === "unconfirmed") {
                  plate.status = "confirmed";
                  plate.name = r.tag.handle;
                  r.event = "confirmed";
                  r.output = confirm.plateOutput(plate, r.tag, null);
                  break;
                }
              }
            }
          } catch { /* never let optional cache check break a round */ }
        }
      }

      const keepName = (r) => r && (r.event === "confirmed" || r.event === "confirmed-seen") && r.output && r.output.name;
      const seenIds = new Set();
      for (const r of results) {
        if (!keepName(r)) continue;
        const id = String(r.output.name).toLowerCase();
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const x = clamp01(r.output.box ? r.output.box.x : r.tag.x);
        const y = clamp01(r.output.box ? r.output.box.y : r.tag.y);
        // SENTRY-HUD-Source#50: carry the detected plate box size (0..1
        // fractions) so the overlay can keep tags off the in-game names
        // (soft obstacle). Additive only: { id, display, x, y } stays the
        // contract; missing/junk w/h stay absent.
        const bw = Number(r.output.box ? r.output.box.w : r.tag.w);
        const bh = Number(r.output.box ? r.output.box.h : r.tag.h);
        const entry = { id, display: String(r.output.name), x, y, lastSeenMs: nowMs };
        if (Number.isFinite(bw) && bw > 0 && bw <= 1) entry.w = bw;
        if (Number.isFinite(bh) && bh > 0 && bh <= 1) entry.h = bh;
        confirmedRead += 1;
        heldPlates.set(id, entry);
      }
      // Position-based jitter tracking: if an unconfirmed OCR read lands right
      // on top of an already-held plate with at most a 1-char spelling difference,
      // keep the held plate's position and timestamp fresh instead of dropping it.
      for (const ocr of ocrTags) {
        const oid = ocr.handle.toLowerCase();
        if (seenIds.has(oid)) continue;
        const ox = clamp01(ocr.x);
        const oy = clamp01(ocr.y);
        for (const entry of heldPlates.values()) {
          if (seenIds.has(entry.id)) continue;
          const dist = Math.hypot(entry.x - ox, entry.y - oy);
          if (dist <= POSITION_MATCH_RADIUS && isNearHandle(entry.display, ocr.handle)) {
            entry.x = ox;
            entry.y = oy;
            // SENTRY-HUD-Source#50: the jitter-matched plate keeps the fresh
            // read's box size when the reader supplied one.
            const nw = Number(ocr.w);
            const nh = Number(ocr.h);
            if (Number.isFinite(nw) && nw > 0 && nw <= 1) entry.w = nw;
            if (Number.isFinite(nh) && nh > 0 && nh <= 1) entry.h = nh;
            entry.lastSeenMs = nowMs;
            seenIds.add(entry.id);
            break;
          }
        }
      }
    }
    // Prune plates whose hold window has expired.
    for (const [id, entry] of heldPlates.entries()) {
      if (nowMs - entry.lastSeenMs > holdMs) {
        heldPlates.delete(id);
      }
    }
    rebuildConfirmed();
    const heldCount = Math.max(0, confirmed.length - confirmedRead);
    const unconfirmedCount = countUnconfirmed(nowMs);
    const rawDelay = backoff ? backoff.backoffDelay(unchangedRounds, 1000, 10000) : 1000;
    const delayMs = unconfirmedCount > 0 ? Math.min(rawDelay, UNCONFIRMED_BACKOFF_CAP_MS) : rawDelay;
    return {
      delayMs,
      tags: confirmed.slice(),
      stats: { confirmedRead, heldCount, sentCount: confirmed.length },
      debug: { frameW, frameH, unchanged, delayMs, candidateCount, readNamesCount, unconfirmedCount, confirmedCount: confirmed.length },
    };
  }

  return {
    round,
    reset,
    get confirmedNames() { return confirmed.slice(); },
    get unchangedRounds() { return unchangedRounds; },
    get hasUnconfirmedPlates() { return countUnconfirmed(d.now ? d.now() : Date.now()) > 0; },
  };
}

module.exports = {
  DEFAULT_HOLD_MS,
  POSITION_MATCH_RADIUS,
  isNearHandle,
  UNCONFIRMED_BACKOFF_CAP_MS,
  UNCONFIRMED_STALE_MS,
  frameFingerprint,
  replyToOverlayTags,
  createReaderSupervisor,
};
