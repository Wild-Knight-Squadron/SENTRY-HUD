// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: the Overlay Layout editor (issue #43) - a live,
 * compositor-style demonstration of the in-game name-reader overlay in
 * the control/settings window.
 *
 * The canvas shows the current overlay with the current settings: sample
 * name tags drawn by the real packages/sentry-overlay-ui module, the
 * filter-list widgets in their arranged places, and the interact-mode
 * chrome for realism. The user can
 *   - drag a name-tag plate to move every detected tag by that offset
 *     (stored as overlayLayout.tagOffset, fractions of the overlay size),
 *   - drag a list widget to move it (stored in widgetPositions through
 *     the existing validated hud:widget-move path),
 *   - drag any item's edges/corners to resize it (list widgets store
 *     overlayLayout.lists sizes; the name tag stores overlayLayout.
 *     tagScalePct),
 * with grid snap, alignment guides, arrow-key nudges and a Reset layout.
 * Every change applies to the real overlay immediately and persists.
 *
 * CSP safety (settings.html ships style-src 'self'): no inline style
 * attributes anywhere. Every placed/sized box is written through the
 * CSSOM (node.style.*), and the markup carries identity/data attributes
 * only. Sample data only: no real player handles, no network calls.
 *
 * UMD: loaded by settings.html with a plain <script> tag and by the unit
 * tests through require. Depends on SentryOverlayUi, SentryHudListTable
 * and SentryHudOverlayLayout globals (all loaded before this script).
 */

