"use strict";

// GPL-30 (HUD-9): every development build must carry the license notices.
// The notices are copied into resources/ by the extraResources block in
// electron-builder.yml; this hook only checks they are there and fails the
// build when one is missing.

const fs = require("fs");
const path = require("path");

const OUR_RESOURCES = [
  "LICENSE",
  "NOTICE",
  "THIRD-PARTY-NOTICES.md",
];
const ELECTRON_ROOT = [
  "LICENSE.electron.txt",
  "LICENSES.chromium.html",
];

function firstExisting(dir, names) {
  for (const name of names) {
    if (fs.existsSync(path.join(dir, name))) return name;
  }
  return null;
}

function checkLicensePack(appOutDir, platformName) {
  const platform = String(platformName || "");
  const missing = [];

  const resourcesDir = path.join(appOutDir, "resources");
  for (const name of OUR_RESOURCES) {
    if (!fs.existsSync(path.join(resourcesDir, name))) {
      missing.push(`resources/${name}`);
    }
  }

  const electronLicense = platform === "darwin" ? "LICENSE" : "LICENSE.electron.txt";
  const electronLicenseAlt = platform === "darwin" ? "LICENSE.electron.txt" : "LICENSE";
  if (!firstExisting(appOutDir, [electronLicense, electronLicenseAlt])) {
    missing.push("LICENSE.electron.txt");
  }
  if (!fs.existsSync(path.join(appOutDir, "LICENSES.chromium.html"))) {
    missing.push("LICENSES.chromium.html");
  }

  if (missing.length > 0) {
    throw new Error(
      `GPL-30 license packager check failed: missing ${missing.join(", ")} in ${appOutDir}`
    );
  }
  console.log(`GPL-30 license packager check passed for ${appOutDir}`);
  return true;
}

async function afterPack(context) {
  if (!context || !context.appOutDir) return;
  checkLicensePack(context.appOutDir, context.electronPlatformName);
}

afterPack.checkLicensePack = checkLicensePack;
afterPack.OUR_RESOURCES = OUR_RESOURCES;
afterPack.ELECTRON_ROOT = ELECTRON_ROOT;
module.exports = afterPack;
module.exports.default = afterPack;
