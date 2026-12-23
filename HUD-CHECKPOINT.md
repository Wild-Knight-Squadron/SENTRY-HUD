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
- Status: COMPLETE for the correction-3 hand-in (all work committed and pushed)
- Last completed step: HUD-4 interact mode + review correction 1 (widget
  drag/arrange with persisted positions) + review correction 2 (the drop
  round-trip: the widget stays where the player releases it) + review
  correction 3 (CSP-safe placement: the drawn widget really reaches its
  stored place; see the work log below).
- Next step: none for this ticket. NAVCOM-Manager opens the draft PR from
  base 758227f...this branch head, runs the Windows checks, and brings
  these corrections into the step 5 branch (overlay-dev/t1416-hud-5-signin,
  which started from the pre-correction head b6a5d31) with a normal merge.
- Tests run and results: `node scripts/run-unit-tests.js` -> 16 passed /
  0 failed at this head (base 758227f had 15; one new HUD-4 test file; the
  reader-wiring test was retargeted for the new moveWidget bridge entry).
- Open questions: none.
- UNVERIFIED: Windows behavior; the hotkey on a real desktop session (the
  Linux hotkey is an Electron globalShortcut X11 grab: on a Wayland session
  the desktop may not deliver the combo - the control window's Mode section
  carries a toggle button as the no-hotkey path); real in-game overlay
  visuals with live Star Citizen; the drag feel on a real desktop (the
  drag handlers are unit-tested with synthetic pointer events, not
  rendered here); pixel-level look of the chrome (layout/CSS is
  source-asserted, not rendered here).
- Commit state: complete for this hand-in (all work committed and pushed)

## Work log

### 2026-12-23 - HUD-4 correction 3: CSP-safe widget positions (ticket 1415)

The review (reply of 2026-12-23 13:57 UTC) found that the player still
could not see the widgets arranged: the overlay page ships
Content-Security-Policy style-src 'self', the browser REFUSES the inline
style attributes the render wrote ("Refused to apply inline style"), so
after every repaint the visible plate sat at left 0/top 0 even though the
attribute said the stored place, and the grab offset read the (empty)
style attribute and treated the start as the host origin. Fixed on this
same branch (style-src 'self' kept, no inline style attribute anywhere):

- packages/sentry-overlay-ui: tagHtml no longer emits any style attribute
  (the tag markup carries identity only; the info-block offset travels as
  data-left/data-top/data-max-width attributes). New pure export
  placeTagNode(node, placed) applies one placed box through the CSSOM
  (node.style.left/top = ...), which style-src 'self' allows; render
  applies every placed box through it right after insertion (the cfg
  seam cfg.applyPlacement lets a host or a stub DOM swap the applier).
- src/renderer/overlay.js: new drawnBox(node) reads the position that is
  ACTUALLY drawn (getBoundingClientRect - the visible box - with a CSSOM
  fallback for stub nodes); new applyBox(node, left, top) writes every
  drag position through the CSSOM (pointermove preview and the final
  pointerup application). The grab offset is read from drawnBox, so it is
  taken from the drawn place, not from a style attribute the page refuses;
  reportDrop inverts the drawn box through the module inverse (the
  coordinate-system fix from correction 2 is unchanged).
- packages/sentry-overlay-ui/README.md: the cfg contract documents
  applyPlacement and the CSP rule (no style attributes; CSSOM placement).
- tests (test_hud4_interact_mode.js extended): (1) markup carries no style
  attribute in either mode (the browser would refuse it) while the tag is
  still drawn and draggable; (2) placeTagNode writes the CSSOM (tag box
  and info-block offset); (3) the drop round-trip block now reads the
  repaint's drawn place through the CSSOM-applied node (the review's
  visible-box reading) - the drop place is kept and the raw-pointer
  defect still fails; (4) the drag-wiring block proves the grab offset is
  taken from the drawn place (widget drawn at 289/348, grab at 339/378 ->
  offset 50/30, the widget follows pointer minus offset); (5) a source
  gate keeps style-src 'self' in overlay.html and the README documents
  the CSP-safe placement. The review's Electron-visible-box check (the
  name plate's bounding rectangle stays at the drop place after the
  repaint) is NAVCOM's - the unit tests read the CSSOM-applied box and
  the rect-based grab, which is the same data the visible box reports.
  Suite 16 passed / 0 failed.

### 2026-12-23 - HUD-4 correction 2: the drop round-trip (ticket 1415)

The review (reply of 2026-12-23 12:54 UTC) found that the widget did not
stay where the player dropped it: the drag stored the raw pointer position
as the tag position, and the next repaint treated it as the detected point
and re-applied the anchor (default "right": left = px - nameWidth - gap,
top = py - nameHeight/2), so the widget jumped by the anchor offset (the
review measured ~95px left / ~10px up). Fixed on this same branch:

