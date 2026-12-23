# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1413 ([HUD-2] IRIS name reader and Star Citizen window capture)
- Branch: overlay-dev/t1413-hud-2-iris-reader
- Head SHA: (see `git log -1 --format=%h`)
- Status: HANDED IN (correction 3 addressed, tests green, reply posted)
- Last completed step: all HUD-2 code committed on this branch, PLUS the
  supervisor-review correction (5ef6866), correction 2 (9825885 +
  6377e84) and correction 3 (see work log):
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
  bridge (239c263); new test scripts/test_hud2_reader_wiring.js;
  (8) CORRECTION (5ef6866): real window capture wired - readerCaptureRound
  lists desktop-capturer window sources, picks ONLY the Star Citizen window
  source (never the whole desktop), grabs the frame (injectable capture
  surface, src/main/capture-round.js), reads it with the IRIS reader when
  iris.wasm exists, feeds the supervisor; exclusive-fullscreen notice is
  computed from the game window's _NET_WM_STATE and kept in reader:state
  (no more hardcoded false); reading pauses when Star Citizen is running
  but not in front (wmctrl stack order, frontmost first) or minimized
  (dashed geometry / WM_STATE); new test scripts/test_hud2_window_capture.js.
- Next step: hand-back. The remaining piece that needs a developer with a
  Rust toolchain is building iris.wasm (native/iris-wasm/build.sh): until
  it exists the reader factory stays null and rounds feed the supervisor
  with no frame (the pause path); the capture wiring, policy decisions,
  notice and tests are all real and green.
- Tests run and results: `node scripts/run-unit-tests.js` -> 9 passed,
  0 failed (9 files) at the correction-3 head (2026-12-23 correction-3 run).
- Open questions: none.
- UNVERIFIED: the wasm build (no Rust toolchain on this host; build.sh is
  committed and must be run by a developer with rustup + the
  wasm32-unknown-unknown target); Windows behavior; real in-game overlay
  with live Star Citizen; real desktop-capturer window sources on Linux
  (this host has no X display); the real getUserMedia/OffscreenCanvas grab
  in the capture-host window (stubbed in unit tests); the real wmctrl/xprop
  stack-order and _NET_WM_STATE reads on a live desktop (the parsers are
  unit-tested with synthetic output only).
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

### 2026-12-23 05:20 UTC - Run 4 started (correction run, review FAIL)

- Review FAIL (staff 14) named three missing items at d3fd693: window
  capture not wired (desktopCapturer never called, round driver a
  placeholder), the exclusive-fullscreen notice unreachable (hardcoded
  false), and no pause when the game is running but not in front.
