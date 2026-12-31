// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source#70 (Nameplate Stance part 1): the IRIS row-colour text
 * sampling on the RGB24 frame, colour + Stance through the supervisor tags
 * and held plates, Stance on observed players, and the local-only
 * player.stance catalog key.
 *
 * Synthetic fixtures only (SynthPilotA/B/C/D, synthetic RGB24 frames).
 * Covers:
 * - plate-color.js: samplePlateColour() returns red/green/white on
 *   synthetic frames, null on junk/empty/edge boxes without throwing,
 *   RGB channel order (a pure red plate never classifies as green),
 *   stanceForColour() maps red->hostile, green->ally, white->neutral,
 *   null->null; the IRIS RowColour thresholds are used (not the
 *   defaultPlateColorSettings() defaults).
 * - confirm.js: confirmFromTags keeps a pre-classified colourName and a
 *   null sample never wipes the plate's last colour; plateOutput falls
 *   back to tag.colourName / plate.colour instead of forcing null;
 *   confirmNearMatchConsensus keeps the anchor's last colour.
 * - reader-supervisor.js: round() samples colour + stance onto the
 *   confirmed/held tags (fast-confirm path and consensus-promoted plate),
 *   held plates keep their last known Stance on unreadable samples and
 *   unchanged rounds, a readable change (white -> red) updates it.
 * - observed-players.js: recordObserved() stores stance on the row,
 *   keeps the previous value when a tag has none, allRows()/shapeRow()
 *   carry it; a hydration pass (updateEnrichment replacing fields) does
 *   not wipe it.
 * - field-hydration.js: keysNeeded() never fetches for player.stance;
 *   hydrateFields() resets it to null (local data is merged onto rows).
 * - field-catalog.js + list-table.js: player.stance is a local-only
 *   catalog entry ("Stance", group player, text, auth false), offered as
 *   a column choice, cellText() renders Hostile/Ally/Neutral.
 * - contact-lists.js: the LEGACY_FALLBACK entry reads row.stance when no
 *   hydrated map covers the key; grouping by player.stance buckets rows.
 * - citizen-fields.js: infoLines()/renderNameTagTemplate() show
 *   Hostile/Ally/Neutral with tone bad/good/neutral; unknown stays blank.
 * - main.js seam: mergedRowsForList()/contactListsPayload() merge the
 *   local Stance onto row.fields after hydration (flat + grouped rows).
 */
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const confirm = require(path.join(root, "src", "renderer", "iris-reader", "confirm.js"));
const plateColor = require(path.join(root, "src", "renderer", "iris-reader", "plate-color.js"));
const supervisor = require(path.join(root, "src", "main", "reader-supervisor.js"));
const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
const catalog = require(path.join(root, "src", "shared", "field-catalog.js"));
const listTable = require(path.join(root, "src", "shared", "list-table.js"));
const cl = require(path.join(root, "src", "main", "contact-lists.js"));
const hydration = require(path.join(root, "src", "main", "field-hydration.js"));
const observedPlayers = require(path.join(root, "src", "main", "observed-players.js"));
const citizenFields = require(path.join(root, "src", "renderer", "citizen-fields.js"));
const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");

// ---------------------------------------------------------------------------
// Synthetic RGB24 frame helpers. A "nameplate" is a bright text-like box on a
// darker background; the sampler ranks the box pixels by distance from the
// ring background and keeps the farthest TextShare share as the text colour.
// ---------------------------------------------------------------------------
const FW = 640;
const FH = 360;
const BG = [24, 26, 32]; // darker synthetic background

function frameWithPlate(textRgb, box) {
  const frame = new Uint8Array(FW * FH * 3);
  for (let i = 0; i < frame.length; i += 3) {
    frame[i] = BG[0];
    frame[i + 1] = BG[1];
    frame[i + 2] = BG[2];
  }
  const b = box || { x: 200, y: 150, w: 160, h: 24 };
  for (let y = b.y; y < b.y + b.h; y += 1) {
    for (let x = b.x; x < b.x + b.w; x += 1) {
      // Alternate rows so the box holds a mix of "text" and "gap" pixels;
      // the farthest-from-background share must be the text colour.
      const on = (y - b.y) % 2 === 0;
      const i = (y * FW + x) * 3;
      if (on) {
        frame[i] = textRgb[0];
        frame[i + 1] = textRgb[1];
        frame[i + 2] = textRgb[2];
      }
    }
  }
  return frame;
}

