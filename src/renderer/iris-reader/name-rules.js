"use strict";

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/LookAlikes.cs) by Wild Knight Squadron, 2026-12-05.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/NameplateDetectorSettings.cs) by Wild Knight Squadron, 2026-12-05.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/O0EvidenceTable.cs) by Wild Knight Squadron, 2026-12-05.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/NameShape.cs) by Wild Knight Squadron, 2026-12-05.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/NameFilter.cs) by Wild Knight Squadron, 2026-12-05.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/ContactCode.cs) by Wild Knight Squadron, 2026-12-05.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Detection/DistanceFormat.cs) by Wild Knight Squadron, 2026-12-05.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

/* Ported and modified from IRIS 2.2.0 (Niteb1rd, commit 49491d3, file Core/Pipeline/IdentityEvidence.cs) by Wild Knight Squadron, 2026-12-05.
 * Copyright (C) 2025-2026 Wild Knight Squadron and contributors. Portions Copyright (C) Niteb1rd (IRIS), GPL-3.0.
 * SPDX-License-Identifier: GPL-3.0-only */

// ── Settings (from NameplateDetectorSettings.cs) ────────────────────────────

const EvidenceMaxKeys = 16;
const EvidenceLlrClip = 4.0;
const EvidenceDecideLlr = 2.9444389791664403;

// ── LookAlikes (LookAlikes.cs) ──────────────────────────────────────────────

const EfficiencyGroups = ["0OQD", "1I7", "5S", "8B", "6G", "2Z"];
const EfficiencyLetters = "OQDISBGZ";

function namesEqual(a, b) {
  return a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
}

function foldO0(name) {
  return name.replace(/0/g, 'O');
}

function foldIdentity(name) {
  return foldO0(name.toUpperCase()).replace(/-/g, '_');
}

function efficiencyDigit(c) {
  if (c >= '0' && c <= '9') return c;
  for (const group of EfficiencyGroups) {
    const idx = group.indexOf(c);
    if (idx > 0) return group[0];
  }
  return undefined;
}

// ── O0EvidenceTable (O0EvidenceTable.cs) ────────────────────────────────────

function evidenceLlr(probabilityO) {
  if (Number.isNaN(probabilityO)) return 0.0;
  if (probabilityO <= 0.0) return -EvidenceLlrClip;
  if (probabilityO >= 1.0) return EvidenceLlrClip;
  return Math.max(-EvidenceLlrClip, Math.min(EvidenceLlrClip, Math.log(probabilityO / (1.0 - probabilityO))));
}

class O0EvidenceTable {
  constructor() {
    this._totals = new Map();
    this._order = [];
  }

  get keyCount() { return this._totals.size; }

  totalsOf(name) {
    const key = foldO0(name);
    return this._totals.has(key) ? (this._totals.get(key)).slice() : null;
  }

  resolve(name, glyphs) {
    const key = foldO0(name);
    if (!this._totals.has(key)) {
      if (this._totals.size >= EvidenceMaxKeys) {
        const removed = this._order.shift();
        this._totals.delete(removed);
      }
      const totals = new Array(name.length).fill(0);
      this._totals.set(key, totals);
      this._order.push(key);
    }

    const totals = this._totals.get(key);
    if (glyphs) {
      for (const glyph of glyphs) {
        if (glyph.Index >= 0 && glyph.Index < name.length && (name[glyph.Index] === 'O' || name[glyph.Index] === '0')) {
          totals[glyph.Index] += evidenceLlr(glyph.ProbabilityO);
        }
      }
    }

    let resolved = null;
    for (let i = 0; i < name.length; i++) {
      if (name[i] !== 'O' && name[i] !== '0') continue;
      const total = totals[i];
      if (Math.abs(total) < EvidenceDecideLlr) continue;
      const decided = total > 0 ? 'O' : '0';
      if (decided !== name[i]) {
        if (!resolved) resolved = name.split('');
        resolved[i] = decided;
      }
    }

    return resolved ? resolved.join('') : name;
  }
}

// ── NameShape (NameShape.cs) ────────────────────────────────────────────────

const NameAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";

function hasValidEdges(name) {
  return name !== null && name !== undefined && name.length > 0 && name[0] !== '-' && name[name.length - 1] !== '-';
}

// ── NameFilter (NameFilter.cs) ──────────────────────────────────────────────

