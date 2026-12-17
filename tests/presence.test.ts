/**
 * Anonymous presence — boundary check, pass maths and the tracker.
 *
 * `FakeServer` plays the two endpoints with the real method (RFC 9497) and a
 * made-up key, checks every pass, and records every request. The tests then
 * look at what was sent, because that's the promise: no request may say both
 * who and where.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ristretto255_oprf } from '@noble/curves/ed25519.js';
import {
  createLyntariClient,
  InMemoryStorage,
  type LyntariClient,
  type PresenceTracker,
  type PresenceTrackerState,
} from '../src/index.js';
import { findStadium } from '../src/presence/boundary.js';
import { fromBase64Url, toBase64Url } from '../src/presence/passes.js';
import type { StadiumGeofenceRow } from '../src/schemas/index.js';

// Signing uses the platform's own async crypto, which fake timers can't wait for.
// `hmac.test.ts` covers it.
vi.mock('../src/transport/hmac.js', async (original) => ({
  ...(await original<typeof import('../src/transport/hmac.js')>()),
  signRequest: async ({ timestamp }: { timestamp?: number }) => ({
    timestamp: String(timestamp ?? Date.now()),
    signature: 'signed',
  }),
}));

const STADIUM = '11111111-1111-4111-8111-111111111111';
const ZONE_A = '22222222-2222-4222-8222-22222222222a';
const ZONE_B = '22222222-2222-4222-8222-22222222222b';
const PERIOD = 15 * 60_000;
const MINUTE = 60_000;
const INSIDE = { latitude: 10.5, longitude: 20.5, accuracy: 8 };
const INSIDE_B = { latitude: 10.8, longitude: 20.5, accuracy: 8 };
const OUTSIDE = { latitude: 12, longitude: 20.5, accuracy: 8 };

const square = (from: number, to: number, at = 0): number[][] => [
  [20 + from + at, 10 + from], [20 + to + at, 10 + from], [20 + to + at, 10 + to], [20 + from + at, 10 + to], [20 + from + at, 10 + from],
];
const geofence = (boundary: unknown, over: Partial<StadiumGeofenceRow> = {}): StadiumGeofenceRow => ({
  id: STADIUM, org_id: STADIUM, name: 'Stadium', boundary, active: true,
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', ...over,
});

describe('findStadium', () => {
  const at = (boundary: unknown, latitude: number, longitude: number, over = {}) =>
    findStadium([geofence(boundary, over)], latitude, longitude);

  it('knows inside from outside', () => {
    const polygon = { type: 'Polygon', coordinates: [square(0, 1)] };
    expect(at(polygon, 10.5, 20.5)).toBe(STADIUM);
    expect(at(polygon, 11.5, 20.5)).toBeNull();
    expect(at(polygon, 10.5, 21.5)).toBeNull();
    // Latitude and longitude aren't mixed up.
    expect(at(polygon, 20.5, 10.5)).toBeNull();
  });

  it('handles holes, several parts, and stadiums that are switched off', () => {
    const hole = { type: 'Polygon', coordinates: [square(0, 1), square(0.4, 0.6)] };
    expect(at(hole, 10.5, 20.5)).toBeNull();
    expect(at(hole, 10.2, 20.2)).toBe(STADIUM);
    const parts = { type: 'MultiPolygon', coordinates: [[square(0, 1)], [square(0, 1, 5)]] };
    expect(at(parts, 10.5, 25.5)).toBe(STADIUM);
    expect(at(parts, 10.5, 23)).toBeNull();
    expect(at({ type: 'Polygon', coordinates: [square(0, 1)] }, 10.5, 20.5, { active: false })).toBeNull();
    expect(at(null, 10.5, 20.5)).toBeNull();
  });
});

type Json = Record<string, unknown>;
interface Sent { at: number; slug: string; body: Json; headers: Record<string, string>; status: number }

class FakeServer {
  readonly sent: Sent[] = [];
  readonly open = new Map<string, { since: number; zone: string | null; dwell: number | undefined }>();
  readonly given = new Map<number, number>();
  on = true;
  offline = false;
  perPeriod = 2;
  serverSaysOutside = false;
  keys = this.suite(0).deriveKeyPair(new Uint8Array(32).fill(7), new TextEncoder().encode('test'));
  keyId = 1;

  suite(period: number) {
    return ristretto255_oprf.poprf(new TextEncoder().encode(`lyntari-presence-v1:${period}`));
  }
  get publicKey(): string { return toBase64Url(this.keys.publicKey); }
  calls(slug: string): Sent[] { return this.sent.filter((s) => s.slug === slug); }
  reports(state?: string): Sent[] { return this.calls('presence-update').filter((s) => !state || s.body.state === state); }

  fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (this.offline) throw new TypeError('offline');
    const slug = String(url).split('/').pop()!;
    const body = init?.body ? (JSON.parse(String(init.body)) as Json) : {};
    const [status, data] = this.answer(slug, body);
    this.sent.push({ at: Date.now(), slug, body, headers: (init?.headers ?? {}) as Record<string, string>, status });
    return { ok: status < 300, status, json: async () => data } as unknown as Response;
  };

  private answer(slug: string, body: Json): [number, unknown] {
    const no = (status: number, code: string): [number, unknown] => [status, { error: { code, message: code, request_id: 'r' } }];
    const auth = body._auth as Json | undefined;
    if (slug === 'stadium-geofences') return [200, [geofence({ type: 'Polygon', coordinates: [square(0, 1)] })]];
    if (slug === 'presence-passes') {
      if (!auth?.token) return no(401, 'missing_jwt');
      if (!this.on) return no(503, 'presence_off');
      const now = Math.floor(Date.now() / PERIOD);
      const passes = [];
      for (const { period, blinded } of body.passes as { period: number; blinded: string }[]) {
        if (period < now || period > now + 24 || (this.given.get(period) ?? 0) >= this.perPeriod) continue;
        this.given.set(period, (this.given.get(period) ?? 0) + 1);
        const { evaluated, proof } = this.suite(period).blindEvaluate(this.keys.secretKey, fromBase64Url(blinded));
        passes.push({ period, evaluated: toBase64Url(evaluated), proof: toBase64Url(proof) });
      }
      return [200, { key_id: this.keyId, public_key: this.publicKey, current_period: now, passes }];
    }
    if (slug === 'presence-update') {
      if (auth?.token) return no(400, 'identity_not_allowed');
      const { token, period, state } = body as { token: string; period: number; state: string };
      const input = Uint8Array.from(token.replace(/-/g, '').match(/../g)!, (h) => parseInt(h, 16));
      if (toBase64Url(this.suite(period).evaluate(this.keys.secretKey, input)) !== body.pass) return no(403, 'bad_pass');
      const late = Date.now() - (period + 1) * PERIOD;
      if (Date.now() < period * PERIOD - 5 * MINUTE || late > (state === 'here' ? 20 * MINUTE : state === 'erase' ? 10 * 24 * 60 * MINUTE : 120 * MINUTE)) {
        return no(403, 'pass_not_current');
      }
      if (state !== 'here' || this.serverSaysOutside) {
        this.open.delete(token);
        return [200, { success: true, in_stadium: false, stadium_id: null, zone_id: null, zone_name: null, nearby_venues: [] }];
      }
      if (!this.on) return no(503, 'presence_off');
      const zone = (body.latitude as number) > 10.7 ? ZONE_B : ZONE_A;
      if (!this.open.has(token)) this.open.set(token, { since: Date.now(), zone, dwell: body.zone_minutes as number | undefined });
      return [200, {
        success: true, in_stadium: true, stadium_id: STADIUM, zone_id: zone, zone_name: 'Zone', beacons: [],
        nearby_venues: [{ id: STADIUM, name: 'Stand', distance: 12, wait_time_minutes: 4, current_stadium_id: STADIUM }],
      }];
    }
    return no(404, 'not_found');
  }
}

// Hours of fake time with real signatures take a few seconds each.
describe('presence tracker', { timeout: 60_000 }, () => {
  let server: FakeServer;
  let client: LyntariClient;
  let storage: InMemoryStorage;
  let position: { latitude: number; longitude: number; accuracy: number };
  let states: PresenceTrackerState[];
  let errors: Error[];
  let tracker: PresenceTracker;

  /** Trackers from before this number are dead: their app was killed. */
  let launch = 0;
  const make = (publicKeys = [server.publicKey]): PresenceTracker => {
    const mine = launch;
    return client.presence.createTracker({
      publicKeys, storage,
      getCurrentPosition: async () => (mine === launch ? position : new Promise(() => undefined)),
      onStateChange: (s) => states.push(s), onError: (e) => errors.push(e),
    });
  };
  /** Wait for work that pauses along the way. */
  const finish = async <T>(work: Promise<T>): Promise<T> => {
    await run(1_000);
    return work;
  };
  const run = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
  const last = (): PresenceTrackerState => states[states.length - 1]!;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T18:03:20Z'));
    server = new FakeServer();
    globalThis.fetch = server.fetch as typeof fetch;
    client = createLyntariClient({ baseUrl: 'https://example.test/functions/v1', apiKey: 'pk', hmacSecret: 'sk' });
    client.setAccessToken('the-sign-in');
    storage = new InMemoryStorage();
    position = INSIDE;
    states = [];
    errors = [];
    tracker = make();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('sends nothing about its position outside a stadium', async () => {
    position = OUTSIDE;
    tracker.start();
    await run(3 * 60 * MINUTE);
    expect(last()).toMatchObject({ inStadium: false, sharing: 'outside', nearbyVenues: [] });
    expect(server.reports()).toHaveLength(0);
    expect(JSON.stringify(server.sent.map((s) => s.body))).not.toMatch(/latitude|longitude/);
    // It did get ready for a visit, at a random moment in the first minute.
    expect(server.calls('presence-passes').length).toBeGreaterThan(0);
  });

  it('never says who and where in one request', async () => {
    position = OUTSIDE;
    tracker.start();
    await run(5 * MINUTE);
    position = INSIDE;
    // The app also asks for ticks of its own while the user walks.
    const walking = setInterval(() => void tracker.forceTick(), 7_000);
    await run(5 * 60 * MINUTE);
    clearInterval(walking);
    position = OUTSIDE;
    await run(5 * MINUTE);
    expect(server.reports('here').length).toBeGreaterThan(300);
    for (const { slug, body, headers } of server.sent) {
      const who = (body._auth as Json | undefined)?.token !== undefined;
      const where = 'latitude' in body || 'token' in body;
      expect(who && where, slug).toBe(false);
      if (where) {
        expect(JSON.stringify(body)).not.toContain('the-sign-in');
        expect(Object.keys(headers)).toEqual(['Content-Type']);
      }
    }
    // Never side by side either, or the moment would give it away.
    const passCalls = server.calls('presence-passes');
    expect(passCalls.length).toBeGreaterThan(1);
    for (const { at } of passCalls) {
      for (const r of server.reports()) expect(Math.abs(r.at - at)).toBeGreaterThanOrEqual(4_900);
    }
    // Whole seconds only: an exact clock would be a fingerprint.
    for (const r of server.reports('here')) {
      expect((r.body.timestamp_ms as number) % 1000).toBe(0);
      expect(Number((r.body._auth as Json).timestamp) % 1000).toBe(0);
    }
    // The tokens never appear in what the signed-in call sends.
    const signedIn = JSON.stringify(server.calls('presence-passes').map((s) => s.body));
    for (const token of new Set(server.reports().map((r) => r.body.token as string))) {
      expect(signedIn).not.toContain(token);
      expect(signedIn).not.toContain(toBase64Url(Uint8Array.from(token.replace(/-/g, '').match(/../g)!, (h) => parseInt(h, 16))));
    }
    expect(errors).toEqual([]);
  });

  it.each([0, 0.2, 0.5, 0.8, 0.999])('uses a token for 15 minutes at most and closes it first (random %s)', async (random) => {
    vi.spyOn(Math, 'random').mockReturnValue(random);
    tracker.start();
    await run(2 * 60 * MINUTE);
    const uses = new Map<string, number[]>();
    for (const r of server.reports('here')) uses.set(r.body.token as string, [...(uses.get(r.body.token as string) ?? []), r.at]);
    expect(uses.size).toBeGreaterThanOrEqual(8);
    for (const times of uses.values()) expect(times[times.length - 1]! - times[0]!).toBeLessThanOrEqual(PERIOD);
    // One phone is never two people, and never disappears for longer than a poll.
    expect(server.open.size).toBe(1);
    const here = server.reports('here');
    for (let i = 1; i < here.length; i++) {
      expect(here[i]!.at - here[i - 1]!.at).toBeLessThanOrEqual(31_000);
      if (here[i]!.body.token !== here[i - 1]!.body.token) {
        const between = server.sent.slice(server.sent.indexOf(here[i - 1]!) + 1, server.sent.indexOf(here[i]!));
        expect(between.filter((s) => s.body.state === 'switch').map((s) => s.body.token)).toEqual([here[i - 1]!.body.token]);
      }
    }
    expect(server.sent.filter((s) => s.status >= 400)).toEqual([]);
  });

  it('says how long it has been in its zone when it changes token', async () => {
    tracker.start();
    await run(20 * MINUTE);
    const carried = server.reports('here').filter((r) => 'zone_minutes' in r.body);
    expect(carried).toHaveLength(1);
    expect(carried[0]!.body.from_zone_id).toBe(ZONE_A);
    expect(carried[0]!.body.zone_minutes).toBeGreaterThanOrEqual(10);
    position = INSIDE_B;
    await run(15 * MINUTE);
    const next = server.reports('here').filter((r) => 'zone_minutes' in r.body)[1]!;
    expect(next.body.from_zone_id).toBe(ZONE_B);
    expect(next.body.zone_minutes).toBeLessThanOrEqual(15);
  });

  it('waits a while when it had to fetch passes inside the stadium', async () => {
    tracker.start();
    await run(60_000);
    const asked = server.calls('presence-passes')[0]!.at;
    const reported = server.reports('here')[0]!.at;
    expect(reported - asked).toBeGreaterThanOrEqual(5_000);
    expect(reported - asked).toBeLessThanOrEqual(31_000);
    expect(states[0]).toMatchObject({ inStadium: true, sharing: 'waiting', currentStadiumId: STADIUM });
    expect(last()).toMatchObject({ sharing: 'on', zoneId: ZONE_A });
    expect(last().nearbyVenues).toHaveLength(1);
  });

  it('says it has left, and starts afresh when it returns', async () => {
    tracker.start();
    await run(5 * MINUTE);
    position = OUTSIDE;
    await run(MINUTE);
    expect(server.open.size).toBe(0);
    expect(server.reports('left')).toHaveLength(1);
    position = INSIDE;
    await run(MINUTE);
    expect(server.open.size).toBe(1);
    const back = server.reports('here').filter((r) => r.at > server.reports('left')[0]!.at)[0]!;
    expect(back.body).not.toHaveProperty('zone_minutes');
  });

  it('stop() tells the server and sends nothing more', async () => {
    tracker.start();
    await run(5 * MINUTE);
    await finish(tracker.stop());
    const count = server.sent.length;
    expect(server.open.size).toBe(0);
    await run(60 * MINUTE);
    expect(server.sent).toHaveLength(count);
    expect(tracker.isRunning()).toBe(false);
  });

  it('carries on with the same token after the app restarts', async () => {
    tracker.start();
    await run(2 * MINUTE);
    const before = server.reports('here').at(-1)!.body.token;
    const reports = server.reports('here').length;
    const requests = server.calls('presence-passes').length;
    launch++;
    client = createLyntariClient({ baseUrl: 'https://example.test/functions/v1', apiKey: 'pk', hmacSecret: 'sk' });
    client.setAccessToken('the-sign-in');
    tracker = make();
    tracker.start();
    await run(25_000);
    expect(server.reports('here').length).toBeGreaterThan(reports);
    expect(server.reports('here').at(-1)!.body.token).toBe(before);
    expect(server.calls('presence-passes')).toHaveLength(requests);
    expect(server.open.size).toBe(1);
  });

  it.each([0, 0.5, 0.999])('waits a random while after each start, so the report does not follow a sign-in (random %s)', async (random) => {
    tracker.start();
    await run(2 * MINUTE);
    await finish(tracker.stop());
    vi.spyOn(Math, 'random').mockReturnValue(random);
    const before = server.reports('here').length;
    const started = Date.now();
    tracker.start();
    await run(4_900);
    expect(server.reports('here')).toHaveLength(before);
    expect(last().sharing).toBe('waiting');
    await run(16_000);
    const wait = server.reports('here')[before]!.at - started;
    expect(wait).toBeGreaterThanOrEqual(5_000);
    expect(wait).toBeLessThan(20_500);
  });

  it('waits again when the phone wakes up', async () => {
    tracker.start();
    await run(5 * MINUTE);
    const before = server.reports().length;
    const woke = Date.now() + 5 * MINUTE;
    vi.setSystemTime(woke);
    await run(60_000);
    expect(server.reports()[before]!.at - woke).toBeGreaterThanOrEqual(5_000);
    expect(last().sharing).toBe('on');
  });

  it('forget() stops without a word to the server', async () => {
    tracker.start();
    await run(2 * MINUTE);
    expect(server.open.size).toBe(1);
    const sent = server.sent.length;
    await finish(tracker.forget());
    await run(10 * MINUTE);
    expect(tracker.isRunning()).toBe(false);
    expect(server.sent).toHaveLength(sent);
    expect(await storage.get('presence_tokens')).toBeNull();
    // A stop() on its heels has nothing left to tell either.
    await finish(tracker.stop());
    expect(server.sent).toHaveLength(sent);
  });

  it('erases every token it used in the last day, then forgets them', async () => {
    tracker.start();
    await run(50 * MINUTE);
    const used = new Set(server.reports('here').map((r) => r.body.token));
    expect(used.size).toBeGreaterThanOrEqual(4);
    await finish(tracker.stop());
    server.offline = true;
    expect(await finish(tracker.eraseHistory())).toEqual({ erased: 0, failed: used.size });
    server.offline = false;
    expect(await finish(tracker.eraseHistory())).toEqual({ erased: used.size, failed: 0 });
    expect(new Set(server.reports('erase').map((r) => r.body.token))).toEqual(used);
    const left = await storage.get('presence_tokens');
    for (const token of used) expect(left).not.toContain(token);
  });

  it('drops used tokens after a day', async () => {
    tracker.start();
    await run(20 * MINUTE);
    const token = server.reports('here')[0]!.body.token as string;
    position = OUTSIDE;
    await run(2 * MINUTE);
    expect(await storage.get('presence_tokens')).toContain(token);
    await run(31 * 60 * MINUTE);
    expect(await storage.get('presence_tokens')).not.toContain(token);
  });

  it('refuses a server key the app does not know, and accepts the spare', async () => {
    tracker = make([toBase64Url(server.suite(0).generateKeyPair().publicKey)]);
    tracker.start();
    await run(5 * MINUTE);
    expect(server.reports()).toHaveLength(0);
    expect(errors[0]!.message).toMatch(/does not know/);
    await finish(tracker.stop());

    server.given.clear();
    tracker = make([toBase64Url(server.suite(0).generateKeyPair().publicKey), server.publicKey]);
    tracker.start();
    await run(MINUTE);
    expect(server.reports('here').every((r) => r.status === 200)).toBe(true);
    expect(server.reports('here').length).toBeGreaterThan(0);
  });

  it('refuses an answer with a wrong proof', async () => {
    const real = server.keys;
    const honest = server.publicKey;
    vi.spyOn(server, 'publicKey', 'get').mockReturnValue(honest);
    server.keys = { ...real, secretKey: server.suite(0).generateKeyPair().secretKey };
    tracker = make([honest]);
    tracker.start();
    await run(3 * MINUTE);
    expect(server.calls('presence-passes').length).toBeGreaterThan(0);
    expect(server.reports()).toHaveLength(0);
    expect(errors.length).toBeGreaterThan(0);
  });

  it('keeps quiet while anonymous presence is off, and comes back', async () => {
    server.on = false;
    tracker.start();
    await run(14 * MINUTE);
    expect(last()).toMatchObject({ inStadium: true, sharing: 'unavailable', nearbyVenues: [] });
    expect(server.calls('presence-passes')).toHaveLength(1);
    expect(server.reports()).toHaveLength(0);
    server.on = true;
    await run(5 * MINUTE);
    expect(last().sharing).toBe('on');
  });

  it('picks itself up after losing the network, without a second token open', async () => {
    tracker.start();
    await run(5 * MINUTE);
    server.offline = true;
    await run(4 * MINUTE);
    expect(errors.length).toBeGreaterThan(0);
    server.offline = false;
    await run(20 * MINUTE);
    expect(server.open.size).toBe(1);
    expect(last().sharing).toBe('on');
  });

  it('believes the server when its boundary is newer', async () => {
    server.serverSaysOutside = true;
    tracker.start();
    await run(MINUTE);
    expect(last()).toMatchObject({ inStadium: false, sharing: 'outside' });
    expect(server.open.size).toBe(0);
  });

  it('stops asking when the allowance is used up', async () => {
    server.perPeriod = 0;
    tracker.start();
    await run(10 * MINUTE);
    expect(server.calls('presence-passes')).toHaveLength(1);
    expect(last().sharing).toBe('waiting');
  });

  it('sends at most 8 beacons', async () => {
    tracker = client.presence.createTracker({
      publicKeys: [server.publicKey], storage, getCurrentPosition: async () => position, onStateChange: (s) => states.push(s),
      getBeacons: () => Array.from({ length: 12 }, (_, i) => ({ beacon_uuid: 'u', major: 1, minor: i })),
    });
    tracker.start();
    await run(MINUTE);
    expect(server.reports('here')[0]!.body.beacons).toHaveLength(8);
  });
});

describe('client.presence', () => {
  it('needs a sign-in for passes and never sends one with a report', async () => {
    const server = new FakeServer();
    globalThis.fetch = server.fetch as typeof fetch;
    const client = createLyntariClient({ baseUrl: 'https://example.test/functions/v1', apiKey: 'pk', hmacSecret: 'sk' });
    await expect(client.presence.getPasses({ passes: [] })).rejects.toThrow(/requires an access token/);
    client.setAccessToken('the-sign-in');
    await client.presence.report({ token: STADIUM, period: 1, key_id: 1, pass: 'x'.repeat(86), state: 'left' }).catch(() => undefined);
    expect(JSON.stringify(server.sent)).not.toContain('the-sign-in');
  });
});
