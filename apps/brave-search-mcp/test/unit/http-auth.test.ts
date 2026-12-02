import type { HttpBindings } from '@hono/node-server';
import type {
  OAuthClientProvider,
  OAuthDiscoveryState,
  StoredOAuthTokens,
} from '@modelcontextprotocol/client';
import type { BraveSearch } from 'brave-search';
import type { StartServerOptions } from '../../src/server-utils.js';
import { Buffer } from 'node:buffer';
import { createHash, generateKeyPairSync } from 'node:crypto';
import process from 'node:process';
import { serve } from '@hono/node-server';
import {
  Client,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultFeatureConfig } from '../../src/config-loader.js';
import { createHttpHandler } from '../../src/http-handler.js';
import { BraveMcpServer } from '../../src/server.js';
import { startStreamableHttpServer } from '../../src/server-utils.js';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import { AuditLoggingInterceptor } from '../../src/tools/AuditLoggingInterceptor.js';
import { createJwtFixtureToken, jwtFixtureJwks } from '../helpers/jwt-fixtures.js';
import {
  buildOAuthAuthorizationServerMetadata,
  buildOAuthIntrospectionResponse,
  createOAuthAccessToken,
  OAUTH_FIXTURE_AUDIENCE,
  OAUTH_FIXTURE_DISCOVERY_PATH,
  OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
  OAUTH_FIXTURE_ISSUER,
  OAUTH_FIXTURE_JWKS_URI,
  OAUTH_FIXTURE_OIDC_DISCOVERY_PATH,
} from '../helpers/oauth-fixtures.js';
import { createMockBraveSearch } from '../mocks/index.js';

vi.mock('@hono/node-server', () => ({ serve: vi.fn() }));

const mcpUrl = new URL('https://mcp.example.com/mcp');
const browserOrigin = 'https://browser.example.com';
const metadataUrl = new URL('/.well-known/oauth-protected-resource', mcpUrl);
const canonicalMetadataUrl = new URL(`${metadataUrl.pathname}/mcp`, mcpUrl);
const canonicalOAuth = { issuer: OAUTH_FIXTURE_ISSUER, resourceUrl: mcpUrl.href };
const oauth = { ...canonicalOAuth, audience: OAUTH_FIXTURE_AUDIENCE };
const oauthIntrospection = {
  ...oauth,
  verifyStrategy: 'introspect' as const,
  clientId: 'fixture-client',
  clientSecret: 'fixture-secret',
};
const httpApiKey = 'fixture-http-key';

