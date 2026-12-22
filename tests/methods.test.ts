/**
 * SDK method wrapper tests — mocked-fetch coverage.
 *
 * Verifies the wiring between `createLyntariClient` → method modules →
 * transport primitives across all four auth modes:
 *
 *   - `hmac` (auth flows like login)
 *   - `hmac+jwt` (most user-facing reads/mutations; requires accessToken)
 *   - `api-key-get` (waitboard, beacon-config, pos-current-visits)
 *   - `api-key-post` (congestion-history)
 *
 * Plus ancillary behaviors: client state mutation via `setAccessToken`,
 * the `requireAccessToken` guard, error envelope mapping to typed errors,
 * and idempotency-key header injection rules.
 *
 * The 30 methods are mechanical wiring around 4 transport calls; once the
 * 4 modes are validated we trust TypeScript + the transport-layer tests
 * (49 tests in hmac.test.ts) for the rest.
 */

import { describe, it, expect, beforeEach, vi, type MockedFunction } from 'vitest';
import {
  createLyntariClient,
  IdempotencyKeyConflictError,
  ValidationError,
  type LyntariClient,
} from '../src/index.js';

const BASE_URL = 'https://example.test/functions/v1';
const API_KEY = 'pk-test';
const HMAC_SECRET = 'sk-test';

interface MockResponseInit {
  ok: boolean;
  status: number;
  body: unknown;
}

function mockResponse({ ok, status, body }: MockResponseInit): Response {
  return {
    ok,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('createLyntariClient', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      hmacSecret: HMAC_SECRET,
    });
  });

  it('exposes all 5 domain namespaces + setAccessToken/getAccessToken', () => {
    expect(typeof client.auth).toBe('object');
    expect(typeof client.visits).toBe('object');
    expect(typeof client.location).toBe('object');
    expect(typeof client.notifications).toBe('object');
    expect(typeof client.reads).toBe('object');
    expect(typeof client.setAccessToken).toBe('function');
    expect(typeof client.getAccessToken).toBe('function');
    expect(client.getAccessToken()).toBeNull();
  });

  it('setAccessToken mutates state visible to getAccessToken', () => {
    expect(client.getAccessToken()).toBeNull();
    client.setAccessToken('jwt-abc');
    expect(client.getAccessToken()).toBe('jwt-abc');
    client.setAccessToken(null);
    expect(client.getAccessToken()).toBeNull();
  });
});

// === hmac mode (no JWT) ====================================================

describe('auth.login (hmac mode)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('POSTs to /consumer-login with email + password + _auth (apiKey, timestamp, signature)', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: {
          token: 'jwt-1',
          refresh_token: 'r-1',
          user_id: '7d42f058-b23e-4c33-804b-e78c01d9a443',
          expires_at: '2026-05-09T12:00:00.000Z',
        },
      }),
    );

    const result = await client.auth.login({ email: 'a@b.c', password: 'pw' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/consumer-login`);
    expect(init?.method).toBe('POST');

    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.email).toBe('a@b.c');
    expect(sentBody.password).toBe('pw');
    expect(sentBody._auth).toBeDefined();
    expect(sentBody._auth.apiKey).toBe(API_KEY);
    expect(typeof sentBody._auth.timestamp).toBe('string');
    expect(typeof sentBody._auth.signature).toBe('string');
    // login is non-JWT-issuing-side: no token in _auth (this is a token-issuing call)
    expect(sentBody._auth.token).toBeUndefined();

    expect(result.token).toBe('jwt-1');
    expect(result.user_id).toBe('7d42f058-b23e-4c33-804b-e78c01d9a443');
  });

  it('does NOT send Idempotency-Key for non-idempotent endpoints (idempotencyKey: null)', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: { token: 't', refresh_token: 'r', user_id: 'u', expires_at: '2026-01-01T00:00:00.000Z' },
      }),
    );

    await client.auth.login({ email: 'a@b.c', password: 'pw' });

    const headers = (fetchMock.mock.calls[0]![1]?.headers as Record<string, string>) ?? {};
    expect(headers['Idempotency-Key']).toBeUndefined();
    expect(headers['idempotency-key']).toBeUndefined();
  });
});

// === hmac+jwt mode =========================================================

describe('reads.profile (hmac+jwt mode)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('throws a clear error when accessToken is unset', async () => {
    await expect(client.reads.profile()).rejects.toThrow(/requires an access token/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('injects the access token into _auth.token when set', async () => {
    client.setAccessToken('jwt-abc.def.ghi');
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { id: 'u', email: 'x@y.z', created_at: '2026-01-01' } }),
    );

    await client.reads.profile();

    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(sentBody._auth.token).toBe('jwt-abc.def.ghi');
  });
});

describe('auth.deleteAccount (hmac+jwt + idempotent)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('jwt-1');
  });

  it('auto-generates an Idempotency-Key for idempotent endpoints', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { deleted: true } }),
    );

    await client.auth.deleteAccount();

    const headers = (fetchMock.mock.calls[0]![1]?.headers as Record<string, string>) ?? {};
    expect(headers['Idempotency-Key']).toBeDefined();
    expect(typeof headers['Idempotency-Key']).toBe('string');
    expect(headers['Idempotency-Key']!.length).toBeGreaterThan(0);
  });

  it('sends an empty body (no extra fields)', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { deleted: true } }),
    );

    await client.auth.deleteAccount();

    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(Object.keys(sentBody).sort()).toEqual(['_auth']);
  });
});

// === api-key-get mode ======================================================

describe('reads.waitboard (api-key-get mode)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('GETs /waitboard with apikey + x-api-key headers, no body, no JWT', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: [{ venue_id: 'v1', current_wait_minutes: 12 }] }),
    );

    const result = await client.reads.waitboard();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/waitboard`);
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();

    const headers = init?.headers as Record<string, string>;
    expect(headers['apikey']).toBe(API_KEY);
    expect(headers['x-api-key']).toBe(API_KEY);

    expect(Array.isArray(result)).toBe(true);
  });
});

