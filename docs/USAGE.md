<!-- SPDX-License-Identifier: GPL-3.0-only -->
# SENTRY-HUD usage

A plain-words guide to using SENTRY-HUD. The app is a lightweight
heads-up display for Star Citizen: it reads player names from the game
window, looks them up on the public SENTRY API and draws each player's
SENTRY data next to the name.

## Starting the app

Run the app from the repository root:

```
npm install
npm start
```

The control/settings window opens on launch. The in-game overlay window
stays hidden until a Star Citizen window is found; the overlay then follows
that window.

## Tray icon

Each running copy of SENTRY HUD puts an icon (a cyan radar target) in the
system tray, on Linux and on Windows. Hold the mouse over it to see which
version that copy is, for example "SENTRY HUD 0.1.3 (process 12345)". This
makes an older copy left running in the background easy to spot: each copy
has its own icon with its own version. Right-click the icon for a menu with
the version, **Show control window** (brings that copy's control window
back, even if it was closed) and **Quit SENTRY HUD <version>** (closes only
that copy). A left click also shows the control window.

On Linux the tray icon uses the StatusNotifier tray, which KDE Plasma
supports natively. Plasma may put new icons in the hidden-icons arrow of
the system tray. If the tray icon cannot be created, the app still starts.
Copies from builds made before the tray icon was added (0.1.2 and earlier)
do not show one.

## Play mode and interact mode

- **Play mode** is the default. The overlay is click-through (it never
  takes the mouse) and draws name tags with SENTRY data next to each player
  name. The filtered contact lists stay visible, dimmed and click-through.
- **Interact mode** lets you arrange the overlay. Enter it with
  Ctrl+Shift+S (or the "Toggle interact mode" button in the control
  window) and leave it with Esc or the Done button on the overlay. In
  interact mode the overlay takes the mouse, shows the grid and the
  "Interact mode" badge, and lets you move and arrange the contacts
  widgets and the filtered contact lists.

## Name tags and contacts widgets

Confirmed reader names are looked up publicly (no sign-in) and shown as
info lines next to each name. The control window's "Contacts widgets"
section picks which public fields appear on the tag (layout, anchor, gap
and the shown fields). Changes apply immediately.

## Sign-in (optional)

Public lookups need no sign-in. The "Account" section offers two optional
sign-in methods:

- **NAVCOM-ID** starts a device-code sign-in: a user code and a
  verification address are shown while the flow runs; approve it in your
  browser.
- **SENTRY-API key** checks a pasted key once.

Sign-out clears the session. The credential never appears in the overlay or
any log; the renderer only ever sees a safe account status.

## Reputation reports

Signed in with a NAVCOM-ID session, you can add a public reputation report
for a confirmed contact: the overlay's "Add reputation report" action
(interact mode) opens the report form. Reports carry conduct and playstyle
tags only - there is no manual reputation value: SENTRY calculates the
score from the conduct tags in those reports (some tags count more than
others), and scores entered in older HUD builds are ignored. A report must
carry at least one tag. Tags shown here are community-reported opinions.
Scores are calculated by SENTRY from the conduct tags in those reports.
They are not verified by SENTRY and are not statements of fact about any
player. A report you already filed on a player can be withdrawn, or
switched between named and anonymous, without adding a tag. The public
reputation view may be unavailable for some players; the app shows an
explicit "Reputation not available yet" state and keeps the other filters
working.

## Citizen and org lookups

The overlay's "Look up citizen / org" action (interact mode) opens the
lookup window: search, or look up a handle / organization SID directly.
Results can be added to your local contacts. All lookups are public; the
renderer does no network of its own.

## Filtered contact lists

Build filtered lists of player contacts by **org, reputation, conduct,
playstyle reports and handle** in the control window's "Filtered contact
lists" section:

- **Add list** creates a new list; pick it in the list picker to edit its
  name, its filter rules, the fields shown on each row and whether it is
  shown in the overlay.
- **Filters** match all or any rules over the row fields. Reputation,
  conduct and playstyle filters use the public reputation view when it is
  available and show the "Reputation not available yet" state otherwise,
  without breaking the other filters.
- **Include / exclude by other lists** is the cross-view rule: a list can
  include or exclude the players that are on **one other list**, or on
  **all other lists**. The rule is evaluated against the other lists' own
  rules, so lists can reference each other without recursing (cycle-safe).
- **Save lists** persists the whole book; **Refresh rows** rebuilds the
  rows from your saved contacts.

Shown lists appear in the overlay: arranged in interact mode, and visible
but dimmed and click-through in play mode.

### Grouped lists

A list can be grouped by a field (for example the main org): the overlay
then shows one header per group with the group name or identifier and the
number of players in it, and the players of that group under the header,
expanded by default.

- In **interact mode**, clicking a group header collapses or expands just
  that group (a chevron shows the state). The collapsed state is kept for
  the session, across re-renders and the periodic refresh; in **play mode**
  the overlay stays click-through and the groups keep their state.
- When a **new player joins a collapsed group**, that player briefly
  appears as a row under the group for 10 seconds to grab your attention,
  then folds back into the collapsed group. A new player in an expanded
  group can have their row flash for the same window instead.
- The **Grouped lists** section of this tab has two options, both on by
  default: "Temporarily show new players in collapsed groups (10 seconds)"
  and "Flash new players in collapsed groups" (the flash option is disabled
  while the temporary display is off). Changes save immediately and reach
  the overlay without a restart.

## Privacy

SENTRY-HUD reads no Star Citizen telemetry, never injects into the game,
never reads game memory and never sends input to the game. The game is only
located as a window to follow. Lookups are public and stored-data-only; no
sign-in is required for the basic widgets.
