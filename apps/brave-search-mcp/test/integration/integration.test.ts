import type { Client } from '@modelcontextprotocol/client';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import { OAUTH_FIXTURE_JWKS_PATH, startOAuthProviderStub } from '../helpers/oauth-fixtures.js';
import { connectStdio } from '../helpers/v2-stdio-client.js';

const run = promisify(execFile);

it('exits before listening when HTTP auth is required without a configured mechanism', async () => {
  await expect(run(process.execPath, ['dist/index.js', '--http'], {
    env: { BRAVE_API_KEY: 'fixture-brave-key', BRAVE_MCP_REQUIRE_AUTH: 'true', PORT: '0' },
    timeout: 3000,
  })).rejects.toMatchObject({
    code: 1,
    stdout: '',
    stderr: expect.stringContaining('BRAVE_MCP_REQUIRE_AUTH=true requires one of auth.httpApiKey, auth.jwt, or auth.oauth'),
  });
});

it.each([
  { problem: 'overflows', value: '9'.repeat(309) },
  { problem: 'exceeds the safe integer range', value: '9007199254740992' },
])('exits before listening when the JWT clock skew $problem', async ({ value }) => {
  const provider = await startOAuthProviderStub({ port: 0 });
  try {
    await expect(run(process.execPath, ['dist/index.js', '--http'], {
      env: {
        BRAVE_API_KEY: 'fixture-brave-key',
        BRAVE_MCP_JWKS_URI: `${provider.issuer}${OAUTH_FIXTURE_JWKS_PATH}`,
        BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS: value,
        HOST: '127.0.0.1',
        PORT: '0',
      },
      timeout: 3000,
    })).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringContaining('BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS must be a non-negative safe integer'),
    });
  }
  finally {
    await provider.close();
  }
});

it.each([
  {
    problem: 'invalid TOML',
    config: '[auth]\nhttpApiKey = "fixture-key-secret"\nrequireAuth =\n',
    diagnostic: /invalid TOML in .* at line \d+, column \d+/,
  },
  {
    problem: 'a key containing NUL',
    config: '[auth]\nhttpApiKey = "fixture-key-secret\\u0000"\n',
    diagnostic: /contains characters that cannot be sent in an HTTP header/,
  },
  {
    problem: 'a key containing characters outside the header byte range',
    config: '[auth]\nhttpApiKey = "fixture-key-secret€"\n',
    diagnostic: /contains characters that cannot be sent in an HTTP header/,
  },
])('rejects $problem in TOML preflight and startup without logging the key', async ({ config, diagnostic }) => {
  const temp = await mkdtemp(join(tmpdir(), 'brave-mcp-auth-'));
  const configPath = join(temp, 'config.toml');
  try {
    await writeFile(configPath, config);
    const preflight = run(process.execPath, ['dist/index.js', '--check-config', configPath], { env: {}, timeout: 3000 });
    const startup = run(process.execPath, ['dist/index.js', '--http'], {
      env: { BRAVE_API_KEY: 'fixture-brave-key', BRAVE_MCP_CONFIG: configPath, HOST: '127.0.0.1', PORT: '0' },
      timeout: 3000,
    });
    for (const result of await Promise.allSettled([preflight, startup])) {
      expect(result).toMatchObject({
        status: 'rejected',
        reason: { code: 1, stdout: '', stderr: expect.stringMatching(diagnostic) },
      });
      expect(result).toHaveProperty('reason.stderr', expect.not.stringContaining('fixture-key-secret'));
    }
  }
  finally {
    await rm(temp, { recursive: true, force: true });
  }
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
    env: { BRAVE_API_KEY: 'fixture-brave-key', BRAVE_MCP_HTTP_API_KEY: key, HOST: '127.0.0.1', PORT: '0' },
    timeout: 3000,
  });

  await expect(startup).rejects.toMatchObject({
    code: 1,
    stdout: '',
    stderr: expect.stringContaining('must not contain whitespace or commas'),
  });
  if (key)
    await expect(startup).rejects.toHaveProperty('stderr', expect.not.stringContaining(key));
});

it('rejects a whitespace-only TOML key when static auth is selected and ignores it when OAuth wins', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'brave-mcp-auth-'));
  const configPath = join(temp, 'config.toml');
  const key = ' \t ';
  const authConfig = `[auth]\nhttpApiKey = ${JSON.stringify(key)}\n`;
  const env = { BRAVE_API_KEY: 'fixture-brave-key', BRAVE_MCP_CONFIG: configPath, HOST: '127.0.0.1', PORT: '0' };
  try {
    await writeFile(configPath, authConfig);
    const selected = run(process.execPath, ['dist/index.js', '--http'], { env, timeout: 3000 });
    await expect(selected).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringContaining('must not contain whitespace or commas'),
    });
    await expect(selected).rejects.toHaveProperty('stderr', expect.not.stringContaining(key));

    const checkConfig = () => run(process.execPath, ['dist/index.js', '--check-config', configPath], { env: {}, timeout: 3000 });
    const preflight = checkConfig();
    await expect(preflight).rejects.toMatchObject({
      code: 1,
      stdout: '',
      stderr: expect.stringContaining('must not contain whitespace or commas'),
    });
    await expect(preflight).rejects.toHaveProperty('stderr', expect.not.stringContaining(key));

    await writeFile(configPath, `${authConfig}\n[auth.oauth]\nissuer = "https://issuer.example.invalid"\n`);
    const { stdout: maskedConfig } = await checkConfig();
    expect(JSON.parse(maskedConfig).auth.httpApiKey).toBe('***');

    const provider = await startOAuthProviderStub({ port: 0 });
    try {
      await writeFile(configPath, `${authConfig}\n[auth.oauth]\nissuer = "${provider.issuer}"\n`);
      const startup = run(process.execPath, ['dist/index.js', '--http'], { env, timeout: 3000 });
      // Windows may terminate the child without running its SIGTERM handler.
      const stopped = startup.catch(() => {});
      let stdout = '';
      let stderr = '';
      startup.child.stdout?.on('data', (chunk) => {
        stdout += String(chunk);
      });
      startup.child.stderr?.on('data', (chunk) => {
        stderr += String(chunk);
      });
      try {
        await vi.waitFor(() => {
          expect(stdout).toContain('Server listening on http://127.0.0.1:0/mcp');
          expect(stderr).toContain('auth.httpApiKey is ignored in HTTP mode because auth.oauth takes precedence');
        }, { timeout: 3000 });
        expect(stderr).not.toContain(key);
      }
      finally {
        startup.child.kill();
        await stopped;
      }
    }
    finally {
      await provider.close();
    }
  }
  finally {
    await rm(temp, { recursive: true, force: true });
  }
});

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
      const result = await client.callTool({ name: TOOL_NAMES.web, arguments: {
        query: 'vitest testing framework',
        count: 3,
      } });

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
      const result = await client.callTool({ name: TOOL_NAMES.image, arguments: {
        query: 'cats',
        count: 3,
      } });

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
