/**
 * Deployed Edge Function fleet manifest (cluster #89, SDK-001).
 *
 * The `openapi-drift` gate checks spec-vs-SDK-schemas — it structurally cannot
 * see an EF that is deployed but absent from `src/schemas`. This manifest closes
 * that gap: it enumerates EVERY deployed EF slug and marks whether it is exposed
 * through `@lyntari/sdk`. The `fleet-drift` test asserts a bijection between the
 * `sdk: true` slugs here and `efRegistry`, so:
 *   - deploying a client-callable EF without registering its schema fails CI, and
 *   - registering a schema whose EF isn't in the fleet fails CI.
 *
 * `sdk: false` entries are the legitimate non-SDK surface: the cron-only family
 * (`X-Internal-Token`), the operator-JWT login, the staff functions that take a
 * staff member's own sign-in, and the file upload that takes a venue connector
 * key. Keep this list in lock-step with the deployed fleet — update it whenever an EF is
 * deployed or retired. (A live-fleet cross-check against the Supabase API is a
 * credentialed CI follow-up; this manifest is the reviewable source of truth.)
 */

export interface FleetEntry {
  readonly slug: string;
  /** Exposed as a typed method in `@lyntari/sdk` (⇒ must be in `efRegistry`). */
  readonly sdk: boolean;
  /** Why a `sdk: false` EF is intentionally not in the SDK. */
  readonly exemptReason?: 'cron-internal-token' | 'operator-login' | 'staff-sign-in' | 'connector-key';
}