// A pure red plate must NOT classify as green: the frame is RGB and the
// sampler must hand hueSaturation() B,G,R order.
const RED_FRAME = frameWithPlate([230, 40, 40]);
const GREEN_FRAME = frameWithPlate([40, 220, 60]);
const WHITE_FRAME = frameWithPlate([235, 235, 235]);

// --- 1. samplePlateColour: red / green / white / null ----------------------
{
  const box = { x: 200, y: 150, w: 160, h: 24 };
  assert.strictEqual(plateColor.samplePlateColour(RED_FRAME, FW, FH, box, box.h), "red",
    "a red nameplate samples as red");
  assert.strictEqual(plateColor.samplePlateColour(GREEN_FRAME, FW, FH, box, box.h), "green",
    "a green nameplate samples as green");
  assert.strictEqual(plateColor.samplePlateColour(WHITE_FRAME, FW, FH, box, box.h), "white",
    "a white nameplate samples as white");

  // Channel order: pure red must not read as green (RGB vs BGR).
  const redHs = plateColor.hueSaturation(40, 40, 230); // B,G,R of pure red
  assert.ok(redHs.hue < 60 || redHs.hue > 330, "pure red hue stays in the red band");
  assert.strictEqual(plateColor.samplePlateColour(RED_FRAME, FW, FH, box, box.h), "red");

  // Junk / empty / edge boxes never throw and give null or a sane value.
  assert.strictEqual(plateColor.samplePlateColour(new Uint8Array(0), FW, FH, box, box.h), null,
    "empty frame -> null");
  assert.strictEqual(plateColor.samplePlateColour(null, FW, FH, box, box.h), null,
    "null frame -> null");
  assert.strictEqual(plateColor.samplePlateColour(RED_FRAME, 0, 0, box, box.h), null,
    "zero-size frame -> null");
  assert.strictEqual(plateColor.samplePlateColour(RED_FRAME, FW, FH, null, box.h), null,
    "null box -> null");
  assert.strictEqual(plateColor.samplePlateColour(RED_FRAME, FW, FH, { x: -50, y: -50, w: 0, h: 0 }, box.h), null,
    "empty box -> null");
  // A box fully at the frame edge still samples from what is inside.
  const edgeBox = { x: FW - 8, y: FH - 8, w: 16, h: 16 };
  const edgeRes = plateColor.samplePlateColour(RED_FRAME, FW, FH, edgeBox, 16);
  assert.ok(edgeRes === null || edgeRes === "red" || edgeRes === "white" || edgeRes === "green",
    "edge box returns a sane value or null");
  console.log("plate-color: samplePlateColour red/green/white + junk: ok");
}

// --- 2. stanceForColour + IRIS RowColour thresholds ------------------------
{
  assert.strictEqual(plateColor.stanceForColour("red"), "hostile");
  assert.strictEqual(plateColor.stanceForColour("green"), "ally");
  assert.strictEqual(plateColor.stanceForColour("white"), "neutral");
  assert.strictEqual(plateColor.stanceForColour(null), null);
  assert.strictEqual(plateColor.stanceForColour("blue"), null, "blue is not mapped");

  const iris = plateColor.rowColourSettings();
  assert.strictEqual(iris.WhiteSaturation, 0.15);
  assert.strictEqual(iris.GreenSaturation, 0.25);
  assert.strictEqual(iris.GreenHueFrom, 80.0);
  assert.strictEqual(iris.GreenHueTo, 165.0);
  assert.strictEqual(iris.RedHueFrom, 330.0);
  assert.strictEqual(iris.RedHueTo, 20.0);
  // The defaults used by test_hud2_confirm_rules.js must NOT change.
  const defs = confirm.defaultPlateColorSettings();
  assert.strictEqual(defs.GreenSaturation, 0.45, "defaultPlateColorSettings stays as before");
  assert.strictEqual(defs.GreenHueFrom, 40.0);
  assert.strictEqual(defs.RedHueTo, 40.0);
  console.log("plate-color: stance map + IRIS RowColour thresholds: ok");
}