describe('visits.posCurrentVisits (api-key-get with POS-specific key)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('uses the POS-specific key, NOT the consumer apiKey from config', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({ ok: true, status: 200, body: [] }));

    await client.visits.posCurrentVisits('pos-key-deployment-A');

    const headers = fetchMock.mock.calls[0]![1]?.headers as Record<string, string>;
    expect(headers['apikey']).toBe('pos-key-deployment-A');
    expect(headers['x-api-key']).toBe('pos-key-deployment-A');
    expect(headers['apikey']).not.toBe(API_KEY);
  });
});

// === api-key-post mode =====================================================

describe('visits.congestionHistory (api-key-post mode)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('POSTs to /congestion-history with _auth.apiKey ONLY (no signature, no timestamp)', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: [{ congestion_pct: 0.42 }] }),
    );

    await client.visits.congestionHistory({
      p_stadium_id: 'b47f4b9d-e1f9-444a-aef4-8adf666befbc',
      p_from: '2026-05-08T00:00:00.000Z',
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/congestion-history`);
    expect(init?.method).toBe('POST');

    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.p_stadium_id).toBe('b47f4b9d-e1f9-444a-aef4-8adf666befbc');
    expect(sentBody._auth).toEqual({ apiKey: API_KEY });
    // CRITICAL: no signature/timestamp/token in this auth mode
    expect(sentBody._auth.signature).toBeUndefined();
    expect(sentBody._auth.timestamp).toBeUndefined();
    expect(sentBody._auth.token).toBeUndefined();
  });
});

// === Error envelope mapping ================================================

describe('error envelope mapping', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('maps 400 validation_failed to ValidationError', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: false,
        status: 400,
        body: {
          error: {
            code: 'validation_failed',
            message: 'Required',
            request_id: 'req_xyz',
            details: { field: 'email', issues: [{ code: 'invalid_type', path: ['email'] }] },
          },
        },
      }),
    );

    await expect(client.auth.login({ email: 'bad', password: 'pw' })).rejects.toBeInstanceOf(
      ValidationError,
    );

    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: false,
        status: 400,
        body: { error: { code: 'validation_failed', message: '', request_id: 'req_2' } },
      }),
    );

    try {
      await client.auth.login({ email: 'bad', password: 'pw' });
      throw new Error('expected throw');
    } catch (e) {
      expect(e).toBeInstanceOf(ValidationError);
      const err = e as ValidationError;
      expect(err.code).toBe('validation_failed');
      expect(err.status).toBe(400);
      expect(err.requestId).toBe('req_2');
    }
  });

  it('maps 409 idempotency_key_conflict to IdempotencyKeyConflictError', async () => {
    client.setAccessToken('jwt-1');
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: false,
        status: 409,
        body: {
          error: {
            code: 'idempotency_key_conflict',
            message: 'Idempotency key was previously used with a different request body.',
            request_id: 'req_conf',
            details: { existing_request_hash_prefix: 'ab12cd34' },
          },
        },
      }),
    );

    await expect(client.auth.deleteAccount()).rejects.toBeInstanceOf(IdempotencyKeyConflictError);
  });
});

// === insights operator EFs (hmac+jwt mode) =================================

describe('insights.recordFeedback (hmac+jwt mode)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('jwt-operator-1');
  });

  it('POSTs to /record-insight-feedback with insight_id + sentiment + _auth (jwt + signature)', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: { feedback_id: '9c5cf26a-7e1d-4f3a-8c91-7a0b1f5d6e22' },
      }),
    );

    const result = await client.insights.recordFeedback({
      insight_id: '7d42f058-b23e-4c33-804b-e78c01d9a443',
      sentiment: 'useful',
      reason_code: null,
      notes: null,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/record-insight-feedback`);
    expect(init?.method).toBe('POST');

    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.insight_id).toBe('7d42f058-b23e-4c33-804b-e78c01d9a443');
    expect(sentBody.sentiment).toBe('useful');
    expect(sentBody._auth.apiKey).toBe(API_KEY);
    expect(sentBody._auth.token).toBe('jwt-operator-1');
    expect(typeof sentBody._auth.timestamp).toBe('string');
    expect(typeof sentBody._auth.signature).toBe('string');

    // non-idempotent: no Idempotency-Key header
    const headers = (init?.headers as Record<string, string>) ?? {};
    expect(headers['Idempotency-Key']).toBeUndefined();

    expect(result.feedback_id).toBe('9c5cf26a-7e1d-4f3a-8c91-7a0b1f5d6e22');
  });
});

