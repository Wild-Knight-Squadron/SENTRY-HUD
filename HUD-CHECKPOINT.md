# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1413 ([HUD-2] IRIS name reader and Star Citizen window capture)
- Branch: overlay-dev/t1413-hud-2-iris-reader
- Head SHA: (see `git log -1 --format=%h`)
- Status: IN PROGRESS (checkpoint push, work continuing this run)
- Last completed step: all HUD-2 code committed on this branch:
  (1) provenance docs (docs/SHARED-FILES.md, aea40ce);
  (2) capture policy src/main/capture-policy.js (736444b);
  (3) IRIS models + Rust source + build.sh + hash gate
  scripts/test_hud2_models_hashes.js (060fc80);
  (4) IRIS JS glue src/renderer/iris-reader/ (confirm.js, name-rules.js,
  rates.js, plate-color.js, iris-reader.js, iris-worker.js) + main-process
  reader supervisor src/main/reader-supervisor.js (30f1985);
  (5) unit tests test_hud2_capture_policy.js, test_hud2_confirm_rules.js,
  test_hud2_reader_supervisor.js (c29b4a0);
  (6) model SHA-256 hashes recorded in NOTICE, iris.wasm + cargo target
  git-ignored, checkpoint updated (57fe73a);
  (7) reader wiring: main.js reader on/off IPC (reader:set-enabled,
  reader:state), syncReaderState applying the capture policy (idle stops
  and unloads, waiting/fullscreen pause, capturing starts rounds),
  readerRound feeding the supervisor and pushing tags to the overlay
  window; overlay renderer draws confirmed tags over the hud:tags preload
  bridge (239c263); new test scripts/test_hud2_reader_wiring.js.
- Next step: final checkpoint + hand-back. The remaining piece that needs a
  developer with a Rust toolchain is the real frame capture: desktopCapturer
  grab of the Star Citizen window source -> iris.wasm detect_and_read ->
  supervisor round. The round driver currently feeds the supervisor with no
  frame (the pause path) until iris.wasm exists; the policy, supervisor,
  confirmation rules, overlay output and tests are all real and green.
- Tests run and results: `node scripts/run-unit-tests.js` -> 7 passed,
  0 failed (7 files) at 239c263 (2026-12-23 run).
- Open questions: none.
- UNVERIFIED: the wasm build (no Rust toolchain on this host; build.sh is
  committed and must be run by a developer with rustup + the
  wasm32-unknown-unknown target); Windows behavior; real in-game overlay
  with live Star Citizen; real desktop-capturer window sources on Linux
  (this host has no X display).
- Commit state: complete for this hand-in (all work committed and pushed)

## Work log

### 2026-12-23 00:03 UTC - Run started (runs 1-2, ended without a result)

- Branch overlay-dev/t1413-hud-2-iris-reader created from overlay-dev/t1412-hud-1-scaffold (1a51b8f).
- Ticket read: HUD-2 goal is to port/copy the IRIS WebAssembly reader and model files into SENTRY-HUD, capture only the Star Citizen window, confirm names with Overlay's rules, and output to the overlay module interface.
- Reference code reviewed: SENTRY-Overlay-Source native/iris-wasm/, src/renderer/iris-reader/, game-window.js, ocr.js capture paths.
- docs/SHARED-FILES.md created with origin repo/commit/path provenance table.

### 2026-12-23 00:37-02:03 UTC - Run 2 work (pushed before the run ended)

- aea40ce: docs/SHARED-FILES.md + checkpoint.
- 736444b: src/main/capture-policy.js (game-window-only capture, fullscreen
  notice, waiting/pause decisions, backoff).
- 060fc80: native/iris-wasm/ (models finder-R9f + reader-B2-x1 with
  calibrations and MODELS.md, Rust source, Cargo files, build.sh) +
  scripts/test_hud2_models_hashes.js (byte-for-byte hash gate).
- 30f1985: src/renderer/iris-reader/ glue (confirm.js, name-rules.js,
  rates.js, plate-color.js, iris-reader.js, iris-worker.js) +
  src/main/reader-supervisor.js (fingerprint backoff, confirmation feed,
  overlay tag mapping {id, display, x, y} fractions).
- c29b4a0: unit tests for the capture policy, confirm/name rules and the
  supervisor round logic; small supervisor fix.
- Suite green at c29b4a0: 6 passed, 0 failed.

### 2026-12-23 04:36 UTC - Run 3 started (this run)

- Resumed from c29b4a0 (branch head on origin), read this file, continued
  from "Next step".
- Verified suite green at c29b4a0 again (6 passed, 0 failed).
- 57fe73a: NOTICE now records the four model SHA-256 hashes (matching
  MODELS.md and SENTRY Overlay's NOTICE); .gitignore covers the built
  iris.wasm artifact and native/iris-wasm/target; checkpoint updated.
- 239c263: reader wiring. main.js: readerEnabled/readerTimer/readerUnloaded
  state, supervisor instance, pushTagsToOverlay/unloadReader/readerRound/
  startReaderRounds/stopReaderRounds/syncReaderState, ipcMain handlers
  reader:set-enabled + reader:state, overlay window preload
  (src/preload/overlay-preload.js, only sentryHud.onTags on hud:tags).
  overlay.js draws confirmed tags {id, display, x, y} fractions through the
  bridge and drops junk payloads. New test scripts/test_hud2_reader_wiring.js
  (overlay payload handling, narrow bridge, main.js wiring seams via vm
  slice). Suite 7 passed, 0 failed.
- UNVERIFIED: real desktop-capturer frame grab + wasm read (needs the Rust
  toolchain to build iris.wasm; the round driver feeds the supervisor with
  no frame - the pause path - until the artifact exists).
