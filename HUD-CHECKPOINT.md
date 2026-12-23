# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1413 ([HUD-2] IRIS name reader and Star Citizen window capture)
- Branch: overlay-dev/t1413-hud-2-iris-reader
- Head SHA: (see `git log -1 --format=%h`)
- Status: IN PROGRESS
- Last completed step: (fill in as work proceeds)
- Next step: (fill in as work proceeds)
- Tests run and results: (fill in)
- Open questions: none
- UNVERIFIED: Windows behavior, real in-game overlay with live Star Citizen
- Commit state: partial (work in progress)

## Work log

### 2026-12-23 00:03 UTC - Run started

- Branch overlay-dev/t1413-hud-2-iris-reader created from overlay-dev/t1412-hud-1-scaffold (1a51b8f).
- Ticket read: HUD-2 goal is to port/copy the IRIS WebAssembly reader and model files into SENTRY-HUD, capture only the Star Citizen window, confirm names with Overlay's rules, and output to the overlay module interface.
- Reference code reviewed: SENTRY-Overlay-Source native/iris-wasm/, src/renderer/iris-reader/, game-window.js, ocr.js capture paths.
- docs/SHARED-FILES.md created with origin repo/commit/path provenance table.
- Next: copy the IRIS files (models, Rust source, JS glue), build the wasm artifact, wire the reader into main.js with window capture and confirmation, add tests.