describe('insights.updateLifecycle (hmac+jwt mode)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('jwt-operator-2');
  });

  it('POSTs to /update-insight-lifecycle with action + action_taken_text passed through', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: {
          ok: true,
          insight_id: '7d42f058-b23e-4c33-804b-e78c01d9a443',
          action: 'act',
        },
      }),
    );

    const result = await client.insights.updateLifecycle({
      insight_id: '7d42f058-b23e-4c33-804b-e78c01d9a443',
      action: 'act',
      action_taken_text: 'Dispatched 3 runners to gate 7',
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/update-insight-lifecycle`);
    expect(init?.method).toBe('POST');

    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.action).toBe('act');
    expect(sentBody.action_taken_text).toBe('Dispatched 3 runners to gate 7');
    expect(sentBody._auth.token).toBe('jwt-operator-2');

    expect(result.ok).toBe(true);
    expect(result.action).toBe('act');
  });
});

// === events operator EFs (hmac+jwt mode, discriminated union) ==============

describe('events.manageStaffing (hmac+jwt mode, discriminated union)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;
  const VENUE_ID = '3d7d62b4-45ed-471c-93e9-4a01fe4825c1';
  const STAFFING_ID = 'a91b1f00-2c1f-4a44-8a55-bb9c8a8e7e02';

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('jwt-operator-events');
  });

  it('action=insert — POSTs venue_id + role + staff_count, returns staffing_id', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: { ok: true, action: 'insert', staffing_id: STAFFING_ID },
      }),
    );

    const result = await client.events.manageStaffing({
      action: 'insert',
      venue_id: VENUE_ID,
      role: 'cashier',
      staff_count: 3,
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/manage-venue-staffing`);
    expect(init?.method).toBe('POST');
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.action).toBe('insert');
    expect(sentBody.venue_id).toBe(VENUE_ID);
    expect(sentBody.role).toBe('cashier');
    expect(sentBody.staff_count).toBe(3);
    expect(sentBody._auth.token).toBe('jwt-operator-events');
    expect(typeof sentBody._auth.signature).toBe('string');

    // type narrowing: insert response has staffing_id
    if (result.action === 'insert') {
      expect(result.staffing_id).toBe(STAFFING_ID);
    } else {
      throw new Error('expected action=insert response');
    }
  });

  it('action=close — POSTs staffing_id only, returns ok envelope', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { ok: true, action: 'close' } }),
    );

    const result = await client.events.manageStaffing({
      action: 'close',
      staffing_id: STAFFING_ID,
    });

    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(sentBody.action).toBe('close');
    expect(sentBody.staffing_id).toBe(STAFFING_ID);
    // close branch does NOT carry venue_id / role / staff_count
    expect(sentBody.venue_id).toBeUndefined();
    expect(sentBody.role).toBeUndefined();
    expect(sentBody.staff_count).toBeUndefined();

    expect(result.action).toBe('close');
    expect(result.ok).toBe(true);
  });

  it('action=close_all — POSTs venue_id, returns closed_count', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: { ok: true, action: 'close_all', closed_count: 4 },
      }),
    );

    const result = await client.events.manageStaffing({
      action: 'close_all',
      venue_id: VENUE_ID,
    });

    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(sentBody.action).toBe('close_all');
    expect(sentBody.venue_id).toBe(VENUE_ID);

    if (result.action === 'close_all') {
      expect(result.closed_count).toBe(4);
    } else {
      throw new Error('expected action=close_all response');
    }
  });
});

