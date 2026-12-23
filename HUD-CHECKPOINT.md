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
  test_hud2_reader_supervisor.js (c29b4a0).
- Next step: finish the remaining acceptance wiring in this run:
  (a) record the model SHA-256 hashes in NOTICE and git-ignore the built
  iris.wasm artifact + native/iris-wasm/target (checkpoint commit);
  (b) feed confirmed names into the overlay window (overlay.js tag payload
  from the supervisor output, through the documented overlay-module
  contract);
  (c) wire the supervisor + capture policy into main.js (reader on/off,
  pause when the game is not in front, stop capture and unload the reader
  when reading is off);
  (d) extend tests for the new wiring;
  (e) run `node scripts/run-unit-tests.js`, commit, push, final checkpoint.
- Tests run and results: `node scripts/run-unit-tests.js` -> 6 passed,
  0 failed (6 files) at c29b4a0 (2026-12-23 run).
- Open questions: none.
- UNVERIFIED: the wasm build (no Rust toolchain on this host; build.sh is
  committed and must be run by a developer with rustup + the
  wasm32-unknown-unknown target); Windows behavior; real in-game overlay
  with live Star Citizen; real desktop-capturer window sources on Linux
  (this host has no X display).
- Commit state: partial (checkpoint push; code continues this run)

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
- Next: items (a)-(e) above.
