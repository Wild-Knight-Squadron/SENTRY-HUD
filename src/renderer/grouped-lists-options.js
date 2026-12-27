// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #45: the "Grouped lists" section on the Filter
 * Lists tab. Two checkboxes (both enabled by default):
 *   - Temporarily show new players in collapsed groups (10 seconds)
 *   - Flash new players in collapsed groups
 *
 * Changes save immediately through the main process (grouped-lists:options-
 * set) and are pushed to the overlay in the hud:contact-lists payload - no
 * restart needed. The flash checkbox is disabled while the temporary
 * display is off (there is nothing to flash then).
 */

"use strict";

(function () {
  function showError(msg) {
    const el = document.getElementById("lg-error");
    if (!el) return;
    el.textContent = String(msg || "Could not save the grouped-lists options.");
    el.hidden = false;
  }

  function init() {
    const peek = document.getElementById("lg-peek");
    const flash = document.getElementById("lg-flash");
    if (!peek || !flash || typeof peek.addEventListener !== "function") return;
    const api = window.sentryHudLists || null;
    if (!api || typeof api.groupOptionsGet !== "function") return;

    const sync = (opts) => {
      const o = opts && typeof opts === "object" ? opts : {};
      const peekOn = o.collapsedGroupNewPlayerPeek !== false;
      const flashOn = o.collapsedGroupFlashNewPlayer !== false;
      peek.checked = peekOn;
      flash.checked = flashOn;
      flash.disabled = !peekOn;
      const err = document.getElementById("lg-error");
      if (err) err.hidden = true;
    };

    const save = (opts) => {
      Promise.resolve(api.groupOptionsSet(opts))
        .then(sync)
        .catch((e) => {
          showError(e && e.message ? e.message : "Could not save the grouped-lists options.");
        });
    };

    // Load the persisted options and reflect them in the checkboxes.
    Promise.resolve(api.groupOptionsGet())
      .then(sync)
      .catch(() => {
        showError("Could not load the grouped-lists options.");
      });

    peek.addEventListener("change", () => {
      save({
        collapsedGroupNewPlayerPeek: peek.checked === true,
        collapsedGroupFlashNewPlayer: flash.checked === true,
      });
    });
    flash.addEventListener("change", () => {
      save({
        collapsedGroupNewPlayerPeek: peek.checked === true,
        collapsedGroupFlashNewPlayer: flash.checked === true,
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
