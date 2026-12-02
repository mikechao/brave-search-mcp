import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import vercelConfig from '../../vercel.json';
import { jwtFixtureJwks } from '../helpers/jwt-fixtures.js';
import {
  buildOAuthAuthorizationServerMetadata,
  createOAuthAccessToken,
  OAUTH_FIXTURE_DISCOVERY_PATH,
  OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
  OAUTH_FIXTURE_ISSUER,
  OAUTH_FIXTURE_JWKS_URI,
} from '../helpers/oauth-fixtures.js';

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('BRAVE_API_KEY', 'fixture-brave-key');
  vi.stubEnv('BRAVE_MCP_REQUEST_LIMIT', undefined);
  vi.stubEnv('BRAVE_MCP_REQUIRE_AUTH', undefined);
  vi.stubEnv('BRAVE_MCP_AUTH_MODE', undefined);
  vi.stubEnv('BRAVE_MCP_HTTP_API_KEY', undefined);
  vi.stubEnv('BRAVE_MCP_JWKS_URI', undefined);
  vi.stubEnv('BRAVE_MCP_AUTH_AUDIENCE', undefined);
  vi.stubEnv('BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS', undefined);
  vi.stubEnv('BRAVE_MCP_OAUTH_ISSUER', undefined);
  vi.stubEnv('BRAVE_MCP_OAUTH_AUDIENCE', undefined);
  vi.stubEnv('BRAVE_MCP_OAUTH_CLIENT_ID', undefined);
  vi.stubEnv('BRAVE_MCP_OAUTH_CLIENT_SECRET', undefined);
  vi.stubEnv('BRAVE_MCP_OAUTH_VERIFY_STRATEGY', undefined);
  vi.stubEnv('BRAVE_MCP_OAUTH_RESOURCE_URL', undefined);
  vi.stubEnv('BRAVE_MCP_OAUTH_REQUIRED_SCOPES', undefined);
  vi.stubEnv('ALLOWED_HOSTS', 'mcp.example.com');
  vi.stubEnv('ALLOWED_ORIGINS', 'browser.example.com');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([undefined, '[]'])(
  'blocks browser origins when ALLOWED_ORIGINS is %s',
  async allowedOrigins => {
    vi.stubEnv('ALLOWED_ORIGINS', allowedOrigins);
    vi.stubEnv('BRAVE_MCP_HTTP_API_KEY', 'fixture-http-key');
    const { default: handler } = await import('../../src/vercel.js');
    const url = 'https://mcp.example.com/mcp';
    const headers = { Host: 'mcp.example.com' };

    const browser = await handler.fetch(
      new Request(url, {
        headers: { ...headers, Origin: 'https://browser.example.com' },
      }),
    );
    expect(browser.status).toBe(403);

    const direct = await handler.fetch(new Request(url, { headers }));
    expect(direct.status).toBe(401);
  },
);

it('requires the static bearer key and disables OAuth discovery in static mode', async () => {
  const url = new URL('https://mcp.example.com/mcp');
  const headers = { Host: url.host };
  vi.stubEnv('BRAVE_MCP_AUTH_MODE', 'static');
  vi.stubEnv('BRAVE_MCP_HTTP_API_KEY', 'fixture-http-key');
  vi.stubEnv('BRAVE_MCP_OAUTH_ISSUER', OAUTH_FIXTURE_ISSUER);
  vi.stubEnv('BRAVE_MCP_OAUTH_RESOURCE_URL', url.href);
  const upstream = vi.fn();
  vi.stubGlobal('fetch', upstream);
  const { default: handler } = await import('../../src/vercel.js');

  const rejectedCredentials: Record<string, string>[] = [
    {},
    { Authorization: 'Basic Zml4dHVyZS1odHRwLWtleQ==' },
    { Authorization: 'Bearer fixture-wrong-key' },
    { 'x-api-key': 'fixture-http-key' },
  ];
  for (const credentials of rejectedCredentials) {
    const response = await handler.fetch(
      new Request(url, { headers: { ...headers, ...credentials } }),
    );
    expect(response.status).toBe(401);
    const challenge = response.headers.get('www-authenticate');
    expect(challenge).toMatch(/^Bearer error="invalid_token"/);
    expect(challenge).not.toContain('resource_metadata');
  }

  const metadataUrl = new URL('/.well-known/oauth-protected-resource/mcp', url);
  expect((await handler.fetch(new Request(metadataUrl, { headers }))).status).toBe(404);

  const client = new Client(
    { name: 'vercel-test', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { ...headers, Authorization: 'Bearer fixture-http-key' } },
        fetch: (input, init) => handler.fetch(new Request(input, init)),
      }),
    );
    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).toContain(TOOL_NAMES.web);
    expect(upstream).not.toHaveBeenCalled();
  } finally {
    await client.close();
  }
});