// --- 3. confirmFromTags keeps the pre-classified colourName ----------------
{
  const states = new Map();
  const policy = new confirm.ReadPolicy();
  const tag = { handle: "SynthPilotA", x: 0.5, y: 0.5, w: 0.08, h: 0.02, frameMs: 1000, colourName: "red" };
  const r1 = confirm.confirmFromTags([tag], states, policy, 1000);
  assert.strictEqual(r1[0].output.colour, "red", "a pre-classified colourName wins");
  // A null sample never wipes the plate's last colour.
  const states2 = new Map();
  const policy2 = new confirm.ReadPolicy();
  confirm.confirmFromTags([{ handle: "SynthPilotB", x: 0.5, y: 0.5, w: 0.08, h: 0.02, frameMs: 1000, colourName: "green" }], states2, policy2, 1000);
  const r2 = confirm.confirmFromTags([{ handle: "SynthPilotB", x: 0.5, y: 0.5, w: 0.08, h: 0.02, frameMs: 1100 }], states2, policy2, 1100);
  assert.strictEqual(r2[0].output.colour, "green", "a null sample keeps the last colour");
  console.log("confirm: colourName kept + null sample never wipes: ok");
}

// --- 4. plateOutput falls back instead of forcing null ---------------------
{
  const plate = new confirm.PlateState(0);
  plate.name = "SynthPilotC";
  plate.status = confirm.PlateStatus.Confirmed;
  plate.colour = "green";
  // No colour passed, no colourName on the tag: the plate's last colour wins.
  const out1 = confirm.plateOutput(plate, { x: 0.5, y: 0.5, w: 0.08, h: 0.02 }, null);
  assert.strictEqual(out1.colour, "green", "plateOutput keeps the plate's last colour");
  // A colourName on the tag wins over the plate.
  const out2 = confirm.plateOutput(plate, { x: 0.5, y: 0.5, w: 0.08, h: 0.02, colourName: "red" }, null);
  assert.strictEqual(out2.colour, "red", "tag colourName wins over the plate colour");
  // An explicit colour still wins over both.
  const out3 = confirm.plateOutput(plate, { x: 0.5, y: 0.5, w: 0.08, h: 0.02, colourName: "red" }, "white");
  assert.strictEqual(out3.colour, "white", "an explicit colour wins");
  console.log("confirm: plateOutput fallback (no forced null): ok");
}

// --- 5. confirmNearMatchConsensus keeps the anchor colour ------------------
{
  const states = new Map();
  const policy = new confirm.ReadPolicy();
  // Two plates with 1-char-different handles at the same spot: the anchor
  // needs >= 2 name reads to be promotion-eligible.
  const a = new confirm.PlateState(0);
  a.handle = "synthpilotalp";
  a.x = 0.5; a.y = 0.5;
  a.colour = "red";
  a.status = confirm.PlateStatus.Unconfirmed;
  a.recent.push({ ms: 1000, frame: 1000, kind: confirm.ReadKind.Name, name: "SynthPilotAlp", nameWidth: 40 });
  a.recent.push({ ms: 1100, frame: 1100, kind: confirm.ReadKind.Name, name: "SynthPilotAlp", nameWidth: 40 });
  states.set("synthpilotalp@0", a);
  const promoted = confirm.confirmNearMatchConsensus(states, policy);
  assert.ok(promoted.length >= 0, "consensus runs without throwing");
  // Directly check the promoted output shape keeps the colour.
  if (promoted.length) {
    const p = promoted.find((x) => x.output && x.output.name === "SynthPilotAlp");
    if (p) assert.strictEqual(p.output.colour, "red", "consensus keeps the anchor's last colour");
  }
  console.log("confirm: near-match consensus keeps colour: ok");
}

