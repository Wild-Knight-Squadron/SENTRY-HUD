<!-- SPDX-License-Identifier: GPL-3.0-only -->
# Changelog

All notable changes to SENTRY-HUD. The format follows Keep a Changelog;
the version numbers follow the SENTRY Overlay release line.

## [Unreleased]

## [0.1.10 (Development Release)] - 2026-12-30

> **Development release warning.** This build may not be stable and may not
> have passed a complete security or legal review. It is provided as-is for
> testing only; debug logging is on by default as documented in the README.
> Do not treat it as a supported or production-ready release.

Since the last published development release (v0.1.9-dev, December 29, 2026)
the user-visible changes group as follows:

- **Reorder filter-list fields and columns:** Move up / Move down controls
  change the order of fields and table columns in each filter list (#72).
- **Conduct tag definitions:** the report form and profiles explain conduct
  tags, and the report form adds No Mercy, Miner and Hauler (#73).

### Added

- **Reorder the filter-list fields and table columns (issue #72).** Each
  filter list in the Filter Lists tab now shows its selected "Shown on each
  row" fields and its selected "Expanded table columns" in an ordered list
  with Move up / Move down buttons (the Name Tags pattern). The saved order
  is what the overlay widget draws: table headers and cells follow the
  `tableColumns` order, and the compact rows follow the saved `fields` order
  for the values 0.1.9 already drew (main org, reputation, conduct, playstyle
  and the two local sighting times) instead of their fixed sequence. Lists whose saved fields are in the default order render unchanged; the player name stays the
  first column and avatar toggles stay left of the name. No new settings
  keys and no new persistence path - the order rides the existing
  `fields` / `tableColumns` arrays and the Save lists button.

- **Conduct tag definitions and three new tags (issue #73).** The reputation
  report window shows what every conduct tag means before you pick it (the info button, hover
  or keyboard focus; reading a definition never selects the tag), and a note
  under the conduct tags states they describe in-game conduct only and point
  real-world threats at RSI or the relevant platform. The report form and the
  profile viewer gained the approved negative conduct tag **No Mercy** and the
  neutral playstyle tags **Miner** and **Hauler**. Definitions come from the
  catalog's `description` field; when it is missing or unusable the client
  falls back to its locally stored plain-text copy for known conduct tags.
  Playstyle tags never carry definitions. The catalog may grow: the client
  never pins the tag count.

### Fixed

- **First seen / Last seen regression test:** the test now uses a fixed clock
  and checks the rendered compact-row values, including their selected order.

## [0.1.9 (Development Release)] - 2026-12-29

> **Development release warning.** This build may not be stable and may not
> have passed a complete security or legal review. It is provided as-is for
> testing only; debug logging is on by default as documented in the README.
> Do not treat it as a supported or production-ready release.

Since the last published development release (v0.1.8-dev, December 28, 2026)
the user-visible changes group as follows:

- **Faster name detection:** a newly appeared nameplate gets its first read
  within about 1 second (#66).
- **Stable player records:** observed players are keyed by their citizen
  handle, with First seen / Last seen fields and retained local data (#67, #69).
- **Custom templates:** the Settings Name Tags tab lists available template
  field names and lets you insert them (#68).
- **Nameplate Stance:** local nameplate colors identify Hostile, Ally and
  Neutral players, and filter lists can match on that Stance (#70, #71).

### Added

- **Nameplate Stance (issue #70, Nameplate Stance part 1).** The reader
  classifies red, green and white nameplates as Hostile, Ally or Neutral.
  An unknown or ambiguous color gives no stance rather than a guess. Stance
  is stored on the observed-player record and is available as a local-only
  list column, grouping field and name-tag template field. This stays local;
  nothing sends frames, colors or Stance anywhere.

- **Test privacy cleanup.** Replaced a personal identifier in two existing
  test fixtures with a neutral synthetic handle.

- **Template field-name lookup (issue #68).** The Advanced: custom
  template section of the Settings Name Tags tab now has an "Available
  field names" reference: every `%fieldname%` placeholder the template
  accepts, listed from the shared field catalog (never a hard-coded
  copy), grouped by category with plain-English labels, legacy aliases
  in their own group, private-intel fields marked "needs sign-in", and
  avatar/image keys marked as not usable in templates. A filter box
  narrows the list by token or name, and clicking a row inserts the
  exact token at the cursor in the template textarea, previewing and
  saving it exactly like typing does. No network, no innerHTML, CSP
  unchanged.

- **First seen / Last seen list fields + retained fall-off data (issue
  #69).** The overlay filter-list widgets gained two local-only catalog
  fields, "First seen" and "Last seen": selectable as expanded table
  columns (drawn at all times) and as compact-row fields, formatted as
  readable local times (time of day for today, date + time for an earlier
  day). They read the name reader's session sightings only - selecting
  them makes no SENTRY-API requests - and a saved contact that was never
  observed shows the empty placeholder. Falling off a list's fall-off
  window now only hides the player from that list's view: entries that
  aged out of every list move to a retained in-memory store (bounded
  separately, default 2000 handles) instead of being deleted by the
  200-entry cap, and a returning player comes back with the original
  first-seen time and all retained org / reputation / field data. The
  explicit Clear action still clears everything. Observed entries are
  keyed by the stable citizen handle when known, so a display name that
  differs from the handle can no longer strand a record (compatible with
  issue #67's canonical-handle keying).

- **Stance filter-list rules and editor picker (issue #71, Nameplate Stance
  part 2).** Filter lists can match on the local nameplate Stance
  (Hostile / Ally / Neutral): "is", "is not", "is one of", "has a value"
  and "is unknown", plus the ordinary text operators. The rule editor shows
  Stance in the field menu and offers the three states from a picker (a
  select for "is"/"is not", checkboxes for "is one of") instead of free
  text. Stance rules are local only: no sign-in and no SENTRY-API lookups.

### Fixed

- **Initial name detection delay (issue #66).** The reader loop scheduled its
  next capture round with the supervisor's unchanged-frame backoff delay
  (up to 10 s), so a nameplate that appeared during that sleep was not looked
  at until the sleep ended — the 5-10 s first-detection gap. The loop now
  keeps a fixed ~1 s cadence: every round still does only the cheap change
  check (grab the frame through the kept-alive capture stream and hash it),
  and the IRIS read runs only when the picture changed, a plate is still
  unconfirmed, or a detected-but-unread candidate is retrying. A nameplate
  that appears during the backoff window now gets its first read within about
  1 s of appearing and is confirmed within about 3 s. The supervisor's
  backoff delay is still computed and reported (stats and reader state), and
  the existing #17 retention, #30 unconfirmed-plate cap and #47
  unread-candidate retry behavior are unchanged.

- **Observed-player lists show org/field values when the display name differs from the handle (issue #67).** The session book now keys observed-player rows by the stable citizen handle (the lookup record's `profile.handle`) instead of the player's display name, and a row recorded under the display name while a lookup was still pending is folded into the handle key when the lookup confirms, so no duplicate row is created. The enrichment and field-hydration passes key their writes by the same handle, so the overlay filter-list widget and the Observed Players list now show the same org, reputation and selected field values as the name tag. After enrichment updates the observed rows, the overlay filter-list payload is pushed right away (previously it waited up to the 15 s refresh timer). Star Citizen telemetry stays local; nothing here reads or shares telemetry.

## [0.1.8 (Development Release)] - 2026-12-28

> **Development release warning.** This build may not be stable and may not
> have passed a complete security or legal review. It is provided as-is for
testing only; debug logging is on by default as documented in the README.
> Do not treat it as a supported or production-ready release.

Since the last published development release (v0.1.7-dev, December 28, 2026)
the user-visible changes group as follows:

- **SENTRY-API record cache:** public search now reuses the shared 1-hour
  record cache (#61), so repeat searches within the hour are served locally
  instead of the network, across HUD restarts.

### Added

- **Public search on the shared record cache (issue #61).** The public
  search client now reads through the shared 1-hour record cache first
  (scope public) and stores successful results with the 1-hour TTL, so a
  second search for the same target within the hour makes no network
  request and a HUD restart within the hour is served from the local cache
  file. 404s keep the short 10-minute negative TTL; transient errors stay
  in client memory for at most 60 s and are never persisted. Unloading the
  name reader no longer wipes the shared cache (only the client's own
  in-memory state), and the main process passes the shared record cache
  instance to the search client like the other public clients. A successful
  reputation write still invalidates the cached view for that target, so
  the next view fetch re-asks.

### Notes

- Star Citizen telemetry stays strictly local: the HUD does not read
  telemetry, and the record cache stores only SENTRY-API lookup results
  under their short TTLs - never errors or credentials.

## [0.1.7 (Development Release)] - 2026-12-28

> **Development release warning.** This build may not be stable and may not
> have passed a complete security or legal review. It is provided as-is for
testing only; debug logging is on by default as documented in the README.
> Do not treat it as a supported or production-ready release.

Since the last published development release (v0.1.6-dev, December 26, 2026)
the user-visible changes group as follows:

- **Name reader and overlay placement:** collision-aware name tag placement
  (#50), advanced custom name tag template (#49), global show-field-names
  toggle for name-tag field labels (#48), steady-frame reader retries with
  per-pixel fingerprints and two-line handle joining (#47), and the join
  fixes that keep the #50 layout and #43 overlay editor working together.
- **Filter lists and table view:** always-shown expanded table columns
  (#44), grouped lists that show their players, collapse/expand and
  new-player attention (#45), and group rows that hydrate their fields when
  expanded or when columns are selected.
- **Overlay layout editor and avatars:** the drag/resize Overlay Layout tab
  (#43), avatar size option with a live demo and the avatar-placement fix
  (#42).
- **Sign-in:** NAVCOM-ID sign-in browser launch on the Linux AppImage with
  progress feedback, Copy code / Open browser buttons and the hidden-row fix
  (#41).
- **SENTRY-API record cache:** the shared 1-hour record cache module (#51,
  part 1) and the wiring of the citizen, org, reputation, intel and search
  clients into it (#56, part 2), with regression tests for cross-lookup
  reuse, restart persistence within the hour, the short 404 / error miss
  TTLs, no persisted errors or credentials, and per-account isolation.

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

- **Filter lists show the selected extra columns at all times (issue #44).**
  The columns picked under "Expanded table columns" in a filter list's
  settings now show on the overlay list widget all the time: in play mode as
  well as interact mode, and without clicking Expand. Grouped lists keep
  their group headers and show the columns under each group, and the
  combined overlay layout does the same. Expand only changes how many rows
  the list shows; it no longer hides the chosen columns. The sort headers
  and the Expand button stay interact-only, because the overlay is
  click-through in play mode. A list that picked no columns keeps the
  compact rows, and those rows now also show the Main org, Reputation,
  Conduct and Playstyle details when they are checked under "Shown on each
  row".
- **Grouped filter lists drew blank player rows in the overlay (issue #45).**
  A grouped list widget showed the group header (value + count) but one
  empty line per player underneath: the grouped rows carried only the raw
  player identity, not the display name the overlay renders. The grouped
  rows now carry the same display shape as the flat rows (display name, and
  the hydrated field values for the table view), and the overlay falls back
  to the player handle when a name is missing, so every player shows under
  their group.
- **Name reader missed a steady target for several seconds (issue #47).**
  Looking at a target for a few seconds no longer depends on the picture
  changing: a steady frame whose first read of a nameplate failed keeps the
  reader retrying (detected-but-unread candidates keep the round coming and
  cap the backoff), the frame fingerprint now hashes every pixel so a small
  nameplate appearing on a steady 3440x1440 picture counts as a change, a
  moving plate is proven non-steady by its own region hash, and a player
  name wrapped onto two lines is read as one joined handle instead of
  one-line-at-a-time fragments. The HUD_READER_DEBUG per-round log now also
  reports the unread-candidate count.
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
  nameplate separately, so visible player handles on nameplates are read.
  (Names printed on ships, such as capital ship names, are not player
  handles.)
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

- **Grouped filter lists: players under each group, collapse/expand, and
  new-player attention (issue #45).** A grouped list now shows all of the
  players of a group under the group header (group name or identifier +
  player count), expanded by default, in both the per-list cards and the
  combined layout. In interact mode, clicking a group header collapses or
  expands just that group (a chevron and an accessible button-style
  control); the state is kept for the session, across re-renders and the
  periodic refresh, and in play mode the overlay stays click-through with
  the groups keeping their state. When a new player joins a collapsed
  group, that player briefly appears as a row under the group for 10
  seconds to grab your attention, then folds back into the collapsed group;
  a new player in an expanded group can have their row flash for the same
  window instead. Two options on the Filter Lists tab's "Grouped lists"
  section - "Temporarily show new players in collapsed groups (10 seconds)"
  and "Flash new players in collapsed groups" - are both on by default and
  can be turned off independently (the flash checkbox is disabled while the
  temporary display is off); changes save immediately and reach the overlay
  without a restart.

- **Collision-aware name tag placement (issue #50).** Name tags are now
  placed by a small deterministic layout pass: each tag keeps its preferred
  spot (the spot it would have been drawn at) whenever that spot is clear,
  so uncrowded scenes look exactly like before. When tags would overlap, the
  crowded tag is placed in the nearest free slot around its anchor (sides,
  diagonals, then edge-aligned rows and columns next to already-placed tags),
  so tags stay as close to their player as possible without overlapping
each other. A short hysteresis keeps a tag from flickering between slots as
  the anchor jitters, a dragged tag is pinned where the player drops it,
  and known player-name plates are avoided as soft obstacles (a tag never
  overlaps another tag to avoid a name). Placement runs through the existing
  CSSOM path only, so the overlay page CSP is unchanged.
- **Advanced custom name tag template (issue #49).** Name tags can now use
  a custom template: free text, line breaks and %fieldname% placeholders
  filled from each citizen's fields. The template is written in the settings
  (optional, off by default), keeps the player's own line breaks, and a
  reputation line takes the reputation tone. Unknown placeholders are kept
  as typed.
- **Shared 1-hour SENTRY-API record cache (issue #51, part 1 of the #46
  record cache).** A new shared cache module keeps successful SENTRY-API
  records for one hour, bounded by size (least recently used first) and
  mirrored to a file under the user data folder so records survive restarts
  within the hour. The file is written atomically (temp file plus rename),
  a corrupt file starts empty and never blocks startup, and expired entries
  are dropped on load. Only successful records are persisted: public ones
  always, private intel records together with a stable per-account
  partition, so one signed-in account can never be served another
  account's private intel. The credential is never part of a key, partition
  or persisted value. Not-found answers keep their short negative TTL and
  transient errors are never persisted. Sign-in, sign-out and account or
  API-key changes drop the previous account's private entries; public
  records stay cached. Wiring the citizen, org, reputation, intel and
  search clients to this cache is part 2 (issue #46 part 2).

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
