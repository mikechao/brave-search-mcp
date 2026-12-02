import { describe, expect, it } from 'vitest';
import { resolveRuntimeConfig } from '../../src/config-loader.js';
import {
  OAUTH_FIXTURE_AUDIENCE,
  OAUTH_FIXTURE_ISSUER,
  OAUTH_FIXTURE_RESOURCE_URL,
} from '../helpers/oauth-fixtures.js';

describe('config-loader', () => {
  it('skips HTTP auth parsing in stdio mode and preserves caller identity and audit settings', () => {
    const config = resolveRuntimeConfig(
      {
        BRAVE_MCP_CALLER_ID: 'stdio-user',
        BRAVE_MCP_REQUIRE_AUTH: 'invalid',
        BRAVE_MCP_OAUTH_ISSUER: 'https://idp.example.com',
        BRAVE_MCP_OAUTH_VERIFY_STRATEGY: 'unsupported',
        BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS: '9007199254740992',
        BRAVE_MCP_AUDIT_LOG: 'true',
      },
      false,
    );

    expect(config.auth).toEqual({ callerId: 'stdio-user' });
    expect(config.audit.enabled).toBe(true);
  });

  it.each([
    ['true ', true],
    [' FALSE ', false],
  ] as const)('parses BRAVE_MCP_REQUIRE_AUTH=%j as %s', (value, expected) => {
    expect(resolveRuntimeConfig({ BRAVE_MCP_REQUIRE_AUTH: value }).auth.requireAuth).toBe(expected);
  });

  it.each(['', 'yes', '1'])('rejects invalid BRAVE_MCP_REQUIRE_AUTH=%j', value => {
    expect(() => resolveRuntimeConfig({ BRAVE_MCP_REQUIRE_AUTH: value })).toThrow(
      'BRAVE_MCP_REQUIRE_AUTH must be true or false',
    );
  });

  it('rejects an unrecognized HTTP auth mode', () => {
    expect(() => resolveRuntimeConfig({ BRAVE_MCP_AUTH_MODE: 'statc' })).toThrow(
      'BRAVE_MCP_AUTH_MODE must be auto or static',
    );
  });

  it('requires a configured key in static mode even when authentication was optional', () => {
    expect(() =>
      resolveRuntimeConfig({
        BRAVE_MCP_AUTH_MODE: 'static',
        BRAVE_MCP_REQUIRE_AUTH: 'false',
        BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER,
      }),
    ).toThrow('BRAVE_MCP_AUTH_MODE=static requires BRAVE_MCP_HTTP_API_KEY');
  });

  it.each([
    'BRAVE_MCP_OAUTH_ISSUER',
    'BRAVE_MCP_OAUTH_RESOURCE_URL',
    'BRAVE_MCP_OAUTH_REQUIRED_SCOPES',
  ])('rejects an explicitly blank %s before falling back', name => {
    for (const value of ['', ' \t ']) {
      expect(() => resolveRuntimeConfig({ [name]: value })).toThrow(`${name} must not be empty`);
      expect(() =>
        resolveRuntimeConfig({ [name]: value, BRAVE_MCP_HTTP_API_KEY: 'fixture-static-key' }),
      ).toThrow(`${name} must not be empty`);
    }
  });

  it('treats blank optional OAuth settings as unset', () => {
    expect(
      resolveRuntimeConfig({
        BRAVE_MCP_OAUTH_AUDIENCE: ' ',
        BRAVE_MCP_OAUTH_VERIFY_STRATEGY: '',
        BRAVE_MCP_OAUTH_CLIENT_ID: '',
        BRAVE_MCP_OAUTH_CLIENT_SECRET: '',
      }).auth,
    ).toEqual({});
  });

  it.each(['BRAVE_MCP_JWKS_URI', 'BRAVE_MCP_AUTH_AUDIENCE', 'BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS'])(
    'rejects removed %s with or without another HTTP auth mode',
    name => {
      for (const auth of [
        {},
        { BRAVE_MCP_HTTP_API_KEY: 'fixture-static-key' },
        {
          BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER,
          BRAVE_MCP_OAUTH_RESOURCE_URL: OAUTH_FIXTURE_RESOURCE_URL,
        },
      ]) {
        expect(() => resolveRuntimeConfig({ ...auth, [name]: '' })).toThrow(
          `standalone JWT authentication was removed. Unset ${name}`,
        );
      }
    },
  );

  it('uses guardrail defaults for malformed numeric values', () => {
    const featureConfig = resolveRuntimeConfig({
      BRAVE_MCP_REQUEST_LIMIT: '1oops',
      BRAVE_MCP_WINDOW_SECONDS: '2oops',
      BRAVE_MCP_COOLDOWN_SECONDS: '3oops',
      BRAVE_MCP_REQUIRE_JUSTIFICATION: 'true',
      ALLOWED_HOSTS: ' localhost,127.0.0.1 ,, ',
      ALLOWED_ORIGINS: ' browser.example.com,admin.example.com ,, ',
    });

    expect(featureConfig.guardrail).toEqual({
      requestLimit: undefined,
      windowSeconds: 0,
      cooldownSeconds: 0,
      requireJustification: true,
    });
    expect(featureConfig.server.allowedHosts).toEqual(['localhost', '127.0.0.1']);
    expect(featureConfig.server.allowedOrigins).toEqual([
      'browser.example.com',
      'admin.example.com',
    ]);
  });

  it.each(['introspect', 'jwt-introspect'])(
    'builds %s OAuth auth config without disturbing unrelated config',
    strategy => {
      const featureConfig = resolveRuntimeConfig({
        BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER,
        BRAVE_MCP_OAUTH_AUDIENCE: OAUTH_FIXTURE_AUDIENCE,
        BRAVE_MCP_OAUTH_RESOURCE_URL: OAUTH_FIXTURE_RESOURCE_URL,
        BRAVE_MCP_OAUTH_CLIENT_ID: 'oauth-client-123',
        BRAVE_MCP_OAUTH_CLIENT_SECRET: 'oauth-secret-123',
        BRAVE_MCP_OAUTH_VERIFY_STRATEGY: strategy,
        BRAVE_MCP_AUDIT_LOG: 'true',
      });

      expect(featureConfig.auth.oauth).toEqual({
        issuer: OAUTH_FIXTURE_ISSUER,
        audience: OAUTH_FIXTURE_AUDIENCE,
        resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
        clientId: 'oauth-client-123',
        clientSecret: 'oauth-secret-123',
        verifyStrategy: strategy,
      });
      expect(featureConfig.audit.enabled).toBe(true);
    },
  );

  it.each([
    [{}, 'clientId'],
    [{ BRAVE_MCP_OAUTH_CLIENT_ID: 'fixture-client' }, 'clientSecret'],
  ] as const)(
    'requires introspection credentials for jwt-introspect with %j',
    (credentials, missing) => {
      expect(() =>
        resolveRuntimeConfig({
          BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER,
          BRAVE_MCP_OAUTH_RESOURCE_URL: OAUTH_FIXTURE_RESOURCE_URL,
          BRAVE_MCP_OAUTH_VERIFY_STRATEGY: 'jwt-introspect',
          ...credentials,
        }),
      ).toThrow(
        `auth.oauth.${missing} is required when auth.oauth.verifyStrategy is "jwt-introspect"`,
      );
    },
  );

  it('reads OAuth resource discovery and scopes from env', () => {
    const env = {
      BRAVE_MCP_OAUTH_ISSUER: 'https://env-idp.example.com',
      BRAVE_MCP_OAUTH_RESOURCE_URL: 'https://env-search.example.com:443/mcp',
      BRAVE_MCP_OAUTH_AUDIENCE: 'https://env-search.example.com:443/mcp',
      BRAVE_MCP_OAUTH_REQUIRED_SCOPES: 'search:read, tools:list',
    };
    const featureConfig = resolveRuntimeConfig(env);
    expect(featureConfig.auth.oauth).toMatchObject({
      resourceUrl: env.BRAVE_MCP_OAUTH_RESOURCE_URL,
      audience: env.BRAVE_MCP_OAUTH_AUDIENCE,
      requiredScopes: ['search:read', 'tools:list'],
    });
  });

  it.each(['BRAVE_MCP_OAUTH_RESOURCE_URL', 'BRAVE_MCP_OAUTH_REQUIRED_SCOPES'])(
    'rejects an explicitly blank %s',
    variable => {
      for (const blank of ['', ' \t ']) {
        expect(() =>
          resolveRuntimeConfig({
            BRAVE_MCP_OAUTH_ISSUER: 'https://idp.example.com',
            [variable]: blank,
          }),
        ).toThrow(`${variable} must not be empty`);
      }
    },
  );

  it.each([
    {
      env: { BRAVE_MCP_OAUTH_RESOURCE_URL: 'http://search.example.com/mcp' },
      error: /must be an HTTPS URL/,
    },
    {
      env: { BRAVE_MCP_OAUTH_RESOURCE_URL: 'https://search.example.com/mcp/' },
      error: /must be an HTTPS URL/,
    },
    {
      env: { BRAVE_MCP_OAUTH_RESOURCE_URL: 'https://search.example.com/mcp?x=1' },
      error: /must be an HTTPS URL/,
    },
    { env: { BRAVE_MCP_OAUTH_REQUIRED_SCOPES: 'search:read' }, error: /requires the public HTTPS/ },
    {
      env: {
        BRAVE_MCP_OAUTH_RESOURCE_URL: OAUTH_FIXTURE_RESOURCE_URL,
        BRAVE_MCP_OAUTH_REQUIRED_SCOPES: 'search:read,,tools:list',
      },
      error: /valid OAuth scope tokens/,
    },
    {
      env: {
        BRAVE_MCP_OAUTH_RESOURCE_URL: OAUTH_FIXTURE_RESOURCE_URL,
        BRAVE_MCP_OAUTH_REQUIRED_SCOPES: 'search:read, offline_access',
      },
      error: /BRAVE_MCP_OAUTH_REQUIRED_SCOPES must not include offline_access/,
    },
    {
      env: {
        BRAVE_MCP_OAUTH_RESOURCE_URL: 'https://search.example.com/mcp',
        BRAVE_MCP_OAUTH_AUDIENCE: 'https://search.example.com/other',
      },
      error: /must match auth\.oauth\.resourceUrl/,
    },
  ])(
    'rejects OAuth resource or scope configuration that cannot enforce its audience',
    ({ env, error }) => {
      expect(() =>
        resolveRuntimeConfig({ BRAVE_MCP_OAUTH_ISSUER: 'https://idp.example.com', ...env }),
      ).toThrow(error);
    },
  );

  it('fails fast for invalid OAuth config combinations', () => {
    expect(() =>
      resolveRuntimeConfig({
        BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER,
        BRAVE_MCP_OAUTH_AUDIENCE: OAUTH_FIXTURE_AUDIENCE,
        BRAVE_MCP_OAUTH_RESOURCE_URL: OAUTH_FIXTURE_RESOURCE_URL,
        BRAVE_MCP_OAUTH_VERIFY_STRATEGY: 'introspect',
      }),
    ).toThrow(
      'Config error: auth.oauth.clientId is required when auth.oauth.verifyStrategy is "introspect"',
    );

    expect(() =>
      resolveRuntimeConfig({
        BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER,
        BRAVE_MCP_OAUTH_AUDIENCE: OAUTH_FIXTURE_AUDIENCE,
        BRAVE_MCP_OAUTH_RESOURCE_URL: OAUTH_FIXTURE_RESOURCE_URL,
        BRAVE_MCP_OAUTH_CLIENT_SECRET: 'orphaned-secret',
      }),
    ).toThrow('Config error: auth.oauth.clientId is required when auth.oauth.clientSecret is set');
  });
});
