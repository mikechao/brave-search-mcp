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
  if (Object.entries(env).some(([name, value]) => value !== undefined && isHttpAuthEnvName(name)))
    warn('Warning: HTTP auth configuration is ignored in stdio mode');
}

export function isHttpAuthEnvName(name: string): boolean {
  return (
    name === 'BRAVE_MCP_HTTP_API_KEY' ||
    name === 'BRAVE_MCP_REQUIRE_AUTH' ||
    name === 'BRAVE_MCP_JWKS_URI' ||
    name.startsWith('BRAVE_MCP_AUTH_') ||
    name.startsWith('BRAVE_MCP_OAUTH_')
  );
}
