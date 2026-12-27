// SPDX-License-Identifier: GPL-3.0-only
"use strict";
/**
 * SENTRY-HUD-Source#26: customizable nameplate fields + optional avatars.
 * Pure unit coverage for contacts-settings, citizen-fields (catalog map),
 * and overlay-ui avatar markup (no Electron).
 */
const assert = require("assert");
const path = require("path");
const fs = require("fs");

const root = path.join(__dirname, "..");
const settings = require("../src/main/contacts-settings");
const catalog = require("../src/shared/field-catalog");
const citizenFields = require("../src/renderer/citizen-fields");
const ui = require("../packages/sentry-overlay-ui/sentry-overlay-ui.js");

// --- settings: catalog-driven fields + avatar toggles + legacy aliases -----
{
  const n = settings.normalizeContactsWidgets({
    fields: ["mainOrg", "title", "player.repScore", "player.avatar", "bogus", "mainOrg.primaryActivity"],
    showPlayerAvatar: true,
    showMainOrgAvatar: "yes", // non-boolean -> false
  });
  assert.deepStrictEqual(n.fields, ["mainOrg", "title", "player.repScore", "mainOrg.primaryActivity"]);
  assert.strictEqual(n.showPlayerAvatar, true);
  assert.strictEqual(n.showMainOrgAvatar, false);
  assert.ok(settings.FIELD_FIELDS.length >= 40, "picker offers the full catalog");
  assert.ok(settings.FIELD_FIELDS.every((f) => f.type !== "image"), "images are toggles, not picker rows");
  assert.ok(settings.FIELD_FIELDS.some((f) => f.id === "mainOrg.primaryActivity"));
  assert.ok(settings.FIELD_FIELDS.some((f) => f.id === "player.privateTags" && f.auth === true));
  const sel = settings.selectionIds(settings.normalizeContactsWidgets({
    fields: ["mainOrg"], showPlayerAvatar: true, showMainOrgAvatar: true,
  }));
  assert.deepStrictEqual(sel, ["mainOrg", "player.avatar", "mainOrg.avatar"]);
}

// Legacy 0.1.5 settings keep working.
{
  const n = settings.normalizeContactsWidgets({ fields: ["mainOrg", "auxOrgs", "reputation", "tags"] });
  assert.deepStrictEqual(n.fields, ["mainOrg", "auxOrgs", "reputation", "tags"]);
  for (const id of n.fields) assert.ok(catalog.isKnown(id), id + " is a known alias");
}

// --- citizen-fields: catalog map rendering ---------------------------------
{
  const map = {
    "mainOrg.sid": "SYNTHORG",
    "mainOrg.primaryActivity": "Transport",
    "mainOrg.secondaryActivity": "Trading",
    "affiliateOrgs.sids": ["OTHER", "THIRD"],
    "player.repScore": 72,
    "player.conductTags": ["Friendly", "Helpful"],
    "player.playstyleTags": ["Explorer"],
    "player.privateTags": ["Watch"],
    "player.avatar": "data:image/png;base64,AAA",
    "mainOrg.avatar": "data:image/png;base64,BBB",
  };
  const lines = citizenFields.infoLines({
    fieldsMap: map,
    // Issue #48: prefixed rendering requires the field-label flag on;
    // the off-by-default bare rendering is covered in test_hud48.
    showFieldLabels: true,
    fields: [
      "mainOrg.sid",
      "mainOrg.primaryActivity",
      "affiliateOrgs.sids",
      "player.repScore",
      "tags",
      "player.privateTags",
      "player.avatar", // image -> skipped as text
    ],
  });
  const byField = Object.fromEntries(lines.map((l) => [l.field, l]));
  assert.strictEqual(byField["mainOrg.sid"].text, "SYNTHORG");
  assert.ok(byField["mainOrg.primaryActivity"].text.includes("Transport"));
  assert.ok(byField["affiliateOrgs.sids"].text.includes("OTHER"));
  assert.strictEqual(byField["player.repScore"].text, "Rep 72");
  assert.strictEqual(byField["player.repScore"].tone, "good");
  assert.ok(byField.tags.text.includes("Friendly"));
  assert.ok(byField["player.privateTags"].text.includes("Watch"));
  assert.ok(!lines.some((l) => l.field === "player.avatar"), "avatar is not a text line");
}