it('rejects a configured request cap on Vercel', async () => {
  vi.stubEnv('BRAVE_MCP_HTTP_API_KEY', 'fixture-http-key');
  vi.stubEnv('BRAVE_MCP_REQUEST_LIMIT', '1');
  const startupError = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { default: handler } = await import('../../src/vercel.js');

  const response = await handler.fetch(
    new Request('https://mcp.example.com/mcp', { headers: { Host: 'mcp.example.com' } }),
  );
  expect(response.status).toBe(500);
  expect(startupError).toHaveBeenCalledWith(
    'MCP startup error:',
    expect.objectContaining({
      message: expect.stringContaining('BRAVE_MCP_REQUEST_LIMIT is supported only in stdio mode'),
    }),
  );
});

it.each([['BRAVE_MCP_OAUTH_ISSUER', OAUTH_FIXTURE_ISSUER, 'BRAVE_MCP_OAUTH_AUDIENCE']] as const)(
  'requires an audience for %s even when a static key is configured',
  async (setting, value, audienceSetting) => {
    vi.stubEnv(setting, value);
    vi.stubEnv('BRAVE_MCP_HTTP_API_KEY', 'fixture-http-key');
    const startupError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const { default: handler } = await import('../../src/vercel.js');

    const response = await handler.fetch(
      new Request('https://mcp.example.com/mcp', {
        headers: { Host: 'mcp.example.com', Authorization: 'Bearer fixture-http-key' },
      }),
    );
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: 'server_error' });
    expect(startupError).toHaveBeenCalledWith(
      'MCP startup error:',
      expect.objectContaining({ message: expect.stringContaining(audienceSetting) }),
    );
    expect(upstream).not.toHaveBeenCalled();
  },
);

