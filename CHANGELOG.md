<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Changelog

All notable changes to SENTRY-HUD. The format follows Keep a Changelog;
the version numbers follow the SENTRY Overlay release line.

## [Unreleased]

### Fixed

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
