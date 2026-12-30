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
 * badge, Done button), passes the mode into every render and asks the main
 * process to leave interact mode on Esc or Done. The renderer never flips
 * the window's click-through state itself. The sample contacts widgets
 * were removed (SENTRY-HUD-Source#15); arrangement uses the real contacts
 * and filter-list widgets.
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
  let widgetCfg = { enabled: true, layout: "stacked", anchor: "right", gapPx: 4, avatarScalePct: 100, useCustomNameTagTemplate: false };

  // SENTRY-HUD-Source#42: avatar scale. avatarScalePct (25..200, default
  // 100) becomes the render config's avatarPx = round(42 * pct / 100), so
  // 100% = the 42 px default and 25% = 11 px. Missing or garbage values in
  // the settings payload fall back to 100.
  const AVATAR_BASE_PX = 42;
  const AVATAR_SCALE_MIN = 25;
  const AVATAR_SCALE_MAX = 200;
  function normalizeAvatarScalePct(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return 100;
    return Math.min(AVATAR_SCALE_MAX, Math.max(AVATAR_SCALE_MIN, Math.trunc(n)));
  }
  function avatarPxFor(scalePct) {
    return Math.round((AVATAR_BASE_PX * normalizeAvatarScalePct(scalePct)) / 100);
  }
  // HUD-4 correction: the arranged widget positions ({ id -> {x, y} })
  // from the main process; applied to every render through the module's
  // overrides so moved widgets keep their place.
  let positions = {};
  // Issue #43 (compositor-style layout editor): the overlay layout block
  // from the main process. tagOffset shifts every detected tag (fractions
  // of the overlay size), tagScalePct scales the tag font/plate/avatar
  // together, and the lists sizes scale the list widgets on the real
  // overlay. Defaults match the persisted model (no shift, 100%, no
  // resize); junk falls back to them everywhere.
  let layout = { tagOffset: { dx: 0, dy: 0 }, tagScalePct: 100, lists: {} };
  // SENTRY-HUD-Source#50: frame-to-frame placement memory
  // ({ id -> { left, top } }) so small detection jitter does not make tags
  // flip or oscillate. The overlay module keeps it in place across repaints
  // (DOM nodes are recreated every repaint; the memory is renderer state).
  let tagPlacementMemory = {};
  // The tag currently being dragged (interact mode): its preferred spot
  // follows the pointer and the collision layout never fights the drag.
  let draggingTagId = null;
  // HUD-4: the mode the main process last sent ("play" | "interact").
  let mode = "play";

  const grid = document.getElementById("hud-grid");
  const badge = document.getElementById("hud-mode-badge");
  const done = document.getElementById("hud-done");
  // HUD-5: the account status chip (interact mode only, read-only).
  const accountEl = document.getElementById("hud-account");
  // HUD-6: the "Add reputation report" action (interact mode only).
  const repOpenEl = document.getElementById("hud-rep-open");
  // HUD-7 (ticket 1418): the "Look up citizen / org" action (interact mode
  // only). It opens the lookup window (a step-4 auxiliary window, invisible
  // outside interact mode) through the main process.
  const lookupOpenEl = document.getElementById("hud-lookup-open");
  // HUD-7 + issue #22: the lookup UI lives in the dedicated focusable
  // floating lookup window (lookup.html, opened through the main process).
  // The overlay window itself is created focusable:false and KWin Wayland
  // never grants it keyboard focus, so an in-overlay lookup field can never
  // receive typing; the overlay only has the open action.
  // HUD-8 (ticket 1419): the filtered contact lists panel. The lists are
  // arranged in interact mode; in play mode the list widgets stay visible
  // and click-through (the main process owns the window state).
  const listsPanelEl = document.getElementById("hud-lists");
  // The last contact-lists payload from the main process (one entry per
  // shown list: { id, name, selected, repUnavailable, fields, rows, total }).
  let contactListsPayloadData = null;

  // --- issue #45: group collapse + new-player peek/flash in collapsed
  // groups. All of this is renderer memory for the session (not persisted):
  // collapsed state, the per-group membership of the previous payload, and
  // the running temporary-row timers. The timers run on the page's
  // setTimeout so they can be cleared when the window unloads. ---
  const PEEK_MS = 10000; // a new player stays under a collapsed group for 10 s
  const collapsedGroups = new Set();   // "listId|groupKey" currently collapsed
  const firstPayloadDone = new Set();  // listIds whose first payload was ingested
  const prevMembers = new Map();       // "listId|groupKey" -> Set of handles (last payload)
  const activeTemp = new Map();        // "listId|groupKey|handle" -> { kind: "peek"|"flash", timer }
  let groupedOpts = { collapsedGroupNewPlayerPeek: true, collapsedGroupFlashNewPlayer: true };

  function groupKeyOf(listId, groupKey) {
    return String(listId == null ? "" : listId) + "|" + String(groupKey == null ? "" : groupKey);
  }
  function tempKeyOf(listId, groupKey, handle) {
    return groupKeyOf(listId, groupKey) + "|" + String(handle == null ? "" : handle);
  }
  // The player identity of a row (payload rows carry name: handle).
  function handleOfRow(r) {
    if (!r || typeof r !== "object") return "";
    const h = r.handle != null && r.handle !== "" ? r.handle : r.name;
    return String(h == null ? "" : h).trim();
  }
  // Display name with the r.name ?? r.handle fallback (issue #45 keeps the
  // renderer safe even for unshaped group rows).
  function displayNameOf(r) {
    const n = r && r.name != null && r.name !== "" ? r.name : (r && r.handle != null ? r.handle : "");
    return String(n == null ? "" : n);
  }
  function clearGroupTemp(listId, groupKey) {
    const prefix = groupKeyOf(listId, groupKey) + "|";
    for (const k of Array.from(activeTemp.keys())) {
      if (k.indexOf(prefix) !== 0) continue;
      const entry = activeTemp.get(k);
      if (entry && typeof clearTimeout === "function") clearTimeout(entry.timer);
      activeTemp.delete(k);
    }
  }
  function clearAllTemp() {
    for (const entry of activeTemp.values()) {
      if (entry && typeof clearTimeout === "function") clearTimeout(entry.timer);
    }
    activeTemp.clear();
  }
  // Arm one 10-second timer. A repeated payload never resets a running
  // timer or re-triggers it for a player already shown (issue #45).
  function armTemp(key, kind) {
    if (activeTemp.has(key)) return;
    const timer = setTimeout(() => {
      activeTemp.delete(key);
      renderContactLists();
    }, PEEK_MS);
    activeTemp.set(key, { kind: kind, timer: timer });
  }

  // issue #45: track per-group membership across payloads and detect
  // players that are new to a group. The FIRST payload for a list only
  // seeds membership (existing players must not be treated as new).
  // After that: a new player in a COLLAPSED group arms a temporary 10 s
  // row ("peek") when the option is on; a new player in an EXPANDED group
  // arms a 10 s flash of its row when the flash option is on. Players
  // that fell off the list or left the group lose their temporary row and
  // timer immediately.
  function ingestListPayloads(p) {
    const lists = p && Array.isArray(p.lists) ? p.lists : [];
    for (const v of lists) {
      if (!v || typeof v !== "object") continue;
      const id = String(v.id == null ? "" : v.id);
      if (!id) continue;
      const groups = Array.isArray(v.groups) ? v.groups : [];
      if (!groups.length) { firstPayloadDone.add(id); continue; }
      const members = new Map(); // groupKey -> Set(handles)
      for (const g of groups) {
        if (!g || typeof g !== "object") continue;
        const gkey = String(g.key == null ? "" : g.key);
        const hs = new Set();
        for (const r of (Array.isArray(g.rows) ? g.rows : [])) {
          const h = handleOfRow(r);
          if (h) hs.add(h);
        }
        members.set(gkey, hs);
      }
      const seeded = firstPayloadDone.has(id);
      firstPayloadDone.add(id);
      if (!seeded) {
        for (const [gkey, hs] of members) prevMembers.set(groupKeyOf(id, gkey), new Set(hs));
        continue;
      }
      // Remove temporary rows/timers for players that are no longer in
      // their group (fell off the list or moved to another group).
      for (const [gkey, hs] of members) {
        const prefix = groupKeyOf(id, gkey) + "|";
        for (const k of Array.from(activeTemp.keys())) {
          if (k.indexOf(prefix) !== 0) continue;
          const h = k.slice(prefix.length);
          if (hs.has(h)) continue;
          const entry = activeTemp.get(k);
          if (entry && typeof clearTimeout === "function") clearTimeout(entry.timer);
          activeTemp.delete(k);
        }
      }
      // Drop previous memberships of groups that no longer exist.
      for (const k of Array.from(prevMembers.keys())) {
        if (k.indexOf(id + "|") === 0 && !members.has(k.slice(id.length + 1))) prevMembers.delete(k);
      }
      const peekOn = groupedOpts.collapsedGroupNewPlayerPeek !== false;
      const flashOn = groupedOpts.collapsedGroupFlashNewPlayer !== false;
      for (const [gkey, hs] of members) {
        const stateKey = groupKeyOf(id, gkey);
        const prev = prevMembers.get(stateKey);
        const prevSet = prev instanceof Set ? prev : new Set();
        for (const h of hs) {
          if (prevSet.has(h)) continue; // not new to this group
          if (collapsedGroups.has(stateKey) && peekOn) armTemp(tempKeyOf(id, gkey, h), "peek");
          else if (!collapsedGroups.has(stateKey) && flashOn) armTemp(tempKeyOf(id, gkey, h), "flash");
        }
        prevMembers.set(stateKey, new Set(hs));
      }
    }
  }

  // issue #45: toggle one group between expanded and collapsed (interact
  // mode only; play mode is click-through). The state is renderer memory,
  // so it survives re-renders and the 15-second refresh. Toggling clears
  // the group's pending temporary rows/timers in both directions.
  function toggleGroup(listId, gkey) {
    const state = groupKeyOf(listId, gkey);
    if (collapsedGroups.has(state)) collapsedGroups.delete(state);
    else collapsedGroups.add(state);
    clearGroupTemp(listId, gkey);
    renderContactLists();
  }

  // Issue #29: click-vs-drag classification and the profile-open request
  // live in the shared module (src/shared/profile-viewer.js), loaded by
  // profile.html; overlay.html does not load it, so the small pure helpers
  // are mirrored here with the same constants. A pointer movement up to
  // 6 px between press and release is a click (open the profile); a larger
  // one is a drag (move the widget). play mode never opens anything.
  const CLICK_SLOP_PX = 6;
  function classifyPointerGesture(start, end, slopPx) {
    const s = start && typeof start === "object" ? start : null;
    const e = end && typeof end === "object" ? end : null;
    if (!s || !e) return "click";
    const sx = Number(s.x);
    const sy = Number(s.y);
    const ex = Number(e.x);
    const ey = Number(e.y);
    if (![sx, sy, ex, ey].every(Number.isFinite)) return "click";
    const slop = Number.isFinite(Number(slopPx)) && Number(slopPx) >= 0 ? Number(slopPx) : CLICK_SLOP_PX;
    const dx = ex - sx;
    const dy = ey - sy;
    return Math.sqrt(dx * dx + dy * dy) <= slop ? "click" : "drag";
  }
  function normalizeProfileId(id) {
    const s = String(id == null ? "" : id).trim();
    if (!s || s.length > 96) return "";
    if (/[\s<>"'`\\\/]/.test(s)) return "";
    if (/^\[(HIDDEN|REDACTED)\]$/i.test(s)) return "";
    return s;
  }
  // Open one citizen's SENTRY profile in the profile viewer window through
  // the main process (the main process validates interact mode). Junk
  // handles never open anything; the call never throws in the UI.
  function openProfileForCitizen(handle) {
    if (mode !== "interact") return;
    const id = normalizeProfileId(handle);
    if (!id) return;
    if (!window.sentryHud || typeof window.sentryHud.openProfile !== "function") return;
    Promise.resolve(window.sentryHud.openProfile({ kind: "citizen", id: id })).catch(() => { /* never throw in the UI */ });
  }
  // Issue #29: a name tag click opens the confirmed citizen handle when the
  // lookup resolved, else the displayed name (the main process resolves the
  // record; a still-looking-up tag shows "Looking up...").
  function openProfileForTag(entry) {
    if (mode !== "interact") return;
    const tag = entry && entry.tag;
    if (!tag) return;
    openProfileForCitizen(tag.repHandle || tag.handle || tag.display);
  }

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
    let downAt = null;
    const grab = { x: 0, y: 0 };
    node.addEventListener("pointerdown", (ev) => {
      if (mode !== "interact" || !ev || ev.button !== 0) return;
      dragging = true;
      // SENTRY-HUD-Source#50: the dragged tag follows the pointer; the
      // collision layout must not fight the drag (its slot is pinned).
      draggingTagId = entry && entry.tag ? String(entry.tag.id) : null;
      // Issue #29: remember the press place so pointerup can tell a click
      // (open the profile) from a drag (move the widget).
      downAt = { x: Number(ev.clientX) || 0, y: Number(ev.clientY) || 0 };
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
      // SENTRY-HUD-Source#50: the drag is over; the next repaint re-solves
      // with the stored override as the dropped tag's preferred spot (the
      // layout may still nudge it only if it would overlap another tag).
      draggingTagId = null;
      // Issue #29: a small movement between press and release is a click
      // (open the player's SENTRY profile in interact mode); a larger one
      // is a drag and keeps the existing drop behavior. Play mode is
      // click-through: openProfile never runs there (the main process also
      // validates the mode).
      const upAt = ev && Number.isFinite(ev.clientX) ? { x: ev.clientX, y: ev.clientY } : null;
      const gesture = classifyPointerGesture(downAt, upAt);
      if (gesture === "click") {
        downAt = null;
        openProfileForTag(entry);
        return;
      }
      downAt = null;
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
    const cfg = {
      enabled: widgetCfg.enabled !== false,
      layout: widgetCfg.layout,
      anchor: widgetCfg.anchor,
      gapPx: widgetCfg.gapPx,
      // SENTRY-HUD-Source#42: avatar size from the scale setting (the
      // module defaults to 42 px when this is missing).
      avatarPx: avatarPxFor(widgetCfg.avatarScalePct),
      // Issue #49: template mode keeps the user's line breaks in inline
      // layout too (no " · " join). Standard mode keeps joining.
      keepLineBreaks: widgetCfg.useCustomNameTagTemplate === true,
      overrides: positions,
      onTag: bindDraggable,
      // Issue #43: the tag offset/scale ride with the render config. The
      // module applies the offset to every normalized tag before placement
      // and the scale through the tag layer's CSS transform (font, plate
      // and avatar scale together; 100% -> no transform).
      tagOffset: layout.tagOffset,
      tagScalePct: layout.tagScalePct,
      // HUD-4 correction 3: the module applies every placed box through the
      // CSSOM after insertion (placeTagNode); style-src 'self' on this page
      // refuses inline style attributes, so the default (no applier) is
      // what keeps the drawn widget at its stored place.
    };
    // SENTRY-HUD-Source#50: collision-aware placement. The pure layout
    // module (name-tag-layout.js) solves tag-vs-tag non-overlap with
    // hysteresis; the detected name boxes are soft obstacles (never overlap
    // another tag just to avoid a name). Junk payload shapes never set them.
    // (Named nameTagLayout: the outer `layout` is the issue #43 overlay
    // layout block, read above for tagOffset/tagScalePct.)
    const nameTagLayout = window.NameTagLayout;
    if (nameTagLayout && typeof nameTagLayout.layoutNameTags === "function") {
      cfg.collision = {
        solve: nameTagLayout.layoutNameTags,
        memory: tagPlacementMemory,
        pinnedId: mode === "interact" && draggingTagId ? draggingTagId : null,
        obstacles: nameObstacleBoxes(),
      };
    }
    return cfg;
  }

  // SENTRY-HUD-Source#50: the detected in-game name boxes as soft obstacles.
  // Preferred: the plate box size passed through from the reader as the
  // additive { w, h } fractions (or the { x, y, w, h } nameBox shape). The
  // FALLBACK when w/h are missing: a small box estimated from the detected
  // point (top-left of the plate) using the name length (about 10 px per
  // character, one name line tall), per the issue's "say which you chose".
  function nameObstacleBoxes() {
    const out = [];
    const size = hostSize();
    for (const t of tags) {
      if (!t) continue;
      const px = t.x * size.width;
      const py = t.y * size.height;
      const wFrac = Number.isFinite(Number(t.w)) && Number(t.w) > 0 && Number(t.w) <= 1 ? Number(t.w) : 0;
      const hFrac = Number.isFinite(Number(t.h)) && Number(t.h) > 0 && Number(t.h) <= 1 ? Number(t.h) : 0;
      if (wFrac > 0 && hFrac > 0) {
        out.push({ left: px, top: py, width: wFrac * size.width, height: hFrac * size.height });
      } else {
        // Fallback estimate: the name plate box the reader measured.
        const estW = Math.min(260, Math.max(48, String(t.display).length * 10 + 12));
        const estH = 22;
        out.push({ left: px, top: py, width: estW, height: estH });
      }
    }
    return out;
  }

  // HUD-8: draw the filtered contact lists into the panel (interact mode
  // only). Each shown list becomes one widget: the list name as the header
  // and one row per matching player (handle + the picked fields). A list
  // whose reputation filters cannot be answered yet shows the explicit
  // "Reputation not available yet" state instead of rows; the other
  // filters keep working. No inline style attributes anywhere (the CSP
  // refuses them); placement is the CSS class default.
  function bindListWidgetDrag(node, widgetId) {
    if (!node || typeof node.addEventListener !== "function") return;
    const saved = positions && positions[widgetId];
    const host = hostSize();
    if (saved && node.style) {
      node.classList.add("overlay-lists-placed");
      applyBox(node, Math.round(saved.x * host.width), Math.round(saved.y * host.height));
    }
    if (mode !== "interact") return;
    node.setAttribute("data-draggable", "1");
    let dragging = false;
    const grab = { x: 0, y: 0 };
    const startDrag = (ev) => {
      if (mode !== "interact") return;
      dragging = true;
      const box = drawnBox(node) || { left: 0, top: 0 };
      grab.x = (ev && Number.isFinite(ev.clientX) ? ev.clientX : 0) - box.left;
      grab.y = (ev && Number.isFinite(ev.clientY) ? ev.clientY : 0) - box.top;
      if (typeof node.setPointerCapture === "function" && ev && ev.pointerId != null) {
        try { node.setPointerCapture(ev.pointerId); } catch { /* optional */ }
      }
    };
    const moveDrag = (ev) => {
      if (!dragging || mode !== "interact") return;
      const h = hostSize();
      const left = Math.max(0, Math.min(h.width - 40, (ev.clientX || 0) - grab.x));
      const top = Math.max(0, Math.min(h.height - 40, (ev.clientY || 0) - grab.y));
      if (node.classList && typeof node.classList.add === "function") node.classList.add("overlay-lists-placed");
      applyBox(node, Math.round(left), Math.round(top));
    };
    const endDrag = (ev) => {
      if (!dragging) return;
      dragging = false;
      const h = hostSize();
      const box = drawnBox(node);
      if (!box || !h.width || !h.height) return;
      const fx = Math.max(0, Math.min(1, box.left / h.width));
      const fy = Math.max(0, Math.min(1, box.top / h.height));
      positions[widgetId] = { x: fx, y: fy };
      if (window.sentryHud && typeof window.sentryHud.moveWidget === "function") {
        window.sentryHud.moveWidget({ id: widgetId, x: fx, y: fy }).catch(() => {});
      }
    };
    node.addEventListener("pointerdown", startDrag);
    node.addEventListener("pointermove", moveDrag);
    node.addEventListener("pointerup", endDrag);
  }

  // v0.1.6 (issue #27): expanded table view helpers (pure module loaded by
  // overlay.html). Missing module -> compact view only.
  const listTable = window.SentryHudListTable || null;
  // SENTRY-HUD-Source#72: the catalog aliases resolve the saved "Shown on
  // each row" ids to catalog keys for the compact rows. Missing module ->
  // only the legacy ids (org/rep/conduct/playstyle/tags) are honored.
  const fieldCatalog = window.SentryFieldCatalog || window.SentryHudFieldCatalog || null;
  // One legacy row value through the hydrated fields map (compact rows,
  // issue #72): the map wins; the row's own property is the fallback.
  function cellOf(r, key) {
    const f = r && r.fields && typeof r.fields === "object" ? r.fields : null;
    if (f && Object.hasOwn(f, key) && f[key] !== null && f[key] !== undefined) return String(f[key]).trim();
    return "";
  }
  // v0.1.6 (issue #44): the selected table columns are part of the list
  // view itself: they draw in play mode as well as interact mode, and the
  // expanded flag only switches the row budget (compact limit vs
  // tableLimit). Only the interact controls (the Expand/Collapse toggle and
  // the clickable sort headers) stay interact-only, because the overlay is
  // click-through in play mode. The persisted expanded flag is still never
  // touched by a mode change.

  function sendTableView(change) {
    if (mode !== "interact") return;
    if (window.sentryHud && typeof window.sentryHud.setListTableView === "function") {
      window.sentryHud.setListTableView(change).catch(() => {});
    }
  }

  function stopDragStart(el) {
    el.addEventListener("pointerdown", (ev) => { if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation(); });
  }

  // Expand/collapse toggle, interact mode only (the overlay is click-through
  // in play mode). It only switches the row budget (issue #44): the
  // selected table columns stay visible in both states and in both modes.
  function appendExpandToggle(v, container) {
    if (mode !== "interact") return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "overlay-lists-expand";
    const expanded = v.expanded === true;
    btn.textContent = expanded ? "Collapse" : "Expand";
    btn.setAttribute("aria-expanded", expanded ? "true" : "false");
    btn.setAttribute("aria-label", (expanded ? "Collapse " : "Expand ") + String(v.name == null ? v.id : v.name));
    stopDragStart(btn);
    btn.addEventListener("click", (ev) => {
      if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
      sendTableView({ id: String(v.id == null ? "" : v.id), expanded: !expanded });
    });
    container.appendChild(btn);
  }

  function avatarImg(kind, src) {
    const img = document.createElement("img");
    img.className = kind === "org" ? "overlay-lists-avatar overlay-lists-org-avatar" : "overlay-lists-avatar overlay-lists-player-avatar";
    img.setAttribute("src", src);
    img.setAttribute("alt", "");
    img.setAttribute("aria-hidden", "true");
    return img;
  }

  // Issue #44: the table draws for any list whose rules picked table
  // columns (or avatar toggles), in both modes and expanded or not. A list
  // with no columns keeps the compact rows.
  function wantsTable(v) {
    if (!listTable) return false;
    if (Array.isArray(v.tableColumns) && v.tableColumns.length > 0) return true;
    return v.tablePlayerAvatar === true || v.tableMainOrgAvatar === true;
  }

  function buildTableContent(v, container, overrideRows) {
    const wrap = document.createElement("div");
    wrap.className = "overlay-lists-table-wrap";
    const table = document.createElement("table");
    table.className = "overlay-lists-table";
    const cols = listTable.columnsFor(Array.isArray(v.tableColumns) ? v.tableColumns : []);
    const sortKey = listTable.normalizeSortKey(v.tableSort);
    const dir = v.tableDir === "desc" ? "desc" : "asc";
    const showAvatars = v.tablePlayerAvatar === true || v.tableMainOrgAvatar === true;
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    const headers = [{ id: "player.handle", label: "Player" }].concat(cols);
    for (const c of headers) {
      const th = document.createElement("th");
      th.setAttribute("scope", "col");
      const active = sortKey === c.id || (c.id === "player.handle" && sortKey === "player.handle");
      if (active) th.setAttribute("aria-sort", dir === "desc" ? "descending" : "ascending");
      const label = c.label + (active ? (dir === "desc" ? " \u25bc" : " \u25b2") : "");
      if (mode === "interact") {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "overlay-lists-sort";
        b.textContent = label;
        stopDragStart(b);
        b.addEventListener("click", (ev) => {
          if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
          const next = listTable.nextSort({ sort: sortKey, dir }, c.id);
          sendTableView({ id: String(v.id == null ? "" : v.id), tableSort: next.sort, tableDir: next.dir });
        });
        th.appendChild(b);
      } else {
        th.textContent = label;
      }
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    // A grouped table passes the group's rows; otherwise the flat rows.
    const rows = Array.isArray(overrideRows)
      ? overrideRows
      : (Array.isArray(v.rows) ? v.rows : []);
    for (const r of rows) {
      if (!r || typeof r !== "object") continue;
      const tr = document.createElement("tr");
      tr.className = "overlay-lists-trow";
      const nameTd = document.createElement("td");
      nameTd.className = "overlay-lists-handle";
      if (showAvatars) {
        // Only data: URIs pass; a missing avatar is simply omitted.
        const avs = listTable.avatarsFor(r, { player: v.tablePlayerAvatar === true, mainOrg: v.tableMainOrgAvatar === true });
        for (const a of avs) nameTd.appendChild(avatarImg(a.kind, a.src));
      }
      const nm = document.createElement("span");
      nm.textContent = String(r.name == null ? "" : r.name);
      nameTd.appendChild(nm);
      tr.appendChild(nameTd);
      for (const c of cols) {
        const td = document.createElement("td");
        // Issue #69: sighting-time columns format against "now" so a
        // same-day time shows time only and an earlier day shows date +
        // time; missing values keep the empty placeholder.
        td.textContent = listTable.cellText(r, c.id, { now: Date.now() });
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    if (!rows.length && !v.repUnavailable) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.className = "overlay-lists-empty";
      td.setAttribute("colspan", String(headers.length));
      td.textContent = "No matching players yet.";
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    container.appendChild(wrap);
    // Scroll inside the widget through the CSSOM only (no style attribute).
    if (wrap.style) {
      wrap.style.maxHeight = "320px";
      wrap.style.overflow = "auto";
    }
  }

  function buildListContent(v, container) {
    const head = document.createElement("h3");
    head.className = "overlay-lists-name";
    head.textContent = String(v.name == null ? v.id : v.name);
    container.appendChild(head);
    appendExpandToggle(v, container);
    // v0.1.6 (issue #28 part 3): a list whose rules or grouping use private
    // intel fields shows a short "needs sign-in" note (signed out only).
    if (v.needsSignIn === true) {
      const signIn = document.createElement("p");
      signIn.className = "overlay-lists-note overlay-lists-signin-note";
      signIn.textContent = "Needs sign-in to show private intel fields";
      container.appendChild(signIn);
    }
    if (v.repUnavailable) {
      const note = document.createElement("p");
      note.className = "overlay-lists-note";
      note.textContent = "Reputation not available yet";
      container.appendChild(note);
    }
    const viewExpanded = v.expanded === true;
    const groups = Array.isArray(v.groups) ? v.groups : [];
    const hasGroups = Boolean(v.groupBy) && groups.length > 0;
    // Issue #44: the selected table columns always draw (both modes,
    // expanded or not); the expanded flag only changes the row budget in
    // the payload. Grouped lists keep their group headers and draw each
    // group's rows as a table under them.
    if (wantsTable(v) && !hasGroups) {
      buildTableContent(v, container);
      const tcount = document.createElement("p");
      tcount.className = "overlay-lists-count";
      const ttotal = Number(v.total);
      tcount.textContent = Number.isFinite(ttotal) ? String(ttotal) + " player" + (ttotal === 1 ? "" : "s") : "";
      container.appendChild(tcount);
      return;
    }
    // Issue #44: a grouped list with selected table columns draws each
    // group's rows as a table under the group header (both modes).
    if (wantsTable(v) && hasGroups) {
      for (const g of groups) {
        if (!g || typeof g !== "object") continue;
        container.appendChild(buildGroupHead(g));
        buildTableContent(v, container, g && Array.isArray(g.rows) ? g.rows : null);
      }
      appendGroupedCount(v, container);
      return;
    }
    // v0.1.6 (issue #28 part 3) + issue #45: a grouped list renders one
    // header per group (value + count; "No value" last) with the group's
    // players under it. Groups are expanded by default; in interact mode
    // the header toggles one group; a collapsed group shows only the
    // temporary new-player rows (issue #45 peek). Without a grouping the
    // flat row list renders exactly as before. A list showing a table
    // (issue #27, #44) never carries grouping rows here; when one somehow
    // does, the compact grouped rendering is the safe fallback.
    if (hasGroups) {
      for (const g of groups) {
        renderListGroup(v, g, container);
      }
    } else if (v.repUnavailable) {
      // The pre-#28 rule: an unavailable reputation state replaces the
      // empty-row state instead of adding a "No matching players yet" line.
      const ul = document.createElement("ul");
      ul.className = "overlay-lists-rows";
      container.appendChild(ul);
    } else {
      appendListRows(Array.isArray(v.rows) ? v.rows : [], fieldsOf(v), container, true);
    }
    const count = document.createElement("p");
    count.className = "overlay-lists-count";
    const total = Number(v.total);
    count.textContent = Number.isFinite(total) ? String(total) + " player" + (total === 1 ? "" : "s") : "";
    container.appendChild(count);
  }

  // One group header (value + count). Shared by the grouped table and the
  // compact grouped renderings (issue #28 part 3, #44).
  function buildGroupHead(g) {
    const ghead = document.createElement("div");
    ghead.className = "overlay-lists-group-head";
    const gtitle = document.createElement("span");
    gtitle.className = "overlay-lists-group-title";
    gtitle.textContent = String(g.label == null || g.label === "" ? "No value" : g.label);
    ghead.appendChild(gtitle);
    const gcount = document.createElement("span");
    gcount.className = "overlay-lists-group-count";
    gcount.textContent = String(Number(g.count) || 0);
    ghead.appendChild(gcount);
    return ghead;
  }

  // Total count line for a grouped table (issue #44).
  function appendGroupedCount(v, container) {
    const tcount = document.createElement("p");
    tcount.className = "overlay-lists-count";
    const ttotal = Number(v.total);
    tcount.textContent = Number.isFinite(ttotal) ? String(ttotal) + " player" + (ttotal === 1 ? "" : "s") : "";
    container.appendChild(tcount);
  }

  function fieldsOf(v) {
    return Array.isArray(v && v.fields) ? v.fields : [];
  }

  // Issue #69: readable local text for one sighting key on a compact row.
  // The value is an epoch-ms timestamp on the row's fields map; missing or
  // junk -> "" (the caller draws nothing, matching the other missing
  // compact fields). Never "Invalid Date" or a raw epoch number.
  function sightTimeText(r, key) {
    if (!listTable || typeof listTable.formatSightTime !== "function") return "";
    const f = r && r.fields && typeof r.fields === "object" ? r.fields : null;
    const v = f && Object.hasOwn(f, key) ? f[key] : null;
    if (v == null) return "";
    return listTable.formatSightTime(v, Date.now()) || "";
  }

  // issue #45: one group of a list widget: the header (chevron + group
  // name/value + count) followed by the group's player rows. Groups are
  // EXPANDED BY DEFAULT. In interact mode the header is a button-like
  // control (aria-expanded) that toggles only this group, and the click
  // does not start a widget drag (stopDragStart, same pattern as the
  // Expand toggle). In play mode the header is not clickable and the
  // group keeps its current state (the overlay is click-through anyway).
  function renderListGroup(v, g, container) {
    if (!g || typeof g !== "object") return;
    const listId = String(v && v.id == null ? "" : v.id);
    const gkey = String(g.key == null ? "" : g.key);
    const gstate = groupKeyOf(listId, gkey);
    const isCollapsed = collapsedGroups.has(gstate);
    const head = document.createElement("button");
    head.type = "button";
    head.className = "overlay-lists-group-head" + (isCollapsed ? " overlay-lists-group-collapsed" : "");
    const chev = document.createElement("span");
    chev.className = "overlay-lists-group-chev";
    chev.textContent = isCollapsed ? "\u25b6" : "\u25bc";
    chev.setAttribute("aria-hidden", "true");
    head.appendChild(chev);
    const gtitle = document.createElement("span");
    gtitle.className = "overlay-lists-group-title";
    gtitle.textContent = String(g.label == null || g.label === "" ? "No value" : g.label);
    head.appendChild(gtitle);
    const gcount = document.createElement("span");
    gcount.className = "overlay-lists-group-count";
    gcount.textContent = String(Number(g.count) || 0);
    head.appendChild(gcount);
    head.setAttribute("aria-expanded", isCollapsed ? "false" : "true");
    if (mode === "interact" && typeof head.addEventListener === "function") {
      head.setAttribute("aria-label", (isCollapsed ? "Expand " : "Collapse ") + gtitle.textContent + " group");
      stopDragStart(head);
      head.addEventListener("click", (ev) => {
        if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
        toggleGroup(listId, gkey);
      });
    } else {
      head.disabled = true;
    }
    container.appendChild(head);
    const rows = Array.isArray(g.rows) ? g.rows : [];
    if (isCollapsed) {
      // Collapsed: only the temporary new-player rows are shown (issue
      // #45). A row exists only while its 10-second timer runs AND the
      // player is still a member of this group (fall-off / group-leave
      // removes the row immediately; other players stay hidden).
      const peekRows = [];
      for (const r of rows) {
        const h = handleOfRow(r);
        if (!h) continue;
        const t = activeTemp.get(tempKeyOf(listId, gkey, h));
        if (t && t.kind === "peek") peekRows.push(r);
      }
      if (peekRows.length) {
        appendTempRows(peekRows, container, groupedOpts.collapsedGroupFlashNewPlayer !== false);
      }
      return;
    }
    // Expanded: the full row list, exactly as before. When the flash
    // option is on, a row that just arrived (new to the group) flashes
    // for 10 seconds (issue #45 optional behavior).
    const flashHandles = new Set();
    for (const r of rows) {
      const h = handleOfRow(r);
      if (!h) continue;
      const t = activeTemp.get(tempKeyOf(listId, gkey, h));
      if (t && t.kind === "flash") flashHandles.add(h);
    }
    appendListRows(rows, fieldsOf(v), container, false, flashHandles);
  }

  // issue #45: the temporary rows under a collapsed group (new players).
  // Same look as the compact rows; they exist only while their 10-second
  // timers run. Flash class when the flash option is on.
  function appendTempRows(rows, container, flashOn) {
    const ul = document.createElement("ul");
    ul.className = "overlay-lists-rows overlay-lists-rows-peek";
    for (const r of rows) {
      if (!r || typeof r !== "object") continue;
      const li = document.createElement("li");
      li.className = "overlay-lists-row overlay-lists-row-peek" + (flashOn ? " overlay-lists-row-flash" : "");
      const nameEl = document.createElement("span");
      nameEl.className = "overlay-lists-handle";
      nameEl.textContent = displayNameOf(r);
      li.appendChild(nameEl);
      ul.appendChild(li);
    }
    container.appendChild(ul);
  }

  // One <li> per matched player: handle + the picked field details. Used by
  // both the flat and the grouped renderings so a row always looks the same.
  // showEmpty keeps the pre-#28 rule: the empty state only renders when the
  // caller asks for it (the repUnavailable state replaces it on the flat
  // path; grouped groups always render their own rows). Issue #45:
  // flashHandles (a Set) marks the rows that just arrived in an expanded
  // group; they get the flash class for their 10-second window. The name
  // falls back to r.handle when r.name is missing (unshaped group rows).
  function appendListRows(rows, fields, container, showEmpty, flashHandles) {
    const ul = document.createElement("ul");
    ul.className = "overlay-lists-rows";
    for (const r of rows) {
      if (!r || typeof r !== "object") continue;
      const li = document.createElement("li");
      const h = handleOfRow(r);
      let liClass = "overlay-lists-row";
      if (flashHandles && typeof flashHandles.has === "function" && h && flashHandles.has(h)) {
        liClass += " overlay-lists-row-flash";
      }
      li.className = liClass;
      const nameEl = document.createElement("span");
      nameEl.className = "overlay-lists-handle";
      nameEl.textContent = displayNameOf(r);
      li.appendChild(nameEl);
      // Issue #29: in interact mode a player row is clickable: a small
      // pointer movement between press and release opens that player's
      // SENTRY profile in the profile viewer window; a larger movement is
      // the widget drag (bindListWidgetDrag handles it on the card). Play
      // mode never opens anything (the main process also validates).
      if (mode === "interact" && typeof li.addEventListener === "function") {
        const handle = String(r.handle == null ? r.name : r.handle);
        let rowDownAt = null;
        li.addEventListener("pointerdown", (ev) => {
          if (mode !== "interact" || !ev || ev.button !== 0) return;
          rowDownAt = { x: Number(ev.clientX) || 0, y: Number(ev.clientY) || 0 };
        });
        li.addEventListener("pointerup", (ev) => {
          if (!rowDownAt) return;
          const upAt = ev && Number.isFinite(ev.clientX) ? { x: ev.clientX, y: ev.clientY } : null;
          const gesture = classifyPointerGesture(rowDownAt, upAt);
          rowDownAt = null;
          if (gesture === "click") openProfileForCitizen(handle);
        });
        li.addEventListener("pointercancel", () => { rowDownAt = null; });
      }
      const detail = [];
      // Issue #44 + SENTRY-HUD-Source#72: WHAT shows and in which order.
      // The pre-#72 code drew one fixed value per catalog key, gated by
      // listTable.columnsInclude([key], savedField): a value drew only when
      // some saved field covered that key (and the legacy "tags" id, which
      // covers TWO catalog keys, never drew anything on its own - a saved
      // ["conduct", "tags"] rendered conduct only, ["tags", "playstyle"]
      // rendered playstyle only). This keeps that exact gate, so duplicate
      // aliases draw their value once and the canonical saved keys
      // (mainOrg.sid, player.repScore, player.conductTags,
      // player.playstyleTags) draw like their legacy aliases, and lets the
      // SAVED order of list.fields decide the SEQUENCE (the editor's Move
      // up / Move down reorders this list). The first saved field that
      // covers a key places that key's value, so a default-order list
      // renders exactly as before and a reordered list draws the same
      // values in the new order. The handle stays covered by the name line,
      // so it is never drawn here. Values with no data draw nothing, as
      // before.
      const covered = (key) => Boolean(listTable && typeof listTable.columnsInclude === "function"
        && listTable.columnsInclude(fields, key));
      const place = (key, value) => {
        if (!value) return;
        if (!covered(key)) return;
        if (placed.has(key)) return;
        placed.add(key);
        order.push({ key, value: String(value) });
      };
      // One placement slot per known value. The saved-order loop below is
      // the ONLY placement path, so a reordered list draws in its saved
      // order and a default-order list draws the same sequence as before.
      const placed = new Set();
      const order = [];
      const conductText = Array.isArray(r.conduct) && r.conduct.length
        ? r.conduct.map((t) => String(t && t.label != null ? t.label : t)).join(" \u00b7 ") : "";
      const playstyleText = Array.isArray(r.playstyle) && r.playstyle.length
        ? r.playstyle.map((t) => String(t && t.label != null ? t.label : t)).join(" \u00b7 ") : "";
      // The legacy field ids draw their catalog value through the alias map
      // so a saved list keeps rendering exactly as before, wherever the
      // user moves it in the order.
      for (const f of fields) {
        if (typeof f !== "string") continue;
        if (f === "handle" || f === "player.handle") continue;
        if (f === "tags") continue; // Review finding 3: main drew NOTHING for
        // the legacy "tags" id on compact rows (its gate required the saved
        // field to cover a single catalog key; "tags" covers two). Keep
        // that: a saved ["conduct", "tags"] renders conduct only, and
        // ["tags", "playstyle"] renders playstyle only - no merged value,
        // no duplicates.
        if (f === "org" || f === "mainOrg" || f === "mainOrg.sid") place("mainOrg.sid", r.org ? String(r.org) : "");
        else if (f === "rep" || f === "reputation" || f === "player.repScore") place("player.repScore", r.rep !== null && r.rep !== undefined ? "Rep " + String(r.rep) : "");
        else if (f === "conduct" || f === "player.conductTags") place("player.conductTags", conductText);
        else if (f === "playstyle" || f === "player.playstyleTags") place("player.playstyleTags", playstyleText);
        else if (f === "title") place("player.title", cellOf(r, "player.title"));
        else if (f === "location") place("player.location", cellOf(r, "player.location"));
        else if (f === "enlisted") place("player.enlisted", cellOf(r, "player.enlisted"));
        else if (f === "fluency") place("player.fluency", cellOf(r, "player.fluency"));
        else if (f === "player.firstSeen" || f === "player.lastSeen") {
          const t = sightTimeText(r, f);
          place(f, t ? (f === "player.firstSeen" ? "First seen " : "Last seen ") + t : "");
        } else {
          // Any other saved id (a canonical catalog key such as mainOrg.name
          // or player.repLabel): draw its cell text through the shared
          // list-table formatter, which already knows every alias and the
          // local sighting keys. The covered() gate above keeps duplicate
          // aliases from drawing the same value twice.
          const t = listTable && typeof listTable.cellText === "function"
            ? listTable.cellText(r, f)
            : cellOf(r, f);
          place(f, t);
        }
      }
      // Sequence by the SAVED fields order: the loop above walks list.fields
      // in order and place() appends each newly covered key's value the
      // first time it sees it, so the detail lines follow the saved order.
      // The fixed pre-#72 placements at the top only fire for a default
      // order (same sequence), and keys no saved field covers draw nothing.
      for (const o of order) detail.push(o.value);
      if (detail.length) {
        const meta = document.createElement("span");
        meta.className = "overlay-lists-meta";
        meta.textContent = detail.join(" \u00b7 ");
        li.appendChild(meta);
      }
      ul.appendChild(li);
    }
    if (showEmpty && !ul.children.length) {
      const li = document.createElement("li");
      li.className = "overlay-lists-empty";
      li.textContent = "No matching players yet.";
      ul.appendChild(li);
    }
    container.appendChild(ul);
  }

  function renderContactLists() {
    if (!listsPanelEl) return;
    listsPanelEl.textContent = "";
    const data = contactListsPayloadData;
    const lists = data && Array.isArray(data.lists) ? data.lists : [];
    const layoutMode = data && data.overlayLayout === "combined" ? "combined" : "per-list";
    if (listsPanelEl.dataset) listsPanelEl.dataset.layout = layoutMode;

    if (layoutMode === "combined") {
      if (!lists.length) return;
      const combined = document.createElement("section");
      combined.className = "overlay-lists-combined";
      if (combined.dataset) combined.dataset.layout = "combined";
      const title = document.createElement("h2");
      title.className = "overlay-lists-combined-title";
      title.textContent = "Filter Lists";
      combined.appendChild(title);
      for (const v of lists) {
        if (!v || typeof v !== "object") continue;
        const sec = document.createElement("div");
        sec.className = "overlay-lists-section";
        if (sec.dataset) sec.dataset.list = String(v.id == null ? "" : v.id);
        if (v.selected) sec.setAttribute("data-selected", "1");
        buildListContent(v, sec);
        combined.appendChild(sec);
      }
      bindListWidgetDrag(combined, "list:combined");
      listsPanelEl.appendChild(combined);
      return;
    }

    for (const v of lists) {
      if (!v || typeof v !== "object") continue;
      const card = document.createElement("section");
      card.className = "overlay-lists-card";
      if (card.dataset) card.dataset.list = String(v.id == null ? "" : v.id);
      if (v.selected) card.setAttribute("data-selected", "1");
      buildListContent(v, card);
      bindListWidgetDrag(card, "list:" + String(v.id == null ? "" : v.id));
      listsPanelEl.appendChild(card);
    }
  }

  // HUD-8: the main process pushes one payload per change (and on window
  // load). Junk falls back to the empty state; the render never throws.
  // Issue #45: the payload also carries the grouped-lists options (saved
  // in the control window, reached here without a restart), and the
  // per-group membership is ingested BEFORE the render so new players in
  // collapsed groups show their temporary row on this same paint.
  function applyContactLists(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    contactListsPayloadData = p;
    const go = p.groupedLists && typeof p.groupedLists === "object" ? p.groupedLists : {};
    groupedOpts = {
      collapsedGroupNewPlayerPeek: go.collapsedGroupNewPlayerPeek !== false,
      collapsedGroupFlashNewPlayer: go.collapsedGroupFlashNewPlayer !== false,
    };
    ingestListPayloads(p);
    renderContactLists();
  }

  function repaint() {
    const shownTags = widgetCfg.enabled === false ? [] : tags;
    ui.render(stage, { mode: mode, tags: shownTags }, hostSize(), renderCfg());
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
    if (accountEl) accountEl.hidden = !interact || !accountSignedIn;
    // HUD-6: the report action needs interact mode AND a confirmed contact
    // tag to report on (the last ready tag).
    if (repOpenEl) repOpenEl.hidden = !interact || !lastReportTarget;
    // HUD-7: the lookup action needs interact mode only (a search or a
    // direct handle/SID lookup needs no confirmed tag).
    if (lookupOpenEl) lookupOpenEl.hidden = !interact;
    // HUD-8: the filtered contact lists stay visible in BOTH modes: they
    // are arranged (brighter, full opacity) in interact mode and stay
    // visible but dimmed and click-through in play mode (the main process
    // owns the window's click-through state). The panel is never hidden by
    // the mode; only its look changes (see overlay.css body[data-mode]).
    if (listsPanelEl) listsPanelEl.hidden = false;
  }

  // HUD-4: leave interact mode through the main process (the single entry
  // point; the window's click-through state is the main process's job).
  function exitInteract() {
    if (mode !== "interact") return;
    if (window.sentryHud && typeof window.sentryHud.exitInteract === "function") {
      window.sentryHud.exitInteract().catch(() => { /* never throw in the UI */ });
    }
  }

  // HUD-6: the contact the report action targets: the last tag whose
  // lookup resolved (a confirmed citizen handle). Junk payloads never set
  // it; a missing handle keeps the action hidden.
  let lastReportTarget = null;

  function updateReportTarget() {
    let target = null;
    for (let i = tags.length - 1; i >= 0; i -= 1) {
      const t = tags[i];
      if (t && t.state === "ready" && t.display) {
        target = { type: "citizen", id: t.display, display: t.display };
        break;
      }
    }
    const changed = JSON.stringify(target) !== JSON.stringify(lastReportTarget);
    lastReportTarget = target;
    if (changed) applyChrome(mode);
  }

  // HUD-6: open the reputation report window through the main process (the
  // window is a step-4 auxiliary window: invisible outside interact mode).
  function openReport() {
    if (!lastReportTarget) return;
    if (window.sentryHud && typeof window.sentryHud.openReport === "function") {
      window.sentryHud.openReport(lastReportTarget).catch(() => { /* never throw in the UI */ });
    }
  }

  // HUD-7 + issue #22: open the citizen/org lookup through the main
  // process. The lookup UI is the dedicated FOCUSABLE floating lookup
  // window (created focusable:true from birth so KWin Wayland grants it
  // real keyboard focus); the overlay window itself stays focusable:false
  // and an in-overlay lookup field can never receive typing there.
  function openLookup() {
    if (mode !== "interact") return;
    if (window.sentryHud && typeof window.sentryHud.openLookup === "function") {
      window.sentryHud.openLookup().catch(() => { /* never throw in the UI */ });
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
          .slice(0, 8)
          .map((l) => ({ text: String(l.text).trim().slice(0, 80), tone: String(l.tone || "neutral") }));
        const dataUri = (v) => {
          const s = typeof v === "string" ? v.trim() : "";
          return s.indexOf("data:image/") === 0 ? s : "";
        };
        return {
          id: String(t.id == null ? t.display : t.id),
          display: t.display,
          x: Number(t.x),
          y: Number(t.y),
          // SENTRY-HUD-Source#50: additive detected plate box size (0..1
          // fractions), used as the soft name obstacle. Missing/junk ->
          // undefined; the renderer falls back to a length-based estimate.
          w: Number.isFinite(Number(t.w)) && Number(t.w) > 0 && Number(t.w) <= 1 ? Number(t.w) : undefined,
          h: Number.isFinite(Number(t.h)) && Number(t.h) > 0 && Number(t.h) <= 1 ? Number(t.h) : undefined,
          state,
          lines,
          playerAvatar: dataUri(t.playerAvatar),
          orgAvatar: dataUri(t.orgAvatar),
        };
      });
    updateReportTarget();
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
      // SENTRY-HUD-Source#42: junk scale falls back to 100 (= 42 px).
      avatarScalePct: normalizeAvatarScalePct(s.avatarScalePct),
      // Issue #49: with the custom template on, the main process sends
      // lines[] already split at the user's line breaks; inline layout
      // must keep them as separate lines instead of joining with " · "
      // (the user asked for line breaks). Standard mode keeps joining.
      useCustomNameTagTemplate: s.useCustomNameTagTemplate === true,
    };
    positions = normalizePositionsBook(s.positions);
    // Issue #43: the overlay layout block rides with the widget settings
    // payload (the main process pushes it on every editor change). Junk
    // falls back to the defaults (no offset, 100%, no list resize).
    layout = normalizeLayoutBlock(s.overlayLayout);
    applyListSizes();
    // The repaint below applies the new avatar size immediately (the
    // live-update rule: a scale change re-renders the tags at once), and
    // also the new layout block (offset/scale/list sizes) on the same pass.
    repaint();
  }

  // Issue #43: normalize the overlay layout block from the payload. Junk
  // fields fall back to the model defaults; never throws.
  function normalizeLayoutBlock(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const off = src.tagOffset && typeof src.tagOffset === "object" ? src.tagOffset : {};
    const dx = Number(off.dx);
    const dy = Number(off.dy);
    const scale = Number(src.tagScalePct);
    const listsSrc = src.lists && typeof src.lists === "object" ? src.lists : {};
    const lists = {};
    for (const key of Object.keys(listsSrc)) {
      const entry = listsSrc[key];
      if (!entry || typeof entry !== "object") continue;
      const w = Number(entry.wPct);
      const h = Number(entry.hPct);
      lists[key] = {
        wPct: Number.isFinite(w) ? Math.min(300, Math.max(50, Math.round(w))) : 100,
        hPct: Number.isFinite(h) ? Math.min(300, Math.max(50, Math.round(h))) : 100,
      };
    }
    return {
      tagOffset: {
        dx: Number.isFinite(dx) ? Math.min(0.5, Math.max(-0.5, dx)) : 0,
        dy: Number.isFinite(dy) ? Math.min(0.5, Math.max(-0.5, dy)) : 0,
      },
      tagScalePct: Number.isFinite(scale) ? Math.min(200, Math.max(50, Math.round(scale))) : 100,
      lists,
    };
  }

  // Issue #43: apply the persisted list widget sizes on the real overlay.
  // Each sized list widget is scaled through the CSSOM on the card itself
  // (CSP style-src 'self' refuses inline style attributes); the scale is
  // relative to the widget's natural size (transform scale around the top
  // left, so the stored position stays the widget's top-left).
  function applyListSizes() {
    if (!listsPanelEl) return;
    const sizes = layout.lists || {};
    const cards = typeof listsPanelEl.querySelectorAll === "function"
      ? listsPanelEl.querySelectorAll("[data-list]")
      : [];
    for (let i = 0; i < cards.length; i += 1) {
      const card = cards[i];
      if (!card || !card.style) continue;
      const id = card.getAttribute ? card.getAttribute("data-list") : null;
      const size = id ? sizes[id] : null;
      if (size && (size.wPct !== 100 || size.hPct !== 100)) {
        card.style.transform = "scale(" + (size.wPct / 100) + ", " + (size.hPct / 100) + ")";
        card.style.transformOrigin = "0 0";
      } else if (card.style.transform !== undefined) {
        card.style.transform = "";
        card.style.transformOrigin = "";
      }
    }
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
    renderContactLists();
    repaint();
  }

  // HUD-5: the account state from the main process. The chip is shown in
  // interact mode only and carries the safe status text (never a token or
  // key). Junk falls back to the signed-out text.
  let accountSignedIn = false;
  function applyAccount(payload) {
    const auth = window.SentryHudAuth && typeof window.SentryHudAuth.normalizeAccount === "function"
      ? window.SentryHudAuth
      : null;
    const a = auth ? auth.normalizeAccount(payload) : { signedIn: false, method: "none", handle: "" };
    accountSignedIn = Boolean(a.signedIn);
    if (accountEl) {
      accountEl.textContent = auth ? auth.statusText(a) : "";
    }
    applyChrome(mode);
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
  if (window.sentryHud && typeof window.sentryHud.onAccount === "function") {
    window.sentryHud.onAccount(applyAccount);
  }
  // HUD-8: the filtered contact lists payload from the main process.
  if (window.sentryHud && typeof window.sentryHud.onContactLists === "function") {
    window.sentryHud.onContactLists(applyContactLists);
  }

  // HUD-4: Done button and Esc leave interact mode (main-process entry).
  if (done && typeof done.addEventListener === "function") {
    done.addEventListener("click", exitInteract);
  }
  // HUD-6: the "Add reputation report" action opens the report window.
  if (repOpenEl && typeof repOpenEl.addEventListener === "function") {
    repOpenEl.addEventListener("click", openReport);
  }
  // HUD-7: the "Look up citizen / org" action opens the focusable floating
  // lookup window through the main process.
  if (lookupOpenEl && typeof lookupOpenEl.addEventListener === "function") {
    lookupOpenEl.addEventListener("click", openLookup);
  }
  if (typeof window.addEventListener === "function") {
    window.addEventListener("keydown", (event) => {
      if (event && event.key === "Escape") exitInteract();
    });
  }

  // issue #45: clear all pending temporary-row timers when the overlay
  // window unloads (no orphan timers after the page goes away).
  if (typeof window.addEventListener === "function") {
    window.addEventListener("beforeunload", () => { clearAllTemp(); });
  }

  // Initial paint: empty payload so the layer exists.
  applyChrome(mode);
  repaint();
})();