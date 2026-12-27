# Changelog

All notable changes to `@lyntari/sdk` are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> **Versioning convention (2026-05-27).** Going forward, version headers are written as `## vX.Y.Z` (or `## vX.Y.Z - <one-line summary>`) with no date stamp. Release dates live in git tags + npm package metadata. The earlier `## vX.Y.Z - Unreleased` → CI-stamps-on-tag pattern was retired (the stamping step in `.github/workflows/publish.yml` was removed at the same time). Historical sections written under the old convention — including the dated v0.2.0 header and the v0.2.1 / v0.2.2 / v0.2.3 sections still tagged `- Unreleased` — are preserved as-is. New version sections added below should use the simpler format.

## Unreleased

Nothing breaks. Apps on v0.6.0 can upgrade without edits.

### Fixed

- `client.pushSubscriptions.initialize(...)`: `onNotificationOpened` now fires, and `opened` is reported, with version 5 of the OneSignal Cordova plugin. The SDK listened through `setNotificationOpenedHandler`, which version 5 no longer has. It now uses `Notifications.addEventListener('click', ...)`, and the old name only where that is missing. `stop()` removes the listener.

If your app added a `click` listener of its own to make up for this, remove it when you upgrade, or each tap is handled twice.

## v0.6.0 - zod 4

The SDK now uses zod 4.6.7 or later. Earlier versions have a high-severity flaw: checking a very large array can use up all memory ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)).

**This is a breaking change only if your app uses the exported schemas** (names ending in `Schema`, and `efRegistry`). Apps that only call client methods and use the exported data types, such as `WaitboardRow`, can upgrade without edits. Client methods send and return the same data as before.

### Upgrading an app that uses the exported schemas