function isOnPlayerList(handle, config) {
  if (!config || !config.Players) return false;
  return config.Players.some(p => namesEqual(p.Handle, handle));
}

// ── ContactCode (ContactCode.cs) ────────────────────────────────────────────

function isContactCode(name) {
  if (name === null || name === undefined || name.length !== 10) return false;
  if (name[2] !== '-' || name[7] !== '-') return false;
  for (let i = 0; i < name.length; i++) {
    if (i === 2 || i === 7) continue;
    if (!/^[a-zA-Z0-9]$/.test(name[i])) return false;
  }
  return true;
}

// ── DistanceFormat (DistanceFormat.cs) ──────────────────────────────────────

const Alphabet = "0123456789.kms[]/- ";

const FmtRegex = /^\d{1,4}\.\d(k?m)( \[-?\d{1,4}m\/s\])?$/;

// FST edges (C# Dictionary<(int,char),int> — keyed by "state,char")
const _EdgeBuilder = (() => {
  const e = {};
  const D = "0123456789";
  for (let i = 0; i < 4; i++) for (const d of D) e[i + "," + d] = i + 1;
  for (let i = 1; i < 5; i++) e[i + ",."] = 5;
  for (const d of D) e["5," + d] = 6;
  e["6,k"] = 7; e["6,m"] = 8; e["7,m"] = 8; e["8, "] = 9; e["9,["] = 10; e["10,-"] = 11;
  for (const d of D) { e["10," + d] = 12; e["11," + d] = 12; e["12," + d] = 13; e["13," + d] = 14; e["14," + d] = 15; }
  for (const n of [12, 13, 14, 15]) e[n + ",m"] = 16;
  e["16,/" ] = 17; e["17,s"] = 18; e["18,]" ] = 19;
  return e;
})();

const FinalStates = new Set([8, 19]);

function distancePartLength(text) {
  // C#: text.IndexOfAny([' ', '(', '['])
  let end = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === ' ' || c === '(' || c === '[') { end = i; break; }
  }
  return end < 0 ? text.length : end;
}

const DistancePartRegex = /^\d{1,4}\.\d(k?m)$/;

function isDistancePart(text) {
  // Must be purely a distance string (no trailing space or bracket)
  if (DistancePartRegex.test(text)) return true;
  const len = distancePartLength(text);
  return len === text.length && DistancePartRegex.test(text);
}

// Greedy CTC decoding (C#: PixelCtc.Greedy)
// lp is a flat Float32Array of length T * C where C = numChars + 1 (blank at index 0).
// CTC index 0 = blank, 1 = alpha[0], 2 = alpha[1], etc.
function greedy(lp, T, C) {
  const result = [];
  let prev = 0;
  for (let t = 0; t < T; t++) {
    const o = t * C;
    let best = 0, bestScore = lp[o];
    for (let c = 1; c < C; c++) {
      const s = lp[o + c];
      if (s > bestScore) { bestScore = s; best = c; }
    }
    if (best !== prev) {
      if (best !== 0) result.push(best);
      prev = best;
    }
  }
  return result;
}

function textFromLp(lp, T, C, alpha) {
  // Greedy produces CTC char-indices (1-based, 0=blank). Map via alpha[k-1].
  const g = greedy(lp, T, C).map(k => alpha[k - 1]).join('');
  if (FmtRegex.test(g)) return { text: g, method: 'greedy' };
  const constrainedResult = constrained(lp, T, C, alpha);
  return { text: constrainedResult, method: 'constrained' };
}

function constrained(lp, T, C, alpha, beam) {
  if (beam === undefined) beam = 60;
  let st = [{ n: 0, last: 0, sc: 0, tx: "" }];

  for (let t = 0; t < T; t++) {
    const index = {};
    const nx = [];
    function offer(n, last, sc, tx) {
      const key = `${n},${last}`;
      if (!(key in index)) {
        index[key] = nx.length;
        nx.push({ n, last, sc, tx });
      } else if (nx[index[key]].sc < sc) {
        nx[index[key]] = { n, last, sc, tx };
      }
    }
    const o = t * C;
    for (const { n, last, sc, tx } of st) {
      offer(n, 0, sc + lp[o], tx);
      if (last !== 0) offer(n, last, sc + lp[o + last], tx);
      for (let k = 1; k <= alpha.length; k++) {
        if (k === last) continue;
        const edgeKey = `${n},${alpha[k - 1]}`;
        const m = _EdgeBuilder[edgeKey];
        if (m === undefined) continue;
        offer(m, k, sc + lp[o + k], tx + alpha[k - 1]);
      }
    }
    // C# OrderByDescending is stable — preserve insertion order for equal scores
    st = nx.slice().sort((a, b) => b.sc - a.sc).slice(0, beam);
  }

  let best = null;
  let bs = -Infinity;
  for (const s of st) {
    if (!FinalStates.has(s.n)) continue;
    // C#: string.CompareOrdinal(s.Tx, best) > 0
    if (best === null || s.sc > bs || (s.sc === bs && compareOrdinal(s.tx, best) > 0)) {
      best = s.tx;
      bs = s.sc;
    }
  }
  return best;
}

