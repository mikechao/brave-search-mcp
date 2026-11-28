#!/usr/bin/env node
/**
 * Test server entry point with MockBraveSearch.
 * Used for integration testing with an MCP client pinned to 2026-07-28 and no live API calls.
 *
 * Usage:
 *   node .test-build/test-server.js
 *   node .test-build/test-server.js --http
 */

import type { McpServer } from '@modelcontextprotocol/server';
import type { BraveSearch } from 'brave-search';
import process from 'node:process';
import { resolveRuntimeConfig } from '../src/config-loader.js';
import { startServer } from '../src/server-utils.js';
import { BraveMcpServer } from '../src/server.js';
import { createMockBraveSearch } from './mocks/index.js';

const runtimeConfig = resolveRuntimeConfig({
  env: process.env,
  warn: message => console.warn(message),
});

function createServer(): McpServer {
  const isUI = process.argv.includes('--ui');

  // Create mock BraveSearch with predefined responses
  const mockBraveSearch = createMockBraveSearch();
  mockBraveSearch.llmContextSearch.mockResolvedValue({
    grounding: {
      generic: [{
        title: 'Test Context',
        url: 'https://example.com/context',
        snippets: ['{"details":[true,null]}', 'A test snippet.'],
      }],
    },
    sources: {},
  });

  // Create server with injected mock
  return new BraveMcpServer(
    'mock-api-key',
    isUI,
    mockBraveSearch as unknown as BraveSearch,
    runtimeConfig.featureConfig,
  ).serverInstance;
}

const http = process.argv.includes('--http');

startServer(createServer, http, {
  ...runtimeConfig.featureConfig.server,
  auth: runtimeConfig.featureConfig.auth,
}).catch((error) => {
  console.error('Failed to start test MCP server:', error);
  process.exit(1);
});
