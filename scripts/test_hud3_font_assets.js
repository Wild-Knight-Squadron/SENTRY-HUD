// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-3 (ticket 1414): bundled font assets.
 *
 * Verifies the two OFL fonts the name tags draw with are present in the
 * SENTRY-HUD repo (src/renderer/fonts/) and byte-identical to the fonts
 * SENTRY Overlay ships (same google/fonts upstream files). Synthetic
 * fixtures only: this test only reads font bytes and license texts.
 */

"use strict";

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const fontsDir = path.join(__dirname, "..", "src", "renderer", "fonts");

// SHA-256 of the upstream google/fonts files (recorded in the fonts'
// README.txt, which is itself copied from SENTRY Overlay).
const EXPECTED = {
  "ShareTechMono.ttf": "9ceab1f87414829af259c0f537573ae03ef7dd3147c0b27a36a1a0beb6732677",
  "Rajdhani-Medium.ttf": "12ff7dcfe4c206e3875ac53b1762eab57de6a2fa7f5a86c26b97b88d6591eac2",
};

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

for (const name of Object.keys(EXPECTED)) {
  const file = path.join(fontsDir, name);
  assert.ok(fs.existsSync(file), "missing font file: " + name);
  const buf = fs.readFileSync(file);
  // TTF magic: 0x00010000 (or "true"/"OTTO"/"ttcf"); assert the common one.
  assert.strictEqual(buf.readUInt32BE(0), 0x00010000, name + " is not a plain TTF");
  assert.strictEqual(sha256(buf), EXPECTED[name], name + " hash mismatch vs the recorded upstream file");
}

// License texts must ship next to the fonts (SIL OFL 1.1).
for (const name of ["OFL.txt", "Rajdhani-OFL.txt", "README.txt"]) {
  const file = path.join(fontsDir, name);
  assert.ok(fs.existsSync(file), "missing license text: " + name);
  assert.ok(fs.statSync(file).size > 100, "license text too small: " + name);
}
const readme = fs.readFileSync(path.join(fontsDir, "README.txt"), "utf8");
assert.ok(readme.includes("SIL Open Font License"), "README.txt must state the OFL license");

console.log("font assets: ok");
console.log("# done test_hud3_font_assets.js");
