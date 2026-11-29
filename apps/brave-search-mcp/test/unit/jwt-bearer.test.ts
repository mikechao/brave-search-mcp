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

  it('fails startup when the JWKS endpoint is unreachable or malformed', async () => {
    globalThis.fetch = vi.fn().mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:4010'));

    await expect(createJwtTokenVerifier({
      jwksUri: 'http://127.0.0.1:4010/.well-known/jwks.json',
      audience: JWT_FIXTURE_AUDIENCE,
    })).rejects.toThrow('JWT auth startup error: could not fetch JWKS from http://127.0.0.1:4010/.well-known/jwks.json: connect ECONNREFUSED 127.0.0.1:4010');

    globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ nope: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    await expect(createJwtTokenVerifier({
      jwksUri: 'http://127.0.0.1:4010/.well-known/jwks.json',
      audience: JWT_FIXTURE_AUDIENCE,
    })).rejects.toThrow('JWT auth startup error: JWKS from http://127.0.0.1:4010/.well-known/jwks.json must be an object with a keys array');
  });
});
