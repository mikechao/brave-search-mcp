import { resolveOAuthResourceSettings } from './auth/oauth-settings.js';

export interface AuthConfig {
  httpApiKey?: string;
  requireAuth?: boolean;
  callerId?: string;
  jwt?: {
    jwksUri: string;
    audience?: string;
    clockSkewSeconds?: number;
  };
  oauth?: {
    issuer: string;
    audience?: string;
    clientId?: string;
    clientSecret?: string;
    verifyStrategy?: 'jwks' | 'introspect';
    resourceUrl?: string;
    requiredScopes?: string[];
  };
}

export interface AuditConfig {
  enabled: boolean;
  logRaw: boolean;
  hmacSecret?: string;
}

export interface PolicyConfig {
  file?: string;
  redact: boolean;
}

export interface GuardrailConfigResolved {
  requestLimit?: number;
  windowSeconds: number;
  cooldownSeconds: number;
  requireJustification: boolean;
}

export interface ServerFeatureConfig {
  allowedHosts?: string[];
  allowedOrigins?: string[];
}

export interface FeatureConfig {
  auth: AuthConfig;
  audit: AuditConfig;
  policy: PolicyConfig;
  guardrail: GuardrailConfigResolved;
  server: ServerFeatureConfig;
}

export function createDefaultFeatureConfig(): FeatureConfig {
  return {
    auth: {},
    audit: {
      enabled: false,
      logRaw: false,
    },
    policy: {
      redact: false,
    },
    guardrail: {
      windowSeconds: 0,
      cooldownSeconds: 0,
      requireJustification: false,
    },
    server: {},
  };
}

export function resolveRuntimeConfig(env: NodeJS.ProcessEnv): FeatureConfig {
  return {
    auth: validateResolvedAuthConfig(buildAuthConfigFromEnv(env)),
    audit: {
      enabled: parseEnvBoolean(env.BRAVE_MCP_AUDIT_LOG),
      logRaw: parseEnvBoolean(env.BRAVE_MCP_AUDIT_LOG_RAW),
      hmacSecret: normalizeOptionalString(env.BRAVE_MCP_AUDIT_HMAC_SECRET),
    },
    policy: {
      file: normalizeOptionalString(env.BRAVE_MCP_POLICY_FILE),
      redact: parseEnvBoolean(env.BRAVE_MCP_POLICY_REDACT),
    },
    guardrail: {
      requestLimit: parseEnvPositiveInteger(env.BRAVE_MCP_REQUEST_LIMIT),
      windowSeconds: parseEnvNonNegativeIntegerOrZero(env.BRAVE_MCP_WINDOW_SECONDS),
      cooldownSeconds: parseEnvNonNegativeIntegerOrZero(env.BRAVE_MCP_COOLDOWN_SECONDS),
      requireJustification: parseEnvBoolean(env.BRAVE_MCP_REQUIRE_JUSTIFICATION),
    },
    server: {
      allowedHosts: parseEnvHostnameList(env.ALLOWED_HOSTS),
      allowedOrigins: env.ALLOWED_ORIGINS?.trim() === '[]' ? [] : parseEnvHostnameList(env.ALLOWED_ORIGINS),
    },
  };
}