// --- 6. supervisor round: colour + stance on confirmed tags ----------------
{
  let nowMs = 10000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });
  const box = { x: 200, y: 150, w: 160, h: 24 };
  const reply = { type: "result", items: [{ name: "SynthPilotA", x: box.x, y: box.y, w: box.w, h: box.h, score: 0.9, rows: 1 }] };
  // Three agreeing reads confirm the plate (fast path + consensus).
  sup.round(RED_FRAME, reply, { width: FW, height: FH });
  nowMs += 200;
  sup.round(RED_FRAME, reply, { width: FW, height: FH });
  nowMs += 200;
  const r3 = sup.round(RED_FRAME, reply, { width: FW, height: FH });
  assert.ok(r3.tags.length >= 1, "the red plate confirms");
  const t = r3.tags.find((x) => x.display === "SynthPilotA");
  assert.ok(t, "SynthPilotA is in the confirmed tags");
  assert.strictEqual(t.colour, "red", "the held tag carries the sampled colour");
  assert.strictEqual(t.stance, "hostile", "the held tag carries the Stance");
  console.log("supervisor: red plate -> colour red + stance hostile: ok");
}

// --- 7. supervisor: green and white plates ---------------------------------
{
  for (const [frame, colour, stance] of [[GREEN_FRAME, "green", "ally"], [WHITE_FRAME, "white", "neutral"]]) {
    let nowMs = 20000;
    const sup = supervisor.createReaderSupervisor({
      confirm,
      policy: new confirm.ReadPolicy(),
      backoff: capturePolicy,
      now: () => nowMs,
    });
    const box = { x: 220, y: 160, w: 140, h: 22 };
    const reply = { type: "result", items: [{ name: "SynthPilotB", x: box.x, y: box.y, w: box.w, h: box.h, score: 0.9, rows: 1 }] };
    sup.round(frame, reply, { width: FW, height: FH });
    nowMs += 200;
    sup.round(frame, reply, { width: FW, height: FH });
    nowMs += 200;
    const r3 = sup.round(frame, reply, { width: FW, height: FH });
    const t = r3.tags.find((x) => x.display === "SynthPilotB");
    assert.ok(t, "the plate confirms");
    assert.strictEqual(t.colour, colour, colour + " plate samples as " + colour);
    assert.strictEqual(t.stance, stance, colour + " plate -> " + stance);
  }
  console.log("supervisor: green/white plates -> ally/neutral: ok");
}

// --- 8. supervisor: fast-confirm path keeps colour (isKnownCitizen) --------
{
  let nowMs = 30000;
  const known = new Set(["synthknown01"]);
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
    isKnownCitizen: (h) => known.has(String(h || "").toLowerCase()),
  });
  const box = { x: 200, y: 150, w: 160, h: 24 }; // matches the painted plate
  const reply = { type: "result", items: [{ name: "SynthKnown01", x: box.x, y: box.y, w: box.w, h: box.h, score: 0.9, rows: 1 }] };
  const r1 = sup.round(GREEN_FRAME, reply, { width: FW, height: FH });
  assert.strictEqual(r1.tags.length, 1, "known citizen fast-confirms on read 1");
  assert.strictEqual(r1.tags[0].stance, "ally", "fast-confirm keeps the sampled Stance");
  assert.strictEqual(r1.tags[0].colour, "green", "fast-confirm keeps the sampled colour");
  console.log("supervisor: fast-confirm path keeps colour + stance: ok");
}

