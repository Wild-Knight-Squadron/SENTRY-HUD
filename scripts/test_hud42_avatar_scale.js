// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#42: shrink player-tag avatars to 25% of current size
 * (42 px rendered default, down from the ~167 px intrinsic draw of a
 * standard 165x165 RSI avatar), add an avatarScalePct option (25-200,
 * default 100) with a live demo, and fix the dead-code avatar placement
 * that let avatars draw at intrinsic size on top of each other.
 *
 * Behavioral coverage (no source-text pins for the placement fix):
 *  1. layoutTag default avatar size is 42 px and the name strip widens by
 *     2*(42+4); cfg.avatarPx overrides it (garbage falls back to 42).
 *  2. create().render() with a stub DOM: the avatar block in placeTagNode
 *     ACTUALLY RUNS (it was dead code after `return true`): avatars are
 *     sized 42x42 at 100%, placed left of the name in slot order, and the
 *     name is pushed right by the avatar strip.
 *  3. .sou-avatar is border-box so the drawn box (1 px border included) is
 *     exactly avatarPx.
 *  4. contacts-settings: avatarScalePct default 100, clamped 25-200 on
 *     every read, garbage falls back to 100, persistence + reset.
 *  5. avatarScaleToPx: round(42 * pct / 100) at the pinned scales.
 *  6. Wiring: main.js payload + set handlers, overlay.js render config,
 *     settings.html controls + demo module load, picker live demo.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const ui = require(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.js"));
const cs = require(path.join(root, "src", "main", "contacts-settings.js"));

const AV = "data:image/png;base64,AAAA";
const HOST = { width: 1920, height: 1080 };

// --- 1. layoutTag: 42 px default, cfg.avatarPx override -------------------
{
  const t = ui.normalizeTag({
    id: "synthpilotalp",
    display: "SYNTHPILOTALP",
    x: 0.5,
    y: 0.5,
    lines: [{ text: "SYNTHORG", tone: "neutral" }],
    playerAvatar: AV,
    orgAvatar: AV,
  });
  const plain = ui.layoutTag(ui.normalizeTag({ id: "p", display: "SYNTHPILOTALP", x: 0.5, y: 0.5, lines: [] }), HOST, {});
  const both = ui.layoutTag(t, HOST, {});
  assert.strictEqual(both.avatarPx, 42, "default avatar size is 42 px rendered");
  assert.strictEqual(both.avatarGap, 4, "gap stays 4 px");
  assert.strictEqual(both.nameWidth, plain.nameWidth + 2 * (42 + 4), "name box widens by the 42 px avatar strip");

  const half = ui.layoutTag(t, HOST, { avatarPx: 21 });
  assert.strictEqual(half.avatarPx, 21, "cfg.avatarPx = 21 (50% scale) is honored");
  assert.strictEqual(half.nameWidth, plain.nameWidth + 2 * (21 + 4), "strip follows the configured size");

  for (const junk of [undefined, null, "junk", 0, -5, NaN]) {
    const r = ui.layoutTag(t, HOST, { avatarPx: junk });
    assert.strictEqual(r.avatarPx, 42, "garbage avatarPx " + JSON.stringify(junk) + " falls back to 42");
  }
  console.log("confirm: hud42 layoutTag avatar size 42 default + config override: ok");
}

// --- Stub DOM sufficient for create().render() + placeTagNode --------------
function makeDoc() {
  function makeEl(tagName) {
    const el = {
      tagName: String(tagName).toUpperCase(),
      className: "",
      attrs: {},
      style: {},
      children: [],
      parentNode: null,
      appendChild(c) { c.parentNode = el; el.children.push(c); return c; },
      setAttribute(n, v) {
        el.attrs[n] = String(v);
        if (n === "class") el.className = String(v);
      },
      getAttribute(n) { return el.attrs[n] !== undefined ? el.attrs[n] : null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (matches(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      get innerHTML() {
        return el.children.map(serialize).join("");
      },
      set innerHTML(html) {
        el.children = [];
        parseHtml(String(html), el);
      },
    };
    return el;
  }

  function classesOf(sel) {
    const out = [];
    const re = /\.([A-Za-z0-9_-]+)/g;
    let m;
    while ((m = re.exec(sel))) out.push(m[1]);
    return out;
  }
  function attrsOf(sel) {
    const out = [];
    const re = /\[([A-Za-z-]+)="([^"]*)"\]/g;
    let m;
    while ((m = re.exec(sel))) out.push({ name: m[1], value: m[2] });
    return out;
  }
  function matches(node, sel) {
    if (!node || !sel) return false;
    const cls = classesOf(sel);
    const nodeCls = String(node.className || "").split(/\s+/);
    if (cls.length && !cls.every((c) => nodeCls.indexOf(c) !== -1)) return false;
    if (!cls.length && !attrsOf(sel).length) return false;
    return attrsOf(sel).every((a) => node.getAttribute(a.name) === a.value);
  }
  function serialize(node) {
    const attrs = Object.keys(node.attrs || {})
      .map((k) => ` ${k}="${node.attrs[k]}"`)
      .join("");
    const inner = (node.children || []).map(serialize).join("");
    return `<${node.tagName.toLowerCase()}${attrs}>${inner}</${node.tagName.toLowerCase()}>`;
  }
  function parseHtml(html, parent) {
    const re = /<\s*(\/?)([A-Za-z0-9]+)((?:\s+[A-Za-z-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g;
    let m;
    const stack = [parent];
    while ((m = re.exec(html))) {
      if (m[5] !== undefined) continue; // text node: not needed for placement
      if (m[1] === "/") { if (stack.length > 1) stack.pop(); continue; }
      const el = makeEl(m[2]);
      const attrs = m[3] || "";
      const are = /\s+([A-Za-z-]+)="([^"]*)"/g;
      let am;
      while ((am = are.exec(attrs))) el.setAttribute(am[1], am[2]);
      stack[stack.length - 1].appendChild(el);
      const name = m[2].toLowerCase();
      if (m[4] !== "/" && name !== "img" && name !== "br" && name !== "input") stack.push(el);
    }
  }

  return { createElement: (tag) => makeEl(tag) };
}

// Render one tag through the module's real render path (layoutTag ->
// tagHtml -> insert -> placeTagNode) and return the drawn elements.
function renderTag(tagInput, cfg) {
  const doc = makeDoc();
  const stage = doc.createElement("div");
  stage.ownerDocument = doc;
  const api = ui.create();
  const count = api.render(stage, { mode: "play", tags: [tagInput] }, HOST, cfg || {});
  const layer = stage.children[0];
  const tagEl = layer.querySelectorAll(".sou-tag")[0];
  return {
    count,
    tagEl,
    avatars: tagEl ? tagEl.querySelectorAll(".sou-avatar") : [],
    name: tagEl ? tagEl.querySelectorAll(".sou-name")[0] : null,
    info: tagEl ? tagEl.querySelectorAll(".sou-info")[0] : null,
  };
}

function demoTag(avatars) {
  const t = {
    id: "demo-synthpilot",
    display: "SYNTHPILOT",
    x: 0.5,
    y: 0.5,
    lines: [{ text: "SYNTHORG", tone: "neutral" }],
  };
  if (avatars) {
    t.playerAvatar = AV;
    if (avatars !== "player-only") t.orgAvatar = AV;
  }
  return t;
}

// --- 2. placeTagNode actually runs: sized avatars left of the name --------
{
  const r = renderTag(demoTag("both"), { enabled: true, layout: "stacked", anchor: "right", gapPx: 4 });
  assert.strictEqual(r.count, 1, "one tag drawn");
  assert.strictEqual(r.avatars.length, 2, "both avatar imgs present");
  assert.ok(r.name, "name plate present");

  const player = r.avatars[0];
  const org = r.avatars[1];
  assert.ok(String(player.getAttribute("class")).includes("sou-avatar-player"), "first slot is the player avatar");
  assert.ok(String(org.getAttribute("class")).includes("sou-avatar-org"), "second slot is the org avatar");

  // 100% scale: 42 x 42 rendered boxes (border-box, 1 px border included).
  assert.strictEqual(player.style.width, "42px", "player avatar width applied via CSSOM");
  assert.strictEqual(player.style.height, "42px", "player avatar height applied via CSSOM");
  assert.strictEqual(player.style.left, "0px", "player avatar in slot 0 (left of the name)");
  assert.strictEqual(player.style.top, "0px", "player avatar top-aligned with the name plate");
  assert.strictEqual(org.style.width, "42px", "org avatar width applied via CSSOM");
  assert.strictEqual(org.style.height, "42px", "org avatar height applied via CSSOM");
  assert.strictEqual(org.style.left, "46px", "org avatar in slot 1: 42 + 4 gap");

  // The name is pushed right by the full avatar strip (2 * (42 + 4)) so
  // the avatars no longer cover it.
  assert.strictEqual(r.name.style.left, "92px", "name offset by the avatar strip");
  console.log("confirm: hud42 placeTagNode sizes avatars 42px and offsets the name: ok");
}

// --- 2b. scale override flows through the render config -------------------
{
  const r = renderTag(demoTag("both"), { enabled: true, layout: "stacked", anchor: "right", gapPx: 4, avatarPx: 21 });
  assert.strictEqual(r.avatars[0].style.width, "21px", "50% scale: 21 px boxes");
  assert.strictEqual(r.avatars[0].style.height, "21px", "50% scale: 21 px boxes");
  assert.strictEqual(r.avatars[1].style.left, "25px", "50% scale: slot 1 at 21 + 4");
  assert.strictEqual(r.name.style.left, "50px", "50% scale: name offset by the 21 px strip");

  const one = renderTag(demoTag("player-only"), { enabled: true, layout: "stacked", anchor: "right", gapPx: 4 });
  assert.strictEqual(one.avatars.length, 1, "player-only: one avatar");
  assert.strictEqual(one.avatars[0].style.left, "0px", "player-only avatar takes slot 0");
  assert.strictEqual(one.name.style.left, "46px", "player-only: name offset by one strip segment");

  const none = renderTag(demoTag(false), { enabled: true, layout: "stacked", anchor: "right", gapPx: 4 });
  assert.strictEqual(none.avatars.length, 0, "no avatars configured: no avatar imgs");
  assert.strictEqual(none.name.style.left, "0px", "no avatars: name stays at the tag origin");
  console.log("confirm: hud42 avatar scale + slot order + name offset: ok");
}

// --- 3. CSS: border-box keeps the drawn box exactly avatarPx --------------
{
  const css = fs.readFileSync(path.join(root, "packages", "sentry-overlay-ui", "sentry-overlay-ui.css"), "utf8");
  const rule = css.match(/\.sou-avatar\s*\{[^}]*\}/);
  assert.ok(rule, ".sou-avatar rule present");
  assert.ok(/box-sizing:\s*border-box/.test(rule[0]), ".sou-avatar is border-box so the 1 px border is inside the 42 px");
  assert.ok(/border:\s*1px/.test(rule[0]), "the 1 px border is what box-sizing accounts for");
  console.log("confirm: hud42 .sou-avatar border-box: ok");
}

// --- 4. contacts-settings: avatarScalePct normalization -------------------
{
  assert.strictEqual(cs.normalizeContactsWidgets(null).avatarScalePct, 100, "default 100");
  assert.strictEqual(cs.normalizeContactsWidgets({}).avatarScalePct, 100, "missing -> 100");
  for (const garbage of ["abc", null, undefined, -1, 0, NaN, {}, []]) {
    const v = cs.normalizeContactsWidgets({ avatarScalePct: garbage }).avatarScalePct;
    assert.ok(v === 25 || v === 100, "garbage " + JSON.stringify(garbage) + " is in-range or default (got " + v + ")");
  }
  assert.strictEqual(cs.normalizeContactsWidgets({ avatarScalePct: "abc" }).avatarScalePct, 100, "non-numeric -> 100");
  assert.strictEqual(cs.normalizeContactsWidgets({ avatarScalePct: 24 }).avatarScalePct, 25, "below range clamps to 25");
  assert.strictEqual(cs.normalizeContactsWidgets({ avatarScalePct: 201 }).avatarScalePct, 200, "above range clamps to 200");
  assert.strictEqual(cs.normalizeContactsWidgets({ avatarScalePct: 150.6 }).avatarScalePct, 150, "fractional truncated to integer");
  assert.strictEqual(cs.normalizeContactsWidgets({ avatarScalePct: 50 }).avatarScalePct, 50, "in-range value kept");
  for (const v of [25, 100, 200]) {
    assert.strictEqual(cs.normalizeContactsWidgets({ avatarScalePct: v }).avatarScalePct, v, "boundary " + v + " kept");
  }
  // Persistence shape: the stored block round-trips through fromSettings.
  assert.strictEqual(cs.fromSettings({ contactsWidgets: { avatarScalePct: 50 } }).avatarScalePct, 50, "persisted 50 survives the read");
  assert.strictEqual(cs.fromSettings({ contactsWidgets: { avatarScalePct: 999 } }).avatarScalePct, 200, "persisted 999 clamps to 200 on read");
  // Reset: normalizeContactsWidgets(null) is what reset uses.
  assert.strictEqual(cs.normalizeContactsWidgets(null).avatarScalePct, cs.DEFAULT_AVATAR_SCALE_PCT, "reset restores 100");
  assert.strictEqual(cs.AVATAR_SCALE_MIN, 25);
  assert.strictEqual(cs.AVATAR_SCALE_MAX, 200);
  console.log("confirm: hud42 avatarScalePct normalization + persistence + reset: ok");
}

// --- 5. avatarScaleToPx ----------------------------------------------------
{
  assert.strictEqual(cs.AVATAR_BASE_PX, 42, "base size is the 42 px overlay default");
  assert.strictEqual(cs.avatarScaleToPx(100), 42, "100% = 42 px");
  assert.strictEqual(cs.avatarScaleToPx(50), 21, "50% = 21 px");
  assert.strictEqual(cs.avatarScaleToPx(25), 11, "25% = 11 px");
  assert.strictEqual(cs.avatarScaleToPx(200), 84, "200% = 84 px");
  assert.strictEqual(cs.avatarScaleToPx("junk"), 42, "garbage -> 42 px");
  console.log("confirm: hud42 avatarScaleToPx mapping: ok");
}

// --- 6. Wiring across the app (source-level, behavior pinned above) -------
{
  const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

  const mainJs = read("src/main/main.js");
  assert.ok(/avatarScalePct:\s*widgetSettings\.avatarScalePct/.test(mainJs),
    "widgetSettingsPayload carries avatarScalePct to the overlay");
  assert.strictEqual((mainJs.match(/if \(p\.avatarScalePct !== undefined\) next\.avatarScalePct = p\.avatarScalePct;/g) || []).length, 2,
    "both contacts-widgets:set and widget-settings:set accept avatarScalePct");

  const overlayJs = read("src/renderer/overlay.js");
  assert.ok(/avatarScalePct:\s*normalizeAvatarScalePct\(s\.avatarScalePct\)/.test(overlayJs),
    "overlay.js reads avatarScalePct from the settings payload");
  assert.ok(/avatarPx:\s*avatarPxFor\(widgetCfg\.avatarScalePct\)/.test(overlayJs),
    "overlay.js passes avatarPx = f(avatarScalePct) into the render config");
  assert.ok(/Math\.round\(\(AVATAR_BASE_PX \* normalizeAvatarScalePct\(scalePct\)\) \/ 100\)/.test(overlayJs),
    "overlay.js uses round(42 * pct / 100)");

  const settingsHtml = read("src/renderer/settings.html");
  assert.ok(/id="cw-avatar-scale"[^>]*min="25"[^>]*max="200"/.test(settingsHtml), "slider bound 25-200");
  assert.ok(/id="cw-avatar-scale-reset"/.test(settingsHtml), "reset control present");
  assert.ok(/id="cw-avatar-demo-stage"/.test(settingsHtml), "demo stage present");
  // The package sits two levels up from src/renderer/ (the same path
  // overlay.html uses); ../packages would resolve to the nonexistent
  // src/packages/ and the demo would draw nothing.
  assert.ok(/<script src="\.\.\/\.\.\/packages\/sentry-overlay-ui\/sentry-overlay-ui\.js">/.test(settingsHtml),
    "settings loads the SAME overlay module for the demo (script-src 'self')");
  assert.ok(/<link rel="stylesheet" href="\.\.\/\.\.\/packages\/sentry-overlay-ui\/sentry-overlay-ui\.css">/.test(settingsHtml),
    "settings loads the SAME overlay stylesheet for the demo");

  const picker = read("src/renderer/contacts-widget-picker.js");
  assert.ok(/avatarScaleBox\.addEventListener\("input"/.test(picker), "slider input updates the demo in real time");
  assert.ok(/persist\(\{ avatarScalePct: avatarScalePct \}\)/.test(picker), "slider change persists the scale");
  assert.ok(/persist\(\{ avatarScalePct: AVATAR_SCALE_DEFAULT \}\)/.test(picker), "reset button returns the scale to 100");
  assert.ok(/window\.SentryOverlayUi/.test(picker), "demo uses the overlay module");
  assert.ok(/demoUi\.render\(demoStage/.test(picker), "demo renders through the module's render path");
  assert.ok(/SYNTHPILOT/.test(picker), "demo uses neutral sample data (no real player handles)");
  console.log("confirm: hud42 wiring main/overlay/settings/picker: ok");
}

console.log("# done test_hud42_avatar_scale.js");
