import type { JWK } from 'jose';
import { Buffer } from 'node:buffer';
import { OAuthErrorCode } from '@modelcontextprotocol/server';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOAuthAuthentication } from '../../src/auth/oauth-resource-server.js';
import { resolveRuntimeConfig } from '../../src/config-loader.js';
import { jwtFixtureJwks } from '../helpers/jwt-fixtures.js';
import {
  buildOAuthAuthorizationServerMetadata,
  buildOAuthIntrospectionResponse,
  createOAuthAccessToken,
  OAUTH_FIXTURE_AUDIENCE,
  OAUTH_FIXTURE_DISCOVERY_PATH,
  OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
  OAUTH_FIXTURE_ISSUER,
  OAUTH_FIXTURE_JWKS_PATH,
  OAUTH_FIXTURE_JWKS_URI,
  OAUTH_FIXTURE_OIDC_DISCOVERY_PATH,
  OAUTH_FIXTURE_RESOURCE_URL,
  OAUTH_FIXTURE_SUBJECT,
} from '../helpers/oauth-fixtures.js';

describe('oauth resource server auth helper', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('rejects a remote HTTP issuer even when OAuth has only an explicit audience', async () => {
    await expect(
      createOAuthAuthentication({
        issuer: 'http://idp.example.test',
        audience: OAUTH_FIXTURE_RESOURCE_URL,
      }),
    ).rejects.toThrow('auth.oauth.issuer must be an HTTPS URL');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('omits malformed provider response text from discovery startup diagnostics', async () => {
    const responseFragment = 'fixture-sensitive-response-fragment';
    globalThis.fetch = vi.fn(async () => new Response(responseFragment));

    const startup = createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
    });
    await expect(startup).rejects.toThrow('could not parse metadata as JSON');
    await expect(startup).rejects.toHaveProperty(
      'message',
      expect.not.stringContaining(responseFragment),
    );
  });

  it.each([undefined, `${OAUTH_FIXTURE_ISSUER}/`])(
    'rejects OAuth discovery issuer %s with an explicit audience',
    async issuer => {
      const discoveryUrl = OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_DISCOVERY_PATH;
      const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
        toUrlString(input) === discoveryUrl
          ? jsonResponse({ ...buildOAuthAuthorizationServerMetadata(), issuer })
          : new Response(null, { status: 404 }),
      );
      globalThis.fetch = fetchMock;

      await expect(
        createOAuthAuthentication({
          issuer: OAUTH_FIXTURE_ISSUER,
          audience: OAUTH_FIXTURE_AUDIENCE,
          resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
        }),
      ).rejects.toThrow('authorization server metadata must identify the configured issuer');
      expect(fetchMock.mock.calls.map(([input]) => toUrlString(input))).toEqual([
        discoveryUrl,
        OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_OIDC_DISCOVERY_PATH,
      ]);
    },
  );

  it.each(['http://keys.example.test/jwks', OAUTH_FIXTURE_JWKS_URI])(
    'rejects an HTTPS issuer that advertises JWKS at %s',
    async jwksUri => {
      const issuer = 'https://idp.example.test';
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse(
          buildOAuthAuthorizationServerMetadata({
            issuer,
            jwks_uri: jwksUri,
          }),
        ),
      );
      globalThis.fetch = fetchMock;

      await expect(
        createOAuthAuthentication({
          issuer,
          audience: OAUTH_FIXTURE_AUDIENCE,
          resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
        }),
      ).rejects.toThrow('jwks_uri must be an HTTPS URL');
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(issuer + OAUTH_FIXTURE_DISCOVERY_PATH, {
        redirect: 'manual',
        signal: expect.any(AbortSignal),
      });
    },
  );

  it('rejects malformed signing material from an OAuth discovery JWKS during startup', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(buildOAuthAuthorizationServerMetadata()))
      .mockResolvedValueOnce(jsonResponse({ keys: [{ ...jwtFixtureJwks.keys[0], n: undefined }] }));
    globalThis.fetch = fetchMock;

    await expect(
      createOAuthAuthentication({
        issuer: OAUTH_FIXTURE_ISSUER,
        resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
      }),
    ).rejects.toThrow('must contain importable public signing keys');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('loads authorization server metadata and JWKS at startup and returns the verified subject and scopes', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`) {
        return jsonResponse(buildOAuthAuthorizationServerMetadata());
      }
      if (url === OAUTH_FIXTURE_JWKS_URI) {
        return jsonResponse(jwtFixtureJwks);
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { verifier } = await createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
      verifyStrategy: 'jwks',
    });
    const token = await createOAuthAccessToken();

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
      scopes: ['search:read', 'tools:list'],
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(2, new URL(OAUTH_FIXTURE_JWKS_URI), {
      redirect: 'manual',
      signal: expect.any(AbortSignal),
    });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('refreshes JWKS when OAuth tokens reference a new kid', async () => {
    const nextKeyPair = await generateKeyPair('RS256');
    const nextPublicJwk = (await exportJWK(nextKeyPair.publicKey)) as JWK;
    const rotatedJwks = {
      keys: [
        {
          ...nextPublicJwk,
          alg: 'RS256',
          kid: 'rotated-rs256-key',
          use: 'sig',
        },
      ],
    };
    let jwksRequestCount = 0;

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`)
        return jsonResponse(buildOAuthAuthorizationServerMetadata());
      if (url === OAUTH_FIXTURE_JWKS_URI) {
        jwksRequestCount += 1;
        return jsonResponse(jwksRequestCount === 1 ? jwtFixtureJwks : rotatedJwks);
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { verifier } = await createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
      verifyStrategy: 'jwks',
    });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001);
    const rotatedToken = await new SignJWT({
      sub: OAUTH_FIXTURE_SUBJECT,
      scope: 'search:read tools:list',
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'rotated-rs256-key', typ: 'at+jwt' })
      .setIssuedAt()
      .setExpirationTime('5m')
      .setAudience(OAUTH_FIXTURE_AUDIENCE)
      .setIssuer(OAUTH_FIXTURE_ISSUER)
      .sign(nextKeyPair.privateKey);

    await expect(verifier.verifyAccessToken(rotatedToken)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
      scopes: ['search:read', 'tools:list'],
    });
    expect(jwksRequestCount).toBe(2);
  });

  it('falls back to OpenID Connect discovery when OAuth authorization metadata is unavailable', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`)
        return jsonResponse({ error: 'not_found' }, 404);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_OIDC_DISCOVERY_PATH}`)
        return jsonResponse(buildOAuthAuthorizationServerMetadata());
      if (url === OAUTH_FIXTURE_JWKS_URI) return jsonResponse(jwtFixtureJwks);
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { verifier } = await createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
      verifyStrategy: 'jwks',
    });
    const token = await createOAuthAccessToken();

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
    });
  });

  it.each(['path-inserted', 'path-appended'] as const)(
    'supports %s OIDC discovery for issuers with path components',
    async location => {
      const issuerPath = '/realms/demo';
      const pathIssuer = `${OAUTH_FIXTURE_ISSUER}${issuerPath}`;
      const pathJwksUri = `${pathIssuer}${OAUTH_FIXTURE_JWKS_PATH}`;
      const oauthDiscovery = OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_DISCOVERY_PATH + issuerPath;
      const insertedDiscovery =
        OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_OIDC_DISCOVERY_PATH + issuerPath;
      const appendedDiscovery = pathIssuer + OAUTH_FIXTURE_OIDC_DISCOVERY_PATH;
      const discovery = location === 'path-inserted' ? insertedDiscovery : appendedDiscovery;

      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = toUrlString(input);
        if (url === discovery) {
          return jsonResponse(
            buildOAuthAuthorizationServerMetadata({
              issuer: pathIssuer,
              jwks_uri: pathJwksUri,
            }),
          );
        }
        if (url === pathJwksUri) return jsonResponse(jwtFixtureJwks);
        return new Response(null, { status: 404 });
      });
      globalThis.fetch = fetchMock;

      const { verifier } = await createOAuthAuthentication({
        issuer: pathIssuer,
        audience: OAUTH_FIXTURE_AUDIENCE,
        resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
        verifyStrategy: 'jwks',
      });
      const token = await createOAuthAccessToken({ issuer: pathIssuer });

      await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
        clientId: OAUTH_FIXTURE_SUBJECT,
      });
      expect(fetchMock.mock.calls.map(([input]) => toUrlString(input))).toEqual([
        oauthDiscovery,
        insertedDiscovery,
        ...(location === 'path-appended' ? [appendedDiscovery] : []),
        pathJwksUri,
      ]);
    },
  );

  it('rejects JWKS tokens whose issuer does not match the configured OAuth issuer', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`)
        return jsonResponse(buildOAuthAuthorizationServerMetadata());
      if (url === OAUTH_FIXTURE_JWKS_URI) return jsonResponse(jwtFixtureJwks);
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { verifier } = await createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
      verifyStrategy: 'jwks',
    });
    const wrongIssuerToken = await createOAuthAccessToken({
      issuer: 'http://127.0.0.1:4999',
    });

    await expect(verifier.verifyAccessToken(wrongIssuerToken)).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
  });

  it.each([undefined, 'client_secret_basic', 'client_secret_post'])(
    'supports RFC 7662 introspection with %s',
    async method => {
      const token = await createOAuthAccessToken();
      globalThis.fetch = vi
        .fn()
        .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = toUrlString(input);
          if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`) {
            return jsonResponse(
              buildOAuthAuthorizationServerMetadata({
                introspection_endpoint: OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
                introspection_endpoint_auth_methods_supported: method ? [method] : undefined,
              }),
            );
          }
          if (url === OAUTH_FIXTURE_INTROSPECTION_ENDPOINT) {
            expect(init?.method).toBe('POST');
            expect(init?.redirect).toBe('manual');
            const headers = new Headers(init?.headers);
            const params = new URLSearchParams(String(init?.body));
            expect(params.get('token')).toBe(token);
            expect(params.get('token_type_hint')).toBe('access_token');
            if (method === 'client_secret_post') {
              expect(headers.has('authorization')).toBe(false);
              expect(params.get('client_id')).toBe(' client: id ');
              expect(params.get('client_secret')).toBe(' secret%+value ');
            } else {
              const encodedCredentials = Buffer.from('+client%3A+id+:+secret%25%2Bvalue+').toString(
                'base64',
              );
              expect(headers.get('authorization')).toBe(`Basic ${encodedCredentials}`);
              expect(params.has('client_id')).toBe(false);
              expect(params.has('client_secret')).toBe(false);
            }
            return jsonResponse(buildOAuthIntrospectionResponse());
          }
          throw new Error(`Unexpected fetch ${url}`);
        });

      const { auth } = resolveRuntimeConfig({
        BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER,
        BRAVE_MCP_OAUTH_AUDIENCE: OAUTH_FIXTURE_AUDIENCE,
        BRAVE_MCP_OAUTH_RESOURCE_URL: OAUTH_FIXTURE_RESOURCE_URL,
        BRAVE_MCP_OAUTH_CLIENT_ID: ' client: id ',
        BRAVE_MCP_OAUTH_CLIENT_SECRET: ' secret%+value ',
        BRAVE_MCP_OAUTH_VERIFY_STRATEGY: 'introspect',
      });
      const { verifier } = await createOAuthAuthentication(auth.oauth!);

      await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
        clientId: OAUTH_FIXTURE_SUBJECT,
        scopes: ['search:read', 'tools:list'],
      });
    },
  );

  it('rejects an HTTP introspection endpoint before sending credentials or tokens', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        buildOAuthAuthorizationServerMetadata({
          introspection_endpoint: 'http://idp.example.test/oauth/introspect',
        }),
      ),
    );
    globalThis.fetch = fetchMock;

    await expect(
      createOAuthAuthentication({
        issuer: OAUTH_FIXTURE_ISSUER,
        audience: OAUTH_FIXTURE_AUDIENCE,
        resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
        clientId: 'fixture-client',
        clientSecret: 'fixture-secret',
        verifyStrategy: 'introspect',
      }),
    ).rejects.toThrow('introspection_endpoint must be an HTTPS URL');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_DISCOVERY_PATH,
      { redirect: 'manual', signal: expect.any(AbortSignal) },
    );
  });

  it('checks the signed JWT audience before introspection and requires the same token to be active on every request', async () => {
    const token = await createOAuthAccessToken({
      typ: 'JWT',
      audience: OAUTH_FIXTURE_RESOURCE_URL,
    });
    const introspect = vi.fn(() => jsonResponse({ active: true }));
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = toUrlString(input);
      if (url === OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_DISCOVERY_PATH)
        return jsonResponse(buildOAuthAuthorizationServerMetadata());
      if (url === OAUTH_FIXTURE_JWKS_URI) return jsonResponse(jwtFixtureJwks);
      expect(url).toBe(OAUTH_FIXTURE_INTROSPECTION_ENDPOINT);
      expect(init?.redirect).toBe('manual');
      expect(new URLSearchParams(String(init?.body)).get('token')).toBe(token);
      return introspect();
    });
    const { verifier } = await createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
      clientId: 'fixture-client',
      clientSecret: 'fixture-secret',
      verifyStrategy: 'jwt-introspect',
    });
    const wrongAudience = await createOAuthAccessToken({ typ: 'JWT' });
    await expect(verifier.verifyAccessToken(wrongAudience)).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
    await expect(verifier.verifyAccessToken('opaque-token')).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
    expect(introspect).not.toHaveBeenCalled();

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
      scopes: ['search:read', 'tools:list'],
      resource: new URL(OAUTH_FIXTURE_RESOURCE_URL),
    });

    const exp = Math.floor(Date.now() / 1000) + 60;
    introspect.mockReturnValueOnce(
      jsonResponse({ active: true, exp, scope: 'search:read unrelated' }),
    );
    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      expiresAt: exp + 31,
      scopes: ['search:read'],
    });

    introspect.mockReturnValueOnce(jsonResponse({ active: false }));
    await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
    expect(introspect).toHaveBeenCalledTimes(3);
  });

  it.each([
    [
      'a string',
      'client_secret_basic',
      'introspection_endpoint_auth_methods_supported must be an array of non-empty strings',
    ],
    [
      'null',
      null,
      'introspection_endpoint_auth_methods_supported must be an array of non-empty strings',
    ],
    [
      'a mixed array',
      ['client_secret_basic', { detail: 'fixture-provider-marker' }],
      'introspection_endpoint_auth_methods_supported must be an array of non-empty strings',
    ],
    ['an empty array', [], 'unsupported introspection auth methods'],
    [
      'only unsupported methods',
      ['fixture-provider-marker'],
      'unsupported introspection auth methods',
    ],
  ] as const)(
    'rejects %s in introspection auth metadata without logging it',
    async (_reason, methods, error) => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = toUrlString(input);
        if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`) {
          return jsonResponse({
            ...buildOAuthAuthorizationServerMetadata(),
            introspection_endpoint_auth_methods_supported: methods,
          });
        }
        throw new Error(`Unexpected fetch ${url}`);
      });
      globalThis.fetch = fetchMock;

      const startup = createOAuthAuthentication({
        issuer: OAUTH_FIXTURE_ISSUER,
        audience: OAUTH_FIXTURE_AUDIENCE,
        resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
        clientId: 'client-123',
        clientSecret: 'secret-abc',
        verifyStrategy: 'introspect',
      });
      await expect(startup).rejects.toThrow(error);
      await expect(startup).rejects.toHaveProperty(
        'message',
        expect.not.stringContaining('fixture-provider-marker'),
      );
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['inactive', { active: false }],
    ['wrong audience', { audience: 'different-audience' }],
    ['wrong issuer', { issuer: `${OAUTH_FIXTURE_ISSUER}/` }],
  ] as const)('rejects introspection responses with %s', async (_reason, claims) => {
    const token = await createOAuthAccessToken();
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`) {
        return jsonResponse(
          buildOAuthAuthorizationServerMetadata({
            introspection_endpoint: OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
          }),
        );
      }
      if (url === OAUTH_FIXTURE_INTROSPECTION_ENDPOINT)
        return jsonResponse(buildOAuthIntrospectionResponse(claims));
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { verifier } = await createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      resourceUrl: OAUTH_FIXTURE_RESOURCE_URL,
      clientId: 'client-123',
      clientSecret: 'secret-abc',
      verifyStrategy: 'introspect',
    });

    await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({
      code: OAuthErrorCode.InvalidToken,
    });
  });
});

function jsonResponse(body: unknown, status: number = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function toUrlString(input: RequestInfo | URL): string {
  return input instanceof Request ? input.url : input.toString();
}
