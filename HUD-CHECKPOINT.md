# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1412 ([HUD-1] repo scaffold, license, app shell, checkpoint file)
- Branch: overlay-dev/t1412-hud-1-scaffold
- Head SHA: (updated by each checkpoint commit; see `git log -1 --format=%h`)
- Status: complete (this ticket's scope)
- Last completed step: full scaffold, license/notice files, app shell
  (main process, control window, frameless transparent overlay window),
  drop-in overlay module packages/sentry-overlay-ui/, test runner and smoke
  tests, README.
- Next step: HUD-2 (ticket 2 of the series). Nothing pending in HUD-1.
- Tests run and results: `npm test` (node scripts/run-unit-tests.js) - all
  test files passed, 0 failures. Last run at head of this branch.
- Open questions: none.
- UNVERIFIED: the app starting and the overlay window opening on a real
  Linux desktop with a real Star Citizen window; Windows behavior. These are
  checked by NAVCOM-Manager, not by the automated tests here.
- Commit state: complete. All work is committed and pushed on the branch.
