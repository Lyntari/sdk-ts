# `@lyntari/sdk` integration docs

End-to-end workflow guides for partner clients integrating against the
Lyntari backend. Pair these with [`openapi.yaml`](../openapi.yaml) (the
machine-readable API contract, shipped at the root of the package) and
the SDK's source-level JSDoc.

## Workflows

- **[location-tracker.md](./location-tracker.md)** — in-stadium presence polling with `client.location.createTracker`, the `current_stadium_id` wire contract, and how the tracker uses `nearby-venues` and `location-update`.
- **[anonymous-presence.md](./anonymous-presence.md)** — share a phone's position in a stadium without saying whose it is, with `client.presence.createTracker`. Covers `presence-passes` and `presence-update`.
- **[push-integration.md](./push-integration.md)** — push notification subscription lifecycle, trigger-time data contract, server-composed copy, and the partner integration contract with OneSignal. Covers `save-subscription`, `get-subscription-id`, `notification-trigger`, `notification-event`, plus the wire-protocol contract clients must implement.
- **[ibeacon-integration.md](./ibeacon-integration.md)** — opt-in BLE iBeacon detection flow for venues that have deployed beacon hardware. Covers `beacon-config`, `beacon-detection`, and the matching `notification-trigger` call with `trigger_type='beacon'`. Skip this doc entirely if your client doesn't support BLE scanning.

## What's not here

- The general API reference — see [`openapi.yaml`](../openapi.yaml).
- Per-method reference — see the JSDoc in the bundled type definitions (shown on hover in most editors).
- Auth lifecycle wiring — see the package [`README.md`](../README.md) for the caller-managed and managed-lifecycle quickstarts.
