import type { Client } from '@modelcontextprotocol/client';
import { execFile } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import {
  OAUTH_FIXTURE_AUDIENCE,
  OAUTH_FIXTURE_ISSUER,
  OAUTH_FIXTURE_RESOURCE_URL,
  startOAuthProviderStub,
} from '../helpers/oauth-fixtures.js';
import { connectStdio } from '../helpers/v2-stdio-client.js';

const run = promisify(execFile);

it.each([
  { transport: 'default stdio', flags: [] },
  { transport: 'explicit --stdio', flags: ['--stdio'] },
])('starts $transport and warns about inherited HTTP auth settings', async ({ flags }) => {
  const upstream = vi.fn();
  const provider = await startOAuthProviderStub({ port: 0, onRequest: upstream });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/index.js', ...flags],
    env: {
      BRAVE_API_KEY: 'fixture-brave-key',
      BRAVE_MCP_REQUIRE_AUTH: 'invalid',
      BRAVE_MCP_OAUTH_ISSUER: provider.issuer,
      BRAVE_MCP_OAUTH_AUDIENCE: ' ',
      BRAVE_MCP_OAUTH_VERIFY_STRATEGY: '',
      BRAVE_MCP_OAUTH_CLIENT_ID: '',
      BRAVE_MCP_OAUTH_CLIENT_SECRET: '',
      BRAVE_MCP_JWKS_URI: '',
      BRAVE_MCP_AUTH_AUDIENCE: '',
      BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS: '',
    },
    stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => {
    stderr += String(chunk);
  });
  try {
    const client = await connectStdio(transport);
    try {
      await vi.waitFor(() =>
        expect(stderr).toContain('HTTP auth configuration is ignored in stdio mode'),
      );
      const { tools } = await client.listTools();
      expect(tools.map(tool => tool.name)).toContain(TOOL_NAMES.web);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      await client.close();
    }
  } finally {
    await provider.close();
  }
});

it('exits before listening when HTTP auth is required without a configured mechanism', async () => {
  await expect(
    run(process.execPath, ['dist/index.js', '--http'], {
      env: { BRAVE_API_KEY: 'fixture-brave-key', BRAVE_MCP_REQUIRE_AUTH: 'true', PORT: '0' },
      timeout: 3000,
    }),
  ).rejects.toMatchObject({
    code: 1,
    stdout: '',
    stderr: expect.stringContaining(
      'BRAVE_MCP_REQUIRE_AUTH=true requires auth.httpApiKey or auth.oauth',
    ),
  });
});

it.each([
  {
    problem: 'OAuth has no public resource URL or audience',
    env: { BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER },
    error: 'BRAVE_MCP_OAUTH_AUDIENCE',
  },
  {
    problem: 'OAuth has only an opaque audience and no public resource URL',
    env: {
      BRAVE_MCP_OAUTH_ISSUER: OAUTH_FIXTURE_ISSUER,
      BRAVE_MCP_OAUTH_AUDIENCE: OAUTH_FIXTURE_AUDIENCE,
    },
    error: 'OAuth requires the public HTTPS /mcp URL',
  },
  {
    problem: 'OAuth audience is configured without an issuer alongside a static key',
    env: {
      BRAVE_MCP_OAUTH_AUDIENCE: OAUTH_FIXTURE_AUDIENCE,
      BRAVE_MCP_HTTP_API_KEY: 'fixture-http-key',
    },
    error: 'auth.oauth.issuer is required',
  },
  ...['BRAVE_MCP_JWKS_URI', 'BRAVE_MCP_AUTH_AUDIENCE', 'BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS'].map(
    name => ({
      problem: `removed ${name} is blank alongside a static key`,
      env: { [name]: '', BRAVE_MCP_HTTP_API_KEY: 'fixture-http-key' },
      error: `standalone JWT authentication was removed. Unset ${name}`,
    }),
  ),
  {
    problem: 'a request cap is configured',
    env: { BRAVE_MCP_REQUEST_LIMIT: '1', BRAVE_MCP_HTTP_API_KEY: 'fixture-http-key' },
    error: 'BRAVE_MCP_REQUEST_LIMIT is supported only in stdio mode',
  },
])('exits before listening when $problem', async ({ env, error }) => {
  await expect(
    run(process.execPath, ['dist/index.js', '--http'], {
      env: { ...env, BRAVE_API_KEY: 'fixture-brave-key', PORT: '0' },
      timeout: 3000,
    }),
  ).rejects.toMatchObject({
    code: 1,
    stdout: '',
    stderr: expect.stringContaining(error),
  });
});

