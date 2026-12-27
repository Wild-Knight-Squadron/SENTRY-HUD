// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#50: collision-aware name-tag placement.
 *
 * Pure, DOM-free, deterministic module (UMD so plain-node tests can
 * require() it and overlay.html can load it with a script tag under the
 * overlay page's script-src 'self'). It answers one question: where should
 * each name tag be drawn so that
 *
 *   - every tag stays as close as possible to its player's detected on-screen
 *     name (the anchor point),
 *   - no two tags overlap (with a small neat gap),
 *   - every tag stays fully inside the viewport,
 *   - when the scene is crowded the tags line up neatly instead of
 *     scattering, and
 *   - small detection jitter between updates does not make tags flip.
 *
 * Input shape per tag:
 *   {
 *     id: string,                       // stable identity (memory key)
 *     anchor: { x, y },                 // pixels of the detected name spot
 *     preferred: { left, top },         // layoutTag() preferred top-left px
 *     width, height,                    // collision box size in px
 *     anchorRect?: { left, top, width, height }, // optional detected name box (soft obstacle)
 *     pinned?: boolean                  // true = keep the preferred spot (dragging)
 *   }
 * plus { viewport: { width, height }, gapPx?, previous?, obstacles?, mode? }.
 *
 * Output: { placements: { id -> { left, top, moved } }, memory: {...} }.
 * The module never touches the DOM and never throws on junk input.
 */

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.NameTagLayout = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const HOST_MARGIN_PX = 4;
  // The issue: keep a small neat gap between tags; clamp gapPx to about
  // 4-6 px when it is 0 so two tags never touch exactly.
  const MIN_TAG_GAP = 4;
  const MAX_CANDIDATE_SLOTS = 24;
  // Hysteresis: a remembered slot is kept when its top-left is within this
  // many pixels of the tag's preferred spot and it is still collision-free.
  const HYSTERESIS_KEEP_PX = 24;
  // Neatness bonus weight: cost is distance + this * misalignment (px).
  const ALIGN_WEIGHT = 0.15;

  function num(v, fallback) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function clamp(v, min, max) {
    if (max < min) return min;
    return Math.min(max, Math.max(min, v));
  }

  function rectsOverlap(a, b, gap) {
    const g = num(gap, 0);
    return !(a.left + a.width + g <= b.left
      || b.left + b.width + g <= a.left
      || a.top + a.height + g <= b.top
      || b.top + b.height + g <= a.top);
  }

  function clampBoxToViewport(box, viewport) {
    const b = box && typeof box === "object" ? box : {};
    const w = Math.max(0, Number(b.width) || 0);
    const h = Math.max(0, Number(b.height) || 0);
    const left = clamp(Number(b.left) || 0, HOST_MARGIN_PX, Math.max(HOST_MARGIN_PX, viewport.width - HOST_MARGIN_PX - w));
    const top = clamp(Number(b.top) || 0, HOST_MARGIN_PX, Math.max(HOST_MARGIN_PX, viewport.height - HOST_MARGIN_PX - h));
    const out = { left, top };
    if (Number.isFinite(w) && w > 0) out.width = w;
    if (Number.isFinite(h) && h > 0) out.height = h;
    return out;
  }

  // Stable sort key: anchor y, then x, then id. Deterministic regardless of
  // the input array order.
  function sortKey(tag) {
    const ax = num(tag.anchor && tag.anchor.x, 0);
    const ay = num(tag.anchor && tag.anchor.y, 0);
    const id = String(tag.id == null ? "" : tag.id);
    return [ay, ax, id];
  }

  function compareTags(a, b) {
    const ka = sortKey(a);
    const kb = sortKey(b);
    if (ka[0] !== kb[0]) return ka[0] < kb[0] ? -1 : 1;
    if (ka[1] !== kb[1]) return ka[1] < kb[1] ? -1 : 1;
    if (ka[2] !== kb[2]) return ka[2] < kb[2] ? -1 : 1;
    return 0;
  }

  function normalizeTags(tags) {
    const out = [];
    if (!Array.isArray(tags)) return out;
    const seen = new Set();
    for (const raw of tags) {
      if (!raw || typeof raw !== "object") continue;
      const id = String(raw.id == null ? "" : raw.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const width = Math.max(1, Math.round(num(raw.width, 64)));
      const height = Math.max(1, Math.round(num(raw.height, 29)));
      const pref = raw.preferred && typeof raw.preferred === "object" ? raw.preferred : null;
      out.push({
        id,
        anchor: { x: num(raw.anchor && raw.anchor.x, 0), y: num(raw.anchor && raw.anchor.y, 0) },
        preferred: pref
          ? { left: num(pref.left, 0), top: num(pref.top, 0) }
          : { left: 0, top: 0 },
        width,
        height,
        anchorRect: raw.anchorRect && typeof raw.anchorRect === "object"
          ? {
              left: num(raw.anchorRect.left, 0),
              top: num(raw.anchorRect.top, 0),
              width: Math.max(1, num(raw.anchorRect.width, 0)),
              height: Math.max(1, num(raw.anchorRect.height, 0)),
            }
          : null,
        pinned: raw.pinned === true,
      });
    }
    return out;
  }

  // Neatness bonus: small negative cost for aligning an edge of the candidate
  // slot with the edges of nearby placed tags (rows/columns in a crowd).
  function alignmentBonus(box, placedBoxes) {
    if (!placedBoxes.length) return 0;
    const right = box.left + box.width;
    const bottom = box.top + box.height;
    let best = Infinity;
    for (const p of placedBoxes) {
      const cands = [
        Math.abs(box.left - p.left),
        Math.abs(box.left - (p.left + p.width)),
        Math.abs(right - p.left),
        Math.abs(right - (p.left + p.width)),
        Math.abs(box.top - p.top),
        Math.abs(box.top - (p.top + p.height)),
        Math.abs(bottom - p.top),
        Math.abs(bottom - (p.top + p.height)),
      ];
      for (const c of cands) if (c < best) best = c;
    }
    return Number.isFinite(best) ? -ALIGN_WEIGHT * Math.min(best, 400) : 0;
  }

  function collidesWithAny(box, placedBoxes, gap, obstacles, anchorRectSoft) {
    for (const p of placedBoxes) {
      if (rectsOverlap(box, p, gap)) return true;
    }
    if (anchorRectSoft) {
      for (const ob of obstacles) {
        if (rectsOverlap(box, ob, 0)) return true;
      }
    }
    return false;
  }

  // Candidate slots at increasing distance from the anchor, in the order the
  // issue asks for: preferred spot first, then the four sides, then the
  // diagonals, then slots aligned to the edges of already-placed tags.
  function candidateSlots(tag, placedBoxes, gap, viewport) {
    const slots = [];
    const seen = new Set();
    const push = (left, top) => {
      const c = clampBoxToViewport({ left, top, width: tag.width, height: tag.height }, viewport);
      const key = c.left + ":" + c.top;
      if (seen.has(key)) return;
      seen.add(key);
      slots.push({ left: c.left, top: c.top, width: tag.width, height: tag.height });
    };
    const pref = clampBoxToViewport({ left: tag.preferred.left, top: tag.preferred.top, width: tag.width, height: tag.height }, viewport);
    push(pref.left, pref.top);

    // Distance units for the ring steps: the tag's own size plus the gap.
    const stepX = tag.width + gap;
    const stepY = tag.height + gap;
    const cx = pref.left;
    const cy = pref.top;
    // Four sides, then diagonals, one step out from the preferred spot.
    push(cx, cy - stepY);
    push(cx, cy + stepY);
    push(cx - stepX, cy);
    push(cx + stepX, cy);
    push(cx - stepX, cy - stepY);
    push(cx + stepX, cy - stepY);
    push(cx - stepX, cy + stepY);
    push(cx + stepX, cy + stepY);

    // Edge-aligned slots: line up with the edges of already-placed tags so a
    // crowded group forms rows and columns instead of scattering.
    for (const p of placedBoxes) {
      push(p.left, p.top - tag.height - gap);
      push(p.left, p.top + p.height + gap);
      push(p.left - tag.width - gap, p.top);
      push(p.left + p.width + gap, p.top);
      push(p.left, p.top);
      push(p.left + p.width + gap, p.top + p.height + gap);
    }
    return slots;
  }

  // Crowded fallback: expanding rings of free slots around the anchor point,
  // scanned on a grid of tag-sized steps. Guarantees packing when the
  // candidate search finds nothing.
  function ringSlots(tag, placedBoxes, gap, obstacles, anchorRectSoft, viewport, maxRings) {
    const stepX = Math.max(8, tag.width + gap);
    const stepY = Math.max(8, tag.height + gap);
    const ax = num(tag.anchor && tag.anchor.x, tag.preferred.left);
    const ay = num(tag.anchor && tag.anchor.y, tag.preferred.top);
    const out = [];
    for (let ring = 1; ring <= maxRings; ring += 1) {
      // Scan the ring's bounding rectangle perimeter in steps.
      const halfW = ring * stepX;
      const halfH = ring * stepY;
      const cols = Math.max(1, Math.round((2 * halfW) / stepX));
      const rows = Math.max(1, Math.round((2 * halfH) / stepY));
      for (let i = 0; i <= cols; i += 1) {
        const x = ax - halfW + i * stepX;
        out.push({ left: x, top: ay - halfH });
        out.push({ left: x, top: ay + halfH });
      }
      for (let j = 1; j < rows; j += 1) {
        const y = ay - halfH + j * stepY;
        out.push({ left: ax - halfW, top: y });
        out.push({ left: ax + halfW, top: y });
      }
      // Filter to collision-free clamped candidates in this pass.
      const free = [];
      for (const s of out) {
        const c = clampBoxToViewport({ left: s.left, top: s.top, width: tag.width, height: tag.height }, viewport);
        if (!collidesWithAny(c, placedBoxes, gap, obstacles, anchorRectSoft)) {
          free.push({ left: c.left, top: c.top, width: tag.width, height: tag.height });
        }
      }
      if (free.length) return free;
      if (out.length > 4096) break; // tiny viewport / huge crowd guard
    }
    return [];
  }

  function costOf(box, tag, placedBoxes) {
    // Distance from the tag's collision box to its player's detected name
    // spot: the anchor box when the reader supplied one (the real name
    // plate), otherwise the detected point itself. Measuring to the anchor
    // box keeps a clear preferred spot winning: the anchor point sits on
    // the preferred box, so the preferred slot has the lowest possible cost.
    let target;
    if (tag.anchorRect && tag.anchorRect.width > 0 && tag.anchorRect.height > 0) {
      target = {
        x: tag.anchorRect.left + tag.anchorRect.width / 2,
        y: tag.anchorRect.top + tag.anchorRect.height / 2,
      };
    } else {
      target = { x: tag.anchor.x, y: tag.anchor.y };
    }
    const nx = clamp(target.x, box.left, box.left + box.width);
    const ny = clamp(target.y, box.top, box.top + box.height);
    const dx = nx - target.x;
    const dy = ny - target.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    return distance + alignmentBonus(box, placedBoxes);
  }

  // Main entry. Returns { placements, memory }.
  function layoutNameTags(input) {
    const inp = input && typeof input === "object" ? input : {};
    const viewport = {
      width: Math.max(1, num(inp.viewport && inp.viewport.width, 1)),
      height: Math.max(1, num(inp.viewport && inp.viewport.height, 1)),
    };
    const gap = Math.max(MIN_TAG_GAP, Math.round(num(inp.gapPx, MIN_TAG_GAP)));
    const tags = normalizeTags(inp.tags).sort(compareTags);
    const previous = inp.previous && typeof inp.previous === "object" ? inp.previous : null;
    // Obstacles are the detected in-game name boxes: a SOFT constraint.
    // Never overlap another tag just to avoid a name, so a candidate is only
    // rejected for an obstacle when a collision-free alternative exists.
    const obstaclesRaw = Array.isArray(inp.obstacles) ? inp.obstacles : [];
    const obstacles = [];
    for (const ob of obstaclesRaw) {
      if (!ob || typeof ob !== "object") continue;
      obstacles.push({
        left: num(ob.left, 0),
        top: num(ob.top, 0),
        width: Math.max(1, num(ob.width, 0)),
        height: Math.max(1, num(ob.height, 0)),
      });
    }

    const placedBoxes = [];
    const placements = {};
    const memory = {};

    for (const tag of tags) {
      // Pinned (dragging): keep the preferred spot, never fight the drag.
      if (tag.pinned) {
        const c = clampBoxToViewport({ left: tag.preferred.left, top: tag.preferred.top, width: tag.width, height: tag.height }, viewport);
        placements[tag.id] = { left: c.left, top: c.top, moved: false };
        placedBoxes.push({ left: c.left, top: c.top, width: tag.width, height: tag.height });
        memory[tag.id] = { left: c.left, top: c.top };
        continue;
      }

      let chosen = null;

      // 1. Hysteresis: the previous slot, if still valid and still close.
      const prev = previous && previous[tag.id] ? previous[tag.id] : null;
      if (prev) {
        const prevLeft = num(prev.left, NaN);
        const prevTop = num(prev.top, NaN);
        if (Number.isFinite(prevLeft) && Number.isFinite(prevTop)) {
          const box = clampBoxToViewport({ left: prevLeft, top: prevTop, width: tag.width, height: tag.height }, viewport);
          const closeEnough = Math.abs(box.left - tag.preferred.left) <= HYSTERESIS_KEEP_PX
            && Math.abs(box.top - tag.preferred.top) <= HYSTERESIS_KEEP_PX;
          if (closeEnough && !collidesWithAny(box, placedBoxes, gap, obstacles, false)) {
            chosen = box;
          }
        }
      }

      // 2. Candidate search. The PREFERRED spot wins whenever it is clear
      //    (no tag collision; and no name obstacle when a clear alternative
      //    exists) - "no visual change in uncrowded scenes". Only when the
      //    preferred spot is taken do the neat candidate slots (sides,
      //    diagonals, edge-aligned rows/columns) get a cost-based choice.
      if (!chosen) {
        const slots = candidateSlots(tag, placedBoxes, gap, viewport);
        const prefSlot = slots.length ? slots[0] : null;
        if (prefSlot
          && !collidesWithAny(prefSlot, placedBoxes, gap, [], false)
          && !collidesWithAny(prefSlot, placedBoxes, gap, obstacles, true)) {
          chosen = prefSlot;
        } else {
          let bestHard = null;
          let bestHardCost = Infinity;
          let bestSoft = null;
          let bestSoftCost = Infinity;
          for (const s of slots.slice(0, MAX_CANDIDATE_SLOTS * 4)) {
            if (collidesWithAny(s, placedBoxes, gap, [], false)) continue; // hard: tags only
            const cost = costOf(s, tag, placedBoxes);
            if (cost < bestHardCost) {
              bestHardCost = cost;
              bestHard = s;
            }
            if (!collidesWithAny(s, placedBoxes, gap, obstacles, true)) {
              if (cost < bestSoftCost) {
                bestSoftCost = cost;
                bestSoft = s;
              }
            }
          }
          // Prefer the obstacle-free slot when one is close; otherwise the
          // tag-vs-tag rule wins (never overlap a tag to avoid a name).
          if (bestSoft && bestSoftCost <= bestHardCost + HYSTERESIS_KEEP_PX) {
            chosen = bestSoft;
          } else {
            chosen = bestHard;
          }
        }
      }

      // 3. Crowded fallback: expanding rings of free slots.
      if (!chosen) {
        const free = ringSlots(tag, placedBoxes, gap, [], false, viewport, 48);
        if (free.length) {
          let bestCost = Infinity;
          for (const s of free) {
            const cost = costOf(s, tag, placedBoxes);
            if (cost < bestCost) {
              bestCost = cost;
              chosen = s;
            }
          }
        }
      }

      // 4. Truly cannot fit: keep it inside the viewport and minimize overlap
      //    with the already-placed tags (do not throw).
      if (!chosen) {
        let bestCost = Infinity;
        const stepX = Math.max(8, Math.round(tag.width / 2));
        const stepY = Math.max(8, Math.round(tag.height / 2));
        const maxX = Math.max(HOST_MARGIN_PX, viewport.width - HOST_MARGIN_PX - tag.width);
        const maxY = Math.max(HOST_MARGIN_PX, viewport.height - HOST_MARGIN_PX - tag.height);
        for (let x = HOST_MARGIN_PX; x <= maxX; x += stepX) {
          for (let y = HOST_MARGIN_PX; y <= maxY; y += stepY) {
            let overlap = 0;
            for (const p of placedBoxes) {
              if (rectsOverlap({ left: x, top: y, width: tag.width, height: tag.height }, p, 0)) overlap += 1;
            }
            const cost = overlap * 100000 + Math.abs(x - tag.anchor.x) + Math.abs(y - tag.anchor.y);
            if (cost < bestCost) {
              bestCost = cost;
              chosen = { left: x, top: y };
            }
          }
        }
        if (!chosen) chosen = clampBoxToViewport({ left: tag.preferred.left, top: tag.preferred.top, width: tag.width, height: tag.height }, viewport);
      }

      const moved = Math.abs(chosen.left - tag.preferred.left) > 1 || Math.abs(chosen.top - tag.preferred.top) > 1;
      placements[tag.id] = { left: chosen.left, top: chosen.top, moved };
      placedBoxes.push({ left: chosen.left, top: chosen.top, width: tag.width, height: tag.height });
      memory[tag.id] = { left: chosen.left, top: chosen.top };
    }

    return { placements, memory };
  }

  return {
    layoutNameTags,
    // Exposed for tests and diagnostics.
    rectsOverlap,
    clampBoxToViewport,
    compareTags,
    normalizeTags,
    candidateSlots,
    costOf,
    alignmentBonus,
    HOST_MARGIN_PX,
    MIN_TAG_GAP,
    HYSTERESIS_KEEP_PX,
  };
});