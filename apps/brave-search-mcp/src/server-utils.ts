/**
 * Shared utilities for running MCP servers with various transports.
 */

import type { McpServer } from '@modelcontextprotocol/server';
import type { CallerIdentity } from './auth/identity-context.js';
import type { AuthConfig, ServerFeatureConfig } from './config-loader.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import process from 'node:process';
import { serve } from '@hono/node-server';
import { createMcpHandler, localhostAllowedOrigins, originValidationResponse } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { resolveAuthenticatedHttpIdentity } from './auth/http-api-key.js';
import { createRequestContext, runWithCallerIdentity, runWithRequestContext } from './auth/identity-context.js';
import { createJwtIdentityResolver } from './auth/jwt-bearer.js';
import {
  buildOAuthProtectedResourceMetadata,
  buildOAuthUnauthorizedHeaders,
  createOAuthIdentityResolver,
  OAUTH_PROTECTED_RESOURCE_METADATA_PATH,
} from './auth/oauth-resource-server.js';

export interface StartServerOptions extends ServerFeatureConfig {
  auth?: AuthConfig;
}

const HTTP_UNAUTHORIZED_HEADERS = {
  'content-type': 'application/json',
  'www-authenticate': 'Bearer realm="brave-search-mcp"',
};

const HTTP_ANONYMOUS_IDENTITY: CallerIdentity = {
  transport: 'http',
  authSource: 'none',
};

class CallerContextStdioTransport extends StdioServerTransport {
  override start(): Promise<void> {
    // Stdin emits from outside the caller context in which the server starts.
    if (this.onmessage)
      this.onmessage = AsyncLocalStorage.bind(this.onmessage);
    return super.start();
  }
}

const CALLER_IDENTITY_CONTEXT_KEY = 'callerIdentity';

interface HonoVariables {
  Variables: {
    callerIdentity: CallerIdentity;
  };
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
 * using Hono and the SDK HTTP handler.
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
  const allowedHosts = options?.allowedHosts;
  const app = new Hono<HonoVariables>();

  // Protect configured hosts and loopback bindings against DNS rebinding.
  const localhostHosts = localhostAllowedOrigins();
  const isLoopback = localhostHosts.includes(hostname) || hostname === '::1';
  const trustedHosts = allowedHosts?.length ? allowedHosts : isLoopback ? localhostHosts : undefined;
  if (trustedHosts) {
    app.use('*', async (c, next) => {
      const host = c.req.header('host')?.replace(/:\d+$/, '');
      if (!host || !trustedHosts.includes(host)) {
        return c.json({ error: 'Forbidden: invalid Host header' }, 403);
      }
      await next();
    });
  }
  else if (hostname === '0.0.0.0' || hostname === '::') {
    console.warn(
      `Warning: Server is binding to ${hostname} without DNS rebinding protection. `
      + 'Consider using the ALLOWED_HOSTS environment variable in env mode or [server].allowedHosts in file mode to restrict allowed hosts, '
      + 'or use authentication to protect your server.',
    );
  }

  const allowedOrigins = options?.allowedOrigins?.map(origin => origin.includes('://') ? origin : origin.toLowerCase());
  const trustedOrigins = allowedOrigins ?? (isLoopback ? localhostHosts : undefined);
  if (trustedOrigins) {
    app.use('/mcp', async (c, next) => {
      const rejected = originValidationResponse(c.req.raw, trustedOrigins);
      if (rejected)
        return rejected;
      await next();
    });
  }
  app.use('*', cors());

  const oauthConfig = options?.auth?.oauth;
  const oauthIdentityResolver = oauthConfig
    ? await createOAuthIdentityResolver(oauthConfig)
    : undefined;
  const httpApiKey = oauthIdentityResolver || options?.auth?.jwt ? undefined : options?.auth?.httpApiKey;
  const jwtIdentityResolver = oauthIdentityResolver
    ? undefined
    : options?.auth?.jwt
      ? await createJwtIdentityResolver(options.auth.jwt)
      : undefined;

  if (oauthConfig) {
    app.get(OAUTH_PROTECTED_RESOURCE_METADATA_PATH, c =>
      c.json(buildOAuthProtectedResourceMetadata(c.req.url, oauthConfig)));
  }

  app.use('/mcp', async (c, next) => {
    const authorizationHeader = c.req.header('authorization');
    let identity: CallerIdentity | undefined;

    if (oauthIdentityResolver) {
      identity = await oauthIdentityResolver(authorizationHeader);
    }
    else if (jwtIdentityResolver) {
      identity = await jwtIdentityResolver(authorizationHeader);
    }
    else if (httpApiKey) {
      identity = resolveAuthenticatedHttpIdentity(httpApiKey, authorizationHeader);
    }
    else {
      identity = HTTP_ANONYMOUS_IDENTITY;
    }

    if (!identity) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        {
          status: 401,
          headers: oauthIdentityResolver
            ? buildOAuthUnauthorizedHeaders(c.req.url)
            : HTTP_UNAUTHORIZED_HEADERS,
        },
      );
    }

    c.set(CALLER_IDENTITY_CONTEXT_KEY, identity);
    await next();
  });

  const handler = createMcpHandler(createServer, { legacy: 'reject' });
  app.all('/mcp', async (c) => {
    const identity = (c.get(CALLER_IDENTITY_CONTEXT_KEY) as CallerIdentity | undefined) ?? HTTP_ANONYMOUS_IDENTITY;
    return runWithRequestContext(
      createRequestContext(identity),
      async () => {
        try {
          return await handler.fetch(c.req.raw);
        }
        catch (error) {
          console.error('MCP error:', error);
          return c.json({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error' },
            id: null,
          }, 500);
        }
      },
    );
  });

  let resolveServerStarted!: () => void;
  const promise = new Promise<void>((resolve) => {
    resolveServerStarted = resolve;
  });

  const httpServer = serve({
    fetch: app.fetch,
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
