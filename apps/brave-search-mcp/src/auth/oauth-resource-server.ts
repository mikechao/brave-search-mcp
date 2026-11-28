import type { OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { JSONWebKeySet } from 'jose';
import type { AuthConfig } from '../config-loader.js';
import { Buffer } from 'node:buffer';
import { invalidBearerToken, NON_EXPIRING_AUTH_DEADLINE, normalizeScopes } from './bearer-token.js';
import { createJwksTokenVerifier, DEFAULT_CLOCK_SKEW_SECONDS } from './jwt-bearer.js';

type OAuthAuthConfig = NonNullable<AuthConfig['oauth']>;
type OAuthVerifyStrategy = NonNullable<OAuthAuthConfig['verifyStrategy']>;

interface AuthorizationServerMetadata {
  issuer?: string;
  introspection_endpoint?: string;
  introspection_endpoint_auth_methods_supported?: string[];
  jwks_uri?: string;
}

interface IntrospectionResponseShape {
  active?: boolean;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  scope?: string | string[];
  sub?: string;
  token_type?: string;
}

export interface OAuthProtectedResourceMetadata {
  authorization_servers: string[];
  bearer_methods_supported: string[];
  resource: string;
}

export const OAUTH_PROTECTED_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';

export async function createOAuthTokenVerifier(oauthConfig: OAuthAuthConfig): Promise<OAuthTokenVerifier> {
  const authorizationServerMetadata = await loadAuthorizationServerMetadata(oauthConfig.issuer);
  const verifyStrategy = oauthConfig.verifyStrategy ?? 'jwks';

  if (verifyStrategy === 'introspect')
    return createIntrospectionTokenVerifier(oauthConfig, authorizationServerMetadata);

  return createOAuthJwksTokenVerifier(oauthConfig, authorizationServerMetadata);
}

export function buildOAuthProtectedResourceMetadata(
  requestUrl: string,
  oauthConfig: OAuthAuthConfig,
): OAuthProtectedResourceMetadata {
  return {
    resource: new URL('/mcp', requestUrl).toString(),
    authorization_servers: [oauthConfig.issuer],
    bearer_methods_supported: ['header'],
  };
}

export function getOAuthProtectedResourceMetadataUrl(requestUrl: string): string {
  return new URL(OAUTH_PROTECTED_RESOURCE_METADATA_PATH, requestUrl).toString();
}

async function createOAuthJwksTokenVerifier(
  oauthConfig: OAuthAuthConfig,
  metadata: AuthorizationServerMetadata,
): Promise<OAuthTokenVerifier> {
  const jwksUri = metadata.jwks_uri;
  if (!jwksUri) {
    throw new Error(
      `OAuth auth startup error: authorization server metadata for ${oauthConfig.issuer} did not include jwks_uri`,
    );
  }

  await loadJsonWebKeySet(jwksUri);
  return createJwksTokenVerifier(jwksUri, DEFAULT_CLOCK_SKEW_SECONDS, {
    audience: oauthConfig.audience,
    issuer: oauthConfig.issuer,
  });
}

function createIntrospectionTokenVerifier(
  oauthConfig: OAuthAuthConfig,
  metadata: AuthorizationServerMetadata,
): OAuthTokenVerifier {
  const introspectionEndpoint = metadata.introspection_endpoint;
  if (!introspectionEndpoint) {
    throw new Error(
      `OAuth auth startup error: authorization server metadata for ${oauthConfig.issuer} did not include introspection_endpoint`,
    );
  }

  if (!oauthConfig.clientId) {
    throw new Error(
      'OAuth auth startup error: auth.oauth.clientId is required when auth.oauth.verifyStrategy is "introspect"',
    );
  }

  if (!oauthConfig.clientSecret) {
    throw new Error(
      'OAuth auth startup error: auth.oauth.clientSecret is required when auth.oauth.verifyStrategy is "introspect"',
    );
  }

  const clientId = oauthConfig.clientId;
  const clientSecret = oauthConfig.clientSecret;
  const authMethod = selectIntrospectionAuthMethod(metadata.introspection_endpoint_auth_methods_supported);

  return {
    async verifyAccessToken(token) {
      const params = new URLSearchParams({ token, token_type_hint: 'access_token' });
      const headers: Record<string, string> = {
        'accept': 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      };

      if (authMethod === 'client_secret_post') {
        params.set('client_id', clientId);
        params.set('client_secret', clientSecret);
      }
      else {
        headers.authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
      }

      const response = await fetch(introspectionEndpoint, {
        method: 'POST',
        headers,
        body: params.toString(),
      });
      if (!response.ok)
        throw new Error(`Introspection endpoint returned HTTP ${response.status}`);

      const parsed: unknown = await response.json();
      if (!isIntrospectionResponse(parsed) || typeof parsed.active !== 'boolean')
        throw new TypeError('Invalid introspection response');
      if (!parsed.active)
        throw invalidBearerToken();
      if (('exp' in parsed && !Number.isFinite(parsed.exp)) || ('nbf' in parsed && !Number.isFinite(parsed.nbf)))
        throw new TypeError('Invalid introspection time claim');
      if (parsed.token_type && parsed.token_type.toLowerCase() !== 'bearer')
        throw invalidBearerToken();
      if (typeof parsed.sub !== 'string' || !parsed.sub || !matchesAudience(parsed.aud, oauthConfig.audience))
        throw invalidBearerToken();

      // Introspection accepts equality at the last whole second within tolerance.
      const expiresAt = parsed.exp === undefined
        ? NON_EXPIRING_AUTH_DEADLINE
        : Math.floor(parsed.exp + DEFAULT_CLOCK_SKEW_SECONDS) + 1;
      const now = Math.floor(Date.now() / 1000);
      if (now >= expiresAt || (parsed.nbf !== undefined && parsed.nbf > now + DEFAULT_CLOCK_SKEW_SECONDS))
        throw invalidBearerToken();

      return { token, clientId: parsed.sub, scopes: normalizeScopes(parsed.scope), expiresAt };
    },
  };
}

async function loadAuthorizationServerMetadata(issuer: string): Promise<AuthorizationServerMetadata> {
  const discoveryUrls = [
    buildIssuerWellKnownUrl(issuer, 'oauth-authorization-server'),
    buildIssuerWellKnownUrl(issuer, 'openid-configuration'),
  ];
  const errors: string[] = [];

  for (const discoveryUrl of discoveryUrls) {
    try {
      const metadata = await fetchAuthorizationServerMetadata(discoveryUrl);
      if (metadata.issuer && normalizeIssuerUrl(metadata.issuer) !== normalizeIssuerUrl(issuer)) {
        throw new Error(
          `issuer mismatch: expected ${normalizeIssuerUrl(issuer)}, got ${normalizeIssuerUrl(metadata.issuer)}`,
        );
      }
      return metadata;
    }
    catch (error) {
      errors.push(`${discoveryUrl}: ${formatError(error)}`);
    }
  }

  throw new Error(
    `OAuth auth startup error: could not load authorization server metadata for ${issuer}: ${errors.join('; ')}`,
  );
}

async function fetchAuthorizationServerMetadata(discoveryUrl: string): Promise<AuthorizationServerMetadata> {
  let response: Response;
  try {
    response = await fetch(discoveryUrl);
  }
  catch (error) {
    throw new Error(`could not fetch metadata: ${formatError(error)}`);
  }

  if (!response.ok)
    throw new Error(`metadata endpoint returned HTTP ${response.status}`);

  let parsed: unknown;
  try {
    parsed = await response.json();
  }
  catch (error) {
    throw new Error(`could not parse metadata: ${formatError(error)}`);
  }

  if (!isAuthorizationServerMetadata(parsed))
    throw new Error('metadata must be a JSON object');

  return parsed;
}

async function loadJsonWebKeySet(jwksUri: string): Promise<JSONWebKeySet> {
  let response: Response;
  try {
    response = await fetch(jwksUri);
  }
  catch (error) {
    throw new Error(`could not fetch JWKS from ${jwksUri}: ${formatError(error)}`);
  }

  if (!response.ok)
    throw new Error(`JWKS endpoint ${jwksUri} returned HTTP ${response.status}`);

  let parsed: unknown;
  try {
    parsed = await response.json();
  }
  catch (error) {
    throw new Error(`could not parse JWKS from ${jwksUri}: ${formatError(error)}`);
  }

  if (!isJsonWebKeySet(parsed))
    throw new Error(`JWKS from ${jwksUri} must be an object with a keys array`);

  return parsed;
}

function buildIssuerWellKnownUrl(issuer: string, documentName: string): string {
  const issuerUrl = new URL(issuer);
  const issuerPath = issuerUrl.pathname === '/'
    ? ''
    : issuerUrl.pathname.replace(/\/$/, '');

  issuerUrl.pathname = documentName === 'openid-configuration'
    ? `${issuerPath}/.well-known/${documentName}`
    : `/.well-known/${documentName}${issuerPath}`;
  issuerUrl.search = '';
  issuerUrl.hash = '';
  return issuerUrl.toString();
}

function selectIntrospectionAuthMethod(
  authMethodsSupported: string[] | undefined,
): 'client_secret_basic' | 'client_secret_post' {
  if (!authMethodsSupported || authMethodsSupported.length === 0)
    return 'client_secret_basic';
  if (authMethodsSupported.includes('client_secret_basic'))
    return 'client_secret_basic';
  if (authMethodsSupported.includes('client_secret_post'))
    return 'client_secret_post';

  throw new Error(
    `OAuth auth startup error: unsupported introspection auth methods ${JSON.stringify(authMethodsSupported)}; supported methods are "client_secret_basic" and "client_secret_post"`,
  );
}

function isAuthorizationServerMetadata(value: unknown): value is AuthorizationServerMetadata {
  return typeof value === 'object' && value !== null;
}

function isJsonWebKeySet(value: unknown): value is JSONWebKeySet {
  return typeof value === 'object'
    && value !== null
    && 'keys' in value
    && Array.isArray((value as { keys?: unknown }).keys);
}

function isIntrospectionResponse(value: unknown): value is IntrospectionResponseShape {
  return typeof value === 'object' && value !== null;
}

function matchesAudience(actualAudience: string | string[] | undefined, expectedAudience: string | undefined): boolean {
  if (!expectedAudience)
    return true;
  if (typeof actualAudience === 'string')
    return actualAudience === expectedAudience;
  if (Array.isArray(actualAudience))
    return actualAudience.includes(expectedAudience);
  return false;
}

function normalizeIssuerUrl(issuer: string): string {
  const issuerUrl = new URL(issuer);
  issuerUrl.search = '';
  issuerUrl.hash = '';
  issuerUrl.pathname = issuerUrl.pathname === '/'
    ? '/'
    : issuerUrl.pathname.replace(/\/$/, '');
  const normalizedPath = issuerUrl.pathname === '/' ? '' : issuerUrl.pathname;
  return `${issuerUrl.origin}${normalizedPath}`;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type { OAuthVerifyStrategy };
