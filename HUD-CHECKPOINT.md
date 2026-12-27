# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

## Current ticket: SENTRY-HUD-Source#23 (Combine #21 and #22 onto v0.1.4-dev and package v0.1.5-dev)

- GitHub issue: SENTRY-HUD-Source#23 ([HUD] Combine #21 and #22 onto
  v0.1.4-dev and package v0.1.5-dev; feature, p1; do NOT open/merge a
  PR, tag, or publish/replace any release or build; push only the
  working branch; HESK is not involved).
- Branch: release/0.1.5-dev
- Base: origin/main at 8c1853e (== a247857, the v0.1.4-dev line).
- Combine:
  1. Merged #21 (overlay-dev/p40-hud-21-wayland-pipewire-capture at
     de049fb) directly onto the base (clean; it is a direct child of
     a247857).
  2. Merged #22 (overlay-dev/p40-hud-22-lookup-window-focus at
     0508571) with a 3-way merge (merge base 4f8de50); resolved the two
     conflicts:
     - src/renderer/overlay.js: took the #22 side (the in-overlay lookup
       panel is gone; "Look up citizen / org" always routes through
       window.sentryHud.openLookup() to the dedicated focusable
       floating lookup window).
     - HUD-CHECKPOINT.md: kept both work-log entries in order.
  3. Issue #23 guard: takeOverlayKeyboardNow() (the #14 machinery) now
     applies setFocusable(true) BEFORE show()/focus() (KWin only grants
     focus to surfaces focusable at map time).
  4. Retargeted scripts/test_hud14_lookup_field_focus.js: it asserted
     the removed in-overlay panel; it now covers the dedicated lookup
     window routing, the interact-mode-only keyboard take, and the
     setFocusable-before-show/focus order.
- Tests: node scripts/run-unit-tests.js -> 31 passed, 1 failed, 32
  files. The 1 failure is the PRE-EXISTING test_hud12 blank-frame
  failure: the local src/renderer/iris-reader/iris.wasm build artifact
  (gitignored, sha256 39eec0dc..., not the expected e031e6ba...) yields
  1 item on a blank frame; it reproduces on the untouched base and is
  unrelated to this combine. iris.wasm was left untouched per the issue.
- Version: package.json bumped to 0.1.5 (same convention as the 0.1.4
  bump commit a247857: package.json only).
- UNVERIFIED: real KDE Plasma Wayland session, Windows build/launch,
  in-game overlay; the packaged Linux AppImage / Windows zip are NOT
  built here (no publication; packaging is a separate local step).

## Previous ticket: SENTRY-HUD-Source#21 (Wayland screen-share dialog never opens; name reader captures zero frames, v0.1.4)

- GitHub issue: SENTRY-HUD-Source#21 ([HUD] Wayland screen-share dialog
  never opens on launch or reader toggle; name reader captures zero
  frames; bug, p1; 5080>P40 routing, worked on the P40 lane per Joe's
  Dec 23 note; do not merge/tag/publish a release).
- Branch: overlay-dev/p40-hud-21-wayland-pipewire-capture
- Base: origin/release/0.1.4-dev at a247857 (the 0.1.4-dev line that
  contains the issue #16/#18/#19 code the issue's root cause cites;
  the dispatch's fallback base hud-0.1.3-reader-tray at 4f8de50 does
  NOT contain installWaylandDisplayMediaHandler/portal sentinel at all,
  so the cited lines 1555/1584-1593 only exist on the 0.1.4-dev line).
- Fix (main.js):
  1. Linux startup enables the Chromium WebRTCPipeWireCapturer feature
     switch before app.whenReady() (same switch as the sister overlay).
  2. installWaylandDisplayMediaHandler() now hands Chromium a VALID
     numeric DesktopMediaID placeholder (window:0:0) instead of the
     internal portal sentinel "window:portal:0" (which fails
     DesktopMediaID::Parse and made getDisplayMedia reject immediately,
     so the portal dialog never opened). The sentinel stays the internal
     main.js<->capture-host.js marker only.
  3. reader:set-enabled toggled back ON now clears the capture-host
     denial memory (new clearCaptureHostDenial helper) in addition to
     waylandPromptBlocked, so a reader off/on always gets a clean prompt
     attempt. stopCaptureStream routes through the same helper (and
     still stops the kept-alive stream via __sentryStopCapture).
  4. capture-host.js openPortalStream() logs a concise warning with the
     error name + message when getDisplayMedia fails (no source data).
- Issue #16 invariants preserved: one portal dialog (no getSources on
  Wayland), no prompt loop after cancel/refusal, whole-desktop (monitor)
  picks still rejected in capture-host.js, remembered pick unchanged.
- Tests: new scripts/test_hud21_wayland_pipewire_capture.js (4 blocks:
  feature switch on Linux before whenReady + not on other platforms;
  display-media handler passes a numeric DesktopMediaID and never the
  sentinel, system picker off, nothing installed outside Wayland;
  reader off/on clears waylandPromptBlocked + __sentryClearDenial;
  getDisplayMedia failure is logged with name+message). Proven red by
  stashing the fix (first assertion fails on the unfixed code).