describe('events.managePhase (hmac+jwt mode, discriminated union)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;
  const EVENT_ID = 'b47f4b9d-e1f9-444a-aef4-8adf666befbc';
  const PHASE_ROW_ID = 'c5a2f1d3-9e8b-4d7a-b612-1f0e3d9c5a6b';

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('jwt-operator-phases');
  });

  it('action=started — POSTs event_id + phase_name, server hard-validates name; client returns phase_row_id', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: { ok: true, action: 'started', phase_row_id: PHASE_ROW_ID },
      }),
    );

    const result = await client.events.managePhase({
      action: 'started',
      event_id: EVENT_ID,
      phase_name: 'Q2',
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/manage-event-phases`);
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.action).toBe('started');
    expect(sentBody.event_id).toBe(EVENT_ID);
    expect(sentBody.phase_name).toBe('Q2');
    expect(sentBody._auth.token).toBe('jwt-operator-phases');

    if (result.action === 'started') {
      expect(result.phase_row_id).toBe(PHASE_ROW_ID);
    } else {
      throw new Error('expected action=started response');
    }
  });

  it('action=ended — POSTs event_id + phase_name, returns ok envelope', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { ok: true, action: 'ended' } }),
    );

    const result = await client.events.managePhase({
      action: 'ended',
      event_id: EVENT_ID,
      phase_name: 'halftime',
    });

    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(sentBody.action).toBe('ended');
    expect(sentBody.event_id).toBe(EVENT_ID);
    expect(sentBody.phase_name).toBe('halftime');

    expect(result.action).toBe('ended');
    expect(result.ok).toBe(true);
  });

  it('action=get_taxonomies — POSTs sport, returns phases array (read-only path)', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: {
          ok: true,
          action: 'get_taxonomies',
          phases: [
            { sport: 'NFL', phase_name: 'pre_game', phase_index: 0 },
            { sport: 'NFL', phase_name: 'Q1', phase_index: 1 },
            { sport: 'NFL', phase_name: 'Q2', phase_index: 2 },
            { sport: 'NFL', phase_name: 'halftime', phase_index: 3 },
            { sport: 'NFL', phase_name: 'Q3', phase_index: 4 },
            { sport: 'NFL', phase_name: 'Q4', phase_index: 5 },
            { sport: 'NFL', phase_name: 'OT', phase_index: 6 },
            { sport: 'NFL', phase_name: 'post', phase_index: 7 },
          ],
        },
      }),
    );

    const result = await client.events.managePhase({
      action: 'get_taxonomies',
      sport: 'NFL',
    });

    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(sentBody.action).toBe('get_taxonomies');
    expect(sentBody.sport).toBe('NFL');

    if (result.action === 'get_taxonomies') {
      expect(result.phases.length).toBe(8);
      expect(result.phases[0]).toMatchObject({ phase_name: 'pre_game' });
    } else {
      throw new Error('expected action=get_taxonomies response');
    }
  });
});

// === consent consumer EFs (hmac+jwt mode) ==================================

describe('consent.get (hmac+jwt mode)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('jwt-consumer-1');
  });

  it('throws a clear error when accessToken is unset', async () => {
    client.setAccessToken(null);
    await expect(client.consent.get()).rejects.toThrow(/requires an access token/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('POSTs an empty body to /consent-get with _auth (jwt + signature), no Idempotency-Key', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: {
          consent: {
            personalization: { granted: true, granted_at: '2026-06-28T10:00:00.000Z', revoked_at: null },
          },
        },
      }),
    );

    const result = await client.consent.get();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/consent-get`);
    expect(init?.method).toBe('POST');

    const sentBody = JSON.parse(init?.body as string);
    // empty body apart from the injected _auth block
    expect(Object.keys(sentBody).sort()).toEqual(['_auth']);
    expect(sentBody._auth.token).toBe('jwt-consumer-1');
    expect(typeof sentBody._auth.signature).toBe('string');

    // non-idempotent: no Idempotency-Key header
    const headers = (init?.headers as Record<string, string>) ?? {};
    expect(headers['Idempotency-Key']).toBeUndefined();

    expect(result.consent.personalization?.granted).toBe(true);
  });
});

