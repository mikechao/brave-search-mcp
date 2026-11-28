#!/usr/bin/env node

import type { McpServer } from '@modelcontextprotocol/server';
import type { FeatureConfig } from './config-loader.js';
import process from 'node:process';
import { validateHttpApiKey } from './auth/http-api-key.js';
import { validateTransportAuthConfig } from './auth/startup-validation.js';
import { resolveRuntimeConfig } from './config-loader.js';
import { startServer } from './server-utils.js';
import { BraveMcpServer } from './server.js';

interface CliOptions {
  checkConfigPath?: string;
  isHttp: boolean;
  isUI: boolean;
}

function parseCliOptions(argv: readonly string[]): CliOptions {
  const checkConfigIndex = argv.indexOf('--check-config');
  let checkConfigPath: string | undefined;

  if (checkConfigIndex !== -1) {
    checkConfigPath = argv[checkConfigIndex + 1];
    if (!checkConfigPath || checkConfigPath.startsWith('--'))
      throw new Error('Error: --check-config requires a file path');
  }

  return {
    checkConfigPath,
    isHttp: argv.includes('--http'),
    isUI: argv.includes('--ui'),
  };
}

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
  const cliOptions = parseCliOptions(process.argv.slice(2));
  const runtimeConfig = resolveRuntimeConfig({
    env: process.env,
    explicitConfigPath: cliOptions.checkConfigPath,
    warn: message => console.warn(message),
  });

  if (cliOptions.checkConfigPath) {
    const { auth } = runtimeConfig.featureConfig;
    if (!auth.oauth && !auth.jwt && auth.httpApiKey !== undefined)
      validateHttpApiKey(auth.httpApiKey);
    console.log(JSON.stringify(runtimeConfig.maskedForDisplay, null, 2));
    return;
  }

  const braveApiKey = process.env.BRAVE_API_KEY;
  if (!braveApiKey) {
    console.error('Error: BRAVE_API_KEY environment variable is required');
    process.exit(1);
    return;
  }

  if (runtimeConfig.mode === 'file' && runtimeConfig.configPath)
    console.error(`Loaded config file: ${runtimeConfig.configPath}`);

  validateTransportAuthConfig(
    runtimeConfig.featureConfig.auth,
    cliOptions.isHttp,
    message => console.warn(message),
  );

  await startServer(
    createServerFactory(braveApiKey, cliOptions.isUI, runtimeConfig.featureConfig),
    cliOptions.isHttp,
    {
      ...runtimeConfig.featureConfig.server,
      auth: runtimeConfig.featureConfig.auth,
    },
  );
}

main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : `Failed to start MCP server: ${String(error)}`,
  );
  process.exit(1);
});