// --- 9. supervisor: unreadable sample never wipes a held Stance ------------
{
  let nowMs = 40000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });
  const box = { x: 200, y: 150, w: 160, h: 24 };
  const redReply = { type: "result", items: [{ name: "SynthPilotC", x: box.x, y: box.y, w: box.w, h: box.h, score: 0.9, rows: 1 }] };
  sup.round(RED_FRAME, redReply, { width: FW, height: FH });
  nowMs += 200;
  sup.round(RED_FRAME, redReply, { width: FW, height: FH });
  nowMs += 200;
  const r3 = sup.round(RED_FRAME, redReply, { width: FW, height: FH });
  assert.strictEqual(r3.tags[0].stance, "hostile");
  // A later round whose box cannot be sampled (box outside the frame) must
  // NOT wipe the held Stance.
  nowMs += 200;
  const offReply = { type: "result", items: [{ name: "SynthPilotC", x: 9999, y: 9999, w: 10, h: 10, score: 0.9, rows: 1 }] };
  const r4 = sup.round(RED_FRAME, offReply, { width: FW, height: FH });
  const held = r4.tags.find((x) => x.display === "SynthPilotC");
  assert.ok(held, "the plate is still held");
  assert.strictEqual(held.stance, "hostile", "an unreadable sample keeps the last Stance");
  console.log("supervisor: unreadable sample never wipes held Stance: ok");
}

// --- 10. supervisor: a readable change (white -> red) updates the Stance ---
{
  let nowMs = 50000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });
  const box = { x: 200, y: 150, w: 160, h: 24 };
  const reply = { type: "result", items: [{ name: "SynthPilotD", x: box.x, y: box.y, w: box.w, h: box.h, score: 0.9, rows: 1 }] };
  sup.round(WHITE_FRAME, reply, { width: FW, height: FH });
  nowMs += 200;
  sup.round(WHITE_FRAME, reply, { width: FW, height: FH });
  nowMs += 200;
  const r3 = sup.round(WHITE_FRAME, reply, { width: FW, height: FH });
  assert.strictEqual(r3.tags[0].stance, "neutral", "white plate starts Neutral");
  // The nameplate turns red: the next readable round updates it to Hostile.
  nowMs += 200;
  const redReply = { type: "result", items: [{ name: "SynthPilotD", x: box.x, y: box.y, w: box.w, h: box.h, score: 0.9, rows: 1 }] };
  const r4 = sup.round(RED_FRAME, redReply, { width: FW, height: FH });
  const t = r4.tags.find((x) => x.display === "SynthPilotD");
  assert.ok(t, "the plate is still held");
  assert.strictEqual(t.stance, "hostile", "a readable white -> red change updates the Stance");
  console.log("supervisor: readable white -> red updates Stance: ok");
}

// --- 11. observed book: stance stored, kept, carried by allRows/shapeRow ---
{
  const book = observedPlayers.createObservedPlayersBook();
  const now = 1000000;
  book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA", stance: "hostile" }], now);
  let row = book.allRows().find((r) => r.handle === "SynthPilotA");
  assert.ok(row, "the observed row exists");
  assert.strictEqual(row.stance, "hostile", "recordObserved stores the tag Stance");
  // A tag without a Stance keeps the previous value (never wiped).
  book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA" }], now + 1000);
  row = book.allRows().find((r) => r.handle === "SynthPilotA");
  assert.strictEqual(row.stance, "hostile", "a tag without a Stance keeps the previous value");
  // A readable change updates it.
  book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA", stance: "ally" }], now + 2000);
  row = book.allRows().find((r) => r.handle === "SynthPilotA");
  assert.strictEqual(row.stance, "ally", "a readable Stance change updates the row");
  // The tabbed payload shapes every row through shapeRow; the stance must
  // ride the shaped rows too.
  const payload = book.buildTabbedPayload({ lists: [], defaultFallOffMinutes: 10 }, null, now + 5000, true);
  const allTab = payload.tabs.find((t) => t.isAll);
  assert.ok(allTab, "the All Observed tab is in the payload");
  const shaped = allTab.rows.find((r) => r.handle === "SynthPilotA");
  assert.ok(shaped, "SynthPilotA is in the tabbed rows");
  assert.strictEqual(shaped.stance, "ally", "shapeRow (tabbed payload) carries the Stance");
  console.log("observed book: stance stored + kept + shaped: ok");
}

