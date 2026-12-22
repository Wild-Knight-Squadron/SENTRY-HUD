// SPDX-License-Identifier: GPL-3.0-only
/*
 * In-game overlay host page script (HUD-1 scaffold).
 *
 * Loads the drop-in overlay module (packages/sentry-overlay-ui) and draws
 * an empty stage. Later steps feed the module from the reader/lookup
 * pipeline; the data contract is documented in the package README. The
 * module never calls reader or lookup code.
 */
"use strict";

(function () {
  const stage = document.getElementById("hud-stage");
  if (!stage) return;
  const ui = window.SentryOverlayUi && typeof window.SentryOverlayUi.create === "function"
    ? window.SentryOverlayUi.create()
    : null;
  if (!ui) return;

  function hostSize() {
    return { width: window.innerWidth || 1, height: window.innerHeight || 1 };
  }

  // HUD-1: no data source yet; draw the empty payload so the layer exists.
  ui.render(stage, { mode: "play", tags: [] }, hostSize());
})();
