import type { AuthConfig } from '../config-loader.js';

export function validateHttpAuthConfig(auth: AuthConfig, warn: (message: string) => void): void {
  if (auth.requireAuth && auth.httpApiKey === undefined && !auth.oauth) {
    throw new Error(
      'Error: BRAVE_MCP_REQUIRE_AUTH=true requires auth.httpApiKey or auth.oauth in HTTP mode',
    );
  }
  if (auth.oauth && auth.httpApiKey !== undefined)
    warn('Warning: auth.httpApiKey is ignored in HTTP mode because auth.oauth takes precedence');
}

export function warnIgnoredHttpAuthEnv(
  env: NodeJS.ProcessEnv,
  warn: (message: string) => void,
): void {
  const hasHttpAuthEnv =
    env.BRAVE_MCP_HTTP_API_KEY !== undefined ||
    env.BRAVE_MCP_REQUIRE_AUTH !== undefined ||
    env.BRAVE_MCP_JWKS_URI !== undefined ||
    Object.keys(env).some(
      name => name.startsWith('BRAVE_MCP_AUTH_') || name.startsWith('BRAVE_MCP_OAUTH_'),
    );
  if (hasHttpAuthEnv) warn('Warning: HTTP auth configuration is ignored in stdio mode');
}
