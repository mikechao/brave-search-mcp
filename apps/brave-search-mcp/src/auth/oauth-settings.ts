import type { AuthConfig } from '../config-loader.js';
import { parseAuthProviderUrl } from './provider-url.js';

export type OAuthAuthConfig = NonNullable<AuthConfig['oauth']>;

export interface OAuthResourceSettings {
  audience: string | string[];
  issuerUrl: URL;
  expectedResource?: URL;
  resourceUrl?: URL;
  requiredScopes?: string[];
}

export function resolveOAuthResourceSettings(config: OAuthAuthConfig): OAuthResourceSettings {
  const resourceValue = config.resourceUrl;
  const resourceUrl = resourceValue === undefined ? undefined : parseResourceUrl(resourceValue);
  const requiredScopes = config.requiredScopes?.length ? [...new Set(config.requiredScopes)] : undefined;
  for (const scope of requiredScopes ?? []) {
    // RFC 6749 scope-token allows visible ASCII except double quote and backslash.
    if (!scope || /[^\x21\x23-\x5B\x5D-\x7E]/.test(scope))
      throw new Error('Config error: auth.oauth.requiredScopes must contain valid OAuth scope tokens');
  }

  const configuredAudience = config.audience?.trim() || undefined;
  const urlAudience = configuredAudience === undefined || /^https?:/i.test(configuredAudience) || configuredAudience.includes('://');
  const expectedResource = urlAudience ? resourceUrl : undefined;
  let audience: OAuthResourceSettings['audience'] | undefined = configuredAudience;
  if (expectedResource) {
    const canonicalAudience = expectedResource.href;
    audience = canonicalAudience;
    if (configuredAudience && configuredAudience !== canonicalAudience) {
      if (!URL.canParse(configuredAudience) || new URL(configuredAudience).href !== canonicalAudience)
        throw new Error('Config error: auth.oauth.audience must match auth.oauth.resourceUrl when using a URL audience');
      // Token audiences are compared as strings. Accept both configured and advertised spellings.
      audience = [configuredAudience, canonicalAudience];
    }
  }

  if (!audience)
    throw new Error('Config error: OAuth requires auth.oauth.audience (BRAVE_MCP_OAUTH_AUDIENCE) or auth.oauth.resourceUrl (BRAVE_MCP_OAUTH_RESOURCE_URL)');

  const issuerUrl = parseAuthProviderUrl(config.issuer, 'Config error: auth.oauth.issuer', true);
  if (issuerUrl.href.includes('?'))
    throw new Error('Config error: auth.oauth.issuer must be an issuer URL without a query');

  return { audience, issuerUrl, expectedResource, resourceUrl, requiredScopes };
}

function parseResourceUrl(value: string): URL {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (!url || url.protocol !== 'https:' || url.pathname !== '/mcp' || url.username || url.password || /[?#]/.test(url.href))
    throw new Error('Config error: auth.oauth.resourceUrl must be an HTTPS URL ending in /mcp without credentials, a query, or a fragment');
  return url;
}