describe('consent.set (hmac+jwt + idempotent)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('jwt-consumer-2');
  });

  it('POSTs a grant to /consent-set and auto-generates an Idempotency-Key', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: {
          consent: {
            personalization: { granted: true, granted_at: '2026-06-28T10:05:00.000Z', revoked_at: null },
          },
        },
      }),
    );

    const result = await client.consent.set({ consent_type: 'personalization', granted: true });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/consent-set`);
    expect(init?.method).toBe('POST');

    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.consent_type).toBe('personalization');
    expect(sentBody.granted).toBe(true);
    expect(sentBody._auth.token).toBe('jwt-consumer-2');

    // idempotent endpoint: transport injects a default Idempotency-Key
    const headers = (init?.headers as Record<string, string>) ?? {};
    expect(headers['Idempotency-Key']).toBeDefined();
    expect(headers['Idempotency-Key']!.length).toBeGreaterThan(0);

    expect(result.consent.personalization?.granted).toBe(true);
  });

  it('POSTs a one-tap revoke (granted: false) and reflects the revoked state', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: {
          consent: {
            personalization: { granted: false, granted_at: '2026-06-28T10:05:00.000Z', revoked_at: '2026-06-28T11:00:00.000Z' },
          },
        },
      }),
    );

    const result = await client.consent.set({ consent_type: 'personalization', granted: false });

    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(sentBody.granted).toBe(false);
    expect(result.consent.personalization?.granted).toBe(false);
    expect(result.consent.personalization?.revoked_at).toBe('2026-06-28T11:00:00.000Z');
  });
});

// === recommendations consumer EF (hmac+jwt mode) ===========================

describe('recommendations.get (hmac+jwt mode)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('jwt-consumer-3');
  });

  it('POSTs venue_id to /recommendations and parses the empty-payload (ineligible) shape', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: {
          recommendation_id: null,
          user_id: null,
          venue_id: '3d7d62b4-45ed-471c-93e9-4a01fe4825c1',
          recommendation_type: null,
          items: [],
          score: null,
          confidence: null,
          valid_until: null,
          explanation_token: null,
          abo_eligibility: { enabled: false, reason: 'org_disabled' },
        },
      }),
    );

    const result = await client.recommendations.get({
      venue_id: '3d7d62b4-45ed-471c-93e9-4a01fe4825c1',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/recommendations`);
    expect(init?.method).toBe('POST');

    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.venue_id).toBe('3d7d62b4-45ed-471c-93e9-4a01fe4825c1');
    expect(sentBody._auth.token).toBe('jwt-consumer-3');
    expect(typeof sentBody._auth.signature).toBe('string');

    // non-idempotent: no Idempotency-Key header
    const headers = (init?.headers as Record<string, string>) ?? {};
    expect(headers['Idempotency-Key']).toBeUndefined();

    expect(result.items).toEqual([]);
    expect(result.abo_eligibility.enabled).toBe(false);
    expect(result.abo_eligibility.reason).toBe('org_disabled');
  });

  it('parses an eligible payload with opaque items + explanation token', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: {
          recommendation_id: '9c5cf26a-7e1d-4f3a-8c91-7a0b1f5d6e22',
          user_id: '7d42f058-b23e-4c33-804b-e78c01d9a443',
          venue_id: '3d7d62b4-45ed-471c-93e9-4a01fe4825c1',
          recommendation_type: 'concession',
          items: [{ entity_id: 'opaque-1', rank: 1 }, { entity_id: 'opaque-2', rank: 2 }],
          score: 0.82,
          confidence: 0.61,
          valid_until: '2026-06-28T23:59:59.000Z',
          explanation_token: 'tok_opaque_abc123',
          abo_eligibility: { enabled: true, reason: null },
        },
      }),
    );

    const result = await client.recommendations.get({
      venue_id: '3d7d62b4-45ed-471c-93e9-4a01fe4825c1',
    });

    expect(result.items.length).toBe(2);
    expect(result.recommendation_type).toBe('concession');
    expect(result.explanation_token).toBe('tok_opaque_abc123');
    expect(result.abo_eligibility.enabled).toBe(true);
    expect(result.abo_eligibility.reason).toBeNull();
  });
});

// === privacy / DSR consumer EF (hmac+jwt + idempotent) =====================

describe('privacy.submitDsr (hmac+jwt + idempotent)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('jwt-consumer-4');
  });

  it('POSTs a deletion request to /dsr, auto-generates an Idempotency-Key, and parses the request record', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({
        ok: true,
        status: 200,
        body: {
          dsr: {
            dsr_id: 'a3f0c8e2-1d44-4b91-9c7e-8f2a6b0d1e33',
            request_type: 'erasure',
            result: { status: 'completed' },
          },
        },
      }),
    );

    const result = await client.privacy.submitDsr({ request_type: 'deletion' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/dsr`);
    expect(init?.method).toBe('POST');

    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.request_type).toBe('deletion');
    expect(sentBody._auth.token).toBe('jwt-consumer-4');
    expect(typeof sentBody._auth.signature).toBe('string');

    // idempotent endpoint: transport injects a default Idempotency-Key
    const headers = (init?.headers as Record<string, string>) ?? {};
    expect(headers['Idempotency-Key']).toBeDefined();
    expect(headers['Idempotency-Key']!.length).toBeGreaterThan(0);

    expect(result.dsr.dsr_id).toBe('a3f0c8e2-1d44-4b91-9c7e-8f2a6b0d1e33');
    expect(result.dsr.request_type).toBe('erasure');
  });

  it('accepts the access and portability verbs', async () => {
    fetchMock.mockResolvedValue(
      mockResponse({
        ok: true,
        status: 200,
        body: { dsr: { dsr_id: 'd1', request_type: 'access', result: {} } },
      }),
    );

    await client.privacy.submitDsr({ request_type: 'access' });
    expect(JSON.parse(fetchMock.mock.calls[0]![1]?.body as string).request_type).toBe('access');

    await client.privacy.submitDsr({ request_type: 'portability' });
    expect(JSON.parse(fetchMock.mock.calls[1]![1]?.body as string).request_type).toBe('portability');
  });
});

// === operator S2S surface (cluster #89) ====================================

describe('operator.insights (partner API-key mode)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('POSTs to /operator-insights with the partner key in _auth.apiKey (no HMAC/JWT)', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { insights: [{ id: 'i1', title: 'x', body: null, urgency: 'high', confidence: 0.9, venue_id: 'v1', venue_name: 'V', valid_until: null, lifecycle_state: 'active', created_at: null }], org_id: 'org-a' } }),
    );

    const result = await client.operator.insights('lyn_partnerkey', { limit: 5 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/operator-insights`);
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody._auth.apiKey).toBe('lyn_partnerkey');
    expect(sentBody._auth.signature).toBeUndefined(); // no HMAC on the operator read path
    expect(sentBody.limit).toBe(5);
    expect(result.insights[0]!.id).toBe('i1');
    expect(result.org_id).toBe('org-a');
  });
});

