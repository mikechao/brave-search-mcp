import { OAuthErrorCode } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { createHttpApiKeyVerifier } from '../../src/auth/http-api-key.js';

describe('http-api-key auth helper', () => {
  it('returns a nonsecret caller label for a verified static key', async () => {
    const verifier = createHttpApiKeyVerifier('secret-key');
    await expect(verifier.verifyAccessToken('secret-key')).resolves.toEqual({
      token: 'secret-key',
      clientId: 'http-api-key',
      scopes: [],
      expiresAt: Number.MAX_SAFE_INTEGER,
    });
  });

  it.each(['wrong-key!', 'short', 'sécret-key'])('rejects the incorrect key %j', async token => {
    const verifier = createHttpApiKeyVerifier('secret-key');
    await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
  });
});
