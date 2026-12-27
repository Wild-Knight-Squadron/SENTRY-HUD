<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Changelog

All notable changes to SENTRY-HUD. The format follows Keep a Changelog;
the version numbers follow the SENTRY Overlay release line.

## [Unreleased]

### Fixed

- **Sign in with NAVCOM-ID on the Linux AppImage (issue #41).** Clicking
  "Sign in with NAVCOM-ID" now shows "Requesting sign-in code…" immediately,
  and while the code request retries against a busy server (HTTP 503) or an
  unreachable server the Account tab says what is happening instead of
  waiting in silence; Cancel stays active the whole time. On a Linux
  AppImage the verification page now opens through the system browser with
  a cleaned environment (the AppImage variables and the AppImage-injected
  library paths no longer leak into the launcher, which broke host
  browsers on Wayland), falling back across launchers to Electron's own
  opener. If no browser opens, the sign-in stays active and the Account
  tab gets an actionable note. The code row now has Copy code and Open
  browser buttons, and the empty Code / Verify at rows no longer stay
  visible while signed out (the CSS hidden-attribute override is gone).
- **Player-tag avatars drew far too large (issue #42).** The avatar
  sizing/placement code never ran (it sat after an early return in the
  placement step), so every avatar drew at its source image's intrinsic
  size (about 167 px for a standard 165x165 RSI player avatar), on top of
  each other and covering the name plate. Avatars now draw at a 42 px
  default (25% of that size) left of the name in slot order, the name
  plate shifts right by the avatar strip, and the drawn box is exactly
  the configured size including the 1 px border (border-box).

- **Ctrl+Shift+S interact-mode shortcut on Wayland (issue #3).** A crashed HUD
  copy no longer leaves its Wayland shortcut helper running while it holds
  the Ctrl+Shift+S binding, and a fresh HUD start is not left without its
  own helper. The helper now exits as soon as the HUD process that started
  it dies (by any means, including a crash), so the binding frees up for the
  next HUD run. If the helper exits before it could bind the shortcut, the
  running HUD restarts it a bounded number of times and reports the failure
  in the Overview tab. The helper also exits when the session bus
  disconnects instead of sitting around holding a dead session.
- **Name reader never kept player names (issue #17).** A nameplate that
  moves between reads (normal in-flight motion) now keeps its read history
  instead of starting a new unconfirmed plate on every pixel of drift, so
  moving plates confirm like still ones. And once a name is confirmed it
  stays in the overlay output on every round while the plate is still being
  seen, instead of being cleared on the next round; it leaves the overlay
  when the plate no longer appears. The Observed Players readout now fills
  in as well, since it is recorded from the names the overlay is pushed.
  An unchanged captured frame (a mostly still scene, where reading is
  skipped) no longer clears the confirmed names either: they stay while the
  picture is unchanged and leave only when the picture changes and the
  plate is gone.
- **Overlay visible when Star Citizen is not running (issue #13).** The
  overlay no longer shows from a leftover game process with no game window.
  A process-only row (detected with no window, the normal Wayland case)
  does not count as "game running" on its own; the reader's own capture is
  the proof the game window is on screen (a successful grab stamps liveness,
  the kept-alive stream staying live keeps the row on its own, and an ended
  capture is a one-way gone proof that only a fresh approved capture clears).
  A minimized or withdrawn game window does not count as running either, the
  show rule is one shared pure module, and the "keep overlay visible"
  choice now persists across restarts.
- **Lookup field focus (issue #14).** Opening the citizen lookup panel in
  interact mode now takes keyboard focus for the overlay window (after a
  short delay), so typing reaches the field even when interact mode was
  entered from the control window (some compositors keep focus with the
  window that was clicked). Play mode stays click-through and never takes
  the keyboard.
- **Sample widgets removed (issue #15).** The demo contacts widgets are no
  longer bundled with the HUD; the shared UI package no longer ships them.
- **One screen-share approval per capture (issue #16).** The HUD no longer
  asks for screen share twice (a chooser dialog followed by a second portal
  prompt): one approval covers the capture, the picked window is remembered
  across restarts, and an explicit stop/retry re-arms the chooser. Whole-
  desktop capture stays impossible.
- **Filtered contact list Remove button.** Clicking Remove on a filter row now removes that row. The button previously had no effect.
- **Name reader missed readable nameplates.** The reader now reads each
  nameplate separately, so player handles such as RADIOACTIVE_RAT and
  DIRTYXWOLF are read. (Names printed on ships, such as capital ship names,
  are not player handles.)
- **Filtered lists missing on the overlay at startup.** The overlay is now
  sent the contact lists when it finishes loading.
- **Control window slow to react to clicks.** Name reading moved off the
  process that handles the control window, frames are passed as raw image
  data instead of a large text copy, and the reader checks less often
  (about once a second instead of four times a second), so clicks on tabs
  no longer wait behind the reader.

### Added

- **Overlay layout editor (issue #43).** The Settings window gains an
  Overlay Layout tab: a live, scaled-down demonstration of the in-game
  name-reader overlay drawn with the real overlay modules and the current
  settings (sample players only - no real handles, no network). Drag a
  name tag to shift every detected tag by that offset, drag a filter-list
  widget to move it, and drag any item's edges or corners to resize it
  (name tags scale, list widgets scale their content). Grid snapping,
  alignment guides, arrow-key nudges and a Reset layout button are built
  in. Every change applies to the real overlay immediately and persists
  across restarts.

- **Avatar size option with live demo (issue #42).** The Name Tags tab
  gains an Avatar size slider (25-200%, step 5; 100% = 42 px, about
  11-84 px) with a percent + pixel readout and a reset-to-100% button.
  Beside it, a live demo draws a sample player tag with the SAME overlay
  module and stylesheet the in-game overlay uses, updates in real time
  while the slider moves, and follows the avatar toggles, the layout and
  the shown fields. The chosen size applies to the live overlay at once
  and is persisted across restarts.

- **Tray icon.** Every running SENTRY HUD instance shows a system tray icon
  on Linux and Windows. Its tooltip and menu show that instance's version
  (for example "SENTRY HUD 0.1.3"), so an older copy left running in the
  background can be told apart. The menu can show that instance's control
  window or quit that instance. If the tray cannot be created, the app
  still starts.

- **HUD-8: filtered contact lists** (ticket 1419). Filter player contacts
  by org, reputation, conduct, playstyle reports and handle. A list can
  include or exclude the players that are on one other list, or on all
  other lists (the cross-view rule, cycle-safe against the other lists' own
  rules). Shown lists appear in the overlay: arranged in interact mode and
  visible but dimmed and click-through in play mode. A control-window
  editor creates, changes, deletes, saves and refreshes the lists.
  Reputation, conduct and playstyle filters show an explicit "Reputation
  not available yet" state when the public reputation view does not answer,
  without breaking the other filters.
- **HUD-7: citizen and org lookup windows** (ticket 1418). Search or look
  up a handle / organization SID directly in a dedicated window (interact
  mode); results can be added to local contacts.
- **HUD-6: public reputation reports** (ticket 1417). Add a public
  reputation report (value + conduct / playstyle tags) for a confirmed
  contact, signed in with a NAVCOM-ID session.
- **HUD-5: optional sign-in** (ticket 1416). NAVCOM-ID device-code flow and
  SENTRY-API key sign-in; the credential stays in the main process.
- **HUD-4: interact mode** (ticket 1415). Enter with Ctrl+Shift+S, leave
  with Esc / Done; arrange the contacts widgets and the filtered lists.
- **HUD-3: contacts widgets** (ticket 1414). Public citizen lookups drawn
  as info lines next to each name, with a field picker.
- **HUD-2: IRIS name reader** (ticket 1413). Reads player names from the
  game window with the IRIS models.
- **HUD-1: scaffold** (ticket 1412). The app shell, the overlay window that
  follows the game window, the license and notices.

### Notes

- The public docs (USAGE, ARCHITECTURE, this changelog) were added at
  HUD-8; earlier steps carried only the README.
- Windows packaging and the real in-game overlay are verified by
  NAVCOM-Manager, not in this repository's unit tests.
