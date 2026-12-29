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
const plateColor = require("../renderer/iris-reader/plate-color.js");
const isContactCode = typeof nameRules.isContactCode === "function" ? nameRules.isContactCode : () => false;

// Fingerprint one raw RGB24 frame (the capture path hands us exactly these
// bytes). Issue #47: the old fingerprint hashed only ~4096 sampled bytes of
// the frame, so a small nameplate appearing or changing on an otherwise
// steady 3440x1440 picture could keep the hash identical and the frame was
// treated as unchanged (reading skipped). The fingerprint now hashes EVERY
// pixel of the frame: a small local change anywhere (one nameplate appearing,
// one glyph flickering) always changes the hash, and identical pictures still
// hash identically. This is a single sha256 pass over the buffer, cheaper
// than the old sampled gather.
function frameFingerprint(frameBytes, width, height) {
  if (!(frameBytes instanceof Uint8Array) || frameBytes.length === 0) return "";
  const hash = crypto.createHash("sha256");
  hash.update(frameBytes);
  // Fold in the dimensions: a resize with an identical picture must count
  // as a change (the overlay must re-place the window).
  hash.update(Buffer.from(String(width) + "x" + String(height), "utf8"));
  return hash.digest("hex");
}

// Issue #47: cap unchanged-frame backoff while IRIS still finds candidate
// nameplates that could not be read on the last round (detected-but-unread,
// e.g. a fragment from a wrapped two-line name). Such a candidate is evidence
// a nameplate is present; reading must keep retrying at a short fixed
// interval instead of backing off to 2s/4s/8s/10s on the steady picture.
const UNREAD_RETRY_BACKOFF_CAP_MS = 1500;

// Issue #47: a local frame fingerprint that only hashes the region a
// candidate nameplate occupies. When the picture around the plate is steady
// the frame hash never changes, so "is this plate still here?" must be
// answered from the plate's own region: a steady picture with a MOVING plate
// (in flight) changes the region hash every frame and is a changed frame.
// The region is padded generously (half the box height on every side) so a
// small drift cannot slip out of it.
function regionFingerprint(frameBytes, width, height, box) {
  if (!(frameBytes instanceof Uint8Array) || frameBytes.length === 0) return "";
  const w = Number(width);
  const h = Number(height);
  if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) return "";
  const b = box && typeof box === "object" ? box : {};
  const bx = Number(b.x);
  const by = Number(b.y);
  const bw = Number(b.w);
  const bh = Number(b.h);
  if (!Number.isFinite(bx) || !Number.isFinite(by)) return "";
  const bwPx = Number.isFinite(bw) && bw > 0 ? bw : Math.max(8, Math.round(0.08 * w));
  const bhPx = Number.isFinite(bh) && bh > 0 ? bh : Math.max(8, Math.round(0.02 * h));
  const pad = Math.max(8, Math.round(bhPx * 0.5));
  const x0 = Math.max(0, Math.floor(bx - pad));
  const y0 = Math.max(0, Math.floor(by - pad));
  const x1 = Math.min(w, Math.ceil(bx + bwPx + pad));
  const y1 = Math.min(h, Math.ceil(by + bhPx + pad));
  if (x1 <= x0 || y1 <= y0) return "";
  const hash = crypto.createHash("sha256");
  const rowBytes = (x1 - x0) * 3;
  for (let y = y0; y < y1; y += 1) {
    hash.update(frameBytes.subarray((y * w + x0) * 3, (y * w + x1) * 3));
  }
  hash.update(Buffer.from(String(x0) + "," + String(y0) + "," + String(x1) + "," + String(y1), "utf8"));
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

// Issue #47: how long a detected-but-unread candidate (the finder saw a
// nameplate, IRIS could not read a name from it) keeps the reader retrying.
// After this the retry cap relaxes and normal backoff resumes, so a steady
// picture that only ever yields unreadable fragments (ship names, HUD
// clutter) does not pin the reader at 1.5s forever.
const UNREAD_RETRY_MAX_MS = 15000;

