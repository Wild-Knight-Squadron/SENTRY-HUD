// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#68: the Advanced: custom template field-name lookup.
 *
 * Regression coverage:
 *  1. main.js widget-field-catalog handler: the payload's catalog/aliases
 *     are derived from src/shared/field-catalog.js (vm slice of the real
 *     handler), so the reference can never drift from the catalog.
 *  2. contacts-widget-picker.js (real IIFE run in a vm with DOM stubs):
 *     the reference lists every non-image catalog key as its exact %key%
 *     token with its catalog label, grouped in catalog order with the
 *     group labels; the 13 legacy aliases appear under "Legacy names";
 *     image keys are present but marked not usable in templates;
 *     private intel fields are marked "needs sign-in" while signed out.
 *  3. Adding a catalog entry makes it appear in the reference with no
 *     other edit (the list is built from the payload, not hard-coded).
 *  4. The search filter narrows the list by token or label,
 *     case-insensitive.
 *  5. Click-to-insert: clicking a row puts the exact token at the cursor
 *     in #cw-template-text, keeps focus in the textarea, refreshes the
 *     preview and saves like typed input (debounced); image rows never
 *     insert.
 *  6. Every listed token resolves through the real template token table
 *     (citizen-fields renderNameTagTemplate substitutes it; image tokens
 *     are NOT substituted).
 *  7. Source gates: the markup exists in settings.html, the picker never
 *     assigns innerHTML, the settings CSP is unchanged, and the
 *     .cw-template-ref styles exist in settings.css.
 *
 * Synthetic fixtures only. Star Citizen telemetry stays local.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const fieldCatalog = require(path.join(root, "src", "shared", "field-catalog.js"));
const contactsSettings = require(path.join(root, "src", "main", "contacts-settings.js"));
const cf = require(path.join(root, "src", "renderer", "citizen-fields.js"));

const tick = () => new Promise((resolve) => setImmediate(resolve));

// --- DOM stubs -----------------------------------------------------------
function makeEl(tag) {
  const el = {
    tagName: tag,
    children: [],
    className: "",
    _classes: new Set(),
    _text: "",
    value: "",
    checked: false,
    hidden: false,
    title: "",
    selectionStart: 0,
    selectionEnd: 0,
    focused: false,
    listeners: {},
  };
  el.classList = {
    add: (c) => el._classes.add(c),
    remove: (c) => el._classes.delete(c),
    contains: (c) => el._classes.has(c),
    toggle: (c, on) => {
      if (on === undefined) {
        if (el._classes.has(c)) el._classes.delete(c); else el._classes.add(c);
      } else if (on) el._classes.add(c); else el._classes.delete(c);
    },
  };
  el.appendChild = (child) => { el.children.push(child); return child; };
  el.addEventListener = (type, fn) => {
    (el.listeners[type] = el.listeners[type] || []).push(fn);
  };
  el.fire = (type, arg) => { for (const fn of el.listeners[type] || []) fn(arg); };
  el.setAttribute = () => {};
  el.getAttribute = () => null;
  el.focus = () => { el.focused = true; };
  el.setSelectionRange = (a, b) => { el.selectionStart = a; el.selectionEnd = b; };
  el.querySelector = () => null;
  Object.defineProperty(el, "textContent", {
    get() { return el._text; },
    set(v) { el._text = String(v); el.children = []; },
  });
  return el;
}

function hasClass(el, c) {
  return el._classes.has(c) || String(el.className || "").split(/\s+/).includes(c);
}

