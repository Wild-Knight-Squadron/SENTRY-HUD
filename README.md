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
  data next to each player name.
- Interact mode (a later build step): the overlay takes input so you can
  interact with HUD elements, add reputation reports and look up citizens
  and organizations.
- Reads no Star Citizen telemetry, never injects into the game, never reads
  game memory and never sends input to the game. The game is only located
  as a window to follow.

## Build steps

SENTRY-HUD is built in eight steps (HUD-1 through HUD-8). The current step
(HUD-1) provides the repository scaffold: license, notices, the app shell
(main process, control/settings window, in-game overlay window), a
drop-in overlay module (`packages/sentry-overlay-ui/`) with a documented
data contract, and the unit-test runner. Name reading, API lookups,
contacts, interact mode, sign-in and reputation arrive in later steps.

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

## License

GPL-3.0-only. See [LICENSE](LICENSE). Third-party notices are in
[NOTICE](NOTICE) and [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
