// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #28 (part 3): grouped rendering and the
 * needs-sign-in note in the OVERLAY list widgets.
 *
 * Synthetic fixtures only (no real player handles, no network, no Electron).
 *
 * - main.js seam: contactListsPayload() carries groupBy, groups (via
 *   contactLists.groupRows) and needsSignIn (boolean only, never a
 *   credential) per list, for signed-out private-intel lists too.
 * - overlay.js: buildListContent renders group headers (group value +
 *   count, "No value" last) when groupBy/groups are present, keeps the
 *   ungrouped rendering unchanged when groupBy is empty, shows the short
 *   "needs sign-in" note on needsSignIn lists, and keeps the pre-#28
 *   empty/repUnavailable rules.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const cl = require(path.join(root, "src", "main", "contact-lists.js"));

// --- 1. main.js seam: contactListsPayload carries the group fields -------
{
  const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

  // The whole HUD-8 block (rebuildContactRows .. contactListsPayload) is
  // sliced with the SAME seams the test_hud8 sandbox uses, plus the new
  // signedInForLists seed. The block ends right before the push function
  // that reads authAccountPayload, so the sandbox never needs the auth
  // module - it only needs the typeof guard to see false.
  const start = mainSrc.indexOf("// --- HUD-8: filtered contact lists (ticket 1419) ---");
  const end = mainSrc.indexOf("function pushContactListsToOverlay()");
  assert.ok(start > 0 && end > start, "HUD-8 block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const sandbox = {
    settingsStore: { loadContacts: () => [] },
    listsBook: cl.normalizeContactLists({
      lists: [
        {
          id: "grouped", name: "Grouped", show: true, groupBy: "mainOrg.name",
          filters: cl.group("any", cl.rule("rep", "gte", "1")),
        },
        {
          id: "private", name: "Private", show: true,
          filters: cl.group("any", cl.rule("player.privateTags", "has", "marked")),
        },
      ],
      selected: "",
    }),
    contactRows: [],
    contactRowsState: "idle",
    LIST_PUSH_CAP: 24,
    citizenLookupClient: () => ({ lookup: async () => ({ state: "error" }) }),
    reputationReportsClient: () => ({ publicView: async () => ({ state: "unavailable" }) }),
    contactLists: cl,
    observedBook: {
      allRows: () => ([
        {
          id: "obs:a", handle: "SynthPilotA", org: "sid-wks", rep: 80, conduct: [], playstyle: [],
          repAvailable: false, lastSeenAt: Date.now(),
          fields: { "mainOrg.sid": "sid-wks", "mainOrg.name": "Wing Watch", "player.privateTags": ["marked"] },
        },
        {
          id: "obs:b", handle: "SynthPilotB", org: "sid-ind", rep: 60, conduct: [], playstyle: [],
          repAvailable: false, lastSeenAt: Date.now(),
          fields: { "mainOrg.sid": "sid-ind", "mainOrg.name": "Independents", "player.privateTags": [] },
        },
      ]),
    },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.rebuildContactRows = rebuildContactRows; this.contactListsPayload = contactListsPayload;", sandbox);

  const payload = sandbox.contactListsPayload();
  const grouped = payload.lists.find((l) => l.id === "grouped");
  const priv = payload.lists.find((l) => l.id === "private");
  assert.ok(grouped && priv, "both lists must be in the payload");

  // groupBy travels on the list entry.
  assert.strictEqual(grouped.groupBy, "mainOrg.name");
  assert.strictEqual(priv.groupBy, "");

  // groups: grouped via contactLists.groupRows over the matched rows.
  assert.ok(Array.isArray(grouped.groups), "a grouped list must carry groups");
  const labels = grouped.groups.map((g) => g.label);
  assert.deepStrictEqual(labels, ["Independents", "Wing Watch"], "groups carry the group values");
  assert.deepStrictEqual(grouped.groups.map((g) => g.count), [1, 1], "groups carry the count");

  // needsSignIn: boolean only. The private list uses an auth field.
  assert.strictEqual(typeof priv.needsSignIn, "boolean");
  assert.strictEqual(typeof grouped.needsSignIn, "boolean");
  // The signed-out sandbox must flag the private-intel list and never a
  // public one.
  assert.strictEqual(priv.needsSignIn, true, "a private-intel list signed out flags needsSignIn");
  assert.strictEqual(grouped.needsSignIn, false, "a public grouping never flags needsSignIn");

  // The payload never carries credentials: no account/handle/token keys on
  // any list entry.
  for (const l of payload.lists) {
    for (const forbidden of ["credential", "token", "apiKey", "account", "handle"]) {
      assert.ok(!(forbidden in l), "the payload entry must not carry " + forbidden);
    }
  }

  // Ungrouped list: groups stay null, groupBy stays "".
  assert.strictEqual(priv.groups, null);

  console.log("main.js: contactListsPayload group fields + needsSignIn: ok");
}

// --- 2. overlay.js: grouped + signed-in-note rendering -------------------
{
  const overlaySrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.js"), "utf8");
  const cssSrc = fs.readFileSync(path.join(root, "src", "renderer", "overlay.css"), "utf8");

  function makeEl(id) {
    return {
      id,
      children: [],
      hidden: true,
      dataset: {},
      attrs: {},
      className: "",
      _text: "",
      setAttribute(k, v) { this.attrs[k] = String(v); },
      get textContent() { return this._text; },
      set textContent(v) { this._text = String(v); this.children.length = 0; },
      appendChild(c) { this.children.push(c); return c; },
    };
  }

  const panel = makeEl("hud-lists");
  const stage = makeEl("hud-stage");
  let listsHandler = null;
  const sandbox = {
    window: {
      SentryOverlayUi: { create: () => ({ render: () => 0 }) },
      sentryHud: {
        onTags: () => {},
        onContactLists: (cb) => { listsHandler = cb; },
      },
      innerWidth: 1920,
      innerHeight: 1080,
      addEventListener: () => {},
    },
    document: {
      body: { setAttribute: () => {} },
      getElementById: (id) => (id === "hud-lists" ? panel : id === "hud-stage" ? stage : null),
      createElement: (tag) => makeEl(tag),
    },
    console,
  };
  sandbox.SentryHudAuth = require(path.join(root, "src", "renderer", "auth-state.js"));
  vm.createContext(sandbox);
  vm.runInContext(overlaySrc, sandbox);

  // A grouped list (per-list layout): one header + one row list per group.
  listsHandler({
    state: "ready",
    repAvailable: false,
    lists: [
      {
        id: "grouped", name: "Grouped", selected: true, repUnavailable: false,
        fields: ["mainOrg", "rep"], groupBy: "mainOrg.name",
        groups: [
          { key: "wing-watch", label: "Wing Watch", count: 1, noValue: false, rows: [{ id: "p:a", name: "SynthPilotA", org: "WKS", rep: 80 }] },
          { key: "", label: "No value", count: 1, noValue: true, rows: [{ id: "p:b", name: "SynthPilotB", org: "", rep: null }] },
        ],
        rows: [],
        total: 2,
        needsSignIn: false,
      },
    ],
    message: "",
  });

  const card = panel.children[0];
  assert.strictEqual(card.className, "overlay-lists-card");
  // Walk the card: name, then per group a header + a rows list, then count.
  const groupHeads = card.children.filter((c) => c.className === "overlay-lists-group-head");
  assert.strictEqual(groupHeads.length, 2, "each group renders one header");
  assert.strictEqual(groupHeads[0].children[0].className, "overlay-lists-group-chev");
  assert.strictEqual(groupHeads[0].children[1].className, "overlay-lists-group-title");
  assert.strictEqual(groupHeads[0].children[1].textContent, "Wing Watch");
  assert.strictEqual(groupHeads[0].children[2].className, "overlay-lists-group-count");
  assert.strictEqual(groupHeads[0].children[2].textContent, "1");
  assert.strictEqual(groupHeads[1].children[1].textContent, "No value", "the No value group renders last");

  // Each group renders its own rows list under its header.
  const rowLists = card.children.filter((c) => c.className === "overlay-lists-rows");
  assert.strictEqual(rowLists.length, 2, "each group renders its own rows list");
  const rowNames = rowLists.map((ul) => ul.children.map((li) => li.children[0].textContent));
  assert.deepStrictEqual(rowNames, [["SynthPilotA"], ["SynthPilotB"]]);

  // The needs-sign-in note is absent when needsSignIn is false.
  const signinNotes = card.children.filter((c) => c.className.includes("overlay-lists-signin-note"));
  assert.strictEqual(signinNotes.length, 0, "no needs-sign-in note when signed in");

  // Every new class name must have a rule in overlay.css.
  const classRe = /className\s*=\s*"([^"]+)"/g;
  let m;
  while ((m = classRe.exec(overlaySrc)) !== null) {
    for (const cls of m[1].split(/\s+/)) {
      if (!cls.startsWith("overlay-lists")) continue;
      assert.ok(cssSrc.includes("." + cls), "class " + cls + " must have a rule in overlay.css");
    }
  }

  // A needsSignIn list shows the short note; a private-intel group renders.
  listsHandler({
    state: "ready",
    repAvailable: false,
    lists: [
      {
        id: "private", name: "Private", selected: true, repUnavailable: false,
        fields: ["mainOrg"], groupBy: "", groups: null,
        rows: [{ id: "p:c", name: "SynthPilotC", org: "WKS", rep: null }],
        total: 1,
        needsSignIn: true,
      },
    ],
    message: "",
  });
  const card2 = panel.children[0];
  const notes2 = card2.children.filter((c) => c.className.includes("overlay-lists-signin-note"));
  assert.strictEqual(notes2.length, 1, "the needs-sign-in note must show once");
  assert.ok(notes2[0].textContent.length > 0 && notes2[0].textContent.length < 60, "the note stays short");
  // The ungrouped rows still render (unchanged fallback).
  const rowList2 = card2.children.find((c) => c.className === "overlay-lists-rows");
  assert.ok(rowList2, "the ungrouped list still renders a rows list");
  assert.strictEqual(rowList2.children[0].children[0].textContent, "SynthPilotC");

  // The combined layout renders the same grouped content inside sections.
  listsHandler({
    state: "ready",
    repAvailable: false,
    overlayLayout: "combined",
    lists: [
      {
        id: "grouped", name: "Grouped", selected: true, repUnavailable: false,
        fields: ["mainOrg"], groupBy: "mainOrg.name",
        groups: [
          { key: "wing-watch", label: "Wing Watch", count: 1, noValue: false, rows: [{ id: "p:a", name: "SynthPilotA", org: "WKS", rep: null }] },
        ],
        rows: [],
        total: 1,
        needsSignIn: false,
      },
    ],
    message: "",
  });
  const combined = panel.children[0];
  assert.strictEqual(combined.className, "overlay-lists-combined");
  const sec = combined.children.find((c) => c.className === "overlay-lists-section");
  assert.ok(sec, "the combined layout renders one section per list");
  const gheads = sec.children.filter((c) => c.className === "overlay-lists-group-head");
  assert.strictEqual(gheads.length, 1, "the grouped section renders its group header");
  assert.strictEqual(gheads[0].children[1].textContent, "Wing Watch");
  assert.strictEqual(gheads[0].children[2].textContent, "1", "the combined group header keeps its count");

  console.log("overlay.js: grouped compact/combined rendering + needs-sign-in note: ok");
}

console.log("# done test_hud28_overlay_groups.js");