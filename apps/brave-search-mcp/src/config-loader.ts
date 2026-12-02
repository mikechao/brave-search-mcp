import { resolveOAuthResourceSettings } from './auth/oauth-settings.js';

const REMOVED_JWT_SETTINGS = [
  'BRAVE_MCP_JWKS_URI',
  'BRAVE_MCP_AUTH_AUDIENCE',
  'BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS',
];

const OAUTH_VERIFY_STRATEGIES = ['jwks', 'introspect', 'jwt-introspect'] as const;
type OAuthVerifyStrategy = (typeof OAUTH_VERIFY_STRATEGIES)[number];

export interface AuthConfig {
  httpApiKey?: string;
  requireAuth?: boolean;
  callerId?: string;
  oauth?: {
    issuer: string;
    audience?: string;
    clientId?: string;
    clientSecret?: string;
    verifyStrategy?: OAuthVerifyStrategy;
    resourceUrl?: string;
    requiredScopes?: string[];
  };
}

export interface AuditConfig {
  enabled: boolean;
  logRaw: boolean;
  hmacSecret?: string;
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
    guardrail: {
      windowSeconds: 0,
      cooldownSeconds: 0,
      requireJustification: false,
    },
    server: {},
  };
}

export function resolveRuntimeConfig(
  env: NodeJS.ProcessEnv,
  isHttp: boolean = true,
): FeatureConfig {
  const auth = isHttp ? validateResolvedAuthConfig(buildHttpAuthConfigFromEnv(env)) : {};
  const callerId = normalizeOptionalString(env.BRAVE_MCP_CALLER_ID);
  if (callerId) auth.callerId = callerId;

  return {
    auth,
    audit: {
      enabled: parseEnvBoolean(env.BRAVE_MCP_AUDIT_LOG),
      logRaw: parseEnvBoolean(env.BRAVE_MCP_AUDIT_LOG_RAW),
      hmacSecret: normalizeOptionalString(env.BRAVE_MCP_AUDIT_HMAC_SECRET),
    },
    guardrail: {
      requestLimit: parseEnvPositiveInteger(env.BRAVE_MCP_REQUEST_LIMIT),
      windowSeconds: parseEnvNonNegativeIntegerOrZero(env.BRAVE_MCP_WINDOW_SECONDS),
      cooldownSeconds: parseEnvNonNegativeIntegerOrZero(env.BRAVE_MCP_COOLDOWN_SECONDS),
      requireJustification: parseEnvBoolean(env.BRAVE_MCP_REQUIRE_JUSTIFICATION),
    },
    server: resolveHttpServerConfig(env),
  };
}

export function resolveHttpServerConfig(env: NodeJS.ProcessEnv): ServerFeatureConfig {
  return {
    allowedHosts: parseEnvHostnameList(env.ALLOWED_HOSTS),
    allowedOrigins:
      env.ALLOWED_ORIGINS?.trim() === '[]' ? [] : parseEnvHostnameList(env.ALLOWED_ORIGINS),
  };
}

export function validateTransportGuardrailConfig(
  guardrail: GuardrailConfigResolved,
  isHttp: boolean,
): void {
  if (isHttp && guardrail.requestLimit !== undefined)
    throw new Error('Config error: BRAVE_MCP_REQUEST_LIMIT is supported only in stdio mode');
}