it.each([undefined, 'false'])(
  'serves anonymous tools with only blank OAuth settings and requireAuth=%s',
  async requireAuth => {
    vi.stubEnv('BRAVE_MCP_REQUIRE_AUTH', requireAuth);
    vi.stubEnv('BRAVE_MCP_OAUTH_AUDIENCE', ' ');
    vi.stubEnv('BRAVE_MCP_OAUTH_VERIFY_STRATEGY', '');
    vi.stubEnv('BRAVE_MCP_OAUTH_CLIENT_ID', '');
    vi.stubEnv('BRAVE_MCP_OAUTH_CLIENT_SECRET', '');
    const upstream = vi.fn();
    vi.stubGlobal('fetch', upstream);
    const { default: handler } = await import('../../src/vercel.js');
    const url = new URL('https://mcp.example.com/mcp');
    const client = new Client(
      { name: 'vercel-test', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    try {
      await client.connect(
        new StreamableHTTPClientTransport(url, {
          requestInit: { headers: { Host: url.host } },
          fetch: (input, init) => handler.fetch(new Request(input, init)),
        }),
      );
      const { tools } = await client.listTools();
      expect(tools.map(tool => tool.name)).toContain(TOOL_NAMES.web);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  },
);

it.each([
  ['BRAVE_MCP_OAUTH_AUDIENCE', 'partial-audience', 'auth.oauth.issuer is required'],
  ['BRAVE_MCP_JWKS_URI', '', 'BRAVE_MCP_JWKS_URI'],
  ['BRAVE_MCP_AUTH_AUDIENCE', '', 'BRAVE_MCP_AUTH_AUDIENCE'],
  ['BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS', '', 'BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS'],
])('rejects %s before falling back to a static key', async (name, value, diagnostic) => {
  vi.stubEnv('BRAVE_MCP_HTTP_API_KEY', 'fixture-http-key');
  vi.stubEnv(name, value);
  const startupError = vi.spyOn(console, 'error').mockImplementation(() => {});
  const upstream = vi.fn();
  vi.stubGlobal('fetch', upstream);
  const { default: handler } = await import('../../src/vercel.js');

  const response = await handler.fetch(
    new Request('https://mcp.example.com/mcp', {
      headers: { Host: 'mcp.example.com', Authorization: 'Bearer fixture-http-key' },
    }),
  );
  expect(response.status).toBe(500);
  await expect(response.json()).resolves.toEqual({ error: 'server_error' });
  expect(startupError).toHaveBeenCalledWith(
    'MCP startup error:',
    expect.objectContaining({
      message: expect.stringContaining(diagnostic),
    }),
  );
  expect(upstream).not.toHaveBeenCalled();
});

it.each(['discovery', 'JWKS'] as const)(
  'retries Vercel initialization after OAuth %s stalls',
  async stalled => {
    const mcpUrl = 'https://mcp.example.com/mcp';
    const metadataUrl = new URL('/.well-known/oauth-protected-resource/mcp', mcpUrl);
    const discoveryUrl = OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_DISCOVERY_PATH;
    const stalledUrl = stalled === 'discovery' ? discoveryUrl : OAUTH_FIXTURE_JWKS_URI;
    vi.stubEnv('BRAVE_MCP_OAUTH_ISSUER', OAUTH_FIXTURE_ISSUER);
    vi.stubEnv('BRAVE_MCP_OAUTH_RESOURCE_URL', mcpUrl);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { default: handler } = await import('../../src/vercel.js');

    vi.useFakeTimers();
    let requestSignal: AbortSignal | null | undefined;
    const upstream = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === stalledUrl && requestSignal === undefined) {
        requestSignal = init?.signal ?? null;
        return new Promise<Response>(() => {});
      }
      if (url === discoveryUrl) return Response.json(buildOAuthAuthorizationServerMetadata());
      if (url === OAUTH_FIXTURE_JWKS_URI) return Response.json(jwtFixtureJwks);
      throw new Error(`Unexpected fixture request to ${url}`);
    });
    vi.stubGlobal('fetch', upstream);

    const headers = { Host: 'mcp.example.com' };
    const pending = Promise.all([
      handler.fetch(
        new Request(mcpUrl, { headers: { ...headers, Origin: 'https://browser.example.com' } }),
      ),
      handler.fetch(new Request(metadataUrl, { headers })),
    ]);
    await vi.waitFor(() => expect(requestSignal).toBeInstanceOf(AbortSignal));
    await vi.advanceTimersByTimeAsync(5_000);

    const responses = await pending;
    expect(responses.map(response => response.status)).toEqual([500, 500]);
    expect(responses[0].headers.get('access-control-allow-origin')).toBe('*');
    await expect(responses[0].json()).resolves.toEqual({ error: 'server_error' });
    expect(requestSignal?.aborted).toBe(true);
    expect(upstream).toHaveBeenCalledTimes(stalled === 'discovery' ? 1 : 2);
    const response = await handler.fetch(new Request(metadataUrl, { headers }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ resource: mcpUrl });
  },
);

