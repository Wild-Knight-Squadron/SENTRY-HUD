"use strict";

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Pipeline/ReadPolicy.cs; Core/Pipeline/PipelineRates.cs; Core/Pipeline/ScanGeometry.cs; Core/Pipeline/PlateBackground.cs; Core/Pipeline/PlateNameJudge.cs; Core/Detection/PlateColor.cs; Core/Detection/RowColour.cs) by Wild Knight Squadron, 2026-12-07.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* GPL-18 / HESK #948: IRIS read/confirm pipeline rules ported to JavaScript.
 *
 * Confirmation rule (ReadPolicy.Apply + IsConfirmable):
 *   A plate is confirmed when at least ConfirmReads (default 3) agreeing Name reads of the same
 *   name lie in the ConfirmWindowReads window, each read came from its own frame, the last and
 *   first windowed reads span at least ConfirmSpanMs (default 150 ms), and the read name widths
 *   stay stable within max(StableWidthMinPx, StableWidthLines * lineHeight).
 *   A plate is stopped when StopReads (default 3) consecutive reads share kind Excluded, Contact
 *   or Stop.
 *
 * Mapping to the overlay OCR path (ocr.js onTags callback):
 *   ocr.js calls options.onTags(outTags) with an array of tag objects
 *   { handle, x, y, w, h, ... } in normalised frame coordinates. This module's
 *   confirmFromTags(outTags, state) keeps a per-plate read history (plates are
 *   matched by lowercased handle plus proximity of the last read position, so
 *   a nameplate that moves between reads keeps one plate) and returns the same
 *   tags plus a `confirmed` flag when the IRIS rule fires, a `confirmed-seen`
 *   event on later reads of an already-confirmed plate (issue #17), and a
 *   `stopped` flag when the stop rule fires. The confirmed plate becomes
 *   { name, distance, colour, box, confidence }:
 *     name       - the agreeing handle (as read; spelling corrections are the caller's job)
 *     distance   - the caller's per-tag distance field if present, else null
 *     colour     - "white" | "green" | "red" from classifyColor/hueSaturation (RowColour), else null
 *     box        - the tag box { x, y, w, h }
 *     confidence - "confirmed" when the IRIS rule fires, "unsure" while reads accumulate
 */

const ReadKind = Object.freeze({
  Name: "name",
  Excluded: "excluded",
  Contact: "contact",
  Stop: "stop",
  Unclear: "unclear",
});

const PlateStatus = Object.freeze({
  Unclear: "unclear",
  Unconfirmed: "unconfirmed",
  Confirmed: "confirmed",
  Stopped: "stopped",
});

const PolicyEvent = Object.freeze({
  None: "none",
  Confirmed: "confirmed",
  // A read of a plate that is ALREADY confirmed: the plate keeps its
  // confirmed name on this read too (issue #17: only the transition round
  // was reported, so the supervisor pushed the name once and the overlay
  // cleared it the next round).
  ConfirmedSeen: "confirmed-seen",
  Stopped: "stopped",
});

const NameClass = Object.freeze({
  Valid: "valid",
  Excluded: "excluded",
  Contact: "contact",
});

/* PipelineSettings defaults, IRIS Core/Pipeline/PipelineSettings.cs */
function defaultPipelineSettings() {
  return {
    ConfirmReads: 3,
    ConfirmSpanMs: 150.0,
    ConfirmWindowReads: 3,
    StableWidthLines: 0.3,
    StableWidthMinPx: 2.0,
    StopReads: 3,
    MaxPlateReadHistory: 8,
    IgnoredReadsLimit: 6,
    LineHeightTolerance: 0.3,
    LineHeightMinTolerancePx: 2.0,
    // HUD fix (issue #17): max distance (normalised frame fractions) between
    // a repeat read and the plate's last read position for them to count as
    // the SAME nameplate. A plate that drifts a few pixels between frames in
    // flight must keep its read history instead of starting a new plate.
    PlateMatchDistance: 0.03,
  };
}

function medianTwice(hist, count) {
  if (count === 0) return 0;
  return count % 2 === 1 ? 2 * at(hist, Math.floor(count / 2)) : at(hist, Math.floor(count / 2 - 1)) + at(hist, Math.floor(count / 2));
}

function median(hist, count) {
  return medianTwice(hist, count) / 2.0;
}

/* IRIS RowColour.At: first value whose cumulative count exceeds index */
function at(hist, index) {
  let seen = 0;
  for (let v = 0; v < hist.length; v++) {
    seen += hist[v];
    if (index < seen) return v;
  }
  return hist.length - 1;
}

/* IRIS RowColour.HueSaturation (BGR inputs, degrees) */
function hueSaturation(b, g, r) {
  const mx = Math.max(r, Math.max(g, b));
  const mn = Math.min(r, Math.min(g, b));
  const saturation = mx === 0 ? 0.0 : (mx - mn) / mx;
  let hue;
  if (mx === mn) hue = 0.0;
  else if (mx === r) hue = ((60.0 * ((g - b) / (mx - mn))) % 360.0 + 360.0) % 360.0;
  else if (mx === g) hue = 60.0 * ((b - r) / (mx - mn)) + 120.0;
  else hue = 60.0 * ((r - g) / (mx - mn)) + 240.0;
  return { hue, saturation };
}

/* IRIS PlateColors.Classify */
function defaultPlateColorSettings() {
  return {
    WhiteSaturation: 0.15,
    GreenSaturation: 0.45,
    GreenHueFrom: 40.0,
    GreenHueTo: 165.0,
    RedHueFrom: 330.0,
    RedHueTo: 40.0,
  };
}

function classifyColor(hue, saturation, settings) {
  const p = settings || defaultPlateColorSettings();
  if (saturation < p.WhiteSaturation) return "white";
  if (saturation >= p.GreenSaturation) {
    if (p.GreenHueFrom <= hue && hue < p.GreenHueTo) return "green";
    if (hue >= p.RedHueFrom || hue < p.RedHueTo) return "red";
  }
  return "white";
}

/* IRIS PlateColors.SameTint */
function sameTint(a, b, tolerance) {
  return (
    Math.abs(a[0] - b[0]) <= tolerance &&
    Math.abs(a[1] - b[1]) <= tolerance &&
    Math.abs(a[2] - b[2]) <= tolerance
  );
}

/* IRIS RowColour.TintShare constants */
const RowColour = Object.freeze({
  RingGapLines: 2.0 / 12.0,
  RingLines: 0.5,
  TextShare: 0.2,
  MinRingPixels: 10,
  TintShare: 0.5,
});

/* IRIS PlateBackground: background band of the area around a plate box */
const PlateBackground = Object.freeze({
  SideLines: 1.0,
  AboveLines: 2.5,
  BelowLines: 1.0,
  MidMin: 100,
  BrightMin: 160,
  VeryBrightMin: 190,
  GlareMin: 220,
});

function backgroundBandOf(value) {
  if (value >= PlateBackground.GlareMin) return "glare";
  if (value >= PlateBackground.VeryBrightMin) return "very bright";
  if (value >= PlateBackground.BrightMin) return "bright";
  if (value >= PlateBackground.MidMin) return "mid";
  return "dark";
}

function backgroundLabel(band) {
  switch (band) {
    case "dark": return `dark <${PlateBackground.MidMin}`;
    case "mid": return `mid ${PlateBackground.MidMin}-${PlateBackground.BrightMin - 1}`;
    case "bright": return `bright ${PlateBackground.BrightMin}-${PlateBackground.VeryBrightMin - 1}`;
    case "very bright": return `very bright ${PlateBackground.VeryBrightMin}-${PlateBackground.GlareMin - 1}`;
    default: return `glare ${PlateBackground.GlareMin}+`;
  }
}

/* Median background level (max of B,G,R channel histogram, median) of the box neighbourhood.
 * pixels: flat array of {b,g,r} covering the expanded box; box: {x,y,w,h}; image: {width,height}.
 * Mirrors IRIS PlateBackground.Measure geometry. Returns null when the box is empty. */
function measureBackground(pixels, box, image, lineHeight) {
  if (!pixels || pixels.length === 0 || !(lineHeight > 0) || !(box.w > 0) || !(box.h > 0)) return null;
  const left = Math.max(0, Math.floor(box.x - PlateBackground.SideLines * box.h));
  const top = Math.max(0, Math.floor(box.y - PlateBackground.AboveLines * box.h));
  const right = Math.min(image.width, Math.ceil(box.x + box.w + PlateBackground.SideLines * box.h));
  const bottom = Math.min(image.height, Math.ceil(box.y + box.h + PlateBackground.BelowLines * box.h));
  if (right <= left || bottom <= top) return null;
  const hist = new Array(256).fill(0);
  let count = 0;
  for (const p of pixels) {
    const v = Math.max(p.b, Math.max(p.g, p.r));
    hist[v]++;
    count++;
  }
  const half = count / 2.0;
  let sum = 0;
  for (let level = 0; level < 256; level++) {
    sum += hist[level];
    if (sum >= half) return level;
  }
  return 255;
}

/* IRIS PipelineRates: fixed rate presets and override parsing */
const PipelineRates = Object.freeze({
  Normal: { ScanHz: 3.0, PlateHz: 12.0, ConfirmedReadHz: 3.0, DisputedReadHz: 12.0, StoppedTrackHz: 12.0, ConfirmSpanMs: 150.0, UnnamedReadHz: 3.0, FinderBirthsPerPass: 2 },
  High: { ScanHz: 6.0, PlateHz: 18.0, ConfirmedReadHz: 6.0, DisputedReadHz: 18.0, StoppedTrackHz: 36.0, ConfirmSpanMs: 75.0, UnnamedReadHz: 6.0, FinderBirthsPerPass: 4 },
  Ultra: { ScanHz: 8.0, PlateHz: 24.0, ConfirmedReadHz: 8.0, DisputedReadHz: 24.0, StoppedTrackHz: 48.0, ConfirmSpanMs: 75.0, UnnamedReadHz: 8.0, FinderBirthsPerPass: 6 },
});

const RATE_NAMES = ["ScanHz", "PlateHz", "ConfirmedReadHz", "DisputedReadHz", "StoppedTrackHz", "ConfirmSpanMs", "UnnamedReadHz", "FinderBirthsPerPass"];

function ratesFor(usage) {
  if (usage === "high") return PipelineRates.High;
  if (usage === "ultra") return PipelineRates.Ultra;
  return PipelineRates.Normal;
}

function ratesDescribe(r) {
  return `scan ${r.ScanHz}/s, plate reads ${r.PlateHz}/s, identity reads ${r.ConfirmedReadHz}/s (${r.DisputedReadHz}/s in dispute), stopped plates ${r.StoppedTrackHz}/s, confirmation span ${r.ConfirmSpanMs} ms, unnamed plates on the pixel path ${r.UnnamedReadHz}/s after their first reads, at most ${r.FinderBirthsPerPass} finder births a pass`;
}

function ratesParseOverride(text) {
  const parts = String(text).split("=", 2);
  let name = null;
  if (parts.length === 2) {
    const key = parts[0].trim();
    name = RATE_NAMES.find((n) => n.toLowerCase() === key.toLowerCase()) || null;
  }
  const value = name ? Number(parts[1].trim()) : NaN;
  if (name === null || !Number.isFinite(value) || !(value > 0)) {
    return { ok: false, error: `a rate override is Name=Value with Name one of ${RATE_NAMES.join(", ")} and a number above 0 (got "${text}").` };
  }
  if (name === "FinderBirthsPerPass" && (value !== Math.floor(value) || value > 1000)) {
    return { ok: false, error: `${name} needs a whole number from 1 (got "${parts[1].trim()}").` };
  }
  const changed = Object.assign({}, name ? { [name]: name === "FinderBirthsPerPass" ? Math.floor(value) : value } : {});
  return { ok: true, changed: { ...PipelineRates.Normal, ...changed }, error: null };
}

/* IRIS ScanGeometry.TryCreate: capture rect + normalised region for a window */
function scanGeometryCreate(windowWidth, windowHeight, baseSettings, boundary) {
  let settings = Object.assign({}, baseSettings);
  if (boundary) {
    settings.RegionLeft = boundary.Left;
    settings.RegionRight = boundary.Right;
    settings.RegionTop = boundary.Top;
    settings.RegionBottom = boundary.Bottom;
  }
  if (windowWidth <= 0 || windowHeight <= 0) return { ok: false, geometry: null };
  const x0 = Math.floor(settings.RegionLeft * windowWidth);
  const x1 = Math.min(windowWidth, Math.floor(settings.RegionRight * windowWidth));
  const y0 = Math.floor(settings.RegionTop * windowHeight);
  const y1 = Math.min(windowHeight, Math.floor(settings.RegionBottom * windowHeight));
  if (x1 <= x0 || y1 <= y0) return { ok: false, geometry: null };
  const pad = settings.ContextPadding ? settings.ContextPadding(windowHeight) : 0;
  const vpad = settings.VerticalContextPadding ? settings.VerticalContextPadding(windowHeight) : 0;
  const cx0 = Math.max(0, x0 - pad);
  const cx1 = Math.min(windowWidth, x1 + pad);
  const cy0 = Math.max(0, y0 - vpad);
  const cy1 = Math.min(windowHeight, y1 + vpad);
  const capture = { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 };
  const w = capture.w;
  const h = capture.h;
  settings.RegionLeft = (x0 - cx0 + 0.25) / w;
  settings.RegionRight = Math.min(1.0, (x1 - cx0 + 0.25) / w);
  settings.RegionTop = (y0 - cy0 + 0.25) / h;
  settings.RegionBottom = Math.min(1.0, (y1 - cy0 + 0.25) / h);
  return { ok: true, geometry: { windowWidth, windowHeight, capture, settings, boundary: boundary || null } };
}

/* IRIS ReadScheduler.Select: budget pick, fresh first by distance, unclear by age */
function selectReads(candidates, budget) {
  const fresh = candidates.filter((c) => !c.unclear).sort((a, b) => a.centreDistance - b.centreDistance || a.id - b.id);
  const unclear = candidates.filter((c) => c.unclear).sort((a, b) => a.lastReadMs - b.lastReadMs || a.id - b.id);
  return fresh.concat(unclear).slice(0, Math.max(0, budget)).map((c) => c.id);
}

// True when two handles are case-insensitively equal, or both have length >= 6
// and differ by at most one character (single-char OCR flicker, issue #30).
function editDistanceAtMostOne(a, b) {
  const sa = String(a || "").toLowerCase();
  const sb = String(b || "").toLowerCase();
  if (!sa || !sb) return false;
  if (sa === sb) return true;
  if (sa.length < 6 || sb.length < 6) return false;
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

/* IRIS ReadPolicy.IsConfirmable + issue #30 single-char flicker consensus.
 * Returns the confirmed handle string when confirmable, or null otherwise. */
function findConsensusName(recent, n, window, lineHeight, settings) {
  const s = settings || defaultPipelineSettings();
  if (!Array.isArray(recent) || recent.length < n) return null;
  const maxWin = Math.min(recent.length, Math.max(window, n + 1));
  const last = recent[recent.length - 1];
  const widthTol = Math.max(s.StableWidthMinPx, s.StableWidthLines * lineHeight);

  // 1) Fast path: exact agreeing reads (original IRIS rule).
  {
    const frames = new Set();
    let minWidth = Number.MAX_VALUE;
    let maxWidth = Number.MIN_VALUE;
    let exactOk = true;
    for (let count = 1; count <= Math.min(recent.length, window); count++) {
      const r = recent[recent.length - count];
      if (r.kind !== ReadKind.Name || r.name !== last.name) { exactOk = false; break; }
      frames.add(r.frame);
      minWidth = Math.min(minWidth, r.nameWidth);
      maxWidth = Math.max(maxWidth, r.nameWidth);
      if (count < n || last.ms - r.ms < s.ConfirmSpanMs - 1e-6 || frames.size < n) continue;
      if (maxWidth - minWidth <= widthTol) return last.name;
    }
    if (!exactOk) { /* fall through to near-match consensus */ }
  }

  // 2) Single-character OCR flicker consensus (issue #30):
  // Within the tail window, if >= n distinct-frame Name reads span >= ConfirmSpanMs
  // with stable widths, a majority reading appears >= ceil(n/2) times (at least 2),
  // and every supporting read is within edit distance 1 of that majority reading,
  // confirm the majority reading without confirming the flickered typo.
  const slice = recent.slice(recent.length - maxWin).filter((r) => r && r.kind === ReadKind.Name && r.name);
  if (slice.length < n) return null;
  const counts = new Map();
  const displayFor = new Map();
  for (const r of slice) {
    const key = String(r.name).toLowerCase();
    counts.set(key, (counts.get(key) || 0) + 1);
    displayFor.set(key, r.name);
  }
  let bestKey = "";
  let bestCount = 0;
  for (const [key, cnt] of counts.entries()) {
    if (cnt > bestCount) { bestKey = key; bestCount = cnt; }
  }
  const minMajority = Math.max(2, Math.ceil(n / 2));
  if (!bestKey || bestCount < minMajority) return null;
  const supporting = slice.filter((r) => editDistanceAtMostOne(r.name, bestKey));
  if (supporting.length < n) return null;
  const frames = new Set(supporting.map((r) => r.frame));
  if (frames.size < n) return null;
  const span = supporting[supporting.length - 1].ms - supporting[0].ms;
  if (span < s.ConfirmSpanMs - 1e-6) return null;
  let minW = Number.MAX_VALUE;
  let maxW = Number.MIN_VALUE;
  for (const r of supporting) {
    minW = Math.min(minW, r.nameWidth);
    maxW = Math.max(maxW, r.nameWidth);
  }
  if (maxW - minW > widthTol) return null;
  return displayFor.get(bestKey) || null;
}

function isConfirmable(recent, n, window, lineHeight, settings) {
  return Boolean(findConsensusName(recent, n, window, lineHeight, settings));
}

/* One mutable plate state, IRIS PlateState + ReadPolicy.Apply */
class PlateState {
  constructor(id) {
    this.id = id;
    this.status = PlateStatus.Unconfirmed;
    this.everNamed = false;
    this.ignoredReads = 0;
    this.readsTotal = 0;
    this.lastReadMs = 0;
    this.name = null;
    this.recent = [];
    // SENTRY-HUD-Source#70: the last readable classified plate colour
    // ("white" | "green" | "red"), so held/jitter/consensus paths keep the
    // last known colour instead of forcing null. Unreadable samples (null)
    // never wipe it.
    this.colour = null;
    // HUD fix (issue #17): proximity matching. The lowercased handle and the
    // normalised position of the plate's LAST read, so a repeat read of the
    // same nameplate at a slightly different position reuses this plate.
    this.handle = null;
    this.x = null;
    this.y = null;
  }

  record(read, maxHistory) {
    this.recent.push(read);
    while (this.recent.length > maxHistory) this.recent.shift();
  }
}

/* classify hook: caller supplies (name) => NameClass (exclusion list / contact codes live in name-rules.js).
 * listed hook: caller supplies (name) => bool (org/player list). */
class ReadPolicy {
  constructor(settings, classify, listed) {
    this.settings = settings || defaultPipelineSettings();
    this.classify = classify || (() => NameClass.Valid);
    this.listed = listed || (() => false);
  }

  apply(plate, observation, tick) {
    const s = this.settings;
    if (plate.recent.length > 0 && plate.recent[plate.recent.length - 1].frame === observation.frame) {
      return { event: PolicyEvent.None, kind: ReadKind.Unclear, name: null, duplicateOf: null };
    }
    plate.readsTotal++;
    plate.lastReadMs = observation.ms;
    let kind = ReadKind.Unclear;
    let name = null;

    if (observation.class === "name") {
      name = observation.name;
      plate.everNamed = true;
      if (name == null || String(name).trim() === "") return this.ignoreNotFound(plate);
      const cls = this.classify(name);
      kind = cls === NameClass.Excluded ? ReadKind.Excluded : cls === NameClass.Contact ? ReadKind.Contact : ReadKind.Name;
    } else if (observation.class === "stop") {
      kind = plate.everNamed ? ReadKind.Unclear : ReadKind.Stop;
    }

    plate.record({ ms: observation.ms, frame: observation.frame, kind, name, nameWidth: observation.nameWidth }, s.MaxPlateReadHistory);
    if (plate.status === PlateStatus.Confirmed) {
      // HUD fix (issue #17): a confirmed plate keeps its confirmed name on
      // every later read while it is still being seen. Report it as
      // "confirmed-seen" so the supervisor keeps the name in the overlay
      // output on every round, not only the round it became confirmed.
      return { event: PolicyEvent.ConfirmedSeen, kind, name: plate.name, duplicateOf: null };
    }
    if (plate.status === PlateStatus.Stopped) {
      return { event: PolicyEvent.None, kind, name, duplicateOf: null };
    }
    plate.status = kind === ReadKind.Unclear ? PlateStatus.Unclear : PlateStatus.Unconfirmed;

    const recent = plate.recent;
    const n = s.ConfirmReads;
    if (kind === ReadKind.Name && recent.length >= n) {
      const agreed = findConsensusName(recent, n, Math.min(recent.length, s.ConfirmWindowReads), observation.lineHeight, s);
      if (agreed) {
        plate.status = PlateStatus.Confirmed;
        plate.name = agreed;
        return { event: PolicyEvent.Confirmed, kind, name: agreed, duplicateOf: null };
      }
    }

    const stopCount = s.StopReads;
    if (recent.length >= stopCount) {
      const last = recent[recent.length - 1].kind;
      if (last === ReadKind.Excluded || last === ReadKind.Contact || last === ReadKind.Stop) {
        let all = true;
        for (let i = recent.length - stopCount; i < recent.length; i++) all = all && recent[i].kind === last;
        if (all) {
          plate.status = PlateStatus.Stopped;
          return { event: PolicyEvent.Stopped, kind, name, duplicateOf: null };
        }
      }
    }
    return { event: PolicyEvent.None, kind, name, duplicateOf: null };
  }

  ignoreNotFound(plate) {
    plate.ignoredReads++;
    if (plate.status !== PlateStatus.Confirmed && plate.status !== PlateStatus.Stopped && plate.ignoredReads >= this.settings.IgnoredReadsLimit) {
      plate.status = PlateStatus.Stopped;
      return { event: PolicyEvent.Stopped, kind: ReadKind.Unclear, name: null, duplicateOf: null };
    }
    return { event: PolicyEvent.None, kind: ReadKind.Unclear, name: null, duplicateOf: null };
  }
}

/* Map confirmed plate output to { name, distance, colour, box, confidence }.
 * SENTRY-HUD-Source#70: when the caller passes no colour (the supervisor's
 * fast-confirm path), fall back to the tag's pre-classified colourName and
 * then the plate's last readable colour, instead of forcing null. */
function plateOutput(plate, tag, colour) {
  const fallback = (tag && typeof tag.colourName === "string" && tag.colourName)
    || (plate && typeof plate.colour === "string" ? plate.colour : null);
  return {
    name: plate.name,
    distance: tag && tag.distance != null ? tag.distance : null,
    colour: colour || fallback || null,
    box: tag ? { x: tag.x, y: tag.y, w: tag.w, h: tag.h } : null,
    confidence: plate.status === PlateStatus.Confirmed ? "confirmed" : "unsure",
  };
}

/* HUD fix (issue #17): proximity matching.
 *
 * A nameplate moves between reads (in-flight the plate drifts every frame,
 * and the reader reports slightly different positions each time). Keying the
 * plate states by the EXACT position ("handle@x,y,w,h") therefore started a
 * brand-new plate on every read, and a moving plate never accumulated the 3
 * agreeing reads it needs to confirm. Match by proximity instead: the same
 * lowercased handle within maxDistance (normalised frame fractions) of the
 * plate's last read position is the same nameplate. Returns the nearest
 * matching plate, or null when the read is a new sighting. */
function matchPlate(states, handleLower, x, y, maxDistance) {
  if (!states || typeof states.values !== "function") return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  let best = null;
  let bestD = Infinity;
  for (const plate of states.values()) {
    if (!plate || plate.handle !== handleLower) continue;
    if (!Number.isFinite(plate.x) || !Number.isFinite(plate.y)) continue;
    const dx = x - plate.x;
    const dy = y - plate.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d <= maxDistance && d < bestD) {
      best = plate;
      bestD = d;
    }
  }
  return best;
}

/* Feed a list of ocr.js onTags tags into per-key plate states.
 * tags: [{ handle, x, y, w, h, distance?, frameMs?, lineHeight?, colour? }]
 * states: Map key -> PlateState (caller keeps it across frames; plates are
 * matched by handle + proximity, so a moving plate keeps one plate state)
 * returns: array of { tag, event, output } in tag order */
function confirmFromTags(tags, states, policy, frameMs) {
  const out = [];
  const p = policy && policy.settings ? policy.settings : null;
  const maxDistance = (p && Number.isFinite(p.PlateMatchDistance) && p.PlateMatchDistance > 0)
    ? p.PlateMatchDistance
    : defaultPipelineSettings().PlateMatchDistance;
  for (const tag of tags || []) {
    const handle = String(tag.handle || "").trim();
    if (!handle) continue;
    const handleLower = handle.toLowerCase();
    const x = Number(tag.x);
    const y = Number(tag.y);
    let plate = matchPlate(states, handleLower, x, y, maxDistance);
    if (!plate) {
      plate = new PlateState(states.size);
      plate.handle = handleLower;
      plate.x = Number.isFinite(x) ? x : 0;
      plate.y = Number.isFinite(y) ? y : 0;
      states.set(handleLower + "@" + plate.id, plate);
    } else {
      if (Number.isFinite(x)) plate.x = x;
      if (Number.isFinite(y)) plate.y = y;
    }
    const ms = tag.frameMs != null ? tag.frameMs : frameMs;
    const observation = {
      class: "name",
      name: handle,
      ms,
      frame: ms,
      nameWidth: tag.nameWidth != null ? tag.nameWidth : Math.max(8, Math.round((tag.w || 0.08) * 120)),
      lineHeight: tag.lineHeight != null ? tag.lineHeight : 12,
      color: tag.colour || "white",
    };
    const result = policy.apply(plate, observation, plate.readsTotal);
    // SENTRY-HUD-Source#70: a pre-classified colourName (the supervisor
    // sampled the plate from the frame with the IRIS RowColour thresholds)
    // wins over re-classifying tag.colour {hue, saturation} with the
    // PlateColors defaults. Remember it on the plate so later reads and the
    // consensus path keep it; a null sample never wipes it.
    const colour = (typeof tag.colourName === "string" && tag.colourName)
      || (tag.colour ? classifyColor(tag.colour.hue, tag.colour.saturation) : null);
    if (colour) plate.colour = colour;
    out.push({ tag, event: result.event, output: plateOutput(plate, tag, colour) });
  }
  return out;
}


/* Issue #30: position-grouped single-character flicker consensus across
 * unconfirmed plates at the same screen location. When a 13-char handle
 * flickers one character on frame 2, confirmFromTags keeps each spelling
 * in its own PlateState; this helper checks whether nearby unconfirmed
 * plates within PlateMatchDistance whose handles differ by <= 1 char
 * collectively satisfy ConfirmReads with a clear majority reading (>= 2
 * exact reads), and promotes the majority plate to Confirmed. */
function confirmNearMatchConsensus(states, policy) {
  const promoted = [];
  if (!states || typeof states.values !== "function") return promoted;
  const s = policy && policy.settings ? policy.settings : defaultPipelineSettings();
  const maxDist = Number.isFinite(s.PlateMatchDistance) && s.PlateMatchDistance > 0
    ? s.PlateMatchDistance
    : defaultPipelineSettings().PlateMatchDistance;
  const n = s.ConfirmReads || 3;
  const unconfirmed = [];
  for (const plate of states.values()) {
    if (!plate || plate.status !== PlateStatus.Unconfirmed) continue;
    if (!plate.handle || plate.handle.length < 6) continue;
    if (!Number.isFinite(plate.x) || !Number.isFinite(plate.y)) continue;
    unconfirmed.push(plate);
  }
  for (const anchor of unconfirmed) {
    if (anchor.status === PlateStatus.Confirmed) continue;
    const anchorReads = anchor.recent.filter((r) => r && r.kind === ReadKind.Name);
    if (anchorReads.length < Math.max(2, Math.ceil(n / 2))) continue;
    const merged = anchorReads.slice();
    for (const other of unconfirmed) {
      if (other === anchor || other.status === PlateStatus.Confirmed) continue;
      if (!editDistanceAtMostOne(anchor.handle, other.handle)) continue;
      const dist = Math.hypot(anchor.x - other.x, anchor.y - other.y);
      if (dist > maxDist) continue;
      for (const r of other.recent) {
        if (r && r.kind === ReadKind.Name) merged.push(r);
      }
    }
    if (merged.length < n) continue;
    merged.sort((a, b) => a.ms - b.ms);
    const agreed = findConsensusName(merged, n, merged.length, 12, s);
    if (agreed && agreed.toLowerCase() === anchor.handle) {
      anchor.status = PlateStatus.Confirmed;
      anchor.name = agreed;
      promoted.push({
        event: PolicyEvent.Confirmed,
        output: {
          name: agreed,
          distance: null,
          // SENTRY-HUD-Source#70: keep the plate's last readable sampled
          // colour instead of forcing null.
          colour: (typeof anchor.colour === "string" && anchor.colour) || null,
          box: { x: anchor.x, y: anchor.y, w: 0.08, h: 0.02 },
          confidence: "confirmed",
        },
        tag: { handle: agreed, x: anchor.x, y: anchor.y },
      });
    }
  }
  return promoted;
}

module.exports = {
  ReadKind,
  PlateStatus,
  PolicyEvent,
  NameClass,
  defaultPipelineSettings,
  hueSaturation,
  classifyColor,
  sameTint,
  defaultPlateColorSettings,
  RowColour,
  PlateBackground,
  backgroundBandOf,
  backgroundLabel,
  measureBackground,
  PipelineRates,
  ratesFor,
  ratesDescribe,
  ratesParseOverride,
  RATE_NAMES,
  scanGeometryCreate,
  selectReads,
  editDistanceAtMostOne,
  findConsensusName,
  confirmNearMatchConsensus,
  isConfirmable,
  PlateState,
  ReadPolicy,
  plateOutput,
  confirmFromTags,
};
