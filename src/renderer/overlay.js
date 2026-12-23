// SPDX-License-Identifier: GPL-3.0-only
/*
 * In-game overlay host page script (HUD-2 scaffold, ticket 1413; HUD-3
 * contacts widgets, ticket 1414; HUD-4 interact mode, ticket 1415).
 *
 * Loads the drop-in overlay module (packages/sentry-overlay-ui) and draws
 * the name tags the main process pushes over the hud:tags IPC channel.
 * The tags carry { id, display, x, y } (0..1 fractions of the game window)
 * plus HUD-3 lookup state:
 *   state: "ready" | "looking" | "not_found" | "error"
 *   lines: [{ text, tone }] info lines built from the public citizen record
 * The module never calls reader or lookup code; the data contract is
 * documented in the package README.
 *
 * HUD-3 placement/field settings arrive over hud:widget-settings (one
 * broadcast from the main process, same shape every time) and are applied
 * to the render call: { enabled, fields, layout, anchor, gapPx }.
 *
 * HUD-4: the mode arrives over hud:mode ("play" | "interact"). The main
 * process owns the mode (hotkey / Esc / Done all go through it); this
 * script only shows/hides the interact-mode chrome (grid, "Interact mode"
 * badge, Done button), passes the mode into every render (interact mode
 * draws the sample contacts widgets with made-up names) and asks the main
 * process to leave interact mode on Esc or Done. The renderer never flips
 * the window's click-through state itself.
 *
 * HUD-4 correction: widget dragging. The widget settings payload carries
 * the arranged positions book ({ id -> {x, y} }, 0..1 fractions); every
 * render applies it through the module's overrides so a moved widget keeps
 * its place across repaints and restarts. In interact mode the module
 * marks every tag draggable and this script binds pointer drag listeners
 * that report the drop position to the main process (sentryHud.moveWidget).
 * In play mode no listeners are bound and the window is click-through, so
 * widgets cannot be moved.
 *
 * HUD-4 correction 2 (drop round-trip): the drag keeps the grab offset, so
 * the widget stays under the pointer while dragging, and the drop is
 * reported as the anchor-point fraction that placement consumes (the
 * module's positionForTopLeft inverts the anchor mapping from the widget's
 * last preview top-left). The stored position therefore round-trips
 * through the current anchor and layout: the widget stays exactly at the
 * drop place after the repaint, after interact mode ends and after the app
 * restarts, instead of jumping by the anchor offset.
 *
 * HUD-4 correction 3 (CSP-safe positions): the overlay page ships
 * Content-Security-Policy style-src 'self', so the browser REFUSES inline
 * style attributes (style="left:490px;top:294px" is dropped after every
 * repaint and the plate sits at the host origin). Every position this
 * script writes (the drag preview, the drop) now goes through the CSSOM
 * (node.style.left = ...), which style-src 'self' allows, and the grab
 * offset is read from the position that is ACTUALLY drawn
 * (getBoundingClientRect, with a CSSOM fallback) instead of an inline
 * style attribute. style-src 'self' stays untouched.
 */
"use strict";