export const DEPLOYED_FLEET: readonly FleetEntry[] = [
  // --- auth (SDK) ---
  { slug: 'consumer-login', sdk: true },
  { slug: 'consumer-signup', sdk: true },
  { slug: 'auth-refresh', sdk: true },
  { slug: 'auth-logout', sdk: true },
  { slug: 'reset-password', sdk: true },
  { slug: 'request-password-reset', sdk: true },
  { slug: 'change-password', sdk: true },
  { slug: 'delete-account', sdk: true },
  // --- visits (SDK) ---
  { slug: 'visit-signals', sdk: true },
  { slug: 'pos-close', sdk: true },
  { slug: 'pos-current-visits', sdk: true },
  { slug: 'congestion-history', sdk: true },
  // --- location (SDK) ---
  { slug: 'nearby-venues', sdk: true },
  { slug: 'location-update', sdk: true },
  { slug: 'beacon-detection', sdk: true },
  { slug: 'beacon-config', sdk: true },
  // --- anonymous presence (SDK) ---
  { slug: 'presence-passes', sdk: true },
  { slug: 'presence-update', sdk: true },
  // --- notifications (SDK) ---
  { slug: 'save-subscription', sdk: true },
  { slug: 'get-subscription-id', sdk: true },
  { slug: 'save-category-preferences', sdk: true },
  { slug: 'get-category-preferences', sdk: true },
  { slug: 'get-notification-preferences', sdk: true },
  { slug: 'update-notification-preferences', sdk: true },
  { slug: 'notification-event', sdk: true },
  { slug: 'notification-trigger', sdk: true },
  // --- reads (SDK) ---
  { slug: 'waitboard', sdk: true },
  { slug: 'congestion-status', sdk: true },
  { slug: 'stadium-zones', sdk: true },
  { slug: 'stadium-geofences', sdk: true },
  { slug: 'get-profile', sdk: true },
  { slug: 'get-visit-history', sdk: true },
  { slug: 'get-notification-history', sdk: true },
  { slug: 'get-categories', sdk: true },
  // --- insights + events (SDK) ---
  { slug: 'record-insight-feedback', sdk: true },
  { slug: 'update-insight-lifecycle', sdk: true },
  { slug: 'manage-venue-staffing', sdk: true },
  { slug: 'manage-event-phases', sdk: true },
  // --- consent + recommendations + privacy (SDK) ---
  { slug: 'consent-get', sdk: true },
  { slug: 'consent-set', sdk: true },
  { slug: 'recommendations', sdk: true },
  { slug: 'dsr', sdk: true },
  // --- operator S2S (SDK, cluster #89) ---
  { slug: 'operator-insights', sdk: true },
  { slug: 'operator-recommendations', sdk: true },
  { slug: 'manage-api-keys', sdk: true },
  { slug: 'operator-audit-log', sdk: true },
  { slug: 'operator-sensor-coverage', sdk: true },
  { slug: 'operator-external-feed-coverage', sdk: true },
  // --- venue onboarding + ingestion (SDK, cluster #85) ---
  { slug: 'operator-what-if', sdk: true },
  { slug: 'pos-connect', sdk: true },
  { slug: 'operator-onboard', sdk: true },

  // --- NON-SDK surface (exempt) ---
  { slug: 'admin-login', sdk: false, exemptReason: 'operator-login' },
  // venue-provision: internal/admin org+venue+admin provisioning (cluster #85),
  // X-Internal-Token — creates a NEW org, so it can't be a partner-key surface.
  { slug: 'venue-provision', sdk: false, exemptReason: 'cron-internal-token' },
  // pos-webhook: aggregator → normalized-order ingress (cluster #85),
  // X-Internal-Token from the aggregator side — no consumer wire contract.
  { slug: 'pos-webhook', sdk: false, exemptReason: 'cron-internal-token' },
  // ingest-occupancy: aggregated whole-crowd occupancy ingestion (cluster #83),
  // X-Internal-Token auth for the platform / sim / edge-appliance push path —
  // no consumer wire contract, so it's not an SDK method.
  { slug: 'ingest-occupancy', sdk: false, exemptReason: 'cron-internal-token' },
  // ingest-external-signal + weather-refresh: cluster #84 Tier-2 feed ingestion,
  // X-Internal-Token (platform/partner/edge/cron push paths) — no SDK surface.
  { slug: 'ingest-external-signal', sdk: false, exemptReason: 'cron-internal-token' },
  { slug: 'weather-refresh', sdk: false, exemptReason: 'cron-internal-token' },
  { slug: 'check-wait-time-notifications', sdk: false, exemptReason: 'cron-internal-token' },
  { slug: 'check-proximity-notifications', sdk: false, exemptReason: 'cron-internal-token' },
  { slug: 'ml-run-inference', sdk: false, exemptReason: 'cron-internal-token' },
  { slug: 'ml-run-optimizer', sdk: false, exemptReason: 'cron-internal-token' },
  { slug: 'ml-run-eval', sdk: false, exemptReason: 'cron-internal-token' },
  { slug: 'ml-run-retraining', sdk: false, exemptReason: 'cron-internal-token' },
  { slug: 'ops-alert-notify', sdk: false, exemptReason: 'cron-internal-token' },
  // Staff functions: each takes a staff member's own sign-in (an operator JWT
  // from operator-auth) and checks its request body against a schema in the
  // function itself. The public SDK doesn't carry the staff surface.
  { slug: 'operator-auth', sdk: false, exemptReason: 'staff-sign-in' },
  { slug: 'manage-operators', sdk: false, exemptReason: 'staff-sign-in' },
  { slug: 'operator-actions', sdk: false, exemptReason: 'staff-sign-in' },
  { slug: 'operator-policy', sdk: false, exemptReason: 'staff-sign-in' },
  { slug: 'operator-devices', sdk: false, exemptReason: 'staff-sign-in' },
  { slug: 'operator-stream', sdk: false, exemptReason: 'staff-sign-in' },
  { slug: 'operator-replay', sdk: false, exemptReason: 'staff-sign-in' },
  { slug: 'operator-console', sdk: false, exemptReason: 'staff-sign-in' },
  { slug: 'operator-venue-map', sdk: false, exemptReason: 'staff-sign-in' },
  // ingest-file: a venue's scheduled export file, sent by the venue's own
  // system with its connector key (X-Connector-Key) -- no consumer wire contract.
  { slug: 'ingest-file', sdk: false, exemptReason: 'connector-key' },
];
