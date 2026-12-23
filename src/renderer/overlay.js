// SPDX-License-Identifier: GPL-3.0-only
/*
 * In-game overlay host page script (HUD-2, ticket 1413).
 *
 * Loads the drop-in overlay module (packages/sentry-overlay-ui) and draws
 * the confirmed name tags the main process pushes over the hud:tags IPC
 * channel. The module never calls reader or lookup code; the data contract
 * is documented in the package README (tags: [{ id, display, x, y }] with
 * x/y as 0..1 fractions of the game window).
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

  function hostSize() {
    return { width: window.innerWidth || 1, height: window.innerHeight || 1 };
  }

  function repaint() {
    ui.render(stage, { mode: "play", tags: tags }, hostSize());
  }

  // HUD-2: the main process sends confirmed names { tags: [...] }; junk is
  // dropped here (never trust a foreign payload shape).
  function applyTagsPayload(payload) {
    const list = payload && Array.isArray(payload.tags) ? payload.tags : [];
    tags = list
      .filter((t) => t && typeof t === "object")
      .filter((t) => typeof t.display === "string" && t.display.length > 0)
      .filter((t) => Number.isFinite(Number(t.x)) && t.x !== "" && Number.isFinite(Number(t.y)) && t.y !== "")
      .map((t) => ({
        id: String(t.id == null ? t.display : t.id),
        display: t.display,
        x: Number(t.x),
        y: Number(t.y),
      }));
    repaint();
  }

  if (window.sentryHud && typeof window.sentryHud.onTags === "function") {
    window.sentryHud.onTags(applyTagsPayload);
  }

  // Initial paint: empty payload so the layer exists.
  repaint();
})();
