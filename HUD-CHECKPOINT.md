# HUD-CHECKPOINT

Record of the SENTRY-HUD build state for a stopped or resumed run. A resumed
run must read this file and continue from the "Next step" below, not restart.

- HESK ticket: 1418 ([HUD-7] citizen and org lookup windows in interact mode)
- Branch: overlay-dev/t1418-hud-7-lookup-windows
- Base: overlay-dev/t1417-hud-6-reputation-reports at 7b59522 (the step-6
  head; this branch was created from it and tracks it). HUD-7 adds on top
  of HUD-6; the HUD-6 branch itself is unchanged.
- Head SHA: 6f2a175 (updated per commit below)
- Status: COMPLETE for hand-in (this checkpoint is updated and pushed with
  the code)
- Last completed step: HUD-7 implementation complete - org lookup client,
  public search client, lookup display model, lookup window (HTML/CSS/JS),
  narrow preload bridge, contacts book in the settings store, main-process
  wiring (lookup window IPC + overlay open action), overlay interact-mode
  action, and the acceptance test suite.
- Next step: none for this ticket (hand-in posted; NAVCOM-Manager opens the
  draft PR and runs the Windows checks).
- Tests run and results: `node scripts/run-unit-tests.js` -> 19 passed, 0
  failed, 19 files. The suite includes the new HUD-7 test
  (test_hud7_lookup_windows.js) plus the HUD-1..HUD-6 tests.
- Open questions: none.
- UNVERIFIED: Windows behavior; the real public citizen/org/search routes
  against the live server (the test uses mocked fetch); the lookup window
  on a real desktop session; the contacts book across a real app restart
  (the test drives the real store with a temp directory); the report action
  opening the step-6 window from a real lookup.
- Commit state: complete for this hand-in (all work committed and pushed)

## Work log

### 2026-12-23 - HUD-7 citizen and org lookup windows (ticket 1418)

- org-lookup.js: the pure public org client (createOrgLookup). GET
  /api/v1/orgs/{sid} (documented public lookup, no sign-in, no token),
  User-Agent names SENTRY-HUD, ~1 req/s pacing, LRU cache, 404 remembered,
  429/503 Retry-After + jitter, bounded retries; never throws. Placeholder
  records surface a "looking" state (the window re-asks on retry; no
  automatic re-check timer).
- public-search.js: the pure public search client (createPublicSearch). GET
  /api/v1/search?query=... (documented public lookup); results parsed
  defensively (only documented kinds survive, junk dropped, capped 20);
  short queries (<2 chars) never request; same pacing/cache/rate rules.
- lookup-model.js: the display model (pure UMD). citizenRows/orgRows turn
  one answer into ordered label/value rows (the citizen rows follow the
  widget field model's picks; hidden memberships never show; reputation
  fields are widget-only and never shown here); resultRows builds the
  search result cards; reportTarget builds the step-6 report target.
  Public fields only: a signed-in player sees no extra data (the
  signed-in extras the Overlay shows come from signed-in-only routes this
  window never calls).
- lookup.html/lookup.css/lookup.js + lookup-preload.js: the lookup window
  (a step-4 auxiliary window). Search or direct handle/SID lookup; results
  list with clickable cards; the answer shows the rows + "Add to contacts"
  (a local save) and, signed-in, "Add reputation report" (routes through
  the step-6 entry point). No network in the renderer; everything goes
  through the narrow sentryHudLookup bridge.
- settings-store.js: the contacts book (CONTACTS_KEY): loadContacts /
  addContact / removeContact. Public identities only ({ type, id, name,
  addedAt }); dedupe by type+id, capped 200; junk entries refused. No
  server write (a SENTRY-HUD contacts server route is a later step).
- main.js: lookup window factory (createLookupWindow, registered in
  auxiliaryWindows -> hidden immediately when interact mode ends) + the
  lookup IPC handlers (lookup:open / lookup:search / lookup:resolve /
  lookup:add-contact / lookup:report / lookup:close). lookup:resolve tries
  the citizen route first and falls back to the org route (a handle and an
  SID never collide). The rep:open-report handler was refactored into
  repOpenReportHandler so the lookup window reuses the step-6 entry point.