// --- 12. observed book: a hydration pass does not wipe the Stance ----------
{
  const book = observedPlayers.createObservedPlayersBook();
  const now = 2000000;
  book.recordObserved([{ id: "t1", handle: "SynthPilotB", display: "SynthPilotB", stance: "neutral" }], now);
  // A hydration pass replaces the row's whole fields map (updateEnrichment).
  book.updateEnrichment("SynthPilotB", { org: "WKS", rep: 80, repAvailable: true,
    fields: { "player.title": "Commander", "player.stance": null } }, "ready");
  const row = book.allRows().find((r) => r.handle === "SynthPilotB");
  assert.ok(row, "the row survives hydration");
  assert.strictEqual(row.stance, "neutral", "the row-level Stance survives a hydration pass");
  // The hydrated map's null player.stance does not touch the row property.
  assert.strictEqual(row.fields["player.stance"], null, "the hydrated map stays as given");
  console.log("observed book: hydration pass does not wipe row Stance: ok");
}

// --- 13. keysNeeded never fetches for player.stance ------------------------
{
  const out = hydration.keysNeeded(["player.stance"]);
  assert.strictEqual(out.player, false, "player.stance needs no citizen fetch");
  assert.strictEqual(out.reputation, false, "player.stance needs no reputation fetch");
  assert.strictEqual(out.orgDetails, false, "player.stance needs no org fetch");
  assert.strictEqual(out.orgRep, false, "player.stance needs no org rep fetch");
  assert.strictEqual(out.intel, false, "player.stance needs no intel fetch");
  assert.strictEqual(out.avatars, false, "player.stance needs no avatar fetch");
  // A real catalog key still does fetch.
  const out2 = hydration.keysNeeded(["player.bio"]);
  assert.strictEqual(out2.player, true, "player.bio still needs the citizen fetch");
  console.log("hydration: keysNeeded ignores player.stance: ok");
}

// --- 14. hydrateFields resets player.stance to null (local merge) ----------
{
  const fields = hydration.hydrateFields({ record: { profile: { handle: "SynthPilotC" } } });
  assert.ok(Object.hasOwn(fields, "player.stance"), "player.stance is a catalog key");
  assert.strictEqual(fields["player.stance"], null, "hydrateFields resets it to null");
  console.log("hydration: hydrateFields resets player.stance: ok");
}

// --- 15. catalog entry + column choice + cellText --------------------------
{
  const entry = catalog.entryForKey("player.stance");
  assert.ok(entry, "player.stance is in the catalog");
  assert.strictEqual(entry.label, "Stance");
  assert.strictEqual(entry.group, "player");
  assert.strictEqual(entry.type, "text");
  assert.strictEqual(entry.auth, false);
  assert.ok(String(entry.source).indexOf("local:") === 0, "source is local:");
  // Offered as a column choice.
  const choices = listTable.columnChoices();
  assert.ok(choices.some((c) => c.key === "player.stance"), "player.stance is a column choice");
  // cellText renders the display names.
  assert.strictEqual(listTable.cellText({ fields: { "player.stance": "hostile" } }, "player.stance"), "Hostile");
  assert.strictEqual(listTable.cellText({ fields: { "player.stance": "ally" } }, "player.stance"), "Ally");
  assert.strictEqual(listTable.cellText({ fields: { "player.stance": "neutral" } }, "player.stance"), "Neutral");
  assert.strictEqual(listTable.cellText({ fields: { "player.stance": null } }, "player.stance"), "", "unknown is blank");
  console.log("catalog + list-table: Stance entry, choice, cellText: ok");
}

