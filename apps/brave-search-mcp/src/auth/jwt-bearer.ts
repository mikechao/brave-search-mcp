import type { OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { JSONWebKeySet, JWTVerifyOptions } from 'jose';
import type { AuthConfig } from '../config-loader.js';
import { createRemoteJWKSet, errors, jwksCache, jwtVerify } from 'jose';
import { findAudience, invalidBearerToken, normalizeScopes } from './bearer-token.js';
import { withAuthProviderDeadline } from './provider-deadline.js';
import { parseAuthProviderUrl } from './provider-url.js';

export const DEFAULT_CLOCK_SKEW_SECONDS = 30;

type JwtAuthConfig = NonNullable<AuthConfig['jwt']>;

export async function createJwtTokenVerifier(jwtConfig: JwtAuthConfig): Promise<OAuthTokenVerifier> {
  const audience = jwtConfig.audience?.trim();
  if (!audience)
    throw new Error('JWT auth startup error: BRAVE_MCP_AUTH_AUDIENCE is required');

  const jwksUrl = parseAuthProviderUrl(jwtConfig.jwksUri, 'JWT auth startup error: BRAVE_MCP_JWKS_URI', true);
  const keys = await withAuthProviderDeadline(signal => loadJsonWebKeySet(jwksUrl, signal, 'JWT auth startup error: '));
  return createJwksTokenVerifier(jwksUrl, keys, jwtConfig.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS, {
    audience,
  });
}

export function createJwksTokenVerifier(
  jwksUrl: URL,
  keys: JSONWebKeySet,
  clockTolerance: number,
  claims: Pick<JWTVerifyOptions, 'audience' | 'issuer'>,
  expectedResource?: URL,
): OAuthTokenVerifier {
  if (!Number.isSafeInteger(clockTolerance) || clockTolerance < 0)
    throw new RangeError('JWT auth startup error: clock tolerance must be a non-negative safe integer');

  const remoteJwkSet = createRemoteJWKSet(jwksUrl, { [jwksCache]: { jwks: keys, uat: Date.now() } });
  const verifyOptions: JWTVerifyOptions = { ...claims, clockTolerance, requiredClaims: ['sub', 'exp'] };

  return {
    async verifyAccessToken(token) {
      const segments = token.split('.');
      if (segments.length !== 3 || segments.some(segment => !segment || segment.length % 4 === 1 || /[^\w-]/.test(segment)))
        throw invalidBearerToken();

      const { payload } = await jwtVerify(token, remoteJwkSet, verifyOptions).catch((error: unknown) => {
        if (
          error instanceof errors.JWTExpired
          || error instanceof errors.JWTClaimValidationFailed
          || error instanceof errors.JWTInvalid
          || error instanceof errors.JWSInvalid
          || error instanceof errors.JWSSignatureVerificationFailed
          || error instanceof errors.JOSEAlgNotAllowed
          || error instanceof errors.JOSENotSupported
          || error instanceof errors.JWKSNoMatchingKey
          || error instanceof errors.JWKSMultipleMatchingKeys
        ) {
          throw invalidBearerToken();
        }
        throw error;
      });
      if (typeof payload.sub !== 'string' || !payload.sub || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp))
        throw invalidBearerToken();

      // jose checks expiry against a whole epoch second.
      const expiresAt = Math.ceil(payload.exp + clockTolerance);
      if (expiresAt <= Date.now() / 1000)
        throw invalidBearerToken();
      const resourceAudience = expectedResource && claims.audience && findAudience(payload.aud, claims.audience);

      return {
        token,
        clientId: payload.sub,
        scopes: normalizeScopes(payload.scope),
        expiresAt,
        ...(resourceAudience ? { resource: new URL(resourceAudience) } : {}),
      };
    },
  };
}

export async function loadJsonWebKeySet(jwksUri: URL, signal: AbortSignal, errorPrefix = ''): Promise<JSONWebKeySet> {
  let response: Response;
  try {
    response = await fetch(jwksUri, { redirect: 'error', signal });
  }
  catch (error) {
    throw new Error(`${errorPrefix}could not fetch JWKS from ${jwksUri}: ${formatError(error)}`);
  }

  if (!response.ok)
    throw new Error(`${errorPrefix}JWKS endpoint ${jwksUri} returned HTTP ${response.status}`);

  let parsed: unknown;
  try {
    parsed = await response.json();
  }
  catch (error) {
    throw new Error(`${errorPrefix}could not parse JWKS from ${jwksUri}: ${formatError(error)}`);
  }

  if (!isJsonWebKeySet(parsed))
    throw new Error(`${errorPrefix}JWKS from ${jwksUri} must be an object with a keys array`);

  return parsed;
}

function isJsonWebKeySet(value: unknown): value is JSONWebKeySet {
  return typeof value === 'object'
    && value !== null
    && 'keys' in value
    && Array.isArray((value as { keys?: unknown }).keys);
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
