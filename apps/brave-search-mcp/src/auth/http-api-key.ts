import type { OAuthTokenVerifier } from '@modelcontextprotocol/server';
import { createHash, timingSafeEqual } from 'node:crypto';
import { validateHeaderValue } from 'node:http';
import { InvalidBearerTokenError, NON_EXPIRING_AUTH_DEADLINE } from './bearer-token.js';

export function validateHttpApiKey(apiKey: string): void {
  if (!apiKey || /[\s,]/.test(apiKey))
    throw new Error(
      'HTTP auth startup error: auth.httpApiKey (BRAVE_MCP_HTTP_API_KEY) must be non-empty and must not contain whitespace or commas',
    );

  try {
    validateHeaderValue('Authorization', apiKey);
  } catch {
    throw new Error(
      'HTTP auth startup error: auth.httpApiKey (BRAVE_MCP_HTTP_API_KEY) contains characters that cannot be sent in an HTTP header',
    );
  }
}

export function createHttpApiKeyVerifier(configuredApiKey: string): OAuthTokenVerifier {
  validateHttpApiKey(configuredApiKey);
  const configuredDigest = createHash('sha256').update(configuredApiKey).digest();

  return {
    async verifyAccessToken(token) {
      const presentedDigest = createHash('sha256').update(token).digest();
      if (!timingSafeEqual(presentedDigest, configuredDigest))
        throw new InvalidBearerTokenError('static_key_mismatch');

      return { token, clientId: 'http-api-key', scopes: [], expiresAt: NON_EXPIRING_AUTH_DEADLINE };
    },
  };
}
