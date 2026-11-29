import type { JWK } from 'jose';
import { OAuthErrorCode } from '@modelcontextprotocol/server';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createJwksTokenVerifier, createJwtTokenVerifier, DEFAULT_CLOCK_SKEW_SECONDS } from '../../src/auth/jwt-bearer.js';
import { createJwtFixtureToken, JWT_FIXTURE_AUDIENCE, JWT_FIXTURE_JWKS_URI, JWT_FIXTURE_SUBJECT, jwtFixtureJwks } from '../helpers/jwt-fixtures.js';

describe('jwt bearer auth helper', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify(jwtFixtureJwks), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it.each([Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])('rejects invalid clock skew %s when constructing a verifier', (skew) => {
    expect(() => createJwksTokenVerifier(new URL(JWT_FIXTURE_JWKS_URI), jwtFixtureJwks, skew, {})).toThrow('clock tolerance must be a non-negative safe integer');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('rejects a remote HTTP JWKS endpoint before fetching it', async () => {
    await expect(createJwtTokenVerifier({
      jwksUri: 'http://keys.example.test/jwks',
      audience: JWT_FIXTURE_AUDIENCE,
    })).rejects.toThrow('BRAVE_MCP_JWKS_URI must be an HTTPS URL');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('loads the JWKS at startup and returns the verified subject and scopes', async () => {
    const verifier = await createJwtTokenVerifier({
      jwksUri: 'http://127.0.0.1:4010/.well-known/jwks.json',
      audience: JWT_FIXTURE_AUDIENCE,
    });
    const token = await createJwtFixtureToken({ scope: 'search:read tools:list' });

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: JWT_FIXTURE_SUBJECT,
      scopes: ['search:read', 'tools:list'],
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(1, new URL(JWT_FIXTURE_JWKS_URI), { redirect: 'error', signal: expect.any(AbortSignal) });
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });

  it('refreshes JWKS when a token references a new kid', async () => {
    const nextKeyPair = await generateKeyPair('RS256');
    const nextPublicJwk = await exportJWK(nextKeyPair.publicKey) as JWK;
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

    const verifier = await createJwtTokenVerifier({
      jwksUri: 'http://127.0.0.1:4010/.well-known/jwks.json',
      audience: JWT_FIXTURE_AUDIENCE,
    });
    await expect(verifier.verifyAccessToken(await createJwtFixtureToken())).resolves.toMatchObject({ clientId: JWT_FIXTURE_SUBJECT });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001);
    const rotatedToken = await new SignJWT({ sub: JWT_FIXTURE_SUBJECT })
      .setProtectedHeader({ alg: 'RS256', kid: 'rotated-rs256-key' })
      .setIssuedAt()
      .setExpirationTime('5m')
      .setAudience(JWT_FIXTURE_AUDIENCE)
      .sign(nextKeyPair.privateKey);

    await expect(verifier.verifyAccessToken(rotatedToken)).resolves.toMatchObject({
      clientId: JWT_FIXTURE_SUBJECT,
    });
    expect(jwksRequestCount).toBe(2);
  });

  it('rejects malformed tokens and tokens for a different audience', async () => {
    const verifier = await createJwtTokenVerifier({
      jwksUri: 'http://127.0.0.1:4010/.well-known/jwks.json',
      audience: JWT_FIXTURE_AUDIENCE,
    });
    const wrongAudienceToken = await createJwtFixtureToken({ audience: 'different-audience' });

    await expect(verifier.verifyAccessToken('not-a-jwt')).rejects.toMatchObject({ code: OAuthErrorCode.InvalidToken });
    await expect(verifier.verifyAccessToken(wrongAudienceToken)).rejects.toMatchObject({ code: OAuthErrorCode.InvalidToken });
  });

  it('rejects tokens without a subject claim', async () => {
    const verifier = await createJwtTokenVerifier({
      jwksUri: 'http://127.0.0.1:4010/.well-known/jwks.json',
      audience: JWT_FIXTURE_AUDIENCE,
    });
    const token = await createJwtFixtureToken({ subject: null });

    await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({ code: OAuthErrorCode.InvalidToken });
  });

  it('allows the default 30-second clock skew but rejects older expirations', async () => {
    const nowInSeconds = Math.floor(Date.now() / 1000);
    const verifier = await createJwtTokenVerifier({
      jwksUri: 'http://127.0.0.1:4010/.well-known/jwks.json',
      audience: JWT_FIXTURE_AUDIENCE,
    });
    const tokenInsideDefaultSkew = await createJwtFixtureToken({
      issuedAt: nowInSeconds - 120,
      expiresAt: nowInSeconds - (DEFAULT_CLOCK_SKEW_SECONDS - 1),
    });
    const tokenOutsideDefaultSkew = await createJwtFixtureToken({
      issuedAt: nowInSeconds - 120,
      expiresAt: nowInSeconds - (DEFAULT_CLOCK_SKEW_SECONDS + 1),
    });

    await expect(verifier.verifyAccessToken(tokenInsideDefaultSkew)).resolves.toMatchObject({
      clientId: JWT_FIXTURE_SUBJECT,
    });
    await expect(verifier.verifyAccessToken(tokenOutsideDefaultSkew)).rejects.toMatchObject({ code: OAuthErrorCode.InvalidToken });
  });

  it('honors an explicit clock skew override', async () => {
    const nowInSeconds = Math.floor(Date.now() / 1000);
    const verifier = await createJwtTokenVerifier({
      jwksUri: 'http://127.0.0.1:4010/.well-known/jwks.json',
      audience: JWT_FIXTURE_AUDIENCE,
      clockSkewSeconds: 5,
    });
    const token = await createJwtFixtureToken({
      issuedAt: nowInSeconds - 120,
      expiresAt: nowInSeconds - 10,
    });

    await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({ code: OAuthErrorCode.InvalidToken });
  });

  it('normalizes array-valued scope claims into identity scopes', async () => {
    const verifier = await createJwtTokenVerifier({
      jwksUri: 'http://127.0.0.1:4010/.well-known/jwks.json',
      audience: JWT_FIXTURE_AUDIENCE,
    });
    const token = await createJwtFixtureToken({ scope: ['search:read', 'tools:list'] });

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: JWT_FIXTURE_SUBJECT,
      scopes: ['search:read', 'tools:list'],
    });
  });

  const jwksUriWithCredential = `${JWT_FIXTURE_JWKS_URI}?key=fixture-secret`;
  it.each([
    ['network failure', async () => { throw new Error(`Could not reach ${jwksUriWithCredential}`); }, `could not fetch JWKS from ${JWT_FIXTURE_JWKS_URI}`],
    ['HTTP failure', async () => new Response(null, { status: 404 }), `JWKS endpoint ${JWT_FIXTURE_JWKS_URI} returned HTTP 404`],
    ['invalid JSON', async () => new Response(jwksUriWithCredential), `could not parse JWKS from ${JWT_FIXTURE_JWKS_URI}`],
    ['invalid key set', async () => Response.json({ nope: true }), `JWKS from ${JWT_FIXTURE_JWKS_URI} must be an object with a keys array of objects`],
    ['malformed key entry', async () => Response.json({ keys: [null] }), `JWKS from ${JWT_FIXTURE_JWKS_URI} must be an object with a keys array of objects`],
    ['missing signing key material', async () => Response.json({ keys: [{ ...jwtFixtureJwks.keys[0], n: undefined }] }), `JWKS from ${JWT_FIXTURE_JWKS_URI} must contain importable public signing keys`],
  ] as const)('omits credentials from JWKS startup diagnostics for %s', async (_reason, fixtureFetch, expectedMessage) => {
    globalThis.fetch = vi.fn(fixtureFetch);

    await expect(createJwtTokenVerifier({ jwksUri: jwksUriWithCredential, audience: JWT_FIXTURE_AUDIENCE }))
      .rejects
      .toHaveProperty('message', `JWT auth startup error: ${expectedMessage}`);
    expect(globalThis.fetch).toHaveBeenCalledExactlyOnceWith(new URL(jwksUriWithCredential), { redirect: 'error', signal: expect.any(AbortSignal) });
  });

  it('accepts signing keys without an alg alongside encryption keys', async () => {
    globalThis.fetch = vi.fn(async () => Response.json({ keys: [
      { ...jwtFixtureJwks.keys[0], alg: undefined },
      { ...jwtFixtureJwks.keys[0], alg: 'RSA-OAEP', use: 'enc', kid: 'encryption-key' },
    ] }));
    const verifier = await createJwtTokenVerifier({ jwksUri: JWT_FIXTURE_JWKS_URI, audience: JWT_FIXTURE_AUDIENCE });

    await expect(verifier.verifyAccessToken(await createJwtFixtureToken())).resolves.toMatchObject({ clientId: JWT_FIXTURE_SUBJECT });
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });
});
