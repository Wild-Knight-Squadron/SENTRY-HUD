// SPDX-License-Identifier: GPL-3.0-only
/*
 * Regression test (SENTRY-HUD-Source issue #40): the contact-lists:catalog
 * handler in src/main/main.js must not repeat an object-literal key. A
 * duplicate fields: key (identical value, declared twice) silently
 * overrode the first one; no behaviour changed today, but the duplication
 * is a trap.
 *
 * Two checks:
 * 1. Source gate: the handler block's top-level response object literal
 *    declares every key at most once (fields, props, fallOffSteps,
 *    overlayLayouts, catalog). A duplicated key fails this check.
 * 2. Behaviour: invoking the handler through a vm seam returns exactly one
 *    fields: value equal to contactLists.filterFieldCatalog() (deep equal),
 *    with the legacy props/catalog keys still present.
 *
 * Synthetic fixtures only. No network, no real player data.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const contactLists = require(path.join(root, "src", "main", "contact-lists.js"));
const fieldCatalog = require(path.join(root, "src", "shared", "field-catalog.js"));

const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

// --- slice the handler block ------------------------------------------------
const start = mainSrc.indexOf('ipcMain.handle("contact-lists:catalog"');
assert.ok(start > 0, "the catalog handler block must be found");
// The handler's own arrow: the first "=> ({" AFTER the handler channel string
// but the inner arrows ((f) => ({...) sit deeper; the handler body starts at
// the first "=> ({" after the channel's closing quote.
const channelEnd = mainSrc.indexOf('"', mainSrc.indexOf('"', start + 1) + 1) + 1;
const afterOpen = mainSrc.indexOf("=> ({", channelEnd);
assert.ok(afterOpen > start, "the handler must return an object literal");
// Find the matching close of that object literal, tracking brace nesting
// while skipping // line comments, /* */ block comments and strings (the
// block carries comment text with unbalanced braces, e.g. "(issue #40)").
// Scan starts right AFTER the object's own "{" (at afterOpen + 4) with
// brace = 1: the object closes at the matching "}" that brings brace to 0.
let brace = 1;
let end = -1;
let inLine = false;
let inBlock = false;
let inStr = null;
for (let i = afterOpen + 5; i < mainSrc.length; i += 1) {
  const ch = mainSrc[i];
  const next = mainSrc[i + 1];
  if (inLine) { if (ch === "\n") inLine = false; continue; }
  if (inBlock) { if (ch === "*" && next === "/") { inBlock = false; i += 1; } continue; }
  if (inStr) {
    if (ch === "\\") { i += 1; continue; }
    if (ch === inStr) inStr = null;
    continue;
  }
  if (ch === "/" && next === "/") { inLine = true; i += 1; continue; }
  if (ch === "/" && next === "*") { inBlock = true; i += 1; continue; }
  if (ch === '"' || ch === "'" || ch === "`") { inStr = ch; continue; }
  if (ch === "{") brace += 1;
  else if (ch === "}") {
    brace -= 1;
    if (brace === 0) { end = i + 1; break; }
  }
}
assert.ok(end > afterOpen, "the handler block must close");
// The vm needs the whole handler statement: extend the slice to the end of
// the line that closes the ipcMain.handle(...) call (the "));").
const stmtEnd = mainSrc.indexOf("\n", mainSrc.indexOf("}));", end - 2)) + 1;
assert.ok(stmtEnd > end, "the handler statement must close");
const block = mainSrc.slice(start, stmtEnd);

// --- 1. source gate: no repeated top-level key in the response object -------
{
  // Extract the object literal body: everything between "=> ({" and the
  // final "})" of the block, with the comment lines stripped (they carry
  // unbalanced braces and prose colons). Then scan the stripped body for
  // top-level "key:" declarations: a bare word or quoted string followed
  // by ":" at nesting depth 0.
  const bodyStart = afterOpen - start + 5;
  const rawBody = block.slice(bodyStart, block.length - 3);
  const body = rawBody
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
  const seen = new Map();
  let d = 0; // nesting depth below the top object level
  let inString = null;
  let pendingKey = null; // last bare-word/quoted token seen at depth 0
  const topLevelKeys = [];
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inString) {
      if (ch === inString && body[i - 1] !== "\\") {
        if (d === 0 && body[i + 1] === ":") pendingKey = inString;
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { inString = ch; continue; }
    if (ch === "(" || ch === "[" || ch === "{") { d += 1; pendingKey = null; continue; }
    if (ch === ")" || ch === "]" || ch === "}") { d -= 1; pendingKey = null; continue; }
    if (/\s/.test(ch)) continue;
    if (ch === ":") {
      if (d === 0 && pendingKey !== null) {
        const line = body.slice(0, i).split("\n").length;
        topLevelKeys.push({ key: pendingKey, line });
        if (seen.has(pendingKey)) {
          throw new Error(
            "duplicate key \"" + pendingKey + "\" in the contact-lists:catalog " +
            "response object (lines " + seen.get(pendingKey) + " and " + line + ")",
          );
        }
        seen.set(pendingKey, line);
      }
      pendingKey = null;
      continue;
    }
    if (/[\w$]/.test(ch)) {
      // Collect a bare word; remember it only if the next character is ":"
      // (the object-key form). Anything else (calls, values) resets.
      let j = i;
      while (j < body.length && /[\w$.]/.test(body[j])) j += 1;
      const word = body.slice(i, j);
      if (j < body.length && body[j] === ":") pendingKey = word;
      else pendingKey = null;
      if (j > i) i = j - 1;
      continue;
    }
    pendingKey = null;
  }
  const keys = topLevelKeys.map((e) => e.key);
  assert.ok(keys.includes("fields"), "the response object carries fields (found: " + keys.join(", ") + ")");
  assert.ok(keys.includes("props"), "the response object carries props (found: " + keys.join(", ") + ")");
  assert.ok(keys.includes("catalog"), "the response object carries catalog (found: " + keys.join(", ") + ")");
  console.log("source gate: catalog handler keys are unique: ok (" + keys.join(", ") + ")");
}

// --- 2. behaviour: one fields value, unchanged ------------------------------
(async () => {
  const handlers = new Map();
  const sandbox = {
    ipcMain: { handle: (ch, fn) => { handlers.set(ch, fn); } },
    contactLists,
    fieldCatalog,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  const cat = handlers.get("contact-lists:catalog")({});
  assert.deepStrictEqual(cat.fields, contactLists.filterFieldCatalog(),
    "the single fields: value is filterFieldCatalog(), unchanged");
  assert.ok(Array.isArray(cat.fields) && cat.fields.length === fieldCatalog.KEYS.length,
    "fields covers every catalog key");
  assert.ok(Array.isArray(cat.props) && cat.props.length > 0, "legacy props stay");
  assert.ok(Array.isArray(cat.catalog) && cat.catalog.length > 0, "canonical catalog stays");
  console.log("behaviour: one fields value equal to filterFieldCatalog: ok");
  console.log("# done test_hud40_dedupe_catalog_fields.js");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