1. **Types.** The schemas are zod 4 objects. If you combine them with schemas of your own, or name zod types such as `ZodError` around them, move your app to zod 4 first (`npm install zod@^4.6.7`). Schemas from zod 3 and zod 4 don't mix. zod's own [migration guide](https://zod.dev/v4/changelog) lists what changes in your code. The data types you get from the schemas are the same as in v0.5.0.
2. **Stricter checks.** These values passed before and are now refused:
   - UUIDs that don't follow the standard, such as `11111111-1111-1111-1111-111111111111`. Real UUIDs and the all-zero one still pass. Look for made-up ids in your test data.
   - Times without seconds, such as `2026-01-02T03:04Z`.
   - `Infinity`, and whole numbers above `Number.MAX_SAFE_INTEGER`.
3. **Error messages.** zod's default messages have new wording: `Required` is now `Invalid input: expected string, received undefined`, and `Invalid uuid` is now `Invalid UUID`. Some issue codes and fields changed too. If your code compares messages or codes, update it. The SDK's own password messages are the same.

### Changed

- `openapi.yaml` is more exact, though the API itself hasn't changed. Objects that may carry extra fields now say so (`additionalProperties`), and `null` is listed among the allowed values where a field with a fixed list can be null.
- `openapi.yaml`: the second server is now described as "Development". It was called "Sandbox (development)". Its address is the same.

## v0.5.0 - check the current password when it changes

Nothing breaks. Apps on v0.4.1 can upgrade without edits.

### Added

- `current_password` on `client.auth.changePassword(...)`, optional. When it is sent, the server checks it before changing the password. A wrong one is refused with 403 `current_password_incorrect`; five wrong ones in 15 minutes give 429 `locked` for 15 minutes. When the change works, every session of the account is signed out, and the answer carries a new session for this device: `token`, `refresh_token`, `user_id` and `expires_at` (the same shape as `login`), plus `sessions_ended`. A client made with `auth: { storage }` stores the new session itself.
- Without `current_password` the call works as before, so apps already released keep working.

### Coming

- `current_password` becomes required in the next major version. Send it now.

## v0.4.1 - operator text in English or Spanish; fewer fields in two public answers

Nothing breaks. Apps on v0.4.0 can upgrade without edits, and code that reads the deprecated fields still compiles.

### Added

- `locale` on `client.operator.insights(...)` and `client.operator.recommendations(...)` requests: `'en-US'` or `'es-MX'`. Any other value is ignored. Without it, each row comes back in its stadium's language. Where Spanish isn't available yet, rows come back in US English; each row's `locale` says which language it is in.
- On each insight: `message_key`, `message_args` and `locale`, the message behind `title` and `body` and the language they are in.
- On each recommendation: `title` and `body` describing the move, plus `message_key`, `message_args` and `locale`.

### Deprecated

- `WaitboardRow.org_id`, `WaitboardRow.service_rate_per_min` and `StadiumGeofenceRow.org_id`. The server no longer returns them. They are now optional in the types, marked deprecated, and will be removed in a future release. Code that reads them gets `undefined`.

## v0.4.0 - anonymous presence

Nothing existing changes. Apps on v0.3.0 can upgrade without edits.

### Added

- `client.presence.createTracker({ publicKeys, storage, getCurrentPosition, getBeacons?, onStateChange, onError?, pollIntervalMs? })` shares a phone's position inside a stadium without saying whose phone it is, and sends nothing outside one. Returns `start`, `stop`, `forceTick`, `isRunning`, `eraseHistory` and `forget`. See [`docs/anonymous-presence.md`](./docs/anonymous-presence.md).
- `client.presence.getPasses({ passes })` has scrambled tokens signed for the signed-in user. Wraps the `presence-passes` Edge Function.
- `client.presence.report({ token, period, key_id, pass, state, ... })` reports a position with a token and its pass. It never carries the sign-in. Wraps `presence-update`.
- `age_18plus` consent type in `client.consent`. Passes need it.
- Schemas and types: `Presence*`.

### Packaging

- The token maths uses [`@noble/curves`](https://github.com/paulmillr/noble-curves), bundled at a pinned version. The package's runtime dependencies are unchanged. Its licence is in `THIRD_PARTY_NOTICES.md`.

## v0.3.0 - first npm release since v0.2.4: operator coverage, what-if and onboarding surface

**Read this first if you are upgrading from v0.2.4.** v0.2.5, v0.2.6 and v0.2.7 (below) were written up but never published to npm. v0.3.0 is the first release that ships them, so upgrading from v0.2.4 picks up everything in those three sections plus the additions here. The version is a minor bump, not a patch, because v0.2.6 contains a **breaking change**: `client.auth.resetPassword` now takes a single-use `token` (from `client.auth.requestPasswordReset`) instead of `{ email, new_password }`. See v0.2.6.

### Added (operator server-to-server surface)

All of these authenticate with a per-partner API key (first argument), the same auth mode as `operator.insights` / `operator.recommendations`. A `target_org` that isn't the key's own org is rejected with `org_access_denied`.

- `client.operator.sensorCoverage(partnerApiKey, { target_org? })` — the org's whole-crowd sensor coverage per source (`ticket_scan`, `turnstile`, `access_control`, `wifi_probe`, `app_signal`), with a coverage confidence and per-source freshness (`last_reading_at`, `is_stale`). Wraps the `operator-sensor-coverage` Edge Function.
- `client.operator.externalFeedCoverage(partnerApiKey, { target_org? })` — the org's external-detector feed coverage (`screening`, `acoustic`, `drone`, `fire`, `medical`, `camera_cv`), with a coverage confidence and per-feed freshness (`last_signal_at`, `is_stale`). Wraps `operator-external-feed-coverage`.
- `client.operator.whatIf(partnerApiKey, { venue_id, scenario, target_org? })` — a bounded scenario projection for a venue: give attendance, closed zones, event phase and a service-rate multiplier; get back projected wait, congestion tier and staffing need. Out-of-range parameters are rejected, and it is rate-limited. Wraps `operator-what-if`.
- `client.operator.connectPos(partnerApiKey, { venue_id, aggregator, target_org? })` — begin POS onboarding for a venue. Returns the aggregator's hosted connect-widget URL (`aggregator` is `omnivore`, `olo` or `rutter`); the venue admin authorizes their POS inside the aggregator, which holds the POS credentials. Wraps `pos-connect`.
- `client.operator.onboard(partnerApiKey, { action, ... })` — per-venue onboarding configuration, dispatched by `action`, with convenience wrappers:
  - `venueConfig(partnerApiKey, { venue_id })` — read the venue's onboarding config (sensors, feeds, POS connection, mappings, status);
  - `registerSensorSource(...)` — register a whole-crowd sensor source;
  - `registerExternalSource(...)` — register an external detector feed;
  - `submitIngestMapping(...)` — submit a declarative raw-export → canonical-stream ingest mapping.

  Wraps `operator-onboard`.

Backed by the new `Operator*` / `PosConnect*` schemas in `src/schemas/operator.ts`, with method tests in `tests/methods.test.ts`. `openapi.yaml` covers all of them (49 paths).

### Changed (release tooling; no effect on SDK behavior)

- Releases now publish through **npm trusted publishing** instead of a stored `NPM_TOKEN` secret. `publish.yml` gets `id-token: write`, runs on Node 24 (trusted publishing needs npm 11.5.1+ on Node 22.14.0+, checked by `scripts/check-npm-trusted-publishing.mjs`), and no longer caches dependencies. Each published version now carries an npm provenance attestation that links the tarball to the commit and workflow run that built it.
- CI runs on Node 20 and Node 24, so a pull request proves the tests pass on the runtime the release is built with.

### Documentation

- README: an install command, a "Partner (server-to-server) methods" section covering the `client.operator` surface and partner API keys, and pointers to the bundled type definitions instead of source files that aren't in the package.
- `docs/README.md` now lists the location-tracker guide.
- Source comments reworded for a public audience. No behavior or type changes.

## v0.2.7 - operator audit-log surface

### Added (operator server-to-server surface)

- `client.operator.auditLog(partnerApiKey, { target_org?, category?, from?, to?, limit? })` — read the org's immutable, tamper-evident security-event audit log (SOC 2 evidence): `auth`, `access`, `config`, `dsr`, `api_key`, and `isolation` events, each org-attributed. Authenticated by a per-partner API key (first arg, same auth mode as `operator.insights`/`recommendations`); a `target_org` that isn't the key's own org is rejected with `org_access_denied`. `category` filters to one event class. Each event carries `occurred_at`, `actor_type`, `actor_id`, `event_type`, `target_type`/`target_id`, `outcome`, and an opaque `detail`. Wraps the `operator-audit-log` Edge Function. Backed by `OperatorAuditLog*` schemas in `src/schemas/operator.ts`; happy-path + category-filter coverage in `tests/methods.test.ts`; `operator-audit-log` added to the deployed-fleet manifest.

## v0.2.6 - enterprise operator surface + auth hardening

### Added (operator server-to-server surface)

- **New `client.operator` domain** for the enterprise server-to-server surface:
  - `client.operator.manageApiKeys({ action })` — issue / rotate / revoke the org's own partner API keys (HMAC + operator JWT). `issue` and `rotate` return `{ key }` with the raw `api_key` exactly once; `revoke` returns `{ revoked }`. Wraps the `manage-api-keys` Edge Function.
  - `client.operator.insights(partnerApiKey, { target_org?, limit? })` — the org's insights, authenticated by a per-partner API key (distinct from the consumer `apiKey`). A `target_org` that isn't the key's own org is rejected with `org_access_denied`. Wraps `operator-insights`.
  - `client.operator.recommendations(partnerApiKey, { target_org?, limit? })` — the org's staffing recommendations, same partner-key auth. Wraps `operator-recommendations`.
  - Backed by `src/schemas/operator.ts`; coverage in `tests/methods.test.ts`.

### Added / Changed (auth hardening)

- `client.auth.changePassword({ new_password })` — **new.** Change the authenticated user's password (HMAC + JWT; the user is the JWT `sub`). The session-JWT factor for logged-in users.
- `client.auth.requestPasswordReset({ email })` — **new.** Begin the forgot-password flow; returns a uniform `{ message }` regardless of whether the account exists (no enumeration). A single-use reset token is delivered out-of-band when the account exists.
- `client.auth.resetPassword({ token, new_password })` — **BREAKING.** Now takes a single-use `token` (from `requestPasswordReset`) instead of `{ email, new_password }`. The prior shape allowed any holder of the shared API key to set a new password for any account; the token flow closes that. Returns `{ success }`.

### Added (integration tooling)

- **OpenAPI now advertises a sandbox server** (development environment) alongside production, so integrators can test against non-production data.
- **Fleet-drift gate** (`src/build/deployed-fleet.ts` + `tests/fleet-drift.test.ts`) — asserts a bijection between the SDK-exposed deployed EFs and the schema registry, catching a deployed-but-undocumented endpoint that the spec-vs-schemas gate can't see.

## v0.2.5 - consent + recommendations surface

### Added (consumer surface)

- `client.consent.get()` — read the authenticated user's consent map (`consent_type` → `{ granted, granted_at, revoked_at }`). Absent keys mean the user has never set that consent (treated as not-granted). HMAC + JWT auth; the user is JWT-derived (no user id argument). Wraps the `consent-get` Edge Function. Backed by `GetConsentRequestSchema` / `GetConsentResponseSchema` in `src/schemas/consent.ts`; happy-path coverage in `tests/methods.test.ts`.

- `client.consent.set({ consent_type, granted })` — grant (`granted: true`) or one-tap-revoke (`granted: false`) a single consent type, returning the full updated consent map. `consent_type` is one of `notifications` / `personalization` / `profile_vectors` / `cross_venue` (public wire contract, expandable server-side). HMAC + JWT auth; idempotent (re-setting the same value is a no-op). Wraps the `consent-set` Edge Function. Backed by `SetConsentRequestSchema` / `SetConsentResponseSchema` in `src/schemas/consent.ts`; grant + revoke coverage in `tests/methods.test.ts`.

- `client.recommendations.get({ venue_id })` — personalized recommendations for a venue, with an `abo_eligibility: { enabled, reason }` block carried alongside the recommendation payload (`recommendation_id`, `recommendation_type`, `items[]`, `score`, `confidence`, `valid_until`, `explanation_token`). When recommendations aren't available for the caller, `items` is `[]` and the recommendation fields are `null` — an honest empty payload, not an error. `items` are opaque ranked entries (interpreted per `recommendation_type`) and `explanation_token` is an opaque server-issued token. HMAC + JWT auth; the user is JWT-derived. Wraps the `recommendations` Edge Function. Backed by `GetRecommendationsRequestSchema` / `GetRecommendationsResponseSchema` in `src/schemas/recommendations.ts`; eligible + empty-payload coverage in `tests/methods.test.ts`.

## v0.2.4 - documentation cleanup release

Documentation + tooling cleanup, no behavior change in the SDK runtime. Validates the simplified `publish.yml` workflow in isolation before any feature release. Specifically:

- **CHANGELOG backfill** — adds entries for the four operator-surface SDK methods (`client.insights.recordFeedback`, `client.insights.updateLifecycle`, `client.events.manageStaffing`, `client.events.managePhase`) that landed in the v0.2.2 unreleased train but weren't documented at the time. See the v0.2.2 section below for the per-method shape.
- **Versioning convention retired** — `## vX.Y.Z - Unreleased` → CI-stamps-release-date pattern removed. Future entries use `## vX.Y.Z` (with an optional one-line summary like this section's header) and release dates live in git tags + npm package metadata. Historical sections preserved as-is.
- **`publish.yml` simplified** — removed the stamp-release-date step (which broke during v0.2.3 release prep), the `fetch-depth: 0` on Checkout (only needed for a never-implemented post-publish push-back-to-main), and the orphaned post-publish comment block. The workflow now has 9 steps with no broken dependencies.

**No new methods, no schema changes, no transport changes, no test additions.** SDK consumers upgrading from v0.2.3 see no observable difference — the upgrade exists solely to flush the documentation backfill + validate the simplified release tooling.

## v0.2.3 - Unreleased

### Changed

- Internal documentation cleanup — no behavior change, no wire contract change, no method signature change. Scrubs internal SQL identifiers, RPC names, RPC parameter names, internal config keys, SQLSTATE codes, and internal cluster-tracking markers from docstrings and public JSDoc. See [Lyntari/sdk-ts#5](https://github.com/Lyntari/sdk-ts/pull/5) for the cleanup audit + the resulting diff.

## v0.2.2 - Unreleased

### Added (operator surface)

- `client.insights.recordFeedback({ insightId, sentiment, reasonCode?, operatorUserId?, notes? })` — 👍 / 👎 feedback path for operator-facing insights. Sentiment is the discriminator (`useful` / `not_useful`); `reasonCode` is validated server-side against an allowed-codes list. HMAC + JWT auth. Wraps the `record-insight-feedback` Edge Function (deployed May 2026). Backed by `RecordInsightFeedbackRequestSchema` / `RecordInsightFeedbackResponseSchema` in `src/schemas/insights.ts`; happy-path + invalid-reason-code tests in `tests/methods.test.ts`.

- `client.insights.updateLifecycle({ insightId, action, actionTakenText? })` — operator state-machine transitions for insights (`acknowledge` / `act` / `dismiss`). `action='act'` requires `actionTakenText`; the server returns `{ ok, insight_id, action }`. HMAC + JWT auth. Wraps the `update-insight-lifecycle` Edge Function. Backed by `UpdateInsightLifecycleRequestSchema` (discriminated on `action`) + `UpdateInsightLifecycleResponseSchema` in `src/schemas/insights.ts`; discriminated-union branch coverage in `tests/methods.test.ts`.

- `client.events.manageStaffing({ ... })` — operator staffing-management surface. Discriminated union: `op='insert'` adds a new open staffing row (closing any prior open row for the same venue and role), `op='close'` closes a specific staffing row by id, `op='close_all'` bulk-closes all open rows for a venue. HMAC + JWT auth. Wraps the `manage-venue-staffing` Edge Function. Backed by `ManageVenueStaffingRequestSchema` (discriminated on `op`) + `ManageVenueStaffingResponseSchema` in `src/schemas/events.ts`; happy-path + each-discriminated-branch coverage in `tests/methods.test.ts`.

- `client.events.managePhase({ ... })` — operator event-phase-management surface. Discriminated union: `op='started'` opens a new phase (validates `phase_name` against the phase catalog for the event's sport; auto-closes any prior open phase for the event), `op='ended'` closes the current open phase, `op='get_taxonomies'` returns the allowed phase names + sort order for a given sport so an operator console can populate a phase picker. HMAC + JWT auth. Wraps the `manage-event-phases` Edge Function. Backed by `ManageEventPhasesRequestSchema` (discriminated on `op`) + `ManageEventPhasesResponseSchema` in `src/schemas/events.ts`; happy-path + each-discriminated-branch coverage in `tests/methods.test.ts`.

These four methods are the operator console's write surface for insights, staffing and event phases. The matching reads are not part of the SDK.

### Added

- `client.location.createTracker(options)` — new stateful tracker module that polls `nearby-venues` on a configurable interval (default 30s), derives server-side stadium presence from the `current_stadium_id` row field (added in v0.2.1), and POSTs `location-update` when in a stadium so the server-side notification path sees a fresh location update for the user. Exposes `start()`, `stop()`, `forceTick()`, `isRunning()`. Consumers supply a platform-specific `getCurrentPosition()` and receive state via `onStateChange(state)` callbacks; errors route to an optional `onError(err)`.

  Extracted from the mobile-side `LocationContext.tsx` polling/eager-flip loop so multiple clients can consume the same in-stadium algorithm without duplicating it. The mobile-side refactor to consume the tracker lands in `mobile/` separately; the SDK side ships first because `mobile`'s CodeMagic build clones `sdk-ts/main`.

  Polling-only model (no `watchPosition` integration): the 30s `setInterval` runs the check independently of OS movement events, which fixes the stationary-iPhone-doesn't-tick edge case that required app-restart to see server-state transitions. The in-flight de-dupe collapses overlapping `setInterval` + `forceTick()` calls so the EF round-trip rate stays bounded.

### Re-exports

- `LocationTracker`, `LocationTrackerCoordinates`, `LocationTrackerOptions`, `LocationTrackerState` from `@lyntari/sdk`.

## v0.2.1 - Unreleased

### Schemas

- `NearbyVenuesResponseSchema` (the `client.location.nearbyVenues` response) gains an optional typed `current_stadium_id: UuidSchema.optional()` on each row. The server now projects the result of its existing `ST_Contains` polygon check against the caller's `(latitude, longitude)` onto every returned row. Three-state semantic: `[]` → not inside any stadium; non-empty array → every row carries the same `current_stadium_id`. Additive on the wire (old callers reading `Venue[]` continue to work unmodified) — the typed field is the only new addition.

  Plumbing for the mobile bug fix where a fresh signup ahead of `TESTING_SEED`'d stadium geofences left `LocationContext` stuck in `inStadium=false` (the client-side `locationService.stadiumGeofences` cache was loaded once per session at startup and never refetched). The mobile in-stadium gate now reads `result[0]?.current_stadium_id ?? null` instead of consulting a stale local polygon list. The `client.reads.stadiumGeofences()` SDK method is retained and unchanged — it still backs the debug-page consumer in `mobile/src/pages/debug/EdgeFunctionTest.tsx`.

## v0.2.0 - 2026-05-14

Initial release.

### Auth

- `createLyntariClient` factory with two modes: **caller-managed** (`client.setAccessToken` / `getAccessToken`) and **managed-lifecycle** (opt in via `auth: { storage, onEvent? }`).
- Managed-lifecycle owns cold-start restore, persistence, pre-expiry auto-refresh scheduling, and a discriminated `AuthEvent` surface (`tokenRefreshed` / `authExpired` / `authError` / `cleared`) classifying refresh failures via the server's `terminal_for_auth` flag.
- Pluggable `TokenStorage` interface plus two built-in adapters: `InMemoryStorage` (Map-backed) and `CapacitorPreferencesStorage` (dependency-injected; the SDK has no direct dep on `@capacitor/preferences`).
- Auth methods: `login`, `signup`, `refresh`, `logout`, `resetPassword`, `deleteAccount`.
- Signup + password-reset enforce password rules: minimum 8 characters and rejection of a top-25 common-password blocklist (case-insensitive). Login does not apply the rules so existing accounts can still authenticate to rotate.

### Push notifications

- `PushSubscriptions` module (`client.pushSubscriptions`) wires the OneSignal subscription save lifecycle end-to-end. Mounted only in managed-lifecycle mode.
- `client.pushSubscriptions.initialize({appId, getPlatform, onesignal?, onForegroundNotification?, onNotificationOpened?})` — one-call OneSignal setup: namespace resolution, plugin init, foreground + opened event listeners, and the subscription save lifecycle.
- Lower-level `client.pushSubscriptions.start(...)` for hosts that manage OneSignal init separately.
- OneSignal is referenced structurally via `OneSignalLike` — zero direct dependency on `onesignal-cordova-plugin` or `@capacitor/core`.

### iBeacon

- `parseIBeaconData(scanResult)` decodes Apple's iBeacon manufacturer-data byte layout from raw BLE scan callbacks. Returns `{uuid, major, minor, rssi, proximity, accuracy}` or `null` on missing/short/wrong-prefix frames.
- `cleanupStaleBeacons(map, staleMs)` — generic in-place eviction helper over `Map<string, { lastSeen: number }>`.
- Both helpers are platform-agnostic and have no Capacitor/BLE-plugin dependency.

### API surface

- Typed method wrappers grouped by domain: `auth` (6), `visits` (4), `location` (4), `notifications` (8), `reads` (8) — 30 methods total covering every client-callable endpoint.
- Tightened response schemas with typed row exports: `WaitboardRow`, `CategoryRow`, `VisitHistoryRow`, `NotificationHistoryRow`.

### Transport

- Web Crypto HMAC-SHA256 signer with byte-for-byte parity against the server's canonical signing.
- `postWithHMAC` primitive with three single-shot retry behaviors: `bad_signature` (clock-skew self-heal), `visit_race_conflict` (with `retry_safe: true`), and `expired_jwt` (when the Auth lifecycle is wired).
- `getWithApiKey` for header-API-key GET endpoints; `postWithApiKey` for body-API-key POST endpoints.
- Typed error hierarchy (`LyntariApiError` and subclasses) mirroring the server's error envelope. `LyntariApiError.userMessage` carries the unwrapped server message for UI surfaces; `LyntariApiError.message` keeps the wrapped `[code] msg (request_id: id)` debug format.

### Schemas + OpenAPI

- Zod schemas for every client-callable endpoint exported under `@lyntari/sdk/types`, consumed by the SDK methods and by the OpenAPI generator.
- OpenAPI 3.1 spec generated from the same schemas and shipped at the root of the package (`openapi.yaml`).