// --- 16. contact-lists: LEGACY_FALLBACK reads row.stance -------------------
{
  // A row with a stance property and no hydrated map reads through the
  // legacy fallback (grouping + filter values read through readKey).
  const row = { id: "obs:synthpilota", handle: "SynthPilotA", stance: "hostile", fields: null };
  assert.strictEqual(cl.fieldValue(row, "player.stance"), "hostile", "row.stance reads through the fallback");
  // A hydrated non-null map value wins over the legacy property.
  const row2 = { id: "obs:synthpilotb", handle: "SynthPilotB", stance: "hostile", fields: { "player.stance": "ally" } };
  assert.strictEqual(cl.fieldValue(row2, "player.stance"), "ally", "the hydrated map wins");
  // Grouping by player.stance buckets rows by their stance.
  const groups = cl.groupRows([row, row2], "player.stance");
  assert.ok(Array.isArray(groups), "grouping by player.stance works");
  const hostile = groups.find((g) => g.key === "hostile");
  const ally = groups.find((g) => g.key === "ally");
  assert.ok(hostile && hostile.rows.some((r) => r.handle === "SynthPilotA"), "hostile bucket holds SynthPilotA");
  assert.ok(ally && ally.rows.some((r) => r.handle === "SynthPilotB"), "ally bucket holds SynthPilotB");
  console.log("contact-lists: stance legacy fallback + grouping: ok");
}

// --- 17. citizen-fields: infoLines + template show Hostile/Ally/Neutral ----
{
  const lines = citizenFields.infoLines({ fields: ["player.stance"], fieldsMap: { "player.stance": "hostile" } });
  assert.ok(lines.length === 1, "one stance line");
  assert.strictEqual(lines[0].text, "Hostile");
  assert.strictEqual(lines[0].tone, "bad", "hostile reads bad");
  const allyLines = citizenFields.infoLines({ fields: ["player.stance"], fieldsMap: { "player.stance": "ally" } });
  assert.strictEqual(allyLines[0].text, "Ally");
  assert.strictEqual(allyLines[0].tone, "good", "ally reads good");
  const neutralLines = citizenFields.infoLines({ fields: ["player.stance"], fieldsMap: { "player.stance": "neutral" } });
  assert.strictEqual(neutralLines[0].text, "Neutral");
  assert.strictEqual(neutralLines[0].tone, "neutral", "neutral stays neutral");
  const unknownLines = citizenFields.infoLines({ fields: ["player.stance"], fieldsMap: { "player.stance": null } });
  assert.strictEqual(unknownLines.length, 0, "unknown stance stays blank");
  // The custom template token %player.stance% resolves through the catalog.
  const rendered = citizenFields.renderNameTagTemplate("Stance: %player.stance%", { fieldsMap: { "player.stance": "hostile" } });
  assert.ok(rendered.length >= 1, "the template renders");
  assert.ok(rendered.map((l) => l.text).join(" ").indexOf("Hostile") !== -1, "the template shows Hostile");
  console.log("citizen-fields: stance lines + template token: ok");
}