// Issue #47: a candidate is counted "unread" (evidence a nameplate is
// present but could not be read) when it carries a plausible geometry but
// no accepted name. Junk items are dropped.
function itemIsUnreadCandidate(it) {
  if (!it || typeof it !== "object") return false;
  const name = String(it.name == null ? "" : it.name).trim();
  if (name) return false;
  return Number.isFinite(Number(it.x)) && Number.isFinite(Number(it.y));
}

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
      // SENTRY-HUD-Source#70: additive last-known plate colour + Stance
      // ("hostile" | "ally" | "neutral" | null). { id, display, x, y }
      // stays the contract; the keys are absent until a readable sample.
      if (entry.colour) out.colour = entry.colour;
      if (entry.stance) out.stance = entry.stance;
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

  // Issue #47: detected-but-unread candidates from the last round that
  // carried a read reply, with the time they were seen. Count only, no
  // text (the reader never stores candidate fragments).
  let unreadBoxes = [];
  let unreadAtMs = 0;
  // Issue #47: local region fingerprints of the plates held from the last
  // read round, keyed by plate id. A steady full-frame hash with a changed
  // region hash means the picture is NOT steady (a plate moved).
  let plateRegions = new Map();

  // Issue #47: true while unread candidates were seen recently enough to
  // keep the reader retrying a steady frame (bounded by UNREAD_RETRY_MAX_MS).
  function hasRecentUnreadCandidates(nowMs) {
    return unreadBoxes.length > 0 && nowMs - unreadAtMs <= UNREAD_RETRY_MAX_MS;
  }

  function reset() {
    lastFingerprint = "";
    unchangedRounds = 0;
    heldPlates.clear();
    confirmed = [];
    unreadBoxes = [];
    unreadAtMs = 0;
    plateRegions = new Map();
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
    const hasFreshReply = Boolean(reply && reply.type === "result" && confirm && typeof confirm.confirmFromTags === "function");
    let unchanged = fp === lastFingerprint;
    // Issue #47: a steady full-frame fingerprint is not proof the picture is
    // steady. When the previous round held plates, compare each plate's
    // local region: any region whose pixels changed (a plate moving in
    // flight, a glyph flickering) makes this a CHANGED frame, so the
    // confirmation rules keep running instead of skipping IRIS.
    if (unchanged && hasFreshReply && plateRegions.size > 0) {
      for (const entry of heldPlates.values()) {
        const box = { x: entry.x * frameW, y: entry.y * frameH, w: (entry.w || 0.08) * frameW, h: (entry.h || 0.02) * frameH };
        const rfp = regionFingerprint(frameBytes, frameW, frameH, box);
        const prev = plateRegions.get(entry.id);
        if (rfp && prev && rfp !== prev) {
          unchanged = false;
          break;
        }
      }
    }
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
    // Issue #47: record detected-but-unread candidates from this reply so a
    // steady picture that may hold an unread nameplate keeps the reader
    // retrying (needRead stays true and the backoff stays capped). Count
    // only, no text is stored.
    let unreadCandidateCount = 0;
    if (hasFreshReply) {
      const items = Array.isArray(reply.items) ? reply.items : [];
      unreadBoxes = [];
      for (const it of items) {
        if (!itemIsUnreadCandidate(it)) continue;
        unreadCandidateCount += 1;
        if (unreadBoxes.length < 32) {
          unreadBoxes.push({
            x: Number(it.x) / frameW,
            y: Number(it.y) / frameH,
            w: Number(it.w) / frameW,
            h: Number(it.h) / frameH,
          });
        }
      }
      unreadAtMs = nowMs;
    }
    const hasUnreadRetry = hasRecentUnreadCandidates(nowMs);

    // Issue #30: when the picture is unchanged AND no plates are waiting to
    // confirm (or no fresh reply was supplied), skip confirmation and keep
    // already-confirmed names (#17 retention). When plates ARE still
    // unconfirmed and a fresh reply arrived, keep feeding confirmation so a
    // steady nameplate confirms within a few seconds.
    // Issue #47: a fresh reply while the picture is unchanged ALSO keeps
    // confirmation running when it carries detected-but-unread candidates
    // (the first read of a nameplate failed and the steady picture will not
    // change on its own), and an unchanged frame with no fresh reply keeps
    // the reader retrying while unread candidates are recent. Skipping is
    // only allowed when there is nothing left to confirm AND nothing new to
    // read; the delay stays capped while a retry is owed.
    const skipConfirmation = unchanged
      && !hasFreshReply
      && !hadUnconfirmed
      && !(hasUnreadRetry && Boolean(reply));
    if (skipConfirmation) {
      const rawDelay = backoff ? backoff.backoffDelay(unchangedRounds, 1000, 10000) : 1000;
      let delayMs = rawDelay;
      if (hadUnconfirmed || hasUnreadRetry) delayMs = Math.min(rawDelay, UNCONFIRMED_BACKOFF_CAP_MS);
      return {
        delayMs,
        tags: confirmed.slice(),
        stats: { confirmedRead: 0, heldCount: confirmed.length, sentCount: confirmed.length },
        debug: { frameW, frameH, unchanged: true, delayMs, candidateCount: 0, readNamesCount: 0, unreadCandidateCount: 0, unconfirmedCount: countUnconfirmed(nowMs), confirmedCount: confirmed.length },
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
        .map((it) => {
          const tag = {
            handle: String(it.name == null ? "" : it.name).trim(),
            x: Number(it.x) / Math.max(1, frameW),
            y: Number(it.y) / Math.max(1, frameH),
            w: Number(it.w) / Math.max(1, frameW),
            h: Number(it.h) / Math.max(1, frameH),
            frameMs: nowMs,
          };
          // SENTRY-HUD-Source#70: sample the nameplate text colour from the
          // RGB24 frame (IRIS RowColour thresholds) and attach the classified
          // colour as colourName (a plain string; confirmFromTags reads a
          // {hue, saturation} object from tag.colour, so the string must NOT
          // go there). The plate box height in pixels is the lineHeight.
          const bx = Number(it.x);
          const by = Number(it.y);
          const bwPx = Number(it.w);
          const bhPx = Number(it.h);
          if (Number.isFinite(bx) && Number.isFinite(by) && Number.isFinite(bwPx) && Number.isFinite(bhPx)
            && bwPx > 0 && bhPx > 0 && frameBytes instanceof Uint8Array) {
            const sampled = plateColor.samplePlateColour(
              frameBytes, frameW, frameH, { x: bx, y: by, w: bwPx, h: bhPx }, bhPx);
            if (sampled) tag.colourName = sampled;
          }
          return tag;
        })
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
        // SENTRY-HUD-Source#70: carry the sampled colour + Stance. A fresh
        // readable sample updates both; an unreadable sample (null) keeps
        // the held plate's last known values.
        const colour = r.output && typeof r.output.colour === "string" ? r.output.colour : null;
        if (colour) {
          entry.colour = colour;
          entry.stance = plateColor.stanceForColour(colour);
        } else if (entry.colour) {
          entry.stance = plateColor.stanceForColour(entry.colour);
        }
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
            // SENTRY-HUD-Source#70: the jitter-matched plate keeps its last
            // known colour/stance unless the fresh read sampled a colour.
            if (ocr.colourName) {
              entry.colour = ocr.colourName;
              entry.stance = plateColor.stanceForColour(ocr.colourName);
            }
            entry.lastSeenMs = nowMs;
            seenIds.add(entry.id);
            break;
          }
        }
      }
      // Issue #47: remember the local regions of the plates held after this
      // round, so the next "unchanged" full-frame hash can still be proven
      // non-steady by a changed plate region.
      const nextRegions = new Map();
      for (const entry of heldPlates.values()) {
        nextRegions.set(entry.id, regionFingerprint(frameBytes, frameW, frameH, {
          x: entry.x * frameW,
          y: entry.y * frameH,
          w: (entry.w || 0.08) * frameW,
          h: (entry.h || 0.02) * frameH,
        }));
      }
      plateRegions = nextRegions;
    }
    // Prune plates whose hold window has expired.
    for (const [id, entry] of heldPlates.entries()) {
      if (nowMs - entry.lastSeenMs > holdMs) {
        heldPlates.delete(id);
      }
    }
    // Issue #47: drop the region fingerprints of plates that left the view.
    for (const id of Array.from(plateRegions.keys())) {
      if (!heldPlates.has(id)) plateRegions.delete(id);
    }
    rebuildConfirmed();
    const heldCount = Math.max(0, confirmed.length - confirmedRead);
    const unconfirmedCount = countUnconfirmed(nowMs);
    const stillUnreadRetry = hasRecentUnreadCandidates(nowMs);
    const rawDelay = backoff ? backoff.backoffDelay(unchangedRounds, 1000, 10000) : 1000;
    let delayMs = rawDelay;
    if (unconfirmedCount > 0 || stillUnreadRetry) delayMs = Math.min(rawDelay, UNCONFIRMED_BACKOFF_CAP_MS);
    return {
      delayMs,
      tags: confirmed.slice(),
      stats: { confirmedRead, heldCount, sentCount: confirmed.length },
      debug: {
        frameW, frameH, unchanged, delayMs, candidateCount, readNamesCount,
        unreadCandidateCount, unconfirmedCount, confirmedCount: confirmed.length,
      },
    };
  }

  return {
    round,
    reset,
    get confirmedNames() { return confirmed.slice(); },
    get unchangedRounds() { return unchangedRounds; },
    get hasUnconfirmedPlates() { return countUnconfirmed(d.now ? d.now() : Date.now()) > 0; },
    // Issue #47: true while a steady frame may still hold a nameplate the
    // reader could not read (detected-but-unread candidates from a recent
    // round). main.js keeps reading unchanged frames while this is true.
    get hasUnreadCandidates() { return hasRecentUnreadCandidates(d.now ? d.now() : Date.now()); },
  };
}

module.exports = {
  DEFAULT_HOLD_MS,
  POSITION_MATCH_RADIUS,
  isNearHandle,
  UNCONFIRMED_BACKOFF_CAP_MS,
  UNCONFIRMED_STALE_MS,
  UNREAD_RETRY_MAX_MS,
  frameFingerprint,
  regionFingerprint,
  itemIsUnreadCandidate,
  replyToOverlayTags,
  createReaderSupervisor,
};
