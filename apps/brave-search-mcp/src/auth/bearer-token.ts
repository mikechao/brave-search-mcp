import { OAuthError, OAuthErrorCode } from '@modelcontextprotocol/server';

// The SDK requires an expiry even for credentials checked afresh on every request.
export const NON_EXPIRING_AUTH_DEADLINE = Number.MAX_SAFE_INTEGER;

type BearerRejectionReason =
  | 'malformed_authorization'
  | 'static_key_mismatch'
  | 'jwt_rejected'
  | 'jwt_issuer_mismatch'
  | 'jwt_audience_mismatch'
  | 'introspection_inactive'
  | 'introspection_rejected'
  | 'introspection_issuer_mismatch'
  | 'introspection_audience_mismatch';

export class InvalidBearerTokenError extends OAuthError {
  constructor(readonly reason: BearerRejectionReason) {
    super(OAuthErrorCode.InvalidToken, 'Invalid bearer token');
  }
}

export function findAudience(claim: unknown, expected: string | string[]): string | undefined {
  const audiences = typeof expected === 'string' ? [expected] : expected;
  if (Array.isArray(claim))
    return claim.find(
      (audience): audience is string =>
        typeof audience === 'string' && audiences.includes(audience),
    );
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
