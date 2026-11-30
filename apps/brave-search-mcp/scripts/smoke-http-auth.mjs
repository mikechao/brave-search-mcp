import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const [tlsDirectory, command, ...args] = process.argv.slice(2);
assert(tlsDirectory && command, 'Pass the fixture TLS directory, packaged server executable, and any arguments');

const host = '127.0.0.1';
const resource = 'https://mcp.example.com/mcp';
const metadataPath = '/.well-known/oauth-protected-resource/mcp';
const scope = 'search:read';
const staticKey = 'fixture-static:key';
const introspectionClientId = 'release-fixture-client';
const introspectionSecret = 'release-fixture-secret';
const introspectionCredentials = Buffer.from(`${introspectionClientId}:${introspectionSecret}`).toString('base64');
const fixtureAccessToken = 'fixture-access-token';
const fixtureRefreshToken = 'fixture-refresh-token';
const introspectedTokens = new Set();
const keyId = 'release-fixture-key';
const protocolVersion = '2026-07-28';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: keyId, use: 'sig', alg: 'RS256' }] };
const certificate = resolve(tlsDirectory, 'cert.pem');
const provider = createHttpsServer({
  cert: readFileSync(certificate),
  key: readFileSync(resolve(tlsDirectory, 'key.pem')),
}, async (request, response) => {
  const issuer = `https://${host}:${provider.address().port}`;
  response.setHeader('Content-Type', 'application/json');
  if (request.url === '/.well-known/oauth-authorization-server') {
    response.end(JSON.stringify({
      issuer,
      jwks_uri: `${issuer}/jwks`,
      introspection_endpoint: `${issuer}/introspect`,
      introspection_endpoint_auth_methods_supported: ['client_secret_basic'],
    }));
  }
  else if (request.url === '/jwks') {
    response.end(JSON.stringify(jwks));
  }
  else if (request.method === 'POST' && request.url === '/introspect') {
    if (request.headers.authorization !== `Basic ${introspectionCredentials}`) {
      response.writeHead(401).end();
      return;
    }
    let body = '';
    for await (const chunk of request.setEncoding('utf8'))
      body += chunk;
    const params = new URLSearchParams(body);
    const token = params.get('token');
    introspectedTokens.add(token);
    response.end(JSON.stringify(token === fixtureAccessToken
      ? { active: true, iss: issuer, aud: resource, scope }
      : { active: false }));
  }
  else {
    response.writeHead(404).end();
  }
});

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

function close(server) {
  server.closeIdleConnections();
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
}

function accessToken(issuer, grantedScope) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: keyId, typ: 'at+jwt' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: issuer,
    aud: resource,
    sub: 'release-fixture',
    exp: Math.floor(Date.now() / 1000) + 60,
    scope: grantedScope,
  })).toString('base64url');
  const input = `${header}.${payload}`;
  return `${input}.${sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`;
}

function toolsList(url, token) {
  return fetch(`${url}/mcp`, {
    method: 'POST',
    headers: {
      'Accept': 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': protocolVersion,
      'Mcp-Method': 'tools/list',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': protocolVersion,
          'io.modelcontextprotocol/clientInfo': { name: 'release-smoke', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
    signal: AbortSignal.timeout(1_000),
  });
}

async function withPackagedServer(authEnv, check) {
  const reservation = createServer();
  const port = await listen(reservation);
  await close(reservation);
  const url = `http://${host}:${port}`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('BRAVE_MCP_')));
  const child = spawn(command, [...args, '--http'], {
    env: { ...env, ALLOWED_HOSTS: host, BRAVE_API_KEY: 'fixture-brave-key', HOST: host, PORT: String(port), ...authEnv },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const started = once(child, 'spawn');
  const closed = once(child, 'close').catch(() => []);
  try {
    await started;
    let challenge;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (child.exitCode !== null)
        throw new Error(`Packaged HTTP server exited with code ${child.exitCode}`);
      challenge = await toolsList(url).catch(() => undefined);
      if (challenge)
        break;
      await delay(100);
    }
    assert(challenge, 'Packaged HTTP server did not respond');
    assert.equal(challenge.status, 401);
    assert.match(challenge.headers.get('WWW-Authenticate') ?? '', /^Bearer .*error="invalid_token"/);
    assert.equal((await challenge.json()).error, 'invalid_token');
    await check(url, challenge.headers.get('WWW-Authenticate'));
  }
  finally {
    child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), 2_000);
    try {
      await closed;
    }
    finally {
      clearTimeout(kill);
    }
  }
}

async function expectWebTool(url, token) {
  const response = await toolsList(url, token);
  assert.equal(response.status, 200);
  const { result } = await response.json();
  assert(result.tools.some(tool => tool.name === 'brave_web_search'));
}

await withPackagedServer({ BRAVE_MCP_HTTP_API_KEY: staticKey }, async (url) => {
  const rejected = await toolsList(url, 'wrong-static-key');
  assert.equal(rejected.status, 401);
  await rejected.body?.cancel();
  await expectWebTool(url, staticKey);
});

const issuer = `https://${host}:${await listen(provider)}`;
const oauthEnv = {
  NODE_EXTRA_CA_CERTS: certificate,
  BRAVE_MCP_REQUIRE_AUTH: 'true',
  BRAVE_MCP_OAUTH_ISSUER: issuer,
  BRAVE_MCP_OAUTH_RESOURCE_URL: resource,
  BRAVE_MCP_OAUTH_REQUIRED_SCOPES: scope,
};
try {
  await withPackagedServer(oauthEnv, async (url, challenge) => {
    assert(challenge.includes(`resource_metadata="https://mcp.example.com${metadataPath}"`));
    const metadata = await fetch(`${url}${metadataPath}`, { signal: AbortSignal.timeout(1_000) });
    assert.equal(metadata.status, 200);
    assert.deepEqual(await metadata.json(), { resource, authorization_servers: [issuer], scopes_supported: [scope] });

    const forbidden = await toolsList(url, accessToken(issuer, ''));
    assert.equal(forbidden.status, 403);
    assert.match(forbidden.headers.get('WWW-Authenticate') ?? '', /error="insufficient_scope"/);
    assert.equal((await forbidden.json()).error, 'insufficient_scope');
    await expectWebTool(url, accessToken(issuer, scope));
  });

  await withPackagedServer({
    ...oauthEnv,
    BRAVE_MCP_OAUTH_VERIFY_STRATEGY: 'introspect',
    BRAVE_MCP_OAUTH_CLIENT_ID: introspectionClientId,
    BRAVE_MCP_OAUTH_CLIENT_SECRET: introspectionSecret,
  }, async (url) => {
    await expectWebTool(url, fixtureAccessToken);
    const rejected = await toolsList(url, fixtureRefreshToken);
    assert.equal(rejected.status, 401);
    assert.match(rejected.headers.get('WWW-Authenticate') ?? '', /error="invalid_token"/);
    assert.equal((await rejected.json()).error, 'invalid_token');
    assert.deepEqual(introspectedTokens, new Set([fixtureAccessToken, fixtureRefreshToken]));
  });
}
finally {
  await close(provider);
}

console.log('Packaged HTTP static bearer, OAuth JWKS, and OAuth introspection smoke checks passed');
