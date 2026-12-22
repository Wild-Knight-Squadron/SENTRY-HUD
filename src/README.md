// SPDX-License-Identifier: GPL-3.0-only
/*
 * Module layout for SENTRY-HUD (HUD-1 scaffold, ticket 1412).
 *
 * Later build steps (HUD-2 .. HUD-8) fill these folders. The folders are
 * created now so the module boundaries are documented and the drop-in
 * overlay module can be tested against them from day one.
 *
 * src/main/        Electron main process: windows, game-window following,
 *                  IPC. (HUD-1: app shell.)
 * src/renderer/    Overlay UI host pages loaded by the main process:
 *                  the control/settings window and the in-game overlay.
 * packages/sentry-overlay-ui/
 *                  The drop-in overlay module. Draws from a documented
 *                  data contract only; never depends on reader or lookup
 *                  code, so SENTRY-Overlay could adopt it later.
 *
 * Planned folders for later steps (created when their step lands):
 * src/main/reader/       name reading (IRIS models), reads player names
 *                        from the Star Citizen game window.
 * src/main/lookup/       SENTRY public API lookup client.
 * src/renderer/contacts/ contacts lists and filters.
 * src/renderer/interact/ interact mode UI (config-mode equivalent).
 * src/main/account/      optional sign-in (NAVCOM-ID or SENTRY-API key).
 * src/main/reputation/   public reputation reports for signed-in players.
 * docs/                  user and developer documentation.
 *
 * Hard rules for every folder above:
 * - No Star Citizen telemetry is ever read or streamed (series constraint).
 * - No game memory reads, no injection, no input into the game.
 * - Synthetic fixtures only in tests (SynthPilotA, SynthPilotB, SYNTHORG).
 */