- Suite: see the hand-in note on GitHub issue #21.
- Next step: none on this host. NAVCOM-Manager reviews and runs the
  live Wayland checks (the portal dialog actually opening is only
  verifiable on a real KDE Plasma Wayland session).
- UNVERIFIED: real KDE Plasma Wayland portal dialog, Windows.

## Previous ticket: SENTRY-HUD-Source#19 (restart case: overlay visible again after Star Citizen fully exits and restarts)

- GitHub issue: SENTRY-HUD-Source#19 ([HUD] Show the overlay again after
  Star Citizen fully exits and starts again; bug, p1; follow-up noted in
  the Dec 24 review of HUD issue #13; keep it a draft, do not merge/tag/
  publish a release, do not change the version).
- Branch: overlay-dev/hud-0.1.4-restart-visible
- Base: origin/overlay-dev/hud-0.1.4-combined-fixes at 48a2d2d (left
  unchanged; the combined draft stays available for review).
- Head SHA: see git log (checkpoint commits follow each step).
- Fix: main.js syncOverlay now clears the one-way gone proof
  (captureStreamGone) when the follow poll finds NO game row AND the Star
  Citizen process itself has FULLY exited (new checkGameProcessExited:
  /proc cmdline scan on Linux, tasklist image-name check on Windows,
  throttled, injectable test seam). A leftover process with no game window
  keeps the proof (the reader-off path must not show the overlay again).
  The check is a process check only: no getSources, no capture listing, no
  new ScreenCast prompt (issue #9). A fresh successful grab and the
  capture-ended report keep the existing proof semantics.
- Tests: new block 9 in scripts/test_hud10_wayland_observed_tabs.js
  (restart with the reader off clears the proof and the next launch shows
  the overlay with zero getSources/grabs; leftover process keeps the proof
  and stays hidden; reader-on restart re-acquires and shows). Proven red
  against the base 48a2d2d with a temporary driver (source gate +
  behavioral stub-checker mode), driver deleted before commit.
- Suite: `node scripts/run-unit-tests.js` -> 29 passed, 1 failed, 30
  files. The 1 failure (test_hud12_reader_plates_and_perf.js, blank frame)
  is the pre-existing local iris.wasm-artifact failure; it reproduces on
  the untouched base.
- Local builds (per the issue's done-when; LOCAL ONLY, no upload/tag/
  publish): see the hand-in note on GitHub issue #19.
- Next step: none on this host. NAVCOM-Manager reviews and opens the
  draft PR from 48a2d2d...overlay-dev/hud-0.1.4-restart-visible; Windows
  checks and the real in-game overlay need a machine with the game.
- UNVERIFIED: the real in-game overlay on a live Wayland session, Windows
  tasklist behavior, the pre-existing hud12 failure.
- Commit state: committed and pushed on
  overlay-dev/hud-0.1.4-restart-visible.

## Previous ticket: SENTRY-HUD-Source#18 (combined draft build of the six reviewed fixes)

- GitHub issue: SENTRY-HUD-Source#18 ([HUD] Combine reviewed fixes #3,
  #13, #14, #15, #16 and #17 into one draft build; Joe approved Dec 24,
  9:11 AM CT; keep it a draft, do not merge/tag/publish a release).
- Branch: overlay-dev/hud-0.1.4-combined-fixes
- Base: origin/overlay-dev/hud-0.1.3-reader-tray at 4f8de50 (the v0.1.3
  development line; main holds only a README).
- Head SHA: see git log (checkpoint commits follow each step).
- Status: DONE pending review. All six reviewed branches are ported onto
  the base as content (git merge is not runnable in this environment, so
  the port is file-by-file per the dep-branch-port skill; the issue only
  requires one branch containing all six fixes, not merge ancestry).
- Last completed step: the six branches ported, shared files merged,
  CHANGELOG updated for all six fixes, suite run at this head.
- Next step: none on this host. NAVCOM-Manager reviews and opens the
  draft PR; Windows checks and the real in-game overlay need a machine
  with the game.
- Tests run and results: `node scripts/run-unit-tests.js` -> see the
  hand-in note on GitHub issue #18. The pre-existing failure
  (test_hud12_reader_plates_and_perf.js, blank frame) reproduces on the
  untouched base 4f8de50; it is not caused by this port.
- Open questions: none.
- UNVERIFIED: the real in-game overlay on a live Wayland session
  (keyboard focus, one-approval capture, the visibility rule), Windows.
- Commit state: committed and pushed on
  overlay-dev/hud-0.1.4-combined-fixes.

## Previous ticket: SENTRY-HUD-Source#17 (name reader retention)

- GitHub issue: SENTRY-HUD-Source#17 ([HUD] Name reader never keeps player
  names: moving plates never confirm, confirmed names cleared next round,
  v0.1.3)
- Branch: overlay-dev/p40-hud-17-name-retain
- Base: origin/overlay-dev/hud-0.1.3-reader-tray at 4f8de50 (the v0.1.3
  development line; main holds only a README).
