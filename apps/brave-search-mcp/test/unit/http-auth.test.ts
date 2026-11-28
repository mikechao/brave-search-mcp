import type { HttpBindings } from '@hono/node-server';
import type { BraveSearch } from 'brave-search';
import type { StartServerOptions } from '../../src/server-utils.js';
import { createHash } from 'node:crypto';
import process from 'node:process';
import { serve } from '@hono/node-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { exportJWK, generateKeyPair } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultFeatureConfig } from '../../src/config-loader.js';
import { startStreamableHttpServer } from '../../src/server-utils.js';
import { BraveMcpServer } from '../../src/server.js';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import { AuditLoggingInterceptor } from '../../src/tools/AuditLoggingInterceptor.js';
import { createJwtFixtureToken, JWT_FIXTURE_AUDIENCE, JWT_FIXTURE_JWKS_URI, jwtFixtureJwks } from '../helpers/jwt-fixtures.js';
import {
  buildOAuthAuthorizationServerMetadata,
  buildOAuthIntrospectionResponse,
  createOAuthAccessToken,
  OAUTH_FIXTURE_AUDIENCE,
  OAUTH_FIXTURE_DISCOVERY_PATH,
  OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
  OAUTH_FIXTURE_ISSUER,
  OAUTH_FIXTURE_JWKS_URI,
} from '../helpers/oauth-fixtures.js';
import { createMockBraveSearch } from '../mocks/index.js';

vi.mock('@hono/node-server', () => ({ serve: vi.fn() }));

const mcpUrl = new URL('https://mcp.example.com/mcp');
const browserOrigin = 'https://browser.example.com';
const metadataUrl = new URL('/.well-known/oauth-protected-resource', mcpUrl);
const jwt = { jwksUri: JWT_FIXTURE_JWKS_URI, audience: JWT_FIXTURE_AUDIENCE };
const oauth = { issuer: OAUTH_FIXTURE_ISSUER, audience: OAUTH_FIXTURE_AUDIENCE };
const oauthIntrospection = { ...oauth, verifyStrategy: 'introspect' as const, clientId: 'fixture-client', clientSecret: 'fixture-secret' };
const httpApiKey = 'fixture-http-key';