describe('authentication on /mcp', () => {
  let braveSearch: ReturnType<typeof createMockBraveSearch>;
  const jwks = vi.fn<() => Promise<Response>>();
  const introspect = vi.fn<(token: string | null) => Promise<Response>>();

  beforeEach(() => {
    braveSearch = createMockBraveSearch();
    jwks.mockReset().mockImplementation(async () => Response.json(jwtFixtureJwks));
    introspect
      .mockReset()
      .mockImplementation(async () => Response.json(buildOAuthIntrospectionResponse()));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`)
          return Response.json(buildOAuthAuthorizationServerMetadata());
        if (url === OAUTH_FIXTURE_JWKS_URI) return jwks();
        if (url === OAUTH_FIXTURE_INTROSPECTION_ENDPOINT)
          return introspect(new URLSearchParams(String(init?.body)).get('token'));
        throw new Error(`Unexpected fixture request to ${url}`);
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function startHttp(auth?: StartServerOptions['auth']) {
    const config = createDefaultFeatureConfig();
    config.audit.enabled = true;
    let fetchRequest!: (request: Request) => Response | Promise<Response>;
    vi.mocked(serve).mockImplementationOnce((options, onListen) => {
      fetchRequest = async request => {
        const response = await options.fetch(request, {} as HttpBindings);
        if (!(response instanceof Response))
          throw new TypeError('Expected a Web Response from the HTTP server');
        return response;
      };
      onListen?.({ address: '127.0.0.1', family: 'IPv4', port: 3001 });
      return {} as ReturnType<typeof serve>;
    });
    const existingSigint = process.listeners('SIGINT');
    const existingSigterm = process.listeners('SIGTERM');
    await startStreamableHttpServer(
      () =>
        new BraveMcpServer(
          'fixture-brave-key',
          false,
          braveSearch as unknown as BraveSearch,
          config,
        ).serverInstance,
      {
        allowedHosts: [mcpUrl.hostname],
        allowedOrigins: [new URL(browserOrigin).hostname],
        auth,
      },
    );
    for (const listener of process
      .listeners('SIGINT')
      .filter(listener => !existingSigint.includes(listener)))
      process.removeListener('SIGINT', listener);
    for (const listener of process
      .listeners('SIGTERM')
      .filter(listener => !existingSigterm.includes(listener)))
      process.removeListener('SIGTERM', listener);
    return fetchRequest;
  }

  function requestHeaders(authorization?: string) {
    const headers = new Headers({ Host: mcpUrl.host, Origin: browserOrigin });
    if (authorization) headers.set('Authorization', authorization);
    return headers;
  }

  async function callSearch(
    fetchRequest: Awaited<ReturnType<typeof startHttp>>,
    authorization?: string,
    query = 'fixture query',
  ) {
    const client = new Client(
      { name: 'http-auth-test', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    const transport = new StreamableHTTPClientTransport(mcpUrl, {
      requestInit: { headers: requestHeaders(authorization) },
      fetch: async (url, init) => fetchRequest(new Request(url, init)),
    });
    try {
      await client.connect(transport);
      return await client.callTool({ name: TOOL_NAMES.web, arguments: { query } });
    } finally {
      await client.close();
    }
  }

  it('allows anonymous requests when HTTP auth is unconfigured', async () => {
    const audit = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp();

    await expect(callSearch(fetchRequest)).resolves.not.toMatchObject({ isError: true });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(expect.stringContaining('"authSource":"none"'));
  });

  it('enforces a configured static key independently of the startup requirement', async () => {
    const audit = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ httpApiKey, requireAuth: false });

    await expect(callSearch(fetchRequest)).rejects.toMatchObject({ status: 401 });
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
    await expect(callSearch(fetchRequest, `bearer   ${httpApiKey}`)).resolves.not.toMatchObject({
      isError: true,
    });

    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(expect.stringContaining('"callerId":"http-api-key"'));
    const auditOutput = audit.mock.calls.map(([entry]) => String(entry)).join('');
    expect(auditOutput).not.toContain(createHash('sha256').update(httpApiKey).digest('hex'));
  });

  it('selects OAuth over static keys without falling back', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ oauth, httpApiKey });
    const oauthToken = await createOAuthAccessToken();
    const jwtToken = await createJwtFixtureToken();

    for (const credential of [jwtToken, httpApiKey])
      await expect(callSearch(fetchRequest, `Bearer ${credential}`)).rejects.toMatchObject({
        status: 401,
      });
    expect(braveSearch.webSearch).not.toHaveBeenCalled();

    await expect(callSearch(fetchRequest, `Bearer ${oauthToken}`)).resolves.not.toMatchObject({
      isError: true,
    });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('logs fixed reasons for missing and rejected static credentials', async () => {
    const fetchRequest = await startHttp({ httpApiKey });
    const send = (authorization?: string) =>
      fetchRequest(
        new Request(mcpUrl, {
          method: 'POST',
          headers: requestHeaders(authorization),
        }),
      );

    expect((await send()).status).toBe(401);
    expect((await send('Basic fixture-malformed-credential')).status).toBe(401);
    expect((await send('Bearer fixture-incorrect-key')).status).toBe(401);

    const event = { event: 'mcp_auth_failure', authSource: 'http-api-key', status: 401 };
    expect(vi.mocked(console.info).mock.calls).toEqual([
      [JSON.stringify({ ...event, reason: 'missing_authorization' })],
    ]);
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      [JSON.stringify({ ...event, reason: 'malformed_authorization' })],
      [JSON.stringify({ ...event, reason: 'static_key_mismatch' })],
    ]);
  });

  it('logs which OAuth verification step failed without logging credentials or provider errors', async () => {
    const fetchRequest = await startHttp({
      oauth: {
        ...oauthIntrospection,
        verifyStrategy: 'jwt-introspect',
        requiredScopes: ['search:read'],
      },
    });
    const send = (token: string) =>
      fetchRequest(
        new Request(mcpUrl, {
          method: 'POST',
          headers: requestHeaders(`Bearer ${token}`),
        }),
      );
    const validToken = await createOAuthAccessToken();

    expect((await send('fixture-invalid-jwt')).status).toBe(401);
    const wrongIssuer = await createOAuthAccessToken({
      issuer: 'https://other-issuer.example.test',
    });
    expect((await send(wrongIssuer)).status).toBe(401);
    const wrongAudience = await createOAuthAccessToken({
      audience: 'https://other-resource.example.test/mcp',
    });
    expect((await send(wrongAudience)).status).toBe(401);
    expect(introspect).not.toHaveBeenCalled();

    introspect.mockResolvedValueOnce(Response.json({ active: false }));
    const inactive = await send(validToken);
    expect(inactive.status).toBe(401);
    await expect(inactive.json()).resolves.toEqual({
      error: 'invalid_token',
      error_description: 'Invalid bearer token',
    });

    introspect.mockResolvedValueOnce(
      Response.json(buildOAuthIntrospectionResponse({ scope: 'tools:list' })),
    );
    expect((await send(validToken)).status).toBe(403);

    introspect.mockRejectedValueOnce(
      new Error(`Provider error for ${validToken} using ${oauthIntrospection.clientSecret}`),
    );
    const failure = await send(validToken);
    expect(failure.status).toBe(500);
    await expect(failure.json()).resolves.toEqual({
      error: 'server_error',
      error_description: 'Internal Server Error',
    });

    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await expect(callSearch(fetchRequest, `Bearer ${validToken}`)).resolves.not.toMatchObject({
      isError: true,
    });

    const event = { event: 'mcp_auth_failure', authSource: 'oauth' };
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      [JSON.stringify({ ...event, status: 401, reason: 'jwt_rejected' })],
      [JSON.stringify({ ...event, status: 401, reason: 'jwt_issuer_mismatch' })],
      [JSON.stringify({ ...event, status: 401, reason: 'jwt_audience_mismatch' })],
      [JSON.stringify({ ...event, status: 401, reason: 'introspection_inactive' })],
      [JSON.stringify({ ...event, status: 403, reason: 'insufficient_scope' })],
      [JSON.stringify({ ...event, status: 500, reason: 'verification_error' })],
    ]);
    expect(console.info).not.toHaveBeenCalled();
  });

  it('rejects sender-constrained OAuth JWTs', async () => {
    const fetchRequest = await startHttp({ oauth });
    for (const method of ['jkt', 'x5t#S256']) {
      const token = await createOAuthAccessToken({ cnf: { [method]: 'fixture-thumbprint' } });
      await expect(callSearch(fetchRequest, `Bearer ${token}`)).rejects.toMatchObject({
        status: 401,
      });
    }
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('rejects non-signing algorithms before refreshing the OAuth keys', async () => {
    const encryptionKey = { ...jwtFixtureJwks.keys[0], alg: 'RSA-OAEP', kid: 'encryption-key' };
    delete encryptionKey.use;
    jwks.mockImplementation(async () =>
      Response.json({ keys: [...jwtFixtureJwks.keys, encryptionKey] }),
    );
    const fetchRequest = await startHttp({ oauth });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001);
    const header = Buffer.from(JSON.stringify({ alg: 'RSA-OAEP', kid: 'encryption-key' })).toString(
      'base64url',
    );
    const token = `${header}.e30.AA`;
    await expect(callSearch(fetchRequest, `Bearer ${token}`)).rejects.toMatchObject({
      status: 401,
    });
    expect(jwks).toHaveBeenCalledOnce();
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it.each([
    {
      fixture: 'a usable key alongside Ed448',
      keys: () => [
        ...jwtFixtureJwks.keys,
        {
          ...generateKeyPairSync('ed448').publicKey.export({ format: 'jwk' }),
          alg: 'EdDSA',
          use: 'sig',
        },
      ],
    },
    {
      fixture: 'a usable key alongside undersized RSA',
      keys: () => [
        ...jwtFixtureJwks.keys,
        {
          ...generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({
            format: 'jwk',
          }),
          alg: 'RS256',
        },
      ],
      error: 'RSA signing key shorter than 2048 bits',
    },
    ...(
      [
        ['an empty algorithm', { alg: '' }],
        ['a null algorithm', { alg: null }],
        ['a numeric algorithm', { alg: 0 }],
        ['an algorithm with whitespace', { alg: 'RS256 ' }],
        ['a non-ASCII algorithm', { alg: 'RŚ256' }],
        ['a private RSA member', { p: 'AQ' }],
        ['a malformed RSA modulus', { n: `!${jwtFixtureJwks.keys[0].n}` }],
        ['missing RSA exponent material', { e: undefined }],
      ] as const
    ).map(([fixture, fields]) => ({
      fixture,
      keys: () => [...jwtFixtureJwks.keys, { ...jwtFixtureJwks.keys[0], ...fields }],
      error: 'must contain importable public signing keys',
    })),
    {
      fixture: 'an empty key set',
      keys: () => [],
      error: 'must contain importable public signing keys',
    },
  ])(
    'applies the same OAuth JWKS policy at startup and refresh for $fixture',
    async ({ keys, error }) => {
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const data = { keys: keys() };
      const now = Date.now();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(now);
      const token = await createOAuthAccessToken({ expiresAt: Math.ceil(now / 1000) + 1_200 });

      jwks.mockImplementationOnce(async () => Response.json(data));
      if (error) {
        await expect(createHttpHandler(vi.fn(), { auth: { oauth } })).rejects.toThrow(error);
      } else {
        const fromStartup = await startHttp({ oauth });
        await expect(callSearch(fromStartup, `Bearer ${token}`)).resolves.not.toMatchObject({
          isError: true,
        });
      }

      const fromRefresh = await startHttp({ oauth });
      jwks.mockImplementationOnce(async () => Response.json(data));
      vi.setSystemTime(now + 599_999);
      await expect(callSearch(fromRefresh, `Bearer ${token}`)).resolves.not.toMatchObject({
        isError: true,
      });
      expect(jwks).toHaveBeenCalledTimes(2);

      vi.setSystemTime(now + 600_000);
      if (error) {
        const response = await fromRefresh(
          new Request(mcpUrl, {
            method: 'POST',
            headers: requestHeaders(`Bearer ${token}`),
          }),
        );
        expect(response.status).toBe(500);
        expect(response.headers.has('www-authenticate')).toBe(false);
        await expect(response.json()).resolves.toEqual({
          error: 'server_error',
          error_description: 'Internal Server Error',
        });
        await expect(callSearch(fromRefresh, `Bearer ${token}`)).resolves.not.toMatchObject({
          isError: true,
        });
        expect(jwks).toHaveBeenCalledTimes(4);
      } else {
        await expect(callSearch(fromRefresh, `Bearer ${token}`)).resolves.not.toMatchObject({
          isError: true,
        });
        expect(jwks).toHaveBeenCalledTimes(3);
      }
    },
  );

  it('serves OAuth discovery and browser preflight without credentials', async () => {
    const fetchRequest = await startHttp({ oauth });
    const discovery = await fetchRequest(new Request(metadataUrl, { headers: requestHeaders() }));
    expect(discovery.status).toBe(200);
    await expect(discovery.json()).resolves.toMatchObject({
      resource: mcpUrl.href,
      authorization_servers: [OAUTH_FIXTURE_ISSUER],
    });
    expect(
      (await fetchRequest(new Request(canonicalMetadataUrl, { headers: requestHeaders() }))).status,
    ).toBe(200);

    const headers = requestHeaders();
    headers.set('Access-Control-Request-Method', 'POST');
    headers.set('Access-Control-Request-Headers', 'authorization');
    const preflight = await fetchRequest(new Request(mcpUrl, { method: 'OPTIONS', headers }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-headers')?.toLowerCase()).toContain(
      'authorization',
    );
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('uses a configured HTTPS audience for discovery behind a plain HTTP listener', async () => {
    const fetchRequest = await startHttp({
      oauth: { issuer: OAUTH_FIXTURE_ISSUER, audience: mcpUrl.href },
    });
    const backend = 'http://127.0.0.1:3001';
    const headers = requestHeaders();
    headers.set('X-Forwarded-Proto', 'http');
    headers.set('X-Forwarded-Host', 'internal.example');
    const challenge = await fetchRequest(
      new Request(new URL('/mcp', backend), { method: 'POST', headers }),
    );
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get('www-authenticate')).toContain(
      `resource_metadata="${canonicalMetadataUrl.href}"`,
    );
    for (const path of [metadataUrl.pathname, canonicalMetadataUrl.pathname]) {
      const discovery = await fetchRequest(new Request(new URL(path, backend), { headers }));
      expect(discovery.status).toBe(200);
      await expect(discovery.json()).resolves.toMatchObject({ resource: mcpUrl.href });
    }
  });

  it('checks Host on discovery and Origin on MCP before handling preflight', async () => {
    const fetchRequest = await startHttp({ oauth: canonicalOAuth });
    for (const url of [mcpUrl, metadataUrl, canonicalMetadataUrl]) {
      const response = await fetchRequest(
        new Request(url, {
          method: 'OPTIONS',
          headers: { Host: 'untrusted.example.com', Origin: browserOrigin },
        }),
      );
      expect(response.status).toBe(403);
      expect(response.headers.has('access-control-allow-origin')).toBe(false);
    }

    const headers = { Host: mcpUrl.host, Origin: 'https://untrusted.example.com' };
    const preflight = await fetchRequest(new Request(mcpUrl, { method: 'OPTIONS', headers }));
    expect(preflight.status).toBe(403);
    expect(preflight.headers.has('access-control-allow-origin')).toBe(false);
    const discovery = await fetchRequest(new Request(canonicalMetadataUrl, { headers }));
    expect(discovery.status).toBe(200);
    expect(discovery.headers.get('access-control-allow-origin')).toBe('*');
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('publishes identical canonical protected-resource documents through a proxy', async () => {
    const fetchRequest = await startHttp({
      oauth: { ...canonicalOAuth, requiredScopes: ['search:read'] },
    });
    const headers = requestHeaders();
    headers.set('Forwarded', 'proto=http;host=internal.example');
    const proxyUrl = (path: string) => new URL(path, 'http://127.0.0.1:3001');
    for (const path of [metadataUrl.pathname, canonicalMetadataUrl.pathname]) {
      const response = await fetchRequest(new Request(proxyUrl(path), { headers }));
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      await expect(response.json()).resolves.toEqual({
        resource: mcpUrl.href,
        authorization_servers: [OAUTH_FIXTURE_ISSUER],
        scopes_supported: ['search:read'],
      });
    }
    const preflight = await fetchRequest(
      new Request(proxyUrl(canonicalMetadataUrl.pathname), { method: 'OPTIONS', headers }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS');
    expect(
      (
        await fetchRequest(
          new Request(proxyUrl('/.well-known/oauth-authorization-server'), { headers }),
        )
      ).status,
    ).toBe(404);

    const challenge = await fetchRequest(
      new Request(proxyUrl('/mcp'), { method: 'POST', headers }),
    );
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get('www-authenticate')).toContain(
      `resource_metadata="${canonicalMetadataUrl.href}"`,
    );
  });

  it('serves both canonical metadata paths for an IPv6 loopback issuer', async () => {
    const issuer = 'http://[::1]:4020';
    const fetchFixture = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === issuer + OAUTH_FIXTURE_DISCOVERY_PATH)
        return Response.json(buildOAuthAuthorizationServerMetadata({ issuer }));
      return fetchFixture(input, init);
    });

    const fetchRequest = await startHttp({ oauth: { ...canonicalOAuth, issuer } });
    const challenge = await fetchRequest(
      new Request(mcpUrl, { method: 'POST', headers: requestHeaders() }),
    );
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get('www-authenticate')).toContain(
      `resource_metadata="${canonicalMetadataUrl.href}"`,
    );

    for (const url of [metadataUrl, canonicalMetadataUrl]) {
      const response = await fetchRequest(new Request(url, { headers: requestHeaders() }));
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        resource: mcpUrl.href,
        authorization_servers: [issuer],
      });
    }
  });

  it('validates JWT resource and expiry before enforcing optional scopes', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({
      oauth: { ...canonicalOAuth, requiredScopes: ['search:read', 'tools:list'] },
    });
    const respond = async (token: string) =>
      fetchRequest(
        new Request(mcpUrl, { method: 'POST', headers: requestHeaders(`Bearer ${token}`) }),
      );
    for (const claims of [
      { audience: 'https://mcp.example.com/other', scope: '' },
      { audience: mcpUrl.href, issuer: 'https://other-issuer.example.com', scope: '' },
      { audience: mcpUrl.href, expiresAt: Math.floor(Date.now() / 1000) - 60, scope: '' },
    ]) {
      const rejected = await respond(await createOAuthAccessToken(claims));
      expect(rejected.status).toBe(401);
      await expect(rejected.json()).resolves.toMatchObject({ error: 'invalid_token' });
    }

    const insufficient = await respond(
      await createOAuthAccessToken({ audience: mcpUrl.href, scope: 'search:read' }),
    );
    expect(insufficient.status).toBe(403);
    expect(insufficient.headers.get('www-authenticate')).toContain(
      'scope="search:read tools:list"',
    );
    expect(insufficient.headers.get('www-authenticate')).toContain(
      `resource_metadata="${canonicalMetadataUrl.href}"`,
    );
    expect(insufficient.headers.get('access-control-expose-headers')?.toLowerCase()).toContain(
      'www-authenticate',
    );
    await expect(insufficient.json()).resolves.toMatchObject({ error: 'insufficient_scope' });
    expect(braveSearch.webSearch).not.toHaveBeenCalled();

    const token = await createOAuthAccessToken({
      audience: ['https://mcp.example.com/other', mcpUrl.href],
    });
    await expect(callSearch(fetchRequest, `Bearer ${token}`)).resolves.not.toMatchObject({
      isError: true,
    });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('uses the configured opaque audience with canonical discovery and leaves scopes optional by default', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const audience = 'urn:brave:search-mcp';
    const fetchRequest = await startHttp({ oauth: { ...canonicalOAuth, audience } });
    const metadata = await fetchRequest(
      new Request(canonicalMetadataUrl, { headers: requestHeaders() }),
    );
    await expect(metadata.json()).resolves.not.toHaveProperty('scopes_supported');

    const otherToken = await createOAuthAccessToken({ audience: mcpUrl.href, scope: '' });
    await expect(callSearch(fetchRequest, `Bearer ${otherToken}`)).rejects.toMatchObject({
      status: 401,
    });
    const token = await createOAuthAccessToken({ audience, scope: '' });
    await expect(callSearch(fetchRequest, `Bearer ${token}`)).resolves.not.toMatchObject({
      isError: true,
    });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it.each(['jwks', 'introspect'] as const)(
    'accepts the configured default-port audience and canonical URL in %s mode',
    async strategy => {
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const configuredUrl = 'https://mcp.example.com:443/mcp';
      const settings = { ...canonicalOAuth, resourceUrl: configuredUrl, audience: configuredUrl };
      const fetchRequest = await startHttp({
        oauth: strategy === 'jwks' ? settings : { ...oauthIntrospection, ...settings },
      });
      const discovery = await fetchRequest(
        new Request(canonicalMetadataUrl, { headers: requestHeaders() }),
      );
      expect(discovery.status).toBe(200);
      await expect(discovery.json()).resolves.toMatchObject({ resource: mcpUrl.href });

      for (const audience of [configuredUrl, mcpUrl.href]) {
        let token = 'fixture-active-token';
        if (strategy === 'jwks') token = await createOAuthAccessToken({ audience });
        else
          introspect.mockImplementation(async () =>
            Response.json(buildOAuthIntrospectionResponse({ audience })),
          );
        await expect(callSearch(fetchRequest, `Bearer ${token}`)).resolves.not.toMatchObject({
          isError: true,
        });
      }
      expect(braveSearch.webSearch).toHaveBeenCalledTimes(2);
    },
  );

  it('serves canonical discovery for introspection providers with only client credentials', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fixtureFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_DISCOVERY_PATH) {
        return Response.json({
          issuer: OAUTH_FIXTURE_ISSUER,
          token_endpoint: new URL('/token', OAUTH_FIXTURE_ISSUER).href,
          introspection_endpoint: OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
          grant_types_supported: ['client_credentials'],
        });
      }
      return fixtureFetch(input, init);
    });
    const fetchRequest = await startHttp({
      oauth: { ...oauthIntrospection, resourceUrl: mcpUrl.href },
    });
    const discovery = await fetchRequest(
      new Request(canonicalMetadataUrl, { headers: requestHeaders() }),
    );
    expect(discovery.status).toBe(200);
    await expect(discovery.json()).resolves.toEqual({
      resource: mcpUrl.href,
      authorization_servers: [OAUTH_FIXTURE_ISSUER],
    });
    await expect(
      callSearch(fetchRequest, 'Bearer fixture-active-token'),
    ).resolves.not.toMatchObject({ isError: true });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('enforces scopes with an explicitly configured opaque audience', async () => {
    const fetchRequest = await startHttp({ oauth: { ...oauth, requiredScopes: ['search:read'] } });
    const response = await fetchRequest(new Request(metadataUrl, { headers: requestHeaders() }));
    await expect(response.json()).resolves.toMatchObject({
      resource: mcpUrl.href,
      scopes_supported: ['search:read'],
    });
    const token = await createOAuthAccessToken({ scope: '' });
    const challenge = await fetchRequest(
      new Request(mcpUrl, { method: 'POST', headers: requestHeaders(`Bearer ${token}`) }),
    );
    expect(challenge.status).toBe(403);
    expect(challenge.headers.get('www-authenticate')).toContain(
      `resource_metadata="${canonicalMetadataUrl.href}"`,
    );
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('enforces the expected audience when no OAuth scopes are required', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ oauth });
    const wrongAudienceToken = await createOAuthAccessToken({
      audience: 'other-service',
      scope: '',
    });
    await expect(callSearch(fetchRequest, `Bearer ${wrongAudienceToken}`)).rejects.toMatchObject({
      status: 401,
    });
    const validToken = await createOAuthAccessToken({ scope: '' });
    await expect(callSearch(fetchRequest, `Bearer ${validToken}`)).resolves.not.toMatchObject({
      isError: true,
    });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('requires an access-token type on OAuth JWTs even when no scopes are required', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ oauth });
    for (const typ of [undefined, 'JWT']) {
      const token = await createJwtFixtureToken({
        typ,
        issuer: OAUTH_FIXTURE_ISSUER,
        audience: OAUTH_FIXTURE_AUDIENCE,
      });
      await expect(callSearch(fetchRequest, `Bearer ${token}`)).rejects.toMatchObject({
        status: 401,
      });
    }
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
    for (const typ of ['at+jwt', 'application/at+JWT']) {
      const token = await createOAuthAccessToken({ typ, scope: '' });
      await expect(callSearch(fetchRequest, `Bearer ${token}`)).resolves.not.toMatchObject({
        isError: true,
      });
    }
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(2);
  });

  it('binds introspected tokens to the canonical resource and checks issuer and expiry before scopes', async () => {
    const audit = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fixtureFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_DISCOVERY_PATH)
        return new Response(null, { status: 404 });
      if (url === OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_OIDC_DISCOVERY_PATH)
        return Response.json(buildOAuthAuthorizationServerMetadata());
      return fixtureFetch(input, init);
    });
    const fetchRequest = await startHttp({
      oauth: {
        ...oauthIntrospection,
        ...canonicalOAuth,
        audience: undefined,
        requiredScopes: ['search:read'],
      },
    });
    const headers = requestHeaders('Bearer fixture-active-token');
    for (const claims of [
      { audience: 'https://mcp.example.com/other', scope: '' },
      { audience: mcpUrl.href, issuer: 'https://other-issuer.example.com', scope: '' },
      { audience: mcpUrl.href, exp: Math.floor(Date.now() / 1000) - 60, scope: '' },
    ]) {
      introspect.mockImplementationOnce(async () =>
        Response.json(buildOAuthIntrospectionResponse(claims)),
      );
      const rejected = await fetchRequest(new Request(mcpUrl, { method: 'POST', headers }));
      expect(rejected.status).toBe(401);
    }
    introspect.mockImplementationOnce(async () =>
      Response.json(buildOAuthIntrospectionResponse({ audience: mcpUrl.href, scope: '' })),
    );
    expect((await fetchRequest(new Request(mcpUrl, { method: 'POST', headers }))).status).toBe(403);
    expect(braveSearch.webSearch).not.toHaveBeenCalled();

    introspect.mockImplementation(async () =>
      Response.json(
        buildOAuthIntrospectionResponse({
          audience: ['another-resource', mcpUrl.href],
          issuer: OAUTH_FIXTURE_ISSUER,
        }),
      ),
    );
    await expect(
      callSearch(fetchRequest, 'Bearer fixture-active-token'),
    ).resolves.not.toMatchObject({ isError: true });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);

    for (const [claims, callerId] of [
      [{ client_id: 'fixture-machine-client' }, 'fixture-machine-client'],
      [{}, 'oauth-introspection'],
    ] as const) {
      introspect.mockImplementation(async () =>
        Response.json({
          ...buildOAuthIntrospectionResponse({ audience: mcpUrl.href, subject: null }),
          ...claims,
        }),
      );
      await expect(
        callSearch(fetchRequest, 'Bearer fixture-active-token'),
      ).resolves.not.toMatchObject({ isError: true });
      expect(audit).toHaveBeenCalledWith(expect.stringContaining(`"callerId":"${callerId}"`));
    }
  });

  it.each([
    { mode: 'legacy', revision: '2025-11-25' },
    { mode: { pin: '2026-07-28' }, revision: '2026-07-28' },
  ] as const)('signs in with OAuth and calls a tool on $revision', async ({ mode, revision }) => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({
      oauth: { ...canonicalOAuth, requiredScopes: ['search:read'] },
    });
    const redirectUrl = 'http://127.0.0.1:4040/oauth/callback';
    const authorizationEndpoint = new URL('/authorize', OAUTH_FIXTURE_ISSUER);
    const tokenEndpoint = new URL('/token', OAUTH_FIXTURE_ISSUER);
    const state = 'fixture-session-state';
    const code = 'fixture-authorization-code';
    let redirect: URL | undefined;
    let tokens: StoredOAuthTokens | undefined;
    let discovery: OAuthDiscoveryState | undefined;
    let verifier = '';
    const provider: OAuthClientProvider = {
      redirectUrl,
      clientMetadata: { redirect_uris: [redirectUrl], token_endpoint_auth_method: 'none' },
      clientInformation: () => ({ client_id: 'fixture-browser-client' }),
      state: () => state,
      tokens: () => tokens,
      saveTokens(value) {
        tokens = value;
      },
      redirectToAuthorization(url) {
        redirect = url;
      },
      saveCodeVerifier(value) {
        verifier = value;
      },
      codeVerifier: () => verifier,
      discoveryState: () => discovery,
      saveDiscoveryState(value) {
        discovery = value;
      },
    };
    const fixtureFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin === mcpUrl.origin) {
        request.headers.set('Host', url.host);
        return fetchRequest(request);
      }
      if (
        url.origin === authorizationEndpoint.origin &&
        url.pathname === authorizationEndpoint.pathname
      ) {
        const params = url.searchParams;
        expect(params.get('resource')).toBe(mcpUrl.href);
        expect(params.get('scope')).toBe('search:read');
        expect(params.get('client_id')).toBe('fixture-browser-client');
        expect(params.get('code_challenge_method')).toBe('S256');
        const callback = new URL(redirectUrl);
        callback.searchParams.set('code', code);
        callback.searchParams.set('state', params.get('state')!);
        return Response.redirect(callback);
      }
      if (url.href === tokenEndpoint.href) {
        const params = new URLSearchParams(await request.text());
        expect(params.get('code')).toBe(code);
        expect(params.get('resource')).toBe(mcpUrl.href);
        expect(createHash('sha256').update(params.get('code_verifier')!).digest('base64url')).toBe(
          redirect?.searchParams.get('code_challenge'),
        );
        return Response.json({
          access_token: await createOAuthAccessToken({
            audience: mcpUrl.href,
            scope: 'search:read',
          }),
          token_type: 'Bearer',
          scope: 'search:read',
        });
      }
      return fetch(request);
    };
    const createTransport = () =>
      new StreamableHTTPClientTransport(mcpUrl, { authProvider: provider, fetch: fixtureFetch });
    const client = new Client(
      { name: 'oauth-fixture-client', version: '1.0.0' },
      { versionNegotiation: { mode } },
    );
    const transport = createTransport();
    try {
      await expect(client.connect(transport)).rejects.toBeInstanceOf(UnauthorizedError);
      expect(discovery?.resourceMetadataUrl).toBe(canonicalMetadataUrl.href);
      const authorization = await fixtureFetch(redirect!, { redirect: 'manual' });
      const callback = new URL(authorization.headers.get('location')!);
      expect(callback.searchParams.get('state')).toBe(state);
      await transport.finishAuth(callback.searchParams);

      await client.connect(createTransport());
      expect(client.getNegotiatedProtocolVersion()).toBe(revision);
      const result = await client.callTool({
        name: TOOL_NAMES.web,
        arguments: { query: 'fixture oauth search' },
      });
      expect(result.isError).toBeFalsy();
      expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
    }
  });

  it('rejects an OAuth JWT without a kid when multiple signing keys match', async () => {
    const { publicKey } = await generateKeyPair('RS256');
    const nextKey = {
      ...(await exportJWK(publicKey)),
      alg: 'RS256',
      kid: 'next-rs256-key',
      use: 'sig',
    };
    jwks.mockImplementation(async () => Response.json({ keys: [...jwtFixtureJwks.keys, nextKey] }));
    const fetchRequest = await startHttp({ oauth });
    const tokenWithKid = await createOAuthAccessToken();
    const tokenWithoutKid = await createJwtFixtureToken({
      issuer: OAUTH_FIXTURE_ISSUER,
      omitKeyId: true,
      typ: 'at+jwt',
    });

    let challenge: Response | undefined;
    const call = callSearch(async request => {
      if (request.headers.get('mcp-method') !== 'tools/call') return fetchRequest(request);
      request.headers.set('Authorization', `Bearer ${tokenWithoutKid}`);
      const response = await fetchRequest(request);
      challenge = response.clone();
      return response;
    }, `Bearer ${tokenWithKid}`);

    await expect(call).rejects.toMatchObject({ status: 401 });
    expect(challenge?.headers.get('www-authenticate')).toContain(
      `resource_metadata="${canonicalMetadataUrl.href}"`,
    );
    await expect(challenge?.json()).resolves.toMatchObject({ error: 'invalid_token' });
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('rejects malformed tool credentials with a browser-readable OAuth challenge', async () => {
    const fetchRequest = await startHttp({ oauth });
    const token = await createOAuthAccessToken();
    const missing = await fetchRequest(
      new Request(mcpUrl, { method: 'POST', headers: requestHeaders() }),
    );
    expect(missing.status).toBe(401);
    await expect(missing.json()).resolves.toMatchObject({ error: 'invalid_token' });

    for (const authorization of [`Bearer ${token} extra`, `Bearer ${token}, Bearer other`]) {
      const rejected = vi.fn<(response: Response) => void>();
      const call = callSearch(async request => {
        if (request.headers.get('mcp-method') !== 'tools/call') return fetchRequest(request);
        request.headers.set('Authorization', authorization);
        const response = await fetchRequest(request);
        rejected(response.clone());
        return response;
      }, `Bearer ${token}`);

      await expect(call).rejects.toMatchObject({ status: 401 });
      expect(rejected).toHaveBeenCalledTimes(1);
      const [response] = rejected.mock.calls[0];
      expect(response.headers.get('www-authenticate')).toContain(
        `resource_metadata="${canonicalMetadataUrl.href}"`,
      );
      expect(response.headers.get('www-authenticate')).toContain('Bearer error="invalid_token"');
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('access-control-expose-headers')?.toLowerCase()).toContain(
        'www-authenticate',
      );
      await expect(response.json()).resolves.toMatchObject({ error: 'invalid_token' });
    }
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('challenges malformed compact OAuth tokens', async () => {
    const fetchRequest = await startHttp({ oauth });
    const [header, payload, signature] = (await createOAuthAccessToken()).split('.');
    const malformed = `${header}.é${payload.slice(1)}.${signature}`;
    const response = await fetchRequest(
      new Request(mcpUrl, { method: 'POST', headers: requestHeaders(`Bearer ${malformed}`) }),
    );

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('Bearer error="invalid_token"');
    expect(response.headers.get('www-authenticate')).toContain(
      `resource_metadata="${canonicalMetadataUrl.href}"`,
    );
    await expect(response.json()).resolves.toMatchObject({ error: 'invalid_token' });
    expect(jwks).toHaveBeenCalledTimes(1);
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it.each([
    { exp: 1_800_000_000, lastAcceptedSecond: 1_800_000_029 },
    { exp: 1_800_000_000.5, lastAcceptedSecond: 1_800_000_030 },
  ])('preserves the JWT expiry boundary for $exp', async ({ exp, lastAcceptedSecond }) => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.useFakeTimers({ toFake: ['Date'] });
    const fetchRequest = await startHttp({ oauth });
    const header = `Bearer ${await createOAuthAccessToken({ expiresAt: exp })}`;

    vi.setSystemTime(lastAcceptedSecond * 1000 + 999);
    await expect(callSearch(fetchRequest, header)).resolves.not.toMatchObject({ isError: true });

    vi.setSystemTime((lastAcceptedSecond + 1) * 1000);
    await expect(callSearch(fetchRequest, header)).rejects.toMatchObject({ status: 401 });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('preserves introspection expiry equality and the not-before check', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.useFakeTimers({ toFake: ['Date'] });
    const exp = 1_800_000_000;
    const nbf = exp + 31;
    introspect.mockImplementation(async () =>
      Response.json(buildOAuthIntrospectionResponse({ exp, nbf })),
    );
    const fetchRequest = await startHttp({ oauth: oauthIntrospection });
    const header = 'Bearer fixture-active-token';

    vi.setSystemTime(exp * 1000);
    await expect(callSearch(fetchRequest, header)).rejects.toMatchObject({ status: 401 });

    vi.setSystemTime((exp + 31) * 1000 - 1);
    await expect(callSearch(fetchRequest, header)).resolves.not.toMatchObject({ isError: true });

    vi.setSystemTime((exp + 31) * 1000);
    await expect(callSearch(fetchRequest, header)).rejects.toMatchObject({ status: 401 });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('accepts a minimal active introspection response and checks the token on subsequent requests', async () => {
    const audit = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    introspect.mockImplementation(async () =>
      Response.json({ active: true, aud: OAUTH_FIXTURE_AUDIENCE }),
    );
    const fetchRequest = await startHttp({ oauth: oauthIntrospection });
    const header = 'Bearer fixture-active-token';

    await expect(callSearch(fetchRequest, header)).resolves.not.toMatchObject({ isError: true });
    expect(audit).toHaveBeenCalledWith(expect.stringContaining('"callerId":"oauth-introspection"'));
    const scoped = await startHttp({
      oauth: { ...oauthIntrospection, requiredScopes: ['search:read'] },
    });
    const challenge = await scoped(
      new Request(mcpUrl, { method: 'POST', headers: requestHeaders(header) }),
    );
    expect(challenge.status).toBe(403);
    await expect(challenge.json()).resolves.toMatchObject({ error: 'insufficient_scope' });
    introspect.mockImplementation(async () => Response.json({ active: false }));
    await expect(callSearch(fetchRequest, header)).rejects.toMatchObject({ status: 401 });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('accepts access tokens and rejects refresh tokens from an access-only introspection endpoint', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ oauth: oauthIntrospection });
    introspect.mockImplementation(async token =>
      Response.json(
        token === 'fixture-access-token'
          ? { active: true, aud: OAUTH_FIXTURE_AUDIENCE }
          : { active: false },
      ),
    );

    await expect(
      callSearch(fetchRequest, 'Bearer fixture-access-token'),
    ).resolves.not.toMatchObject({ isError: true });
    const response = await fetchRequest(
      new Request(mcpUrl, {
        method: 'POST',
        headers: requestHeaders('Bearer fixture-refresh-token'),
      }),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      `resource_metadata="${canonicalMetadataUrl.href}"`,
    );
    expect(introspect).toHaveBeenLastCalledWith('fixture-refresh-token');
    expect(braveSearch.webSearch).toHaveBeenCalledOnce();
  });

  it.each(['bad:token', 'bad=token', 'badé', '==='])(
    'rejects malformed OAuth bearer credentials %s before introspection',
    async token => {
      const fetchRequest = await startHttp({ oauth: oauthIntrospection });
      introspect.mockRejectedValue(new Error('Fixture provider outage'));

      const response = await fetchRequest(
        new Request(mcpUrl, {
          method: 'POST',
          headers: requestHeaders(`Bearer ${token}`),
        }),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain(
        `resource_metadata="${canonicalMetadataUrl.href}"`,
      );
      await expect(response.json()).resolves.toMatchObject({ error: 'invalid_token' });
      expect(introspect).not.toHaveBeenCalled();
    },
  );

  it('accepts an omitted introspection token type and rejects a non-Bearer token type', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ oauth: oauthIntrospection });
    const header = 'Bearer fixture-active-token';
    introspect.mockImplementation(async () =>
      Response.json({ ...buildOAuthIntrospectionResponse(), token_type: undefined }),
    );
    await expect(callSearch(fetchRequest, header)).resolves.not.toMatchObject({ isError: true });

    introspect.mockImplementation(async () =>
      Response.json(buildOAuthIntrospectionResponse({ tokenType: 'DPoP' })),
    );
    await expect(callSearch(fetchRequest, header)).rejects.toMatchObject({ status: 401 });
    introspect.mockImplementation(async () =>
      Response.json(buildOAuthIntrospectionResponse({ tokenType: 'urn:example:token-type' })),
    );
    await expect(callSearch(fetchRequest, header)).rejects.toMatchObject({ status: 401 });
    expect(braveSearch.webSearch).toHaveBeenCalledOnce();
  });

  it('rejects sender-constrained introspection results even when token_type is omitted', async () => {
    const fetchRequest = await startHttp({ oauth: oauthIntrospection });
    for (const cnf of [{ jkt: 'fixture-thumbprint' }, { 'x5t#S256': 'fixture-thumbprint' }]) {
      introspect.mockImplementation(async () =>
        Response.json({
          ...buildOAuthIntrospectionResponse(),
          cnf,
          exp: 'malformed time claim',
          token_type: undefined,
        }),
      );
      await expect(callSearch(fetchRequest, 'Bearer fixture-token')).rejects.toMatchObject({
        status: 401,
      });
    }
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('returns a sanitized server error for introspection outages and malformed claims', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchRequest = await startHttp({ oauth: oauthIntrospection });
    const rawToken = 'fixture-token-must-stay-private';
    introspect
      .mockRejectedValueOnce(new Error(`Upstream error for ${rawToken}`))
      .mockImplementationOnce(async () => Response.json({ error: rawToken }, { status: 503 }))
      .mockImplementationOnce(async () => new Response(rawToken))
      .mockImplementationOnce(async () => Response.json({ active: rawToken }))
      .mockImplementationOnce(async () =>
        Response.json({ ...buildOAuthIntrospectionResponse(), exp: rawToken }),
      );

    const malformedTypes = [
      null,
      false,
      0,
      '',
      ' ',
      'Bearer ',
      'Bearer token',
      'Bearer\n',
      { detail: rawToken },
    ];
    for (const token_type of malformedTypes)
      introspect.mockImplementationOnce(async () =>
        Response.json({ ...buildOAuthIntrospectionResponse(), token_type }),
      );

    for (let attempt = 0; attempt < 5 + malformedTypes.length; attempt++) {
      const response = await fetchRequest(
        new Request(mcpUrl, { method: 'POST', headers: requestHeaders(`Bearer ${rawToken}`) }),
      );
      expect(response.status).toBe(500);
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.has('www-authenticate')).toBe(false);
      await expect(response.json()).resolves.toEqual({
        error: 'server_error',
        error_description: 'Internal Server Error',
      });
    }
    expect(
      JSON.stringify([
        ...stderr.mock.calls,
        ...consoleError.mock.calls.map(args => args.map(String)),
      ]),
    ).not.toContain(rawToken);
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
    await expect(
      callSearch(fetchRequest, 'Bearer fixture-active-token'),
    ).resolves.not.toMatchObject({ isError: true });
  });

  it('bounds introspection through body parsing and accepts a later request after recovery', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ oauth: oauthIntrospection });
    const fixtureFetch = globalThis.fetch;
    const stalledBody = vi.fn(() => new Promise(() => {}));
    let signal: AbortSignal | null | undefined;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === OAUTH_FIXTURE_INTROSPECTION_ENDPOINT && !signal) {
        signal = init?.signal;
        return { ok: true, json: stalledBody };
      }
      return fixtureFetch(input, init);
    });
    vi.useFakeTimers();
    const headers = requestHeaders('Bearer fixture-active-token');
    const pending = fetchRequest(new Request(mcpUrl, { method: 'POST', headers }));
    await vi.waitFor(() => expect(stalledBody).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(5_000);

    const response = await pending;
    expect(signal?.aborted).toBe(true);
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      error: 'server_error',
      error_description: 'Internal Server Error',
    });
    vi.useRealTimers();
    await expect(
      callSearch(fetchRequest, 'Bearer fixture-active-token'),
    ).resolves.not.toMatchObject({ isError: true });
  });

  it.each([
    {
      failure: 'times out',
      respond: () => Promise.reject(new DOMException('Fixture JWKS timeout', 'TimeoutError')),
    },
    {
      failure: 'returns 503',
      respond: async () => new Response('Fixture JWKS upstream error', { status: 503 }),
    },
    { failure: 'returns malformed keys', respond: async () => Response.json({ keys: null }) },
  ])(
    'returns a sanitized server error when a runtime JWKS request $failure',
    async ({ respond }) => {
      const token = await createOAuthAccessToken();
      const fetchRequest = await startHttp({ oauth });
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_001);
      jwks.mockImplementationOnce(respond);

      const response = await fetchRequest(
        new Request(mcpUrl, { method: 'POST', headers: requestHeaders(`Bearer ${token}`) }),
      );
      expect(response.status).toBe(500);
      await expect(response.json()).resolves.toEqual({
        error: 'server_error',
        error_description: 'Internal Server Error',
      });
      expect(braveSearch.webSearch).not.toHaveBeenCalled();
    },
  );

  it('excludes keys the runtime cannot import at OAuth JWKS startup and refresh', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const unavailableKey = {
      ...(await exportJWK(publicKey)),
      alg: 'RS256',
      kid: 'unavailable-key',
    };
    const unavailableToken = await new SignJWT({ sub: 'fixture-user' })
      .setProtectedHeader({ alg: 'RS256', kid: unavailableKey.kid, typ: 'at+jwt' })
      .setIssuer(OAUTH_FIXTURE_ISSUER)
      .setAudience(OAUTH_FIXTURE_AUDIENCE)
      .setExpirationTime('5m')
      .sign(privateKey);
    const usableToken = await createJwtFixtureToken({
      issuer: OAUTH_FIXTURE_ISSUER,
      omitKeyId: true,
      typ: 'at+jwt',
    });

    const importKey = crypto.subtle.importKey.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'importKey').mockImplementation(async (...args) => {
      const [, keyData] = args;
      if ('kid' in keyData && keyData.kid === unavailableKey.kid)
        throw new DOMException('Fixture key unavailable on this runtime', 'NotSupportedError');
      return importKey(...args);
    });
    jwks.mockImplementation(async () =>
      Response.json({ keys: [...jwtFixtureJwks.keys, unavailableKey] }),
    );
    const startupTime = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(startupTime);
    const fetchRequest = await startHttp({ oauth });

    for (const [index, elapsedMs] of [0, 30_001].entries()) {
      now.mockReturnValue(startupTime + elapsedMs);
      const response = await fetchRequest(
        new Request(mcpUrl, {
          method: 'POST',
          headers: requestHeaders(`Bearer ${unavailableToken}`),
        }),
      );
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toMatchObject({ error: 'invalid_token' });
      await expect(callSearch(fetchRequest, `Bearer ${usableToken}`)).resolves.not.toMatchObject({
        isError: true,
      });
      expect(jwks).toHaveBeenCalledTimes(index + 1);
    }
  });

  it('preserves known OAuth keys and retries immediately after an invalid JWKS refresh', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ oauth });
    const cachedToken = await createOAuthAccessToken();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001);
    const pair = await generateKeyPair('RS256');
    const rotatedKey = { ...(await exportJWK(pair.publicKey)), kid: 'rotated-key', alg: 'RS256' };
    const rotatedToken = await new SignJWT({ sub: 'fixture-user' })
      .setProtectedHeader({ alg: 'RS256', kid: rotatedKey.kid, typ: 'at+jwt' })
      .setIssuer(OAUTH_FIXTURE_ISSUER)
      .setAudience(OAUTH_FIXTURE_AUDIENCE)
      .setExpirationTime('5m')
      .sign(pair.privateKey);

    for (const keys of [[], [{ ...rotatedKey, alg: 0 }]]) {
      jwks.mockImplementationOnce(async () => Response.json({ keys }));
      await expect(callSearch(fetchRequest, `Bearer ${rotatedToken}`)).rejects.toMatchObject({
        status: 500,
      });
      await expect(callSearch(fetchRequest, `Bearer ${cachedToken}`)).resolves.not.toMatchObject({
        isError: true,
      });
    }
    expect(jwks).toHaveBeenCalledTimes(3);
    jwks.mockImplementationOnce(async () => Response.json({ keys: [rotatedKey] }));
    await expect(callSearch(fetchRequest, `Bearer ${rotatedToken}`)).resolves.not.toMatchObject({
      isError: true,
    });
    expect(jwks).toHaveBeenCalledTimes(4);
  });

  it('keeps scopes, caller IDs and audit request IDs separate for concurrent calls', async () => {
    const audit = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const seen = vi.spyOn(AuditLoggingInterceptor.prototype, 'before');
    const fetchRequest = await startHttp({ oauth });
    const callers = [
      {
        subject: 'fixture-reader',
        scope: ' search:read   tools:list ',
        query: 'first query',
        scopes: ['search:read', 'tools:list'],
      },
      {
        subject: 'fixture-writer',
        scope: [' search:write '],
        query: 'second query',
        scopes: ['search:write'],
      },
    ];
    const tokens = await Promise.all(callers.map(caller => createOAuthAccessToken(caller)));
    const fetchWithCorsCheck = async (request: Request) => {
      const response = await fetchRequest(request);
      if (request.headers.get('mcp-method') === 'tools/call')
        expect(response.headers.get('access-control-allow-origin')).toBe('*');
      return response;
    };
    const results = await Promise.all(
      callers.map(({ query }, index) =>
        callSearch(fetchWithCorsCheck, `Bearer ${tokens[index]}`, query),
      ),
    );

    expect(results.every(result => !result.isError)).toBe(true);
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(2);
    expect(seen).toHaveBeenCalledTimes(2);
    const requestIds = new Set<string>();
    const events = audit.mock.calls.map(([line]) => JSON.parse(String(line)));
    for (const { subject, query, scopes } of callers) {
      const context = seen.mock.calls.find(([context]) => context.input.query === query)?.[0];
      expect(context).toMatchObject({
        callerId: subject,
        scopes,
        authSource: 'oauth',
        requestId: expect.any(String),
      });
      requestIds.add(context!.requestId);
      expect(events).toContainEqual(
        expect.objectContaining({
          callerId: subject,
          authSource: 'oauth',
          requestId: context!.requestId,
          queryHash: createHash('sha256').update(query).digest('hex'),
          outcome: 'success',
        }),
      );
    }
    expect(requestIds.size).toBe(2);
    for (const token of tokens) expect(JSON.stringify(events)).not.toContain(token);
  });
});