- Head SHA: 736c0b4 (correction: unchanged frames keep confirmed names,
  on top of 82fe3f0, the original two-defect fix).
- Status: DONE pending review (both reported defects fixed at 82fe3f0;
  the review gap - an unchanged frame clearing confirmed names - fixed
  at 736c0b4; GitHub issue set to in-review, note posted).
- Last completed step: the correction run - reader-supervisor.js keeps the
  last confirmed names on rounds whose frame fingerprint is unchanged
  (the reader is skipped on identical frames; the picture has not changed,
  so every plate seen is still on screen). A changed frame that no longer
  shows a plate still clears it; backoff unchanged.
- Next step: none on this host. NAVCOM reviews and runs the live checks.
- Tests run and results: `node scripts/run-unit-tests.js` -> 25 passed,
  1 failed, 26 files. The 1 failure (test_hud12_reader_plates_and_perf.js,
  blank frame) is the pre-existing local iris.wasm-artifact failure: it
  fails identically on the base with the changes stashed; reader/WASM
  untouched. The new regression section (test_hud17 section 7) was proven
  red without the fix.
- Open questions: none. The ship-name reads (BLIZZ0RD / MCCOOLIUS) noted
  in the review are separate from this issue, per the review itself.
- UNVERIFIED: real in-game overlay on a live Wayland session (names
  holding through a still scene), Windows.
- Commit state: 736c0b4 committed and pushed.

## Work log

### 2026-12-24 - issue #18: the six reviewed fixes combined (GitHub issue 18)

- The six reviewed branches (#3, #13, #14, #15, #16, #17; all based on
  4f8de50) are ported onto overlay-dev/hud-0.1.4-combined-fixes as a
  content port (git merge is not runnable in this environment; the issue
  requires one branch containing all six fixes, not merge ancestry).
- Single-branch files taken verbatim from each branch head; the shared
  files merged by hand:
  - src/main/main.js: #16's version as the base (the one-approval capture
    path, the window-pick memory, the Wayland display-media handler, the
    label in defaultGrabSourceFrame), then #13's visibility/liveness hunks
    (the shared show rule through overlay-visibility.js, the liveness
    stamps, the one-way gone proof, the keep-visible persistence, the
    ended-report handler), #14's keyboard-focus hunks (the
    hud:overlay-keyboard handler + takeOverlayKeyboardNow/
    scheduleOverlayKeyboardFocus), and #3's shortcut-helper-error hunk
    (shortcutHelperError reported through overlayStatusPayload).
  - src/main/settings-store.js: #16's version (the remembered-window book)
    plus #13's pieces (the overlay-visibility require, KEEP_VISIBLE_KEY
    normalization in load(), setKeepOverlayVisible, the export).
  - src/renderer/capture-host.js: #16's version plus #13's ended-report
    (reportedEnded / reportCaptureEnded through window.__sentryCaptureEnded,
    the per-stream re-arm and the track-ended report).
  - src/renderer/overlay.js: #14's version (the lookup-field keyboard
    request) plus #15's header-comment edit (the sample contacts widgets
    removed).
  - scripts/test_hud4_interact_mode.js: #16's version plus #13's sandbox
    bindings (overlayVisibility, gameOnScreenFlag, keepOverlayVisible,
    gameFound) and #14's requestOverlayKeyboard key in the exposed.api
    assertion.
  - scripts/test_hud2_reader_wiring.js: #16's version plus #14's
    requestOverlayKeyboard key.
