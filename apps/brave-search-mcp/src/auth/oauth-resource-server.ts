import type { OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { OAuthAuthConfig, OAuthResourceSettings } from './oauth-settings.js';
import { Buffer } from 'node:buffer';
import {
  findAudience,
  InvalidBearerTokenError,
  NON_EXPIRING_AUTH_DEADLINE,
  normalizeScopes,
} from './bearer-token.js';
import {
  createJwksTokenVerifier,
  DEFAULT_CLOCK_SKEW_SECONDS,
  loadJsonWebKeySet,
} from './jwt-bearer.js';
import { resolveOAuthResourceSettings } from './oauth-settings.js';
import { withAuthProviderDeadline } from './provider-deadline.js';
import { parseAuthProviderUrl } from './provider-url.js';

type OAuthVerifyStrategy = NonNullable<OAuthAuthConfig['verifyStrategy']>;

interface AuthorizationServerMetadata {
  issuer?: string;
  introspection_endpoint?: string;
  introspection_endpoint_auth_methods_supported?: unknown;
  jwks_uri?: string;
}

interface IntrospectionResponseShape {
  active?: boolean;
  aud?: string | string[];
  client_id?: string;
  cnf?: unknown;
  exp?: number;
  iss?: string;
  nbf?: number;
  scope?: string | string[];
  sub?: string;
  token_type?: unknown;
}

export const OAUTH_PROTECTED_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';

export async function createOAuthAuthentication(oauthConfig: OAuthAuthConfig) {
  const settings = resolveOAuthResourceSettings(oauthConfig);
  const verifier = await withAuthProviderDeadline(async signal => {
    const metadata = await loadAuthorizationServerMetadata(oauthConfig.issuer, signal);
    if (oauthConfig.verifyStrategy === 'introspect')
      return createIntrospectionTokenVerifier(oauthConfig, metadata, settings);

    const jwtVerifier = await createOAuthJwksTokenVerifier(oauthConfig, metadata, settings, signal);
    return oauthConfig.verifyStrategy === 'jwt-introspect'
      ? createIntrospectionTokenVerifier(oauthConfig, metadata, settings, jwtVerifier)
      : jwtVerifier;
  });

  return {
    verifier,
    issuerUrl: settings.issuerUrl,
    resourceUrl: settings.resourceUrl,
    expectedResource: settings.expectedResource,
    requiredScopes: settings.requiredScopes,
  };
}

async function createOAuthJwksTokenVerifier(
  oauthConfig: OAuthAuthConfig,
  metadata: AuthorizationServerMetadata,
  settings: OAuthResourceSettings,
  signal: AbortSignal,
) {
  const { issuer, verifyStrategy } = oauthConfig;
  const jwksUri = metadata.jwks_uri;
  if (!jwksUri) {
    throw new Error(
      `OAuth auth startup error: authorization server metadata for ${issuer} did not include jwks_uri`,
    );
  }

  const jwksUrl = parseAuthProviderUrl(
    jwksUri,
    'OAuth auth startup error: jwks_uri',
    settings.issuerUrl.protocol === 'http:',
  );
  const keys = await loadJsonWebKeySet(jwksUrl, signal);
  return createJwksTokenVerifier(
    jwksUrl,
    keys,
    issuer,
    settings.audience,
    settings.expectedResource,
    verifyStrategy !== 'jwt-introspect',
  );
}

function createIntrospectionTokenVerifier(
  oauthConfig: OAuthAuthConfig,
  metadata: AuthorizationServerMetadata,
  settings: OAuthResourceSettings,
  jwtVerifier?: ReturnType<typeof createJwksTokenVerifier>,
): OAuthTokenVerifier {
  const introspectionEndpoint = metadata.introspection_endpoint;
  if (!introspectionEndpoint) {
    throw new Error(
      `OAuth auth startup error: authorization server metadata for ${oauthConfig.issuer} did not include introspection_endpoint`,
    );
  }
  const endpoint = parseAuthProviderUrl(
    introspectionEndpoint,
    'OAuth auth startup error: introspection_endpoint',
    false,
  );

  if (!oauthConfig.clientId) {
    throw new Error(
      `OAuth auth startup error: auth.oauth.clientId is required when auth.oauth.verifyStrategy is "${oauthConfig.verifyStrategy}"`,
    );
  }

  if (!oauthConfig.clientSecret) {
    throw new Error(
      `OAuth auth startup error: auth.oauth.clientSecret is required when auth.oauth.verifyStrategy is "${oauthConfig.verifyStrategy}"`,
    );
  }

  const clientId = oauthConfig.clientId;
  const clientSecret = oauthConfig.clientSecret;
  const authMethod = selectIntrospectionAuthMethod(
    metadata.introspection_endpoint_auth_methods_supported,
  );

  return {
    async verifyAccessToken(token) {
      const jwtInfo = await jwtVerifier?.verifyAccessToken(token);
      // The provider must restrict these credentials to introspecting access tokens. The hint only guides its lookup.
      const params = new URLSearchParams({ token, token_type_hint: 'access_token' });
      const headers: Record<string, string> = {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      };

      if (authMethod === 'client_secret_post') {
        params.set('client_id', clientId);
        params.set('client_secret', clientSecret);
      } else {
        const credentials = `${formEncode(clientId)}:${formEncode(clientSecret)}`;
        headers.authorization = `Basic ${Buffer.from(credentials).toString('base64')}`;
      }

      const parsed: unknown = await withAuthProviderDeadline(async signal => {
        const response = await fetch(endpoint, {
          method: 'POST',
          redirect: 'manual',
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
      if (!parsed.active) throw new InvalidBearerTokenError('introspection_inactive');
      if ('cnf' in parsed) throw new InvalidBearerTokenError('introspection_rejected');
      if (
        ('exp' in parsed && !Number.isFinite(parsed.exp)) ||
        ('nbf' in parsed && !Number.isFinite(parsed.nbf))
      )
        throw new TypeError('Invalid introspection time claim');
      if (parsed.token_type !== undefined) {
        if (!isTokenType(parsed.token_type))
          throw new TypeError('Invalid introspection token type');
        if (parsed.token_type.toLowerCase() !== 'bearer')
          throw new InvalidBearerTokenError('introspection_rejected');
      }
      if (parsed.iss !== undefined && parsed.iss !== oauthConfig.issuer)
        throw new InvalidBearerTokenError('introspection_issuer_mismatch');
      // Introspection accepts equality at the last whole second within tolerance.
      const introspectionExpiresAt =
        parsed.exp === undefined
          ? NON_EXPIRING_AUTH_DEADLINE
          : Math.floor(parsed.exp + DEFAULT_CLOCK_SKEW_SECONDS) + 1;
      const expiresAt = jwtInfo
        ? Math.min(jwtInfo.expiresAt, introspectionExpiresAt)
        : introspectionExpiresAt;
      const now = Math.floor(Date.now() / 1000);
      if (
        now >= expiresAt ||
        (parsed.nbf !== undefined && parsed.nbf > now + DEFAULT_CLOCK_SKEW_SECONDS)
      )
        throw new InvalidBearerTokenError('introspection_rejected');

      const scopes = normalizeScopes(parsed.scope);
      if (jwtInfo) {
        // Use the verified JWT for the resource and subject. An introspected scope can only narrow access.
        return {
          ...jwtInfo,
          expiresAt,
          scopes:
            parsed.scope === undefined
              ? jwtInfo.scopes
              : jwtInfo.scopes.filter(scope => scopes.includes(scope)),
        };
      }

      const audience = findAudience(parsed.aud, settings.audience);
      if (!audience) throw new InvalidBearerTokenError('introspection_audience_mismatch');
      if (parsed.sub !== undefined && (typeof parsed.sub !== 'string' || !parsed.sub))
        throw new InvalidBearerTokenError('introspection_rejected');
      const tokenClientId =
        typeof parsed.client_id === 'string' && parsed.client_id
          ? parsed.client_id
          : 'oauth-introspection';
      return {
        token,
        clientId: parsed.sub ?? tokenClientId,
        scopes,
        expiresAt,
        ...(settings.expectedResource ? { resource: new URL(audience) } : {}),
      };
    },
  };
}

function isTokenType(value: unknown): value is string {
  // RFC 6749 allows a registered type name or a vendor-specific absolute URI.
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    (!/[^\w.-]/.test(value) ||
      (!/[^\w:/?#[\]@!$&'()*+,;=.~%-]|%(?![\da-f]{2})/i.test(value) && URL.canParse(value)))
  );
}

function formEncode(value: string): string {
  // Serialize as a form value and drop the leading "=" from the empty key.
  return new URLSearchParams([['', value]]).toString().slice(1);
}

async function loadAuthorizationServerMetadata(
  issuer: string,
  signal: AbortSignal,
): Promise<AuthorizationServerMetadata> {
  const { origin, pathname } = new URL(issuer);
  const issuerPath = pathname.replace(/\/$/, '');
  const discoveryUrls = [
    `${origin}/.well-known/oauth-authorization-server${issuerPath}`,
    `${origin}/.well-known/openid-configuration${issuerPath}`,
  ];
  if (issuerPath) discoveryUrls.push(`${origin}${issuerPath}/.well-known/openid-configuration`);
  const errors: string[] = [];

  for (const discoveryUrl of discoveryUrls) {
    try {
      const metadata = await fetchAuthorizationServerMetadata(discoveryUrl, signal);
      if (metadata.issuer !== issuer)
        throw new Error('authorization server metadata must identify the configured issuer');
      return metadata;
    } catch (error) {
      errors.push(`${discoveryUrl}: ${formatError(error)}`);
      if (signal.aborted) break;
    }
  }

  throw new Error(
    `OAuth auth startup error: could not load authorization server metadata for ${issuer}: ${errors.join('; ')}`,
  );
}

async function fetchAuthorizationServerMetadata(
  discoveryUrl: string,
  signal: AbortSignal,
): Promise<AuthorizationServerMetadata> {
  let response: Response;
  try {
    response = await fetch(discoveryUrl, { redirect: 'manual', signal });
  } catch (error) {
    throw new Error(`could not fetch metadata: ${formatError(error)}`);
  }

  if (!response.ok) throw new Error(`metadata endpoint returned HTTP ${response.status}`);

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new Error('could not parse metadata as JSON');
  }

  if (!isAuthorizationServerMetadata(parsed)) throw new Error('metadata must be a JSON object');

  return parsed;
}

function selectIntrospectionAuthMethod(
  authMethodsSupported: unknown,
): 'client_secret_basic' | 'client_secret_post' {
  if (authMethodsSupported === undefined) return 'client_secret_basic';
  if (
    !Array.isArray(authMethodsSupported) ||
    !authMethodsSupported.every(method => typeof method === 'string' && method.trim())
  ) {
    throw new Error(
      'OAuth auth startup error: introspection_endpoint_auth_methods_supported must be an array of non-empty strings',
    );
  }
  if (authMethodsSupported.includes('client_secret_basic')) return 'client_secret_basic';
  if (authMethodsSupported.includes('client_secret_post')) return 'client_secret_post';

  throw new Error(
    'OAuth auth startup error: unsupported introspection auth methods. Supported methods are "client_secret_basic" and "client_secret_post"',
  );
}

function isAuthorizationServerMetadata(value: unknown): value is AuthorizationServerMetadata {
  return typeof value === 'object' && value !== null;
}

function isIntrospectionResponse(value: unknown): value is IntrospectionResponseShape {
  return typeof value === 'object' && value !== null;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type { OAuthVerifyStrategy };
