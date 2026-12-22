// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD unit test runner (HUD-1 scaffold, ticket 1412).
 *
 * Runs every scripts/test_*.js file with plain node, in filename order.
 * Each test file must print "# done <filename>" as its LAST line, or the
 * runner marks it FAIL (missing completion marker). Exits nonzero on any
 * failure. Same convention as SENTRY Overlay's runner (reference only).
 */

"use strict";

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const scriptsDir = __dirname;
const files = fs.readdirSync(scriptsDir)
  .filter((name) => name.startsWith("test_") && name.endsWith(".js"))
  .sort();

let passed = 0;
let failed = 0;
const failures = [];

for (const name of files) {
  const full = path.join(scriptsDir, name);
  const res = spawnSync(process.execPath, [full], { encoding: "utf8", timeout: 120000 });
  const stdout = String(res.stdout || "");
  const lastLine = stdout.split(/\r?\n/).filter((l) => l.trim() !== "").pop() || "";
  const marker = "# done " + name;
  const ok = res.status === 0 && lastLine === marker;
  if (ok) {
    passed += 1;
    console.log("PASS " + name);
  } else {
    failed += 1;
    failures.push(name);
    console.log("FAIL " + name);
    if (res.stderr) console.log(res.stderr);
    console.log(stdout);
  }
}

console.log("");
console.log("unit tests: " + passed + " passed, " + failed + " failed, " + files.length + " files");
if (failed > 0) {
  console.log("failed files: " + failures.join(", "));
  process.exit(1);
}
process.exit(0);
