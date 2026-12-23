# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1414 ([HUD-3] contacts widgets (name tags) and public citizen lookup)
- Branch: overlay-dev/t1414-hud-3-contacts-widgets
- Base: overlay-dev/t1413-hud-2-iris-reader (139badf)
- Head SHA: (see `git log -1 --format=%h`)
- Status: COMPLETE for this hand-in (all work committed and pushed)
- Last completed step: all HUD-3 work committed on this branch:
  (1) WIP checkpoint of the interrupted run (aeb4d53): public citizen lookup
  client src/main/citizen-lookup.js (pacing ~1 req/s, LRU+TTL cache, stub
  re-check floor 15-30 s, 404/429/503/network handling, injected fetch),
  settings model src/main/contacts-settings.js (fields catalog + 8 anchors +
  stacked/inline + gap, documented reputation/tags extension point), persisted
  store src/main/settings-store.js, field mapper src/renderer/citizen-fields.js,
  field picker src/renderer/contacts-widget-picker.js + settings-preload.js +
  settings.html section, main.js enrichment wiring (widget-settings:get/set/
  reset + widget-field-catalog IPC, lookup cache reset on reader off),
  overlay module name-tag look (packages/sentry-overlay-ui CSS with bundled
  OFL Share Tech Mono + Rajdhani Medium, cyan plates, glow, 120 ms fade-in,
  anchor/layout/gap placement) + bundled fonts + tests
  test_hud3_citizen_lookup/fields/contacts_settings/settings_store/overlay_layout/
  font_assets;
  (2) finish fixes (23a39a9): stored-data-only lookups (scrape: false on the
  main-process client - basic public lookups must not trigger live RSI
  checks), one-lookup-at-a-time enrichment so the pacing floor holds with
  several tags, and the t1413 reader-wiring vm test seeded with the new
  lookupClients module-scope binding.
- Next step: none for this ticket. NAVCOM-Manager opens the draft PR from
  base 139badf...this branch head and runs the Windows checks. Later series
  steps branch from this head.
- Tests run and results: `node scripts/run-unit-tests.js` -> 13 passed,
  0 failed (13 files) at 23a39a9 (2026-12-23 run).
- Open questions: none.
- UNVERIFIED: real API traffic against the live public endpoint (the client
  is tested with mocked responses only; the endpoint path and scrape=false
  option were checked against the public OpenAPI spec); Windows behavior;
  real in-game overlay rendering with live Star Citizen; the overlay module's
  visual look in a real browser (layout math is unit-tested, pixels are not).
- Commit state: complete for this hand-in (all work committed and pushed)

## Work log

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
  (GET /api/v1/citizens/{handle}, scrape boolean = DB/cache-only option).
- Two finish fixes on top (23a39a9):
  - the main-process lookup client now passes scrape: false (stored-data-only,
    per the ticket's "basic public lookups must not depend on public
    reputation being live" and the no-live-RSI-checks intent);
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