- Resumed from d3fd693 in a scratch checkout (.scratch/sentry-hud-t1413).
- 5ef6866 (correction):
  - src/main/capture-round.js: injectable capture surface -
    listCaptureSources (window types only, never the desktop) and
    grabGameWindowFrame (validates the RGB24 frame shape, never throws).
  - main.js: readerCaptureRound lists sources, picks ONLY the Star Citizen
    window source via the policy, grabs the frame, reads it with the IRIS
    reader when iris.wasm exists, feeds the supervisor; the round driver is
    no longer a placeholder. readGameFrontness parses the wmctrl stack
    order (frontmost first); syncOverlay refreshes the in-front/hidden/
    fullscreen facts each poll; the fullscreen verdict comes from the game
    window's _NET_WM_STATE (xprop) and is kept in reader:state; the
    reader:set-enabled handler no longer hardcodes exclusiveFullscreen.
  - capture-policy.js: decideCaptureState pauses when the game is found but
    NOT in front or hidden; gameInFront/gameExclusiveFullscreen/
    windowHiddenFromWmctrl pure helpers.
  - game-window.js: parseWmctrlStackOrder/parseXpropStackOrder +
    gameWindowIsFrontmost (canonical hex normalization, junk never front).
  - Tests: new scripts/test_hud2_window_capture.js (stack order, frontmost
    verdict, hidden rules, not-in-front pause, fullscreen verdict,
    window-source grab, readerCaptureRound with synthetic capturer);
    test_hud2_capture_policy.js and test_hud2_reader_wiring.js retargeted
    to the new facts contract.
  (9) CORRECTION 2 (9825885, 6377e84): the four review items at 959b46d -
  - production grab: hidden capture-host renderer window
    (src/renderer/capture-host.html/.js, getUserMedia + OffscreenCanvas ->
    RGB24 base64; "screen:" ids rejected so the desktop is never captured)
    driven by main.js defaultGrabSourceFrame via executeJavaScript;
  - reader load: ensureIrisReader assigns the ported IrisReader to
    captureDeps.irisReader when iris.wasm exists (pause path when not);
    stopIrisReaderInstance in unloadReader; requireIrisReaderModule seam;
  - visible fullscreen notice: pushReaderState -> hud:reader-state, new
    src/preload/control-preload.js, src/renderer/settings.js +
    settings.html "Name reader" section (#reader-status, #reader-notice);
  - frontness: xprop _NET_CLIENT_LIST_STACKING primary (parseXpropStackOrder),
    wmctrl list order fallback only; gameWindowIsFrontmost takes an ignore
    list so the overlay's own rows never decide frontness;
  - tests: scripts/test_hud2_production_capture.js (new, covers all four
    items with synthetic fixtures); reader-wiring and window-capture tests
    retargeted to the new seams.
- Suite at 5ef6866: 8 passed, 0 failed (8 files).
- UNVERIFIED: real wmctrl/xprop reads on a live desktop; real
  desktop-capturer frame grab; wasm build (Rust toolchain).

### 2026-12-23 07:12 UTC - Run 5 started (correction 2, second review FAIL)

- Review FAIL (staff 14) at 959b46d named four items: production grab used
  renderer-only APIs in the main process; irisReader never assigned;
  fullscreen notice had no renderer surface; frontness used wmctrl list
  order and counted the overlay itself.
- Resumed from 959b46d in the scratch checkout; fixes implemented and
  committed:
  - 9825885: capture-host renderer window + defaultGrabSourceFrame;
    ensureIrisReader/stopIrisReaderInstance + requireIrisReaderModule;
    pushReaderState/hud:reader-state + control-preload.js + settings.js +
    settings.html notice section; xprop stacking order primary with the
    overlay ignored by title.
  - 6377e84: scripts/test_hud2_production_capture.js (vm-slice sandbox with
    the sandboxRequireIrisReaderModule seam; fixture wasm under os.tmpdir
    with finally cleanup); reader-wiring and window-capture test fixtures
    retargeted.
- Suite at 6377e84: 9 passed, 0 failed (9 files). Pushed 9825885..6377e84.
- Hand-back posted as Replied.

### 2026-12-23 10:12 UTC - Run 6 started (correction 3, third review FAIL)

- Review FAIL (staff 14) at abf26fb named two items:
  (1) settings.js loads at the START of body, before #reader-status /
  #reader-notice exist, so it returns early and never shows the notice;
  (2) _NET_CLIENT_LIST_STACKING is BOTTOM-TO-TOP (EWMH) but the parsers
  treated the first id as frontmost, reversing the real frontness verdict.
- Resumed from abf26fb in the scratch checkout; fixes:
  - settings.html: the settings.js script tag moved to the END of body,
    after the Name reader section (document order guarantees the elements
    exist); settings.js additionally defers to DOMContentLoaded when the
    elements are still missing instead of dropping the subscription.
  - game-window.js parseXpropStackOrder: the raw EWMH list is REVERSED so
    the returned order is frontmost first (matches parseWmctrlStackOrder
    and gameWindowIsFrontmost); the wmctrl fallback was already list order.
- Tests: test_hud2_window_capture.js xprop fixture rebuilt bottom-to-top
  with the expected reversed result; test_hud2_production_capture.js
  frontness sandbox now feeds a real bottom-to-top xprop fixture (game in
  the middle of the stack, overlay on top -> in front; game at the bottom
  under another window -> paused) and the notice test loads the real
  settings.html and asserts the script tag comes AFTER both reader
elements, plus a missing-elements DOMContentLoaded deferral case.
- Suite: see the head state above (9 passed, 0 failed).
- UNVERIFIED unchanged: wasm build, real display/capturer/WM behavior,
  Windows checks.