describe('operator.auditLog (partner API-key mode; cluster #80)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('POSTs a category-filtered read to /operator-audit-log with the partner key', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { events: [{ id: 8, occurred_at: '2026-07-14T00:00:00.000Z', actor_type: 'partner_key', actor_id: 'key-1', event_category: 'isolation', event_type: 'org_access_denied', target_type: 'audit', target_id: 'org-b', outcome: 'denied', request_id: 'req_1', detail: { surface: 'operator-audit-log' } }], org_id: 'org-a' } }),
    );

    const result = await client.operator.auditLog('lyn_partnerkey', { category: 'isolation', limit: 50 });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/operator-audit-log`);
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody._auth.apiKey).toBe('lyn_partnerkey');
    expect(sentBody.category).toBe('isolation');
    expect(result.events[0]!.event_type).toBe('org_access_denied');
    expect(result.events[0]!.outcome).toBe('denied');
    expect(result.org_id).toBe('org-a');
  });
});

describe('operator.sensorCoverage (partner API-key mode; cluster #83)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('POSTs to /operator-sensor-coverage with the partner key and returns per-source coverage', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { coverage: [
        { source_type: 'turnstile', venue_id: 'v1', zone_id: 'z1', active: true, coverage_confidence: 0.95, label: 'NE turnstile', last_reading_at: '2026-07-14T14:00:00.000Z', is_stale: false },
        { source_type: 'wifi_probe', venue_id: 'v1', zone_id: null, active: true, coverage_confidence: 0.6, label: 'WiFi APs', last_reading_at: null, is_stale: true },
      ], org_id: 'org-a' } }),
    );

    const result = await client.operator.sensorCoverage('lyn_partnerkey');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/operator-sensor-coverage`);
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody._auth.apiKey).toBe('lyn_partnerkey');
    expect(sentBody._auth.signature).toBeUndefined(); // no HMAC on the operator read path
    expect(result.coverage[0]!.source_type).toBe('turnstile');
    expect(result.coverage[0]!.is_stale).toBe(false);
    expect(result.coverage[1]!.is_stale).toBe(true); // no feed yet
    expect(result.org_id).toBe('org-a');
  });
});

describe('operator.externalFeedCoverage (partner API-key mode; cluster #84)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('POSTs to /operator-external-feed-coverage with the partner key and returns per-feed coverage', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { coverage: [
        { feed_type: 'screening', venue_id: 'v1', zone_id: 'z1', active: true, coverage_confidence: 0.95, label: 'NE screening', last_signal_at: '2026-07-14T14:00:00.000Z', is_stale: false },
        { feed_type: 'fire', venue_id: 'v1', zone_id: null, active: true, coverage_confidence: 1.0, label: 'Fire panel', last_signal_at: null, is_stale: true },
      ], org_id: 'org-a' } }),
    );

    const result = await client.operator.externalFeedCoverage('lyn_partnerkey');

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/operator-external-feed-coverage`);
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody._auth.apiKey).toBe('lyn_partnerkey');
    expect(sentBody._auth.signature).toBeUndefined(); // no HMAC on the operator read path
    expect(result.coverage[0]!.feed_type).toBe('screening');
    expect(result.coverage[0]!.is_stale).toBe(false);
    expect(result.coverage[1]!.is_stale).toBe(true); // no signal yet
    expect(result.org_id).toBe('org-a');
  });
});

describe('operator.whatIf (partner API-key mode; cluster #85)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('POSTs the scenario to /operator-what-if with the partner key and returns the projection', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: {
        basis: 'deterministic_surrogate',
        venue_id: 'v1',
        scenario: { attendance: 45000, closed_zones: 2, event_phase: 'egress', service_rate_multiplier: 1 },
        projection: { projected_wait_minutes: 23.4, projected_congestion_tier: 4, projected_staffing_need: 13, load_factor: 2.25 },
      } }),
    );

    const result = await client.operator.whatIf('lyn_partnerkey', {
      venue_id: 'a2f9c1e0-0000-4000-8000-000000000001',
      scenario: { attendance: 45000, closed_zones: 2, event_phase: 'egress' },
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/operator-what-if`);
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody._auth.apiKey).toBe('lyn_partnerkey');
    expect(sentBody._auth.signature).toBeUndefined(); // no HMAC on the operator path
    expect(sentBody.scenario.attendance).toBe(45000);
    expect(result.basis).toBe('deterministic_surrogate');
    expect(result.projection.projected_congestion_tier).toBe(4);
  });
});