(function () {
  const stage = document.getElementById("hud-stage");
  if (!stage) return;
  const ui = window.SentryOverlayUi && typeof window.SentryOverlayUi.create === "function"
    ? window.SentryOverlayUi.create()
    : null;
  if (!ui) return;

  let tags = [];
  // HUD-3 placement options; defaults match the settings model.
  let widgetCfg = { enabled: true, layout: "stacked", anchor: "right", gapPx: 4 };
  // HUD-4 correction: the arranged widget positions ({ id -> {x, y} })
  // from the main process; applied to every render through the module's
  // overrides so moved widgets keep their place.
  let positions = {};
  // HUD-4: the mode the main process last sent ("play" | "interact").
  let mode = "play";

  const grid = document.getElementById("hud-grid");
  const badge = document.getElementById("hud-mode-badge");
  const done = document.getElementById("hud-done");

  function hostSize() {
    return { width: window.innerWidth || 1, height: window.innerHeight || 1 };
  }

  // HUD-4 correction 3: the position that is ACTUALLY drawn for a tag
  // element. The page ships Content-Security-Policy style-src 'self', so
  // the browser refuses inline style attributes; the visible place is
  // read from the element's own bounding rectangle (what the player sees)
  // and falls back to the CSSOM values this script itself wrote (the drag
  // preview sets those through the CSSOM). Never returns junk.
  function drawnBox(node) {
    if (!node) return null;
    if (typeof node.getBoundingClientRect === "function") {
      try {
        const rect = node.getBoundingClientRect();
        if (rect && Number.isFinite(rect.left) && Number.isFinite(rect.top)) {
          return { left: rect.left, top: rect.top };
        }
      } catch { /* the fallback below covers it */ }
    }
    const left = node.style ? parseFloat(node.style.left) : NaN;
    const top = node.style ? parseFloat(node.style.top) : NaN;
    if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
    return { left, top };
  }

  // HUD-4 correction 3: write one position through the CSSOM. Inline style
  // attributes are refused by the page's Content-Security-Policy
  // (style-src 'self'); element.style assignments are allowed, so every
  // position this script writes goes through here.
  function applyBox(node, left, top) {
    if (!node || !node.style) return;
    node.style.left = left + "px";
    node.style.top = top + "px";
  }

  // HUD-4 correction: bind one draggable tag element. pointerdown starts
  // the drag and keeps the grab offset (the pointer position relative to
  // the widget's top-left), so the widget stays under the pointer while
  // dragging. pointermove tracks it; pointerup reports the drop (see
  // reportDrop). Listeners are bound only in interact mode (the module
  // marks draggable tags there); in play mode no element is draggable and
  // the window is click-through anyway.
  function bindDraggable(node, entry) {
    if (!node || typeof node.addEventListener !== "function") return;
    let dragging = false;
    const grab = { x: 0, y: 0 };
    node.addEventListener("pointerdown", (ev) => {
      if (mode !== "interact" || !ev || ev.button !== 0) return;
      dragging = true;
      // Keep the grab offset: where the pointer is inside the widget when
      // it is picked up, so the widget does not jump to the pointer and
      // stays under it for the whole drag. The offset is read from the
      // position that is ACTUALLY drawn (drawnBox: the bounding rectangle,
      // CSSOM fallback), NOT from an inline style attribute - the page's
      // Content-Security-Policy (style-src 'self') refuses those, so a
      // style attribute read would always be empty and the grab would
      // treat the start as the host origin.
      const box = drawnBox(node) || { left: 0, top: 0 };
      grab.x = (ev.clientX || 0) - box.left;
      grab.y = (ev.clientY || 0) - box.top;
      if (typeof node.setPointerCapture === "function" && ev.pointerId !== undefined) {
        try { node.setPointerCapture(ev.pointerId); } catch { /* capture is best-effort */ }
      }
      ev.preventDefault();
    });
    node.addEventListener("pointermove", (ev) => {
      if (!dragging || !ev) return;
      const size = hostSize();
      const left = Math.min(size.width, Math.max(0, Math.round((ev.clientX || 0) - grab.x)));
      const top = Math.min(size.height, Math.max(0, Math.round((ev.clientY || 0) - grab.y)));
      applyBox(node, left, top);
    });
    const finish = (ev) => {
      if (!dragging) return;
      dragging = false;
      // Apply the final pointer position (with the grab offset) so the drop
      // is always at the pointerup location, even when pointerup fires
      // without an intervening pointermove (a click-drag-release).
      if (ev && Number.isFinite(ev.clientX) && Number.isFinite(ev.clientY)) {
        const size = hostSize();
        const left = Math.min(size.width, Math.max(0, Math.round(ev.clientX - grab.x)));
        const top = Math.min(size.height, Math.max(0, Math.round(ev.clientY - grab.y)));
        applyBox(node, left, top);
      }
      reportDrop(node, entry);
    };
    node.addEventListener("pointerup", finish);
    node.addEventListener("pointercancel", finish);
  }

  // HUD-4 correction 2: report one dragged widget position to the main
  // process (it validates, stores and persists). The reported position is
  // NOT the raw pointer position: it is the anchor-point fraction that
  // placement consumes, inverted from the widget's drop top-left through
  // the module's positionForTopLeft (the inverse of the anchor mapping in
  // layoutTag). The drop top-left is the last preview position (the final
  // pointermove, applied by finish), so the widget stays exactly where the
  // player released it on the next repaint, after interact mode ends and
  // after the app restarts, instead of jumping by the anchor offset.
  // Without a placed box from the render hook (never in the real build:
  // every drawn tag carries one) the preview fraction itself is reported
  // as a fallback. Never throws.
  function reportDrop(node, entry) {
    if (mode !== "interact") return; // play mode: widgets are never movable
    if (!window.sentryHud || typeof window.sentryHud.moveWidget !== "function") return;
    const size = hostSize();
    // The drop top-left is the last preview position (drawnBox reads the
    // CSSOM values the drag preview wrote). Never a style attribute: the
    // page's Content-Security-Policy refuses those.
    const box = drawnBox(node) || { left: 0, top: 0 };
    const boxLeft = box.left;
    const boxTop = box.top;
    const placed = entry && entry.placed;
    const mod = window.SentryOverlayUi;
    let x;
    let y;
    if (placed && mod && typeof mod.positionForTopLeft === "function") {
      const point = mod.positionForTopLeft(placed, { width: size.width, height: size.height }, boxLeft, boxTop);
      x = point.x;
      y = point.y;
    } else {
      x = clamp01(boxLeft / size.width);
      y = clamp01(boxTop / size.height);
    }
    Promise.resolve(window.sentryHud.moveWidget({ id: entry && entry.tag ? entry.tag.id : "", x: x, y: y })).catch(() => { /* never throw in the UI */ });
  }

  function clamp01(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.min(1, Math.max(0, n));
  }

  function renderCfg() {
    return {
      layout: widgetCfg.layout,
      anchor: widgetCfg.anchor,
      gapPx: widgetCfg.gapPx,
      overrides: positions,
      onTag: bindDraggable,
      // HUD-4 correction 3: the module applies every placed box through the
      // CSSOM after insertion (placeTagNode); style-src 'self' on this page
      // refuses inline style attributes, so the default (no applier) is
      // what keeps the drawn widget at its stored place.
    };
  }

  function repaint() {
    ui.render(stage, { mode: mode, tags: tags }, hostSize(), renderCfg());
  }

  // HUD-4: show the interact-mode visuals only in interact mode (grid,
  // "Interact mode" badge, Done button). body data-mode drives the CSS
  // (raised opacity of the contacts widgets in interact mode).
  function applyChrome(nextMode) {
    const interact = nextMode === "interact";
    if (document.body && typeof document.body.setAttribute === "function") {
      document.body.setAttribute("data-mode", interact ? "interact" : "play");
    }
    if (grid) grid.hidden = !interact;
    if (badge) badge.hidden = !interact;
    if (done) done.hidden = !interact;
  }

  // HUD-4: leave interact mode through the main process (the single entry
  // point; the window's click-through state is the main process's job).
  function exitInteract() {
    if (mode !== "interact") return;
    if (window.sentryHud && typeof window.sentryHud.exitInteract === "function") {
      window.sentryHud.exitInteract().catch(() => { /* never throw in the UI */ });
    }
  }

  // HUD-2: the main process sends confirmed names { tags: [...] }; junk is
  // dropped here (never trust a foreign payload shape). HUD-3 keeps the
  // lookup state and info lines so the tag can show "Looking up..." or the
  // picked public fields.
  function applyTagsPayload(payload) {
    const list = payload && Array.isArray(payload.tags) ? payload.tags : [];
    tags = list
      .filter((t) => t && typeof t === "object")
      .filter((t) => typeof t.display === "string" && t.display.length > 0)
      .filter((t) => Number.isFinite(Number(t.x)) && t.x !== "" && Number.isFinite(Number(t.y)) && t.y !== "")
      .map((t) => {
        const state = ["ready", "looking", "not_found", "error"].indexOf(t.state) !== -1 ? t.state : "ready";
        const lines = (Array.isArray(t.lines) ? t.lines : [])
          .filter((l) => l && typeof l === "object" && String(l.text || "").trim())
          .slice(0, 6)
          .map((l) => ({ text: String(l.text).trim().slice(0, 80), tone: String(l.tone || "neutral") }));
        return {
          id: String(t.id == null ? t.display : t.id),
          display: t.display,
          x: Number(t.x),
          y: Number(t.y),
          state,
          lines,
        };
      });
    repaint();
  }

  // HUD-3: placement + field settings from the main process. Junk in the
  // payload falls back to the defaults; the render never throws. HUD-4
  // correction: the payload also carries the arranged widget positions
  // book (positions: { id -> {x, y} }); junk entries are dropped.
  function applyWidgetSettings(payload) {
    const s = payload && typeof payload === "object" ? payload : {};
    widgetCfg = {
      enabled: s.enabled !== false,
      layout: s.layout === "inline" ? "inline" : "stacked",
      anchor: typeof s.anchor === "string" ? s.anchor : "right",
      gapPx: Number.isFinite(Number(s.gapPx)) ? Number(s.gapPx) : 4,
    };
    positions = normalizePositionsBook(s.positions);
    repaint();
  }

  // HUD-4 correction: keep only well-formed position entries ({ id ->
  // {x, y} } with 0..1 fractions). Junk is dropped, never stored. null /
  // undefined / empty coordinates are junk (Number of them would be 0).
  function normalizePositionsBook(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const out = {};
    for (const key of Object.keys(src)) {
      const entry = src[key];
      if (!entry || typeof entry !== "object") continue;
      if (entry.x === null || entry.x === undefined || entry.x === "") continue;
      if (entry.y === null || entry.y === undefined || entry.y === "") continue;
      const x = Number(entry.x);
      const y = Number(entry.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < 0 || x > 1 || y < 0 || y > 1) continue;
      out[key] = { x: x, y: y };
    }
    return out;
  }

  // HUD-4: the mode from the main process. Junk falls back to play mode
  // (the safe default: click-through, contacts widgets only).
  function applyMode(payload) {
    mode = payload === "interact" ? "interact" : "play";
    applyChrome(mode);
    repaint();
  }

  if (window.sentryHud && typeof window.sentryHud.onTags === "function") {
    window.sentryHud.onTags(applyTagsPayload);
  }
  if (window.sentryHud && typeof window.sentryHud.onWidgetSettings === "function") {
    window.sentryHud.onWidgetSettings(applyWidgetSettings);
  }
  if (window.sentryHud && typeof window.sentryHud.onMode === "function") {
    window.sentryHud.onMode(applyMode);
  }

  // HUD-4: Done button and Esc leave interact mode (main-process entry).
  if (done && typeof done.addEventListener === "function") {
    done.addEventListener("click", exitInteract);
  }
  if (typeof window.addEventListener === "function") {
    window.addEventListener("keydown", (event) => {
      if (event && event.key === "Escape") exitInteract();
    });
  }

  // Initial paint: empty payload so the layer exists.
  applyChrome(mode);
  repaint();
})();