// SPDX-License-Identifier: GPL-3.0-only
/*
 * SENTRY-HUD-Source issue #47: the name reader misses a steady target for
 * several seconds. Regression tests for the three root causes fixed on this
 * branch:
 *
 * 1. A steady picture was not read again unless a plate was already waiting
 *    to confirm. Fixes covered here:
 *    - frameFingerprint() now hashes every pixel, so a small nameplate
 *      appearing or changing on an otherwise steady 3440x1440 frame counts
 *      as a change (the old ~4096-byte sample missed it);
 *    - detected-but-unread candidates (the finder saw a plate, IRIS could
 *      not read a name) keep the reader retrying a steady frame:
 *      supervisor.hasUnreadCandidates, a capped backoff while they are
 *      recent, and main.js readerCaptureRound needRead wiring;
 *    - a steady full-frame fingerprint with a CHANGED plate region (a plate
 *      moving in flight) is treated as a changed frame, so confirmation
 *      keeps running.
 * 2. Wrapped two-line names were read one line at a time. The iris.wasm
 *    source now also reads the rows joined top-to-bottom as one strip and
 *    accepts the joined read when it is plausible and scores at least the
 *    best single row (source-level gate; the real two-line read is a
 *    Windows/in-game check).
 * 3. Diagnostics: the HUD_READER_DEBUG per-round log now carries the
 *    unread-candidate count (source-level gate).
 *
 * Synthetic fixtures only (no real player handles, no Star Citizen data).
 */

"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const confirm = require(path.join(root, "src", "renderer", "iris-reader", "confirm.js"));
const supervisor = require(path.join(root, "src", "main", "reader-supervisor.js"));
const capturePolicy = require(path.join(root, "src", "main", "capture-policy.js"));
const captureLib = require(path.join(root, "src", "main", "capture-round.js"));

const FRAME_W = 3440;
const FRAME_H = 1440;

// A steady synthetic frame (deterministic content, no player data).
function steadyFrame() {
  const f = new Uint8Array(640 * 360 * 3);
  for (let i = 0; i < f.length; i += 61) f[i] = (i * 19) & 0xff;
  return f;
}

function makeSupervisor() {
  let nowMs = 10000;
  const sup = supervisor.createReaderSupervisor({
    confirm,
    policy: new confirm.ReadPolicy(),
    backoff: capturePolicy,
    now: () => nowMs,
  });
  sup.advance = (ms) => { nowMs += (typeof ms === "number" ? ms : 200); };
  return sup;
}

// A detect_and_read reply with ONE candidate the finder found but IRIS could
// not read (no name): the wrapped-two-line fragment / rejected-margin case.
function unreadReply(px, py, rows) {
  return {
    type: "result",
    items: [{ name: "", x: px, y: py, w: 220, h: 42, score: 0.8, rows: rows || 1, name_top: py - 10, dist_right: px + 220 }],
  };
}

function namedReply(handle, px, py) {
  return {
    type: "result",
    items: [{ name: handle, x: px, y: py, w: 220, h: 42, score: 0.91, rows: 1, name_top: py - 10, dist_right: px + 220 }],
  };
}

