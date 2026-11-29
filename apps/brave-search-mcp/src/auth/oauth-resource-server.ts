import type { OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { OAuthAuthConfig, OAuthResourceSettings } from './oauth-settings.js';
import { Buffer } from 'node:buffer';
import { findAudience, invalidBearerToken, NON_EXPIRING_AUTH_DEADLINE, normalizeScopes } from './bearer-token.js';
import { createJwksTokenVerifier, DEFAULT_CLOCK_SKEW_SECONDS, loadJsonWebKeySet } from './jwt-bearer.js';
import { resolveOAuthResourceSettings } from './oauth-settings.js';
import { withAuthProviderDeadline } from './provider-deadline.js';
import { parseAuthProviderUrl } from './provider-url.js';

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
  iss?: string;
  nbf?: number;
  scope?: string | string[];
  sub?: string;
  token_type?: string;
}

export interface OAuthProtectedResourceMetadata {
  authorization_servers: string[];
  bearer_methods_supported: string[];
  resource: string;
  scopes_supported?: string[];
}

export const OAUTH_PROTECTED_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';

export async function createOAuthAuthentication(oauthConfig: OAuthAuthConfig) {
  const settings = resolveOAuthResourceSettings(oauthConfig);
  const strictIssuer = !!(settings.resourceUrl || settings.requiredScopes);
  const verifier = await withAuthProviderDeadline(async (signal) => {
    const metadata = await loadAuthorizationServerMetadata(oauthConfig.issuer, strictIssuer, signal);
    return oauthConfig.verifyStrategy === 'introspect'
      ? createIntrospectionTokenVerifier(oauthConfig, metadata, settings, strictIssuer)
      : createOAuthJwksTokenVerifier(oauthConfig.issuer, metadata, settings, signal);
  });

  return {
    verifier,
    issuerUrl: settings.issuerUrl,
    resourceUrl: settings.resourceUrl,
    expectedResource: settings.expectedResource,
    requiredScopes: settings.requiredScopes,
  };
}

export function buildOAuthProtectedResourceMetadata(
  requestUrl: string,
  oauthConfig: OAuthAuthConfig,
  requiredScopes?: string[],
): OAuthProtectedResourceMetadata {
  return {
    resource: new URL('/mcp', requestUrl).toString(),
    authorization_servers: [oauthConfig.issuer],
    bearer_methods_supported: ['header'],
    ...(requiredScopes ? { scopes_supported: requiredScopes } : {}),
  };
}

export function getOAuthProtectedResourceMetadataUrl(requestUrl: string): string {
  return new URL(OAUTH_PROTECTED_RESOURCE_METADATA_PATH, requestUrl).toString();
}

async function createOAuthJwksTokenVerifier(
  issuer: string,
  metadata: AuthorizationServerMetadata,
  settings: OAuthResourceSettings,
  signal: AbortSignal,
): Promise<OAuthTokenVerifier> {
  const jwksUri = metadata.jwks_uri;
  if (!jwksUri) {
    throw new Error(
      `OAuth auth startup error: authorization server metadata for ${issuer} did not include jwks_uri`,
    );
  }

  const jwksUrl = parseAuthProviderUrl(jwksUri, 'OAuth auth startup error: jwks_uri', settings.issuerUrl.protocol === 'http:');
  const keys = await loadJsonWebKeySet(jwksUrl, signal);
  return createJwksTokenVerifier(jwksUrl, keys, DEFAULT_CLOCK_SKEW_SECONDS, {
    audience: settings.audience,
    issuer,
  }, settings.expectedResource);
}