function buildAuthConfigFromEnv(env: NodeJS.ProcessEnv): AuthConfig {
  const auth: AuthConfig = {};
  const httpApiKey = env.BRAVE_MCP_HTTP_API_KEY;
  const requireAuth = parseOptionalEnvBoolean(env.BRAVE_MCP_REQUIRE_AUTH);
  const callerId = normalizeOptionalString(env.BRAVE_MCP_CALLER_ID);
  const jwksUri = normalizeOptionalString(env.BRAVE_MCP_JWKS_URI);
  const jwtAudience = normalizeOptionalString(env.BRAVE_MCP_AUTH_AUDIENCE);
  const clockSkewSeconds = parseEnvJwtClockSkewSeconds(env.BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS);
  const oauthIssuer = normalizeOptionalString(env.BRAVE_MCP_OAUTH_ISSUER);
  const oauthAudience = normalizeOptionalString(env.BRAVE_MCP_OAUTH_AUDIENCE);
  const oauthClientId = normalizeOptionalString(env.BRAVE_MCP_OAUTH_CLIENT_ID);
  const oauthClientSecret = normalizeOptionalString(env.BRAVE_MCP_OAUTH_CLIENT_SECRET);
  const oauthVerifyStrategy = parseOptionalVerifyStrategy(env.BRAVE_MCP_OAUTH_VERIFY_STRATEGY);
  const oauthResourceUrl = validateOptionalString(env.BRAVE_MCP_OAUTH_RESOURCE_URL, 'BRAVE_MCP_OAUTH_RESOURCE_URL');
  const oauthRequiredScopes = validateOptionalString(env.BRAVE_MCP_OAUTH_REQUIRED_SCOPES, 'BRAVE_MCP_OAUTH_REQUIRED_SCOPES')
    ?.split(',')
    .map(scope => scope.trim());

  if (httpApiKey !== undefined)
    auth.httpApiKey = httpApiKey;
  if (requireAuth !== undefined)
    auth.requireAuth = requireAuth;
  if (callerId)
    auth.callerId = callerId;
  if (jwksUri || jwtAudience || clockSkewSeconds !== undefined) {
    if (!jwksUri)
      throw new Error('Config error: auth.jwt.jwksUri is required when JWT auth env vars are set');
    auth.jwt = {
      jwksUri,
      audience: jwtAudience,
      clockSkewSeconds,
    };
  }
  if (oauthIssuer || oauthAudience || oauthClientId || oauthClientSecret || oauthVerifyStrategy || oauthResourceUrl || oauthRequiredScopes) {
    if (!oauthIssuer)
      throw new Error('Config error: auth.oauth.issuer is required when OAuth env vars are set');
    auth.oauth = {
      issuer: oauthIssuer,
      audience: oauthAudience,
      clientId: oauthClientId,
      clientSecret: oauthClientSecret,
      verifyStrategy: oauthVerifyStrategy,
      resourceUrl: oauthResourceUrl,
      requiredScopes: oauthRequiredScopes,
    };
  }

  return auth;
}

function validateResolvedAuthConfig(auth: AuthConfig): AuthConfig {
  if (!auth.oauth)
    return auth;

  resolveOAuthResourceSettings(auth.oauth);

  const verifyStrategy = auth.oauth.verifyStrategy ?? 'jwks';
  if (auth.oauth.clientSecret && !auth.oauth.clientId) {
    throw new Error('Config error: auth.oauth.clientId is required when auth.oauth.clientSecret is set');
  }

  if (verifyStrategy === 'introspect') {
    if (!auth.oauth.clientId) {
      throw new Error(
        'Config error: auth.oauth.clientId is required when auth.oauth.verifyStrategy is "introspect"',
      );
    }
    if (!auth.oauth.clientSecret) {
      throw new Error(
        'Config error: auth.oauth.clientSecret is required when auth.oauth.verifyStrategy is "introspect"',
      );
    }
  }

  return auth;
}

function parseEnvHostnameList(value: string | undefined): string[] | undefined {
  const hosts = value
    ?.split(',')
    .map(host => host.trim())
    .filter(Boolean);
  return hosts?.length ? hosts : undefined;
}

function parseEnvBoolean(value: string | undefined): boolean {
  return value?.toLowerCase() === 'true';
}

function parseOptionalEnvBoolean(value: string | undefined): boolean | undefined {
  if (value === undefined)
    return undefined;
  return parseEnvBoolean(value);
}

function parseEnvPositiveInteger(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value))
    return undefined;
  const parsed = Number(value);
  return parsed > 0 ? parsed : undefined;
}

function parseEnvNonNegativeIntegerOrZero(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value))
    return 0;
  return Number(value);
}

function parseEnvJwtClockSkewSeconds(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value))
    return undefined;
  const seconds = Number(value);
  if (!Number.isSafeInteger(seconds))
    throw new Error('Config error: BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS must be a non-negative safe integer');
  return seconds;
}

function parseOptionalVerifyStrategy(value: string | undefined): 'jwks' | 'introspect' | undefined {
  const normalized = normalizeOptionalString(value);
  if (!normalized)
    return undefined;
  if (normalized !== 'jwks' && normalized !== 'introspect')
    throw new Error(`Config error: auth.oauth.verifyStrategy must be "jwks" or "introspect", got ${JSON.stringify(normalized)}`);
  return normalized;
}

function validateOptionalString(value: string | undefined, name: string): string | undefined {
  if (value === undefined)
    return undefined;
  const normalized = normalizeOptionalString(value);
  if (!normalized)
    throw new Error(`Config error: ${name} must not be empty`);
  return normalized;
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized || undefined;
}
