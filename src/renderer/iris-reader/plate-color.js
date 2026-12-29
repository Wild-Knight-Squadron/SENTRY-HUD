"use strict";

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/PlateColor.cs) by Wild Knight Squadron, 2026-12-07.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Plate colour classification lives in confirm.js (ported from Core/Detection/PlateColor.cs).
 * This module is the stable public entry point the overlay reader uses.
 *
 * SENTRY-HUD-Source#70 (Nameplate Stance part 1): the IRIS row-colour
 * text sampling (Core/Detection/RowColour.cs Classify/TextBgr) ported as a
 * pure helper, samplePlateColour(), plus the red/green/white -> Stance map.
 * The frame is RGB24 (R,G,B order); hueSaturation() takes B,G,R. */

const { classifyColor, defaultPlateColorSettings, hueSaturation, sameTint, RowColour } = require("./confirm.js");

// IRIS RowColour row-classification thresholds (IRIS Core/Detection/RowColour.cs).
// These DIFFER from defaultPlateColorSettings() (PlateColors.Classify): nameplate
// sampling uses the RowColour thresholds per issue #70, so they live here as a
// named settings object instead of changing the existing defaults (which
// scripts/test_hud2_confirm_rules.js pins).
function rowColourSettings() {
  return {
    WhiteSaturation: 0.15,
    GreenSaturation: 0.25,
    GreenHueFrom: 80.0,
    GreenHueTo: 165.0,
    RedHueFrom: 330.0,
    RedHueTo: 20.0,
  };
}

// red -> "hostile", green -> "ally", white -> "neutral", null/unknown -> null.
function stanceForColour(colour) {
  if (colour === "red") return "hostile";
  if (colour === "green") return "ally";
  if (colour === "white") return "neutral";
  return null;
}

function channelMedian(values) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * samplePlateColour(frameBytes, width, height, boxPx, lineHeightPx) ->
 *   "white" | "green" | "red" | null
 *
 * Ports the IRIS RowColour.Classify text sampling: clip the plate box to the
 * frame, build a ring around it (gap max(1, round(RingGapLines * lineHeight)),
 * reach gap + max(1, round(RingLines * lineHeight))), take the per-channel
 * median of the ring as the background, rank the pixels inside the box by
 * distance from that background, keep the farthest TextShare share and take
 * the per-channel median of those as the text colour. Fewer than
 * MinRingPixels ring pixels -> null (unknown). Never throws.
 *
 * frameBytes: raw RGB24 (R,G,B per pixel). boxPx: { x, y, w, h } in frame
 * pixels. lineHeightPx: the plate box height in pixels is a fine lineHeight.
 */
function samplePlateColour(frameBytes, width, height, boxPx, lineHeightPx) {
  try {
    if (!(frameBytes instanceof Uint8Array) || frameBytes.length === 0) return null;
    const w = Number(width);
    const h = Number(height);
    const b = boxPx && typeof boxPx === "object" ? boxPx : null;
    if (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0 || !b) return null;
    const bx = Math.floor(Number(b.x));
    const by = Math.floor(Number(b.y));
    const bw = Math.ceil(Number(b.w));
    const bh = Math.ceil(Number(b.h));
    if (!Number.isFinite(bx) || !Number.isFinite(by) || !Number.isFinite(bw) || !Number.isFinite(bh)) return null;
    // Clip the plate box to the frame.
    const x0 = Math.max(0, Math.min(w, bx));
    const y0 = Math.max(0, Math.min(h, by));
    const x1 = Math.max(x0, Math.min(w, bx + bw));
    const y1 = Math.max(y0, Math.min(h, by + bh));
    if (x1 <= x0 || y1 <= y0) return null;
    const lineHeight = Number.isFinite(Number(lineHeightPx)) && Number(lineHeightPx) > 0
      ? Number(lineHeightPx)
      : (y1 - y0);
    const gap = Math.max(1, Math.round(RowColour.RingGapLines * lineHeight));
    const reach = gap + Math.max(1, Math.round(RowColour.RingLines * lineHeight));
    // Ring geometry: the expanded rect minus the plate box.
    const rx0 = Math.max(0, x0 - reach);
    const ry0 = Math.max(0, y0 - reach);
    const rx1 = Math.min(w, x1 + reach);
    const ry1 = Math.min(h, y1 + reach);
    if (rx1 <= rx0 || ry1 <= ry0) return null;
    const ringR = [];
    const ringG = [];
    const ringB = [];
    for (let y = ry0; y < ry1; y += 1) {
      for (let x = rx0; x < rx1; x += 1) {
        const inside = x >= x0 && x < x1 && y >= y0 && y < y1;
        if (inside) continue;
        const i = (y * w + x) * 3;
        ringR.push(frameBytes[i]);
        ringG.push(frameBytes[i + 1]);
        ringB.push(frameBytes[i + 2]);
      }
    }
    if (ringR.length < RowColour.MinRingPixels) return null;
    const bgR = channelMedian(ringR);
    const bgG = channelMedian(ringG);
    const bgB = channelMedian(ringB);
    // Rank the box pixels by distance from the background; keep the
    // farthest TextShare share as the text pixels.
    const scored = [];
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const i = (y * w + x) * 3;
        const r = frameBytes[i];
        const g = frameBytes[i + 1];
        const bl = frameBytes[i + 2];
        const dr = r - bgR;
        const dg = g - bgG;
        const db = bl - bgB;
        scored.push({ d: dr * dr + dg * dg + db * db, r, g, b: bl });
      }
    }
    if (!scored.length) return null;
    scored.sort((a, b2) => b2.d - a.d);
    const keep = Math.max(1, Math.round(RowColour.TextShare * scored.length));
    const text = scored.slice(0, keep);
    const tR = channelMedian(text.map((p) => p.r));
    const tG = channelMedian(text.map((p) => p.g));
    const tB = channelMedian(text.map((p) => p.b));
    // The frame is RGB; hueSaturation takes B, G, R.
    const { hue, saturation } = hueSaturation(tB, tG, tR);
    return classifyColor(hue, saturation, rowColourSettings());
  } catch {
    return null;
  }
}

module.exports = { classifyColor, defaultPlateColorSettings, hueSaturation, sameTint, rowColourSettings, stanceForColour, samplePlateColour };
