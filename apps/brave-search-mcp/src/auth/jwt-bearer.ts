import type { OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { JSONWebKeySet, JWK, JWTVerifyOptions } from 'jose';
import { Buffer } from 'node:buffer';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  customFetch,
  errors,
  jwksCache,
  jwtVerify,
} from 'jose';
import { findAudience, InvalidBearerTokenError, normalizeScopes } from './bearer-token.js';
import { withAuthProviderDeadline } from './provider-deadline.js';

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
const ECDSA_CURVES = new Map([
  ['P-256', { alg: 'ES256', coordinateBytes: 32 }],
  ['P-384', { alg: 'ES384', coordinateBytes: 48 }],
  ['P-521', { alg: 'ES512', coordinateBytes: 66 }],
]);
const ML_DSA_PUBLIC_KEY_BYTES = new Map([
  ['ML-DSA-44', 1312],
  ['ML-DSA-65', 1952],
  ['ML-DSA-87', 2592],
]);
const PRIVATE_KEY_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k', 'priv'];

export function createJwksTokenVerifier(
  jwksUrl: URL,
  keys: JSONWebKeySet,
  issuer: string,
  audience: string | string[],
  expectedResource?: URL,
  requireAccessTokenType = true,
) {
  const remoteJwkSet = createRemoteJWKSet(jwksUrl, {
    [jwksCache]: { jwks: keys, uat: Date.now() },
    [customFetch]: async (_url, { signal, headers }) => {
      const jwks = await withAuthProviderDeadline(deadline =>
        loadJsonWebKeySet(jwksUrl, AbortSignal.any([signal, deadline]), headers),
      );
      return Response.json(jwks);
    },
  });
  const verifyOptions: JWTVerifyOptions = {
    issuer,
    audience,
    typ: requireAccessTokenType ? 'at+jwt' : undefined,
    algorithms: [...SIGNING_ALGORITHMS],
    clockTolerance: DEFAULT_CLOCK_SKEW_SECONDS,
    requiredClaims: ['sub', 'exp'],
  };

  return {
    async verifyAccessToken(token) {
      const segments = token.split('.');
      if (
        segments.length !== 3 ||
        segments.some(segment => !segment || segment.length % 4 === 1 || /[^\w-]/.test(segment))
      )
        throw new InvalidBearerTokenError('jwt_rejected');

      const { payload, protectedHeader } = await jwtVerify(
        token,
        remoteJwkSet,
        verifyOptions,
      ).catch((error: unknown) => {
        if (error instanceof errors.JWTClaimValidationFailed) {
          if (error.claim === 'iss') throw new InvalidBearerTokenError('jwt_issuer_mismatch');
          if (error.claim === 'aud') throw new InvalidBearerTokenError('jwt_audience_mismatch');
        }
        if (
          error instanceof errors.JWTExpired ||
          error instanceof errors.JWTClaimValidationFailed ||
          error instanceof errors.JWTInvalid ||
          error instanceof errors.JWSInvalid ||
          error instanceof errors.JWSSignatureVerificationFailed ||
          error instanceof errors.JOSEAlgNotAllowed ||
          error instanceof errors.JOSENotSupported ||
          error instanceof errors.JWKSNoMatchingKey ||
          error instanceof errors.JWKSMultipleMatchingKeys
        ) {
          throw new InvalidBearerTokenError('jwt_rejected');
        }
        throw error;
      });
      if ('typ' in protectedHeader && typeof protectedHeader.typ !== 'string')
        throw new InvalidBearerTokenError('jwt_rejected');
      if (
        'cnf' in payload ||
        typeof payload.sub !== 'string' ||
        !payload.sub ||
        typeof payload.exp !== 'number' ||
        !Number.isFinite(payload.exp)
      )
        throw new InvalidBearerTokenError('jwt_rejected');

      // jose checks expiry against a whole epoch second.
      const expiresAt = Math.ceil(payload.exp + DEFAULT_CLOCK_SKEW_SECONDS);
      if (expiresAt <= Date.now() / 1000) throw new InvalidBearerTokenError('jwt_rejected');
      const resourceAudience = expectedResource && findAudience(payload.aud, audience);

      return {
        token,
        clientId: payload.sub,
        scopes: normalizeScopes(payload.scope),
        expiresAt,
        ...(resourceAudience ? { resource: new URL(resourceAudience) } : {}),
      };
    },
  } satisfies OAuthTokenVerifier;
}

