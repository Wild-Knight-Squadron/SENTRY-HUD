// SPDX-License-Identifier: GPL-3.0-only
/*
 * sentry-overlay-ui: the drop-in overlay drawing module (HUD-1 scaffold,
 * ticket 1412; HUD-3 name-tag look + placement, ticket 1414).
 *
 * Pure UMD module: draws player name tags from a documented data contract
 * (see README.md in this folder). It never depends on reader or lookup code
 * and never touches the network, so SENTRY-Overlay could adopt it later.
 *
 * Layout semantics follow SENTRY Overlay's in-game name tags (reference
 * only): the anchor places the NAME plate around the detected point (a
 * fraction of the game window rect); the info block sits on the RIGHT side
 * of the name at gapPx distance and falls back to the left when the right
 * side has no room inside the host. Stacked = one line per entry; inline =
 * one line joined by " · ". Everything drawn is pointer-events: none; the
 * host window decides click-through.
 */

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SentryOverlayUi = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const HOST_MARGIN_PX = 4;
  const TAG_NAME_MAX_CHARS = 24;
  const NAME_LINE_HEIGHT = 20;
  const BLOCK_LINE_HEIGHT = 18;
  const GAP_MIN = 0;
  const GAP_MAX = 24;

  const TONES = ["good", "bad", "neutral"];

  const ANCHORS = ["top", "topLeft", "topRight", "left", "right", "bottom", "bottomLeft", "bottomRight"];

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function toneOf(value) {
    return TONES.indexOf(value) !== -1 ? value : "neutral";
  }

  function hostSize(host) {
    const h = host && typeof host === "object" ? host : {};
    return {
      width: Math.max(1, Number(h.width) || 0),
      height: Math.max(1, Number(h.height) || 0),
    };
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[ch]));
  }

  function gapOf(cfg) {
    const raw = cfg && Number.isFinite(Number(cfg.gapPx)) ? Number(cfg.gapPx) : 4;
    return clamp(Math.trunc(raw), GAP_MIN, GAP_MAX);
  }

  function anchorOf(cfg) {
    const value = cfg && typeof cfg.anchor === "string" ? cfg.anchor : "right";
    return ANCHORS.indexOf(value) !== -1 ? value : "right";
  }

  // Normalize one payload tag. Returns null for junk (no usable name,
  // position outside 0..1, missing object). Never throws.
  function normalizeTag(tag) {
    const t = tag && typeof tag === "object" ? tag : {};
    const name = String(t.display == null ? "" : t.display).trim();
    if (!name) return null;
    const x = Number(t.x);
    const y = Number(t.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    const lines = (Array.isArray(t.lines) ? t.lines : [])
      .filter((l) => l && typeof l === "object" && String(l.text || "").trim())
      .slice(0, 6)
      .map((l) => ({ text: String(l.text).trim().slice(0, 80), tone: toneOf(l.tone) }));
    return {
      id: String(t.id == null ? name : t.id),
      name: name.slice(0, TAG_NAME_MAX_CHARS),
      x: clamp(x, 0, 1),
      y: clamp(y, 0, 1),
      tone: toneOf(t.tone),
      lines,
    };
  }

  function nameWidthOf(name) {
    return clamp(Math.round(String(name).length * 7) + 14, 64, 220);
  }

  function blockLineWidthOf(lines) {
    const longest = lines.reduce((acc, l) => Math.max(acc, String(l.text).length), 0);
    return longest ? clamp(longest * 7 + 14, 64, 220) : 0;
  }

  // Place one tag in pixels of the host. cfg: { anchor, layout, gapPx }.
  // Returns { left, top, lines, nameWidth, nameHeight, blockLeft, blockTop,
  // blockLineWidth, gap, anchor, layout } - same shape as SENTRY Overlay's
  // name-tags layoutTag (reference only).
  function layoutTag(tag, host, cfg) {
    const opts = cfg && typeof cfg === "object" ? cfg : {};
    const size = hostSize(host);
    const layout = opts.layout === "inline" ? "inline" : "stacked";
    const anchor = anchorOf(opts);
    const gap = gapOf(opts);
    const lines = Array.isArray(tag.lines) ? tag.lines : [];
    const nameWidth = nameWidthOf(tag.name);
    const nameHeight = NAME_LINE_HEIGHT;
    const blockLines = layout === "inline" && lines.length
      ? [{ text: lines.map((l) => l.text).join(" · "), tone: lines[0].tone }]
      : lines;
    const blockLineWidth = blockLineWidthOf(blockLines);
    const blockHeight = blockLines.length * BLOCK_LINE_HEIGHT;

    const px = clamp(Math.round((Number(tag.x) || 0) * size.width), 0, size.width);
    const py = clamp(Math.round((Number(tag.y) || 0) * size.height), 0, size.height);

    // The anchor places the name box around the detected point.
    let left;
    let top;
    if (anchor === "top" || anchor === "topLeft" || anchor === "topRight") {
      top = py - nameHeight - gap;
    } else if (anchor === "bottom" || anchor === "bottomLeft" || anchor === "bottomRight") {
      top = py + gap;
    } else {
      top = py - Math.round(nameHeight / 2);
    }
    if (anchor === "left" || anchor === "bottomLeft" || anchor === "topLeft") {
      left = px + gap;
    } else if (anchor === "right" || anchor === "bottomRight" || anchor === "topRight") {
      left = px - nameWidth - gap;
    } else {
      left = px;
    }
    left = clamp(left, HOST_MARGIN_PX, Math.max(HOST_MARGIN_PX, size.width - HOST_MARGIN_PX - nameWidth));
    top = clamp(top, HOST_MARGIN_PX, Math.max(HOST_MARGIN_PX, size.height - HOST_MARGIN_PX - nameHeight));

    // The info block sits on the right of the name at gapPx distance; when
    // the right side would leave the host, it falls back to the left.
    let blockLeft = left + nameWidth + gap;
    if (blockLeft + blockLineWidth > size.width - HOST_MARGIN_PX) {
      blockLeft = left - gap - blockLineWidth;
    }
    blockLeft = clamp(blockLeft, HOST_MARGIN_PX, Math.max(HOST_MARGIN_PX, size.width - HOST_MARGIN_PX - blockLineWidth));
    const blockTop = clamp(top, HOST_MARGIN_PX, Math.max(HOST_MARGIN_PX, size.height - HOST_MARGIN_PX - blockHeight));

    return {
      left,
      top,
      lines: blockLines,
      nameWidth,
      nameHeight,
      blockLeft,
      blockTop,
      blockLineWidth,
      blockLineHeight: BLOCK_LINE_HEIGHT,
      gap,
      anchor,
      layout,
    };
  }

  function tagHtml(tag, placed) {
    const info = placed.lines.length
      ? `<div class="sou-info" style="left:${placed.blockLeft - placed.left}px;top:${placed.blockTop - placed.top}px;max-width:${placed.blockLineWidth}px">`
        + placed.lines.map((l) => `<div class="sou-line" data-tone="${escapeHtml(l.tone)}">${escapeHtml(l.text)}</div>`).join("")
        + `</div>`
      : "";
    return `<div class="sou-tag" data-id="${escapeHtml(tag.id)}" style="left:${placed.left}px;top:${placed.top}px" data-tone="${escapeHtml(tag.tone)}">`
      + `<div class="sou-name">${escapeHtml(tag.name)}</div>`
      + info
      + `</div>`;
  }

  function create() {
    let layer = null;

    function ensureLayer(stage) {
      if (!stage || typeof stage.appendChild !== "function") return null;
      if (layer && layer.parentNode) return layer;
      const doc = stage.ownerDocument || (typeof document !== "undefined" ? document : null);
      if (!doc || typeof doc.createElement !== "function") return null;
      layer = doc.createElement("div");
      layer.className = "sou-layer";
      stage.appendChild(layer);
      return layer;
    }

    // Draw the payload into stage. cfg: { anchor, layout, gapPx } placement
    // options (HUD-3). Returns the number of tags drawn; never throws.
    function render(stage, payload, host, cfg) {
      const el = ensureLayer(stage);
      if (!el) return 0;
      const size = hostSize(host);
      const tags = (payload && Array.isArray(payload.tags) ? payload.tags : [])
        .map(normalizeTag)
        .filter(Boolean);
      const html = tags.map((tag) => tagHtml(tag, layoutTag(tag, size, cfg))).join("");
      el.innerHTML = html;
      return tags.length;
    }

    function clear() {
      if (layer) layer.innerHTML = "";
    }

    return { render, clear };
  }

  return {
    create,
    normalizeTag,
    layoutTag,
    escapeHtml,
    TONES,
    ANCHORS,
  };
});
