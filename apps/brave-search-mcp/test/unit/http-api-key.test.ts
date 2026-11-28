import { OAuthErrorCode } from '@modelcontextprotocol/server';
import { describe, expect, it } from 'vitest';
import { createHttpApiKeyVerifier } from '../../src/auth/http-api-key.js';

describe('http-api-key auth helper', () => {
  it('returns the hashed caller ID for a verified static key', async () => {
    const verifier = createHttpApiKeyVerifier('secret-key');
    await expect(verifier.verifyAccessToken('secret-key')).resolves.toEqual({
      token: 'secret-key',
      clientId: '85dbe15d75ef9308c7ae0f33c7a324cc6f4bf519a2ed2f3027bd33c140a4f9aa',
      scopes: [],
      expiresAt: Number.MAX_SAFE_INTEGER,
    });
  });

  it.each(['wrong-key!', 'short', 'sécret-key'])('rejects the incorrect key %j', async (token) => {
    const verifier = createHttpApiKeyVerifier('secret-key');
    await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({ code: OAuthErrorCode.InvalidToken });
  });
});
