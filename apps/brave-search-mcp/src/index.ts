#!/usr/bin/env node

import type { McpServer } from '@modelcontextprotocol/server';
import type { FeatureConfig } from './config-loader.js';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { validateHttpAuthConfig, warnIgnoredHttpAuthEnv } from './auth/startup-validation.js';
import { resolveRuntimeConfig, validateTransportGuardrailConfig } from './config-loader.js';
import { startServer } from './server-utils.js';
import { BraveMcpServer } from './server.js';

function createServerFactory(apiKey: string, isUI: boolean, featureConfig: FeatureConfig): () => McpServer {
  return () => {
    try {
      return new BraveMcpServer(apiKey, isUI, undefined, featureConfig).serverInstance;
    }
    catch (error) {
      console.error(`Error: Failed to start server: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
      return undefined as never;
    }
  };
}

async function main(): Promise<void> {
  const { values: { http: isHttp, ui: isUI } } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      http: { type: 'boolean', default: false },
      // Existing launchers can explicitly request the default transport.
      stdio: { type: 'boolean' },
      ui: { type: 'boolean', default: process.env.BRAVE_MCP_UI === 'true' },
    },
  });
  const featureConfig = resolveRuntimeConfig(process.env, isHttp);

  const braveApiKey = process.env.BRAVE_API_KEY;
  if (!braveApiKey) {
    console.error('Error: BRAVE_API_KEY environment variable is required');
    process.exit(1);
    return;
  }

  if (isHttp)
    validateHttpAuthConfig(featureConfig.auth, message => console.warn(message));
  else
    warnIgnoredHttpAuthEnv(process.env, message => console.warn(message));
  validateTransportGuardrailConfig(featureConfig.guardrail, isHttp);

  await startServer(
    createServerFactory(braveApiKey, isUI, featureConfig),
    isHttp,
    {
      ...featureConfig.server,
      auth: featureConfig.auth,
    },
  );
}

main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : `Failed to start MCP server: ${String(error)}`,
  );
  process.exit(1);
});
