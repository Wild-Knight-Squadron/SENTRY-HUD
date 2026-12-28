// SPDX-License-Identifier: GPL-3.0-only
/*
 * Regression test for issue #64: public SENTRY-HUD PR #23 (remove player
 * handles) landed on main. The test script must not hard-code a local
 * fixture path or real player-handle literals; fixtures come from the
 * environment (SENTRY_HUD_TEST_SCREENSHOT, SENTRY_HUD_TEST_EXPECTED_HANDLES).
 * The known handle literals from the #63 audit are assembled from fragments
 * so this gate itself never carries them.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const testScriptPath = path.join(root, "scripts", "test_hud12_reader_plates_and_perf.js");
const changelogPath = path.join(root, "CHANGELOG.md");

const testScript = fs.readFileSync(testScriptPath, "utf8");
const changelog = fs.readFileSync(changelogPath, "utf8");

// Known handle literals from the #63 audit, assembled from fragments so this
// gate does not itself contain them.
const handles = [
  "RADIO" + "ACTIVE_RAT",
  "DIRTY" + "XWOLF",
];

// 1. No known player handles in the test script or the CHANGELOG.
for (const handle of handles) {
  assert.ok(!testScript.includes(handle), "test script must not contain player handle literal " + handle.slice(0, 4) + "****");
  assert.ok(!changelog.includes(handle), "CHANGELOG must not contain player handle literal " + handle.slice(0, 4) + "****");
}

// 2. No hard-coded local fixture path (the f744ea4 hard-coding).
assert.ok(!/\/home\/[A-Za-z0-9_.-]+\//.test(testScript), "test script must not hard-code a home-directory fixture path");
assert.ok(!testScript.includes("attachments/"), "test script must not hard-code an attachments path");

// 3. The screenshot regression is environment-driven.
assert.ok(testScript.includes("process.env.SENTRY_HUD_TEST_SCREENSHOT"), "screenshot path must come from the environment");
assert.ok(testScript.includes("SENTRY_HUD_TEST_EXPECTED_HANDLES"), "expected handles must come from the environment");
assert.ok(testScript.includes("const screenshotPath = process.env.SENTRY_HUD_TEST_SCREENSHOT || \"\";"), "screenshotPath must default to empty string");

// 4. The optional-fixture guard keeps behaviour identical when no fixture is set.
assert.ok(
  testScript.includes("if (screenshotPath && fs.existsSync(screenshotPath))"),
  "screenshot regression must be skipped cleanly when no fixture path is set"
);
assert.ok(testScript.includes("skipped (local screenshot fixture not present)"), "skip message must stay stable");

// 5. Neutral placeholder + preserved behaviour in the reader-supervisor check.
assert.ok(testScript.includes("EXAMPLE_PILOT"), "filtering check must use the neutral placeholder EXAMPLE_PILOT");
assert.ok(testScript.includes("filters contact codes and band-only items"), "contact-code filtering behaviour check must stay");
assert.ok(testScript.includes("filter ship contact code"), "ship contact code filter assertion must stay");

console.log("# done test_hud64_no_player_handles.js");