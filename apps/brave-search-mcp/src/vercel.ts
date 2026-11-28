import process from 'node:process';
import { OAUTH_PROTECTED_RESOURCE_METADATA_PATH } from './auth/oauth-resource-server.js';
import { validateTransportAuthConfig } from './auth/startup-validation.js';
import { resolveRuntimeConfig } from './config-loader.js';
import { createHttpHandler } from './http-handler.js';
import { BraveMcpServer } from './server.js';

async function initializeHandler() {
  const apiKey = process.env.BRAVE_API_KEY;
  if (!apiKey)
    throw new Error('BRAVE_API_KEY environment variable is required');

  const { featureConfig } = resolveRuntimeConfig({
    env: process.env,
    warn: message => console.warn(message),
  });
  const auth = { ...featureConfig.auth, requireAuth: true };
  validateTransportAuthConfig(auth, true, message => console.warn(message));
  if (auth.oauth) {
    if (!auth.oauth.audience && !auth.oauth.resourceUrl)
      throw new Error('Vercel OAuth requires auth.oauth.audience or auth.oauth.resourceUrl (BRAVE_MCP_OAUTH_AUDIENCE or BRAVE_MCP_OAUTH_RESOURCE_URL)');
  }
  else if (auth.jwt && !auth.jwt.audience) {
    throw new Error('Vercel JWT auth requires auth.jwt.audience (BRAVE_MCP_AUTH_AUDIENCE)');
  }

  const isUI = process.env.BRAVE_MCP_UI === 'true';
  return createHttpHandler(
    () => new BraveMcpServer(apiKey, isUI, undefined, featureConfig).serverInstance,
    { ...featureConfig.server, auth },
  );
}

let initialization: Promise<Awaited<ReturnType<typeof initializeHandler>> | undefined> | undefined;

export default {
  async fetch(request: Request): Promise<Response> {
    // Vercel can pass the internal rewrite destination as the request URL.
    const url = new URL(request.url);
    if (url.pathname === '/api/mcp.mjs') {
      const route = request.headers.get('x-brave-mcp-route');
      if (route !== '/mcp' && route !== OAUTH_PROTECTED_RESOURCE_METADATA_PATH && route !== `${OAUTH_PROTECTED_RESOURCE_METADATA_PATH}/mcp`)
        return new Response('404 Not Found', { status: 404 });

      url.pathname = route;
      request = new Request(url, request);
    }

    initialization ??= initializeHandler().catch((error: unknown) => {
      initialization = undefined;
      console.error('MCP startup error:', error);
      return undefined;
    });

    const handler = await initialization;
    if (!handler)
      return Response.json({ error: 'server_error' }, { status: 500 });

    return handler.fetch(request);
  },
};
