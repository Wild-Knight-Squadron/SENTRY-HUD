// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD: contacts widget field picker (HUD-3 + v0.1.6 issue #26).
 *
 * Runs in the control / settings window. Loads the catalog from
 * sentryHudSettings.getFieldCatalog(), groups fields (Player, Player
 * reputation, Private intel, Main org, Affiliate orgs), and lets the user
 * add / remove / reorder shown nameplate lines. Private intel rows are
 * marked "needs sign-in" when signed out. Avatar toggles live next to the
 * layout controls (images are not text lines).
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const api = (typeof window !== "undefined" && window.sentryHudSettings) || null;
  const accountApi = (typeof window !== "undefined" && window.sentryHudAccount) || null;
  if (!api || typeof api.get !== "function") return;

  const shownList = $("cw-shown");
  const availableList = $("cw-available");
  const enabledBox = $("cw-enabled");
  const gapBox = $("cw-gap");
  const anchorBox = $("cw-anchor");
  const errorBox = $("cw-error");
  const resetBtn = $("cw-reset");
  const playerAvatarBox = $("cw-player-avatar");
  const orgAvatarBox = $("cw-org-avatar");
  // SENTRY-HUD-Source#42: avatar size slider + value label + reset button
  // + the live demo stage. All optional: the picker keeps working without
  // the demo markup or the overlay module (guards below).
  const avatarScaleBox = $("cw-avatar-scale");
  const avatarScaleValue = $("cw-avatar-scale-value");
  const avatarScaleReset = $("cw-avatar-scale-reset");
  const demoStage = $("cw-avatar-demo-stage");
  const fieldLabelsBox = $("cw-field-labels");
  // Issue #49: the advanced custom name-tag template controls.
  const templateBox = $("cw-template-enabled");
  const templateText = $("cw-template-text");
  const templateHint = $("cw-template-hint");
  const templatePreview = $("cw-template-preview");
  const templateError = $("cw-template-error");
  // SENTRY-HUD-Source#68: the template field-name lookup. The list is
  // built from the catalog payload (never a hard-coded key list).
  const templateRef = $("cw-template-ref");
  const templateRefSearch = $("cw-template-ref-search");
  const templateRefList = $("cw-template-ref-list");
  if (!shownList || !availableList || !enabledBox || !gapBox || !anchorBox) return;

  // SENTRY-HUD-Source#42: the avatar scale range mirrors the persisted
  // model (src/main/contacts-settings.js): integer percent, 25..200,
  // default 100 = 42 px.
  const AVATAR_SCALE_MIN = 25;
  const AVATAR_SCALE_MAX = 200;
  const AVATAR_SCALE_DEFAULT = 100;
  const AVATAR_BASE_PX = 42;
  const AVATAR_SCALE_STEP = 5;
  function normalizeScale(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n)) return AVATAR_SCALE_DEFAULT;
    return Math.min(AVATAR_SCALE_MAX, Math.max(AVATAR_SCALE_MIN, Math.round(n / AVATAR_SCALE_STEP) * AVATAR_SCALE_STEP));
  }
  function scalePx(pct) {
    return Math.round((AVATAR_BASE_PX * normalizeScale(pct)) / 100);
  }
  function scaleLabel(pct) {
    return normalizeScale(pct) + "% · " + scalePx(pct) + " px";
  }

  const GROUP_ORDER = ["player", "reputation", "intel", "mainOrg", "affiliateOrgs", "orgs"];
  const GROUP_LABELS = {
    player: "Player",
    reputation: "Player reputation",
    intel: "Private intel",
    mainOrg: "Main org",
    affiliateOrgs: "Affiliate orgs",
    orgs: "Any org",
  };

  let catalog = [];
  let fields = [];
  let signedIn = false;
  let showPlayerAvatar = false;
  let showMainOrgAvatar = false;
  let avatarScalePct = AVATAR_SCALE_DEFAULT;
  let showNameTagFieldLabels = false;
  // Issue #49: the custom template state (saved through widget-settings:set
  // like every other control; the preview is local sample data only).
  let useCustomNameTagTemplate = false;
  let customNameTagTemplate = "";
  let persistTimer = null;

  // Sample player data for the local preview ONLY (no player data, no
  // network). Mirrors the main-process rendering rules: raw values (no
  // prefixes), %% literal, unknown tokens kept, blank lines dropped.
  const SAMPLE_FIELDS = {
    "player.handle": "SynthPilotA",
    "player.displayName": "Synth Pilot",
    "player.title": "Cadet",
    "player.enlisted": "2954",
    "player.location": "Orison",
    "player.fluency": "English",
    "player.repScore": 72,
    "player.conductTags": ["Helpful", "Friendly"],
    "player.playstyleTags": ["Exploration"],
    "mainOrg.sid": "ABCD",
    "mainOrg.name": "Example Org",
    "mainOrg.rank": "Operative",
  };

  function sampleValueFor(token) {
    const lower = String(token).toLowerCase();
    if (lower === "%%") return "%";
    const e = catalog.find((x) => x.id.toLowerCase() === lower);
    if (!e) return null;
    const keys = Array.isArray(e.keys) && e.keys.length ? e.keys : [e.id];
    // Legacy alias (tags -> conduct + playstyle, rep -> repScore, ...):
    // resolve its first catalog key; the sample map holds that key.
    if (e.legacy === true) return sampleValueFor(keys[0]);
    return Object.hasOwn(SAMPLE_FIELDS, e.id) ? String(SAMPLE_FIELDS[e.id]) : null;
  }

  function renderTemplatePreview() {
    if (!templatePreview) return;
    // textContent only - never innerHTML (the user's text and the sample
    // values must display literally, CSP script-src 'self').
    templatePreview.textContent = "";
    const src = String(customNameTagTemplate || "");
    if (!useCustomNameTagTemplate || !templateBox || templateBox.checked !== true || !src.trim()) {
      templateHint.hidden = false;
      return;
    }
    const lines = src.replace(/\r\n?/g, "\n").split("\n");
    let shown = 0;
    for (const rawLine of lines) {
      if (shown >= 8) break;
      // Same character-scanner shape as the main-process renderer: %% is
      // one literal percent, known tokens substitute the sample value,
      // unknown tokens stay exactly as typed.
      let text = "";
      let i = 0;
      while (i < rawLine.length) {
        if (rawLine.startsWith("%%", i)) {
          text += "%";
          i += 2;
          continue;
        }
        if (rawLine[i] === "%") {
          const m = /^%([A-Za-z0-9_.]+)%/.exec(rawLine.slice(i));
          if (m) {
            const val = sampleValueFor(m[1]);
            if (val !== null) {
              text += val;
            } else {
              text += m[0]; // unknown token: keep as typed
            }
            i += m[0].length;
            continue;
          }
        }
        text += rawLine[i];
        i += 1;
      }
      if (!text.trim()) continue;
      const line = document.createElement("div");
      line.className = "cw-template-preview-line";
      line.textContent = text;
      templatePreview.appendChild(line);
      shown += 1;
    }
    if (!shown) {
      const line = document.createElement("div");
      line.className = "cw-template-preview-line";
      line.textContent = "(no lines to preview)";
      templatePreview.appendChild(line);
    }
    templateHint.hidden = false;
  }

  function showTemplateError(msg) {
    if (!templateError) return;
    if (!msg) { templateError.hidden = true; templateError.textContent = ""; return; }
    templateError.hidden = false;
    templateError.textContent = String(msg);
  }

  function syncTemplateControls() {
    if (templateBox) templateBox.checked = useCustomNameTagTemplate;
    if (templateText) templateText.value = customNameTagTemplate;
    renderTemplatePreview();
  }

  // --- SENTRY-HUD-Source#68: template field-name reference -----------------
  //
  // A lookup of every %fieldname% placeholder the custom template accepts,
  // built from the catalog loaded by init() (getFieldCatalog -> the shared
  // src/shared/field-catalog.js over IPC). One group per catalog group in
  // catalog order, then a "Legacy names" group for the legacy aliases.
  // Image keys are listed but marked as not usable in templates (avatars
  // are drawn by the avatar toggles). DOM creation + textContent only,
  // never innerHTML; CSP untouched. Clicking a usable row inserts the
  // exact token at the cursor in #cw-template-text, then previews and
  // saves exactly like typing does.

  function aliasStandsFor(entry) {
    // What a legacy alias stands for: the labels of the catalog keys it
    // maps to ("tags" -> conduct + playstyle tags).
    const keys = Array.isArray(entry.keys) ? entry.keys : [entry.id];
    const labels = [];
    for (const k of keys) {
      const target = catalog.find((e) => e.id === k && !e.legacy);
      if (target && labels.indexOf(target.label) === -1) labels.push(target.label);
    }
    return labels.length ? labels.join(" + ") : "";
  }

  function makeRefRow(entry, isLegacy) {
    const li = document.createElement("li");
    li.className = "cw-template-ref-row";
    const token = "%" + entry.id + "%";
    const tokenNode = document.createElement("span");
    tokenNode.className = "cw-template-ref-token";
    tokenNode.textContent = token;
    li.appendChild(tokenNode);
    const labelNode = document.createElement("span");
    labelNode.className = "cw-template-ref-label";
    labelNode.textContent = isLegacy
      ? (aliasStandsFor(entry) || entry.label || entry.id)
      : (entry.label || entry.id);
    li.appendChild(labelNode);
    let searchText = (token + " " + entry.id + " " + (entry.label || "") + " ").toLowerCase();
    if (isLegacy) {
      searchText += (aliasStandsFor(entry) + " legacy").toLowerCase();
      li.classList.add("cw-template-ref-legacy");
    }
    if (entry.type === "image") {
      // Not a usable placeholder: renderNameTagTemplate never substitutes
      // image keys. Mark them and offer no insert.
      const note = document.createElement("span");
      note.className = "cw-auth-hint";
      note.textContent = " not available in templates (use the avatar toggles)";
      li.appendChild(note);
      li.classList.add("cw-template-ref-image");
      searchText += " image avatar not available templates";
      return { node: li, searchText, token: null };
    }
    if (entry.auth && !signedIn) {
      const hint = document.createElement("span");
      hint.className = "cw-auth-hint";
      hint.textContent = " needs sign-in";
      li.appendChild(hint);
      searchText += " needs sign-in";
    }
    li.title = "Insert " + token + " into the template";
    li.addEventListener("click", () => { insertTemplateToken(token); });
    return { node: li, searchText, token };
  }

  function buildTemplateFieldRef() {
    if (!templateRefList) return;
    templateRefList.textContent = "";
    const query = templateRefSearch
      ? String(templateRefSearch.value || "").trim().toLowerCase()
      : "";
    const groups = [];
    for (const g of GROUP_ORDER) {
      groups.push({ label: GROUP_LABELS[g] || g, entries: catalog.filter((e) => e.group === g && !e.legacy) });
    }
    const legacy = catalog.filter((e) => e.legacy);
    if (legacy.length) groups.push({ label: "Legacy names", entries: legacy, legacyGroup: true });
    let shown = 0;
    for (const group of groups) {
      if (!group.entries.length) continue;
      const rows = [];
      for (const entry of group.entries) {
        const row = makeRefRow(entry, group.legacyGroup === true);
        row.group = group;
        rows.push(row);
      }
      const visible = query
        ? rows.filter((r) => r.searchText.indexOf(query) !== -1)
        : rows;
      if (!visible.length) continue;
      const head = document.createElement("li");
      head.className = "cw-group cw-template-ref-group";
      head.textContent = group.label;
      templateRefList.appendChild(head);
      for (const row of visible) {
        templateRefList.appendChild(row.node);
        shown += 1;
      }
    }
    if (!shown) {
      const li = document.createElement("li");
      li.className = "cw-empty";
      li.textContent = query
        ? "No field names match the filter."
        : "No template field names available.";
      templateRefList.appendChild(li);
    }
  }

  // Insert one exact token at the cursor in the template textarea (it
  // replaces the current selection), keep focus in the textarea, then run
  // the same live preview + debounced save the typing path uses.
  function insertTemplateToken(token) {
    if (!templateText || !token) return;
    const start = Number.isFinite(templateText.selectionStart) ? templateText.selectionStart : templateText.value.length;
    const end = Number.isFinite(templateText.selectionEnd) ? templateText.selectionEnd : templateText.value.length;
    templateText.value = templateText.value.slice(0, start) + token + templateText.value.slice(end);
    const pos = start + token.length;
    templateText.focus();
    try { templateText.setSelectionRange(pos, pos); } catch { /* some stubs lack it */ }
    customNameTagTemplate = String(templateText.value);
    renderTemplatePreview();
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => { persistTimer = null; persist({}); }, 400);
  }

  function showError(msg) {
    if (!errorBox) return;
    if (!msg) { errorBox.hidden = true; errorBox.textContent = ""; return; }
    errorBox.hidden = false;
    errorBox.textContent = String(msg);
  }

  function byId(id) {
    return catalog.find((f) => f.id === id) || null;
  }

  function currentLayout() {
    const radio = document.querySelector('input[name="cw-layout"]:checked');
    return radio && radio.value === "inline" ? "inline" : "stacked";
  }

  function persist(extra) {
    const body = Object.assign({
      enabled: enabledBox.checked,
      fields: fields.slice(),
      gapPx: Number(gapBox.value),
      anchor: anchorBox.value,
      layout: currentLayout(),
      showPlayerAvatar: playerAvatarBox ? playerAvatarBox.checked === true : showPlayerAvatar,
      showMainOrgAvatar: orgAvatarBox ? orgAvatarBox.checked === true : showMainOrgAvatar,
      // SENTRY-HUD-Source#42: the scale always rides along so a partial
      // patch from any other control keeps the stored value coherent.
      avatarScalePct: avatarScalePct,
      // Issue #48: global field-name prefixes on the name-tag lines.
      showNameTagFieldLabels: fieldLabelsBox ? fieldLabelsBox.checked === true : showNameTagFieldLabels,
      // Issue #49: the custom template keys ride with every save.
      useCustomNameTagTemplate: templateBox ? templateBox.checked === true : useCustomNameTagTemplate,
      customNameTagTemplate: templateText ? String(templateText.value) : customNameTagTemplate,
    }, extra || {});
    return api.set(body).then((payload) => {
      if (!payload || typeof payload !== "object") throw new Error("bad payload");
      fields = Array.isArray(payload.fields) ? payload.fields.slice() : fields;
      showPlayerAvatar = payload.showPlayerAvatar === true;
      showMainOrgAvatar = payload.showMainOrgAvatar === true;
      avatarScalePct = Number.isFinite(Number(payload.avatarScalePct)) ? normalizeScale(payload.avatarScalePct) : AVATAR_SCALE_DEFAULT;
      showNameTagFieldLabels = payload.showNameTagFieldLabels === true;
      if (playerAvatarBox) playerAvatarBox.checked = showPlayerAvatar;
      if (orgAvatarBox) orgAvatarBox.checked = showMainOrgAvatar;
      syncScaleControl();
      if (fieldLabelsBox) fieldLabelsBox.checked = showNameTagFieldLabels;
      useCustomNameTagTemplate = payload.useCustomNameTagTemplate === true;
      customNameTagTemplate = typeof payload.customNameTagTemplate === "string" ? payload.customNameTagTemplate : "";
      syncTemplateControls();
      showError(null);
      render();
      return payload;
    }, (err) => {
      showError("Could not save: " + String((err && err.message) || err));
    });
  }

  // SENTRY-HUD-Source#42: keep the slider, the percent/pixel label and the
  // live demo in step with the stored scale.
  function syncScaleControl() {
    if (avatarScaleBox) avatarScaleBox.value = String(avatarScalePct);
    if (avatarScaleValue) avatarScaleValue.textContent = scaleLabel(avatarScalePct);
    renderAvatarDemo();
  }

  function makeItem(entry, kind) {
    const li = document.createElement("li");
    li.className = "cw-item";
    if (entry.auth && !signedIn) li.classList.add("cw-needs-auth");
    const name = document.createElement("span");
    name.className = "cw-item-name";
    name.textContent = entry.label || entry.id;
    if (entry.auth && !signedIn) {
      const hint = document.createElement("span");
      hint.className = "cw-auth-hint";
      hint.textContent = " needs sign-in";
      name.appendChild(hint);
    }
    li.appendChild(name);
    if (kind === "shown") {
      const up = document.createElement("button");
      up.type = "button";
      up.className = "cw-move";
      up.textContent = "\u25B2";
      up.title = "Move up";
      up.addEventListener("click", () => {
        const i = fields.indexOf(entry.id);
        if (i > 0) {
          const next = fields.slice();
          const tmp = next[i - 1];
          next[i - 1] = next[i];
          next[i] = tmp;
          fields = next;
          persist({ fields });
        }
      });
      const down = document.createElement("button");
      down.type = "button";
      down.className = "cw-move";
      down.textContent = "\u25BC";
      down.title = "Move down";
      down.addEventListener("click", () => {
        const i = fields.indexOf(entry.id);
        if (i >= 0 && i < fields.length - 1) {
          const next = fields.slice();
          const tmp = next[i + 1];
          next[i + 1] = next[i];
          next[i] = tmp;
          fields = next;
          persist({ fields });
        }
      });
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "cw-remove";
      remove.textContent = "Remove";
      remove.addEventListener("click", () => {
        fields = fields.filter((id) => id !== entry.id);
        persist({ fields });
      });
      li.appendChild(up);
      li.appendChild(down);
      li.appendChild(remove);
    } else {
      const add = document.createElement("button");
      add.type = "button";
      add.className = "cw-add";
      add.textContent = "Add";
      add.addEventListener("click", () => {
        if (fields.indexOf(entry.id) === -1) {
          fields = fields.concat([entry.id]);
          persist({ fields });
        }
      });
      li.appendChild(add);
    }
    return li;
  }

  function render() {
    shownList.textContent = "";
    availableList.textContent = "";
    if (!fields.length) {
      const li = document.createElement("li");
      li.className = "cw-empty";
      li.textContent = "No fields shown (name only).";
      shownList.appendChild(li);
    } else {
      for (const id of fields) {
        const entry = byId(id) || { id, label: id, group: "player", auth: false };
        shownList.appendChild(makeItem(entry, "shown"));
      }
    }
    const shown = new Set(fields);
    let anyAvail = false;
    for (const group of GROUP_ORDER) {
      const rows = catalog.filter((e) => e.group === group && !shown.has(e.id) && e.type !== "image" && !e.legacy);
      if (!rows.length) continue;
      anyAvail = true;
      const head = document.createElement("li");
      head.className = "cw-group";
      head.textContent = GROUP_LABELS[group] || group;
      availableList.appendChild(head);
      for (const entry of rows) availableList.appendChild(makeItem(entry, "available"));
    }
    const legacy = catalog.filter((e) => e.legacy && !shown.has(e.id));
    if (legacy.length) {
      anyAvail = true;
      const head = document.createElement("li");
      head.className = "cw-group";
      head.textContent = "Legacy (0.1.5)";
      availableList.appendChild(head);
      for (const entry of legacy) availableList.appendChild(makeItem(entry, "available"));
    }
    if (!anyAvail) {
      const li = document.createElement("li");
      li.className = "cw-empty";
      li.textContent = "All fields are already on the tag.";
      availableList.appendChild(li);
    }
    // SENTRY-HUD-Source#42: the live demo mirrors the current picker state
    // (avatar toggles, layout, shown fields) with the current scale.
    renderAvatarDemo();
    // SENTRY-HUD-Source#68: keep the template field-name lookup in step
    // with the catalog, the sign-in state and the search filter.
    buildTemplateFieldRef();
  }

  // --- SENTRY-HUD-Source#42: avatar size live demo ------------------------
  //
  // One sample tag drawn with the SAME overlay module + CSS the in-game
  // overlay uses (window.SentryOverlayUi + sentry-overlay-ui.css, both
  // loaded by settings.html), so the preview matches the overlay exactly.
  // Neutral synthetic data only - no real player handles or org SIDs.
  const DEMO_NAME = "SYNTHPILOT";
  const DEMO_PLAYER_AVATAR = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGOoffyfJMQwqmFUw/DVAAAvf18fqzM4igAAAABJRU5ErkJggg==";
  const DEMO_ORG_AVATAR = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGP4v92XJMQwqmFUw/DVAAB7SwMfT16z3QAAAABJRU5ErkJggg==";
  const DEMO_SAMPLE_VALUES = {
    mainOrg: "SYNTHORG",
    "mainOrg.sid": "SYNTHORG",
    "mainOrg.primaryActivity": "Transport",
    "mainOrg.secondaryActivity": "Trading",
    reputation: "Rep 72",
    "player.repScore": "Rep 72",
    title: "Citizen",
    location: "Stanton",
    "player.homeStation": "Stanton · Porter",
    tags: "Friendly · Helpful",
    "player.conductTags": "Friendly · Helpful",
    auxOrgs: "OTHER · THIRD",
    "affiliateOrgs.sids": "OTHER · THIRD",
  };
  const DEMO_TONES = { reputation: "good", "player.repScore": "good" };
  let demoUi = null;

  function demoLines() {
    const out = [];
    for (const id of fields) {
      if (out.length >= 3) break;
      const sample = DEMO_SAMPLE_VALUES[id];
      const entry = byId(id);
      const text = sample || (entry && entry.label) || id;
      out.push({ text: String(text), tone: DEMO_TONES[id] || "neutral" });
    }
    return out;
  }

  function renderAvatarDemo() {
    if (!demoStage) return;
    const mod = (typeof window !== "undefined" && window.SentryOverlayUi)
      ? window.SentryOverlayUi
      : null;
    if (!mod || typeof mod.create !== "function") return;
    if (!demoUi) demoUi = mod.create();
    try {
      const width = Math.max(200, demoStage.clientWidth || 640);
      const height = Math.max(120, demoStage.clientHeight || 180);
      const tag = {
        id: "demo-synthpilot",
        display: DEMO_NAME,
        x: 0.5,
        y: 0.5,
        lines: demoLines(),
      };
      if (showPlayerAvatar) tag.playerAvatar = DEMO_PLAYER_AVATAR;
      if (showMainOrgAvatar) tag.orgAvatar = DEMO_ORG_AVATAR;
      demoUi.render(demoStage, { mode: "play", tags: [tag] }, { width: width, height: height }, {
        enabled: true,
        layout: currentLayout(),
        anchor: "right",
        gapPx: 4,
        avatarPx: scalePx(avatarScalePct),
      });
    } catch { /* the demo is best-effort; the picker keeps working */ }
  }

  function fillAnchors(anchors, selected) {
    anchorBox.textContent = "";
    const list = Array.isArray(anchors) && anchors.length ? anchors : ["right", "left", "top", "bottom", "topLeft", "topRight", "bottomLeft", "bottomRight"];
    for (const a of list) {
      const opt = document.createElement("option");
      opt.value = a;
      opt.textContent = a;
      if (a === selected) opt.selected = true;
      anchorBox.appendChild(opt);
    }
  }

  function applyAccount(payload) {
    const p = payload && typeof payload === "object" ? payload : {};
    signedIn = p.signedIn === true || p.state === "navcom" || p.state === "api-key"
      || p.method === "navcom" || p.method === "api-key";
    render();
  }

  function init() {
    Promise.all([
      api.getFieldCatalog(),
      api.get(),
      accountApi && typeof accountApi.status === "function" ? accountApi.status().catch(() => null) : Promise.resolve(null),
    ]).then(([cat, payload, account]) => {
      const c = cat && typeof cat === "object" ? cat : {};
      if (Array.isArray(c.catalog) && c.catalog.length) {
        catalog = c.catalog
          .filter((e) => e && typeof e === "object" && e.key)
          .map((e) => ({
            id: String(e.key),
            label: String(e.label || e.key),
            group: String(e.group || "player"),
            type: String(e.type || "text"),
            auth: e.auth === true,
          }));
        const aliases = c.aliases && typeof c.aliases === "object" ? c.aliases : {};
        for (const [id, keys] of Object.entries(aliases)) {
          if (catalog.some((e) => e.id === id)) continue;
          const firstKey = Array.isArray(keys) ? keys[0] : keys;
          const first = catalog.find((e) => e.id === firstKey);
          catalog.push({
            id,
            label: id === "mainOrg" ? "Main org"
              : id === "auxOrgs" ? "Other orgs"
              : id === "tags" ? "Top tags"
              : id === "reputation" ? "Reputation"
              : (first && first.label) || id,
            group: first ? first.group : "player",
            type: first ? first.type : "text",
            auth: false,
            legacy: true,
            keys: Array.isArray(keys) ? keys.slice() : [keys],
          });
        }
      } else if (Array.isArray(c.fields)) {
        catalog = c.fields.map((f) => ({
          id: f.id, label: f.label, group: f.group || "player", type: f.type || "text",
          auth: Boolean(f.auth), legacy: Boolean(f.legacy), keys: [f.id],
        }));
      }
      const p = payload && typeof payload === "object" ? payload : {};
      fields = Array.isArray(p.fields) ? p.fields.slice() : [];
      enabledBox.checked = p.enabled !== false;
      gapBox.value = String(Number.isFinite(Number(p.gapPx)) ? Number(p.gapPx) : 4);
      fillAnchors(c.anchors, p.anchor || "right");
      if (typeof p.anchor === "string") anchorBox.value = p.anchor;
      const layout = p.layout === "inline" ? "inline" : "stacked";
      const radio = document.querySelector('input[name="cw-layout"][value="' + layout + '"]');
      if (radio) radio.checked = true;
      showPlayerAvatar = p.showPlayerAvatar === true;
      showMainOrgAvatar = p.showMainOrgAvatar === true;
      showNameTagFieldLabels = p.showNameTagFieldLabels === true;
      if (playerAvatarBox) playerAvatarBox.checked = showPlayerAvatar;
      if (orgAvatarBox) orgAvatarBox.checked = showMainOrgAvatar;
      // SENTRY-HUD-Source#42: initial scale from the stored settings
      // (missing or junk falls back to 100 = 42 px).
      avatarScalePct = Number.isFinite(Number(p.avatarScalePct)) ? normalizeScale(p.avatarScalePct) : AVATAR_SCALE_DEFAULT;
      if (avatarScaleBox) avatarScaleBox.value = String(avatarScalePct);
      if (avatarScaleValue) avatarScaleValue.textContent = scaleLabel(avatarScalePct);
      if (fieldLabelsBox) fieldLabelsBox.checked = showNameTagFieldLabels;
      // Issue #49: load the custom template state.
      useCustomNameTagTemplate = p.useCustomNameTagTemplate === true;
      customNameTagTemplate = typeof p.customNameTagTemplate === "string" ? p.customNameTagTemplate : "";
      syncTemplateControls();
      applyAccount(account && account.account ? account.account : account);
      showError(null);
      render();
    }, (err) => {
      showError("Could not load name-tag settings: " + String((err && err.message) || err));
    });

    enabledBox.addEventListener("change", () => persist({ enabled: enabledBox.checked }));
    gapBox.addEventListener("change", () => persist({ gapPx: Number(gapBox.value) }));
    anchorBox.addEventListener("change", () => persist({ anchor: anchorBox.value }));
    for (const r of document.querySelectorAll('input[name="cw-layout"]')) {
      r.addEventListener("change", () => persist({}));
    }
    if (playerAvatarBox) {
      playerAvatarBox.addEventListener("change", () => persist({ showPlayerAvatar: playerAvatarBox.checked }));
    }
    if (orgAvatarBox) {
      orgAvatarBox.addEventListener("change", () => persist({ showMainOrgAvatar: orgAvatarBox.checked }));
    }
    // SENTRY-HUD-Source#42: the slider updates the label and the live demo
    // in real time while it moves (input) and persists on release (change).
    if (avatarScaleBox) {
      avatarScaleBox.addEventListener("input", () => {
        avatarScalePct = normalizeScale(avatarScaleBox.value);
        if (avatarScaleValue) avatarScaleValue.textContent = scaleLabel(avatarScalePct);
        renderAvatarDemo();
      });
      avatarScaleBox.addEventListener("change", () => {
        avatarScalePct = normalizeScale(avatarScaleBox.value);
        if (avatarScaleValue) avatarScaleValue.textContent = scaleLabel(avatarScalePct);
        persist({ avatarScalePct: avatarScalePct });
      });
    }
    if (avatarScaleReset) {
      avatarScaleReset.addEventListener("click", () => {
        persist({ avatarScalePct: AVATAR_SCALE_DEFAULT });
      });
    }
    if (fieldLabelsBox) {
      fieldLabelsBox.addEventListener("change", () => persist({ showNameTagFieldLabels: fieldLabelsBox.checked }));
    }
    // Issue #49: the custom template controls. The checkbox saves
    // immediately; the textarea previews live and saves on change/blur
    // (debounced so one pause in typing is one save).
    if (templateBox) {
      templateBox.addEventListener("change", () => { persist({}); });
    }
    if (templateText) {
      templateText.addEventListener("input", () => {
        customNameTagTemplate = String(templateText.value);
        renderTemplatePreview();
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(() => { persistTimer = null; persist({}); }, 400);
      });
      templateText.addEventListener("change", () => {
        if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
        persist({});
      });
    }
    // SENTRY-HUD-Source#68: the reference search filters the list live.
    if (templateRefSearch) {
      templateRefSearch.addEventListener("input", () => { buildTemplateFieldRef(); });
    }
    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        api.reset().then((payload) => {
          if (!payload || typeof payload !== "object") throw new Error("bad payload");
          fields = Array.isArray(payload.fields) ? payload.fields.slice() : [];
          enabledBox.checked = payload.enabled !== false;
          gapBox.value = String(Number.isFinite(Number(payload.gapPx)) ? Number(payload.gapPx) : 4);
          if (typeof payload.anchor === "string") anchorBox.value = payload.anchor;
          const radio = document.querySelector('input[name="cw-layout"][value="stacked"]');
          if (radio) radio.checked = true;
          showPlayerAvatar = payload.showPlayerAvatar === true;
          showMainOrgAvatar = payload.showMainOrgAvatar === true;
          showNameTagFieldLabels = payload.showNameTagFieldLabels === true;
          if (playerAvatarBox) playerAvatarBox.checked = showPlayerAvatar;
          if (orgAvatarBox) orgAvatarBox.checked = showMainOrgAvatar;
          // SENTRY-HUD-Source#42: full reset restores the 100% scale too.
          avatarScalePct = Number.isFinite(Number(payload.avatarScalePct)) ? normalizeScale(payload.avatarScalePct) : AVATAR_SCALE_DEFAULT;
          if (avatarScaleBox) avatarScaleBox.value = String(avatarScalePct);
          if (avatarScaleValue) avatarScaleValue.textContent = scaleLabel(avatarScalePct);
          if (fieldLabelsBox) fieldLabelsBox.checked = showNameTagFieldLabels;
          // Issue #49: reset restores the template off and empty.
          useCustomNameTagTemplate = payload.useCustomNameTagTemplate === true;
          customNameTagTemplate = typeof payload.customNameTagTemplate === "string" ? payload.customNameTagTemplate : "";
          syncTemplateControls();
          showError(null);
          render();
        }, (err) => {
          showError("Could not reset the settings: " + String((err && err.message) || err));
        });
      });
    }
    if (accountApi && typeof accountApi.onAccount === "function") {
      accountApi.onAccount(applyAccount);
    }
  }

  init();
})();
