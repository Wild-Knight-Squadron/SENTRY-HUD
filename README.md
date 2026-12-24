# SENTRY-HUD

SENTRY-HUD is a lightweight desktop companion for Star Citizen: a slimmer
SENTRY Overlay. It reads player names from the Star Citizen game window with
the IRIS name-reading models, looks those names up on the public SENTRY API,
and draws each player's SENTRY data next to the name in the same style as
SENTRY Overlay.

SENTRY-HUD is a fan project and is not affiliated with or endorsed by
Cloud Imperium Games. Star Citizen is a trademark of Cloud Imperium Games.
The IRIS name-reading models are by Niteb1rd (GPL-3.0).

## What it does

- Follows the Star Citizen window and shows a frameless, transparent
  in-game overlay on top of it.
- Play mode: the overlay is click-through and draws name tags with SENTRY
  data next to each player name. The filtered contact lists stay visible
  (dimmed and click-through) in play mode.
- Interact mode: the overlay takes input so you can arrange the contacts
  widgets and the filtered contact lists, add reputation reports and look
  up citizens and organizations. Enter it with Ctrl+Shift+S (or the
  control-window toggle) and leave it with Esc or the Done button.
- Reads no Star Citizen telemetry, never injects into the game, never reads
  game memory and never sends input to the game. The game is only located
  as a window to follow.

## Build steps

SENTRY-HUD is built in eight steps (HUD-1 through HUD-8). The series is
complete through HUD-8: the repository scaffold (license, notices, the app
shell), the IRIS name reader, the contacts widgets, interact mode, optional
sign-in, public reputation reports, the citizen and org lookup windows, and
the filtered contact lists (filter players by org, reputation, conduct,
playstyle reports and handle, plus the "players NOT on other lists"
cross-view rule). Name reading, API lookups, contacts, interact mode,
sign-in, reputation reports and filtered lists are all in place.

## Stack

Electron (same major version as SENTRY Overlay), plain HTML, CSS and
JavaScript. No UI framework and no bundler, matching SENTRY Overlay.
Windows and Linux.

## Running

```
npm install
npm start
```

The control/settings window opens on launch. The overlay window stays
hidden until a Star Citizen window is found.

## Tests

```
npm test
```

Runs the unit tests in `scripts/` (synthetic fixtures only).

## Development builds

Development builds ship as an unsigned Windows zip (x64) and an unsigned
Linux AppImage (x64). Both are unsigned on purpose: no code-signing
certificate is required to build them.

```bash
npm ci

# Linux AppImage (x64), output in dist/
npm run pack:linux

# Windows zip (x64), output in dist/
npm run pack:win
```

Notes:

- On Windows, run `pack:win` in a normal shell. It disables automatic
  code-signing certificate discovery for the unsigned build.
- The license notices (LICENSE, NOTICE, THIRD-PARTY-NOTICES.md) travel
  with every package; a build hook fails the build when one is missing.
- User settings and saved state are stored per user, outside the install
  folder, so updating a build does not wipe them.
- The IRIS name-reading models are compiled into the reader module at
  build time; no model files need to be shipped next to the app.
- Code signing (Microsoft Azure Trusted Signing) is added later; until
  then both builds stay unsigned.

## License

GPL-3.0-only. See [LICENSE](LICENSE). Third-party notices are in
[NOTICE](NOTICE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
