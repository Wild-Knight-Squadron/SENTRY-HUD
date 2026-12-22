# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1412 ([HUD-1] repo scaffold, license, app shell, checkpoint file)
- Branch: overlay-dev/t1412-hud-1-scaffold
- Head SHA: 92225d2 (see `git log -1 --format=%h`)
- Status: correction pushed; Linux real-launch check still open (see below)
- Last completed step: supervisor correction (FAIL on hand-in 4862) applied:
  (1) loadFile fix - rendererPath() now returns a filesystem path joined
  with path.join (no "file://" prefix), passed to BrowserWindow.loadFile()
  for both settings.html and overlay.html; (2) README.md expanded: what
  SENTRY-HUD is, what it does, build steps, stack, running, tests, and the
  GPL-3.0-only license statement; (3) package-lock.json committed so the
  Electron 31.7.7 devDependency install is reproducible; (4) new regression
  test scripts/test_hud1_loadfile_fix.js pins the fix (no file:// string
  into loadFile, helper returns an absolute path, both pages exist). Unit
  tests green: 2 files passed, 0 failed at head 92225d2.
- Next step: Linux real-launch verification of both windows (the supervisor
  requires the app to start on Linux and open the overlay window without
  ERR_FILE_NOT_FOUND). This host has no X display, no Xvfb and no root, so
  the real launch could not be run here; NAVCOM-Manager runs it. If it
  passes, HUD-1 is done and HUD-2 can proceed; if it fails, fix from the
  error output.
- Tests run and results: `npm test` (node scripts/run-unit-tests.js) - 2
  files passed, 0 failed at head 92225d2 (the smoke test covers game-window
  matching, geometry, mode/click-through policy and the drop-in module;
  the new regression test pins the loadFile path fix).
- Open questions: none.
- UNVERIFIED: the real Electron launch on a Linux desktop (this host has no
  display server and no root; npm install + electron binary installed but
  could not be launched - libnss3 is also missing here); the overlay window
  following a real Star Citizen window; Windows behavior. NAVCOM-Manager
  checks these.
- Commit state: complete for this correction. All work is committed and
  pushed on the branch.
