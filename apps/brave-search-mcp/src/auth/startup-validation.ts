import type { AuthConfig } from '../config-loader.js';
import { hasJwtAuthEnv } from '../config-loader.js';

function hasHttpAuthMechanism(auth: AuthConfig): boolean {
  return auth.httpApiKey !== undefined || !!(auth.jwt || auth.oauth);
}

export function validateHttpAuthConfig(auth: AuthConfig, env: NodeJS.ProcessEnv, warn: (message: string) => void): void {
  if (auth.requireAuth && !hasHttpAuthMechanism(auth)) {
    throw new Error(
      'Error: BRAVE_MCP_REQUIRE_AUTH=true requires one of auth.httpApiKey, auth.jwt, or auth.oauth in HTTP mode',
    );
  }
  if (auth.oauth) {
    if (hasJwtAuthEnv(env))
      warn('Warning: auth.jwt is ignored in HTTP mode because auth.oauth takes precedence');
    if (auth.httpApiKey !== undefined)
      warn('Warning: auth.httpApiKey is ignored in HTTP mode because auth.oauth takes precedence');
    return;
  }
  if (auth.jwt && auth.httpApiKey !== undefined) {
    warn('Warning: auth.httpApiKey is ignored in HTTP mode because auth.jwt takes precedence');
  }
}

export function warnIgnoredHttpAuthEnv(env: NodeJS.ProcessEnv, warn: (message: string) => void): void {
  const hasHttpAuthEnv = env.BRAVE_MCP_HTTP_API_KEY !== undefined
    || env.BRAVE_MCP_REQUIRE_AUTH !== undefined
    || env.BRAVE_MCP_JWKS_URI !== undefined
    || Object.keys(env).some(name => name.startsWith('BRAVE_MCP_AUTH_') || name.startsWith('BRAVE_MCP_OAUTH_'));
  if (hasHttpAuthEnv)
    warn('Warning: HTTP auth configuration is ignored in stdio mode');
}