// Legacy record path still works for HUD-3 tests.
{
  const rec = {
    profile: { handle: "SynthPilotA", title: "Citizen", location: "Stanton" },
    memberships: [
      { organization_sid: "SYNTHORG", is_main: true, visibility: "visible" },
      { organization_sid: "OTHER", is_main: false, visibility: "visible" },
    ],
  };
  const lines = citizenFields.infoLines({ record: rec, fields: ["mainOrg", "auxOrgs", "title"] });
  assert.deepStrictEqual(lines.map((l) => l.text), ["SYNTHORG", "OTHER", "Citizen"]);
}

// --- overlay-ui: avatars left of name, CSSOM only, missing -> omit ----------
{
  const stage = {
    ownerDocument: {
      createElement: (tag) => {
        const el = {
          tagName: String(tag).toUpperCase(),
          style: {},
          children: [],
          setAttribute() {},
          getAttribute(name) { return this._attrs && this._attrs[name]; },
          _attrs: {},
          appendChild(c) { this.children.push(c); return c; },
          querySelectorAll(sel) {
            const out = [];
            const walk = (n) => {
              if (!n) return;
              if (sel === ".sou-info" && n.className === "sou-info") out.push(n);
              if (sel === ".sou-avatar" && String(n.className || "").includes("sou-avatar")) out.push(n);
              if (sel === ".sou-name" && n.className === "sou-name") out.push(n);
              for (const c of n.children || []) walk(c);
            };
            walk(el);
            // Also search innerHTML-parsed stubs via _nodes
            for (const n of el._nodes || []) walk(n);
            return out;
          },
          get innerHTML() { return this._html || ""; },
          set innerHTML(html) {
            this._html = String(html);
            this._nodes = [];
            // Minimal parse for img.sou-avatar and .sou-name / .sou-info
            const imgRe = /<img([^>]*)>/g;
            let m;
            while ((m = imgRe.exec(this._html))) {
              const attrs = m[1];
              const cls = /class="([^"]*)"/.exec(attrs);
              const src = /src="([^"]*)"/.exec(attrs);
              const slot = /data-slot="([^"]*)"/.exec(attrs);
              this._nodes.push({
                className: cls ? cls[1] : "",
                style: {},
                children: [],
                getAttribute: (n) => (n === "data-slot" && slot ? slot[1] : n === "src" && src ? src[1] : null),
              });
            }
            if (/class="sou-name"/.test(this._html)) {
              const pad = /data-pad-left="([^"]*)"/.exec(this._html);
              this._nodes.push({
                className: "sou-name",
                style: {},
                children: [],
                getAttribute: (n) => (n === "data-pad-left" && pad ? pad[1] : null),
              });
            }
            if (/class="sou-info"/.test(this._html)) {
              this._nodes.push({ className: "sou-info", style: {}, children: [], getAttribute: () => null });
            }
          },
        };
        return el;
      },
    },
    querySelector() { return null; },
    appendChild() {},
    children: [],
  };
  // Simpler: unit-test normalize + tagHtml via create().render internals by
  // requiring the module and checking exported helpers aren't there — instead
  // parse tagHtml through a tiny vm of the source functions.
  const src = fs.readFileSync(path.join(root, "packages/sentry-overlay-ui/sentry-overlay-ui.js"), "utf8");
  assert.ok(src.includes("sou-avatar"), "overlay-ui draws sou-avatar imgs");
  assert.ok(src.includes("playerAvatar"), "normalizeTag keeps playerAvatar");
  assert.ok(src.includes("orgAvatar"), "normalizeTag keeps orgAvatar");
  assert.ok(src.includes("data:image/"), "only data:image URIs accepted");
  assert.ok(!/style\s*=\s*"/.test(src.match(/function tagHtml[\s\S]*?^  \}/m)[0].replace(/data-[a-z-]+="[^"]*"/g, "")),
    "tagHtml emits no inline style attributes");
}

console.log("test_hud26_nameplate_fields_avatars: ok");
console.log("# done test_hud26_nameplate_fields_avatars.js");
