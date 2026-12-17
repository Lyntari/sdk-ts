/**
 * Anonymous-presence SDK methods — 2 endpoints and a tracker.
 *
 *   - `getPasses` → presence-passes — HMAC + JWT.
 *   - `report`    → presence-update — HMAC only. Never carries the sign-in.
 *   - `createTracker` — the recommended way to use both.
 */

import type {
  PresencePassesRequest,
  PresencePassesResponse,
  PresenceUpdateRequest,
  PresenceUpdateResponse,
  StadiumGeofencesResponse,
} from '../schemas/index.js';
import { postWithHMAC } from '../transport/post.js';
import type { ClientConfig, ClientState } from './_shared.js';
import { jwtCallOpts } from './_shared.js';
import {
  createPresenceTrackerImpl,
  type PresenceTracker,
  type PresenceTrackerOptions,
} from './presence-tracker.js';

export interface PresenceMethods {
  /**
   * `presence-passes` — have scrambled tokens signed for the authenticated
   * user. The server can't read them. 403 `age_not_confirmed` until the user
   * has granted the `age_18plus` consent; 503 `presence_off` while anonymous
   * presence is switched off.
   */
  getPasses(input: PresencePassesRequest): Promise<PresencePassesResponse>;

  /**
   * `presence-update` — report a position with a token and its pass. The
   * request never carries the signed-in user, even when there is one.
   */
  report(input: PresenceUpdateRequest): Promise<PresenceUpdateResponse>;

  /**
   * Create a tracker that shares the phone's position anonymously while it's
   * inside a stadium, and sends nothing outside one. It makes and changes the
   * tokens, gets the passes and checks the boundary. See
   * `docs/anonymous-presence.md`.
   */
  createTracker(options: PresenceTrackerOptions): PresenceTracker;
}

export function createPresenceMethods(
  config: ClientConfig,
  state: ClientState,
  stadiumGeofences: () => Promise<StadiumGeofencesResponse>,
): PresenceMethods {
  const methods: PresenceMethods = {
    getPasses: async (input) =>
      postWithHMAC<PresencePassesResponse>({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        hmacSecret: config.hmacSecret,
        slug: 'presence-passes',
        body: input,
        ...jwtCallOpts(state, 'presence-passes'),
        idempotencyKey: null,
      }),

    // No access token and no idempotency key: nothing in this request may lead
    // back to the user.
    report: async (input) =>
      postWithHMAC<PresenceUpdateResponse>({
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        hmacSecret: config.hmacSecret,
        slug: 'presence-update',
        body: input,
        idempotencyKey: null,
        wholeSeconds: true,
      }),

    createTracker: (options) => createPresenceTrackerImpl({ ...methods, stadiumGeofences }, options),
  };
  return methods;
}
