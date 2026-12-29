<!-- SPDX-License-Identifier: GPL-3.0-only -->
# SENTRY-HUD architecture

How the app is put together. The design follows SENTRY Overlay (the
reference implementation): Electron with a main process, a narrow preload
bridge per window, and plain HTML/CSS/JS renderers. No UI framework, no
bundler.

## Windows

- **Control / settings window** (settings.html): the always-available UI.
  Reader status, the interact-mode toggle, the contacts-widget field
  picker, the account sign-in, and the filtered contact lists editor.
- **In-game overlay window** (overlay.html): a frameless, transparent
  window that follows the Star Citizen window. It draws name tags and the
  filtered contact lists. It is click-through in play mode and takes the
  mouse in interact mode.
- **Auxiliary windows** (report.html, lookup.html): the reputation report
  form and the citizen/org lookup window. Both are hidden outside interact
  mode and hidden (not destroyed) when interact mode ends.

## Process model

- **Main process** (src/main/main.js): owns the windows, the mode
  (play/interact), the settings store, the public lookup clients and the
  reputation clients. It does all the network. It pushes payloads to the
  overlay over IPC and never lets a renderer do network of its own.
- **Preload bridges** (src/preload/): one narrow bridge per window
  (contextIsolation true, sandbox true, nodeIntegration false). Each bridge
  exposes only the invoke channels and subscriptions its window needs. No
  token, API key, pickup or poll value ever crosses a bridge.
- **Renderers** (src/renderer/): plain classic scripts. They display state
  and route user actions through the preload bridge. The overlay drawing
  module (packages/sentry-overlay-ui) is a drop-in UMD module that draws
  from a documented data contract only.

## Key modules

- **src/main/contact-lists.js**: the filtered contact lists view model,
  ported from SENTRY Overlay's contact view model. Pure CommonJS, no
  Electron and no network. Defines the row fields (handle, org, rep,
  conduct, playstyle), the operators, the rule/group normalization, the
  cross-view rule (off / in / notIn against one other list or all other
  lists, cycle-safe against the other lists' base memberships) and the
  row evaluation.
- **src/main/settings-store.js**: the persisted book (settings.json): the
  contacts book, the contact lists book and the encrypted auth book.
  Garbage falls back to defaults; never throws.
- **src/main/citizen-lookup.js, org-lookup.js, public-search.js**: the
  paced public lookup clients (stored-data-only citizen lookups, org and
  search). One request at a time so the pacing floor stays honest.
- **src/main/reputation-reports.js**: the public reputation client (catalog,
  public view, tags-only submit, withdraw / anonymity switch of the
  viewer's own entry). Coded against the SENTRY-API draft contract.
- **src/main/auth-session.js, navcom-signin.js**: the optional sign-in
  (NAVCOM-ID device-code flow, SENTRY-API key). The credential lives in the
  main process only, encrypted with the operating system's secure storage
  when available.
- **src/renderer/overlay.js**: the overlay host script. Shows/hides the
  interact-mode chrome, draws the name tags through the drop-in module and
  renders the filtered contact lists panel. It never flips the window's
  click-through state itself.
- **src/renderer/contact-lists-editor.js**: the control-window editor for
  the filtered contact lists (create, change, delete, save, refresh).

## Data flow

1. The reader confirms a name from the game window.
2. The main process looks the name up publicly (citizen client) and, for
   reputation fields, fetches its public reputation view.
3. The enriched tag payload is pushed to the overlay (hud:tags) and drawn.
4. For the filtered contact lists, the main process rebuilds a row book
   from the saved citizen contacts, evaluates every list through
   contact-lists.js, and pushes the shown lists plus the selected list to
   the overlay (hud:contact-lists).
5. The overlay draws the lists as cards: one card per shown list, rows with
   the handle and the picked fields, and the explicit "Reputation not
   available yet" state when the reputation view does not answer.

## Security posture

- No Star Citizen telemetry is read; the game is only located as a window.
- No injection into the game, no game-memory reads, no input to the game.
- Public lookups only for the basic widgets; sign-in is optional.
- Synthetic fixtures only in tests (SynthPilotA, SynthPilotB, SYNTHORG)
  and mocked API responses.