- overlay.html/overlay.css/overlay.js + overlay-preload.js: the
  "Look up citizen / org" action (interact mode only) opens the lookup
  window through lookup:open.
- test_hud7_lookup_windows.js: 11 sections, synthetic fixtures only
  (SynthPilotA/SynthPilotB, SYNTHORG, mocked fetch). Covers citizen
  lookup, org lookup, search (public route + short query), not found,
  rate limit (Retry-After honored), the display rows, the contacts book,
  the auxiliary-window wiring, the narrow preload bridge, the window
  logic (vm slice) and the overlay action (interact-mode only).

### 2026-12-23 - HUD-6 public reputation reports (ticket 1417)

- reputation-reports.js: the pure client (createReputationReports). Coded
  against the SENTRY-API draft contract (branch astra/public-reputation-api,
  schema sentry.reputation.public.v1). GET catalog (cached, frozen
  28-tag FALLBACK_CATALOG mirrors the contract), GET public view per
  citizen/org (cached), POST one entry. score null or integer 0..100; tag
  ids from the catalog only, max 8, no duplicates; 404 -> unavailable
  (flag off), 401 -> sign-in prompt, 403 -> refused (API key), 422 ->
  invalid, 429 -> rate-limited honoring Retry-After (capped at BACKOFF_CAP_MS
  60s). Paced ~1 req/s with Retry-After + jitter backoff. Never throws;
  the credential is per-call and never logged/cached/returned.
- main.js: report window (createReportWindow, a step-4 auxiliary window -
  registered in auxiliaryWindows, invisible outside interact mode, hidden
  not destroyed on close). rep:open-report / rep:submit / rep:cancel IPC.
  Submit requires a NAVCOM-ID session (the draft contract refuses API keys);
  a signed-out player is prompted. pushReportCatalog / pushReportAccount
  feed the window. The credential stays in the main process.
- report-preload.js: narrow sentryHudReport bridge (onCatalog/onAccount/
  onResult/submit/cancel only). report.html/report.css/report.js: the form
  (rep value, conduct + playstyle tag chips, anonymous checkbox, success /
  sign-in / unavailable / error states). No network in the renderer.
- overlay.js/overlay.html/overlay.css + overlay-preload.js: the
  "Add reputation report" action (interact mode only) opens the report
  window through rep:open-report.
- citizen-fields.js + contacts-settings.js: the public reputation widget
  extension point - optional Reputation / Top tags fields fed from repView;
  when the API does not return them the tag shows no reputation line and
  basic public lookups never depend on this.
- test_hud6_reputation_reports.js: 18 sections, synthetic fixtures only
  (SynthPilotA/SynthPilotB, SYNTHORG, mocked fetch). Covers signed-in
  submit, signed-out prompt, API-key refusal, score validation, the 8-tag
  cap, reputation unavailable (does not break lookups), rate limit
  Retry-After, public view, report window auxiliary visibility, preload
  bridge, overlay action, credential never reaches a renderer or log.

### 2026-12-23 - HUD-5 correction: device-code display in the control window

- Review finding (staff 14): the NAVCOM-ID device-code sign-in never showed
  the user code or the verification address - the Account section had a
  Code row that stayed hidden because nothing sent it from the main process.
- main.js: new broadcastDeviceSignIn(info) sends { userCode,
  verificationDisplay } on hud:device-signin to the control + overlay
  windows; startNavcomSignIn sends it right after /device/start succeeds and
  finish() always clears it (flow end, cancel or failure). The poll token,
  the pickup and the session token are never sent (source-level assertions
  in the test).
- settings-preload.js / overlay-preload.js: sentryHudAccount.onDeviceSignIn
  (control window) and sentryHud.onDeviceSignIn (overlay) subscribe to
  hud:device-signin.
