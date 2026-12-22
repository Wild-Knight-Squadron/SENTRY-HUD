# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1412 ([HUD-1] repo scaffold, license, app shell, checkpoint file)
- Branch: overlay-dev/t1412-hud-1-scaffold
- Head SHA: 0fe7802 (see `git log -1 --format=%h`)
- Status: complete (this ticket's scope)
- Last completed step: full scaffold committed and pushed - LICENSE
  (GPL-3.0-only), NOTICE (credits IRIS/Niteb1rd and SENTRY Overlay, fan
  disclaimer), THIRD-PARTY-NOTICES.md + licenses/ placeholder, package.json,
  main process (src/main/main.js), pure window helpers (src/main/game-window.js,
  window-policy.js), control/settings window, frameless transparent overlay
  window that follows the Star Citizen window and is click-through in play
  mode, drop-in overlay module packages/sentry-overlay-ui/ (documented data
  contract, no reader/lookup dependency), test runner (scripts/run-unit-tests.js)
  plus smoke test scripts/test_hud1_smoke.js, README, src/README.md module
  folder plan.
- Next step: HUD-2 (ticket 2 of the series). Nothing pending in HUD-1.
- Tests run and results: `npm test` (node scripts/run-unit-tests.js) - 1 file
  passed, 0 failed at head 0fe7802 (the smoke test covers game-window matching,
  geometry, mode/click-through policy and the drop-in module).
- Open questions: none.
- UNVERIFIED: the app starting and the overlay window opening on a real
  Linux desktop with a real Star Citizen window; Windows behavior; the real
  Electron binary has not been launched here (npm ci with the electron
  devDependency was not run in this session). These are checked by
  NAVCOM-Manager, not by the automated tests here.
- Commit state: complete. All work is committed and pushed on the branch.