- CHANGELOG.md: bullets for all six fixes (#3, #13, #14, #15, #16, #17).
- Suite: run at this head; the pre-existing test_hud12 blank-frame failure
  reproduces on the untouched base 4f8de50 (not caused by this port).

### 2026-12-24 - issue #17 correction: unchanged frames keep names

- Review gap (2026-12-24 07:31 UTC review comment): when a captured frame
  is identical to the previous frame the reader is skipped, and the
  supervisor round returned an empty tag list, so the overlay cleared the
  confirmed names until the picture changed again (names blink off in a
  mostly still scene; Observed Players also stayed empty).
- Fix: src/main/reader-supervisor.js round() returns the last confirmed
  names (confirmed.slice()) on unchanged rounds instead of []. The picture
  has not changed, so every plate seen on the last changed round is still
  on screen. A changed frame recomputes the output, so a plate that left
  the screen still clears (no stale names). Backoff/pause on unchanged
  frames unchanged.
- Regression: scripts/test_hud17_nameplate_retention.js section 7 -
  confirm on changed frames, then the same frame bytes with the reader
  skipped (reply null): the name stays on every unchanged round, survives
  the picture changing again, and a changed frame without the plate still
  clears it. Proven red with the fix stashed.
- CHANGELOG.md: the unchanged-frame behaviour folded into the existing
  issue #17 bullet.
- Suite: 25 passed / 1 failed (the pre-existing test_hud12 local
  iris.wasm-artifact failure, reproduced on the base). 0 new failures.

## Previous ticket: SENTRY-HUD-Source#1 (HUD-9 packaging path)

- Branch: overlay-dev/hud-9-packaging
- Base: overlay-dev/t1415-hud-4-interact-mode at 14947b6 (the accepted
  HUD-4 head). Step 1 rebuilt the verified content port (HUD-5..HUD-8 on
  top of the HUD-8 base eabd942) as a tree on 14947b6 so the accepted
  HUD-4 head is a real ancestor (`git merge-base --is-ancestor 14947b6
  HEAD` passes; git merge itself is not runnable in this environment).
- Head SHA: see git log (checkpoint commits follow each step).
- Status: DONE pending review (steps 1-4 complete; AppImage launch
  blocked on this host, needs a machine with libnss3 + FUSE + a display)
- Last completed step: Step 4 - the Linux AppImage built with the final
  config (npm run pack:linux -> dist/sentry-hud-0.1.0-linux-x64.AppImage,
  114378099 bytes, sha256 d2a4bc82469a2d3e79eb72d32e7d3207bbc22879897b493c4f7f821adfcdb315).
  The after-pack license check passed in the real build; the asar carries
  src + packages (UI code + OFL fonts) + package.json, iris.wasm is
  unpacked, the Rust toolchain output is not shipped.
- Next step: none on this host. NAVCOM-Manager reviews and opens the
  draft PR; the packaged-app launch check and the Windows zip build need
  a machine with libnss3, FUSE (or --appimage-extract) and a display,
  and Windows for the zip. Both are reported plainly in the hand-back.
- Tests run and results: `node scripts/run-unit-tests.js` -> 21 passed,
  0 failed (all HUD-1..HUD-8 tests + the new HUD-9 packaging test;
  ancestry check `git merge-base --is-ancestor 14947b6 HEAD` passes).
- Open questions: none.
- UNVERIFIED: the packaged Linux app launch (this host has no libnss3,
  no FUSE and no display; the binary stops at the dynamic linker), the
  Windows build and launch (this host is Linux-only), real in-game
  overlay, live public reputation endpoints (tests use mocked clients).
- Commit state: step 1 committed; checkpoint pushed with it.

### 2026-12-23 - HUD-9 step 4: Linux AppImage build (GitHub issue 1)

- GitHub issue: SENTRY-HUD-Source#22 ([HUD] Cannot type into the lookup
  text box in interact mode on KDE Plasma Wayland, v0.1.4-dev).
- Branch: overlay-dev/p40-hud-22-lookup-window-focus, based on
  origin/overlay-dev/hud-0.1.3-reader-tray at 4f8de50.
- Root cause: the overlay window is created focusable:false (play mode must
  never steal focus from Star Citizen); on KDE Plasma Wayland (Electron 31,
  XWayland + KWin) a runtime setFocusable(true) cannot reliably make the
  surface focusable, so an in-overlay lookup field never receives typing.
