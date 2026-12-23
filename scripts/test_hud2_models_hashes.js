// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-2 (ticket 1413): the IRIS model files copied into SENTRY-HUD must be
 * byte-for-byte unmodified and their SHA-256 hashes must match the hashes
 * recorded in SENTRY Overlay's NOTICE (native/iris-wasm/models/MODELS.md
 * carries the same table). Synthetic fixtures only; no model bytes are
 * printed, only their hashes.
 */

"use strict";

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const modelsDir = path.join(root, "native", "iris-wasm", "models");

// Hashes recorded in native/iris-wasm/models/MODELS.md (IRIS 2.2.0, commit
// 49491d3) and in SENTRY Overlay's NOTICE. Same table, same order.
const EXPECTED = {
  "finder-R9f.bin": {
    size: 128931,
    sha256: "4a98e3259070e326601f52d010c02846f4e5b6168b67e3aa79e5929ac41b4a1a",
  },
  "finder-R9f-calib.json": {
    size: 702,
    sha256: "f939fbd037b5cb5e753b0126bd7ad067d8a6641fb1c02e67dd74f9b303123bfe",
  },
  "reader-B2-x1.bin": {
    size: 6981852,
    sha256: "12b2309210ec3037ac8e83626f85f3cbe6acf83ffd8c894b63705c6e892af616",
  },
  "reader-B2-x1-calib.json": {
    size: 618,
    sha256: "1ff7479fab2eddedafa9af4ee7f476450c1253585210cd76f9ae6592dc1ac28d",
  },
};

for (const [name, want] of Object.entries(EXPECTED)) {
  const full = path.join(modelsDir, name);
  assert.ok(fs.existsSync(full), "missing model file: " + name);
  const bytes = fs.readFileSync(full);
  assert.strictEqual(bytes.length, want.size, name + " size mismatch");
  const got = crypto.createHash("sha256").update(bytes).digest("hex");
  assert.strictEqual(got, want.sha256, name + " sha256 mismatch");
  console.log("model hash ok: " + name);
}

// MODELS.md must still carry the same four hashes (it is the provenance doc).
const modelsMd = fs.readFileSync(path.join(modelsDir, "MODELS.md"), "utf8");
for (const [name, want] of Object.entries(EXPECTED)) {
  assert.ok(modelsMd.includes(name), "MODELS.md must list " + name);
  assert.ok(modelsMd.includes(want.sha256), "MODELS.md must carry the hash of " + name);
}
console.log("MODELS.md provenance table ok");

// docs/SHARED-FILES.md must record the origin for every copied IRIS file.
const shared = fs.readFileSync(path.join(root, "docs", "SHARED-FILES.md"), "utf8");
for (const name of Object.keys(EXPECTED)) {
  assert.ok(shared.includes("native/iris-wasm/models/" + name), "SHARED-FILES.md must record " + name);
}
assert.ok(shared.includes("SENTRY-Overlay"), "SHARED-FILES.md must record the origin repo");
console.log("SHARED-FILES.md provenance ok");

console.log("# done test_hud2_models_hashes.js");
