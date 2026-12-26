import { describe, expect, it } from 'vitest';
import {
  AuthRefreshResponseSchema,
  OperatorOnboardResponseSchema,
  StadiumZonesResponseSchema,
  UuidSchema,
} from '../src/index.js';

describe('exported schemas', () => {
  it('accept a response that leaves out a field of unknown shape', () => {
    expect(OperatorOnboardResponseSchema.safeParse({ action: 'venue_config' }).success).toBe(true);
    expect(StadiumZonesResponseSchema.safeParse({ zones: [] }).success).toBe(true);
  });

  it('accept RFC UUIDs and the all-zero UUID, and refuse other look-alikes', () => {
    expect(UuidSchema.safeParse('3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f').success).toBe(true);
    expect(UuidSchema.safeParse('00000000-0000-0000-0000-000000000000').success).toBe(true);
    expect(UuidSchema.safeParse('11111111-1111-1111-1111-111111111111').success).toBe(false);
  });

  it('need seconds in a time', () => {
    const at = (expires_at: string) =>
      AuthRefreshResponseSchema.safeParse({ access_token: 'a', refresh_token: 'r', expires_at });
    expect(at('2026-01-02T03:04:05Z').success).toBe(true);
    expect(at('2026-01-02T03:04Z').success).toBe(false);
  });
});
