// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: contacts widget field picker (HUD-3, ticket 1414).
 *
 * Classic script for the control window: "Shown on the tag" + "Available
 * fields" lists with add, remove, reorder, live preview and reset to
 * defaults, like SENTRY Overlay's Name labels settings. Every change goes
 * through the narrow sentryHudSettings bridge (invoke channels only) and
 * applies immediately; the main process re-enriches the current tags, so
 * the overlay preview updates without reopening anything.
 *
 * The field catalog comes from the main process (widget-field-catalog), so
 * the picker never hard-codes the fields the API returns.
 */
"use strict";

(function () {
  const api = window.sentryHudSettings || null;
  if (!api) return;

  const $ = (id) => document.getElementById(id);
  const shownList = $("cw-shown");
  const availableList = $("cw-available");
  const enabledBox = $("cw-enabled");
  const gapBox = $("cw-gap");
  const anchorBox = $("cw-anchor");
  const errorBox = $("cw-error");
  const resetBtn = $("cw-reset");
  if (!shownList || !availableList || !enabledBox || !gapBox || !anchorBox) return;

  let fields = [];        // ordered, shown on the tag
  let catalog = [];       // [{ id, label }]
  let pendingError = null;

  function showError(msg) {
    pendingError = msg || null;
    if (!errorBox) return;
    if (pendingError) {
      errorBox.textContent = pendingError;
      errorBox.hidden = false;
    } else {
      errorBox.hidden = true;
    }
  }

  function labelFor(id) {
    const hit = catalog.find((f) => f.id === id);
    return hit ? hit.label : id;
  }

  function makeRow(id, shown) {
    const li = document.createElement("li");
    li.className = "cw-item";
    li.dataset.field = id;
    const name = document.createElement("span");
    name.className = "cw-item-name";
    name.textContent = labelFor(id);
    li.appendChild(name);
    if (shown) {
      const up = document.createElement("button");
      up.type = "button";
      up.className = "cw-move";
      up.textContent = "\u25b2";
      up.setAttribute("aria-label", "Move " + labelFor(id) + " up");
      up.addEventListener("click", () => move(id, -1));
      const down = document.createElement("button");
      down.type = "button";
      down.className = "cw-move";
      down.textContent = "\u25bc";
      down.setAttribute("aria-label", "Move " + labelFor(id) + " down");
      down.addEventListener("click", () => move(id, 1));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "cw-remove";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => changeField(id, false));
      li.appendChild(up);
      li.appendChild(down);
      li.appendChild(remove);
    } else {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "cw-add";
      add.textContent = "Add";
      add.addEventListener("click", () => changeField(id, true));
      li.appendChild(add);
    }
    return li;
  }

  function render() {
    shownList.innerHTML = "";
    availableList.innerHTML = "";
    if (!fields.length) {
      const li = document.createElement("li");
      li.className = "cw-empty";
      li.textContent = "No fields shown. Add fields below.";
      shownList.appendChild(li);
    }
    for (const id of fields) shownList.appendChild(makeRow(id, true));
    for (const f of catalog) {
      if (fields.indexOf(f.id) !== -1) continue;
      availableList.appendChild(makeRow(f.id, false));
    }
    if (!availableList.children.length) {
      const li = document.createElement("li");
      li.className = "cw-empty";
      li.textContent = "Every available field is shown.";
      availableList.appendChild(li);
    }
  }

  function move(id, dir) {
    const i = fields.indexOf(id);
    const j = i + dir;
    if (i === -1 || j < 0 || j >= fields.length) return;
    const next = fields.slice();
    next.splice(i, 1);
    next.splice(j, 0, id);
    apply({ fields: next });
  }

  function changeField(id, show) {
    const next = fields.slice();
    const i = next.indexOf(id);
    if (show) {
      if (i !== -1) return;
      next.push(id);
    } else {
      if (i === -1) return;
      next.splice(i, 1);
    }
    apply({ fields: next });
  }

  function apply(patch) {
    api.set(patch).then((payload) => {
      if (!payload || typeof payload !== "object") throw new Error("bad payload");
      fields = Array.isArray(payload.fields) ? payload.fields.slice() : [];
      enabledBox.checked = payload.enabled !== false;
      gapBox.value = String(Number.isFinite(Number(payload.gapPx)) ? Number(payload.gapPx) : 4);
      if (typeof payload.anchor === "string") anchorBox.value = payload.anchor;
      const layout = payload.layout === "inline" ? "inline" : "stacked";
      const radio = document.querySelector('input[name="cw-layout"][value="' + layout + '"]');
      if (radio) radio.checked = true;
      showError(null);
      render();
    }, (err) => {
      showError("Could not save the setting: " + String((err && err.message) || err));
    });
  }

  function init() {
    Promise.all([
      api.get(),
      api.getFieldCatalog ? api.getFieldCatalog() : Promise.resolve({ fields: [] }),
    ]).then(([settings, cat]) => {
      catalog = (cat && Array.isArray(cat.fields) ? cat.fields : []).filter(
        (f) => f && typeof f.id === "string" && typeof f.label === "string",
      );
      fields = (settings && Array.isArray(settings.fields) ? settings.fields : []).filter(
        (f) => typeof f === "string" && catalog.some((c) => c.id === f),
      );
      enabledBox.checked = !settings || settings.enabled !== false;
      gapBox.value = String(settings && Number.isFinite(Number(settings.gapPx)) ? Number(settings.gapPx) : 4);
      // Eight anchors, same list as the settings model.
      const anchors = ["top", "topLeft", "topRight", "left", "right", "bottom", "bottomLeft", "bottomRight"];
      for (const a of anchors) {
        const opt = document.createElement("option");
        opt.value = a;
        opt.textContent = a;
        anchorBox.appendChild(opt);
      }
      anchorBox.value = settings && anchors.indexOf(settings.anchor) !== -1 ? settings.anchor : "right";
      const layout = settings && settings.layout === "inline" ? "inline" : "stacked";
      const radio = document.querySelector('input[name="cw-layout"][value="' + layout + '"]');
      if (radio) radio.checked = true;
      render();
    }, (err) => {
      showError("Could not load the settings: " + String((err && err.message) || err));
    });

    enabledBox.addEventListener("change", () => apply({ enabled: enabledBox.checked }));
    gapBox.addEventListener("change", () => {
      const n = Number(gapBox.value);
      apply({ gapPx: Number.isFinite(n) ? n : 4 });
    });
    anchorBox.addEventListener("change", () => apply({ anchor: anchorBox.value }));
    const radios = document.querySelectorAll('input[name="cw-layout"]');
    radios.forEach((r) => r.addEventListener("change", () => {
      if (r.checked) apply({ layout: r.value });
    }));
    resetBtn.addEventListener("click", () => {
      api.reset().then((payload) => {
        if (!payload || typeof payload !== "object") throw new Error("bad payload");
        fields = Array.isArray(payload.fields) ? payload.fields.slice() : [];
        enabledBox.checked = payload.enabled !== false;
        gapBox.value = String(Number.isFinite(Number(payload.gapPx)) ? Number(payload.gapPx) : 4);
        if (typeof payload.anchor === "string") anchorBox.value = payload.anchor;
        const radio = document.querySelector('input[name="cw-layout"][value="stacked"]');
        if (radio) radio.checked = true;
        showError(null);
        render();
      }, (err) => {
        showError("Could not reset the settings: " + String((err && err.message) || err));
      });
    });
  }

  init();
})();