- Fix:
  - The lookup UI now lives in a dedicated frameless, FOCUSABLE floating
    window created focusable:true FROM BIRTH (KWin grants real keyboard
    focus on show and click), alwaysOnTop at screen-saver level,
    skipTaskbar, not resizable, positioned inside the current overlay
    bounds (upper-right, clamped).
  - Registered in auxiliaryWindows; a lookupOpenInInteract flag remembers
    the open state so re-entering interact mode restores it (show + focus
    + hud:lookup-focus to focus #lk-query), and an explicit Close clears
    the flag so it does not come back.
  - attachLocalInteractShortcut on the lookup window (Ctrl+Shift+S / Esc
    while typing).
  - overlay.js "Look up citizen / org" always routes through
    window.sentryHud.openLookup() (no in-overlay panel); the in-overlay
    lookup panel markup and its handlers were removed from overlay.html /
    overlay.js.
  - applyMode keeps the mode-bound setFocusable flip BEFORE show()/focus()
    as defensive hygiene; the overlay window stays focusable:false.
  - lookup-preload.js gained onFocusRequest (hud:lookup-focus); lookup.js
    focuses the query field on the request.
- Tests: new scripts/test_hud22_lookup_window_focus.js (5 sections);
  test_hud4_interact_mode.js sandbox retargeted (lookupWindow /
  lookupOpenInInteract / showLookupWindow seeded, fake aux window gained
  isVisible); test_hud7_lookup_windows.js + test_hud11 retargeted for the
  new bridge surface and the removed in-overlay panel.
  `node scripts/run-unit-tests.js` -> 25 passed, 1 failed, 26 files; the
  1 failure is the PRE-EXISTING test_hud12 blank-frame failure (local
  iris.wasm artifact; reproduces on the untouched base).
- Status: DONE pending review. Not verified: real KDE Plasma Wayland
  session (typing into the lookup box), Windows.

### 2026-12-23 - HUD-9 step 4: Linux AppImage build (GitHub issue 1)

- npm run pack:linux with the final config produced
  dist/sentry-hud-0.1.0-linux-x64.AppImage (114378099 bytes, sha256
  d2a4bc82469a2d3e79eb72d32e7d3207bbc22879897b493c4f7f821adfcdb315).
  The after-pack GPL-30 license check passed inside the real build.
- Package contents verified: the asar carries src/**, packages/**
  (the UI code and the bundled OFL fonts) and package.json; iris.wasm
  is unpacked next to the reader module; the Rust toolchain output
  (native/**) is not shipped (the models are compiled into the wasm).
- Launch check BLOCKED on this host: no libnss3, no FUSE (the AppImage
  refuses to mount; the extracted tree and the unpacked build both stop
  at the dynamic linker) and no display. The launch needs a machine
  with libnss3 + FUSE (or --appimage-extract) + a display; reported
  plainly in the hand-back.
- The Windows zip cannot be built on this Linux-only host; reported
  plainly in the hand-back.
- Ancestry: `git merge-base --is-ancestor 14947b6 HEAD` passes.
- Tests: node scripts/run-unit-tests.js -> 21 passed, 0 failed.

### 2026-12-23 - HUD-9 steps 2-3: packaging path + build docs (GitHub issue 1)

- electron-builder.yml (new): appId com.wildknightsquadron.sentry-hud,
  productName SENTRY HUD. Development builds only: Windows zip x64 and
  Linux AppImage x64; no deb/rpm/other targets. Unsigned
  (forceCodeSigning false, no automatic certificate discovery, no
  SignPath); a clearly marked AZURE TRUSTED SIGNING placeholder block is
  left in the win section for Joe's later setup. License notices (LICENSE,
  NOTICE, THIRD-PARTY-NOTICES.md) are copied into resources/ with every
  package via extraResources and checked by scripts/after-pack.js, which
  fails the build when one is missing.
- files: src/**, packages/** (the UI code and the bundled OFL fonts),
  package.json; the Rust toolchain output native/** is excluded from the
  package (the IRIS models are compiled into iris.wasm at build time via
  include_bytes!, so the runtime only needs the wasm artifact). iris.wasm
  is kept out of the asar (asarUnpack) so its path stays stable on both
  platforms and the reader can load it next to the main module.
- package.json: electron-builder added as a devDependency; pack:win
  (CSC_IDENTITY_AUTO_DISCOVERY=false electron-builder --win zip --x64)
  and pack:linux (electron-builder --linux AppImage --x64). Lockfile
  committed with the change.
- Settings and saved state stay under app.getPath("userData") (already
  the case: settings-store.js), outside the install folder, so updates do
  not wipe them - same as Overlay. The HUD has no debug-log or
  debug-upload settings, so the Overlay development-release rule has
  nothing to match here; no telemetry sharing was added.
- README.md: a "Development builds" section with the exact commands and
  the unsigned/notice/userData notes. Public and clean.
- Tests: node scripts/run-unit-tests.js -> 20 passed, 0 failed.

### 2026-12-23 - HUD-9 step 1: accepted HUD-4 merge content (GitHub issue 1)

- The accepted HUD-4 head 14947b6 (widget moving in interact mode, the
  drop round trip through the anchor inverse, CSP-safe placement) was not
  contained in the HUD-5..HUD-8 chain (HUD-5 branched from b6a5d31, before
  the HUD-4 corrections). Its content is now ported onto the HUD-8 base
  (widget-positions.js module, the hud:widget-move handler, the settings
  store positions book, the module drag surface + placeTagNode, the
  overlay.js drag wiring, the merged test assertions in
  test_hud4_interact_mode.js / test_hud2_reader_wiring.js).
- Rebuild note: git merge is not runnable in this environment, so the
  branch was rebuilt on 14947b6 with a commit carrying the exact verified
  port tree (git diff 19a715b HEAD prints nothing; the ancestry check
  passes). Reviewers should read the diff against the dep head instead of
  a merge commit.

### 2026-12-23 - HUD-8 correction (ticket 1419, review FAIL on 0023ed2)

- contact-lists-editor.js (new): the control-window editor. Loads the full
  saved book through sentryHudLists.book (the editing shape; the overlay
  payload is the display shape and is never used to rebuild the book), the
  rule catalog through sentryHudLists.catalog. Add / pick / delete lists,
  edit name, show toggle, filter rules (field/op/value, match all/any),
  the cross-view rule (off / on one other list / on all other lists, with
  the cycle-safe note) and the row fields. Save sends the whole book
  through sentryHudLists.set (the main process normalizes it as a unit,
  persists, rebuilds the rows and pushes); Refresh routes through
  sentryHudLists.refresh. No network in the renderer.
- main.js: new contact-lists:book IPC handler (the full saved book for
  editing). settings-preload.js: sentryHudLists.book added.
- settings.html: the "Filtered contact lists" section (#lists-editor) +
  the contact-lists-editor.js script tag (after the section). settings.css:
  the editor styles (.cl-*).
- overlay.js: the lists panel is no longer hidden by the mode (it stays
  visible in play and interact; applyChrome sets it visible always). The
  card class names changed from hud-lists-* to the overlay-lists-* classes
  that overlay.css actually defines (card/name/rows/row/handle/meta/note/
  empty/count).
- overlay.css: the panel gets the play/interact opacity treatment (dimmed
  0.72 in play, full in interact) instead of the hidden rule.
- overlay.html: #hud-lists no longer carries the hidden attribute.
- README.md: "What it does" no longer calls interact mode a later build
  step; the play/interact bullets describe the real behaviour (lists
  visible in both modes).
- docs/USAGE.md, docs/ARCHITECTURE.md, CHANGELOG.md (new): the series docs
  (this repo carried only README.md + docs/SHARED-FILES.md before). Public
  and clean: no private notes, IPs, hostnames, secrets or tokens.
- test_hud8_contact_lists.js: updated for the new sentryHudLists.book
  surface; new play-mode-visibility block (the panel is visible in play and
  interact, never mode-hidden, and the markup carries no hidden); the card
  class names are asserted against overlay.css; new editor block (loads the
  saved book, adds a list, saves the whole book through .set, refreshes
  through .refresh; the section + script are wired in settings.html).

### 2026-12-23 - HUD-8 filtered contact lists (ticket 1419)

- contact-lists.js: the ported Overlay view model (pure CommonJS, no
  Electron/network). PROPS handle/org (text), rep (num), conduct/playstyle
  (set); OPS text/num/set + known/unknown. rule/group/baseList/defaults
  (starter lists friends rep gte 50 + watch rep lt 30), normalizeList
  (id regex, name slice 38, limit 1..12 default 8, sort default handle),
  normalizeContactLists (<=32 lists, dedupe by id, defaults fallback,
  invalid list rejected as a unit), normalizeCrossView (off/in/notIn,
  target ""/"*"/viewId, junk -> off), validGroup (depth <=5, <=64 rules,
  value <=120 chars). Evaluation: matches (never throws; rep/conduct/
  playstyle null while the public reputation view is unavailable),
  include (base membership), baseIds, crossSet (one list's or the union
  of all other lists' base memberships; missing/self target -> inactive),
  includeIn (cycle-safe), bySort, select, selectIn, withRowLists.
  rowFromCitizen(handle, record, repView) -> row { id, kind, handle, org,
  rep, conduct, playstyle, repAvailable }.
- settings-store.js: the contactLists block (SETTINGS_KEY): load()/
  loadLists()/saveLists(book) normalize the book (missing or garbage ->
  defaults; an explicit empty lists array is respected).
- main.js: the lists book loaded at startup (initSettingsStore), row book
  rebuilt from the saved citizen contacts via the paced citizen lookup +
  optional public reputation views (only when a saved list uses a
  reputation field), contactListsPayload (shown lists + selected list,
  repUnavailable state, per-list row caps, totals), pushContactListsToOverlay
  (hud:contact-lists), the IPC handlers (contact-lists:get / :catalog /
  :set / :refresh / :payload), and the contacts add/remove hooks that
  rebuild the row book.
- overlay-preload.js / settings-preload.js: sentryHud.onContactLists on
  hud:contact-lists (overlay) and sentryHudLists get/catalog/set/refresh
  (control window).
- overlay.html/overlay.css/overlay.js: the interact-mode lists panel
  (#hud-lists): one card per shown list (name header, rows with handle +
  picked fields, the explicit "Reputation not available yet" note when
  the reputation view does not answer, empty state, per-list count).
  Hidden in play mode; the list widgets in the stage stay visible and
  click-through.
- test_hud8_contact_lists.js: 6 sections, synthetic fixtures only
  (SynthPilotA/SynthPilotB, mocked clients). Covers the view model +
  cross-view (off/in/notIn, one list vs all lists, cycle safety, deleted
  target inactive), the store round trip + garbage fallback, the main
  seams (row building, payload, repUnavailable), the preload surfaces and
  the overlay panel render (incl. junk payloads never throwing).

### 2026-12-23 - HUD-7 citizen and org lookup windows (ticket 1418)

- org-lookup.js: the pure public org client (createOrgLookup). GET
  /api/v1/orgs/{sid} (documented public lookup, no sign-in, no token),
  User-Agent names SENTRY-HUD, ~1 req/s pacing, LRU cache, 404 remembered,
  429/503 Retry-After + jitter, bounded retries; never throws. Placeholder
  records surface a "looking" state (the window re-asks on retry; no
  automatic re-check timer).
- public-search.js: the pure public search client (createPublicSearch). GET
  /api/v1/search?query=... (documented public lookup); results parsed
  defensively (only documented kinds survive, junk dropped, capped 20);
  short queries (<2 chars) never request; same pacing/cache/rate rules.
- lookup-model.js: the display model (pure UMD). citizenRows/orgRows turn
  one answer into ordered label/value rows (the citizen rows follow the
  widget field model's picks; hidden memberships never show; reputation
  fields are widget-only and never shown here); resultRows builds the
  search result cards; reportTarget builds the step-6 report target.
  Public fields only: a signed-in player sees no extra data (the
  signed-in extras the Overlay shows come from signed-in-only routes this
  window never calls).
- lookup.html/lookup.css/lookup.js + lookup-preload.js: the lookup window
  (a step-4 auxiliary window). Search or direct handle/SID lookup; results
  list with clickable cards; the answer shows the rows + "Add to contacts"
  (a local save) and, signed-in, "Add reputation report" (routes through
  the step-6 entry point). No network in the renderer; everything goes
  through the narrow sentryHudLookup bridge.
- settings-store.js: the contacts book (CONTACTS_KEY): loadContacts /
  addContact / removeContact. Public identities only ({ type, id, name,
  addedAt }); dedupe by type+id, capped 200; junk entries refused. No
  server write (a SENTRY-HUD contacts server route is a later step).
- main.js: lookup window factory (createLookupWindow, registered in
  auxiliaryWindows -> hidden immediately when interact mode ends) + the
  lookup IPC handlers (lookup:open / lookup:search / lookup:resolve /
  lookup:add-contact / lookup:report / lookup:close). lookup:resolve tries
  the citizen route first and falls back to the org route (a handle and an
  SID never collide). The rep:open-report handler was refactored into
  repOpenReportHandler so the lookup window reuses the step-6 entry point.
- overlay.html/overlay.css/overlay.js + overlay-preload.js: the
  "Look up citizen / org" action (interact mode only) opens the lookup
  window through lookup:open.
- test_hud7_lookup_windows.js: 11 sections, synthetic fixtures only
  (SynthPilotA/SynthPilotB, SYNTHORG, mocked fetch). Covers citizen
  lookup, org lookup, search (public route + short query), not found,
  rate limit (Retry-After honored), the display rows, the contacts book,
  the auxiliary-window wiring, the narrow preload bridge, the window
  logic (vm slice) and the overlay action (interact-mode only).

### 2026-12-23 - HUD-6 public reputation reports (ticket 1417)

- reputation-reports.js: the pure client (createReputationReports). Coded
  against the SENTRY-API draft contract (branch astra/public-reputation-api,
  schema sentry.reputation.public.v1). GET catalog (cached, frozen
  28-tag FALLBACK_CATALOG mirrors the contract), GET public view per
  citizen/org (cached), POST one entry. score null or integer 0..100; tag
  ids from the catalog only, max 8, no duplicates; 404 -> unavailable
  (flag off), 401 -> sign-in prompt, 403 -> refused (API key), 422 ->
  invalid, 429 -> rate-limited honoring Retry-After (capped at BACKOFF_CAP_MS
  60s). Paced ~1 req/s with Retry-After + jitter backoff. Never throws;
  the credential is per-call and never logged/cached/returned.
- main.js: report window (createReportWindow, a step-4 auxiliary window -
  registered in auxiliaryWindows, invisible outside interact mode, hidden
  not destroyed on close). rep:open-report / rep:submit / rep:cancel IPC.
  Submit requires a NAVCOM-ID session (the draft contract refuses API keys);
  a signed-out player is prompted. pushReportCatalog / pushReportAccount
  feed the window. The credential stays in the main process.
- report-preload.js: narrow sentryHudReport bridge (onCatalog/onAccount/
  onResult/submit/cancel only). report.html/report.css/report.js: the form
  (rep value, conduct + playstyle tag chips, anonymous checkbox, success /
  sign-in / unavailable / error states). No network in the renderer.
- overlay.js/overlay.html/overlay.css + overlay-preload.js: the
  "Add reputation report" action (interact mode only) opens the report
  window through rep:open-report.
- citizen-fields.js + contacts-settings.js: the public reputation widget
  extension point - optional Reputation / Top tags fields fed from repView;
  when the API does not return them the tag shows no reputation line and
  basic public lookups never depend on this.
- test_hud6_reputation_reports.js: 18 sections, synthetic fixtures only
  (SynthPilotA/SynthPilotB, SYNTHORG, mocked fetch). Covers signed-in
  submit, signed-out prompt, API-key refusal, score validation, the 8-tag
  cap, reputation unavailable (does not break lookups), rate limit
  Retry-After, public view, report window auxiliary visibility, preload
  bridge, overlay action, credential never reaches a renderer or log.

### 2026-12-23 - HUD-5 correction: device-code display in the control window

- Review finding (staff 14): the NAVCOM-ID device-code sign-in never showed
  the user code or the verification address - the Account section had a
  Code row that stayed hidden because nothing sent it from the main process.
- main.js: new broadcastDeviceSignIn(info) sends { userCode,
  verificationDisplay } on hud:device-signin to the control + overlay
  windows; startNavcomSignIn sends it right after /device/start succeeds and
  finish() always clears it (flow end, cancel or failure). The poll token,
  the pickup and the session token are never sent (source-level assertions
  in the test).
- settings-preload.js / overlay-preload.js: sentryHudAccount.onDeviceSignIn
  (control window) and sentryHud.onDeviceSignIn (overlay) subscribe to
  hud:device-signin.
- settings.html: new "Verify at" row (#account-device-url /
  #account-device-url-text) next to the Code row.
- settings.js: bindAccount wires onDeviceSignIn; the code + address show
  while sign-in runs and hide when it finishes, is cancelled or fails; a
  late payload after the flow ended never shows.
- test_hud5_signin.js: extended - the settings.js block asserts the code and
  address are shown during NAVCOM-ID sign-in and hidden afterwards (plus the
  late-payload case); the main.js block asserts the broadcast carries only
  the display values (no poll/pickup/token) and that finish() clears them;
  the vm slice drives the real mocked flow and records the hud:device-signin
  sends (shown then cleared).
- test_hud2_reader_wiring.js / test_hud4_interact_mode.js: the overlay
  preload key-list assertions retargeted for the new onDeviceSignIn entry.

### 2026-12-23 - HUD-5 optional sign-in (ticket 1416)

- auth-session.js: the account state machine (createAuthSession). One
  method active at a time (none / navcom-id / api-key). Credential
  encrypted via safeStorage (base64 ciphertext under authEnc, never plain
  text). No secure storage => memory-only session (never a plaintext
  fallback). Exports: AUTH_KEY, METHOD_NONE, METHOD_NAVCOM, METHOD_API_KEY,
  accountPayload, createAuthSession, isApiKeyShape, isHandle,
  normalizeMethod, persistableBook, restoreFromBook.
- navcom-signin.js: NAVCOM-ID device-code flow (RFC 8628 style). Functions:
  normalizeApiBase, apiRoot, deviceStartUrl, devicePollUrl, pickupRedeemUrl,
  meUrl, clampInt, safeVerificationUrl, displayUrl, normalizeUserCode,
  parseDeviceStart, classifyDevicePoll, deviceStatusText,
  isTransientStartError, createDevicePoller, pickupFromDoneUrl,
  startDeviceLogin, startDeviceLoginWithRetry, redeemPickup, checkApiKey.
  Allowlist: https://sentry.wildknightsquadron.com only. Verification host:
  navcom.ai only. API key: one-shot GET {apiBase}/api/v1/auth/me with
  Authorization: Bearer <key>.
- settings-store.js: saveAuth/loadAuth/clearAuth for the encrypted book.
  persistableBook stores authEnc as base64 ciphertext string.
- main.js: account IPC wiring (account:status, account:signin-navcom,
  account:signin-api-key, account:cancel-signin, account:signout; broadcast
  hud:account). restoreAccount on startup; startNavcomSignIn (device-code
  flow); startApiKeySignIn (key check). Renderer payloads carry only
  {method, signedIn, handle}.
- auth-state.js: renderer display model (UMD). normalizeAccount,
  statusText, methodVisibility. Pure display logic, no network/storage.
- settings-preload.js: sentryHudAccount bridge (status, signInNavcom,
  signInApiKey, signOut, cancelSignIn, onAccount).
- overlay-preload.js: sentryHud.onAccount bridge.
- settings.html/settings.js: Account section (sign in with NAVCOM-ID,
  use SENTRY-API key, sign out). API key input cleared after attempt.
  bindAccount() uses local accountStatusEl (not clobbering module-level
  statusEl for reader-status). bootAll() binds reader + toggle + account.
- overlay.html/overlay.css/overlay.js: account chip (read-only status in
  the overlay; actions live in the control window). Chip visible only in
  interact mode. overlay.js reads window.SentryHudAuth.
- test_hud5_signin.js: 590 lines, 8 sections. Synthetic fixtures only
  (SynthPilotA/SynthPilotB handles, mocked fetch). Covers: auth-session
  state machine, settings-store book storage, auth-state display model,
  secret logging scan, overlay account chip, settings account section,
  navcom-signin mocked API responses, main.js account IPC wiring.
  Async blocks collected in _pending array so '# done' prints last
  (runner requires last stdout line).
- test_hud2_reader_wiring.js / test_hud4_interact_mode.js: retargeted for
  the new preload surfaces (onAccount, sentryHudAccount).

### Earlier steps (accepted)

- HUD-1 scaffold: branch overlay-dev/t1412-hud-1-scaffold at 1a51b8f.
- HUD-2 name reader: branch overlay-dev/t1413-hud-2-iris-reader at 139badf
  (correction 3 head).
- HUD-3 contacts widgets: branch
  overlay-dev/t1414-hud-3-contacts-widgets-v2 at 758227f (the v2 rebuild
  on the accepted step 2 head; the original 6410df0 branch was sent back).
- HUD-4 interact mode: accepted head 14947b6 (correction 3 on top of
  b6a5d31); branch overlay-dev/t1415-hud-4-interact-mode.
## 2026-12-27 — SENTRY-HUD-Source#46 (shared 1-hour record cache)

- Branch overlay-dev/p40-hud-46-record-cache off origin/main d71c3ec; head b68c07a pushed.
- record-cache.js (1h records, 10m 404, 60s error; persisted; public + per-account partitions) wired into all five API clients; hydration TTL 1h; submit and sign-out invalidation; regression test scripts/test_hud46_record_cache.js; suite 47/47.
- Suite green, checkpoint pushed, comment + in-review pending.