function compareOrdinal(x, y) {
  const n = Math.min(x.length, y.length);
  for (let i = 0; i < n; i++) {
    const a = x.charCodeAt(i), b = y.charCodeAt(i);
    if (a !== b) return a < b ? -1 : 1;
  }
  return x.length === y.length ? 0 : (x.length < y.length ? -1 : 1);
}

// ── IdentityEvidence (IdentityEvidence.cs) ──────────────────────────────────

function strongDifferences(confirmed, read, margins, minMarginNats) {
  if (margins.length !== read.length || read.length === 0) return 0;
  const a = foldIdentity(confirmed);
  const b = foldIdentity(read);
  if (a.length !== confirmed.length || b.length !== read.length) return 0;

  const alen = a.length;
  const blen = b.length;

  const cost = new Array(alen + 1);
  const strong = new Array(alen + 1);
  for (let i = 0; i <= alen; i++) {
    cost[i] = new Int32Array(blen + 1);
    strong[i] = new Int32Array(blen + 1);
  }

  for (let i = 1; i <= alen; i++) cost[i][0] = i;
  for (let j = 1; j <= blen; j++) {
    cost[0][j] = j;
    strong[0][j] = strong[0][j - 1] + (margins[j - 1] >= minMarginNats ? 1 : 0);
  }

  for (let i = 1; i <= alen; i++) {
    for (let j = 1; j <= blen; j++) {
      const sure = margins[j - 1] >= minMarginNats ? 1 : 0;
      const same = _sameChar(a[i - 1], b[j - 1]);
      let bestCost = cost[i - 1][j - 1] + (same ? 0 : 1);
      let bestStrong = strong[i - 1][j - 1] + (same ? 0 : sure);

      // C# Keep(): strict cost comparison, tie on cost prefers smaller strong
      const cUp = cost[i - 1][j] + 1, sUp = strong[i - 1][j];
      if (cUp < bestCost || (cUp === bestCost && sUp < bestStrong)) {
        bestCost = cUp;
        bestStrong = sUp;
      }
      const cRight = cost[i][j - 1] + 1, sRight = strong[i][j - 1] + sure;
      if (cRight < bestCost || (cRight === bestCost && sRight < bestStrong)) {
        bestCost = cRight;
        bestStrong = sRight;
      }

      cost[i][j] = bestCost;
      strong[i][j] = bestStrong;
    }
  }

  return strong[alen][blen];
}

// Exposed for testing
function _sameChar(a, b) {
  if (a === b) return true;
  for (const group of EfficiencyGroups) {
    if (group.includes(a) && group.includes(b)) return true;
  }
  return false;
}

// ── Exports ─────────────────────────────────────────────────────────────────

module.exports = {
  // LookAlikes
  EfficiencyGroups,
  EfficiencyLetters,
  namesEqual,
  foldO0,
  foldIdentity,
  efficiencyDigit,

  // NameShape
  NameAlphabet,
  hasValidEdges,

  // O0EvidenceTable
  O0EvidenceTable,
  evidenceLlr,

  // NameFilter
  isOnPlayerList,

  // ContactCode
  isContactCode,

  // DistanceFormat
  DistanceAlphabet: Alphabet,
  distancePartLength,
  isDistancePart,
  textFromLp,
  constrained,

  // IdentityEvidence
  strongDifferences,

  // SameChar for testing
  sameChar: _sameChar,

  // Settings (from NameplateDetectorSettings.cs)
  EvidenceMaxKeys,
  EvidenceLlrClip,
  EvidenceDecideLlr,
};
