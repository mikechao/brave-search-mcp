import type { Client } from '@modelcontextprotocol/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import { connectStdio } from '../helpers/v2-stdio-client.js';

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
