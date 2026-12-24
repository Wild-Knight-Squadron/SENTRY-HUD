// SPDX-License-Identifier: GPL-3.0-only
/*
 * HUD-2 (ticket 1413): confirmation rules and name rules tests.
 *
 * Synthetic fixtures only (SynthPilotA, SynthPilotB). Covers the copied
 * IRIS rule modules in src/renderer/iris-reader/:
 * - confirm.js: the IRIS confirmation rule (3 agreeing reads in window,
 *   span, stable width), the stop rule, plate colour classification,
 * - name-rules.js: look-alike folding, valid name edges, distance format,
 * - rates.js: rate preset selection and override parsing.
 */

"use strict";

const assert = require("assert");
const path = require("path");

const confirm = require(path.join(__dirname, "..", "src", "renderer", "iris-reader", "confirm.js"));
const nameRules = require(path.join(__dirname, "..", "src", "renderer", "iris-reader", "name-rules.js"));
const rates = require(path.join(__dirname, "..", "src", "renderer", "iris-reader", "rates.js"));

// --- confirmation rule (IRIS ReadPolicy.Apply + IsConfirmable) ---
{
  const states = new Map();
  const policy = new confirm.ReadPolicy();
  const tag = { handle: "SynthPilotA", x: 0.5, y: 0.5, w: 0.08, h: 0.02 };
  // Three agreeing reads from three frames, spanning >= 150 ms, stable width.
  let lastEvent = "none";
  for (let i = 0; i < 3; i++) {
    const results = confirm.confirmFromTags([tag], states, policy, 1000 + i * 100);
    lastEvent = results[0].event;
  }
  assert.strictEqual(lastEvent, "confirmed");
  assert.strictEqual(states.size, 1);
  console.log("confirm: three agreeing reads confirm: ok");
}

// Reads from the SAME frame never confirm (duplicate read guard).
{
  const states = new Map();
  const policy = new confirm.ReadPolicy();
  const tag = { handle: "SynthPilotB", x: 0.4, y: 0.6, w: 0.08, h: 0.02 };
  let events = [];
  for (let i = 0; i < 4; i++) {
    const results = confirm.confirmFromTags([tag], states, policy, 2000);
    events.push(results[0].event);
  }
  assert.ok(events.every((e) => e === "none"), "same-frame reads must not confirm: " + events.join(","));
  console.log("confirm: same-frame duplicate reads never confirm: ok");
}

// Excluded names stop the plate after StopReads.
{
  const states = new Map();
  const policy = new confirm.ReadPolicy(
    confirm.defaultPipelineSettings(),
    (name) => (name === "BADNAME" ? confirm.NameClass.Excluded : confirm.NameClass.Valid)
  );
  let stopped = false;
  for (let i = 0; i < 3; i++) {
    const results = confirm.confirmFromTags(
      [{ handle: "BADNAME", x: 0.3, y: 0.3, w: 0.08, h: 0.02 }],
      states, policy, 3000 + i * 100
    );
    if (results[0].event === "stopped") stopped = true;
  }
  assert.strictEqual(stopped, true, "three excluded reads must stop the plate");
  console.log("confirm: excluded reads stop the plate: ok");
}

// --- plate colour classification ---
assert.strictEqual(confirm.classifyColor(0, 0.05), "white");
assert.strictEqual(confirm.classifyColor(120, 0.6), "green");
assert.strictEqual(confirm.classifyColor(350, 0.6), "red");
console.log("confirm: plate colour classification: ok");

// --- name rules ---
assert.strictEqual(nameRules.namesEqual("SynthPilotA", "synthpilota"), true);
assert.strictEqual(nameRules.foldO0("S0nth"), "SOnth");
assert.strictEqual(nameRules.foldIdentity("a-b"), "A_B");
assert.strictEqual(nameRules.isContactCode("61"), false); // synthetic guard
console.log("name-rules: folding and equality: ok");

// --- rates ---
assert.strictEqual(rates.ratesFor("high").ScanHz, 6.0);
assert.strictEqual(rates.ratesFor("ultra").ScanHz, 8.0);
assert.strictEqual(rates.ratesFor("normal").ScanHz, 3.0);
assert.strictEqual(rates.ratesParseOverride("ScanHz=5").ok, true);
assert.strictEqual(rates.ratesParseOverride("ScanHz=5").changed.ScanHz, 5);
assert.strictEqual(rates.ratesParseOverride("Junk=1").ok, false);
console.log("rates: presets and override parsing: ok");

console.log("# done test_hud2_confirm_rules.js");
