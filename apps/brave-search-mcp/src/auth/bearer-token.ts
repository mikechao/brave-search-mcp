import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';

// The SDK requires an expiry even for credentials checked afresh on every request.
export const NON_EXPIRING_AUTH_DEADLINE = Number.MAX_SAFE_INTEGER;

export function invalidBearerToken(): OAuthError {
  return new OAuthError(OAuthErrorCode.InvalidToken, 'Invalid bearer token');
}

export function findAudience(claim: unknown, expected: string | string[]): string | undefined {
  const audiences = typeof expected === 'string' ? [expected] : expected;
  if (Array.isArray(claim))
    return claim.find((audience): audience is string => typeof audience === 'string' && audiences.includes(audience));
  return typeof claim === 'string' && audiences.includes(claim) ? claim : undefined;
}

export function normalizeScopes(scopeClaim: unknown): string[] {
  if (typeof scopeClaim === 'string') {
    return scopeClaim
      .split(/\s+/)
      .map(scope => scope.trim())
      .filter(Boolean);
  }

  if (Array.isArray(scopeClaim)) {
    return scopeClaim
      .filter((scope): scope is string => typeof scope === 'string')
      .map(scope => scope.trim())
      .filter(Boolean);
  }

  return [];
}
