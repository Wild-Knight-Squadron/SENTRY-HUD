// SPDX-License-Identifier: GPL-3.0-only
/*
 * Regression test: the control-window contact-lists IPC handlers
 * (contact-lists:get / :book / :catalog / :set, plus :refresh / :payload)
 * must stay registered in src/main/main.js. The HUD #26 commit 427990e
 * accidentally dropped get/book/catalog/set while the settings preload
 * still invokes them, which broke the contact-lists editor.
 *
 * Synthetic fixtures only. The handler block is sliced out of main.js and
 * run in a vm with stubbed state, then each handler is invoked.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
const contactLists = require(path.join(root, "src", "main", "contact-lists.js"));
const fieldCatalog = require(path.join(root, "src", "shared", "field-catalog.js"));

const CHANNELS = [
  "contact-lists:get",
  "contact-lists:book",
  "contact-lists:catalog",
  "contact-lists:set",
  "contact-lists:refresh",
  "contact-lists:payload",
];

// Each channel is registered exactly once.
for (const ch of CHANNELS) {
  const needle = "ipcMain.handle(\"" + ch + "\"";
  const n = mainSrc.split(needle).length - 1;
  assert.strictEqual(n, 1, ch + " must be registered exactly once in main.js (found " + n + ")");
}

// The settings preload still invokes the four editor channels.
const preloadSrc = fs.readFileSync(path.join(root, "src", "preload", "settings-preload.js"), "utf8");
for (const ch of CHANNELS.slice(0, 4)) {
  assert.ok(preloadSrc.includes('ipcRenderer.invoke("' + ch + '"'), "settings preload invokes " + ch);
}

(async () => {
  const handlers = new Map();
  const ipcMain = {
    handle: (ch, fn) => {
      assert.ok(!handlers.has(ch), "duplicate handler for " + ch);
      handlers.set(ch, fn);
    },
  };

  // Slice from the widget-field-catalog handler through the payload handler
  // so the contact-lists registrations are included wherever they sit.
  const start = mainSrc.indexOf('ipcMain.handle("widget-field-catalog"');
  const end = mainSrc.indexOf('ipcMain.handle("contact-lists:payload"');
  assert.ok(start > 0 && end > start, "handler region must be found in main.js");
  const endLine = mainSrc.indexOf("\n", end);
  const block = mainSrc.slice(start, endLine);

  const saved = [];
  let refreshes = 0;
  const listsBook = contactLists.normalizeContactLists({
    lists: [{ id: "friends", name: "Friends", filters: contactLists.group("any"), fields: ["mainOrg"], show: true }],
    selected: "friends",
  });
  const sandbox = {
    ipcMain,
    contactsSettings: require(path.join(root, "src", "main", "contacts-settings.js")),
    fieldCatalog,
    contactLists,
    listsBook,
    settingsStore: { saveLists: (b) => { saved.push(b); } },
    contactListsPayload: () => ({ lists: sandbox.listsBook.lists.map((l) => ({ id: l.id })), selected: sandbox.listsBook.selected }),
    refreshContactLists: async () => { refreshes += 1; return sandbox.contactListsPayload(); },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);

  for (const ch of CHANNELS) assert.ok(handlers.has(ch), ch + " handler registered");

  // get: display payload.
  const got = await handlers.get("contact-lists:get")({});
  assert.deepStrictEqual(Array.from(got.lists.map((l) => l.id)), ["friends"]);

  // book: editing shape, fields copied.
  const book = await handlers.get("contact-lists:book")({});
  assert.strictEqual(book.lists.length, 1);
  assert.strictEqual(book.selected, "friends");
  assert.ok(Array.isArray(book.lists[0].fields));
  assert.notStrictEqual(book.lists[0].fields, sandbox.listsBook.lists[0].fields, "book returns a copy of fields");
  assert.ok(typeof book.overlayLayout === "string");
  assert.ok(Number(book.defaultFallOffMinutes) > 0);

  // catalog: rule props plus the #25 canonical field catalog.
  const cat = await handlers.get("contact-lists:catalog")({});
  assert.ok(Array.isArray(cat.props) && cat.props.length > 0, "catalog lists rule props");
  assert.ok(cat.props.every((p) => p.f && p.label && Array.isArray(p.ops)));
  assert.ok(Array.isArray(cat.fallOffSteps) && cat.fallOffSteps.length > 0);
  assert.ok(Array.isArray(cat.overlayLayouts) && cat.overlayLayouts.length > 0);
  assert.ok(Array.isArray(cat.catalog) && cat.catalog.length > 0, "catalog carries the #25 field catalog");
  const keys = cat.catalog.map((e) => e.key);
  assert.deepStrictEqual(keys, fieldCatalog.allEntries().map((e) => e.key));
  assert.ok(keys.includes("mainOrg.sid"), "Main Org sub-fields present");
  assert.ok(keys.some((k) => k.startsWith("affiliateOrgs.")), "Affiliate Org sub-fields present");

  // set: normalizes, persists, refreshes and returns the payload.
  const setRes = await handlers.get("contact-lists:set")({}, {
    lists: [{ id: "watch", name: "Watch", filters: contactLists.group("any"), fields: ["rep"], show: true }],
    selected: "watch",
  });
  assert.strictEqual(saved.length, 1, "set persists the book");
  assert.strictEqual(saved[0].lists[0].id, "watch");
  assert.strictEqual(refreshes, 1, "set rebuilds the rows");
  assert.deepStrictEqual(Array.from(setRes.lists.map((l) => l.id)), ["watch"]);

  await handlers.get("contact-lists:refresh")({});
  assert.strictEqual(refreshes, 2);
  const pay = await handlers.get("contact-lists:payload")({});
  assert.deepStrictEqual(Array.from(pay.lists.map((l) => l.id)), ["watch"]);

  console.log("contact-lists IPC handlers get/book/catalog/set/refresh/payload: ok");
  console.log("# done test_hud_contact_lists_ipc.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
