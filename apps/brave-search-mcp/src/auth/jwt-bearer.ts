import type { OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { JSONWebKeySet, JWK, JWTVerifyOptions } from 'jose';
import type { AuthConfig } from '../config-loader.js';
import { createLocalJWKSet, createRemoteJWKSet, customFetch, errors, jwksCache, jwtVerify } from 'jose';
import { findAudience, invalidBearerToken, normalizeScopes } from './bearer-token.js';
import { withAuthProviderDeadline } from './provider-deadline.js';
import { parseAuthProviderUrl } from './provider-url.js';

export const DEFAULT_CLOCK_SKEW_SECONDS = 30;
const MIN_RSA_MODULUS_BITS = 2048;
const SIGNING_ALGORITHMS = new Set([
  'RS256',
  'RS384',
  'RS512',
  'PS256',
  'PS384',
  'PS512',
  'ES256',
  'ES384',
  'ES512',
  'Ed25519',
  'EdDSA',
  'ML-DSA-44',
  'ML-DSA-65',
  'ML-DSA-87',
]);
const ECDSA_ALGORITHMS = new Map([['P-256', 'ES256'], ['P-384', 'ES384'], ['P-521', 'ES512']]);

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
  claims: Pick<JWTVerifyOptions, 'audience' | 'issuer' | 'typ'>,
  expectedResource?: URL,
): OAuthTokenVerifier {
  if (!Number.isSafeInteger(clockTolerance) || clockTolerance < 0)
    throw new RangeError('JWT auth startup error: clock tolerance must be a non-negative safe integer');

  const remoteJwkSet = createRemoteJWKSet(jwksUrl, {
    [jwksCache]: { jwks: keys, uat: Date.now() },
    [customFetch]: async (_url, { signal, headers }) => {
      const jwks = await withAuthProviderDeadline(deadline => loadJsonWebKeySet(
        jwksUrl,
        AbortSignal.any([signal, deadline]),
        '',
        headers,
      ));
      return Response.json(jwks);
    },
  });
  const verifyOptions: JWTVerifyOptions = { ...claims, algorithms: [...SIGNING_ALGORITHMS], clockTolerance, requiredClaims: ['sub', 'exp'] };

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
      if ('cnf' in payload || typeof payload.sub !== 'string' || !payload.sub || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp))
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

export async function loadJsonWebKeySet(jwksUri: URL, signal: AbortSignal, errorPrefix = '', headers?: HeadersInit): Promise<JSONWebKeySet> {
  const endpoint = `${jwksUri.origin}${jwksUri.pathname}`;
  let response: Response;
  try {
    response = await fetch(jwksUri, { redirect: 'error', signal, ...(headers ? { headers } : {}) });
  }
  catch {
    throw new Error(`${errorPrefix}could not fetch JWKS from ${endpoint}`);
  }

  if (response.status !== 200)
    throw new Error(`${errorPrefix}JWKS endpoint ${endpoint} returned HTTP ${response.status}`);

  let parsed: unknown;
  try {
    parsed = await response.json();
  }
  catch {
    throw new Error(`${errorPrefix}could not parse JWKS from ${endpoint}`);
  }

  const jwks = parsed as JSONWebKeySet;
  try {
    createLocalJWKSet(jwks);
  }
  catch {
    throw new Error(`${errorPrefix}JWKS from ${endpoint} must be an object with a keys array of objects`);
  }

  const importedKeys = await Promise.all(jwks.keys.map(loadPublicSigningKey)).catch(() => {
    throw new Error(`${errorPrefix}JWKS from ${endpoint} must contain importable public signing keys`);
  });
  const signingKeys = jwks.keys.filter((_, index) => importedKeys[index] !== undefined);
  if (!signingKeys.length)
    throw new Error(`${errorPrefix}JWKS from ${endpoint} must contain importable public signing keys`);
  for (const key of importedKeys) {
    if (key && 'modulusLength' in key.algorithm && (key.algorithm as RsaKeyAlgorithm).modulusLength < MIN_RSA_MODULUS_BITS)
      throw new Error(`${errorPrefix}JWKS from ${endpoint} contains an RSA signing key shorter than ${MIN_RSA_MODULUS_BITS} bits`);
  }
  return { keys: signingKeys };
}

async function loadPublicSigningKey(jwk: JWK): Promise<CryptoKey | undefined> {
  const alg = getSigningAlgorithm(jwk);
  if (!alg)
    return undefined;

  // Let jose apply the same key matching and import rules as it does for requests.
  try {
    return await createLocalJWKSet({ keys: [jwk] })({ alg });
  }
  catch (error) {
    if (error instanceof DOMException && error.name === 'NotSupportedError')
      return undefined;
    throw error;
  }
}

function getSigningAlgorithm(jwk: JWK): string | undefined {
  const { alg, crv, key_ops: operations, kty, use } = jwk;
  if (alg !== undefined && (typeof alg !== 'string' || !alg || /\s/.test(alg)))
    throw new TypeError('Invalid JWK alg');

  // Only consider keys jose can select for signature verification.
  if ((typeof use === 'string' && use !== 'sig') || (Array.isArray(operations) && !operations.includes('verify')))
    return undefined;
  if (kty === 'OKP' && crv === 'Ed448')
    return undefined;
  if (alg !== undefined)
    return SIGNING_ALGORITHMS.has(alg) ? alg : undefined;

  // An unlabelled key can serve multiple algorithms. Import it for its key type and curve.
  if (kty === 'RSA')
    return 'RS256';
  if (kty === 'EC' && crv)
    return ECDSA_ALGORITHMS.get(crv);
  if (kty === 'OKP' && crv === 'Ed25519')
    return 'Ed25519';
  return undefined;
}
