import type { McpServer } from '@modelcontextprotocol/server';
import type { HttpHandlerOptions } from './http-handler.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import process from 'node:process';
import { serve } from '@hono/node-server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { runWithCallerIdentity } from './auth/identity-context.js';
import { createHttpHandler } from './http-handler.js';

export type StartServerOptions = HttpHandlerOptions;

class CallerContextStdioTransport extends StdioServerTransport {
  override start(): Promise<void> {
    // Stdin emits from outside the caller context in which the server starts.
    if (this.onmessage)
      this.onmessage = AsyncLocalStorage.bind(this.onmessage);
    return super.start();
  }
}

/**
 * Starts an MCP server using the appropriate transport based on command-line arguments.
 *
 * If `--stdio` is passed, uses stdio transport. Otherwise, uses Streamable HTTP transport.
 *
 * @param createServer - Factory function that creates a new McpServer instance.
 */
export async function startServer(
  createServer: () => McpServer,
  isHttp: boolean = false,
  options?: StartServerOptions,
): Promise<void> {
  try {
    if (isHttp) {
      await startStreamableHttpServer(createServer, options);
    }
    else {
      await startStdioServer(createServer, options);
    }
  }
  catch (e) {
    console.error(e);
    process.exit(1);
  }
}

/**
 * Starts an MCP server with stdio transport.
 *
 * @param createServer - Factory function that creates a new McpServer instance.
 */
export async function startStdioServer(
  createServer: () => McpServer,
  options?: StartServerOptions,
): Promise<void> {
  const callerId = options?.auth?.callerId;
  const identity = callerId
    ? { transport: 'stdio' as const, authSource: 'stdio-env' as const, callerId }
    : { transport: 'stdio' as const, authSource: 'stdio-process' as const };

  runWithCallerIdentity(identity, () => {
    serveStdio(createServer, {
      legacy: 'reject',
      transport: new CallerContextStdioTransport(),
      onerror: error => console.error('MCP stdio error:', error),
    });
  });
}

/**
 * Starts an MCP server with Streamable HTTP transport in stateless mode
 * using the Node listener adapter and the shared Web handler.
 *
 * Each request creates a fresh server and transport instance (no session tracking).
 *
 * The server listens on the port specified by the PORT environment variable,
 * defaulting to 3001 if not set.
 *
 * @param createServer - Factory function that creates a new McpServer instance per request.
 */
export async function startStreamableHttpServer(
  createServer: () => McpServer,
  options?: StartServerOptions,
): Promise<void> {
  const port = Number.parseInt(process.env.PORT ?? '3001', 10);
  const hostname = process.env.HOST ?? '0.0.0.0';
  if (!options?.allowedHosts?.length && (hostname === '0.0.0.0' || hostname === '::')) {
    console.warn(
      `Warning: Server is binding to ${hostname} without DNS rebinding protection. `
      + 'Consider using the ALLOWED_HOSTS environment variable in env mode or [server].allowedHosts in file mode to restrict allowed hosts, '
      + 'or use authentication to protect your server.',
    );
  }

  const handler = await createHttpHandler(createServer, options, hostname);

  let resolveServerStarted!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveServerStarted = resolve;
  });

  const httpServer = serve({
    fetch: handler.fetch,
    port,
    hostname,
  }, () => {
    console.log(`Server listening on http://${hostname}:${port}/mcp`);
    resolveServerStarted();
  });

  const shutdown = () => {
    console.log('\nShutting down...');
    void handler.close()
      .catch(error => console.error('MCP shutdown error:', error))
      .finally(() => httpServer.close(() => process.exit(0)));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return promise;
}
