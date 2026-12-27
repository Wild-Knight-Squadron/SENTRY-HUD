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
 *
 * HUD-4 (ticket 1415): the payload carries mode ("play" | "interact"). In
 * interact mode the module shows the interact-mode chrome the host provides
 * (grid + "Interact mode" badge are host elements, toggled by the host
 * script). GitHub SENTRY-HUD-Source#15: the made-up sample contacts widgets
 * were removed; arrangement uses the real contacts and filter-list widgets
 * instead. Both modes draw only the payload tags.
 *
 * HUD-4 correction: widget dragging. render takes cfg.overrides ({ id ->
 * {x, y} }) applied per tag id BEFORE placement, so a position the player
 * moved in interact mode survives every repaint. In interact mode every
 * tag element also gets data-draggable="1" and the module calls cfg.onTag
 * (or cfg.onTagMove) at the end of each render so the host can bind drag
 * listeners (dragging in play mode is the host's gate: the window is
 * click-through, so no drag event can reach a tag there).
 *
 * HUD-4 correction 3 (CSP-safe placement): the overlay page ships
 * Content-Security-Policy style-src 'self', so the browser REFUSES inline
 * style attributes. tagHtml therefore emits no style attribute; render
 * applies every placed box through the CSSOM after insertion (placeTagNode),
 * which style-src 'self' allows, so the drawn widget is really at its
 * stored place (inline style attributes were dropped and the plate sat at
 * the host origin). Hosts keep style-src 'self'.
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

  // The mode a payload renders in: "interact" only when explicitly set,
  // "play" for anything else (missing, junk).
  function modeOf(payload) {
    const m = payload && typeof payload === "object" ? payload.mode : null;
    return m === "interact" ? "interact" : "play";
  }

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
      .slice(0, 8)
      .map((l) => ({ text: String(l.text).trim().slice(0, 80), tone: toneOf(l.tone) }));
    const dataUri = (v) => {
      const s = typeof v === "string" ? v.trim() : "";
      return s.indexOf("data:image/") === 0 ? s : "";
    };
    return {
      id: String(t.id == null ? name : t.id),
      name: name.slice(0, TAG_NAME_MAX_CHARS),
      x: clamp(x, 0, 1),
      y: clamp(y, 0, 1),
      tone: toneOf(t.tone),
      lines,
      playerAvatar: dataUri(t.playerAvatar),
      orgAvatar: dataUri(t.orgAvatar),
    };
  }

  // Matches CSS clamp(12px, 1.4vh, 18px) so width estimates stay accurate
  // at 1080p, 1440p (3440x1440 -> 18px font), and 4K without letting
  // .sou-info overlap .sou-name (SENTRY-HUD-Source#24).
  function nameFontPxOf(host) {
    const h = host && Number.isFinite(Number(host.height)) ? Number(host.height) : 1080;
    return clamp(h * 0.014, 12, 18);
  }

  function nameWidthOf(name, host) {
    const fontPx = nameFontPxOf(host);
    // Share Tech Mono + 0.04em letter-spacing is ~0.64em per glyph; add 18px
    // for 6px*2 horizontal padding + 1px*2 border + safety margin.
    const charW = fontPx * 0.66;
    return clamp(Math.ceil(String(name).length * charW) + 18, 64, 260);
  }

  function blockLineWidthOf(lines, host) {
    const longest = lines.reduce((acc, l) => Math.max(acc, String(l.text).length), 0);
    if (!longest) return 0;
    const infoFontPx = nameFontPxOf(host) * 0.8;
    const charW = infoFontPx * 0.58;
    return clamp(Math.ceil(longest * charW) + 18, 64, 260);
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
    // HUD #26 avatars keep the strip width; #24 (SENTRY-HUD-Source#24) keeps
    // host-aware name metrics so .sou-info never overlaps .sou-name.
    const AVATAR_PX = 18;
    const AVATAR_GAP = 4;
    const hasPlayerAv = Boolean(tag.playerAvatar);
    const hasOrgAv = Boolean(tag.orgAvatar);
    const avatarStrip = (hasPlayerAv ? AVATAR_PX + AVATAR_GAP : 0) + (hasOrgAv ? AVATAR_PX + AVATAR_GAP : 0);
    const nameWidth = nameWidthOf(tag.name, size) + avatarStrip;
    const nameHeight = Math.max(NAME_LINE_HEIGHT, Math.ceil(nameFontPxOf(size) * 1.25) + 6);
    // SENTRY-HUD-Source#49: the host may pass cfg.keepLineBreaks (the
    // custom name-tag template is on). Template mode keeps the user's
    // line breaks as separate lines even in inline layout; standard mode
    // (no flag) keeps the today's " · " join unchanged.
    const keepLineBreaks = opts.keepLineBreaks === true;
    const blockLines = !keepLineBreaks && layout === "inline" && lines.length
      ? [{ text: lines.map((l) => l.text).join(" · "), tone: lines[0].tone }]
      : lines;
    const blockLineWidth = blockLineWidthOf(blockLines, size);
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
      hasPlayerAv,
      hasOrgAv,
      avatarPx: AVATAR_PX,
      avatarGap: AVATAR_GAP,
    };
  }

  function tagHtml(tag, placed, interact) {
    // HUD-4 correction 3: NO inline style attribute anywhere. The overlay
    // page ships Content-Security-Policy style-src 'self' and the browser
    // refuses inline style attributes; the positions are applied through
    // the CSSOM after insertion (placeTagNode), which style-src 'self'
    // allows. The tag markup carries identity only.
    const info = placed.lines.length
      ? `<div class="sou-info" data-left="${placed.blockLeft - placed.left}" data-top="${placed.blockTop - placed.top}" data-max-width="${placed.blockLineWidth}">`
        + placed.lines.map((l) => `<div class="sou-line" data-tone="${escapeHtml(l.tone)}">${escapeHtml(l.text)}</div>`).join("")
        + `</div>`
      : "";
    // Issue #26: optional avatars left of the name. Only data: URIs (CSP
    // img-src 'self' data:). Missing avatar -> omit the img entirely.
    const avatars = [];
    if (tag.playerAvatar) {
      avatars.push(`<img class="sou-avatar sou-avatar-player" alt="" src="${escapeHtml(tag.playerAvatar)}" data-slot="0">`);
    }
    if (tag.orgAvatar) {
      avatars.push(`<img class="sou-avatar sou-avatar-org" alt="" src="${escapeHtml(tag.orgAvatar)}" data-slot="${tag.playerAvatar ? 1 : 0}">`);
    }
    const namePad = (placed.hasPlayerAv ? placed.avatarPx + placed.avatarGap : 0)
      + (placed.hasOrgAv ? placed.avatarPx + placed.avatarGap : 0);
    // HUD-4: in interact mode every tag is a drag handle; in play mode the
    // element stays fully inert (the window is click-through anyway).
    const dragAttr = interact ? ' data-draggable="1"' : "";
    return `<div class="sou-tag" data-id="${escapeHtml(tag.id)}" data-tone="${escapeHtml(tag.tone)}"${dragAttr}>`
      + avatars.join("")
      + `<div class="sou-name" data-pad-left="${namePad}">${escapeHtml(tag.name)}</div>`
      + info
      + `</div>`;
  }

  // HUD-4 correction 3: apply one placed box through the CSSOM after the
  // tag element has been inserted. style-src 'self' refuses inline style
  // ATTRIBUTES but allows the CSSOM (element.style.left = ...), so this is
  // the only way the drawn widget can reach its stored place on a page
  // like this. The info block offset travels as data attributes (the
  // inline style attribute the browser refuses) and is applied here too.
  // Returns true when the tag's own position was applied; never throws.
  function placeTagNode(node, placed, host) {
    if (!node || typeof node.style !== "object" || !node.style || !placed) return false;
    const left = Math.round(Number(placed.left)) || 0;
    const top = Math.round(Number(placed.top)) || 0;
    node.style.left = left + "px";
    node.style.top = top + "px";
    // The info block offset: also through the CSSOM (data attributes carry
    // the values the inline style attribute used to carry).
    const query = typeof node.querySelectorAll === "function" ? node.querySelectorAll.bind(node) : null;
    const nameEl = query ? query(".sou-name")[0] : null;
    const info = query ? query(".sou-info")[0] : null;
    if (info && typeof info.style === "object") {
      let infoLeft = Number(info.getAttribute ? info.getAttribute("data-left") : NaN);
      let infoTop = Number(info.getAttribute ? info.getAttribute("data-top") : NaN);
      const dataMax = Number(info.getAttribute ? info.getAttribute("data-max-width") : NaN);
      const gap = Number.isFinite(Number(placed.gap)) ? Number(placed.gap) : 4;
      // SENTRY-HUD-Source#24: verify against the real rendered .sou-name
      // bounding box (when in a real DOM) so .sou-info never overlaps .sou-name
      // regardless of display scaling or font metrics.
      if (nameEl && typeof nameEl.getBoundingClientRect === "function") {
        try {
          const nameRect = nameEl.getBoundingClientRect();
          const infoRect = typeof info.getBoundingClientRect === "function" ? info.getBoundingClientRect() : null;
          if (nameRect && Number.isFinite(nameRect.width) && nameRect.width > 0) {
            const actualNameW = Math.ceil(nameRect.width);
            const actualNameH = Math.ceil(nameRect.height || placed.nameHeight || NAME_LINE_HEIGHT);
            const actualInfoW = infoRect && Number.isFinite(infoRect.width) && infoRect.width > 0
              ? Math.ceil(infoRect.width)
              : (Number.isFinite(dataMax) ? dataMax : 0);
            const hostW = host && Number.isFinite(Number(host.width)) ? Number(host.width) : 0;
            if (Number.isFinite(infoLeft) && infoLeft >= 0) {
              infoLeft = Math.max(infoLeft, actualNameW + gap);
              if (hostW > 0 && left + infoLeft + actualInfoW > hostW - HOST_MARGIN_PX) {
                const leftSide = -(actualInfoW + gap);
                if (left + leftSide >= HOST_MARGIN_PX) {
                  infoLeft = leftSide;
                } else {
                  // Neither side fits horizontally: stack cleanly below .sou-name.
                  infoLeft = 0;
                  infoTop = actualNameH + gap;
                }
              }
            } else if (Number.isFinite(infoLeft) && infoLeft < 0 && actualInfoW > 0) {
              infoLeft = Math.min(infoLeft, -(actualInfoW + gap));
              if (left + infoLeft < HOST_MARGIN_PX) {
                infoLeft = 0;
                infoTop = actualNameH + gap;
              }
            }
          }
        } catch { /* fall back to layoutTag offset */ }
      }
      if (Number.isFinite(infoLeft)) info.style.left = infoLeft + "px";
      if (Number.isFinite(infoTop)) info.style.top = infoTop + "px";
      if (Number.isFinite(dataMax)) info.style.maxWidth = dataMax + "px";
    }
    return true;
    // Issue #26: position avatars left of the name plate via CSSOM only.
    if (query) {
      const avatars = query(".sou-avatar");
      const avatarPx = Number(placed.avatarPx) || 18;
      const avatarGap = Number(placed.avatarGap) || 4;
      for (let i = 0; i < avatars.length; i += 1) {
        const img = avatars[i];
        if (!img || typeof img.style !== "object") continue;
        const slot = Number(img.getAttribute && img.getAttribute("data-slot"));
        const slotN = Number.isFinite(slot) ? slot : i;
        img.style.left = (slotN * (avatarPx + avatarGap)) + "px";
        img.style.top = "0px";
        img.style.width = avatarPx + "px";
        img.style.height = avatarPx + "px";
      }
      const nameEl = query(".sou-name")[0];
      if (nameEl && typeof nameEl.style === "object") {
        const pad = Number(nameEl.getAttribute && nameEl.getAttribute("data-pad-left"));
        if (Number.isFinite(pad) && pad > 0) nameEl.style.left = pad + "px";
        else nameEl.style.left = "0px";
      }
    }

  }

  // HUD-4 correction: the inverse of layoutTag's point->box mapping. Given
  // the placed box (anchor, nameWidth, nameHeight, gap) and a desired
  // top-left in pixels, returns the { x, y } anchor-point fractions that
  // layoutTag would place the box at exactly that top-left. The host
  // reports this after a drag, so the stored position round-trips through
  // the current anchor/layout instead of jumping by the anchor offset.
  // The inverse is exact INSIDE the placement's own valid point range
  // (the anchor box inset by the host margin); the returned fractions are
  // clamped into that range, so the stored position can never be re-clamped
  // by layoutTag into a different place. Never throws.
  function positionForTopLeft(placed, host, left, top) {
    const p = placed && typeof placed === "object" ? placed : {};
    const size = hostSize(host);
    const anchor = typeof p.anchor === "string" ? p.anchor : "right";
    const nameWidth = Number(p.nameWidth) || 0;
    const nameHeight = Number(p.nameHeight) || 0;
    const gap = Number(p.gap) || 0;
    const L = Number(left) || 0;
    const T = Number(top) || 0;
    // Inverse of the vertical anchor mapping in layoutTag.
    let py;
    if (anchor === "top" || anchor === "topLeft" || anchor === "topRight") {
      py = T + nameHeight + gap;
    } else if (anchor === "bottom" || anchor === "bottomLeft" || anchor === "bottomRight") {
      py = T - gap;
    } else {
      py = T + Math.round(nameHeight / 2);
    }
    // Inverse of the horizontal anchor mapping in layoutTag.
    let px;
    if (anchor === "left" || anchor === "bottomLeft" || anchor === "topLeft") {
      px = L - gap;
    } else if (anchor === "right" || anchor === "bottomRight" || anchor === "topRight") {
      px = L + nameWidth + gap;
    } else {
      px = L;
    }
    // Clamp into the placement's own valid point range so the stored
    // fraction never re-clamps (layoutTag clamps the box to the host minus
    // the margin; the point range that maps onto it is the box inset by the
    // anchor offset).
    const nameH = Math.round(nameHeight / 2);
    let xmin;
    let xmax;
    let ymin;
    let ymax;
    if (anchor === "top" || anchor === "topLeft" || anchor === "topRight") {
      ymin = HOST_MARGIN_PX + nameHeight + gap;
      ymax = size.height - HOST_MARGIN_PX + nameHeight + gap;
    } else if (anchor === "bottom" || anchor === "bottomLeft" || anchor === "bottomRight") {
      ymin = HOST_MARGIN_PX - gap;
      ymax = size.height - HOST_MARGIN_PX - gap;
    } else {
      ymin = HOST_MARGIN_PX + nameH;
      ymax = size.height - HOST_MARGIN_PX - nameH;
    }
    if (anchor === "left" || anchor === "bottomLeft" || anchor === "topLeft") {
      xmin = HOST_MARGIN_PX - gap;
      xmax = size.width - HOST_MARGIN_PX - nameWidth - gap;
    } else if (anchor === "right" || anchor === "bottomRight" || anchor === "topRight") {
      xmin = HOST_MARGIN_PX + nameWidth + gap;
      xmax = size.width - HOST_MARGIN_PX + nameWidth + gap;
    } else {
      xmin = HOST_MARGIN_PX;
      xmax = size.width - HOST_MARGIN_PX;
    }
    // Degenerate ranges (tiny hosts) collapse to the midpoint.
    if (xmax < xmin) xmax = xmin = (xmin + xmax) / 2;
    if (ymax < ymin) ymax = ymin = (ymin + ymax) / 2;
    return {
      x: clamp(px, xmin, xmax) / size.width,
      y: clamp(py, ymin, ymax) / size.height,
    };
  }

  // SENTRY-HUD-Source#50: the collision box of one placed tag, estimated
  // from the placed geometry. The .sou-tag element itself measures 0x0 (its
  // children are all position:absolute), so the visible tag is the UNION of
  // its parts: the name plate (which already carries the avatar strip width)
  // and the info block (right, left or stacked below). Returns page-space
  // { left, top, width, height }. Pure; never throws.
  function collisionBoxOf(placed) {
    const p = placed && typeof placed === "object" ? placed : {};
    const left = Number(p.left) || 0;
    const top = Number(p.top) || 0;
    const nameWidth = Math.max(0, Number(p.nameWidth) || 0);
    const nameHeight = Math.max(0, Number(p.nameHeight) || 0);
    let right = left + nameWidth;
    let bottom = top + nameHeight;
    const blockLineWidth = Math.max(0, Number(p.blockLineWidth) || 0);
    if (blockLineWidth > 0) {
      const lineH = Math.max(0, Number(p.blockLineHeight) || 0);
      const lineCount = Array.isArray(p.lines) ? p.lines.length : 0;
      const blockHeight = lineCount * lineH;
      const blockLeft = Number(p.blockLeft) || left;
      const blockTop = Number(p.blockTop) || top;
      right = Math.max(right, blockLeft + blockLineWidth);
      bottom = Math.max(bottom, blockTop + blockHeight);
    }
    return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
  }

  // SENTRY-HUD-Source#50: the collision box of one DRAWN tag node. In a real
  // DOM the measured sizes win: the union of the visible children
  // (.sou-name, .sou-info, .sou-avatar) in page space. The .sou-tag element
  // itself measures 0x0, so the element rect is never used. Without a real
  // DOM (stub-node tests) the estimate from the placed geometry is the
  // fallback. Never throws.
  function collisionBoxForNode(node, placed, host) {
    const est = collisionBoxOf(placed);
    if (!node || typeof node.querySelectorAll !== "function") return est;
    try {
      const rects = [];
      const selectors = [".sou-name", ".sou-info", ".sou-avatar"];
      for (const sel of selectors) {
        const els = node.querySelectorAll(sel);
        if (!els || typeof els.length !== "number") continue;
        for (let i = 0; i < els.length; i += 1) {
          const el = els[i];
          if (!el || typeof el.getBoundingClientRect !== "function") continue;
          const r = el.getBoundingClientRect();
          if (!r || !Number.isFinite(r.left) || !Number.isFinite(r.top)) continue;
          const w = Number(r.width);
          const h = Number(r.height);
          if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) continue;
          rects.push({ left: r.left, top: r.top, width: w, height: h });
        }
      }
      if (!rects.length) return est;
      let left = Infinity;
      let top = Infinity;
      let right = -Infinity;
      let bottom = -Infinity;
      for (const r of rects) {
        if (r.left < left) left = r.left;
        if (r.top < top) top = r.top;
        if (r.left + r.width > right) right = r.left + r.width;
        if (r.top + r.height > bottom) bottom = r.top + r.height;
      }
      if (!Number.isFinite(left) || right - left <= 0 || bottom - top <= 0) return est;
      return { left, top, width: right - left, height: bottom - top };
    } catch {
      return est;
    }
  }

  // HUD-4: apply one stored position override to a normalized tag. Junk
  // (missing override, non-finite or out-of-range fractions) leaves the
  // tag untouched. Never throws.
  function applyPositionOverride(tag, override) {
    if (!override || typeof override !== "object") return tag;
    const x = Number(override.x);
    const y = Number(override.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return tag;
    if (x < 0 || x > 1 || y < 0 || y > 1) return tag;
    return Object.assign({}, tag, { x, y });
  }

  // Escape one id for a CSS attribute selector (querySelectorAll).
  function cssEscape(value) {
    return String(value == null ? "" : value).replace(/["'\\]/g, "\\$&");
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

    // Draw the payload into stage. cfg: { anchor, layout, gapPx, overrides,
    // applyPlacement, onTag, onTagMove } placement options (HUD-3) + HUD-4
    // drag hooks. cfg.applyPlacement defaults to the module's own
    // placeTagNode (CSSOM); the host may pass its own (stub DOM tests).
    // The module itself never moves a widget.
    // payload.mode: both modes draw only the payload tags (the sample
    // contacts widgets were removed, SENTRY-HUD-Source#15); interact mode
    // adds the drag surface (draggable marks + hooks) on top.
    // cfg.overrides ({ id -> {x, y} }) replaces a tag's position before
    // placement (the player's arrangement); cfg.onTag(tagEl) and
    // cfg.onTagMove(tagEl, ev) are called for every drawn tag element at
    // the end of the render so the host can bind drag handlers (host
    // gates: dragging must never run in play mode). Returns the number of
    // tags drawn; never throws.
    function render(stage, payload, host, cfg) {
      const el = ensureLayer(stage);
      if (!el) return 0;
      const opts = cfg && typeof cfg === "object" ? cfg : {};
      // SENTRY-HUD-Source#24: honor "Show name tags in the overlay" toggle.
      if (opts.enabled === false) {
        el.innerHTML = "";
        return 0;
      }
      const size = hostSize(host);
      const sourceTags = (payload && Array.isArray(payload.tags) ? payload.tags : [])
        .map(normalizeTag)
        .filter(Boolean);
      const tags = sourceTags;
      const interact = modeOf(payload) === "interact";
      const overrides = opts.overrides && typeof opts.overrides === "object" ? opts.overrides : null;
      const placedTags = [];
      const html = tags.map((tag) => {
        const t = overrides
          ? applyPositionOverride(tag, overrides[String(tag.id)])
          : tag;
        const placed = layoutTag(t, size, opts);
        placedTags.push({ tag: t, placed });
        return tagHtml(t, placed, interact);
      }).join("");
      el.innerHTML = html;
      // HUD-4 correction 3: apply every placed box through the CSSOM right
      // after insertion (the inline style attribute would be refused by
      // the overlay page's style-src 'self'). The host can swap the applier
      // (cfg.applyPlacement); the module default is placeTagNode.
      const applyPlacement = typeof opts.applyPlacement === "function"
        ? opts.applyPlacement
        : placeTagNode;
      if (typeof el.querySelectorAll === "function") {
        placedTags.forEach((entry) => {
          const node = el.querySelectorAll('.sou-tag[data-id="' + cssEscape(entry.tag.id) + '"]')[0];
          if (node) applyPlacement(node, entry.placed, size);
        });
      }
      // SENTRY-HUD-Source#50: collision-aware placement. Runs AFTER every
      // tag is inserted and its info block placed: one batched DOM-read
      // pass (measure every tag's union box), one solve, one batched DOM
      // write pass (only the moved tags). The solver is injected by the
      // host (cfg.collision.solve) so this package stays DOM/dependency
      // free; without cfg.collision the render is exactly as before.
      const collision = opts.collision && typeof opts.collision === "object" ? opts.collision : null;
      if (collision && typeof collision.solve === "function" && placedTags.length > 1) {
        try {
          applyCollisionLayer(el, placedTags, size, opts, collision);
        } catch { /* a layout failure never breaks the draw */ }
      }
      if (interact) {
        const onTag = typeof opts.onTag === "function" ? opts.onTag : null;
        const onTagMove = typeof opts.onTagMove === "function" ? opts.onTagMove : null;
        if (onTag && typeof el.querySelectorAll === "function") {
          placedTags.forEach((entry) => {
            const node = el.querySelectorAll('.sou-tag[data-id="' + cssEscape(entry.tag.id) + '"]')[0];
            if (node) onTag(node, entry);
          });
        }
        if (onTagMove && typeof el.querySelectorAll === "function") {
          el.querySelectorAll(".sou-tag[data-draggable]").forEach((node) => {
            node.addEventListener("pointermove", (ev) => onTagMove(node, ev));
          });
        }
      }
      return tags.length;
    }

    // SENTRY-HUD-Source#50: the collision pass. READ pass: measure every
    // tag's collision box (measured children when a real DOM is present,
    // the placed-geometry estimate otherwise). SOLVE: one call into the
    // injected solver (deterministic, hysteresis via collision.memory).
    // WRITE pass: only the moved tags get new CSSOM positions. No read and
    // write interleaved per tag (no layout thrashing).
    function applyCollisionLayer(el, placedTags, size, opts, collision) {
      const inputs = [];
      const nodesById = new Map();
      for (const entry of placedTags) {
        const node = el.querySelectorAll('.sou-tag[data-id="' + cssEscape(entry.tag.id) + '"]')[0];
        if (!node) continue;
        const box = collisionBoxForNode(node, entry.placed, size);
        nodesById.set(entry.tag.id, { node, entry });
        inputs.push({
          id: entry.tag.id,
          anchor: {
            x: (Number(entry.tag.x) || 0) * size.width,
            y: (Number(entry.tag.y) || 0) * size.height,
          },
          preferred: { left: entry.placed.left, top: entry.placed.top },
          width: box.width,
          height: box.height,
          pinned: entry.tag.id === collision.pinnedId,
        });
      }
      if (inputs.length < 2) return;
      const result = collision.solve({
        tags: inputs,
        viewport: { width: size.width, height: size.height },
        gapPx: opts.gapPx,
        obstacles: Array.isArray(collision.obstacles) ? collision.obstacles : [],
        previous: collision.memory && typeof collision.memory === "object" ? collision.memory : null,
      });
      const placements = result && result.placements && typeof result.placements === "object" ? result.placements : null;
      if (!placements) return;
      // Keep the frame-to-frame memory in the host's object (in place, so
      // the host's reference stays live across repaints).
      if (collision.memory && typeof collision.memory === "object" && result.memory && typeof result.memory === "object") {
        for (const key of Object.keys(collision.memory)) delete collision.memory[key];
        Object.assign(collision.memory, result.memory);
      }
      // WRITE pass: only moved tags.
      for (const id of Object.keys(placements)) {
        const found = nodesById.get(id);
        const place = placements[id];
        if (!found || !place) continue;
        const left = Math.round(Number(place.left));
        const top = Math.round(Number(place.top));
        if (!Number.isFinite(left) || !Number.isFinite(top)) continue;
        if (left === found.entry.placed.left && top === found.entry.placed.top) continue;
        found.entry.placed.left = left;
        found.entry.placed.top = top;
        if (found.node && typeof found.node.style === "object") {
          found.node.style.left = left + "px";
          found.node.style.top = top + "px";
        }
      }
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
    modeOf,
    applyPositionOverride,
    positionForTopLeft,
    placeTagNode,
    collisionBoxOf,
    collisionBoxForNode,
    cssEscape,
    TONES,
    ANCHORS,
  };
});