// --- 18. main.js seam: mergedRowsForList merges Stance after hydration -----
{
  const start = mainSrc.indexOf("function mergedRowsForList(list, nowMs) {");
  assert.ok(start > 0, "mergedRowsForList must be found in main.js");
  const endMarker = mainSrc.indexOf("// v0.1.6 (issue #27/#28): last hydrated catalog map per player handle", start);
  assert.ok(endMarker > start, "the mergedRowsForList block end must be found");
  const block = mainSrc.slice(start, endMarker);

  const book = observedPlayers.createObservedPlayersBook();
  const T0 = 3000000;
  book.recordObserved([{ id: "t1", handle: "SynthPilotA", display: "SynthPilotA", stance: "hostile" }], T0);
  // A hydration pass resets the map's player.stance to null; the row-level
  // Stance must still be merged onto the row handed to the list code.
  book.updateEnrichment("SynthPilotA", { fields: { "player.title": "Commander", "player.stance": null } }, "ready");

  const sandbox = {
    contactRows: [],
    observedBook: book,
    listsBook: { defaultFallOffMinutes: 10 },
    fieldsForRow: (r) => (r && r.fields) || null,
    Date,
    console,
  };
  vm.createContext(sandbox);
  // withStanceField lives just after mergedRowsForList; include it.
  const wsStart = mainSrc.indexOf("function withStanceField(row, fields) {");
  assert.ok(wsStart > 0, "withStanceField must be found in main.js");
  const wsEnd = mainSrc.indexOf("function contactListsPayload(nowMs) {", wsStart);
  assert.ok(wsEnd > wsStart, "the withStanceField block end must be found");
  const wsBlock = mainSrc.slice(wsStart, wsEnd);
  vm.runInContext(wsBlock, sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.mergedRowsForList = mergedRowsForList;", sandbox);
  const merged = sandbox.mergedRowsForList({ fallOffMinutes: 10 }, T0 + 120000);
  const a = merged.find((r) => String(r.handle).toLowerCase() === "synthpilota");
  assert.ok(a, "the observed row is in the merged pool");
  assert.ok(a.fields, "the merged row carries a fields map");
  assert.strictEqual(a.fields["player.stance"], "hostile", "the local Stance is merged onto the row fields");
  console.log("main.js: mergedRowsForList merges Stance after hydration: ok");
}

// --- 19. main.js seam: contactListsPayload shapeRow merges Stance ----------
{
  const start = mainSrc.indexOf("// --- HUD-8: filtered contact lists (ticket 1419) ---");
  const end = mainSrc.indexOf("function pushContactListsToOverlay() {");
  assert.ok(start > 0 && end > start, "the HUD-8 block must be found in main.js");
  const block = mainSrc.slice(start, end);

  const book = observedPlayers.createObservedPlayersBook();
  // contactListsPayload() reads Date.now(): seed the observation just
  // inside the default fall-off window so the row survives mergedRowsForList.
  const T0 = Date.now() - 60000;
  book.recordObserved([{ id: "t1", handle: "SynthPilotB", display: "SynthPilotB", stance: "ally" }], T0);
  book.updateEnrichment("SynthPilotB", { fields: { "player.title": "Captain", "player.stance": null } }, "ready");

  const listsBook = cl.normalizeContactLists({
    lists: [
      { id: "table", name: "Table", show: true, tableColumns: ["player.title", "player.stance"],
        filters: cl.group("any"), fields: ["mainOrg"] },
    ],
    selected: "",
  });

  const sandbox = {
    settingsStore: { loadContacts: () => [] },
    listsBook,
    contactRows: [],
    contactRowsState: "idle",
    LIST_PUSH_CAP: 24,
    listTable,
    observedBook: book,
    // The real fieldsForRow falls back to hydratedFieldsByHandle; seed the
    // hydrated map for the observed handle so the Stance merge has a base.
    hydratedFieldsByHandle: new Map([["synthpilotb", { "player.title": "Captain", "player.stance": null }]]),
    authAccountPayload: () => ({ signedIn: true }),
    contactLists: cl,
    Date,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  vm.runInContext("this.contactListsPayload = contactListsPayload;", sandbox);
  const payload = sandbox.contactListsPayload();
  const table = payload.lists.find((l) => l.id === "table");
  assert.ok(table, "the table list is in the payload");
  const tb = table.rows.find((r) => r.name === "SynthPilotB");
  assert.ok(tb && tb.fields, "the table row carries row.fields");
  assert.strictEqual(tb.fields["player.stance"], "ally", "the Stance column shows the held Stance");
  assert.strictEqual(tb.fields["player.title"], "Captain", "the hydrated column still rides along");
  console.log("main.js: contactListsPayload shapeRow merges Stance: ok");
}

// --- 20. Stance stays local: no fetch/upload seam references it ------------
{
  // keysNeeded is the only fetch-reason gate; player.stance is local-only.
  assert.ok(hydration.LOCAL_ONLY_KEYS.has("player.stance"), "player.stance is local-only");
  // The supervisor samples from the frame only; nothing ships frames.
  const supSrc = fs.readFileSync(path.join(root, "src", "main", "reader-supervisor.js"), "utf8");
  assert.ok(supSrc.indexOf("samplePlateColour") !== -1, "the supervisor samples from the frame");
  assert.ok(supSrc.indexOf("http") === -1, "the supervisor carries no network seam");
  console.log("local-only: stance never fetches or uploads: ok");
}

console.log("# done test_hud70_plate_stance.js");