it.each([undefined, 'false'])(
  'starts standalone HTTP with blank OAuth settings and requireAuth=%s',
  async requireAuth => {
    const startup = run(process.execPath, ['dist/index.js', '--http'], {
      env: {
        BRAVE_API_KEY: 'fixture-brave-key',
        BRAVE_MCP_REQUIRE_AUTH: requireAuth,
        BRAVE_MCP_OAUTH_AUDIENCE: ' ',
        BRAVE_MCP_OAUTH_VERIFY_STRATEGY: '',
        BRAVE_MCP_OAUTH_CLIENT_ID: '',
        BRAVE_MCP_OAUTH_CLIENT_SECRET: '',
        HOST: '127.0.0.1',
        PORT: '0',
      },
      timeout: 3000,
    });
    const stopped = startup.catch(() => {});
    let stdout = '';
    startup.child.stdout?.on('data', chunk => {
      stdout += String(chunk);
    });
    try {
      await vi.waitFor(
        () => expect(stdout).toContain('Server listening on http://127.0.0.1:0/mcp'),
        { timeout: 3000 },
      );
    } finally {
      startup.child.kill();
      await stopped;
    }
  },
);

it('rejects a static key outside the HTTP header byte range without logging it', async () => {
  const key = 'fixture-key-secret€';
  const startup = run(process.execPath, ['dist/index.js', '--http'], {
    env: {
      BRAVE_API_KEY: 'fixture-brave-key',
      BRAVE_MCP_HTTP_API_KEY: key,
      HOST: '127.0.0.1',
      PORT: '0',
    },
    timeout: 3000,
  });
  await expect(startup).rejects.toMatchObject({
    code: 1,
    stdout: '',
    stderr: expect.stringContaining('contains characters that cannot be sent in an HTTP header'),
  });
  await expect(startup).rejects.toHaveProperty(
    'stderr',
    expect.not.stringContaining('fixture-key-secret'),
  );
});

it.each([
  { problem: 'an interior space', key: 'fixture unusable-key' },
  { problem: 'a comma', key: 'fixture,unusable-key' },
  { problem: 'leading whitespace', key: ' fixture-unusable-key' },
  { problem: 'trailing whitespace', key: 'fixture-unusable-key ' },
  { problem: 'only whitespace', key: ' \t ' },
  { problem: 'an empty value', key: '' },
])('exits before listening when the selected environment key has $problem', async ({ key }) => {
  const startup = run(process.execPath, ['dist/index.js', '--http'], {
    env: {
      BRAVE_API_KEY: 'fixture-brave-key',
      BRAVE_MCP_HTTP_API_KEY: key,
      HOST: '127.0.0.1',
      PORT: '0',
    },
    timeout: 3000,
  });

  await expect(startup).rejects.toMatchObject({
    code: 1,
    stdout: '',
    stderr: expect.stringContaining('must not contain whitespace or commas'),
  });
  if (key) await expect(startup).rejects.toHaveProperty('stderr', expect.not.stringContaining(key));
});

it('starts with OAuth when a lower-priority static key is invalid', async () => {
  const provider = await startOAuthProviderStub({ port: 0 });
  try {
    const key = ' \t ';
    const startup = run(process.execPath, ['dist/index.js', '--http'], {
      env: {
        BRAVE_API_KEY: 'fixture-brave-key',
        BRAVE_MCP_HTTP_API_KEY: key,
        BRAVE_MCP_OAUTH_ISSUER: provider.issuer,
        BRAVE_MCP_OAUTH_AUDIENCE: OAUTH_FIXTURE_AUDIENCE,
        BRAVE_MCP_OAUTH_RESOURCE_URL: OAUTH_FIXTURE_RESOURCE_URL,
        HOST: '127.0.0.1',
        PORT: '0',
      },
      timeout: 3000,
    });
    // Windows may terminate the child without running its SIGTERM handler.
    const stopped = startup.catch(() => {});
    let stdout = '';
    let stderr = '';
    startup.child.stdout?.on('data', chunk => {
      stdout += String(chunk);
    });
    startup.child.stderr?.on('data', chunk => {
      stderr += String(chunk);
    });
    try {
      await vi.waitFor(
        () => {
          expect(stdout).toContain('Server listening on http://127.0.0.1:0/mcp');
          expect(stderr).toContain(
            'auth.httpApiKey is ignored in HTTP mode because auth.oauth takes precedence',
          );
        },
        { timeout: 3000 },
      );
      expect(stderr).not.toContain(key);
    } finally {
      startup.child.kill();
      await stopped;
    }
  } finally {
    await provider.close();
  }
});

