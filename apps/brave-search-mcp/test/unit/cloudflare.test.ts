import { afterEach, expect, it, vi } from 'vitest';
import worker from '../../src/cloudflare.js';

const url = 'https://mcp.example.com/mcp';
const browserOrigin = 'https://browser.example.com';
const defaultBindings = {
  BRAVE_API_KEY: 'fixture-brave-key',
  UI_ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['BRAVE_MCP_REQUIRE_AUTH', true, 'must be a string binding'],
  ['BRAVE_MCP_REQUIRE_AUTH', 'true', 'requires auth.httpApiKey or auth.oauth'],
  ['BRAVE_MCP_HTTP_API_KEY', 123, 'must be a string binding'],
  ['BRAVE_MCP_AUTH_MODE', {}, 'must be a string binding'],
  ['BRAVE_MCP_OAUTH_ISSUER', null, 'must be a string binding'],
])('fails closed with %s set to %j', async (name, value, diagnostic) => {
  const startupError = vi.spyOn(console, 'error').mockImplementation(() => {});
  const response = await worker.fetch(new Request(url), { ...defaultBindings, [name]: value });

  expect(response.status).toBe(500);
  await expect(response.json()).resolves.toEqual({ error: 'server_error' });
  expect(startupError).toHaveBeenCalledWith(
    'MCP startup error:',
    expect.objectContaining({ message: expect.stringContaining(diagnostic) }),
  );
});

it('challenges requests when static bearer auth is configured with string bindings', async () => {
  const response = await worker.fetch(new Request(url), {
    ...defaultBindings,
    BRAVE_MCP_REQUIRE_AUTH: 'true',
    BRAVE_MCP_HTTP_API_KEY: 'fixture-http-key',
  });

  expect(response.status).toBe(401);
  expect(response.headers.get('www-authenticate')).toMatch(/^Bearer /);
});

it('enforces request policy before OAuth discovery and preserves CORS on startup errors', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const discovery = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', discovery);

  const env = {
    ...defaultBindings,
    ALLOWED_HOSTS: 'mcp.example.com',
    ALLOWED_ORIGINS: 'browser.example.com',
    BRAVE_MCP_REQUIRE_AUTH: 'true',
    BRAVE_MCP_OAUTH_ISSUER: 'https://issuer.example.com',
    BRAVE_MCP_OAUTH_RESOURCE_URL: url,
  };
  const headers = { Host: 'mcp.example.com', Origin: browserOrigin };
  const preflight = await worker.fetch(
    new Request(url, {
      method: 'OPTIONS',
      headers: { ...headers, 'Access-Control-Request-Headers': 'authorization, content-type' },
    }),
    env,
  );
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
  expect(preflight.headers.get('access-control-allow-headers')).toBe('authorization,content-type');

  for (const rejected of [
    { ...headers, Origin: 'https://other.example.com' },
    { ...headers, Host: 'other.example.com' },
  ]) {
    const response = await worker.fetch(
      new Request(url, { method: 'POST', headers: rejected }),
      env,
    );
    expect(response.status).toBe(403);
  }
  expect(discovery).not.toHaveBeenCalled();

  const response = await worker.fetch(new Request(url, { method: 'POST', headers }), env);
  expect(discovery).toHaveBeenCalled();
  expect(response.status).toBe(500);
  expect(response.headers.get('access-control-allow-origin')).toBe('*');
  await expect(response.json()).resolves.toEqual({ error: 'server_error' });
});
