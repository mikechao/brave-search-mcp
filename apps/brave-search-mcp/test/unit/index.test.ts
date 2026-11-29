import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockState = vi.hoisted(() => {
  return {
    resolveRuntimeConfigMock: vi.fn(),
    startServerMock: vi.fn(),
    braveMcpServerMock: vi.fn(),
  };
});

vi.mock(import('../../src/config-loader.js'), async (importOriginal) => {
  return {
    ...await importOriginal(),
    resolveRuntimeConfig: mockState.resolveRuntimeConfigMock,
  };
});

vi.mock('../../src/server-utils.js', () => {
  return {
    startServer: mockState.startServerMock,
  };
});

vi.mock('../../src/server.js', () => {
  return {
    BraveMcpServer: mockState.braveMcpServerMock,
  };
});

function createFeatureConfig() {
  return {
    auth: {},
    audit: { enabled: false, logRaw: false },
    guardrail: { windowSeconds: 0, cooldownSeconds: 0, requireJustification: false },
    server: {},
  };
}

async function importIndexModule() {
  await import('../../src/index.js');
  await new Promise(resolve => setTimeout(resolve, 0));
}

describe('index entrypoint', () => {
  const originalArgv = [...process.argv];
  const originalApiKey = process.env.BRAVE_API_KEY;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    process.argv = ['node', 'index.js'];
    process.env.BRAVE_API_KEY = 'test-api-key';

    mockState.resolveRuntimeConfigMock.mockReturnValue(createFeatureConfig());
    mockState.startServerMock.mockResolvedValue(undefined);
    mockState.braveMcpServerMock.mockImplementation(function (this: { serverInstance: McpServer }, apiKey: string, isUI: boolean, _braveSearch: unknown, featureConfig: unknown) {
      this.serverInstance = { apiKey, isUI, featureConfig } as unknown as McpServer;
    });
  });

  afterEach(() => {
    process.argv = [...originalArgv];
    process.env.BRAVE_API_KEY = originalApiKey;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('passes the server factory, HTTP flag, and HTTP allowlists to startServer', async () => {
    let capturedCreateServer: (() => McpServer) | undefined;
    let capturedHttpFlag: boolean | undefined;
    let capturedOptions: { allowedHosts?: string[]; allowedOrigins?: string[] } | undefined;
    const featureConfig = {
      ...createFeatureConfig(),
      server: { allowedHosts: ['localhost'], allowedOrigins: ['browser.example.com'] },
    };
    mockState.resolveRuntimeConfigMock.mockReturnValue(featureConfig);
    mockState.startServerMock.mockImplementation((createServer: () => McpServer, isHttp: boolean, options: typeof capturedOptions) => {
      capturedCreateServer = createServer;
      capturedHttpFlag = isHttp;
      capturedOptions = options;
      return Promise.resolve();
    });
    process.argv = ['node', 'index.js', '--http', '--ui'];

    await importIndexModule();

    expect(mockState.resolveRuntimeConfigMock).toHaveBeenCalledWith(process.env, true);
    expect(mockState.startServerMock).toHaveBeenCalledTimes(1);
    expect(capturedHttpFlag).toBe(true);
    expect(capturedOptions).toEqual({ ...featureConfig.server, auth: featureConfig.auth });
    expect(capturedCreateServer).toBeTypeOf('function');

    const serverInstance = capturedCreateServer!();
    expect(mockState.braveMcpServerMock).toHaveBeenCalledWith('test-api-key', true, undefined, featureConfig);
    expect(serverInstance).toEqual({
      apiKey: 'test-api-key',
      isUI: true,
      featureConfig,
    });
  });

  it('logs and exits when BRAVE_API_KEY is missing', async () => {
    delete process.env.BRAVE_API_KEY;
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    await importIndexModule();

    expect(consoleErrorSpy).toHaveBeenCalledWith('Error: BRAVE_API_KEY environment variable is required');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(mockState.startServerMock).not.toHaveBeenCalled();
    expect(mockState.braveMcpServerMock).not.toHaveBeenCalled();
  });

  it('logs and exits when config resolution throws', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    mockState.resolveRuntimeConfigMock.mockImplementation(() => {
      throw new Error('Config error: BRAVE_MCP_OAUTH_RESOURCE_URL must not be empty');
    });

    await importIndexModule();

    expect(consoleErrorSpy).toHaveBeenCalledWith('Config error: BRAVE_MCP_OAUTH_RESOURCE_URL must not be empty');
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(mockState.startServerMock).not.toHaveBeenCalled();
  });

  it('logs and exits when startServer rejects', async () => {
    const startupError = new Error('startup failed');
    mockState.startServerMock.mockRejectedValue(startupError);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    await importIndexModule();

    expect(consoleErrorSpy).toHaveBeenCalledWith('startup failed');
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('fails startup in http mode when requireAuth is enabled without an HTTP auth mechanism', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    process.argv = ['node', 'index.js', '--http'];
    mockState.resolveRuntimeConfigMock.mockReturnValue({
      ...createFeatureConfig(),
      auth: { requireAuth: true },
    });

    await importIndexModule();

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      'Error: BRAVE_MCP_REQUIRE_AUTH=true requires one of auth.httpApiKey, auth.jwt, or auth.oauth in HTTP mode',
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(mockState.startServerMock).not.toHaveBeenCalled();
  });

  it('warns in stdio mode when HTTP auth config is present', async () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('BRAVE_MCP_OAUTH_ISSUER', 'https://idp.example.com');

    await importIndexModule();

    expect(consoleWarnSpy).toHaveBeenCalledWith('Warning: HTTP auth configuration is ignored in stdio mode');
    expect(mockState.resolveRuntimeConfigMock).toHaveBeenCalledWith(process.env, false);
    expect(mockState.startServerMock).toHaveBeenCalledTimes(1);
  });

  it('warns in http mode when both JWT and static API key auth are configured', async () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.argv = ['node', 'index.js', '--http'];
    mockState.resolveRuntimeConfigMock.mockReturnValue({
      ...createFeatureConfig(),
      auth: {
        httpApiKey: 'legacy-api-key',
        jwt: { jwksUri: 'https://idp.example.com/.well-known/jwks.json' },
      },
    });

    await importIndexModule();

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'Warning: auth.httpApiKey is ignored in HTTP mode because auth.jwt takes precedence',
    );
    expect(mockState.startServerMock).toHaveBeenCalledTimes(1);
  });

  it('warns in http mode when OAuth takes precedence over JWT and static API key auth', async () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.argv = ['node', 'index.js', '--http'];
    mockState.resolveRuntimeConfigMock.mockReturnValue({
      ...createFeatureConfig(),
      auth: {
        httpApiKey: 'legacy-api-key',
        jwt: { jwksUri: 'https://idp.example.com/.well-known/jwks.json' },
        oauth: { issuer: 'https://idp.example.com', verifyStrategy: 'jwks' },
      },
    });

    await importIndexModule();

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'Warning: auth.jwt is ignored in HTTP mode because auth.oauth takes precedence',
    );
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'Warning: auth.httpApiKey is ignored in HTTP mode because auth.oauth takes precedence',
    );
    expect(mockState.startServerMock).toHaveBeenCalledTimes(1);
  });

  it('does not warn in stdio mode when only callerId is configured', async () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockState.resolveRuntimeConfigMock.mockReturnValue({
      ...createFeatureConfig(),
      auth: { callerId: 'ops-session-1' },
    });

    await importIndexModule();

    expect(consoleWarnSpy).not.toHaveBeenCalledWith('Warning: HTTP auth configuration is ignored in stdio mode');
    expect(mockState.startServerMock).toHaveBeenCalledTimes(1);
  });

  it('logs and exits when BraveMcpServer throws', async () => {
    let capturedCreateServer: (() => McpServer) | undefined;
    mockState.startServerMock.mockImplementation((createServer: () => McpServer) => {
      capturedCreateServer = createServer;
      return Promise.resolve();
    });
    const startupError = new Error('Could not initialize the Brave Search client');
    // eslint-disable-next-line prefer-arrow-callback
    mockState.braveMcpServerMock.mockImplementation(function () {
      throw startupError;
    });

    await importIndexModule();

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    capturedCreateServer!();

    expect(consoleErrorSpy).toHaveBeenCalledWith(`Error: Failed to start server: ${startupError.message}`);
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('rejects unknown options before starting the server', async () => {
    process.argv = ['node', 'index.js', '--unknown-option'];
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    await importIndexModule();

    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringMatching(/Unknown option '--unknown-option'/));
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(mockState.resolveRuntimeConfigMock).not.toHaveBeenCalled();
    expect(mockState.startServerMock).not.toHaveBeenCalled();
  });
});