it('enforces JWT introspection through the built standalone HTTP CLI', async () => {
  const tlsDirectory = fileURLToPath(new URL('../fixtures/loopback-tls/', import.meta.url));
  const { stdout } = await run(process.execPath, [
    'scripts/smoke-http-auth.mjs',
    tlsDirectory,
    process.execPath,
    'dist/index.js',
  ]);
  expect(stdout).toContain('and JWT introspection smoke checks passed');
}, 30_000);

/**
 * Integration tests for Brave Search MCP Server.
 *
 * These tests spawn the actual server and test tool registration and execution.
 * Note: Tests that call tools will make real API requests unless mocked at server level.
 *
 * To run with a real API key, set BRAVE_API_KEY environment variable.
 * Live tool execution tests are skipped when no API key is configured.
 */
describe('brave search mcp server integration', () => {
  let client: Client;
  const expectedToolNames = Object.values(TOOL_NAMES);

  beforeAll(async () => {
    client = await connectStdio({
      command: 'node',
      args: ['dist/index.js'],
      env: {
        BRAVE_API_KEY: process.env.BRAVE_API_KEY || 'test-api-key',
      },
    });
  }, 30000);

  afterAll(async () => {
    await client?.close();
  });

  describe('tool registration', () => {
    it(`should have ${TOOL_NAMES.web} tool`, async () => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map(t => t.name);
      expect(toolNames).toContain(TOOL_NAMES.web);
    });

    it(`should have ${TOOL_NAMES.image} tool`, async () => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map(t => t.name);
      expect(toolNames).toContain(TOOL_NAMES.image);
    });

    it(`should have ${TOOL_NAMES.news} tool`, async () => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map(t => t.name);
      expect(toolNames).toContain(TOOL_NAMES.news);
    });

    it(`should have ${TOOL_NAMES.video} tool`, async () => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map(t => t.name);
      expect(toolNames).toContain(TOOL_NAMES.video);
    });

    it(`should have ${TOOL_NAMES.local} tool`, async () => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map(t => t.name);
      expect(toolNames).toContain(TOOL_NAMES.local);
    });

    it(`should have ${TOOL_NAMES.llmContext} tool`, async () => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map(t => t.name);
      expect(toolNames).toContain(TOOL_NAMES.llmContext);
    });

    it('should have exactly 6 tools registered', async () => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map(t => t.name);

      expect(toolNames).toEqual(expect.arrayContaining(expectedToolNames));
      expect(tools.tools).toHaveLength(expectedToolNames.length);
    });
  });

  describe('tool metadata', () => {
    it(`${TOOL_NAMES.web} should have correct description`, async () => {
      const tools = await client.listTools();
      const webSearchTool = tools.tools.find(t => t.name === TOOL_NAMES.web);
      expect(webSearchTool).toBeDefined();
      expect(webSearchTool?.description).toContain('web');
    });

    it('tools should have inputSchema defined', async () => {
      const tools = await client.listTools();
      for (const tool of tools.tools) {
        expect(tool.inputSchema).toBeDefined();
      }
    });
  });

  // Skip API tests when no real API key is provided
  describe.skipIf(!process.env.BRAVE_API_KEY)('tool execution (requires BRAVE_API_KEY)', () => {
    it(`${TOOL_NAMES.web} should return results for a query`, async () => {
      const result = await client.callTool({
        name: TOOL_NAMES.web,
        arguments: {
          query: 'vitest testing framework',
          count: 3,
        },
      });

      expect(result).toBeDefined();
      expect(result.isError).toBeFalsy();
      expect('content' in result).toBe(true);
      if ('content' in result) {
        const content = result.content as { type: string }[];
        expect(content).toBeDefined();
        expect(content.length).toBeGreaterThan(0);
        expect(content[0].type).toBe('text');
      }
    }, 30000);

    it(`${TOOL_NAMES.image} should return results for a query`, async () => {
      const result = await client.callTool({
        name: TOOL_NAMES.image,
        arguments: {
          query: 'cats',
          count: 3,
        },
      });

      expect(result).toBeDefined();
      expect('content' in result).toBe(true);
      expect('isError' in result ? result.isError : false).not.toBe(true);
      if ('content' in result) {
        const content = result.content as Array<{ type: string; text?: string }>;
        expect(content).toBeDefined();
        expect(content.length).toBeGreaterThan(0);
        expect(content[0]?.type).toBe('text');
      }
    }, 30000);
  });
});