it.each([
  { strategy: 'jwks', mode: 'legacy', revision: '2025-11-25' },
  { strategy: 'jwks', mode: { pin: '2026-07-28' }, revision: '2026-07-28' },
  { strategy: 'jwt-introspect', mode: { pin: '2026-07-28' }, revision: '2026-07-28' },
] as const)(
  'enforces auth and serves OAuth through rewritten URLs with $strategy on $revision',
  async ({ strategy, mode, revision }) => {
    vi.stubEnv('BRAVE_MCP_REQUIRE_AUTH', 'true');
    vi.stubEnv('BRAVE_MCP_UI', 'true');
    const { default: handler } = await import('../../src/vercel.js');
    const startupError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mcpUrl = new URL('https://mcp.example.com/mcp');
    const browserHeaders = { Host: mcpUrl.host, Origin: 'https://browser.example.com' };
    const fetchRewritten = (request: Request) => {
      const {
        src,
        dest,
        transforms: [transform],
      } = vercelConfig.routes[0];
      const url = new URL(request.url);
      const route = new RegExp(src);
      expect(url.pathname).toMatch(route);
      const headers = new Headers(request.headers);
      headers.set(transform.target.key, url.pathname.replace(route, transform.args));
      url.pathname = dest;
      return handler.fetch(new Request(url, new Request(request, { headers })));
    };

    const preflightHeaders = {
      ...browserHeaders,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    };
    const preflight = await fetchRewritten(
      new Request(mcpUrl, { method: 'OPTIONS', headers: preflightHeaders }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-headers')).toBe(
      'authorization,content-type',
    );
    for (const headers of [
      { ...preflightHeaders, Origin: 'https://other.example.com' },
      { ...preflightHeaders, Host: 'other.example.com' },
    ]) {
      const rejected = await fetchRewritten(new Request(mcpUrl, { method: 'OPTIONS', headers }));
      expect(rejected.status).toBe(403);
      expect(rejected.headers.has('access-control-allow-origin')).toBe(false);
    }
    expect(startupError).not.toHaveBeenCalled();

    const failedStartup = await fetchRewritten(new Request(mcpUrl, { headers: browserHeaders }));
    expect(failedStartup.status).toBe(500);
    expect(failedStartup.headers.get('access-control-allow-origin')).toBe('*');
    await expect(failedStartup.json()).resolves.toEqual({ error: 'server_error' });
    expect(startupError).toHaveBeenCalledWith(
      'MCP startup error:',
      expect.objectContaining({
        message: expect.stringContaining(
          'BRAVE_MCP_REQUIRE_AUTH=true requires auth.httpApiKey or auth.oauth',
        ),
      }),
    );

    vi.stubEnv('BRAVE_MCP_OAUTH_ISSUER', OAUTH_FIXTURE_ISSUER);
    vi.stubEnv('BRAVE_MCP_OAUTH_RESOURCE_URL', mcpUrl.href);
    vi.stubEnv('BRAVE_MCP_OAUTH_REQUIRED_SCOPES', 'search:read');
    vi.stubEnv('BRAVE_MCP_OAUTH_VERIFY_STRATEGY', strategy);
    if (strategy === 'jwt-introspect') {
      vi.stubEnv('BRAVE_MCP_OAUTH_CLIENT_ID', 'fixture-client');
      vi.stubEnv('BRAVE_MCP_OAUTH_CLIENT_SECRET', 'fixture-secret');
    }
    vi.stubEnv('BRAVE_MCP_REQUIRE_AUTH', 'false');
    const search = vi.fn(() =>
      Response.json({ query: { original: 'fixture query' }, web: { results: [] } }),
    );
    const upstream = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.href === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`)
        return Response.json(buildOAuthAuthorizationServerMetadata());
      if (url.href === OAUTH_FIXTURE_JWKS_URI) return Response.json(jwtFixtureJwks);
      if (strategy === 'jwt-introspect' && url.href === OAUTH_FIXTURE_INTROSPECTION_ENDPOINT)
        return Response.json({ active: true });
      if (url.origin === 'https://api.search.brave.com' && url.pathname === '/res/v1/web/search')
        return search();
      throw new Error(`Unexpected fixture request to ${url.href}`);
    });
    vi.stubGlobal('fetch', upstream);

    const metadataPath = '/.well-known/oauth-protected-resource';
    const paths = [metadataPath, `${metadataPath}/mcp`];
    const [challenge, ...discovery] = await Promise.all([
      fetchRewritten(new Request(mcpUrl, { method: 'POST', headers: browserHeaders })),
      ...paths.map(path =>
        fetchRewritten(new Request(new URL(path, mcpUrl), { headers: browserHeaders })),
      ),
    ]);
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get('www-authenticate')).toContain(
      `resource_metadata="${new URL(paths[1], mcpUrl).href}"`,
    );
    expect(challenge.headers.get('access-control-expose-headers')).toBe('WWW-Authenticate');
    for (const response of discovery) {
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        resource: mcpUrl.href,
        authorization_servers: [OAUTH_FIXTURE_ISSUER],
        scopes_supported: ['search:read'],
      });
    }
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(search).not.toHaveBeenCalled();

    const token = await createOAuthAccessToken({
      audience: mcpUrl.href,
      typ: strategy === 'jwt-introspect' ? 'JWT' : 'at+jwt',
    });
    const client = new Client(
      { name: 'vercel-test', version: '1.0.0' },
      { versionNegotiation: { mode } },
    );
    try {
      await client.connect(
        new StreamableHTTPClientTransport(mcpUrl, {
          requestInit: { headers: { ...browserHeaders, Authorization: `Bearer ${token}` } },
          fetch: (url, init) => fetchRewritten(new Request(url, init)),
        }),
      );
      expect(client.getNegotiatedProtocolVersion()).toBe(revision);
      const result = await client.callTool({
        name: TOOL_NAMES.web,
        arguments: { query: 'fixture query' },
      });
      expect(result.isError).not.toBe(true);
      expect(search).toHaveBeenCalledOnce();
      const { resources } = await client.listResources();
      expect(resources.length).toBeGreaterThan(0);
      const widget = await client.readResource({ uri: resources[0].uri });
      expect(widget.contents[0]).toMatchObject({
        text: expect.stringContaining('<!doctype html>'),
      });
    } finally {
      await client.close();
    }
  },
);