function createIntrospectionTokenVerifier(
  oauthConfig: OAuthAuthConfig,
  metadata: AuthorizationServerMetadata,
  settings: OAuthResourceSettings,
  strictIssuer: boolean,
): OAuthTokenVerifier {
  const introspectionEndpoint = metadata.introspection_endpoint;
  if (!introspectionEndpoint) {
    throw new Error(
      `OAuth auth startup error: authorization server metadata for ${oauthConfig.issuer} did not include introspection_endpoint`,
    );
  }
  const endpoint = parseAuthProviderUrl(introspectionEndpoint, 'OAuth auth startup error: introspection_endpoint', false);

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
        const credentials = `${formEncode(clientId)}:${formEncode(clientSecret)}`;
        headers.authorization = `Basic ${Buffer.from(credentials).toString('base64')}`;
      }

      const parsed: unknown = await withAuthProviderDeadline(async (signal) => {
        const response = await fetch(endpoint, {
          method: 'POST',
          redirect: 'error',
          headers,
          body: params.toString(),
          signal,
        });
        if (!response.ok)
          throw new Error(`Introspection endpoint returned HTTP ${response.status}`);
        return response.json();
      });
      if (!isIntrospectionResponse(parsed) || typeof parsed.active !== 'boolean')
        throw new TypeError('Invalid introspection response');
      if (!parsed.active)
        throw invalidBearerToken();
      if (('exp' in parsed && !Number.isFinite(parsed.exp)) || ('nbf' in parsed && !Number.isFinite(parsed.nbf)))
        throw new TypeError('Invalid introspection time claim');
      if (parsed.token_type && parsed.token_type.toLowerCase() !== 'bearer')
        throw invalidBearerToken();
      if (strictIssuer && parsed.iss !== undefined && parsed.iss !== oauthConfig.issuer)
        throw invalidBearerToken();
      const audience = findAudience(parsed.aud, settings.audience);
      if (typeof parsed.sub !== 'string' || !parsed.sub || !audience)
        throw invalidBearerToken();

      // Introspection accepts equality at the last whole second within tolerance.
      const expiresAt = parsed.exp === undefined
        ? NON_EXPIRING_AUTH_DEADLINE
        : Math.floor(parsed.exp + DEFAULT_CLOCK_SKEW_SECONDS) + 1;
      const now = Math.floor(Date.now() / 1000);
      if (now >= expiresAt || (parsed.nbf !== undefined && parsed.nbf > now + DEFAULT_CLOCK_SKEW_SECONDS))
        throw invalidBearerToken();

      return {
        token,
        clientId: parsed.sub,
        scopes: normalizeScopes(parsed.scope),
        expiresAt,
        ...(settings.expectedResource ? { resource: new URL(audience) } : {}),
      };
    },
  };
}

function formEncode(value: string): string {
  // Serialize as a form value and drop the leading "=" from the empty key.
  return new URLSearchParams([['', value]]).toString().slice(1);
}

async function loadAuthorizationServerMetadata(issuer: string, strictIssuer: boolean, signal: AbortSignal): Promise<AuthorizationServerMetadata> {
  const discoveryUrls = [
    buildIssuerWellKnownUrl(issuer, 'oauth-authorization-server'),
    buildIssuerWellKnownUrl(issuer, 'openid-configuration'),
  ];
  const errors: string[] = [];

  for (const discoveryUrl of discoveryUrls) {
    try {
      const metadata = await fetchAuthorizationServerMetadata(discoveryUrl, signal);
      if (strictIssuer && metadata.issuer !== issuer)
        throw new Error('authorization server metadata must identify the configured issuer');
      if (metadata.issuer && normalizeIssuerUrl(metadata.issuer) !== normalizeIssuerUrl(issuer)) {
        throw new Error(
          `issuer mismatch: expected ${normalizeIssuerUrl(issuer)}, got ${normalizeIssuerUrl(metadata.issuer)}`,
        );
      }
      return metadata;
    }
    catch (error) {
      errors.push(`${discoveryUrl}: ${formatError(error)}`);
      if (signal.aborted)
        break;
    }
  }

  throw new Error(
    `OAuth auth startup error: could not load authorization server metadata for ${issuer}: ${errors.join('; ')}`,
  );
}

async function fetchAuthorizationServerMetadata(discoveryUrl: string, signal: AbortSignal): Promise<AuthorizationServerMetadata> {
  let response: Response;
  try {
    response = await fetch(discoveryUrl, { redirect: 'error', signal });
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

function isIntrospectionResponse(value: unknown): value is IntrospectionResponseShape {
  return typeof value === 'object' && value !== null;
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
