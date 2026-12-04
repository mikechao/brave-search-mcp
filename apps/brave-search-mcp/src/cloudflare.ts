import { validateHttpAuthConfig } from './auth/startup-validation.js';
import { resolveRuntimeConfig, validateTransportGuardrailConfig } from './config-loader.js';
import { createHttpHandler } from './http-handler.js';
import { BraveMcpServer } from './server.js';

interface WorkerEnv extends Record<string, unknown> {
  UI_ASSETS: { fetch(url: URL): Promise<Response> };
}

async function initializeHandler(env: WorkerEnv) {
  const { UI_ASSETS: assets, ...bindings } = env;
  const settings = Object.fromEntries(
    Object.entries(bindings).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
  const apiKey = settings.BRAVE_API_KEY;
  if (!apiKey) throw new Error('BRAVE_API_KEY is required');

  const featureConfig = resolveRuntimeConfig(settings);
  validateHttpAuthConfig(featureConfig.auth, message => console.warn(message));
  validateTransportGuardrailConfig(featureConfig.guardrail, true);

  const isUi = settings.BRAVE_MCP_UI === 'true';
  return createHttpHandler(
    () =>
      new BraveMcpServer(apiKey, isUi, undefined, featureConfig, async bundlePath => {
        const response = await assets.fetch(new URL(bundlePath, 'https://worker-assets.invalid/'));
        if (!response.ok) throw new Error(`Worker assets returned HTTP ${response.status}`);
        return response.text();
      }).serverInstance,
    { ...featureConfig.server, auth: featureConfig.auth },
  );
}

let handler: Awaited<ReturnType<typeof initializeHandler>> | undefined;

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    try {
      // Cache the handler only after setup, which can make request-scoped OAuth calls.
      handler ??= await initializeHandler(env);
    } catch (error) {
      console.error('MCP startup error:', error);
      return Response.json({ error: 'server_error' }, { status: 500 });
    }

    return handler.fetch(request);
  },
};