- packages/sentry-overlay-ui: new pure export positionForTopLeft(placed,
  host, left, top) - the inverse of layoutTag's point->box mapping. Given
  the placed box (anchor, nameWidth, nameHeight, gap) and a desired
  top-left, it returns the { x, y } anchor-point fractions that layoutTag
  would place the box at exactly that top-left, clamped into the
  placement's own valid point range (so the stored fraction can never be
  re-clamped into a different place). Works for every anchor; verified by
  a round-trip test over all eight anchors.
- src/renderer/overlay.js: the drag now keeps the grab offset (the pointer
  position relative to the widget's top-left, read from the placed box at
  pointerdown), so the widget stays under the pointer while dragging
  instead of jumping to it. The drop is reported through the module
  inverse (positionForTopLeft of the widget's last preview top-left), NOT
  the raw pointer position, so the stored position round-trips through the
  current anchor and layout: the repaint draws the widget at the same
  top-left the drag preview showed. The final pointer position is applied
  at pointerup too, so a click-drag-release without an intervening
  pointermove still drops at the release point. The render hook entry now
  carries the placed box (entry.placed) the inverse needs.
- packages/sentry-overlay-ui/README.md: the onTag entry shape and the
  positionForTopLeft export are documented.
- tests (test_hud4_interact_mode.js extended): (1) positionForTopLeft is
  the exact inverse of layoutTag for every anchor (round trip keeps
  left/top); (2) the full review scenario - SynthPilotA at the review's
  start position, grabbed with a keep-the-offset drag, dropped at a known
  point: the reported position is the anchor-inverse fraction and the
  repaint draws the widget at the same top-left the preview showed (the
  default right anchor included), while the raw-pointer fraction (the old
  defect) is asserted to NOT keep the place. The drag-wiring block now
  also asserts the grab offset is kept (the widget follows pointer minus
  offset) and the reported drop is the anchor fraction, not the pointer.
  Suite 16 passed / 0 failed.

### 2026-12-23 - HUD-4 correction: widget drag + persisted positions (ticket 1415)

The review (reply of 2026-12-23 12:06 UTC) rejected the hand-in because
the scope says interact mode "lets the player move and arrange contacts
widgets" and no later step adds this. Fixed on this same branch:

- src/main/widget-positions.js (new): the persisted positions book
  ({ id -> {x, y} }, 0..1 fractions). Pure module: normalization drops
  junk (non-finite, out of range, null/undefined/empty coordinates -
  Number(null) is 0, so null is skipped explicitly), one-entry validation
  for drag payloads.
- src/main/settings-store.js: the book is normalized on every load/write;
  new setPosition(id, x, y) validates + merges + persists; the field
  picker reset clears the arrangement too.
- src/main/main.js: widgetPositionBook loaded at startup and pushed with
  the widget settings payload (positions field); new IPC hud:widget-move
  (validates, stores, persists, pushes; a failed write never loses the
  live position; junk refused); reset clears the book; _test seams.
- src/preload/overlay-preload.js: moveWidget(entry) -> hud:widget-move
  (the one new bridge entry; nothing else exposed).
- src/renderer/overlay.js: the settings payload's positions book is kept
  and passed to every render as the module's overrides (a moved widget
  keeps its place across repaints); in interact mode the module calls the
  onTag hook per drawn tag and overlay.js binds pointerdown/pointermove/
  pointerup drag listeners that report the drop position (0..1 fractions
  of the host) through moveWidget. In play mode no drag listener ever
  reports (the renderer gates on the mode and the window is
  click-through, so no drag event can reach the renderer at all).
- packages/sentry-overlay-ui: render takes cfg.overrides (positions
  applied before placement), marks every tag data-draggable="1" in
  interact mode only, and calls cfg.onTag / cfg.onTagMove so the host can
  bind; the module itself never moves a widget. Sample tag text changed
  to "Drag to arrange" (matches what the build does). README updated.
- src/renderer/overlay.css: interact-mode tags are drag handles
  (pointer-events: auto + cursor: move, body[data-mode="interact"] only).
- src/renderer/settings.html: the Mode text now says the player can drag
  the contacts widgets to new places and the positions are kept after
  interact mode ends and after the app restarts; outside interact mode
  the widgets cannot be moved (matches the build).
- tests (test_hud4_interact_mode.js extended): moving a widget in
  interact mode reports one position (and only after a left-button
  press); the position is kept (settings store round trip through a fresh
  store instance = app restart); no moving in play mode (no draggable
  marks, no hook calls, renderer gate); overrides move the drawn tag;
  junk coordinate guards (null/undefined/empty are never 0); the
  hud:widget-move handler (valid move stores+persists+pushes, junk
  refused, failed persist keeps the live position); the moveWidget
  preload bridge entry. test_hud2_reader_wiring.js retargeted for the new
  bridge entry. Suite 16 passed / 0 failed.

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