function makeDocument() {
  const byId = new Map();
  return {
    getElementById: (id) => {
      if (!byId.has(id)) byId.set(id, makeEl("div"));
      return byId.get(id);
    },
    createElement: (tag) => makeEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

// The widget payload the picker loads next to the catalog (synthetic).
function widgetPayload() {
  return {
    enabled: true,
    fields: [],
    gapPx: 4,
    anchor: "right",
    layout: "stacked",
    showPlayerAvatar: false,
    showMainOrgAvatar: false,
    avatarScalePct: 100,
    showNameTagFieldLabels: false,
    useCustomNameTagTemplate: false,
    customNameTagTemplate: "",
  };
}

// The catalog payload exactly as the main-process widget-field-catalog
// handler builds it from the shared catalog (keys/aliases included).
function catalogPayload(extraEntries) {
  const entries = fieldCatalog.allEntries().concat(extraEntries || []);
  return {
    fields: contactsSettings.FIELD_FIELDS.map((f) => ({
      id: f.id, label: f.label, group: f.group, type: f.type, auth: Boolean(f.auth), legacy: Boolean(f.legacy),
    })),
    anchors: contactsSettings.ANCHORS.slice(),
    groupLabels: { ...contactsSettings.GROUP_LABELS },
    catalog: entries.map((e) => ({
      key: e.key, label: e.label, group: e.group, type: e.type, source: e.source, auth: Boolean(e.auth),
    })),
    aliases: Object.fromEntries(
      Object.entries(fieldCatalog.ALIASES).map(([id, keys]) => [id, Array.isArray(keys) ? keys.slice() : [keys]]),
    ),
  };
}

// Run the real picker IIFE in a vm with stubs; returns the element stubs
// the test drives.
function runPicker(extraEntries) {
  const doc = makeDocument();
  const saves = [];
  const api = {
    getFieldCatalog: () => Promise.resolve(catalogPayload(extraEntries)),
    get: () => Promise.resolve(widgetPayload()),
    set: (body) => {
      saves.push(body);
      return Promise.resolve(Object.assign({}, widgetPayload(), body));
    },
    reset: () => Promise.resolve(widgetPayload()),
  };
  const sandbox = {
    document: doc,
    window: { sentryHudSettings: api, sentryHudAccount: null },
    setTimeout,
    clearTimeout,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(read("src/renderer/contacts-widget-picker.js"), sandbox, { filename: "contacts-widget-picker.js" });
  return {
    doc,
    saves,
    refList: doc.getElementById("cw-template-ref-list"),
    refSearch: doc.getElementById("cw-template-ref-search"),
    templateText: doc.getElementById("cw-template-text"),
    templateBox: doc.getElementById("cw-template-enabled"),
    templatePreview: doc.getElementById("cw-template-preview"),
  };
}

function refRows(listEl) {
  const groups = [];
  const rows = [];
  for (const child of listEl.children) {
    if (hasClass(child, "cw-template-ref-group")) groups.push(child._text);
    else if (hasClass(child, "cw-template-ref-row")) rows.push(child);
  }
  return { groups, rows };
}

function rowToken(li) {
  for (const c of li.children) {
    if (hasClass(c, "cw-template-ref-token")) return c._text;
  }
  return null;
}

function rowText(li) {
  let out = "";
  for (const c of li.children) out += (c._text || "") + " ";
  return out;
}

(async () => {
  // --- 1. The main-process payload is derived from the shared catalog ----
  {
    const mainSrc = read("src/main/main.js");
    const start = mainSrc.indexOf('ipcMain.handle("widget-field-catalog"');
    assert.ok(start > 0, "widget-field-catalog handler found in main.js");
    const endMarker = mainSrc.indexOf("\n}));", start);
    assert.ok(endMarker > start, "handler block end found");
    const block = mainSrc.slice(start, endMarker + 5);
    const handlers = new Map();
    const sandbox = {
      ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
      contactsSettings,
      fieldCatalog,
      console,
    };
    vm.createContext(sandbox);
    vm.runInContext(block, sandbox);
    const payload = await handlers.get("widget-field-catalog")();
    const keys = payload.catalog.map((e) => e.key);
    assert.deepStrictEqual(keys, fieldCatalog.allEntries().map((e) => e.key),
      "payload catalog is exactly the shared catalog");
    assert.deepStrictEqual(Object.keys(payload.aliases), Object.keys(fieldCatalog.ALIASES),
      "payload aliases are exactly the shared aliases");
    // Cross-realm object: compare field by field (vm-created literals
    // fail deepStrictEqual against host literals).
    assert.deepStrictEqual(Object.keys(payload.groupLabels), Object.keys(contactsSettings.GROUP_LABELS),
      "payload group labels come from contactsSettings.GROUP_LABELS");
    for (const [k, v] of Object.entries(contactsSettings.GROUP_LABELS)) {
      assert.strictEqual(payload.groupLabels[k], v, "group label " + k);
    }
    console.log("main.js widget-field-catalog payload derives from field-catalog.js: ok");
  }

  // --- 2. The reference lists every usable key + aliases + marks --------
  const run = await runPicker();
  await tick(); await tick(); await tick();
  {
    const { groups, rows } = refRows(run.refList);
    assert.deepStrictEqual(groups, [
      "Player", "Player reputation", "Private intel", "Main org", "Affiliate orgs", "Any org", "Legacy names",
    ], "groups in catalog order with Legacy names last");

    const entries = fieldCatalog.allEntries();
    const textKeys = entries.filter((e) => e.type !== "image");
    const imageKeys = entries.filter((e) => e.type === "image");
    // Combined 0.1.9: adds First seen, Last seen (#69) and Stance (#70).
    assert.strictEqual(textKeys.length, 57, "57 text-capable keys today");
    for (const k of ["player.firstSeen", "player.lastSeen", "player.stance"]) {
      assert.ok(textKeys.some((e) => e.key === k), "combined catalog includes " + k);
    }
    assert.strictEqual(imageKeys.length, 3, "3 image keys today");

    const tokens = rows.map(rowToken).filter(Boolean);
    for (const e of textKeys) {
      assert.ok(tokens.includes("%" + e.key + "%"), "token for " + e.key);
    }
    // Labels match the catalog.
    for (const e of textKeys) {
      const row = rows.find((r) => rowToken(r) === "%" + e.key + "%");
      assert.ok(rowText(row).includes(e.label), "row for " + e.key + " carries the catalog label");
    }
    // Image keys: listed but marked not usable in templates.
    for (const e of imageKeys) {
      const row = rows.find((r) => rowText(r).includes(e.label));
      assert.ok(row, "image key row present: " + e.key);
      assert.ok(hasClass(row, "cw-template-ref-image"), "image row marked: " + e.key);
      assert.ok(rowText(row).includes("not available in templates"), "image row explains why: " + e.key);
    }
    // Private intel fields marked "needs sign-in" while signed out.
    const authKeys = entries.filter((e) => e.auth === true && e.type !== "image");
    assert.ok(authKeys.length >= 5, "several private intel entries exist");
    for (const e of authKeys) {
      const row = rows.find((r) => rowToken(r) === "%" + e.key + "%");
      assert.ok(row, "auth row present: " + e.key);
      assert.ok(rowText(row).includes("needs sign-in"), "auth row marked: " + e.key);
    }
    // Legacy aliases: all 13 under the Legacy names group, exact tokens.
    const aliasIds = Object.keys(fieldCatalog.ALIASES);
    assert.strictEqual(aliasIds.length, 14, "14 legacy aliases today (including the #71 stance alias)");
    for (const id of aliasIds) {
      assert.ok(tokens.includes("%" + id + "%"), "legacy token for " + id);
    }
    const tagsRow = rows.find((r) => rowToken(r) === "%tags%");
    assert.ok(tagsRow, "%tags% row present");
    assert.ok(hasClass(tagsRow, "cw-template-ref-legacy"), "%tags% marked legacy");
    assert.ok(rowText(tagsRow).includes("Public conduct tags"), "%tags% explains conduct");
    assert.ok(rowText(tagsRow).includes("Public playstyle tags"), "%tags% explains playstyle");
    console.log("picker reference: keys, labels, groups, aliases, image + auth marks: ok");
  }

  // --- 3. A new catalog entry appears with no other edit -----------------
  {
    const extra = { key: "player.syntheticExtra", label: "Synthetic extra", group: "player", type: "text", source: "test.synthetic", auth: false };
    const run2 = await runPicker([extra]);
    await tick(); await tick(); await tick();
    const { rows } = refRows(run2.refList);
    assert.ok(rows.some((r) => rowToken(r) === "%player.syntheticExtra%"),
      "a catalog entry added to the payload shows up in the reference");
    console.log("catalog-driven: a new entry appears without other edits: ok");
  }

  // --- 4. Search filter --------------------------------------------------
  {
    run.refSearch.value = "MAINORG.NAME";
    run.refSearch.fire("input");
    let { rows } = refRows(run.refList);
    assert.ok(rows.length >= 1, "filter keeps matches");
    for (const r of rows) {
      assert.ok((rowToken(r) + " " + rowText(r)).toLowerCase().includes("mainorg.name"),
        "filtered row matches the query: " + rowToken(r));
    }
    run.refSearch.value = "zzz-no-such-field";
    run.refSearch.fire("input");
    ({ rows } = refRows(run.refList));
    assert.strictEqual(rows.length, 0, "no matches for a junk query");
    run.refSearch.value = "";
    run.refSearch.fire("input");
    ({ rows } = refRows(run.refList));
    assert.ok(rows.length >= 67, "clearing the filter restores the full list");
    console.log("search filter: ok");
  }

  // --- 5. Click-to-insert -------------------------------------------------
  {
    // Turn the template on first so the preview path is live.
    run.templateBox.checked = true;
    run.templateBox.fire("change");
    await tick(); await tick();
    // Pre-existing text with the caret at the end of "Hello ".
    run.templateText.value = "Hello ";
    run.templateText.selectionStart = 6;
    run.templateText.selectionEnd = 6;
    const { rows } = refRows(run.refList);
    const row = rows.find((r) => rowToken(r) === "%mainOrg.name%");
    assert.ok(row, "%mainOrg.name% row present for insert");
    row.fire("click");
    assert.strictEqual(run.templateText.value, "Hello %mainOrg.name%",
      "click inserts the exact token at the cursor");
    assert.strictEqual(run.templateText.selectionStart, 6 + "%mainOrg.name%".length, "caret after the token");
    assert.strictEqual(run.templateText.focused, true, "focus stays in the textarea");
    // The preview refreshed like typing does.
    assert.ok(run.templatePreview.children.length >= 1, "preview refreshed after insert");
    // The debounced save carried the new template.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const saved = run.saves[run.saves.length - 1];
    assert.ok(saved, "the debounced save fired");
    assert.strictEqual(saved.customNameTagTemplate, "Hello %mainOrg.name%",
      "the saved template matches the textarea");
    // Image rows never insert.
    const imgRow = rows.find((r) => hasClass(r, "cw-template-ref-image"));
    assert.ok(imgRow, "an image row exists");
    run.templateText.value = "before ";
    run.templateText.selectionStart = 7;
    run.templateText.selectionEnd = 7;
    imgRow.fire("click");
    assert.strictEqual(run.templateText.value, "before ", "clicking an image row inserts nothing");
    console.log("click-to-insert at the cursor + preview + debounced save: ok");
  }

  // --- 6. Every listed token resolves through the real token table -------
  {
    const sampleFor = (type) => {
      if (type === "num") return 7;
      if (type === "bool") return true;
      if (type === "set") return ["SynthTagA", "SynthTagB"];
      return "SynthVal";
    };
    const entries = fieldCatalog.allEntries();
    for (const e of entries) {
      if (e.type === "image") continue;
      const map = {};
      map[e.key] = sampleFor(e.type);
      const lines = cf.renderNameTagTemplate("%" + e.key + "%", { fieldsMap: map });
      assert.strictEqual(lines.length, 1, "token resolves to one line: " + e.key);
      assert.notStrictEqual(lines[0].text, "%" + e.key + "%", "token is substituted, not kept as typed: " + e.key);
      assert.ok(lines[0].text.trim().length > 0, "token renders a value: " + e.key);
    }
    for (const [id, mapped] of Object.entries(fieldCatalog.ALIASES)) {
      const keys = Array.isArray(mapped) ? mapped : [mapped];
      const map = {};
      for (const k of keys) {
        const entry = fieldCatalog.entryForKey(k);
        map[k] = sampleFor(entry ? entry.type : "text");
      }
      const lines = cf.renderNameTagTemplate("%" + id + "%", { fieldsMap: map });
      assert.strictEqual(lines.length, 1, "legacy alias resolves to one line: " + id);
      assert.notStrictEqual(lines[0].text, "%" + id + "%", "legacy alias is substituted: " + id);
    }
    // Image tokens are NOT usable placeholders: the line renders blank
    // and is dropped (avatars come from the toggles).
    for (const e of entries.filter((x) => x.type === "image")) {
      const map = {};
      map[e.key] = "data:image/png;base64,AAAA";
      const lines = cf.renderNameTagTemplate("%" + e.key + "%", { fieldsMap: map });
      assert.strictEqual(lines.length, 0, "image token is not substituted: " + e.key);
    }
    console.log("every listed token resolves through the template token table: ok");
  }

  // --- 7. Source gates ----------------------------------------------------
  {
    const html = read("src/renderer/settings.html");
    assert.ok(html.includes('id="cw-template-ref"'), "settings.html has the reference details block");
    assert.ok(html.includes("Available field names"), "settings.html names the reference");
    assert.ok(html.includes('id="cw-template-ref-search"'), "settings.html has the search box");
    assert.ok(html.includes('id="cw-template-ref-list"'), "settings.html has the reference list");
    // The reference sits inside the template section, after the hint.
    const hintIdx = html.indexOf('id="cw-template-hint"');
    const refIdx = html.indexOf('id="cw-template-ref"');
    const previewIdx = html.indexOf('id="cw-template-preview"');
    assert.ok(hintIdx > 0 && refIdx > hintIdx && previewIdx > refIdx,
      "the reference sits between the hint and the preview");

    const picker = read("src/renderer/contacts-widget-picker.js");
    assert.ok(!/\.innerHTML\s*=/.test(picker), "picker never assigns innerHTML");
    assert.ok(picker.includes("buildTemplateFieldRef"), "picker builds the reference");
    assert.ok(picker.includes("insertTemplateToken"), "picker wires click-to-insert");
    // No hard-coded copy of the catalog keys in the reference code: the
    // only key literals allowed in the picker are the preview sample map.
    assert.ok(picker.includes("catalog.filter((e) => e.group === g && !e.legacy)"),
      "the reference groups come from the loaded catalog");

    assert.ok(html.includes("script-src 'self'"), "settings CSP kept");
    const css = read("src/renderer/settings.css");
    assert.ok(css.includes(".cw-template-ref"), "settings.css styles the reference");
    console.log("source gates: ok");
  }

  console.log("# done test_hud68_template_field_reference.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});