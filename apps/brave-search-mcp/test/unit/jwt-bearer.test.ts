import type { JWK } from 'jose';
import { OAuthErrorCode } from '@modelcontextprotocol/server';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createJwksTokenVerifier,
  DEFAULT_CLOCK_SKEW_SECONDS,
  loadJsonWebKeySet,
} from '../../src/auth/jwt-bearer.js';
import { JWT_FIXTURE_AUDIENCE, jwtFixtureJwks } from '../helpers/jwt-fixtures.js';
import {
  createOAuthAccessToken,
  OAUTH_FIXTURE_ISSUER,
  OAUTH_FIXTURE_JWKS_URI,
  OAUTH_FIXTURE_SUBJECT,
} from '../helpers/oauth-fixtures.js';

async function createFixtureVerifier(jwksUri = OAUTH_FIXTURE_JWKS_URI) {
  const url = new URL(jwksUri);
  const keys = await loadJsonWebKeySet(url, AbortSignal.timeout(5_000));
  return createJwksTokenVerifier(url, keys, OAUTH_FIXTURE_ISSUER, JWT_FIXTURE_AUDIENCE);
}

describe('jwt bearer auth helper', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify(jwtFixtureJwks), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('loads the JWKS at startup and returns the verified subject and scopes', async () => {
    const verifier = await createFixtureVerifier();
    const token = await createOAuthAccessToken({ scope: 'search:read tools:list' });

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
      scopes: ['search:read', 'tools:list'],
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(1, new URL(OAUTH_FIXTURE_JWKS_URI), {
      redirect: 'manual',
      signal: expect.any(AbortSignal),
    });
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });

  it('refreshes JWKS when a token references a new kid', async () => {
    const nextKeyPair = await generateKeyPair('RS256');
    const nextPublicJwk = (await exportJWK(nextKeyPair.publicKey)) as JWK;
    const rotatedJwks = {
      keys: [
        {
          ...nextPublicJwk,
          alg: 'RS256',
          kid: 'rotated-rs256-key',
          use: 'sig',
        },
      ],
    };
    let jwksRequestCount = 0;

    globalThis.fetch = vi.fn().mockImplementation(async () => {
      jwksRequestCount += 1;
      return new Response(JSON.stringify(jwksRequestCount === 1 ? jwtFixtureJwks : rotatedJwks), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const verifier = await createFixtureVerifier();
    await expect(verifier.verifyAccessToken(await createOAuthAccessToken())).resolves.toMatchObject(
      { clientId: OAUTH_FIXTURE_SUBJECT },
    );
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001);
    const rotatedToken = await new SignJWT({ sub: OAUTH_FIXTURE_SUBJECT })
      .setProtectedHeader({ alg: 'RS256', kid: 'rotated-rs256-key', typ: 'at+jwt' })
      .setIssuer(OAUTH_FIXTURE_ISSUER)
      .setIssuedAt()
      .setExpirationTime('5m')
      .setAudience(JWT_FIXTURE_AUDIENCE)
      .sign(nextKeyPair.privateKey);

    await expect(verifier.verifyAccessToken(rotatedToken)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
    });
    expect(jwksRequestCount).toBe(2);
  });

  it('rejects malformed tokens and tokens for a different audience', async () => {
    const verifier = await createFixtureVerifier();
    const wrongAudienceToken = await createOAuthAccessToken({ audience: 'different-audience' });

    await expect(verifier.verifyAccessToken('not-a-jwt')).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
    await expect(verifier.verifyAccessToken(wrongAudienceToken)).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
  });

  it('rejects tokens without a subject claim', async () => {
    const verifier = await createFixtureVerifier();
    const token = await createOAuthAccessToken({ subject: null });

    await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
  });

  it('allows the default 30-second clock skew but rejects older expirations', async () => {
    const nowInSeconds = Math.floor(Date.now() / 1000);
    const verifier = await createFixtureVerifier();
    const tokenInsideDefaultSkew = await createOAuthAccessToken({
      expiresAt: nowInSeconds - (DEFAULT_CLOCK_SKEW_SECONDS - 1),
    });
    const tokenOutsideDefaultSkew = await createOAuthAccessToken({
      expiresAt: nowInSeconds - (DEFAULT_CLOCK_SKEW_SECONDS + 1),
    });

    await expect(verifier.verifyAccessToken(tokenInsideDefaultSkew)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
    });
    await expect(verifier.verifyAccessToken(tokenOutsideDefaultSkew)).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
  });

  it('normalizes array-valued scope claims into identity scopes', async () => {
    const verifier = await createFixtureVerifier();
    const token = await createOAuthAccessToken({ scope: ['search:read', 'tools:list'] });

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
      scopes: ['search:read', 'tools:list'],
    });
  });

  const jwksUriWithCredential = `${OAUTH_FIXTURE_JWKS_URI}?key=fixture-secret`;
  it.each([
    [
      'network failure',
      async () => {
        throw new Error(`Could not reach ${jwksUriWithCredential}`);
      },
      `could not fetch JWKS from ${OAUTH_FIXTURE_JWKS_URI}`,
    ],
    [
      'HTTP failure',
      async () => new Response(null, { status: 404 }),
      `JWKS endpoint ${OAUTH_FIXTURE_JWKS_URI} returned HTTP 404`,
    ],
    [
      'invalid JSON',
      async () => new Response(jwksUriWithCredential),
      `could not parse JWKS from ${OAUTH_FIXTURE_JWKS_URI}`,
    ],
    [
      'invalid key set',
      async () => Response.json({ nope: true }),
      `JWKS from ${OAUTH_FIXTURE_JWKS_URI} must be an object with a keys array of objects`,
    ],
    [
      'malformed key entry',
      async () => Response.json({ keys: [null] }),
      `JWKS from ${OAUTH_FIXTURE_JWKS_URI} must be an object with a keys array of objects`,
    ],
    [
      'missing signing key material',
      async () => Response.json({ keys: [{ ...jwtFixtureJwks.keys[0], n: undefined }] }),
      `JWKS from ${OAUTH_FIXTURE_JWKS_URI} must contain importable public signing keys`,
    ],
  ] as const)(
    'omits credentials from JWKS startup diagnostics for %s',
    async (_reason, fixtureFetch, expectedMessage) => {
      globalThis.fetch = vi.fn(fixtureFetch);

      await expect(createFixtureVerifier(jwksUriWithCredential)).rejects.toHaveProperty(
        'message',
        expectedMessage,
      );
      expect(globalThis.fetch).toHaveBeenCalledExactlyOnceWith(new URL(jwksUriWithCredential), {
        redirect: 'manual',
        signal: expect.any(AbortSignal),
      });
    },
  );

  it('accepts signing keys without an alg alongside encryption keys', async () => {
    globalThis.fetch = vi.fn(async () =>
      Response.json({
        keys: [
          { ...jwtFixtureJwks.keys[0], alg: undefined },
          { ...jwtFixtureJwks.keys[0], alg: 'RSA-OAEP', use: 'enc', kid: 'encryption-key' },
        ],
      }),
    );
    const verifier = await createFixtureVerifier();

    await expect(verifier.verifyAccessToken(await createOAuthAccessToken())).resolves.toMatchObject(
      { clientId: OAUTH_FIXTURE_SUBJECT },
    );
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });
});