function buildHttpAuthConfigFromEnv(env: NodeJS.ProcessEnv): AuthConfig {
  const removedSettings = REMOVED_JWT_SETTINGS.filter(name => env[name] !== undefined);
  if (removedSettings.length) {
    throw new Error(
      `Config error: standalone JWT authentication was removed. Unset ${removedSettings.join(', ')} and configure OAuth or a static bearer key if authentication is required`,
    );
  }

  const auth: AuthConfig = {};
  const httpApiKey = env.BRAVE_MCP_HTTP_API_KEY;
  const requireAuth = parseRequireAuth(env.BRAVE_MCP_REQUIRE_AUTH);
  const mode = env.BRAVE_MCP_AUTH_MODE?.trim().toLowerCase();
  if (mode !== undefined && mode !== 'auto' && mode !== 'static')
    throw new Error('Config error: BRAVE_MCP_AUTH_MODE must be auto or static');
  if (mode === 'static') {
    if (httpApiKey === undefined)
      throw new Error('Config error: BRAVE_MCP_AUTH_MODE=static requires BRAVE_MCP_HTTP_API_KEY');
    return { httpApiKey, requireAuth: true };
  }

  const oauthIssuer = validateOptionalString(env.BRAVE_MCP_OAUTH_ISSUER, 'BRAVE_MCP_OAUTH_ISSUER');
  const oauthAudience = normalizeOptionalString(env.BRAVE_MCP_OAUTH_AUDIENCE);
  const oauthClientId = env.BRAVE_MCP_OAUTH_CLIENT_ID || undefined;
  const oauthClientSecret = env.BRAVE_MCP_OAUTH_CLIENT_SECRET || undefined;
  const oauthVerifyStrategy = parseOptionalVerifyStrategy(env.BRAVE_MCP_OAUTH_VERIFY_STRATEGY);
  const oauthResourceUrl = validateOptionalString(
    env.BRAVE_MCP_OAUTH_RESOURCE_URL,
    'BRAVE_MCP_OAUTH_RESOURCE_URL',
  );
  const oauthRequiredScopes = validateOptionalString(
    env.BRAVE_MCP_OAUTH_REQUIRED_SCOPES,
    'BRAVE_MCP_OAUTH_REQUIRED_SCOPES',
  )
    ?.split(',')
    .map(scope => scope.trim());

  if (httpApiKey !== undefined) auth.httpApiKey = httpApiKey;
  if (requireAuth !== undefined) auth.requireAuth = requireAuth;
  if (
    oauthIssuer ||
    oauthAudience ||
    oauthClientId ||
    oauthClientSecret ||
    oauthVerifyStrategy ||
    oauthResourceUrl ||
    oauthRequiredScopes
  ) {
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
  if (!auth.oauth) return auth;

  resolveOAuthResourceSettings(auth.oauth);

  const verifyStrategy = auth.oauth.verifyStrategy ?? 'jwks';
  if (auth.oauth.clientSecret && !auth.oauth.clientId) {
    throw new Error(
      'Config error: auth.oauth.clientId is required when auth.oauth.clientSecret is set',
    );
  }

  if (verifyStrategy !== 'jwks') {
    if (!auth.oauth.clientId) {
      throw new Error(
        `Config error: auth.oauth.clientId is required when auth.oauth.verifyStrategy is "${verifyStrategy}"`,
      );
    }
    if (!auth.oauth.clientSecret) {
      throw new Error(
        `Config error: auth.oauth.clientSecret is required when auth.oauth.verifyStrategy is "${verifyStrategy}"`,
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

function parseRequireAuth(value: string | undefined): boolean | undefined {
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (normalized !== 'true' && normalized !== 'false')
    throw new Error('Config error: BRAVE_MCP_REQUIRE_AUTH must be true or false');
  return normalized === 'true';
}

function parseEnvPositiveInteger(value: string | undefined): number | undefined {
  if (!value || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return parsed > 0 ? parsed : undefined;
}

function parseEnvNonNegativeIntegerOrZero(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value)) return 0;
  return Number(value);
}

function parseOptionalVerifyStrategy(value: string | undefined): OAuthVerifyStrategy | undefined {
  const normalized = normalizeOptionalString(value);
  if (!normalized) return undefined;
  const strategy = OAUTH_VERIFY_STRATEGIES.find(strategy => strategy === normalized);
  if (!strategy)
    throw new Error(
      `Config error: auth.oauth.verifyStrategy must be "jwks", "introspect", or "jwt-introspect", got ${JSON.stringify(normalized)}`,
    );
  return strategy;
}

function validateOptionalString(value: string | undefined, name: string): string | undefined {
  if (value === undefined) return undefined;
  const normalized = normalizeOptionalString(value);
  if (!normalized) throw new Error(`Config error: ${name} must not be empty`);
  return normalized;
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized || undefined;
}