describe('operator.connectPos (partner API-key mode; cluster #85)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('POSTs to /pos-connect and returns the aggregator connect-widget URL', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: {
        connect_url: 'https://connect.omnivore.example/widget/abc123',
        aggregator: 'omnivore', status: 'pending', connection_row_id: 'conn-1',
      } }),
    );

    const result = await client.operator.connectPos('lyn_partnerkey', {
      venue_id: 'a2f9c1e0-0000-4000-8000-000000000001', aggregator: 'omnivore',
    });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/pos-connect`);
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody._auth.apiKey).toBe('lyn_partnerkey');
    expect(sentBody.aggregator).toBe('omnivore');
    expect(result.connect_url).toContain('omnivore');
    expect(result.status).toBe('pending');
  });
});

describe('operator.onboard convenience wrappers (partner API-key mode; cluster #85)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;
  const VENUE = 'a2f9c1e0-0000-4000-8000-000000000001';

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('venueConfig() dispatches action=venue_config to /operator-onboard', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { action: 'venue_config', result: { onboarding_status: 'configured' } } }),
    );
    const result = await client.operator.venueConfig('lyn_partnerkey', { venue_id: VENUE });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/operator-onboard`);
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.action).toBe('venue_config');
    expect(sentBody.venue_id).toBe(VENUE);
    expect(result.action).toBe('venue_config');
  });

  it('registerSensorSource() dispatches action=register_sensor_source', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { action: 'register_sensor_source', result: { sensor_source_id: 's1' } } }),
    );
    await client.operator.registerSensorSource('lyn_partnerkey', { venue_id: VENUE, source_type: 'wifi_probe', label: 'NG WiFi' });
    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(sentBody.action).toBe('register_sensor_source');
    expect(sentBody.source_type).toBe('wifi_probe');
  });

  it('registerExternalSource() dispatches action=register_external_source', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { action: 'register_external_source', result: { external_source_id: 'e1' } } }),
    );
    await client.operator.registerExternalSource('lyn_partnerkey', { venue_id: VENUE, feed_type: 'drone' });
    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(sentBody.action).toBe('register_external_source');
    expect(sentBody.feed_type).toBe('drone');
  });

  it('submitIngestMapping() dispatches action=submit_mapping', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { action: 'submit_mapping', result: { mapping_id: 'm1' } } }),
    );
    await client.operator.submitIngestMapping('lyn_partnerkey', {
      venue_id: VENUE, source_format: 'historical_ticket_scan_csv', stream: 'scans',
      column_map: { zone: 'section' },
    });
    const sentBody = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(sentBody.action).toBe('submit_mapping');
    expect(sentBody.source_format).toBe('historical_ticket_scan_csv');
  });
});

