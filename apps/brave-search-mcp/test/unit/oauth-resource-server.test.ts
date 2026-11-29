import type { JWK } from 'jose';
import { Buffer } from 'node:buffer';
import { OAuthErrorCode } from '@modelcontextprotocol/server';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildOAuthProtectedResourceMetadata,
  createOAuthAuthentication,
  getOAuthProtectedResourceMetadataUrl,
  OAUTH_PROTECTED_RESOURCE_METADATA_PATH,
} from '../../src/auth/oauth-resource-server.js';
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
    await expect(createOAuthAuthentication({
      issuer: 'http://idp.example.test',
      audience: OAUTH_FIXTURE_AUDIENCE,
    })).rejects.toThrow('auth.oauth.issuer must be an HTTPS URL');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each(['http://keys.example.test/jwks', OAUTH_FIXTURE_JWKS_URI])('rejects an HTTPS issuer that advertises JWKS at %s', async (jwksUri) => {
    const issuer = 'https://idp.example.test';
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(buildOAuthAuthorizationServerMetadata({
      issuer,
      jwks_uri: jwksUri,
    })));
    globalThis.fetch = fetchMock;

    await expect(createOAuthAuthentication({ issuer, audience: OAUTH_FIXTURE_AUDIENCE }))
      .rejects
      .toThrow('jwks_uri must be an HTTPS URL');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(issuer + OAUTH_FIXTURE_DISCOVERY_PATH, { redirect: 'error', signal: expect.any(AbortSignal) });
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
      verifyStrategy: 'jwks',
    });
    const token = await createOAuthAccessToken();

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
      scopes: ['search:read', 'tools:list'],
    });
    expect(globalThis.fetch).toHaveBeenNthCalledWith(2, new URL(OAUTH_FIXTURE_JWKS_URI), { redirect: 'error', signal: expect.any(AbortSignal) });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

  it('refreshes JWKS when OAuth tokens reference a new kid', async () => {
    const nextKeyPair = await generateKeyPair('RS256');
    const nextPublicJwk = await exportJWK(nextKeyPair.publicKey) as JWK;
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
      verifyStrategy: 'jwks',
    });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001);
    const rotatedToken = await new SignJWT({ sub: OAUTH_FIXTURE_SUBJECT, scope: 'search:read tools:list' })
      .setProtectedHeader({ alg: 'RS256', kid: 'rotated-rs256-key' })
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
      if (url === OAUTH_FIXTURE_JWKS_URI)
        return jsonResponse(jwtFixtureJwks);
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { verifier } = await createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      verifyStrategy: 'jwks',
    });
    const token = await createOAuthAccessToken();

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
    });
  });

  it('uses the OIDC path-based discovery URL for issuers with path components', async () => {
    const pathIssuer = `${OAUTH_FIXTURE_ISSUER}/realms/demo`;
    const pathJwksUri = `${pathIssuer}${OAUTH_FIXTURE_JWKS_PATH}`;

    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}/realms/demo`)
        return jsonResponse({ error: 'not_found' }, 404);
      if (url === `${pathIssuer}${OAUTH_FIXTURE_OIDC_DISCOVERY_PATH}`) {
        return jsonResponse(buildOAuthAuthorizationServerMetadata({
          issuer: pathIssuer,
          jwks_uri: pathJwksUri,
        }));
      }
      if (url === pathJwksUri)
        return jsonResponse(jwtFixtureJwks);
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { verifier } = await createOAuthAuthentication({
      issuer: pathIssuer,
      audience: OAUTH_FIXTURE_AUDIENCE,
      verifyStrategy: 'jwks',
    });
    const token = await createOAuthAccessToken({ issuer: pathIssuer });

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
    });
  });

  it('rejects JWKS tokens whose issuer does not match the configured OAuth issuer', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`)
        return jsonResponse(buildOAuthAuthorizationServerMetadata());
      if (url === OAUTH_FIXTURE_JWKS_URI)
        return jsonResponse(jwtFixtureJwks);
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { verifier } = await createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      verifyStrategy: 'jwks',
    });
    const wrongIssuerToken = await createOAuthAccessToken({
      issuer: 'http://127.0.0.1:4999',
    });

    await expect(verifier.verifyAccessToken(wrongIssuerToken)).rejects.toMatchObject({ code: OAuthErrorCode.InvalidToken });
  });

  it('supports RFC 7662 introspection with client authentication', async () => {
    const token = await createOAuthAccessToken();
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`) {
        return jsonResponse(buildOAuthAuthorizationServerMetadata({
          introspection_endpoint: OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
          introspection_endpoint_auth_methods_supported: ['client_secret_basic'],
        }));
      }
      if (url === OAUTH_FIXTURE_INTROSPECTION_ENDPOINT) {
        expect(init?.method).toBe('POST');
        expect(init?.redirect).toBe('error');
        const encodedCredentials = Buffer.from('+client%3A+id+:+secret%25%2Bvalue+').toString('base64');
        expect((init?.headers as Record<string, string>).authorization).toBe(`Basic ${encodedCredentials}`);
        expect(init?.body).toBe(`token=${encodeURIComponent(token)}&token_type_hint=access_token`);
        return jsonResponse(buildOAuthIntrospectionResponse());
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { auth } = resolveRuntimeConfig({
      BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER,
      BRAVE_MCP_OAUTH_AUDIENCE: OAUTH_FIXTURE_AUDIENCE,
      BRAVE_MCP_OAUTH_CLIENT_ID: ' client: id ',
      BRAVE_MCP_OAUTH_CLIENT_SECRET: ' secret%+value ',
      BRAVE_MCP_OAUTH_VERIFY_STRATEGY: 'introspect',
    });
    const { verifier } = await createOAuthAuthentication(auth.oauth!);

    await expect(verifier.verifyAccessToken(token)).resolves.toMatchObject({
      clientId: OAUTH_FIXTURE_SUBJECT,
      scopes: ['search:read', 'tools:list'],
    });
  });

  it('rejects an HTTP introspection endpoint before sending credentials or tokens', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(buildOAuthAuthorizationServerMetadata({
      introspection_endpoint: 'http://idp.example.test/oauth/introspect',
    })));
    globalThis.fetch = fetchMock;

    await expect(createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      clientId: 'fixture-client',
      clientSecret: 'fixture-secret',
      verifyStrategy: 'introspect',
    })).rejects.toThrow('introspection_endpoint must be an HTTPS URL');
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(OAUTH_FIXTURE_ISSUER + OAUTH_FIXTURE_DISCOVERY_PATH, { redirect: 'error', signal: expect.any(AbortSignal) });
  });

  it('fails startup when introspection metadata advertises only unsupported client auth methods', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`) {
        return jsonResponse(buildOAuthAuthorizationServerMetadata({
          introspection_endpoint: OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
          introspection_endpoint_auth_methods_supported: ['private_key_jwt'],
        }));
      }
      throw new Error(`Unexpected fetch ${url}`);
    });

    await expect(createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      clientId: 'client-123',
      clientSecret: 'secret-abc',
      verifyStrategy: 'introspect',
    })).rejects.toThrow(
      'OAuth auth startup error: unsupported introspection auth methods ["private_key_jwt"]; supported methods are "client_secret_basic" and "client_secret_post"',
    );
  });

  it('rejects inactive or wrong-audience introspection responses', async () => {
    const token = await createOAuthAccessToken();
    const responses = [
      buildOAuthIntrospectionResponse({ active: false }),
      buildOAuthIntrospectionResponse({ audience: 'different-audience' }),
    ];
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = toUrlString(input);
      if (url === `${OAUTH_FIXTURE_ISSUER}${OAUTH_FIXTURE_DISCOVERY_PATH}`) {
        return jsonResponse(buildOAuthAuthorizationServerMetadata({
          introspection_endpoint: OAUTH_FIXTURE_INTROSPECTION_ENDPOINT,
        }));
      }
      if (url === OAUTH_FIXTURE_INTROSPECTION_ENDPOINT)
        return jsonResponse(responses.shift() ?? buildOAuthIntrospectionResponse({ active: false }));
      throw new Error(`Unexpected fetch ${url}`);
    });

    const { verifier } = await createOAuthAuthentication({
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      clientId: 'client-123',
      clientSecret: 'secret-abc',
      verifyStrategy: 'introspect',
    });

    await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({ code: OAuthErrorCode.InvalidToken });
    await expect(verifier.verifyAccessToken(token)).rejects.toMatchObject({ code: OAuthErrorCode.InvalidToken });
  });

  it('builds protected resource metadata and its root discovery URL from the request URL', () => {
    expect(buildOAuthProtectedResourceMetadata('http://localhost:3001/mcp', {
      issuer: OAUTH_FIXTURE_ISSUER,
      audience: OAUTH_FIXTURE_AUDIENCE,
      verifyStrategy: 'jwks',
    })).toEqual({
      resource: 'http://localhost:3001/mcp',
      authorization_servers: [OAUTH_FIXTURE_ISSUER],
      bearer_methods_supported: ['header'],
    });

    expect(getOAuthProtectedResourceMetadataUrl('http://localhost:3001/mcp')).toBe(
      `http://localhost:3001${OAUTH_PROTECTED_RESOURCE_METADATA_PATH}`,
    );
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
