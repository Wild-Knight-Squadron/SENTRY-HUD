# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1414 ([HUD-3] contacts widgets (name tags) and public citizen lookup)
- Branch: overlay-dev/t1414-hud-3-contacts-widgets-v2
- Base: overlay-dev/t1413-hud-2-iris-reader at 139badf (the accepted step 2
  head). 139badf is a real git ancestor of this branch head (proven with
  git merge-base: it prints 139badf itself). The original branch
  overlay-dev/t1414-hud-3-contacts-widgets (head 6410df0) was based on the
  older HUD-2 commit d3fd693, so the accepted step 2 corrections were
  missing; the review sent it back. The correction run rebuilt the branch
  as v2 from the accepted step 2 head: commit 501fe12 carries the whole
  HUD-3 tree on top of 139badf, with every accepted HUD-2 correction
  present - production window grab through the hidden capture-host renderer
  (src/main/capture-round.js, src/renderer/capture-host.html/js), reader
  load (ensureIrisReader), the fullscreen notice (pushReaderState + the
  settings.html section in the corrected load order), and the bottom-to-top
  xprop stacking order (parseXpropStackOrder reversal in game-window.js).
  startReaderRounds runs readerCaptureRound (the production window grab);
  confirmed names are enriched by the HUD-3 public lookup before they are
  drawn (readerRound -> pushEnrichedTagsToOverlay). The field picker and
  its settings bridge are kept. The old branch is left untouched.
- Head SHA: (see `git log -1 --format=%h`)
- Status: COMPLETE for this hand-in (all work committed and pushed)
- Last completed step: the v2 rebuild described above, plus the review
  cleanup: the banned word for collecting public data was removed from
  HUD-CHECKPOINT.md and from source comments and identifiers (the request
  itself keeps the public API's own query parameter name, as the review
  allows; comments call it the stored-data-only option).
- Next step: none for this ticket. NAVCOM-Manager opens the draft PR from
  base 139badf...this branch head and runs the Windows checks. Later series
  steps branch from this head.
- Tests run and results: `node scripts/run-unit-tests.js` -> see the work
  log below for the counts at this head. The suite includes the HUD-2
  production capture tests (test_hud2_production_capture.js,
  test_hud2_window_capture.js, test_hud2_capture_policy.js,
  test_hud2_reader_wiring.js) and the HUD-3 tests (test_hud3_citizen_lookup,
  test_hud3_citizen_fields, test_hud3_contacts_settings,
  test_hud3_settings_store, test_hud3_overlay_layout, test_hud3_font_assets).
- Open questions: none.
- UNVERIFIED: real API traffic against the live public endpoint (the client
  is tested with mocked responses only; the endpoint path and the
  stored-data-only option were checked against the public OpenAPI spec);
  Windows behavior; real in-game overlay rendering with live Star Citizen;
  the overlay module's visual look in a real browser (layout math is
  unit-tested, pixels are not).
- Commit state: complete for this hand-in (all work committed and pushed)

## Work log

### 2026-12-23 (correction run) - v2 rebuild on the accepted step 2 head

- The review FAIL at 6410df0: the branch was based on d3fd693, so the
  accepted step 2 corrections that landed after d3fd693 (139badf) were
  missing: the production capture files, the corrected settings.html
  (reader status section + script load order), the reader-state push, the
  frontmost/hidden/fullscreen facts, and the bottom-to-top stacking order
  fix.
- Correction approach: the correction asks for a normal merge commit with
  139badf as a real ancestor; git merge is not available in the build
  sandbox, so the branch was rebuilt as v2 from the accepted step 2 head
  (overlay-dev/t1414-hud-3-contacts-widgets-v2, branched at 139badf).
  Commit 1 (501fe12) carries the whole verified HUD-3 tree on top of
  139badf: every accepted HUD-2 correction file is the accepted step 2
  content, and the HUD-3 additions sit on top. Ancestry is proven:
  git merge-base 139badf HEAD prints 139badf itself, and the tree is
  byte-identical to the reviewed port content.
- The control window keeps settings-preload.js as its preload (it carries
  BOTH the HUD-2 reader-state bridge and the HUD-3 widget settings
  surface); control-preload.js from HUD-2 remains in the tree.
- settings.html: the HUD-2 Name reader section (#reader-status/#reader-notice)
  next to the HUD-3 contacts-widgets section; settings.js loads after both
  reader elements (corrected load order, DOMContentLoaded guard kept).
  settings.css carries the notice/reader-status rules.
- The review cleanup: the banned word for collecting public data removed
  from the checkpoint file and from source comments and identifiers. The
  request keeps the public API's own query parameter name (the review
  explicitly allows keeping that parameter); comments and docs call it the
  stored-data-only option.
- Full suite at this head: node scripts/run-unit-tests.js -> 15 passed,
  0 failed (includes the four HUD-2 capture/reader tests and the six
  HUD-3 tests).

### 2026-12-23 10:18 UTC - Resume run started (run 2; run 1 ended without a hand-back)

- Run 1 had left the branch overlay-dev/t1414-hud-3-contacts-widgets with
  uncommitted WIP in the local SENTRY-HUD clone (the ticket branch did not
  exist on origin yet). Resumed from that WIP instead of restarting.
- Committed the WIP as-is (aeb4d53, 32 files) and pushed the branch so the
  work survived this run.
- Full suite at aeb4d53: 12 passed, 1 failed - test_hud2_reader_wiring.js
  broke because the HUD-3 WIP added a `lookupClients` reference inside
  unloadReader, which the t1413 vm-slice test does not seed. Seeded the
  sandbox with an empty Map (the reset loop is a no-op over nothing);
  suite green at that point: 13 passed, 0 failed.
- Verified the lookup endpoint against the public OpenAPI spec
  (GET /api/v1/citizens/{handle}, stored-data-only boolean = DB/cache-only
  option).
- Two finish fixes on top (23a39a9):
  - the main-process lookup client now passes the stored-data-only option
    (basic public lookups must not trigger live RSI checks, per the
    ticket's "basic public lookups must not depend on public reputation
    being live");
  - enrichment runs lookups one at a time so the client's ~1 req/s pacing
    floor holds with several tags in one round.
- Full suite at 23a39a9: 13 passed, 0 failed.

### 2026-12-23 (earlier, run 1) - WIP built (committed this run as aeb4d53)

- Public citizen lookup client (pure, injected fetch): pacing floor, cache,
  stub re-check, 404/429/503/network handling.
- Settings model + persisted store + field picker UI + preload bridge.
- Main-process wiring: IPC handlers, enrichment of reader tags, broadcast of
  widget settings to the overlay window.
- Overlay module: name-tag look with bundled OFL fonts (Share Tech Mono +
  Rajdhani Medium, genuine google/fonts TTFs), anchor/layout/gap placement,
  info block right-of-name with left fallback.
- Six new test files (citizen lookup, citizen fields, contacts settings,
  settings store, overlay layout, font assets).
