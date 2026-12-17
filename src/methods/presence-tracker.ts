/**
 * Presence tracker — shares a phone's position without its account.
 *
 * On every tick:
 *
 *   1. Read the position and compare it with the stadium boundaries on the
 *      phone. Outside every stadium nothing is sent.
 *   2. Inside one, report the position with the current token and its pass.
 *   3. Emit `onStateChange` with the zone and the venues nearby.
 *
 * Tokens:
 *
 *   - A token is used for 15 minutes at most. Each visit picks a random moment
 *     in the quarter hour for its changes, so phones don't all change at once.
 *   - The old token is closed before the new one is used, and the new one says
 *     how long the phone has been in its zone. A change is never counted as
 *     two people or as a new arrival.
 *   - No report may follow from something the account does at that moment, or
 *     the two could be paired up by when they were sent. Passes are fetched
 *     ahead of time, at a random moment and seconds away from any report. After
 *     `start()`, or when the phone wakes up, an app often signs in, so the
 *     first report waits a random while. `forget()` says nothing to the server.
 *   - Used tokens stay on the phone for a day so `eraseHistory()` can delete
 *     what they did. After that nobody can tell which tokens were one phone.
 *
 * Ticks, `stop()` and `eraseHistory()` run one at a time.
 */

import { fetchPasses, PERIOD_MS, type Pass } from '../presence/passes.js';
import { findStadium } from '../presence/boundary.js';
import type {
  NearbyVenuesResponse,
  PresenceBeacon,
  PresenceBeaconMatch,
  PresenceUpdateRequest,
  StadiumGeofencesResponse,
} from '../schemas/index.js';
import type { TokenStorage } from '../storage/types.js';
import { LyntariApiError } from '../transport/errors.js';
import type { LocationTrackerCoordinates } from './location-tracker.js';
import type { PresenceMethods } from './presence.js';

/**
 * - `on` — the position was reported
 * - `waiting` — inside a stadium, about to start or waiting for a pass
 * - `unavailable` — the server isn't accepting anonymous positions now
 * - `outside` — not in a stadium; nothing is sent
 */
export type PresenceSharing = 'on' | 'waiting' | 'unavailable' | 'outside';

export interface PresenceTrackerState {
  inStadium: boolean;
  currentStadiumId: string | null;
  zoneId: string | null;
  zoneName: string | null;
  /** The latest answer of this visit, or `[]` before the first one. */
  nearbyVenues: NearbyVenuesResponse;
  /** Venues whose beacons were in this report. */
  beacons: PresenceBeaconMatch[];
  coordinates: LocationTrackerCoordinates;
  sharing: PresenceSharing;
}

export interface PresenceTrackerOptions {
  /**
   * The server's public keys, built into the app: the one in use and any
   * spare. A server that signs with another key is refused.
   */
  publicKeys: readonly string[];
  /** Platform-supplied position fetcher. Called on every tick. */
  getCurrentPosition: () => Promise<LocationTrackerCoordinates>;
  /** Beacons the phone can hear now. The first 8 are sent with the report. */
  getBeacons?: () => PresenceBeacon[];
  /**
   * Where passes are kept between launches. Use the platform's secure storage
   * (Keychain or Keystore): whoever holds them could pose as this phone.
   */
  storage: TokenStorage;
  onStateChange: (state: PresenceTrackerState) => void;
  /** Fires when a step fails. The tracker keeps going. */
  onError?: (error: Error) => void;
  /** Polling cadence in milliseconds. Default 30_000. */
  pollIntervalMs?: number;
}

export interface PresenceTracker {
  /**
   * Start polling. The first tick is immediate, but inside a stadium the first
   * report follows 5 to 20 seconds later. No-op if already running.
   */
  start(): void;
  /** Stop polling and tell the server this phone has left. */
  stop(): Promise<void>;
  /** Run a tick now. Joins a tick that is already under way. */
  forceTick(): Promise<void>;
  isRunning(): boolean;
  /**
   * Delete everything this phone reported in the last day. Returns how many
   * tokens were erased and how many couldn't be reached; call it again for
   * those. A running tracker carries on with a new token, so stop it first to
   * share nothing more.
   */
  eraseHistory(): Promise<{ erased: number; failed: number }>;
  /**
   * Stop, and forget every token and pass on this phone. Use it when signing
   * out, instead of `stop()`: the server isn't told, because "someone left"
   * right after a sign-out would say who. It notices the silence by itself.
   */
  forget(): Promise<void>;
}

