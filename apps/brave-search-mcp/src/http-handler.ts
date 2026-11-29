import type { AuthInfo, AuthMetadataOptions, McpServer, OAuthTokenVerifier } from '@modelcontextprotocol/server';
import type { CallerIdentity } from './auth/identity-context.js';
import type { AuthConfig, ServerFeatureConfig } from './config-loader.js';
import { bearerAuthChallengeResponse, createMcpHandler, getOAuthProtectedResourceMetadataUrl as getCanonicalMetadataUrl, localhostAllowedOrigins, oauthMetadataResponse, originValidationResponse, requireBearerAuth } from '@modelcontextprotocol/server';
import { invalidBearerToken } from './auth/bearer-token.js';
import { createHttpApiKeyVerifier } from './auth/http-api-key.js';
import { createRequestContext, runWithRequestContext } from './auth/identity-context.js';
import { createJwtTokenVerifier } from './auth/jwt-bearer.js';
import {
  buildOAuthProtectedResourceMetadata,
  createOAuthAuthentication,
  getOAuthProtectedResourceMetadataUrl,
  OAUTH_PROTECTED_RESOURCE_METADATA_PATH,
} from './auth/oauth-resource-server.js';

export interface HttpHandlerOptions extends ServerFeatureConfig {
  auth?: AuthConfig;
}

const HTTP_ANONYMOUS_IDENTITY: CallerIdentity = {
  transport: 'http',
  authSource: 'none',
};

interface HttpAuthentication {
  authSource: 'oauth' | 'jwt' | 'http-api-key';
  verifier: OAuthTokenVerifier;
  issuerUrl?: URL;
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

function preflightResponse(request: Request): Response {
  const headers = new Headers({
    'Access-Control-Allow-Methods': 'GET,HEAD,PUT,POST,DELETE,PATCH,QUERY',
  });
  const requestedHeaders = request.headers.get('Access-Control-Request-Headers');
  if (requestedHeaders) {
    headers.set('Access-Control-Allow-Headers', requestedHeaders.split(',').map(header => header.trim()).join(','));
    headers.set('Vary', 'Access-Control-Request-Headers');
  }
  return new Response(null, { status: 204, statusText: 'No Content', headers });
}

function withCors(response: Response, method: string): Response {
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', 'WWW-Authenticate');
  return new Response(method === 'HEAD' ? null : response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function createHttpHandler(
  createServer: () => McpServer,
  options?: HttpHandlerOptions,
  bindHostname?: string,
): Promise<{ fetch: (request: Request) => Promise<Response>; close: () => Promise<void> }> {
  const localhostHosts = localhostAllowedOrigins();
  const isLoopback = bindHostname !== undefined && (localhostHosts.includes(bindHostname) || bindHostname === '::1');
  const allowedHosts = options?.allowedHosts;
  const trustedHosts = allowedHosts?.length ? allowedHosts : isLoopback ? localhostHosts : undefined;
  const allowedOrigins = options?.allowedOrigins?.map(origin => origin.includes('://') ? origin : origin.toLowerCase());
  const trustedOrigins = allowedOrigins ?? (isLoopback ? localhostHosts : undefined);

  const oauthConfig = options?.auth?.oauth;
  const httpAuth = await createHttpAuthentication(options?.auth);
  const resourceUrl = httpAuth?.resourceUrl;
  const canonicalMetadataUrl = resourceUrl && getCanonicalMetadataUrl(resourceUrl);
  const canonicalMetadataPath = canonicalMetadataUrl && new URL(canonicalMetadataUrl).pathname;
  const metadataOptions: AuthMetadataOptions | undefined = oauthConfig && resourceUrl
    ? {
        // The SDK reads only issuer on the protected-resource path.
        oauthMetadata: { issuer: oauthConfig.issuer } as AuthMetadataOptions['oauthMetadata'],
        resourceServerUrl: resourceUrl,
        scopesSupported: httpAuth?.requiredScopes,
        // The SDK's loopback exception omits IPv6, which startup has already validated.
        dangerouslyAllowInsecureIssuerUrl: httpAuth?.issuerUrl?.protocol === 'http:' && httpAuth.issuerUrl.hostname === '[::1]',
      }
    : undefined;

  const handler = createMcpHandler(createServer, { legacy: 'reject' });

  async function handleMcpRequest(request: Request): Promise<Response> {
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
          return Response.json({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error' },
            id: null,
          }, { status: 500 });
        }
      },
    );
  }

  return {
    async fetch(request) {
      if (trustedHosts) {
        const host = request.headers.get('host')?.replace(/:\d+$/, '');
        if (!host || !trustedHosts.includes(host)) {
          const response = Response.json({ error: 'Forbidden: invalid Host header' }, { status: 403 });
          return request.method === 'HEAD' ? new Response(null, response) : response;
        }
      }

      const pathname = new URL(request.url).pathname;
      const isMcp = pathname === '/mcp';
      const isRootMetadata = pathname === OAUTH_PROTECTED_RESOURCE_METADATA_PATH;
      if (isMcp && trustedOrigins) {
        const rejected = originValidationResponse(request, trustedOrigins);
        if (rejected)
          return request.method === 'HEAD' ? new Response(null, rejected) : rejected;
      }

      if (canonicalMetadataUrl && metadataOptions && (isRootMetadata || pathname === canonicalMetadataPath)) {
        // The SDK matches the path-aware route, so use it for the root alias as well.
        const metadataRequest = new Request(canonicalMetadataUrl, { method: request.method, headers: request.headers });
        const response = oauthMetadataResponse(metadataRequest, metadataOptions);
        if (response)
          return response;
      }

      if (request.method === 'OPTIONS')
        return withCors(preflightResponse(request), request.method);

      if (isRootMetadata && oauthConfig && !resourceUrl && (request.method === 'GET' || request.method === 'HEAD')) {
        const response = Response.json(buildOAuthProtectedResourceMetadata(request.url, oauthConfig, httpAuth?.requiredScopes));
        return withCors(response, request.method);
      }

      const response = isMcp ? await handleMcpRequest(request) : new Response('404 Not Found', { status: 404 });
      return withCors(response, request.method);
    },
    close: () => handler.close(),
  };
}
