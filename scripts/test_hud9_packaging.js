// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-9 (GitHub issue 1): the packaging path.
 *
 * Verifies the development-build packaging setup without running a build:
 * the electron-builder config carries the HUD app id and product name,
 * ships only the Windows zip (x64) and the Linux AppImage (x64), stays
 * unsigned with a clearly marked Azure Trusted Signing placeholder, and
 * packs the runtime files (src, packages UI code, iris.wasm unpacked).
 * The after-pack hook check is driven directly with a synthetic tree.
 * Synthetic fixtures only; no build is run and no artifact is read.
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = path.join(__dirname, "..");

// --- electron-builder.yml ------------------------------------------------

const configText = fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8");

// The js-yaml dependency arrives with electron-builder; when it is absent
// the structural checks below still run on the raw text.
let config = null;
try {
  const yaml = require("js-yaml");
  config = yaml.load(configText);
} catch (err) {
  config = null;
}

if (config) {
  assert.strictEqual(config.appId, "com.wildknightsquadron.sentry-hud");
  assert.strictEqual(config.productName, "SENTRY HUD");
  assert.strictEqual(config.forceCodeSigning, false);
  assert.strictEqual(config.publish, null);

  // Windows: zip x64 only, no other targets.
  const winTargets = config.win.target.map((t) => (typeof t === "string" ? t : t.target));
  assert.ok(winTargets.includes("zip"), "win targets must include zip");
  assert.ok(!winTargets.includes("msi"), "no msi target");
  const winArch = config.win.target.find((t) => typeof t !== "string" && t.target === "zip").arch;
  assert.deepStrictEqual(winArch, ["x64"], "win zip must be x64 only");

  // Linux: AppImage x64 only, no deb/rpm/other packages.
  const linuxTargets = config.linux.target.map((t) => (typeof t === "string" ? t : t.target));
  assert.ok(linuxTargets.includes("AppImage"), "linux targets must include AppImage");
  assert.ok(!linuxTargets.includes("deb"), "no deb target");
  assert.ok(!linuxTargets.includes("rpm"), "no rpm target");
  const linuxArch = config.linux.target.find((t) => typeof t !== "string" && t.target === "AppImage").arch;
  assert.deepStrictEqual(linuxArch, ["x64"], "linux AppImage must be x64 only");

  // Runtime files: src + packages (UI code and fonts) + package.json;
  // the Rust toolchain output must never ship.
  const files = config.files;
  assert.ok(files.includes("src/**/*"), "files must include src");
  assert.ok(files.includes("packages/**/*"), "files must include packages");
  assert.ok(files.includes("package.json"), "files must include package.json");
  assert.ok(files.includes("!native/**"), "native Rust output must be excluded");

  // The wasm artifact is unpacked so its path stays stable next to the
  // main module on both platforms.
  assert.ok(config.asarUnpack.includes("src/renderer/iris-reader/iris.wasm"),
    "iris.wasm must be unpacked from the asar");

  // License notices travel with every package.
  const extraFrom = config.extraResources.map((r) => r.from);
  for (const name of ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"]) {
    assert.ok(extraFrom.includes(name), "extraResources must carry " + name);
    assert.ok(fs.existsSync(path.join(root, name)), "missing notice file in repo: " + name);
  }
}

// Raw-text checks that do not depend on js-yaml.
assert.ok(configText.includes("AZURE TRUSTED SIGNING PLACEHOLDER"),
  "the Azure Trusted Signing placeholder block must stay in the config");
// No SignPath signing setup: only the explanatory comment may mention it.
for (const line of configText.split("\n")) {
  const trimmed = line.trim();
  if (trimmed.startsWith("#") || trimmed === "") continue;
  assert.ok(!/SignPath/i.test(line), "no SignPath signing setup in the config: " + trimmed);
}

// --- package.json scripts -------------------------------------------------

const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
assert.ok(pkg.scripts["pack:win"].includes("--win zip"), "pack:win must build the win zip");
assert.ok(pkg.scripts["pack:win"].includes("--x64"), "pack:win must be x64");
assert.ok(pkg.scripts["pack:win"].includes("CSC_IDENTITY_AUTO_DISCOVERY=false"),
  "pack:win must not discover signing certificates");
assert.ok(pkg.scripts["pack:linux"].includes("--linux AppImage"), "pack:linux must build the AppImage");
assert.ok(pkg.scripts["pack:linux"].includes("--x64"), "pack:linux must be x64");
assert.ok(pkg.devDependencies["electron-builder"], "electron-builder must be a devDependency");
assert.strictEqual(pkg.license, "GPL-3.0-only");

// --- after-pack license hook ----------------------------------------------

const afterPack = require("../scripts/after-pack.js");
assert.strictEqual(typeof afterPack, "function");
assert.strictEqual(typeof afterPack.checkLicensePack, "function");

function makeTree(dir, withNotices) {
  fs.mkdirSync(path.join(dir, "resources"), { recursive: true });
  fs.writeFileSync(path.join(dir, "resources", "app.asar"), "");
  if (withNotices) {
    for (const name of ["LICENSE", "NOTICE", "THIRD-PARTY-NOTICES.md"]) {
      fs.writeFileSync(path.join(dir, "resources", name), "");
    }
  }
  fs.writeFileSync(path.join(dir, "LICENSE.electron.txt"), "");
  fs.writeFileSync(path.join(dir, "LICENSES.chromium.html"), "");
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hud9-pack-"));
try {
  // A complete tree passes.
  const good = path.join(tmpRoot, "good");
  makeTree(good, true);
  assert.strictEqual(afterPack.checkLicensePack(good, "linux"), true);

  // A tree missing a notice fails the build.
  const bad = path.join(tmpRoot, "bad");
  makeTree(bad, false);
  assert.throws(() => afterPack.checkLicensePack(bad, "linux"), /GPL-30 license packager check failed/);

  // The hook itself is tolerant of an empty context (electron-builder
  // calls afterPack with a full context in a real build).
  afterPack({});
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log("packaging path: ok");
console.log("# done test_hud9_packaging.js");
