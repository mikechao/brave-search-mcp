/**
 * Shared utilities for running MCP servers with various transports.
 */

import type { AuthInfo, AuthMetadataOptions, McpServer, OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { Context } from 'hono';
import type { CallerIdentity } from './auth/identity-context.js';
import type { AuthConfig, ServerFeatureConfig } from './config-loader.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import process from 'node:process';
import { serve } from '@hono/node-server';
import { bearerAuthChallengeResponse, createMcpHandler, getOAuthProtectedResourceMetadataUrl as getCanonicalMetadataUrl, localhostAllowedOrigins, oauthMetadataResponse, originValidationResponse, requireBearerAuth } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { invalidBearerToken } from './auth/bearer-token.js';
import { createHttpApiKeyVerifier } from './auth/http-api-key.js';
import { createRequestContext, runWithCallerIdentity, runWithRequestContext } from './auth/identity-context.js';
import { createJwtTokenVerifier } from './auth/jwt-bearer.js';
import {
  buildOAuthProtectedResourceMetadata,
  createOAuthAuthentication,
  getOAuthProtectedResourceMetadataUrl,
  OAUTH_PROTECTED_RESOURCE_METADATA_PATH,
} from './auth/oauth-resource-server.js';

export interface StartServerOptions extends ServerFeatureConfig {
  auth?: AuthConfig;
}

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

interface HttpAuthentication {
  authSource: 'oauth' | 'jwt' | 'http-api-key';
  verifier: OAuthTokenVerifier;
  expectedResource?: URL;
  resourceUrl?: URL;
  requiredScopes?: string[];
}

async function createHttpAuthentication(auth: AuthConfig | undefined): Promise<HttpAuthentication | undefined> {
  if (auth?.oauth)
    return { authSource: 'oauth', ...await createOAuthAuthentication(auth.oauth) };
  if (auth?.jwt)
    return { authSource: 'jwt', verifier: await createJwtTokenVerifier(auth.jwt) };
  if (auth?.httpApiKey !== undefined)
    return { authSource: 'http-api-key', verifier: createHttpApiKeyVerifier(auth.httpApiKey) };
  return undefined;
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
  const app = new Hono();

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
  const oauthConfig = options?.auth?.oauth;
  const httpAuth = await createHttpAuthentication(options?.auth);
  const resourceUrl = httpAuth?.resourceUrl;
  const canonicalMetadataUrl = resourceUrl && getCanonicalMetadataUrl(resourceUrl);
  if (oauthConfig && resourceUrl && canonicalMetadataUrl) {
    const metadataOptions: AuthMetadataOptions = {
      // The SDK reads only issuer on the protected-resource path.
      oauthMetadata: { issuer: oauthConfig.issuer } as AuthMetadataOptions['oauthMetadata'],
      resourceServerUrl: resourceUrl,
      scopesSupported: httpAuth?.requiredScopes,
    };
    const serveProtectedResourceMetadata = (c: Context) => {
      // Always give the SDK the protected-resource path, including for the root alias.
      const request = new Request(canonicalMetadataUrl, { method: c.req.method, headers: c.req.raw.headers });
      return oauthMetadataResponse(request, metadataOptions) ?? c.notFound();
    };
    app.all(new URL(canonicalMetadataUrl).pathname, serveProtectedResourceMetadata);
    app.all(OAUTH_PROTECTED_RESOURCE_METADATA_PATH, serveProtectedResourceMetadata);
  }

  app.use('*', cors({ exposeHeaders: ['WWW-Authenticate'] }));

  if (oauthConfig && !resourceUrl) {
    app.get(OAUTH_PROTECTED_RESOURCE_METADATA_PATH, c =>
      c.json(buildOAuthProtectedResourceMetadata(c.req.url, oauthConfig, httpAuth?.requiredScopes)));
  }

  const handler = createMcpHandler(createServer, { legacy: 'reject' });
  app.all('/mcp', async (c) => {
    const request = c.req.raw;
    let authInfo: AuthInfo | undefined;
    let identity = HTTP_ANONYMOUS_IDENTITY;
    if (httpAuth) {
      const authOptions = {
        verifier: httpAuth.verifier,
        requiredScopes: httpAuth.requiredScopes,
        expectedResource: httpAuth.expectedResource,
        resourceMetadataUrl: canonicalMetadataUrl ?? (httpAuth.authSource === 'oauth' ? getOAuthProtectedResourceMetadataUrl(request.url) : undefined),
      };

      // The SDK uses the first comma-separated value and the first two space-separated fields.
      const authorization = request.headers.get('authorization');
      if (authorization && /,|\s.*\s/.test(authorization))
        return bearerAuthChallengeResponse(invalidBearerToken(), authOptions);

      const result = await requireBearerAuth(authOptions)(request);
      if (result instanceof Response)
        return result;

      authInfo = result;
      identity = {
        transport: 'http',
        authSource: httpAuth.authSource,
        callerId: authInfo.clientId,
        ...(authInfo.scopes.length ? { scopes: authInfo.scopes } : {}),
      };
    }

    return runWithRequestContext(
      createRequestContext(identity),
      async () => {
        try {
          return await (authInfo ? handler.fetch(request, { authInfo }) : handler.fetch(request));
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
