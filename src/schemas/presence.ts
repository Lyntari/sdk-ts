/**
 * Anonymous-presence EF schemas — 2 endpoints:
 *   - `presence-passes` (POST, HMAC + JWT) — sign a phone's scrambled tokens
 *   - `presence-update` (POST, HMAC only) — report a position with a token and its pass
 *
 * The two calls can't be matched to each other: the server signs tokens it
 * can't read, and the report carries no account. Most apps should use
 * `client.presence.createTracker(...)`, which handles tokens, passes and the
 * stadium boundary. See `docs/anonymous-presence.md`.
 *
 * Binary values are base64url without padding.
 */

import { z } from 'zod';
import { LatitudeSchema, LongitudeSchema, TimestampMsSchema, UuidSchema } from './_common.js';
import { NearbyVenuesResponseSchema } from './location.js';

/** A 15-minute period: `floor(unix seconds / 900)`. */
export const PresencePeriodSchema = z.number().int().positive().max(9_999_999);

const PointSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const PairSchema = z.string().regex(/^[A-Za-z0-9_-]{86}$/);

// === presence-passes ======================================================

/**
 * Presence-passes request — up to 25 scrambled tokens, one per period (the
 * current period and the 24 after it).
 */
export const PresencePassesRequestSchema = z
  .object({
    passes: z
      .array(z.object({ period: PresencePeriodSchema, blinded: PointSchema }).strict())
      .min(1)
      .max(25),
  })
  .strict();

/**
 * Presence-passes response. Periods the account has no allowance left for are
 * missing from `passes`. Check each `proof` against a public key built into
 * the app, never against the `public_key` in this response alone.
 */
export const PresencePassesResponseSchema = z.object({
  key_id: z.number().int(),
  public_key: PointSchema,
  current_period: PresencePeriodSchema,
  passes: z.array(z.object({ period: PresencePeriodSchema, evaluated: PointSchema, proof: PairSchema })),
});

export type PresencePassesRequest = z.infer<typeof PresencePassesRequestSchema>;
export type PresencePassesResponse = z.infer<typeof PresencePassesResponseSchema>;

// === presence-update ======================================================

/**
 * - `here` — at this position (`latitude` and `longitude` needed)
 * - `left` — no longer in the stadium
 * - `switch` — changing to the next token
 * - `erase` — delete everything recorded for this token
 */
export const PresenceStateSchema = z.enum(['here', 'left', 'switch', 'erase']);

/** One iBeacon the phone can hear right now. */
export const PresenceBeaconSchema = z
  .object({
    beacon_uuid: z.string().max(64),
    major: z.number().int().nonnegative(),
    minor: z.number().int().nonnegative(),
    rssi: z.number().optional(),
    distance: z.number().nonnegative().optional(),
  })
  .strict();

/**
 * Presence-update request. Send it without a sign-in: a request that carries
 * one is refused with 400 `identity_not_allowed`.
 *
 * `from_zone_id` and `zone_minutes` go with the first report of a new token,
 * so a token change isn't mistaken for an arrival.
 */
export const PresenceUpdateRequestSchema = z
  .object({
    token: UuidSchema,
    period: PresencePeriodSchema,
    key_id: z.number().int().min(1).max(99),
    pass: PairSchema,
    state: PresenceStateSchema,
    latitude: LatitudeSchema.optional(),
    longitude: LongitudeSchema.optional(),
    accuracy: z.number().nonnegative().optional(),
    timestamp_ms: TimestampMsSchema.optional(),
    from_zone_id: UuidSchema.optional(),
    zone_minutes: z.number().int().nonnegative().max(1440).optional(),
    nearby: z.boolean().optional(),
    beacons: z.array(PresenceBeaconSchema).max(8).optional(),
  })
  .strict();

/** Which venue a reported beacon belongs to, and how close it is. */
export const PresenceBeaconMatchSchema = z.object({
  venue_id: UuidSchema,
  band: z.enum(['immediate', 'near', 'far', 'unknown']),
});

/** Presence-update response. `nearby_venues` has the same rows as `nearby-venues`. */
export const PresenceUpdateResponseSchema = z.object({
  success: z.boolean(),
  in_stadium: z.boolean(),
  stadium_id: UuidSchema.nullable(),
  zone_id: UuidSchema.nullable(),
  zone_name: z.string().nullable(),
  nearby_venues: NearbyVenuesResponseSchema.nullable(),
  beacons: z.array(PresenceBeaconMatchSchema).optional(),
});

export type PresenceState = z.infer<typeof PresenceStateSchema>;
export type PresenceBeacon = z.infer<typeof PresenceBeaconSchema>;
export type PresenceBeaconMatch = z.infer<typeof PresenceBeaconMatchSchema>;
export type PresenceUpdateRequest = z.infer<typeof PresenceUpdateRequestSchema>;
export type PresenceUpdateResponse = z.infer<typeof PresenceUpdateResponseSchema>;
