// SPDX-License-Identifier: GPL-3.0-only
/*
 * sentry-overlay-ui: the drop-in overlay drawing module (HUD-1, ticket 1412).
 *
 * Pure UMD module: draws player name tags from a documented data contract
 * (see README.md in this folder). It never depends on reader or lookup code
 * and never touches the network, so SENTRY-Overlay could adopt it later.
 *
 * Layout semantics follow SENTRY Overlay's in-game name tags (reference
 * only): a tag sits at a fraction of the game window rect; the name plate
 * is clamped inside the host and the info lines stack under it. Everything
 * drawn is pointer-events: none; the host window decides click-through.
 */

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SentryOverlayUi = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const HOST_MARGIN_PX = 4;
  const TAG_NAME_MAX_CHARS = 24;

  const TONES = ["good", "bad", "neutral"];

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

  // Position one tag in pixels of the host: the name plate is centered on
  // the detected point and clamped inside the host margin; info lines stack
  // under the name plate.
  function layoutTag(tag, host) {
    const NAME_W = 180;
    const NAME_H = 24;
    const LINE_H = 18;
    const blockH = NAME_H + tag.lines.length * LINE_H;
    const px = Math.round(tag.x * host.width);
    const py = Math.round(tag.y * host.height);
    const left = clamp(px - Math.round(NAME_W / 2), HOST_MARGIN_PX, Math.max(HOST_MARGIN_PX, host.width - HOST_MARGIN_PX - NAME_W));
    const top = clamp(py - Math.round(NAME_H / 2), HOST_MARGIN_PX, Math.max(HOST_MARGIN_PX, host.height - HOST_MARGIN_PX - blockH));
    return { left, top, width: NAME_W, lineHeight: LINE_H };
  }

  function tagHtml(tag, placed) {
    const lines = tag.lines.map((l) =>
      `<div class="sou-line" data-tone="${escapeHtml(l.tone)}">${escapeHtml(l.text)}</div>`
    ).join("");
    return `<div class="sou-tag" data-id="${escapeHtml(tag.id)}" style="left:${placed.left}px;top:${placed.top}px" data-tone="${escapeHtml(tag.tone)}">`
      + `<div class="sou-name">${escapeHtml(tag.name)}</div>`
      + (lines ? `<div class="sou-lines">${lines}</div>` : "")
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

    // Draw the payload into stage. Returns the number of tags drawn;
    // never throws (junk payload -> nothing drawn, count 0).
    function render(stage, payload, host) {
      const el = ensureLayer(stage);
      if (!el) return 0;
      const size = hostSize(host);
      const tags = (payload && Array.isArray(payload.tags) ? payload.tags : [])
        .map(normalizeTag)
        .filter(Boolean);
      const html = tags.map((tag) => tagHtml(tag, layoutTag(tag, size))).join("");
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
    escapeHtml,
    TONES,
  };
});