- settings.html: new "Verify at" row (#account-device-url /
  #account-device-url-text) next to the Code row.
- settings.js: bindAccount wires onDeviceSignIn; the code + address show
  while sign-in runs and hide when it finishes, is cancelled or fails; a
  late payload after the flow ended never shows.
- test_hud5_signin.js: extended - the settings.js block asserts the code and
  address are shown during NAVCOM-ID sign-in and hidden afterwards (plus the
  late-payload case); the main.js block asserts the broadcast carries only
  the display values (no poll/pickup/token) and that finish() clears them;
  the vm slice drives the real mocked flow and records the hud:device-signin
  sends (shown then cleared).
- test_hud2_reader_wiring.js / test_hud4_interact_mode.js: the overlay
  preload key-list assertions retargeted for the new onDeviceSignIn entry.

### 2026-12-23 - HUD-5 optional sign-in (ticket 1416)

- auth-session.js: the account state machine (createAuthSession). One
  method active at a time (none / navcom-id / api-key). Credential
  encrypted via safeStorage (base64 ciphertext under authEnc, never plain
  text). No secure storage => memory-only session (never a plaintext
  fallback). Exports: AUTH_KEY, METHOD_NONE, METHOD_NAVCOM, METHOD_API_KEY,
  accountPayload, createAuthSession, isApiKeyShape, isHandle,
  normalizeMethod, persistableBook, restoreFromBook.
- navcom-signin.js: NAVCOM-ID device-code flow (RFC 8628 style). Functions:
  normalizeApiBase, apiRoot, deviceStartUrl, devicePollUrl, pickupRedeemUrl,
  meUrl, clampInt, safeVerificationUrl, displayUrl, normalizeUserCode,
  parseDeviceStart, classifyDevicePoll, deviceStatusText,
  isTransientStartError, createDevicePoller, pickupFromDoneUrl,
  startDeviceLogin, startDeviceLoginWithRetry, redeemPickup, checkApiKey.
  Allowlist: https://sentry.wildknightsquadron.com only. Verification host:
  navcom.ai only. API key: one-shot GET {apiBase}/api/v1/auth/me with
  Authorization: Bearer <key>.
- settings-store.js: saveAuth/loadAuth/clearAuth for the encrypted book.
  persistableBook stores authEnc as base64 ciphertext string.
- main.js: account IPC wiring (account:status, account:signin-navcom,
  account:signin-api-key, account:cancel-signin, account:signout; broadcast
  hud:account). restoreAccount on startup; startNavcomSignIn (device-code
  flow); startApiKeySignIn (key check). Renderer payloads carry only
  {method, signedIn, handle}.
- auth-state.js: renderer display model (UMD). normalizeAccount,
  statusText, methodVisibility. Pure display logic, no network/storage.
- settings-preload.js: sentryHudAccount bridge (status, signInNavcom,
  signInApiKey, signOut, cancelSignIn, onAccount).
- overlay-preload.js: sentryHud.onAccount bridge.
- settings.html/settings.js: Account section (sign in with NAVCOM-ID,
  use SENTRY-API key, sign out). API key input cleared after attempt.
  bindAccount() uses local accountStatusEl (not clobbering module-level
  statusEl for reader-status). bootAll() binds reader + toggle + account.
- overlay.html/overlay.css/overlay.js: account chip (read-only status in
  the overlay; actions live in the control window). Chip visible only in
  interact mode. overlay.js reads window.SentryHudAuth.
- test_hud5_signin.js: 590 lines, 8 sections. Synthetic fixtures only
  (SynthPilotA/SynthPilotB handles, mocked fetch). Covers: auth-session
  state machine, settings-store book storage, auth-state display model,
  secret logging scan, overlay account chip, settings account section,
  navcom-signin mocked API responses, main.js account IPC wiring.
  Async blocks collected in _pending array so '# done' prints last
  (runner requires last stdout line).
- test_hud2_reader_wiring.js / test_hud4_interact_mode.js: retargeted for
  the new preload surfaces (onAccount, sentryHudAccount).

### Earlier steps (accepted)

- HUD-1 scaffold: branch overlay-dev/t1412-hud-1-scaffold at 1a51b8f.
- HUD-2 name reader: branch overlay-dev/t1413-hud-2-iris-reader at 139badf
  (correction 3 head).
- HUD-3 contacts widgets: branch
  overlay-dev/t1414-hud-3-contacts-widgets-v2 at 758227f (the v2 rebuild
  on the accepted step 2 head; the original 6410df0 branch was sent back).
- HUD-4 interact mode: branch overlay-dev/t1415-hud-4-interact-mode at
  b6a5d31 (the accepted HUD-4 head).