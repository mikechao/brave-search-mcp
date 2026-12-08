import { isHttpAuthEnvName, validateHttpAuthConfig } from './auth/startup-validation.js';
import {
  resolveHttpServerConfig,
  resolveRuntimeConfig,
  validateTransportGuardrailConfig,
} from './config-loader.js';
import { createHttpMcpApplication, withHttpRequestPolicy } from './http-handler.js';
import { BraveMcpServer } from './server.js';

interface WorkerEnv extends Record<string, unknown> {
  UI_ASSETS: { fetch(url: URL): Promise<Response> };
}

function readStringBinding(name: string, value: unknown): string | undefined {
  if (value === undefined || typeof value === 'string') return value;
  throw new Error(`Config error: ${name} must be a string binding`);
}

async function initializeHandler(env: WorkerEnv) {
  const { UI_ASSETS: assets, ...bindings } = env;
  const settings = Object.fromEntries(
    Object.entries(bindings).flatMap(([name, value]) => {
      if (isHttpAuthEnvName(name)) return [[name, readStringBinding(name, value)]];
      return typeof value === 'string' ? [[name, value]] : [];
    }),
  );
  const apiKey = settings.BRAVE_API_KEY;
  if (!apiKey) throw new Error('BRAVE_API_KEY is required');

  const featureConfig = resolveRuntimeConfig(settings);
  validateHttpAuthConfig(featureConfig.auth, message => console.warn(message));
  validateTransportGuardrailConfig(featureConfig.guardrail, true);

  const isUi = settings.BRAVE_MCP_UI === 'true';
  return createHttpMcpApplication(
    () =>
      new BraveMcpServer(apiKey, isUi, undefined, featureConfig, async bundlePath => {
        const response = await assets.fetch(new URL(bundlePath, 'https://worker-assets.invalid/'));
        if (!response.ok) throw new Error(`Worker assets returned HTTP ${response.status}`);
        return response.text();
      }).serverInstance,
    featureConfig.auth,
  );
}

function startupError(error: unknown): Response {
  console.error('MCP startup error:', error);
  return Response.json({ error: 'server_error' }, { status: 500 });
}

function createWorkerFetch(env: WorkerEnv) {
  const policy = resolveHttpServerConfig({
    ALLOWED_HOSTS: readStringBinding('ALLOWED_HOSTS', env.ALLOWED_HOSTS),
    ALLOWED_ORIGINS: readStringBinding('ALLOWED_ORIGINS', env.ALLOWED_ORIGINS),
  });
  let handler: Awaited<ReturnType<typeof initializeHandler>> | undefined;

  return withHttpRequestPolicy(async request => {
    try {
      // Cache the handler only after setup, which can make request-scoped OAuth calls.
      handler ??= await initializeHandler(env);
    } catch (error) {
      return startupError(error);
    }

    return handler.fetch(request);
  }, policy);
}

const workerFetchByEnv = new WeakMap<WorkerEnv, ReturnType<typeof createWorkerFetch>>();

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    let workerFetch = workerFetchByEnv.get(env);
    if (!workerFetch) {
      try {
        workerFetch = createWorkerFetch(env);
      } catch (error) {
        return startupError(error);
      }
      workerFetchByEnv.set(env, workerFetch);
    }
    return workerFetch(request);
  },
};