describe('operator.manageApiKeys (hmac+jwt)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
    client.setAccessToken('operator-jwt');
  });

  it('issues a key: POSTs the discriminated union to /manage-api-keys with the operator JWT', async () => {
    fetchMock.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, body: { key: { id: 'k1', api_key: 'lyn_new', key_prefix: 'lyn_new12345', org_id: 'org-a', scopes: ['operator:insights'] } } }),
    );

    const result = await client.operator.manageApiKeys({ action: 'issue', label: 'partner', scopes: ['operator:insights'] });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/manage-api-keys`);
    const sentBody = JSON.parse(init?.body as string);
    expect(sentBody.action).toBe('issue');
    expect(sentBody._auth.token).toBe('operator-jwt');
    expect(result.key?.id).toBe('k1');
  });
});

// === auth hardening (cluster #89 Backend-008) ==============================

describe('auth password hardening (change / request-reset / reset-token)', () => {
  let fetchMock: MockedFunction<typeof fetch>;
  let client: LyntariClient;

  beforeEach(() => {
    fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    client = createLyntariClient({ baseUrl: BASE_URL, apiKey: API_KEY, hmacSecret: HMAC_SECRET });
  });

  it('changePassword POSTs to /change-password with the JWT (session factor)', async () => {
    client.setAccessToken('user-jwt');
    fetchMock.mockResolvedValueOnce(mockResponse({ ok: true, status: 200, body: { success: true } }));
    const r = await client.auth.changePassword({ new_password: 'a-strong-passphrase' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/change-password`);
    expect(JSON.parse(init?.body as string)._auth.token).toBe('user-jwt');
    expect(r.success).toBe(true);
  });

  it('changePassword sends current_password and returns the new session', async () => {
    client.setAccessToken('user-jwt');
    const session = {
      success: true,
      token: 'jwt-2',
      refresh_token: 'r-2',
      user_id: '00000000-0000-4000-8000-000000000001',
      expires_at: '2030-01-01T00:00:00.000Z',
      sessions_ended: 3,
    };
    fetchMock.mockResolvedValueOnce(mockResponse({ ok: true, status: 200, body: session }));
    const r = await client.auth.changePassword({ current_password: 'old-passphrase', new_password: 'a-strong-passphrase' });
    const b = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(b.current_password).toBe('old-passphrase');
    expect(b.new_password).toBe('a-strong-passphrase');
    expect(b._auth.token).toBe('user-jwt');
    expect(r).toEqual(session);
  });

  it('changePassword without current_password sends only new_password (older apps)', async () => {
    client.setAccessToken('user-jwt');
    fetchMock.mockResolvedValueOnce(mockResponse({ ok: true, status: 200, body: { success: true } }));
    await client.auth.changePassword({ new_password: 'a-strong-passphrase' });
    const b = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect('current_password' in b).toBe(false);
  });

  it('changePassword surfaces a wrong current_password as a 403', async () => {
    client.setAccessToken('user-jwt');
    fetchMock.mockResolvedValueOnce(mockResponse({
      ok: false, status: 403,
      body: { error: { code: 'current_password_incorrect', message: 'The current password is wrong.', request_id: 'req_1' } },
    }));
    await expect(client.auth.changePassword({ current_password: 'wrong', new_password: 'a-strong-passphrase' }))
      .rejects.toMatchObject({ status: 403, code: 'current_password_incorrect' });
  });

  it('requestPasswordReset POSTs an email to /request-password-reset (HMAC only)', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({ ok: true, status: 200, body: { message: 'ok' } }));
    await client.auth.requestPasswordReset({ email: 'user@example.com' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BASE_URL}/request-password-reset`);
    const b = JSON.parse(init?.body as string);
    expect(b.email).toBe('user@example.com');
    expect(b._auth.token).toBeUndefined(); // HMAC-only, no JWT
  });

  it('resetPassword sends the token (not email) to /reset-password', async () => {
    fetchMock.mockResolvedValueOnce(mockResponse({ ok: true, status: 200, body: { success: true } }));
    const r = await client.auth.resetPassword({ token: 'a'.repeat(64), new_password: 'a-strong-passphrase' });
    const b = JSON.parse(fetchMock.mock.calls[0]![1]?.body as string);
    expect(b.token).toBe('a'.repeat(64));
    expect(b.email).toBeUndefined(); // the pre-#89 email field is gone
    expect(r.success).toBe(true);
  });
});

// === idempotency-key explicit override =====================================

describe('idempotency-key explicit override', () => {
  it('the underlying transport accepts a caller-supplied idempotency key', async () => {
    // Note: v0.1 method wrappers don't expose an `opts` parameter for
    // overriding the idempotency key. Callers needing key coordination
    // across multiple SDK calls drop down to the transport layer
    // (`postWithHMAC` directly) — documented as a v0.1 non-feature in
    // the SDK README. This test pins the transport-level surface so a
    // future v0.2 method-level option can be added without contract
    // surprise.
    const { postWithHMAC } = await import('../src/transport/post.js');
    const fetchMock = vi.fn() as MockedFunction<typeof fetch>;
    globalThis.fetch = fetchMock;
    fetchMock.mockResolvedValueOnce(mockResponse({ ok: true, status: 200, body: { ok: true } }));

    await postWithHMAC({
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      hmacSecret: HMAC_SECRET,
      slug: 'visit-signals',
      body: {
        venue_id: '3d7d62b4-45ed-471c-93e9-4a01fe4825c1',
        signal_type: 'manual_checkin',
        timestamp_ms: 1_700_000_000_000,
      },
      accessToken: 'jwt-1',
      idempotencyKey: 'caller-supplied-key-123',
    });

    const headers = fetchMock.mock.calls[0]![1]?.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBe('caller-supplied-key-123');
  });
});
