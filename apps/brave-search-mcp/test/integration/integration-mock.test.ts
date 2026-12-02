import type { Buffer } from 'node:buffer';
import type { Client } from '@modelcontextprotocol/client';
import { createHash } from 'node:crypto';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import { connectStdio } from '../helpers/v2-stdio-client.js';
import { getStructuredContent } from '../unit/tool-result-helpers.js';

/**
 * Integration tests for Brave Search MCP Server using MockBraveSearch.
 *
 * These tests spawn the test server (with mocked BraveSearch) and verify
 * that tool execution returns the expected mock responses.
 *
 * Run `pnpm build:test-server` before running these tests.
 */
describe('brave search mcp server integration (mocked)', () => {
  let client: Client;
  let enforcedClient: Client;
  const expectedToolNames = Object.values(TOOL_NAMES);

  beforeAll(async () => {
    client = await connectStdio({
      command: 'node',
      args: ['.test-build/test-server.js'],
    });
    enforcedClient = await connectStdio({
      command: 'node',
      args: ['.test-build/test-server.js'],
      env: { BRAVE_MCP_REQUIRE_JUSTIFICATION: 'true' },
    });
  }, 30000);

  afterAll(async () => {
    await Promise.all([client?.close(), enforcedClient?.close()]);
  });

  describe('tool registration', () => {
    it('should have all 6 tools registered', async () => {
      const tools = await client.listTools();
      const toolNames = tools.tools.map(t => t.name);

      expect(toolNames).toEqual(expect.arrayContaining(expectedToolNames));
      expect(tools.tools).toHaveLength(expectedToolNames.length);
      for (const tool of tools.tools) expect(tool.outputSchema).toMatchObject({ type: 'object' });
    });
  });

  it.each([
    { mode: 'legacy', revision: '2025-11-25' },
    { mode: { pin: '2026-07-28' }, revision: '2026-07-28' },
  ] as const)(
    'enforces stdio limits and audits each call on $revision',
    async ({ mode, revision }) => {
      const transport = new StdioClientTransport({
        command: 'node',
        args: ['.test-build/test-server.js'],
        env: {
          BRAVE_MCP_REQUEST_LIMIT: '1',
          BRAVE_MCP_AUDIT_LOG: 'true',
          BRAVE_MCP_CALLER_ID: 'integration-caller',
        },
        stderr: 'pipe',
      });
      let stderr = '';
      transport.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      const guardedClient = await connectStdio(transport, mode);
      try {
        expect(guardedClient.getNegotiatedProtocolVersion()).toBe(revision);
        const { tools } = await guardedClient.listTools();
        expect(tools.map(tool => tool.name)).toContain(TOOL_NAMES.web);
        const firstQuery = 'test';
        const secondQuery = 'test 2';
        const first = await guardedClient.callTool({
          name: TOOL_NAMES.web,
          arguments: { query: firstQuery },
        });
        expect(first.isError).toBeFalsy();
        const second = await guardedClient.callTool({
          name: TOOL_NAMES.web,
          arguments: { query: secondQuery },
        });
        expect(second.isError).toBe(true);
        expect(second.content[0]).toMatchObject({
          type: 'text',
          text: expect.stringMatching(/\[POLICY:DENIED\].*Request limit of 1 exceeded/s),
        });
        const auditLines = () =>
          stderr
            .split('\n')
            .slice(0, -1)
            .filter(line => line.startsWith('{'));
        await expect.poll(auditLines).toHaveLength(2);
        const events = auditLines().map(line => JSON.parse(line));
        for (const event of events) {
          expect(event).toMatchObject({
            callerId: 'integration-caller',
            authSource: 'stdio-env',
            transport: 'stdio',
            requestId: expect.any(String),
          });
        }
        expect(events[0].requestId).not.toEqual(events[1].requestId);
        expect(events).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              queryHash: createHash('sha256').update(firstQuery).digest('hex'),
              outcome: 'success',
            }),
            expect.objectContaining({
              queryHash: createHash('sha256').update(secondQuery).digest('hex'),
              outcome: 'denied',
              denyCode: 'RATE_LIMITED',
            }),
          ]),
        );
      } finally {
        await guardedClient.close();
      }
    },
    30_000,
  );

  it.each(['', '1oops'])(
    'allows two stdio calls with BRAVE_MCP_REQUEST_LIMIT="%s"',
    async requestLimit => {
      const unguardedClient = await connectStdio({
        command: 'node',
        args: ['.test-build/test-server.js'],
        env: { BRAVE_MCP_REQUEST_LIMIT: requestLimit },
      });
      try {
        const first = await unguardedClient.callTool({
          name: TOOL_NAMES.web,
          arguments: { query: 'test' },
        });
        const second = await unguardedClient.callTool({
          name: TOOL_NAMES.web,
          arguments: { query: 'test 2' },
        });
        expect(first.isError).toBeFalsy();
        expect(second.isError).toBeFalsy();
      } finally {
        await unguardedClient.close();
      }
    },
    30_000,
  );

  describe('tool execution with mocks', () => {
    it.each([
      { name: TOOL_NAMES.web, field: 'items', expectedItem: { title: 'Test Result 1' } },
      { name: TOOL_NAMES.image, field: 'items', expectedItem: { title: 'Test Image 1' } },
      { name: TOOL_NAMES.news, field: 'items', expectedItem: { title: 'Test News Article' } },
      { name: TOOL_NAMES.video, field: 'items', expectedItem: { title: 'Test Video' } },
      {
        name: TOOL_NAMES.local,
        field: 'webFallbackItems',
        expectedItem: { title: 'Test Result 1' },
      },
      {
        name: TOOL_NAMES.llmContext,
        field: 'items',
        expectedItem: {
          title: 'Test Context',
          snippets: [{ details: [true, null] }, 'A test snippet.'],
        },
      },
    ])(
      '$name returns schema-validated structured results',
      async ({ name, field, expectedItem }) => {
        const args =
          name === TOOL_NAMES.llmContext
            ? { query: 'test query', responseMode: 'full' }
            : { query: 'test query', count: 3 };
        const result = await client.callTool({ name, arguments: args });

        expect(getStructuredContent(result)).toMatchObject({
          [field]: expect.arrayContaining([expect.objectContaining(expectedItem)]),
        });
      },
      30000,
    );

    it('denies requests without justification when enforcement is enabled', async () => {
      const result = await enforcedClient.callTool({
        name: TOOL_NAMES.web,
        arguments: {
          query: 'test query',
          count: 3,
        },
      });

      expect('isError' in result ? result.isError : false).toBe(true);
      if ('content' in result) {
        const content = result.content as Array<{ type: string; text?: string }>;
        expect(content[0]?.type).toBe('text');
        expect(content[0]?.text).toContain('[POLICY:DENIED]');
        expect(content[0]?.text).toContain('justification is required');
      }
    }, 30000);

    it('allows equivalent requests when justification is supplied', async () => {
      const result = await enforcedClient.callTool({
        name: TOOL_NAMES.web,
        arguments: {
          query: 'test query',
          count: 3,
          justification: 'User requested a web search',
        },
      });

      expect(result).toBeDefined();
      expect('isError' in result ? result.isError : false).not.toBe(true);
      if ('content' in result) {
        const content = result.content as Array<{ type: string; text?: string }>;
        expect(content[0]?.type).toBe('text');
      }
    }, 30000);
  });
});