(function (globalRoot, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    globalRoot.SentryHudOverlayEditor = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var root = typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : {});
  var layoutModel = root.SentryHudOverlayLayout || null;
  var overlayUi = root.SentryOverlayUi || null;

  // The demo canvas aspect ratio (the real overlay follows the game
  // window; the settings panel cannot know it, so 16:9 is the fallback
  // the issue names).
  var ASPECT_FALLBACK = layoutModel && layoutModel.ASPECT_FALLBACK
    ? layoutModel.ASPECT_FALLBACK
    : 16 / 9;
  var GRID_PX = layoutModel && layoutModel.GRID_PX ? layoutModel.GRID_PX : 16;

  // --- Neutral sample data (no real player handles, no network) --------
  // A tiny generated data: avatar (settings CSP allows data: images).
  function sampleAvatar(color) {
    return "data:image/svg+xml;utf8," + encodeURIComponent(
      "<svg xmlns='http://www.w3.org/2000/svg' width='42' height='42'>" +
      "<rect width='42' height='42' fill='" + color + "'/></svg>");
  }

  var SAMPLE_TAGS = [
    {
      id: "sample-alpha", display: "SynthPilotA", x: 0.32, y: 0.30, tone: "neutral",
      playerAvatar: sampleAvatar("#123a52"),
      orgAvatar: sampleAvatar("#3a2a12"),
      lines: [{ text: "Wing Watch", tone: "neutral" }],
    },
    {
      id: "sample-beta", display: "SynthPilotB", x: 0.62, y: 0.46, tone: "good",
      playerAvatar: sampleAvatar("#1d4a34"),
      lines: [{ text: "Salvage Ops", tone: "good" }],
    },
    {
      id: "sample-gamma", display: "SynthPilotC", x: 0.44, y: 0.66, tone: "bad",
      lines: [{ text: "Pirate suspected", tone: "bad" }],
    },
    {
      id: "sample-delta", display: "SynthPilotD", x: 0.72, y: 0.24, tone: "neutral",
      orgAvatar: sampleAvatar("#402040"),
      lines: [{ text: "Main org: WKS", tone: "neutral" }],
    },
  ];

  // Two sample filter-list widgets (compact views; the demo does not need
  // the full payload to look like the overlay).
  var SAMPLE_LISTS = [
    {
      id: "wing-watch", name: "Wing Watch",
      rows: [
        { name: "SynthPilotA", org: "WKS", rep: 42 },
        { name: "SynthPilotB", org: "WKS", rep: 17 },
      ],
    },
    {
      id: "salvage-crew", name: "Salvage Crew",
      rows: [
        { name: "SynthPilotC", org: "", rep: null },
      ],
    },
  ];

  // --- Pure geometry helpers (shared with the main-process model) ------

  function clampNum(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function finiteNum(raw) {
    if (raw === null || raw === undefined || raw === "") return NaN;
    var n = Number(raw);
    return Number.isFinite(n) ? n : NaN;
  }

  // The demo canvas size for a given panel width (the height follows the
  // aspect ratio; tiny panels collapse to a 1 px floor so nothing throws).
  function canvasSizeFor(panelWidth, panelHeight) {
    var w = Math.max(1, Math.floor(finiteNum(panelWidth) || 1));
    var hMax = Math.max(1, Math.floor(finiteNum(panelHeight) || 1));
    var h = Math.round(w / ASPECT_FALLBACK);
    if (h > hMax) h = hMax;
    return { width: w, height: Math.max(1, h) };
  }

  // Move a tag by (dx, dy) CANVAS pixels: convert to overlay fractions
  // (the persisted coordinate system) and clamp -0.5..0.5.
  function tagOffsetFromPixels(dx, dy, size) {
    var sw = Math.max(1, finiteNum(size && size.width) || 1);
    var sh = Math.max(1, finiteNum(size && size.height) || 1);
    var lim = layoutModel && layoutModel.TAG_OFFSET_MAX ? layoutModel.TAG_OFFSET_MAX : 0.5;
    return {
      dx: clampNum((finiteNum(dx) || 0) / sw, -lim, lim),
      dy: clampNum((finiteNum(dy) || 0) / sh, -lim, lim),
    };
  }

  // The tag scale percent from a resize delta: the scale grows with the
  // dragged diagonal, clamped 50..200 like the persisted model.
  function tagScaleFromResize(baseW, baseH, newW, newH) {
    var bw = Math.max(1, finiteNum(baseW) || 1);
    var bh = Math.max(1, finiteNum(baseH) || 1);
    var nw = Math.max(1, finiteNum(newW) || 1);
    var nh = Math.max(1, finiteNum(newH) || 1);
    var scale = Math.sqrt((nw * nh) / (bw * bh)) * 100;
    var lim = layoutModel && layoutModel.TAG_SCALE_MAX ? layoutModel.TAG_SCALE_MAX : 200;
    return clampNum(Math.round(scale), layoutModel && layoutModel.TAG_SCALE_MIN ? layoutModel.TAG_SCALE_MIN : 50, lim);
  }

  // List widget sizes from a resized canvas-pixel box: the percent is
  // relative to the widget's natural (100%) size, which the demo measures
  // from the drawn card at 100%. Clamped 50..300 like the model.
  function listSizesFromPixels(box, natural) {
    var nw = Math.max(1, finiteNum(natural && natural.width) || 1);
    var nh = Math.max(1, finiteNum(natural && natural.height) || 1);
    var w = Math.max(1, finiteNum(box && box.width) || nw);
    var h = Math.max(1, finiteNum(box && box.height) || nh);
    var min = layoutModel && layoutModel.LIST_SIZE_MIN ? layoutModel.LIST_SIZE_MIN : 50;
    var max = layoutModel && layoutModel.LIST_SIZE_MAX ? layoutModel.LIST_SIZE_MAX : 300;
    return {
      wPct: clampNum(Math.round((w / nw) * 100), min, max),
      hPct: clampNum(Math.round((h / nh) * 100), min, max),
    };
  }

  // Convert a canvas-pixel box top-left to the persisted fraction place
  // (0..1) for widgetPositions.
  function boxToFractions(box, size) {
    var sw = Math.max(1, finiteNum(size && size.width) || 1);
    var sh = Math.max(1, finiteNum(size && size.height) || 1);
    return {
      x: clampNum((finiteNum(box && box.left) || 0) / sw, 0, 1),
      y: clampNum((finiteNum(box && box.top) || 0) / sh, 0, 1),
    };
  }

  // SENTRY-HUD-Source#42: the player-tag avatar base size (the overlay-ui
  // module default and the contacts-settings default must agree).
  var AVATAR_BASE_PX = 42;
  var AVATAR_SCALE_MIN = 25;
  var AVATAR_SCALE_MAX = 200;

  // The avatar scale percent from the widget settings (junk -> 100).
  function normalizeAvatarScalePct(raw) {
    var n = Number(raw);
    if (!Number.isFinite(n)) return 100;
    return clampNum(Math.trunc(n), AVATAR_SCALE_MIN, AVATAR_SCALE_MAX);
  }

  // round(42 * pct / 100), the same mapping the overlay uses (the #42 rule).
  function avatarPxFor(scalePct) {
    return Math.round((AVATAR_BASE_PX * normalizeAvatarScalePct(scalePct)) / 100);
  }

  // SENTRY-HUD-Source#42 + #43: the demo sample tags follow the saved
  // avatar settings: the player/org avatar toggles decide which sample
  // tags carry an avatar (same rule as the real overlay: the img is
  // omitted when the setting is off), and the size comes from
  // avatarScalePct through the render config's avatarPx (the module
  // draws it at that size). Junk settings fall back to the defaults
  // (toggles on, 100% = 42 px) so the demo never breaks.
  function sampleTagsFor(settings) {
    var s = settings && typeof settings === "object" ? settings : {};
    var showPlayer = s.showPlayerAvatar !== false;
    var showOrg = s.showMainOrgAvatar !== false;
    var tags = [];
    for (var i = 0; i < SAMPLE_TAGS.length; i += 1) {
      var t = SAMPLE_TAGS[i];
      var copy = {};
      for (var k in t) {
        if (Object.prototype.hasOwnProperty.call(t, k)) copy[k] = t[k];
      }
      if (copy.playerAvatar && !showPlayer) delete copy.playerAvatar;
      if (copy.orgAvatar && !showOrg) delete copy.orgAvatar;
      tags.push(copy);
    }
    return tags;
  }

  // --- The editor controller -------------------------------------------

  function createEditor(deps) {
    var d = deps && typeof deps === "object" ? deps : {};
    var doc = d.document || (typeof document !== "undefined" ? document : null);
    var bridge = d.bridge || (typeof window !== "undefined" ? window.sentryHudOverlayLayout : null) || null;

    var canvasEl = d.canvas || null;
    var stageEl = d.stage || null;
    var statusEl = d.status || null;
    var errorEl = d.error || null;
    var snapEl = d.snap || null;
    var resetBtn = d.reset || null;

    var size = { width: 640, height: 360 };
    var settings = null;   // widget settings payload (widget-settings:get)
    var layout = null;     // overlay layout block (overlay-layout:get)
    var positions = {};    // arranged widget positions book
    var listsPayload = null; // contact-lists:get display payload
    var selected = null;   // { kind: "tag"|"list", id, box }
    var drag = null;       // active pointer drag state
    var snapOn = true;

    function setStatus(text) {
      if (statusEl && typeof statusEl.textContent !== "undefined") {
        statusEl.textContent = String(text == null ? "" : text);
      }
    }

    function setError(text) {
      if (!errorEl) return;
      var t = String(text == null ? "" : text);
      if (t) {
        errorEl.textContent = t;
        if (typeof errorEl.removeAttribute === "function") errorEl.removeAttribute("hidden");
        if (typeof errorEl.setAttribute === "function") errorEl.setAttribute("hidden", "false");
      } else if (typeof errorEl.setAttribute === "function") {
        errorEl.setAttribute("hidden", "");
      }
    }

    // --- drawing ---------------------------------------------------------

    function drawTags() {
      if (!stageEl || !overlayUi || typeof overlayUi.create !== "function") return;
      var stage = stageEl;
      var cfg = {
        enabled: true,
        layout: settings && settings.layout === "inline" ? "inline" : "stacked",
        anchor: settings && typeof settings.anchor === "string" ? settings.anchor : "right",
        gapPx: Number.isFinite(Number(settings && settings.gapPx)) ? Number(settings.gapPx) : 4,
        // SENTRY-HUD-Source#42: the demo draws the sample tags at the
        // saved avatar size (round(42 * avatarScalePct / 100)).
        avatarPx: avatarPxFor(settings ? settings.avatarScalePct : 100),
        tagOffset: layout ? layout.tagOffset : { dx: 0, dy: 0 },
        tagScalePct: layout ? layout.tagScalePct : 100,
      };
      var ui = overlayUi.create();
      // SENTRY-HUD-Source#42: the sample tags follow the avatar toggles
      // (the img is omitted when the setting is off, same as the overlay).
      ui.render(stage, { mode: "interact", tags: sampleTagsFor(settings) }, size, cfg);
    }

    function buildListCard(v) {
      if (!doc || typeof doc.createElement !== "function") return null;
      var card = doc.createElement("section");
      card.className = "overlay-lists-card";
      if (card.dataset) card.dataset.list = String(v.id == null ? "" : v.id);
      var head = doc.createElement("h3");
      head.className = "overlay-lists-name";
      head.textContent = String(v.name == null ? v.id : v.name);
      card.appendChild(head);
      var ul = doc.createElement("ul");
      ul.className = "overlay-lists-rows";
      var rows = Array.isArray(v.rows) ? v.rows : [];
      for (var i = 0; i < rows.length; i += 1) {
        var r = rows[i];
        if (!r) continue;
        var li = doc.createElement("li");
        li.className = "overlay-lists-row";
        var nameEl = doc.createElement("span");
        nameEl.className = "overlay-lists-handle";
        nameEl.textContent = String(r.name == null ? "" : r.name);
        li.appendChild(nameEl);
        var detail = [];
        if (r.org) detail.push(String(r.org));
        if (r.rep !== null && r.rep !== undefined && Number.isFinite(Number(r.rep))) {
          detail.push("Rep " + String(r.rep));
        }
        if (detail.length) {
          var meta = doc.createElement("span");
          meta.className = "overlay-lists-meta";
          meta.textContent = detail.join(" \u00b7 ");
          li.appendChild(meta);
        }
        ul.appendChild(li);
      }
      if (!rows.length) {
        var empty = doc.createElement("li");
        empty.className = "overlay-lists-empty";
        empty.textContent = "No matching players yet.";
        ul.appendChild(empty);
      }
      card.appendChild(ul);
      var count = doc.createElement("p");
      count.className = "overlay-lists-count";
      count.textContent = rows.length + " player" + (rows.length === 1 ? "" : "s");
      card.appendChild(count);
      return card;
    }

    function drawLists() {
      if (!stageEl) return;
      var shown = listsPayload && Array.isArray(listsPayload.lists) && listsPayload.lists.length
        ? listsPayload.lists.map(function (v) {
            return {
              id: v && v.id != null ? v.id : "",
              name: v && v.name != null ? v.name : (v && v.id != null ? v.id : ""),
              rows: v && Array.isArray(v.rows) ? v.rows.slice(0, 2) : [],
            };
          })
        : SAMPLE_LISTS;
      var combined = listsPayload && listsPayload.overlayLayout === "combined";
      var panel = doc.createElement("div");
      panel.className = "overlay-lists";
      panel.setAttribute("data-ole-lists", "1");
      var widgetId = combined ? "list:combined" : null;
      if (combined) {
        var wrap = doc.createElement("section");
        wrap.className = "overlay-lists-combined";
        if (wrap.dataset) wrap.dataset.list = "";
        var title = doc.createElement("h2");
        title.className = "overlay-lists-combined-title";
        title.textContent = "Filter Lists";
        wrap.appendChild(title);
        for (var c = 0; c < shown.length; c += 1) {
          var sec = doc.createElement("div");
          sec.className = "overlay-lists-section";
          if (sec.dataset) sec.dataset.list = String(shown[c].id == null ? "" : shown[c].id);
          var inner = buildListCard(shown[c]);
          if (inner) {
            while (inner.firstChild) sec.appendChild(inner.firstChild);
          }
          wrap.appendChild(sec);
        }
        panel.appendChild(wrap);
      } else {
        for (var k = 0; k < shown.length; k += 1) {
          var card = buildListCard(shown[k]);
          if (card) panel.appendChild(card);
        }
      }
      // Place each widget at its saved fraction (the real overlay does the
      // same through bindListWidgetDrag); unplaced widgets keep the CSS
      // default place. Sizes scale through the CSSOM (CSP-safe).
      var cards = panel.querySelectorAll ? panel.querySelectorAll("[data-list]") : [];
      var sizes = layout && layout.lists ? layout.lists : {};
      for (var i = 0; i < cards.length; i += 1) {
        var node = cards[i];
        if (!node || !node.style) continue;
        var id = combined ? widgetId : "list:" + String(node.getAttribute ? node.getAttribute("data-list") : "");
        var saved = positions[id];
        if (saved && Number.isFinite(Number(saved.x)) && Number.isFinite(Number(saved.y))) {
          node.classList && node.classList.add && node.classList.add("overlay-lists-placed");
          node.style.left = Math.round(Number(saved.x) * size.width) + "px";
          node.style.top = Math.round(Number(saved.y) * size.height) + "px";
        }
        var sz = sizes[id];
        if (sz && (Number(sz.wPct) !== 100 || Number(sz.hPct) !== 100)) {
          node.style.transform = "scale(" + (Number(sz.wPct) / 100) + ", " + (Number(sz.hPct) / 100) + ")";
          node.style.transformOrigin = "0 0";
        }
      }
      stageEl.appendChild(panel);
    }

    function drawChrome() {
      if (!stageEl || !doc) return;
      var grid = doc.createElement("div");
      grid.className = "overlay-grid";
      grid.setAttribute("data-ole-grid", "1");
      grid.hidden = false;
      stageEl.appendChild(grid);
      var badge = doc.createElement("div");
      badge.className = "overlay-mode-badge";
      badge.setAttribute("data-ole-badge", "1");
      badge.textContent = "Interact mode";
      stageEl.appendChild(badge);
      var done = doc.createElement("button");
      done.type = "button";
      done.className = "overlay-done";
      done.setAttribute("data-ole-done", "1");
      done.textContent = "Done";
      stageEl.appendChild(done);
      var account = doc.createElement("div");
      account.className = "overlay-account";
      account.setAttribute("data-ole-account", "1");
      account.textContent = "Signed out";
      stageEl.appendChild(account);
    }

    function render() {
      if (!stageEl) return;
      // Clear the stage but keep the element itself (CSP-safe: no innerHTML
      // with style attributes; the overlay module manages its own layer).
      while (stageEl.firstChild) stageEl.removeChild(stageEl.firstChild);
      drawChrome();
      drawLists();
      drawTags();
      drawSelection();
    }

    function drawSelection() {
      if (!stageEl || !doc) return;
      var old = stageEl.querySelectorAll ? stageEl.querySelectorAll("[data-ole-sel]") : [];
      for (var i = 0; i < old.length; i += 1) {
        if (old[i] && old[i].parentNode) old[i].parentNode.removeChild(old[i]);
      }
      if (!selected || !selected.box) return;
      var box = selected.box;
      var outline = doc.createElement("div");
      outline.className = "ole-selection";
      outline.setAttribute("data-ole-sel", "1");
      outline.style.left = box.left + "px";
      outline.style.top = box.top + "px";
      outline.style.width = Math.max(1, box.width) + "px";
      outline.style.height = Math.max(1, box.height) + "px";
      stageEl.appendChild(outline);
      var handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
      for (var h = 0; h < handles.length; h += 1) {
        var handle = doc.createElement("div");
        handle.className = "ole-handle ole-handle-" + handles[h];
        handle.setAttribute("data-ole-handle", handles[h]);
        handle.setAttribute("data-ole-sel", "1");
        handle.style.left = handlePos(handles[h], box).x + "px";
        handle.style.top = handlePos(handles[h], box).y + "px";
        stageEl.appendChild(handle);
      }
      var label = doc.createElement("div");
      label.className = "ole-label";
      label.setAttribute("data-ole-sel", "1");
      label.textContent = selected.label || "";
      label.style.left = box.left + "px";
      label.style.top = (box.top - 18) + "px";
      stageEl.appendChild(label);
    }

    function handlePos(handle, box) {
      var cx = box.left + box.width / 2;
      var cy = box.top + box.height / 2;
      var x = box.left;
      var y = box.top;
      if (handle.indexOf("e") !== -1) x = box.left + box.width;
      if (handle.indexOf("w") !== -1) x = box.left;
      if (handle.indexOf("n") !== -1) y = box.top;
      if (handle.indexOf("s") !== -1) y = box.top + box.height;
      if (handle === "n" || handle === "s") x = cx;
      if (handle === "e" || handle === "w") y = cy;
      return { x: x - 4, y: y - 4 };
    }

    // --- item boxes ------------------------------------------------------

    function itemBoxes() {
      var boxes = [];
      if (stageEl && stageEl.querySelectorAll) {
        var tags = stageEl.querySelectorAll(".sou-tag");
        for (var i = 0; i < tags.length; i += 1) {
          var node = tags[i];
          var id = node.getAttribute ? node.getAttribute("data-id") : "";
          boxes.push({
            kind: "tag",
            id: String(id == null ? "" : id),
            label: String(id == null ? "" : id),
            node: node,
            box: nodeBox(node),
          });
        }
        var cards = stageEl.querySelectorAll("[data-ole-lists] [data-list]");
        for (var k = 0; k < cards.length; k += 1) {
          var card = cards[k];
          var lid = card.getAttribute ? card.getAttribute("data-list") : "";
          // In the combined layout only the outer widget is movable; the
          // sections inside it are content, not items.
          if (listsPayload && listsPayload.overlayLayout === "combined" && card.className && card.className.indexOf("overlay-lists-combined") !== -1) {
            boxes.push({
              kind: "list",
              id: "list:combined",
              label: "Filter Lists (combined)",
              node: card,
              box: nodeBox(card),
            });
            continue;
          }
          if (listsPayload && listsPayload.overlayLayout === "combined") continue;
          boxes.push({
            kind: "list",
            id: "list:" + String(lid == null ? "" : lid),
            label: "List: " + String(lid == null ? "" : lid),
            node: card,
            box: nodeBox(card),
          });
        }
      }
      return boxes;
    }

    function nodeBox(node) {
      if (!node) return { left: 0, top: 0, width: 0, height: 0 };
      if (typeof node.getBoundingClientRect === "function") {
        try {
          var rect = node.getBoundingClientRect();
          if (rect && Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width > 0 && rect.height > 0) {
            return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
          }
        } catch { /* fall through to the CSSOM values */ }
      }
      var left = node.style ? parseFloat(node.style.left) : NaN;
      var top = node.style ? parseFloat(node.style.top) : NaN;
      var width = node.style ? parseFloat(node.style.width) : NaN;
      var height = node.style ? parseFloat(node.style.height) : NaN;
      return {
        left: Number.isFinite(left) ? left : 0,
        top: Number.isFinite(top) ? top : 0,
        width: Number.isFinite(width) ? width : 0,
        height: Number.isFinite(height) ? height : 0,
      };
    }

    // --- selection and pointer interactions ------------------------------

    function selectItem(kind, id) {
      var boxes = itemBoxes();
      var found = null;
      for (var i = 0; i < boxes.length; i += 1) {
        if (boxes[i].kind === kind && boxes[i].id === id) { found = boxes[i]; break; }
      }
      selected = found ? { kind: kind, id: id, label: found.label, box: found.box } : null;
      drawSelection();
      setStatus(selected
        ? "Selected " + selected.label + ". Drag to move, drag the edges or corners to resize. Arrow keys nudge."
        : "Select an item to move or resize it. Arrow keys nudge by 1 px (Shift: 10 px); Escape clears the selection.");
    }

    function clearSelection() {
      selected = null;
      drawSelection();
      setStatus("Select an item to move or resize it. Arrow keys nudge by 1 px (Shift: 10 px); Escape clears the selection.");
    }

    function pointFromEvent(ev) {
      if (!canvasEl) return { x: 0, y: 0 };
      var rect = typeof canvasEl.getBoundingClientRect === "function" ? canvasEl.getBoundingClientRect() : null;
      var ox = rect && Number.isFinite(rect.left) ? rect.left : 0;
      var oy = rect && Number.isFinite(rect.top) ? rect.top : 0;
      var cx = Number(ev && ev.clientX) || 0;
      var cy = Number(ev && ev.clientY) || 0;
      return { x: cx - ox, y: cy - oy };
    }

    function onPointerDown(ev) {
      if (!ev || ev.button !== 0) return;
      var p = pointFromEvent(ev);
      // A handle click resizes; a body click moves.
      var target = ev.target;
      var handle = target && target.getAttribute ? target.getAttribute("data-ole-handle") : null;
      var boxes = itemBoxes();
      var hit = null;
      for (var i = boxes.length - 1; i >= 0; i -= 1) {
        var b = boxes[i].box;
        if (p.x >= b.left && p.x <= b.left + b.width && p.y >= b.top && p.y <= b.top + b.height) {
          hit = boxes[i];
          break;
        }
      }
      if (!hit) {
        clearSelection();
        return;
      }
      selectItem(hit.kind, hit.id);
      drag = {
        kind: hit.kind,
        id: hit.id,
        handle: handle || "",
        start: p,
        base: { left: hit.box.left, top: hit.box.top, width: hit.box.width, height: hit.box.height },
        moved: false,
      };
      if (typeof canvasEl.setPointerCapture === "function" && ev.pointerId != null) {
        try { canvasEl.setPointerCapture(ev.pointerId); } catch { /* optional */ }
      }
      if (typeof ev.preventDefault === "function") ev.preventDefault();
    }

    function onPointerMove(ev) {
      if (!drag) return;
      var p = pointFromEvent(ev);
      var dx = p.x - drag.start.x;
      var dy = p.y - drag.start.y;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      drag.moved = true;
      var box;
      if (drag.handle) {
        box = resizeBox(drag, dx, dy);
      } else {
        box = moveBox(drag, dx, dy);
      }
      selected = { kind: drag.kind, id: drag.id, label: selected ? selected.label : "", box: box };
      drawSelection();
    }

    function moveBox(dragState, dx, dy) {
      var base = dragState.base;
      var left = base.left + dx;
      var top = base.top + dy;
      if (snapOn) {
        left = layoutModel ? layoutModel.snapToGrid(left, GRID_PX) : Math.round(left / GRID_PX) * GRID_PX;
        top = layoutModel ? layoutModel.snapToGrid(top, GRID_PX) : Math.round(top / GRID_PX) * GRID_PX;
      }
      left = clampNum(Math.round(left), 0, Math.max(0, size.width - base.width));
      top = clampNum(Math.round(top), 0, Math.max(0, size.height - base.height));
      return { left: left, top: top, width: base.width, height: base.height };
    }

    function resizeBox(dragState, dx, dy) {
      if (layoutModel && typeof layoutModel.clampResize === "function") {
        var r = layoutModel.clampResize(dragState.base, dragState.handle, dx, dy, size, { minPx: 24 });
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      }
      return dragState.base;
    }

    function onPointerUp(ev) {
      if (!drag) return;
      var wasMoved = drag.moved;
      var kind = drag.kind;
      var id = drag.id;
      var handle = drag.handle;
      var box = selected && selected.box ? selected.box : null;
      drag = null;
      if (!wasMoved || !box) return;
      if (kind === "list") {
        if (handle) commitListResize(id, box);
        else commitListMove(id, box);
      } else if (kind === "tag") {
        if (handle) commitTagResize(box);
        else commitTagMove(box);
      }
    }

    function commitListMove(id, box) {
      if (!bridge || typeof bridge.moveWidget !== "function") return;
      var frac = boxToFractions(box, size);
      var entry = { id: id, x: frac.x, y: frac.y };
      var sz = naturalSizeOf(id);
      if (sz) {
        var sizes = listSizesFromPixels(box, sz);
        entry.wPct = sizes.wPct;
        entry.hPct = sizes.hPct;
      }
      Promise.resolve(bridge.moveWidget(entry)).then(function (res) {
        if (res && res.positions) positions = res.positions;
        setError("");
        render();
      }).catch(function () {
        setError("The list move could not be saved. The overlay keeps its previous place.");
      });
    }

    function commitListResize(id, box) {
      if (!bridge || typeof bridge.moveWidget !== "function") return;
      var frac = boxToFractions(box, size);
      var sz = naturalSizeOf(id);
      var entry = { id: id, x: frac.x, y: frac.y };
      if (sz) {
        var sizes = listSizesFromPixels(box, sz);
        entry.wPct = sizes.wPct;
        entry.hPct = sizes.hPct;
      }
      Promise.resolve(bridge.moveWidget(entry)).then(function (res) {
        if (res && res.positions) positions = res.positions;
        // The size also rides in the overlay layout block so the real
        // overlay scales the widget content (the issue's lists model).
        if (entry.wPct !== undefined && bridge.set) {
          var lists = {};
          lists[id] = { wPct: entry.wPct, hPct: entry.hPct };
          Promise.resolve(bridge.set({ lists: lists })).then(function (next) {
            if (next) layout = next;
            setError("");
            render();
          }).catch(function () {
            setError("The list size could not be saved. The overlay keeps its previous size.");
          });
          return;
        }
        setError("");
        render();
      }).catch(function () {
        setError("The list resize could not be saved. The overlay keeps its previous size.");
      });
    }

    function commitTagResize(box) {
      if (!bridge || typeof bridge.set !== "function") return;
      var base = cachedBasePlace;
      if (!base || base.width <= 0 || base.height <= 0) return;
      var pct = tagScaleFromResize(base.width, base.height, box.width, box.height);
      Promise.resolve(bridge.set({ tagScalePct: pct })).then(function (next) {
        if (next) layout = next;
        setError("");
        render();
      }).catch(function () {
        setError("The tag scale could not be saved. The overlay keeps its previous scale.");
      });
    }

    function commitTagMove(box) {
      if (!bridge || typeof bridge.set !== "function") return;
      // The tag move is an offset from the base placement: the box the
      // module drew already includes the current offset, so the NEW offset
      // is the box delta from the base place. We store the absolute
      // offset that puts the plate where the user dragged it: the base
      // place of the FIRST sample tag (index 0) is known from the sample
      // data; for other tags the offset is relative to their own base.
      var base = baseTagPlace();
      if (!base) return;
      var off = tagOffsetFromPixels(box.left - base.left, box.top - base.top, size);
      Promise.resolve(bridge.set({ tagOffset: off })).then(function (next) {
        if (next) layout = next;
        setError("");
        render();
      }).catch(function () {
        setError("The tag move could not be saved. The overlay keeps its previous offset.");
      });
    }

    function baseTagPlace() {
      // The first sample tag's detected point, converted to canvas pixels
      // with the CURRENT settings (anchor/gap), is the reference the
      // offset is measured from. The overlay module places it; we only
      // need its natural top-left, which is the detected point for the
      // default right anchor minus the name width. Rather than duplicating
      // the placement math, the editor measures it from a hidden 100%
      // render on first draw and caches it.
      return cachedBasePlace;
    }

    var cachedBasePlace = null;

    function measureBasePlace() {
      if (cachedBasePlace || !stageEl || !overlayUi) return;
      // A throwaway render with no offset/scale on a hidden stage gives
      // the natural place of the first sample tag.
      var probe = doc.createElement("div");
      probe.className = "ole-probe";
      probe.setAttribute("aria-hidden", "true");
      var ui = overlayUi.create();
      // The probe stage needs the module's layer; render into the probe.
      // SENTRY-HUD-Source#42: the probe carries the same avatar size as
      // the visible demo, so the measured base place matches the drawn
      // tag (the avatar strip widens the name box).
      ui.render(probe, { mode: "play", tags: sampleTagsFor(settings).slice(0, 1) }, size, {
        enabled: true,
        layout: settings && settings.layout === "inline" ? "inline" : "stacked",
        anchor: settings && typeof settings.anchor === "string" ? settings.anchor : "right",
        gapPx: Number.isFinite(Number(settings && settings.gapPx)) ? Number(settings.gapPx) : 4,
        avatarPx: avatarPxFor(settings ? settings.avatarScalePct : 100),
      });
      var tagNode = probe.querySelector ? probe.querySelector(".sou-tag") : null;
      if (tagNode) {
        cachedBasePlace = nodeBox(tagNode);
      }
    }

    function naturalSizeOf(id) {
      // The natural (100%) size of a list widget: measure the drawn card
      // with any stored size removed. The demo measures it from the card's
      // scroll size (its content at scale 1).
      if (!stageEl || !stageEl.querySelector) return null;
      var node = stageEl.querySelector('[data-ole-lists] [data-list="' + String(id).replace(/["'\\]/g, "\\$&") + '"]');
      if (!node) return null;
      var w = finiteNum(node.scrollWidth) || finiteNum(node.style && parseFloat(node.style.width)) || 0;
      var h = finiteNum(node.scrollHeight) || finiteNum(node.style && parseFloat(node.style.height)) || 0;
      if (w <= 0 || h <= 0) return null;
      return { width: w, height: h };
    }

    // --- keyboard --------------------------------------------------------

    function onKeyDown(ev) {
      if (!ev) return;
      var key = ev.key;
      if (key === "Escape") {
        clearSelection();
        return;
      }
      if (!selected) return;
      var step = ev.shiftKey ? 10 : 1;
      var dx = 0;
      var dy = 0;
      if (key === "ArrowLeft") dx = -step;
      else if (key === "ArrowRight") dx = step;
      else if (key === "ArrowUp") dy = -step;
      else if (key === "ArrowDown") dy = step;
      else return;
      if (typeof ev.preventDefault === "function") ev.preventDefault();
      var box = {
        left: selected.box.left + dx,
        top: selected.box.top + dy,
        width: selected.box.width,
        height: selected.box.height,
      };
      selected.box = box;
      drawSelection();
      if (selected.kind === "list") commitListMove(selected.id, box);
      else commitTagMove(box);
    }

    // --- persistence -----------------------------------------------------

    function refresh() {
      if (!bridge) return;
      Promise.resolve(bridge.get())
        .then(function (next) {
          layout = next || (layoutModel ? layoutModel.defaults() : null);
          return Promise.resolve(bridge.positions ? bridge.positions() : {});
        })
        .then(function (pos) {
          positions = pos && typeof pos === "object" ? pos : {};
          return Promise.resolve(bridge.widgetSettings ? bridge.widgetSettings() : null);
        })
        .then(function (ws) {
          settings = ws && typeof ws === "object" ? ws : null;
          return Promise.resolve(bridge.lists ? bridge.lists() : null);
        })
        .then(function (lp) {
          listsPayload = lp && typeof lp === "object" ? lp : null;
          measureBasePlace();
          render();
          setError("");
        })
        .catch(function () {
          setError("The overlay layout could not be loaded. Changes will not apply until the settings reload.");
        });
    }

    function onSnapChange() {
      snapOn = Boolean(snapEl && snapEl.checked);
    }

    function onReset() {
      if (!bridge || typeof bridge.reset !== "function") return;
      Promise.resolve(bridge.reset()).then(function (next) {
        layout = next || (layoutModel ? layoutModel.defaults() : null);
        positions = {};
        cachedBasePlace = null;
        setError("");
        refresh();
      }).catch(function () {
        setError("The layout could not be reset. The overlay keeps its current arrangement.");
      });
    }

    function bind() {
      if (canvasEl && typeof canvasEl.addEventListener === "function") {
        canvasEl.addEventListener("pointerdown", onPointerDown);
        canvasEl.addEventListener("pointermove", onPointerMove);
        canvasEl.addEventListener("pointerup", onPointerUp);
        canvasEl.addEventListener("pointercancel", function () { drag = null; });
      }
      if (canvasEl && typeof canvasEl.addEventListener === "function") {
        canvasEl.addEventListener("keydown", onKeyDown);
      }
      if (snapEl && typeof snapEl.addEventListener === "function") {
        snapEl.addEventListener("change", onSnapChange);
        snapOn = Boolean(snapEl.checked);
      }
      if (resetBtn && typeof resetBtn.addEventListener === "function") {
        resetBtn.addEventListener("click", onReset);
      }
    }

    function resize(width, height) {
      size = canvasSizeFor(width, height);
      if (canvasEl && canvasEl.style) {
        canvasEl.style.width = size.width + "px";
        canvasEl.style.height = size.height + "px";
      }
      cachedBasePlace = null;
      measureBasePlace();
      render();
    }

    return {
      bind: bind,
      refresh: refresh,
      resize: resize,
      render: render,
      selectItem: selectItem,
      clearSelection: clearSelection,
      itemBoxes: itemBoxes,
      tagOffsetFromPixels: tagOffsetFromPixels,
      listSizesFromPixels: listSizesFromPixels,
      boxToFractions: boxToFractions,
      tagScaleFromResize: tagScaleFromResize,
      canvasSizeFor: canvasSizeFor,
      SAMPLE_TAGS: SAMPLE_TAGS,
      SAMPLE_LISTS: SAMPLE_LISTS,
    };
  }

  return {
    createEditor: createEditor,
    canvasSizeFor: canvasSizeFor,
    tagOffsetFromPixels: tagOffsetFromPixels,
    listSizesFromPixels: listSizesFromPixels,
    boxToFractions: boxToFractions,
    tagScaleFromResize: tagScaleFromResize,
    // SENTRY-HUD-Source#42: avatar size helpers + settings-aware sample
    // tags (the demo draws the sample tags at the saved avatar size).
    avatarPxFor: avatarPxFor,
    normalizeAvatarScalePct: normalizeAvatarScalePct,
    sampleTagsFor: sampleTagsFor,
    AVATAR_BASE_PX: AVATAR_BASE_PX,
    ASPECT_FALLBACK: ASPECT_FALLBACK,
    GRID_PX: GRID_PX,
    SAMPLE_TAGS: SAMPLE_TAGS,
    SAMPLE_LISTS: SAMPLE_LISTS,
  };
});