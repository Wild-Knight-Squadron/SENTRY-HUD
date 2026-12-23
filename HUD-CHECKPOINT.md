# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1415 ([HUD-4] interact mode, lookup windows hidden outside it)
- Branch: overlay-dev/t1415-hud-4-interact-mode
- Base: overlay-dev/t1414-hud-3-contacts-widgets-v2 at 758227f (the accepted
  step 3 head, which carries every accepted HUD-2 correction on top of
  139badf). The original step 3 branch (6410df0, based on d3fd693) was sent
  back by the review; the v2 rebuild is the accepted step 3.
- Head SHA: (see `git log -1 --format=%h`)
- Status: COMPLETE for this hand-in (all work committed and pushed)
- Last completed step: HUD-4 interact mode (see work log below).
- Next step: none for this ticket. NAVCOM-Manager opens the draft PR from
  base 758227f...this branch head and runs the Windows checks. Later series
  steps (HUD-5+) branch from this head.
- Tests run and results: `node scripts/run-unit-tests.js` -> see the work
  log below for the counts at this head. The suite includes the new HUD-4
  test (test_hud4_interact_mode.js) plus the HUD-1..HUD-3 tests.
- Open questions: none.
- UNVERIFIED: Windows behavior; the hotkey on a real desktop session (the
  Linux hotkey is an Electron globalShortcut X11 grab: on a Wayland session
  the desktop may not deliver the combo - the control window's Mode section
  carries a toggle button as the no-hotkey path); real in-game overlay
  visuals with live Star Citizen; widget dragging is later steps (HUD-4 adds
  the mode state, the visibility rule and the sample widgets, not the drag
  handlers).
- Commit state: complete for this hand-in (all work committed and pushed)

## Work log

### 2026-12-23 - HUD-4 interact mode (ticket 1415)

- window-policy.js: the interact hotkey combo (CommandOrControl+Shift+S,
  the same combo SENTRY Overlay uses for config mode), the 300 ms trigger
  dedupe (shouldAcceptHotkeyTrigger, pure) - two hotkey backends can see
  one keypress and a double toggle is a net no-change.
- main.js: interact mode is owned by one entry point (setHudMode):
  - setHudMode(mode) applies the mode to the overlay window (click-through
    follows the mode strictly through window-policy) and re-applies the
    auxiliary-window visibility rule.
  - hotkeyToggleHudMode(now): hotkey trigger -> dedupe -> toggle.
  - globalShortcut.register at startup; unregisterAll on will-quit.
  - auxiliaryWindows registry + applyAuxiliaryVisibility: lookup/report
    windows (registered by later steps) are visible ONLY in interact mode
    (the lookupWindowsVisible rule from HUD-1, now wired).
  - IPC: hud:exit-interact (Done/Esc) and hud:set-mode (control-window
    toggle, "toggle" flips; anything else normalizes to play/interact).
  - _test seams: setHudMode, hotkeyToggleHudMode, auxiliaryWindowVisibility,
    applyAuxiliaryVisibility, syncAuxiliaryWindows, register/unregister
    auxiliary windows.
- overlay-preload.js: hud:mode channel (onMode) + exitInteract() action.
- overlay.js: shows/hides the interact-mode chrome (grid, "Interact mode"
  badge, Done button) from the hud:mode channel; passes the mode into every
  render; Esc and Done ask the main process to leave interact mode (the
  renderer never flips click-through itself). Junk mode falls back to play.
- overlay.html/overlay.css: chrome elements + styles (grid, badge, Done;
  raised opacity of the tag layer in interact mode; the Done button is the
  one pointer-events: auto element, reachable only when the window takes
  the mouse in interact mode).
- packages/sentry-overlay-ui: mode-driven rendering - interact mode draws
  the sample contacts widgets (SynthPilotA/SynthPilotB, made-up names) on
  top of the payload tags; play mode draws only the payload. README data
  contract updated. The module stays pointer-events: none; the host window
  decides click-through.
- settings.html/settings.js/settings-preload.js: the Mode section documents
  interact mode + the hotkey and carries a "Toggle interact mode" button
  routed through hud:set-mode (the no-hotkey path; same single entry
  point). settings.js keeps exactly one DOMContentLoaded registration
  (bootAll binds reader subscription + toggle).
- test_hud2_reader_wiring.js retargeted for the new preload surface
  (onMode/exitInteract) and the overlay.js sandbox (document.body,
  window.addEventListener). New test_hud4_interact_mode.js covers: mode
  switching, click-through outside interact mode (strict boolean), non-
  contacts windows hidden outside interact mode, Esc/Done exit paths,
  hotkey dedupe, the control-window toggle, and the sample-widget mode
  rule in the drop-in module.

### Earlier steps (accepted)

- HUD-1 scaffold: branch overlay-dev/t1412-hud-1-scaffold at 1a51b8f.
- HUD-2 name reader: branch overlay-dev/t1413-hud-2-iris-reader at 139badf
  (correction 3 head).
- HUD-3 contacts widgets: branch
  overlay-dev/t1414-hud-3-contacts-widgets-v2 at 758227f (the v2 rebuild
  on the accepted step 2 head; the original 6410df0 branch was sent back).