describe('authentication on /mcp', () => {
  let braveSearch: ReturnType<typeof createMockBraveSearch>;
  const jwks = vi.fn<() => Promise<Response>>();
  const introspect = vi.fn<() => Promise<Response>>();

  beforeEach(() => {
    braveSearch = createMockBraveSearch();
    jwks.mockReset().mockImplementation(async () => Response.json(jwtFixtureJwks));
    introspect.mockReset().mockImplementation(async () => Response.json(buildOAuthIntrospectionResponse()));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`)
        return Response.json(buildOAuthAuthorizationServerMetadata());
      if (url === JWT_FIXTURE_JWKS_URI || url === OAUTH_FIXTURE_JWKS_URI)
        return jwks();
      if (url === OAUTH_FIXTURE_INTROSPECTION_ENDPOINT)
        return introspect();
      throw new Error(`Unexpected fixture request to ${url}`);
    }));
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
      fetchRequest = async (request) => {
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
    await startStreamableHttpServer(() => new BraveMcpServer(
      'fixture-brave-key',
      false,
      braveSearch as unknown as BraveSearch,
      config,
    ).serverInstance, {
      allowedHosts: [mcpUrl.hostname],
      allowedOrigins: [new URL(browserOrigin).hostname],
      auth,
    });
    for (const listener of process.listeners('SIGINT').filter(listener => !existingSigint.includes(listener)))
      process.removeListener('SIGINT', listener);
    for (const listener of process.listeners('SIGTERM').filter(listener => !existingSigterm.includes(listener)))
      process.removeListener('SIGTERM', listener);
    return fetchRequest;
  }

  function requestHeaders(authorization?: string) {
    const headers = new Headers({ Host: mcpUrl.host, Origin: browserOrigin });
    if (authorization)
      headers.set('Authorization', authorization);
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
    }
    finally {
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
    await expect(callSearch(fetchRequest, `bearer ${httpApiKey}`)).resolves.not.toMatchObject({ isError: true });

    const callerId = createHash('sha256').update(httpApiKey).digest('hex');
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledWith(expect.stringContaining(`"callerId":"${callerId}"`));
  });

  it('selects OAuth over JWT and static keys without falling back', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ oauth, jwt, httpApiKey });
    const oauthToken = await createOAuthAccessToken();
    const jwtToken = await createJwtFixtureToken();

    for (const credential of [jwtToken, httpApiKey])
      await expect(callSearch(fetchRequest, `Bearer ${credential}`)).rejects.toMatchObject({ status: 401 });
    expect(braveSearch.webSearch).not.toHaveBeenCalled();

    await expect(callSearch(fetchRequest, `Bearer ${oauthToken}`)).resolves.not.toMatchObject({ isError: true });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('selects JWT over static keys without falling back', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const fetchRequest = await startHttp({ jwt, httpApiKey });
    const jwtToken = await createJwtFixtureToken();

    await expect(callSearch(fetchRequest, `Bearer ${httpApiKey}`)).rejects.toMatchObject({ status: 401 });
    expect(braveSearch.webSearch).not.toHaveBeenCalled();

    await expect(callSearch(fetchRequest, `Bearer ${jwtToken}`)).resolves.not.toMatchObject({ isError: true });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('serves OAuth discovery and browser preflight without credentials', async () => {
    const fetchRequest = await startHttp({ oauth });
    const discovery = await fetchRequest(new Request(metadataUrl, { headers: requestHeaders() }));
    expect(discovery.status).toBe(200);
    await expect(discovery.json()).resolves.toMatchObject({
      resource: mcpUrl.href,
      authorization_servers: [OAUTH_FIXTURE_ISSUER],
    });

    const headers = requestHeaders();
    headers.set('Access-Control-Request-Method', 'POST');
    headers.set('Access-Control-Request-Headers', 'authorization');
    const preflight = await fetchRequest(new Request(mcpUrl, { method: 'OPTIONS', headers }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('authorization');
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('rejects an OAuth JWT without a kid when multiple signing keys match', async () => {
    const { publicKey } = await generateKeyPair('RS256');
    const nextKey = { ...await exportJWK(publicKey), alg: 'RS256', kid: 'next-rs256-key', use: 'sig' };
    jwks.mockImplementation(async () => Response.json({ keys: [...jwtFixtureJwks.keys, nextKey] }));
    const fetchRequest = await startHttp({ oauth });
    const tokenWithKid = await createOAuthAccessToken();
    const tokenWithoutKid = await createJwtFixtureToken({ issuer: OAUTH_FIXTURE_ISSUER, omitKeyId: true });

    let challenge: Response | undefined;
    const call = callSearch(async (request) => {
      if (request.headers.get('mcp-method') !== 'tools/call')
        return fetchRequest(request);
      request.headers.set('Authorization', `Bearer ${tokenWithoutKid}`);
      const response = await fetchRequest(request);
      challenge = response.clone();
      return response;
    }, `Bearer ${tokenWithKid}`);

    await expect(call).rejects.toMatchObject({ status: 401 });
    expect(challenge?.headers.get('www-authenticate')).toContain(`resource_metadata="${metadataUrl.href}"`);
    await expect(challenge?.json()).resolves.toMatchObject({ error: 'invalid_token' });
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('rejects malformed tool credentials with a browser-readable OAuth challenge', async () => {
    const fetchRequest = await startHttp({ oauth });
    const token = await createOAuthAccessToken();
    const missing = await fetchRequest(new Request(mcpUrl, { method: 'POST', headers: requestHeaders() }));
    expect(missing.status).toBe(401);
    await expect(missing.json()).resolves.toMatchObject({ error: 'invalid_token' });

    for (const authorization of [`Bearer ${token} extra`, `Bearer ${token}, Bearer other`]) {
      const rejected = vi.fn<(response: Response) => void>();
      const call = callSearch(async (request) => {
        if (request.headers.get('mcp-method') !== 'tools/call')
          return fetchRequest(request);
        request.headers.set('Authorization', authorization);
        const response = await fetchRequest(request);
        rejected(response.clone());
        return response;
      }, `Bearer ${token}`);

      await expect(call).rejects.toMatchObject({ status: 401 });
      expect(rejected).toHaveBeenCalledTimes(1);
      const [response] = rejected.mock.calls[0];
      expect(response.headers.get('www-authenticate')).toContain(`resource_metadata="${metadataUrl.href}"`);
      expect(response.headers.get('www-authenticate')).toContain('Bearer error="invalid_token"');
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      expect(response.headers.get('access-control-expose-headers')?.toLowerCase()).toContain('www-authenticate');
      await expect(response.json()).resolves.toMatchObject({ error: 'invalid_token' });
    }
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it.each([
    { mode: 'JWT', auth: { jwt } },
    { mode: 'OAuth', auth: { oauth } },
  ])('challenges malformed compact tokens in $mode mode', async ({ auth }) => {
    const fetchRequest = await startHttp(auth);
    const [header, payload, signature] = (await createOAuthAccessToken()).split('.');
    const malformed = `${header}.é${payload.slice(1)}.${signature}`;
    const response = await fetchRequest(new Request(mcpUrl, { method: 'POST', headers: requestHeaders(`Bearer ${malformed}`) }));

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('Bearer error="invalid_token"');
    if ('oauth' in auth)
      expect(response.headers.get('www-authenticate')).toContain(`resource_metadata="${metadataUrl.href}"`);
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
    const fetchRequest = await startHttp({ jwt });
    const header = `Bearer ${await createJwtFixtureToken({ issuedAt: Math.floor(exp) - 300, expiresAt: exp })}`;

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
    introspect.mockImplementation(async () => Response.json(buildOAuthIntrospectionResponse({ exp, nbf })));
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

  it('accepts active introspection without expiry and checks the token on subsequent requests', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const active = buildOAuthIntrospectionResponse();
    delete active.exp;
    introspect.mockImplementation(async () => Response.json(active));
    const fetchRequest = await startHttp({ oauth: oauthIntrospection });
    const header = 'Bearer fixture-active-token';

    await expect(callSearch(fetchRequest, header)).resolves.not.toMatchObject({ isError: true });
    introspect.mockImplementation(async () => Response.json({ active: false }));
    await expect(callSearch(fetchRequest, header)).rejects.toMatchObject({ status: 401 });
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(1);
  });

  it('returns a sanitized server error for introspection outages and malformed expiry', async () => {
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchRequest = await startHttp({ oauth: oauthIntrospection });
    const rawToken = 'fixture-token-must-stay-private';
    introspect
      .mockRejectedValueOnce(new Error(`Upstream error for ${rawToken}`))
      .mockImplementationOnce(async () => Response.json({ error: rawToken }, { status: 503 }))
      .mockImplementationOnce(async () => Response.json({ ...buildOAuthIntrospectionResponse(), exp: rawToken }));

    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await fetchRequest(new Request(mcpUrl, { method: 'POST', headers: requestHeaders(`Bearer ${rawToken}`) }));
      expect(response.status).toBe(500);
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
      await expect(response.json()).resolves.toEqual({ error: 'server_error', error_description: 'Internal Server Error' });
    }
    expect(JSON.stringify([...stderr.mock.calls, ...consoleError.mock.calls.map(args => args.map(String))])).not.toContain(rawToken);
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it.each([
    { failure: 'times out', respond: () => Promise.reject(new DOMException('Fixture JWKS timeout', 'TimeoutError')) },
    { failure: 'returns 503', respond: async () => new Response('Fixture JWKS upstream error', { status: 503 }) },
    { failure: 'returns malformed keys', respond: async () => Response.json({ keys: null }) },
  ])('returns a sanitized server error when a runtime JWKS request $failure', async ({ respond }) => {
    const token = await createJwtFixtureToken();
    const fetchRequest = await startHttp({ jwt });
    jwks.mockImplementationOnce(respond);

    const response = await fetchRequest(new Request(mcpUrl, { method: 'POST', headers: requestHeaders(`Bearer ${token}`) }));
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: 'server_error', error_description: 'Internal Server Error' });
    expect(braveSearch.webSearch).not.toHaveBeenCalled();
  });

  it('keeps scopes, caller IDs and audit request IDs separate for concurrent calls', async () => {
    const audit = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const seen = vi.spyOn(AuditLoggingInterceptor.prototype, 'before');
    const fetchRequest = await startHttp({ oauth });
    const callers = [
      { subject: 'fixture-reader', scope: ' search:read   tools:list ', query: 'first query', scopes: ['search:read', 'tools:list'] },
      { subject: 'fixture-writer', scope: [' search:write '], query: 'second query', scopes: ['search:write'] },
    ];
    const tokens = await Promise.all(callers.map(caller => createOAuthAccessToken(caller)));
    const fetchWithCorsCheck = async (request: Request) => {
      const response = await fetchRequest(request);
      if (request.headers.get('mcp-method') === 'tools/call')
        expect(response.headers.get('access-control-allow-origin')).toBe('*');
      return response;
    };
    const results = await Promise.all(callers.map(({ query }, index) => callSearch(fetchWithCorsCheck, `Bearer ${tokens[index]}`, query)));

    expect(results.every(result => !result.isError)).toBe(true);
    expect(braveSearch.webSearch).toHaveBeenCalledTimes(2);
    expect(seen).toHaveBeenCalledTimes(2);
    const requestIds = new Set<string>();
    const events = audit.mock.calls.map(([line]) => JSON.parse(String(line)));
    for (const { subject, query, scopes } of callers) {
      const context = seen.mock.calls.find(([context]) => context.input.query === query)?.[0];
      expect(context).toMatchObject({ callerId: subject, scopes, authSource: 'oauth', requestId: expect.any(String) });
      requestIds.add(context!.requestId);
      expect(events).toContainEqual(expect.objectContaining({
        callerId: subject,
        authSource: 'oauth',
        requestId: context!.requestId,
        queryHash: createHash('sha256').update(query).digest('hex'),
        outcome: 'success',
      }));
    }
    expect(requestIds.size).toBe(2);
    for (const token of tokens)
      expect(JSON.stringify(events)).not.toContain(token);
  });
});
