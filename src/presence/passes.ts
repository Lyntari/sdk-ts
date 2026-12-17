/**
 * The phone's half of anonymous passes.
 *
 * The phone makes a random token, scrambles it and has it signed while signed
 * in. It then unscrambles the signature into a pass. The server never sees the
 * token and the pass together with the account, so it can tell that a pass is
 * genuine but not whose it is.
 *
 * Method: RFC 9497, ristretto255-SHA512, the partially oblivious mode. The
 * input is the 16-byte token. The public part is the 15-minute period, so a
 * pass is worthless at any other time.
 */

import { ristretto255_oprf } from '@noble/curves/ed25519.js';
import type { PresencePassesRequest, PresencePassesResponse } from '../schemas/index.js';

export const PERIOD_MS = 15 * 60 * 1000;

/** A signed token, ready to use for one period. */
export interface Pass {
  readonly period: number;
  readonly token: string;
  readonly keyId: number;
  readonly pass: string;
}

const suiteFor = (period: number): ReturnType<typeof ristretto255_oprf.poprf> =>
  ristretto255_oprf.poprf(new TextEncoder().encode(`lyntari-presence-v1:${period}`));

export function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array {
  return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

const randomBytes = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));
const toUuid = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

/** A one-use source of the same random bytes. */
const seeded = (seed: Uint8Array) => (length = 32): Uint8Array => {
  if (length > seed.length) throw new Error('[@lyntari/sdk] presence: not enough random bytes');
  return seed.slice(0, length);
};

/** Lets the app draw and respond between pieces of work. */
const breathe = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Get passes for `periods`.
 *
 * @param publicKeys keys built into the app. A server that signs with any
 *   other key is refused, so nobody can be given a key of their own.
 * @returns a pass for each period the account had an allowance for.
 */
export async function fetchPasses(
  periods: readonly number[],
  publicKeys: readonly string[],
  ask: (input: PresencePassesRequest) => Promise<PresencePassesResponse>,
): Promise<Pass[]> {
  const firstKey = publicKeys[0];
  if (!firstKey) throw new Error('[@lyntari/sdk] presence needs at least one public key');

  const asked = new Map<number, { token: Uint8Array; seed: Uint8Array; blinded: string }>();
  for (const period of periods) {
    const token = randomBytes(16);
    // The scrambling doesn't depend on the key, so keeping its random bytes lets
    // the answer be checked against whichever built-in key the server used.
    const seed = randomBytes(64);
    const { blinded } = suiteFor(period).blind(token, fromBase64Url(firstKey), seeded(seed));
    asked.set(period, { token, seed, blinded: toBase64Url(blinded) });
    await breathe();
  }

  const answer = await ask({
    passes: [...asked].map(([period, { blinded }]) => ({ period, blinded })),
  });
  if (!publicKeys.includes(answer.public_key)) {
    throw new Error('[@lyntari/sdk] presence passes were signed with a key this app does not know');
  }
  const publicKey = fromBase64Url(answer.public_key);

  const passes: Pass[] = [];
  for (const { period, evaluated, proof } of answer.passes) {
    const mine = asked.get(period);
    if (!mine) continue;
    const suite = suiteFor(period);
    const { blind, blinded, tweakedKey } = suite.blind(mine.token, publicKey, seeded(mine.seed));
    // Throws when the proof is wrong.
    const pass = suite.finalize(mine.token, blind, fromBase64Url(evaluated), blinded, fromBase64Url(proof), tweakedKey);
    passes.push({ period, token: toUuid(mine.token), keyId: answer.key_id, pass: toBase64Url(pass) });
    await breathe();
  }
  return passes;
}