interface StoredPass extends Pass {
  /** When this token was last used. */
  usedAt?: number;
  /** Closed for good. */
  done?: boolean;
}

interface Visit {
  /** Where in the quarter hour this visit changes token, in ms. */
  phase: number;
  zoneId: string | null;
  zoneSince: number;
  lastReport: number;
  /** The token in use, by period. `null` between tokens. */
  open: number | null;
  /** The next report continues an earlier token. */
  carry: boolean;
}

interface Saved {
  passes: StoredPass[];
  visit: Visit | null;
}

const STORAGE_KEY = 'presence_tokens';
const MINUTE = 60_000;
const PERIODS_AHEAD = 24;
/** Get more passes when fewer hours than this are left. */
const REFILL_BELOW = 8;
/** A token still counts for a while after its period, so changes can be spread. */
const LATEST_PHASE = 14 * MINUTE;
/** After this long without a report, a visit is over. */
const VISIT_GAP = 10 * MINUTE;
const KEEP_USED = 24 * 60 * MINUTE;
const BOUNDARIES_FRESH = 6 * 60 * MINUTE;
const BOUNDARIES_RETRY = 10 * MINUTE;
const MAX_BEACONS = 8;
/** Between an anonymous report and a signed-in request for passes. */
const APART = 5_000;
/** The longest wait before a first report. */
const LONGEST_HOLD = 20_000;