export async function loadJsonWebKeySet(
  jwksUri: URL,
  signal: AbortSignal,
  headers?: HeadersInit,
): Promise<JSONWebKeySet> {
  const endpoint = `${jwksUri.origin}${jwksUri.pathname}`;
  let response: Response;
  try {
    response = await fetch(jwksUri, {
      redirect: 'manual',
      signal,
      ...(headers ? { headers } : {}),
    });
  } catch {
    throw new Error(`could not fetch JWKS from ${endpoint}`);
  }

  if (response.status !== 200)
    throw new Error(`JWKS endpoint ${endpoint} returned HTTP ${response.status}`);

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Error(`could not parse JWKS from ${endpoint}`);
  }

  const jwks = parsed as JSONWebKeySet;
  try {
    createLocalJWKSet(jwks);
  } catch {
    throw new Error(`JWKS from ${endpoint} must be an object with a keys array of objects`);
  }

  const importedKeys = await Promise.all(jwks.keys.map(loadPublicSigningKey)).catch(() => {
    throw new Error(`JWKS from ${endpoint} must contain importable public signing keys`);
  });
  const signingKeys = jwks.keys.filter((_, index) => importedKeys[index] !== undefined);
  if (!signingKeys.length)
    throw new Error(`JWKS from ${endpoint} must contain importable public signing keys`);
  for (const key of importedKeys) {
    if (
      key &&
      'modulusLength' in key.algorithm &&
      (key.algorithm as RsaKeyAlgorithm).modulusLength < MIN_RSA_MODULUS_BITS
    )
      throw new Error(
        `JWKS from ${endpoint} contains an RSA signing key shorter than ${MIN_RSA_MODULUS_BITS} bits`,
      );
  }
  return { keys: signingKeys };
}

async function loadPublicSigningKey(jwk: JWK): Promise<CryptoKey | undefined> {
  const alg = getSigningAlgorithm(jwk);
  if (!alg) return undefined;

  validatePublicKeyMaterial(jwk, alg);

  // Let jose apply the same key matching and import rules as it does for requests.
  try {
    return await createLocalJWKSet({ keys: [jwk] })({ alg });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotSupportedError') return undefined;
    throw error;
  }
}

function validatePublicKeyMaterial(jwk: JWK, alg: string): void {
  if (PRIVATE_KEY_MEMBERS.some(member => Object.hasOwn(jwk, member)))
    throw new TypeError('JWK contains private key material');

  switch (jwk.kty) {
    case 'RSA':
      if (decodeJwkField(jwk.n)[0] === 0 || decodeJwkField(jwk.e)[0] === 0)
        throw new TypeError('Invalid RSA public key integer');
      break;
    case 'EC': {
      const coordinateBytes = ECDSA_CURVES.get(jwk.crv ?? '')?.coordinateBytes;
      if (
        decodeJwkField(jwk.x).length !== coordinateBytes ||
        decodeJwkField(jwk.y).length !== coordinateBytes
      )
        throw new TypeError('Invalid EC public key coordinates');
      break;
    }
    case 'OKP':
      if (decodeJwkField(jwk.x).length !== 32)
        throw new TypeError('Invalid Ed25519 public key length');
      break;
    case 'AKP':
      if (decodeJwkField(jwk.pub).length !== ML_DSA_PUBLIC_KEY_BYTES.get(alg))
        throw new TypeError('Invalid ML-DSA public key length');
      break;
    default:
      throw new TypeError('Invalid signing key type');
  }
}

function decodeJwkField(value: unknown): Buffer {
  if (typeof value !== 'string' || !value) throw new TypeError('Missing JWK public key material');
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value)
    throw new TypeError('Invalid base64url JWK public key material');
  return bytes;
}

function getSigningAlgorithm(jwk: JWK): string | undefined {
  const { alg, crv, key_ops: operations, kty, use } = jwk;
  if (alg !== undefined && (typeof alg !== 'string' || !alg || /[^\x21-\x7E]/.test(alg)))
    throw new TypeError('Invalid JWK alg');

  // Only consider keys jose can select for signature verification.
  if (
    (typeof use === 'string' && use !== 'sig') ||
    (Array.isArray(operations) && !operations.includes('verify'))
  )
    return undefined;
  if (kty === 'OKP' && crv === 'Ed448') return undefined;
  if (alg !== undefined) return SIGNING_ALGORITHMS.has(alg) ? alg : undefined;

  // An unlabelled key can serve multiple algorithms. Import it for its key type and curve.
  if (kty === 'RSA') return 'RS256';
  if (kty === 'EC' && crv) return ECDSA_CURVES.get(crv)?.alg;
  if (kty === 'OKP' && crv === 'Ed25519') return 'Ed25519';
  return undefined;
}