async function main() {
  // --- 1. Fingerprint: a small local change on a 3440x1440-sized frame counts
  // as a change (the old ~4096-byte sampled hash could miss it). ---
  {
    const W = 3440;
    const H = 1440;
    const base = new Uint8Array(W * H * 3);
    for (let i = 0; i < base.length; i += 97) base[i] = (i * 31) & 0xff;
    const fp0 = supervisor.frameFingerprint(base, W, H);
    assert.strictEqual(fp0, supervisor.frameFingerprint(base, W, H), "identical frames must fingerprint identically");
    // A nameplate-sized patch (220x42 px) somewhere the old sample stride
    // almost certainly skipped: the fingerprint MUST change.
    const patched = new Uint8Array(base);
    for (let y = 900; y < 942; y += 1) {
      for (let x = 2500; x < 2720; x += 1) {
        patched[(y * W + x) * 3] ^= 0xff;
      }
    }
    assert.notStrictEqual(
      supervisor.frameFingerprint(patched, W, H),
      fp0,
      "a small local change (nameplate-sized patch) must change the fingerprint"
    );
    // A single changed pixel far from the old sample must also count.
    const single = new Uint8Array(base);
    single[(1200 * W + 3000) * 3] ^= 0x01;
    assert.notStrictEqual(
      supervisor.frameFingerprint(single, W, H),
      fp0,
      "a single changed pixel must change the fingerprint"
    );
    console.log("fingerprint: small local change on 3440x1440 counts as change: ok");
  }

  // --- 2. Steady frame, FIRST read of a plate fails (candidate without a
  // name): IRIS must keep running on later unchanged rounds and the plate can
  // confirm within a few seconds. ---
  {
    const sup = makeSupervisor();
    const frame = steadyFrame();
    // Round 1: the finder sees a plate, the read fails (no name).
    const r1 = sup.round(frame, unreadReply(1720, 720), { width: FRAME_W, height: FRAME_H });
    assert.strictEqual(r1.tags.length, 0);
    assert.strictEqual(sup.hasUnreadCandidates, true, "unread candidate must keep the reader retrying");
    assert.ok(r1.delayMs <= supervisor.UNCONFIRMED_BACKOFF_CAP_MS, "backoff capped while unread retry is owed: " + r1.delayMs);
    // Rounds 2-4: the SAME steady frame; the read now succeeds. Because the
    // frame is unchanged the supervisor relies on the fresh reply feeding
    // confirmation (issue #47: the retry keeps rounds coming).
    sup.advance();
    const r2 = sup.round(frame, namedReply("SYNTHPILOTALP", 1720, 720), { width: FRAME_W, height: FRAME_H });
    assert.ok(r2.delayMs <= supervisor.UNCONFIRMED_BACKOFF_CAP_MS, "backoff stays capped during confirmation: " + r2.delayMs);
    sup.advance();
    const r3 = sup.round(frame, namedReply("SYNTHPILOTALP", 1720, 720), { width: FRAME_W, height: FRAME_H });
    sup.advance();
    const r4 = sup.round(frame, namedReply("SYNTHPILOTALP", 1720, 721), { width: FRAME_W, height: FRAME_H });
    assert.strictEqual(r4.tags.length, 1, "steady plate must confirm on the retry rounds");
    assert.strictEqual(r4.tags[0].display, "SYNTHPILOTALP");
    console.log("steady frame: first read failed, retries confirm the plate: ok");
  }

  // --- 3. Steady frame, plate NOT detected on the first round but detectable
  // later: it is retried without a picture change. Round 1 yields no items at
  // all (nothing to retry from), so the retry evidence comes from later
  // rounds. What matters: an unchanged frame with a fresh reply is always
  // fed to confirmation, and the delay never grows past the cap while a read
  // is owed. ---
  {
    const sup = makeSupervisor();
    const frame = steadyFrame();
    const r1 = sup.round(frame, { type: "result", items: [] }, { width: FRAME_W, height: FRAME_H });
    assert.strictEqual(sup.hasUnreadCandidates, false, "no candidates seen -> no unread retry evidence");
    // Round 2: the plate appears (the picture changed in reality; with the
    // per-pixel fingerprint the frame hash changes, but the supervisor is
    // driven with the SAME bytes here to prove the retry path itself).
    sup.advance();
    const r2 = sup.round(frame, namedReply("SYNTHPILOTBRAVO", 900, 500), { width: FRAME_W, height: FRAME_H });
    assert.strictEqual(r2.debug.unchanged, true, "same bytes -> unchanged for the supervisor");
    sup.advance();
    const r3 = sup.round(frame, namedReply("SYNTHPILOTBRAVO", 900, 500), { width: FRAME_W, height: FRAME_H });
    sup.advance();
    const r4 = sup.round(frame, namedReply("SYNTHPILOTBRAVO", 900, 501), { width: FRAME_W, height: FRAME_H });
    assert.strictEqual(r4.tags.length, 1, "a plate detectable on later rounds confirms without a picture change");
    assert.strictEqual(r4.tags[0].display, "SYNTHPILOTBRAVO");
    console.log("steady frame: plate detected on a later round confirms: ok");
  }

  // --- 4. Unread retry evidence expires: a steady picture that only ever
  // yields unread fragments must NOT pin the reader at the cap forever. ---
  {
    const sup = makeSupervisor();
    const frame = steadyFrame();
    sup.round(frame, unreadReply(1000, 400), { width: FRAME_W, height: FRAME_H });
    assert.strictEqual(sup.hasUnreadCandidates, true);
    sup.advance(supervisor.UNREAD_RETRY_MAX_MS + 1000);
    assert.strictEqual(sup.hasUnreadCandidates, false, "unread retry evidence must expire");
    // With nothing unconfirmed and no fresh reply the delay may grow again.
    sup.advance();
    const r = sup.round(frame, null, { width: FRAME_W, height: FRAME_H });
    assert.ok(r.delayMs > supervisor.UNCONFIRMED_BACKOFF_CAP_MS, "backoff grows again once retry evidence expired: " + r.delayMs);
    console.log("steady frame: unread retry evidence expires, backoff resumes: ok");
  }

  // --- 5. Region fingerprint: a steady full-frame hash with a CHANGED plate
  // region (plate moving in flight) is a changed frame; a truly identical
  // region stays unchanged. ---
  {
    const W = 640;
    const H = 360;
    const frame = new Uint8Array(W * H * 3);
    for (let i = 0; i < frame.length; i += 37) frame[i] = (i * 13) & 0xff;
    const box = { x: 300, y: 150, w: 120, h: 30 };
    const fp1 = supervisor.regionFingerprint(frame, W, H, box);
    assert.strictEqual(fp1, supervisor.regionFingerprint(frame, W, H, box), "identical region must fingerprint identically");
    assert.notStrictEqual(supervisor.regionFingerprint(frame, W, H, { x: 300, y: 160, w: 120, h: 30 }), fp1, "a shifted region must differ");
    // Change the pixels INSIDE the region only.
    const moved = new Uint8Array(frame);
    for (let i = (150 * W + 300) * 3; i < (180 * W + 420) * 3; i += 1) moved[i] ^= 0xff;
    assert.notStrictEqual(supervisor.regionFingerprint(moved, W, H, box), fp1, "changed pixels inside the region must change its hash");
    // Junk geometry is defensive, never throws.
    assert.strictEqual(supervisor.regionFingerprint(new Uint8Array(0), W, H, box), "");
    assert.strictEqual(supervisor.regionFingerprint(frame, W, H, null), "");
    console.log("region fingerprint: plate region sensitivity and junk guard: ok");
  }

  // --- 6. Supervisor: unchanged full frame + fresh reply keeps confirming a
  // held plate (the issue #30/#47 retry path on identical bytes). ---
  {
    const sup = makeSupervisor();
    const frame = steadyFrame();
    // Round 1: read + confirm progress on a changed frame.
    const r1 = sup.round(frame, namedReply("SYNTHPILOTCHARLIE", 700, 300), { width: 640, height: 360 });
    assert.strictEqual(r1.debug.unchanged, false);
    // Round 2: IDENTICAL bytes (unchanged), fresh reply: confirmation keeps
    // running (issue #30/#47: unchanged + fresh reply + unconfirmed plate).
    sup.advance();
    const r2 = sup.round(frame, namedReply("SYNTHPILOTCHARLIE", 700, 300), { width: 640, height: 360 });
    assert.strictEqual(r2.debug.unchanged, true);
    sup.advance();
    const r3 = sup.round(frame, namedReply("SYNTHPILOTCHARLIE", 701, 300), { width: 640, height: 360 });
    assert.strictEqual(r3.tags.length, 1, "plate confirms on the unchanged-frame retry rounds");
    assert.strictEqual(r3.tags[0].display, "SYNTHPILOTCHARLIE");
    console.log("supervisor: unchanged frames keep confirming a held plate: ok");
  }

  // --- 7. main.js readerCaptureRound: needRead stays true on an unchanged
  // frame while the supervisor has unread candidates (vm slice of the real
  // capture-round block, synthetic reader). ---
  {
    const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
    const start = mainSrc.indexOf("// --- real window capture (HUD-2 correction) ---");
    const end = mainSrc.indexOf("function stopReaderRounds()");
    assert.ok(start > 0 && end > start, "capture-round block must be found in main.js");
    const block = mainSrc.slice(start, end);

    const frameBytes = steadyFrame();
    let readerCalls = 0;
    const supervisorStub = {
      frameFingerprint: () => "steady-fp",
      round: () => ({ delayMs: 1000, tags: [], stats: { confirmedRead: 0, heldCount: 0, sentCount: 0 }, debug: {} }),
      hasUnconfirmedPlates: false,
      hasUnreadCandidates: true, // the fix: unread candidates keep reading
    };
    const sandbox = {
      captureLib,
      capturePolicy,
      readerSourceId: "window:9",
      rememberedWindow: null,
      settingsStore: null,
      windowMemory: require(path.join(root, "src", "main", "window-memory.js")),
      readerRoundInFlight: false,
      supervisor: supervisorStub,
      readerTimer: null,
      readerEnabled: true,
      readerRound: () => ({}),
      // Module-scope state the capture-round block reads.
      captureStreamGone: false,
      captureStreamLive: false,
      gameWindowLiveAt: 0,
      gameProcessExitedSinceGone: false,
      readerCaptureNotice: null,
      waylandPromptBlocked: false,
      IS_WAYLAND: false,
      WAYLAND_PORTAL_SOURCE_ID: "window:portal:0",
      captureDeps: {
        desktopCapturer: null,
        grabSourceFrame: async () => ({ bytes: frameBytes, width: 640, height: 360 }),
        irisReader: {
          loaded: true,
          load: async () => {},
          detectAndRead: async () => { readerCalls += 1; return { type: "result", items: [] }; },
          stop: () => {},
        },
      },
      defaultGrabSourceFrame: null,
      desktopCapturer: null,
      path,
      fs,
      __dirname: path.join(root, "src", "main"),
      requireIrisReaderModule: () => null,
      IRIS_WASM_PATH: path.join(root, "src", "renderer", "iris-reader", "iris.wasm"),
      pushReaderState: () => {},
      Date,
      Promise,
      Math,
      console,
    };
    // The block reads module-scope bindings the sandbox must provide; seed
    // them INSIDE the context after the slice (a slice-declared let would
    // shadow a host-side seed, LESSONS.md).
    sandbox.readerSupervisor = supervisorStub;
    vm.createContext(sandbox);
    vm.runInContext(block, sandbox);
    vm.runInContext("this.readerCaptureRound = readerCaptureRound;", sandbox);
    vm.runInContext("this.ensureIrisReader = ensureIrisReader;", sandbox);
    vm.runInContext("this.lastCapturedFingerprint = lastCapturedFingerprint;", sandbox);
    // The block redeclares captureDeps itself (its own slice copy), so a
    // host-side seed is shadowed (LESSONS.md): patch the sliced object
    // through the context after the slice runs.
    vm.runInContext(`
      captureDeps.grabSourceFrame = async () => ({ bytes: frameProbeBytes, width: 640, height: 360 });
      captureDeps.irisReader = {
        loaded: true,
        load: async () => {},
        detectAndRead: async () => { __readerCalls(); return { type: "result", items: [] }; },
        stop: () => {},
      };
    `, Object.assign(sandbox, {
      frameProbeBytes: frameBytes,
      __readerCalls: () => { readerCalls += 1; },
    }));
    // Seed the module-scope fingerprint the block compares against so round
    // 1 sees an UNCHANGED frame.
    vm.runInContext("lastCapturedFingerprint = readerSupervisor.frameFingerprint(frameProbeBytes, 640, 360);", sandbox);

    // Round 1: unchanged fingerprint (stub always returns the same fp), but
    // the supervisor still has unread candidates -> IRIS must run anyway.
    await sandbox.readerCaptureRound();
    assert.ok(readerCalls >= 1, "IRIS must keep reading an unchanged frame while unread candidates exist (calls=" + readerCalls + ")");
    // Now clear the unread evidence: unchanged + nothing pending -> skip.
    supervisorStub.hasUnreadCandidates = false;
    const before = readerCalls;
    await sandbox.readerCaptureRound();
    assert.strictEqual(readerCalls, before, "unchanged frame with nothing pending may skip IRIS");
    console.log("readerCaptureRound: unread candidates keep reading an unchanged frame: ok");
  }

  // --- 8. Source gates: the wasm reader joins wrapped rows; the debug log
  // carries the unread count. ---
  {
    const wasmSrc = fs.readFileSync(path.join(root, "native", "iris-wasm", "src", "wasm.rs"), "utf8");
    assert.ok(wasmSrc.includes("edges.len() >= 2"), "wasm reader must join multi-row candidates");
    assert.ok(wasmSrc.includes("j_left") && wasmSrc.includes("j_right") && wasmSrc.includes("j_cap"), "wasm reader must build the joined strip geometry");
    assert.ok(wasmSrc.includes("MIN_NAME_MARGIN"), "the joined read must still pass the margin check");
    const supSrc = fs.readFileSync(path.join(root, "src", "main", "reader-supervisor.js"), "utf8");
    assert.ok(supSrc.includes("hasUnreadCandidates"), "supervisor must expose the unread-retry evidence");
    assert.ok(supSrc.includes("UNREAD_RETRY_MAX_MS"), "unread retry evidence must be bounded");
    const mainSrc = fs.readFileSync(path.join(root, "src", "main", "main.js"), "utf8");
    assert.ok(mainSrc.includes("supervisor.hasUnreadCandidates"), "main.js needRead must include the unread-retry evidence");
    assert.ok(mainSrc.includes("unread=${db.unreadCandidateCount"), "the HUD_READER_DEBUG log must carry the unread count");
    console.log("source gates: wasm row join, supervisor evidence, debug log: ok");
  }

  console.log("# done test_hud47_steady_frame_retry.js");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