export function createPresenceTrackerImpl(
  api: Pick<PresenceMethods, 'getPasses' | 'report'> & {
    stadiumGeofences: () => Promise<StadiumGeofencesResponse>;
  },
  options: PresenceTrackerOptions,
): PresenceTracker {
  const pollMs = options.pollIntervalMs ?? 30_000;
  let running = false;
  let interval: ReturnType<typeof setInterval> | null = null;
  let wakeUp: ReturnType<typeof setTimeout> | null = null;
  let ticking: Promise<void> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  let saved: Saved | null = null;
  let savedAt = 0;
  let stadiums: StadiumGeofencesResponse | null = null;
  let stadiumsAt = 0;
  let nearby: NearbyVenuesResponse = [];
  let refill: ReturnType<typeof setTimeout> | null = null;
  let lastTick = 0;
  let passesBlockedUntil = 0;
  let reportsBlockedUntil = 0;
  let holdUntil = 0;
  let quietUntil = 0;

  const between = (from: number, to: number): number => from + Math.random() * (to - from);

  /** One at a time, in the order they were asked for. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work, work);
    queue = result.catch(() => undefined);
    return result;
  };

  const fail = (error: unknown): void => {
    try {
      options.onError?.(error instanceof Error ? error : new Error(String(error)));
    } catch {
      // Listener bugs must not stop the tracker.
    }
  };

  // --- what the phone remembers ------------------------------------------

  const load = async (): Promise<Saved> => {
    if (saved) return saved;
    try {
      const text = await options.storage.get(STORAGE_KEY);
      const read = text ? (JSON.parse(text) as Saved) : null;
      if (read && Array.isArray(read.passes)) saved = { passes: read.passes, visit: read.visit ?? null };
    } catch (error) {
      fail(error);
    }
    return (saved ??= { passes: [], visit: null });
  };

  const save = async (now: number): Promise<void> => {
    if (!saved) return;
    const current = Math.floor(now / PERIOD_MS);
    saved.passes = saved.passes.filter((p) =>
      p.usedAt === undefined ? p.period >= current - 1 : now - p.usedAt < KEEP_USED,
    );
    savedAt = now;
    try {
      await options.storage.set(STORAGE_KEY, JSON.stringify(saved));
    } catch (error) {
      fail(error);
    }
  };

  // --- talking to the server ---------------------------------------------

  const serverSaid = (error: unknown, code: string): boolean =>
    error instanceof LyntariApiError && error.code === code;
  /** The server understood and said no. Asking again won't change that. */
  const refused = (error: unknown): boolean =>
    error instanceof LyntariApiError && error.status >= 400 && error.status < 500 && error.status !== 429;

  const send = (pass: Pass, rest: Omit<PresenceUpdateRequest, 'token' | 'period' | 'key_id' | 'pass'>) =>
    api.report({ token: pass.token, period: pass.period, key_id: pass.keyId, pass: pass.pass, ...rest });

  /** Close the open token. Throws when the server can't be reached, so nothing new is opened. */
  const close = async (memory: Saved, state: 'left' | 'switch'): Promise<void> => {
    const { visit } = memory;
    if (!visit || visit.open === null) return;
    const pass = memory.passes.find((p) => p.period === visit.open && p.usedAt !== undefined && !p.done);
    if (pass) {
      try {
        await send(pass, { state });
      } catch (error) {
        if (!refused(error)) throw error;
      }
      if (state === 'switch') pass.done = true;
    }
    visit.open = null;
    visit.carry = state === 'switch';
  };

  const getStadiums = async (now: number): Promise<StadiumGeofencesResponse> => {
    if (!stadiums || now - stadiumsAt > BOUNDARIES_FRESH) {
      try {
        stadiums = await api.stadiumGeofences();
        stadiumsAt = now;
      } catch (error) {
        if (!stadiums) throw error;
        fail(error);
        stadiumsAt = now - BOUNDARIES_FRESH + BOUNDARIES_RETRY;
      }
    }
    return stadiums;
  };

  /** Report nothing for a random while. */
  const hold = (): void => {
    const wait = between(APART, LONGEST_HOLD);
    holdUntil = Date.now() + wait;
    if (wakeUp) clearTimeout(wakeUp);
    wakeUp = running ? setTimeout(() => void tick(), wait + 50) : null;
  };

  const getMorePasses = async (memory: Saved, now: number): Promise<void> => {
    const current = Math.floor(now / PERIOD_MS);
    const have = new Set(memory.passes.filter((p) => !p.done).map((p) => p.period));
    const periods = Array.from({ length: PERIODS_AHEAD + 1 }, (_, i) => current + i).filter((p) => !have.has(p));
    if (periods.length === 0) return;
    try {
      const passes = await fetchPasses(periods, options.publicKeys, (input) => api.getPasses(input));
      memory.passes.push(...passes);
      // Nothing for now means the allowance is used up. Try again next period.
      passesBlockedUntil = passes.length > 0 ? 0 : (current + 1) * PERIOD_MS;
      await save(now);
    } catch (error) {
      passesBlockedUntil =
        now + (serverSaid(error, 'presence_off') || serverSaid(error, 'age_not_confirmed') ? 15 : 1) * MINUTE;
      if (serverSaid(error, 'presence_off')) reportsBlockedUntil = passesBlockedUntil;
      fail(error);
    }
  };

  /** Top up ahead of time, at a moment that says nothing about where the phone is. */
  const refillWhenDue = (memory: Saved, now: number): void => {
    const current = Math.floor(now / PERIOD_MS);
    const ahead = memory.passes.filter((p) => !p.done && p.period >= current).length;
    if (refill || !running || ahead >= REFILL_BELOW || now < passesBlockedUntil) return;
    const later = (longest: number): void => {
      refill = setTimeout(() => {
        refill = null;
        // Never right after a tick, during one, or just before the next.
        const since = Date.now() - lastTick;
        const apart = Math.min(APART, pollMs / 3);
        if (ticking || since < apart || pollMs - since < apart) return later(pollMs);
        void inTurn(async () => {
          if (!running) return;
          await getMorePasses(await load(), Date.now());
          quietUntil = Date.now() + apart;
        });
      }, between(0, longest));
    };
    later(ahead === 0 ? MINUTE : 10 * MINUTE);
  };

  // --- tokens ------------------------------------------------------------

  const slot = (now: number, phase: number): number => Math.floor((now - phase) / PERIOD_MS);
  const passFor = (memory: Saved, period: number): StoredPass | undefined =>
    memory.passes.find((p) => p.period === period && !p.done);

  /** A new visit changes token at a random point of the quarter hour. */
  const arrive = (memory: Saved, now: number): Visit => {
    const random = between(0, LATEST_PHASE);
    // Without a pass for the earlier period, start the 15 minutes now.
    const phase = passFor(memory, slot(now, random)) ? random : Math.min(now % PERIOD_MS, LATEST_PHASE);
    return { phase, zoneId: null, zoneSince: now, lastReport: now, open: null, carry: false };
  };

  // --- one tick ----------------------------------------------------------

  const emit = (state: PresenceTrackerState): void => {
    if (!running) return;
    try {
      options.onStateChange(state);
    } catch {
      // Listener bugs must not stop the tracker.
    }
  };

  const outside = async (memory: Saved, coordinates: LocationTrackerCoordinates, now: number): Promise<void> => {
    nearby = [];
    emit({
      inStadium: false, currentStadiumId: null, zoneId: null, zoneName: null,
      nearbyVenues: [], beacons: [], coordinates, sharing: 'outside',
    });
    if (memory.visit && memory.visit.open !== null && now >= holdUntil) {
      await close(memory, 'left');
      await save(now);
    }
    refillWhenDue(memory, now);
  };

  const inside = async (
    memory: Saved, stadiumId: string, coordinates: LocationTrackerCoordinates, now: number,
  ): Promise<void> => {
    const show = (sharing: PresenceSharing): void =>
      emit({
        inStadium: true, currentStadiumId: stadiumId, zoneId: memory.visit?.zoneId ?? null, zoneName: null,
        nearbyVenues: nearby, beacons: [], coordinates, sharing,
      });

    if (now < reportsBlockedUntil) return show('unavailable');

    // Passes first. If they had to be fetched here, wait a little before using one.
    if (!memory.passes.some((p) => !p.done && p.period >= Math.floor(now / PERIOD_MS)) && now >= passesBlockedUntil) {
      await getMorePasses(memory, now);
      if (now < reportsBlockedUntil) return show('unavailable');
      if (now >= passesBlockedUntil) hold();
    }
    if (now < holdUntil) return show('waiting');

    let visit = memory.visit;
    if (visit && now - visit.lastReport > VISIT_GAP) {
      await close(memory, 'left');
      visit.carry = false;
      // Back within the hour: the same moments, so no token is used for longer than 15 minutes.
      if (now - visit.lastReport > 60 * MINUTE) visit = null;
    }
    visit ??= arrive(memory, now);
    memory.visit = visit;

    const period = slot(now, visit.phase);
    if (visit.open !== null && visit.open !== period) {
      await close(memory, 'switch');
      await save(now);
    }
    const pass = passFor(memory, period);
    if (!pass) {
      show('waiting');
      return refillWhenDue(memory, now);
    }

    if (visit.open === null) {
      if (!visit.carry) {
        visit.zoneId = null;
        visit.zoneSince = now;
      }
      // Remembered before it's used, so it can always be erased.
      pass.usedAt = now;
      visit.open = period;
      await save(now);
    }
    const beacons = options.getBeacons?.().slice(0, MAX_BEACONS) ?? [];
    let answer;
    try {
      answer = await send(pass, {
        state: 'here',
        latitude: coordinates.latitude,
        longitude: coordinates.longitude,
        ...(coordinates.accuracy !== undefined ? { accuracy: coordinates.accuracy } : {}),
        // Whole seconds: a phone's exact clock error could tell phones apart.
        timestamp_ms: Math.floor(now / 1000) * 1000,
        ...(visit.carry
          ? {
              zone_minutes: Math.min(Math.floor((now - visit.zoneSince) / MINUTE), 1440),
              ...(visit.zoneId ? { from_zone_id: visit.zoneId } : {}),
            }
          : {}),
        ...(beacons.length > 0 ? { beacons } : {}),
      });
    } catch (error) {
      fail(error);
      if (serverSaid(error, 'presence_off')) {
        reportsBlockedUntil = now + 15 * MINUTE;
        return show('unavailable');
      }
      if (serverSaid(error, 'bad_pass')) {
        // Every pass with this key is worthless. Used tokens stay, for erasing.
        memory.passes = memory.passes.filter((p) => p.usedAt !== undefined || p.keyId !== pass.keyId);
      }
      if (refused(error)) {
        pass.done = true;
        visit.open = null;
        await save(now);
      }
      return show('waiting');
    }

    visit.carry = false;
    visit.lastReport = now;
    pass.usedAt = now;
    if (!answer.in_stadium) {
      // The server's boundary is newer than ours.
      visit.open = null;
      stadiumsAt = Math.min(stadiumsAt, now - BOUNDARIES_FRESH + BOUNDARIES_RETRY);
      await save(now);
      return outside(memory, coordinates, now);
    }
    const moved = answer.zone_id !== visit.zoneId;
    if (moved) {
      visit.zoneId = answer.zone_id;
      visit.zoneSince = now;
    }
    nearby = answer.nearby_venues ?? [];
    emit({
      inStadium: true, currentStadiumId: answer.stadium_id ?? stadiumId, zoneId: answer.zone_id, zoneName: answer.zone_name,
      nearbyVenues: nearby, beacons: answer.beacons ?? [], coordinates, sharing: 'on',
    });
    if (moved || now - savedAt > 2 * MINUTE) await save(now);
    refillWhenDue(memory, now);
  };

  const runTick = async (): Promise<void> => {
    // A forced tick just after a request for passes: the next one will do.
    if (!running || Date.now() < quietUntil) return;
    try {
      const coordinates = await options.getCurrentPosition();
      const now = Date.now();
      const memory = await load();
      const stadiumId = findStadium(await getStadiums(now), coordinates.latitude, coordinates.longitude);
      if (!running) return;
      await (stadiumId ? inside(memory, stadiumId, coordinates, now) : outside(memory, coordinates, now));
    } catch (error) {
      fail(error);
    }
  };

  const tick = (): Promise<void> => {
    // The phone was asleep. The app may be signing in again right now.
    if (running && lastTick && Date.now() - lastTick > 3 * pollMs) hold();
    lastTick = Date.now();
    return (ticking ??= inTurn(runTick).finally(() => {
      ticking = null;
    }));
  };

  const halt = (): void => {
    running = false;
    if (interval) clearInterval(interval);
    if (wakeUp) clearTimeout(wakeUp);
    if (refill) clearTimeout(refill);
    interval = wakeUp = refill = null;
  };

  return {
    start(): void {
      if (running) return;
      running = true;
      lastTick = 0;
      hold();
      void tick();
      interval = setInterval(() => void tick(), pollMs);
    },

    stop(): Promise<void> {
      halt();
      return inTurn(async () => {
        const memory = await load();
        if (memory.visit && memory.visit.open !== null) {
          try {
            await close(memory, 'left');
          } catch (error) {
            // Out of reach. The server forgets a silent phone by itself.
            fail(error);
          }
          await save(Date.now());
        }
      });
    },

    forceTick: tick,

    isRunning: () => running,

    eraseHistory: () =>
      inTurn(async () => {
        const memory = await load();
        let erased = 0;
        let failed = 0;
        for (const pass of memory.passes.filter((p) => p.usedAt !== undefined)) {
          try {
            await send(pass, { state: 'erase' });
          } catch (error) {
            if (!refused(error)) {
              fail(error);
              failed++;
              continue;
            }
          }
          erased++;
          memory.passes.splice(memory.passes.indexOf(pass), 1);
        }
        memory.visit = null;
        nearby = [];
        await save(Date.now());
        return { erased, failed };
      }),

    forget: () => {
      halt();
      return inTurn(async () => {
        saved = { passes: [], visit: null };
        nearby = [];
        passesBlockedUntil = reportsBlockedUntil = quietUntil = 0;
        await options.storage.remove(STORAGE_KEY);
      });
    },
  };
}
