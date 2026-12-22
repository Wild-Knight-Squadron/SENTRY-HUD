// SPDX-License-Identifier: GPL-3.0-only
/*
 * Regression test for the HUD-1 supervisor correction (ticket 1412):
 * renderer pages must be loaded with a FILESYSTEM PATH, never a "file://"
 * URL string passed to BrowserWindow.loadFile().
 *
 * Source-level checks on src/main/main.js plus a behavior check of the
 * path helper. Synthetic only; no Electron, no network.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const mainPath = path.join(__dirname, "..", "src", "main", "main.js");
const src = fs.readFileSync(mainPath, "utf8");

// 1. No "file://" string may be passed to loadFile anywhere in main.js.
assert.strictEqual(src.includes('"file://"'), false,
  "main.js must not build a file:// URL string for renderer pages");
assert.strictEqual(/loadFile\([^)]*file:/.test(src), false,
  "loadFile must not receive a file: prefixed value");

// 2. Both windows load their page with loadFile on the joined path helper.
assert.strictEqual(src.includes('controlWindow.loadFile(rendererPath("settings.html"))'), true,
  "settings window must loadFile(rendererPath(\"settings.html\"))");
assert.strictEqual(src.includes('overlayWindow.loadFile(rendererPath("overlay.html"))'), true,
  "overlay window must loadFile(rendererPath(\"overlay.html\"))");

// 3. Behavior: the helper returns an absolute filesystem path that exists.
const helperStart = src.indexOf("function rendererPath(");
assert.ok(helperStart !== -1, "rendererPath helper must exist in main.js");
const helperEnd = src.indexOf("\n}", helperStart);
const helperSrc = src.slice(helperStart, helperEnd + 2);
const fakeDirname = path.join(path.sep + "fake", "src", "main");
const factory = new Function("path", "require", "__dirname",
  helperSrc + "\nreturn rendererPath;");
const rendererPath = factory(path, require, fakeDirname);
const built = rendererPath("overlay.html");
assert.strictEqual(built.startsWith("file:"), false,
  "rendererPath must not return a file: URL");
assert.ok(path.isAbsolute(built), "rendererPath must return an absolute path");
assert.strictEqual(built.endsWith(path.join("renderer", "overlay.html")), true,
  "rendererPath must join the renderer folder and the file name");

// 4. The renderer pages the helper points at actually exist on disk.
const realRenderer = path.join(__dirname, "..", "src", "renderer");
assert.ok(fs.existsSync(path.join(realRenderer, "settings.html")),
  "settings.html must exist in src/renderer");
assert.ok(fs.existsSync(path.join(realRenderer, "overlay.html")),
  "overlay.html must exist in src/renderer");
assert.ok(fs.existsSync(mainPath),
  "main.js must exist in src/main");

console.log("# done test_hud1_loadfile_fix.js");
