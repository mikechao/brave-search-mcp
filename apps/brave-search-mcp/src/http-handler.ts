import type {
  AuthInfo,
  AuthMetadataOptions,
  McpServer,
  OAuthTokenVerifier,
} from '@modelcontextprotocol/server';
import type { CallerIdentity } from './auth/identity-context.js';
import type { AuthConfig, ServerFeatureConfig } from './config-loader.js';
import {
  bearerAuthChallengeResponse,
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  localhostAllowedOrigins,
  oauthMetadataResponse,
  originValidationResponse,
  verifyBearerToken,
} from '@modelcontextprotocol/server';
import { InvalidBearerTokenError } from './auth/bearer-token.js';
import { createHttpApiKeyVerifier } from './auth/http-api-key.js';
import { createRequestContext, runWithRequestContext } from './auth/identity-context.js';
import {
  createOAuthAuthentication,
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
  authSource: 'oauth' | 'http-api-key';
  verifier: OAuthTokenVerifier;
  issuerUrl?: URL;
  expectedResource?: URL;
  resourceUrl?: URL;
  requiredScopes?: string[];
}

async function createHttpAuthentication(
  auth: AuthConfig | undefined,
): Promise<HttpAuthentication | undefined> {
  if (auth?.oauth) return { authSource: 'oauth', ...(await createOAuthAuthentication(auth.oauth)) };
  if (auth?.httpApiKey !== undefined)
    return { authSource: 'http-api-key', verifier: createHttpApiKeyVerifier(auth.httpApiKey) };
  return undefined;
}

function logAuthFailure(
  authSource: HttpAuthentication['authSource'],
  hasAuthorization: boolean,
  error: unknown,
  status: number,
): void {
  let reason = 'verification_error';
  if (!hasAuthorization) reason = 'missing_authorization';
  else if (error instanceof InvalidBearerTokenError) reason = error.reason;
  else if (status === 403) reason = 'insufficient_scope';
  else if (status === 401) reason = 'token_rejected';

  // Only emit fixed categories. Error objects may contain credentials or provider responses.
  const event = JSON.stringify({ event: 'mcp_auth_failure', authSource, status, reason });
  if (hasAuthorization) console.warn(event);
  else console.info(event);
}

function preflightResponse(request: Request): Response {
  const headers = new Headers({
    'Access-Control-Allow-Methods': 'GET,HEAD,PUT,POST,DELETE,PATCH,QUERY',
  });
  const requestedHeaders = request.headers.get('Access-Control-Request-Headers');
  if (requestedHeaders) {
    headers.set(
      'Access-Control-Allow-Headers',
      requestedHeaders
        .split(',')
        .map(header => header.trim())
        .join(','),
    );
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
  const handler = await createHttpMcpApplication(createServer, options?.auth);
  return { ...handler, fetch: withHttpRequestPolicy(handler.fetch, options, bindHostname) };
}

export function withHttpRequestPolicy(
  fetch: (request: Request) => Promise<Response>,
  options?: ServerFeatureConfig,
  bindHostname?: string,
): (request: Request) => Promise<Response> {
  const localhostHosts = localhostAllowedOrigins();
  const isLoopback =
    bindHostname !== undefined && (localhostHosts.includes(bindHostname) || bindHostname === '::1');
  const allowedHosts = options?.allowedHosts;
  const trustedHosts = allowedHosts?.length
    ? allowedHosts
    : isLoopback
      ? localhostHosts
      : undefined;
  const allowedOrigins = options?.allowedOrigins?.map(origin =>
    origin.includes('://') ? origin : origin.toLowerCase(),
  );
  const trustedOrigins = allowedOrigins ?? (isLoopback ? localhostHosts : []);

  return async request => {
    if (trustedHosts) {
      const host = request.headers.get('host')?.replace(/:\d+$/, '');
      if (!host || !trustedHosts.includes(host)) {
        const response = Response.json(
          { error: 'Forbidden: invalid Host header' },
          { status: 403 },
        );
        return request.method === 'HEAD' ? new Response(null, response) : response;
      }
    }

    if (new URL(request.url).pathname === '/mcp') {
      const rejected = originValidationResponse(request, trustedOrigins);
      if (rejected) return request.method === 'HEAD' ? new Response(null, rejected) : rejected;
      if (request.method === 'OPTIONS') return withCors(preflightResponse(request), request.method);
    }

    return withCors(await fetch(request), request.method);
  };
}

export async function createHttpMcpApplication(createServer: () => McpServer, auth?: AuthConfig) {
  const oauthConfig = auth?.oauth;
  const httpAuth = await createHttpAuthentication(auth);
  const resourceUrl = httpAuth?.resourceUrl;
  const canonicalMetadataUrl = resourceUrl && getOAuthProtectedResourceMetadataUrl(resourceUrl);
  const canonicalMetadataPath = canonicalMetadataUrl && new URL(canonicalMetadataUrl).pathname;
  const metadataOptions: AuthMetadataOptions | undefined =
    oauthConfig && resourceUrl
      ? {
          // The SDK reads only issuer on the protected-resource path.
          oauthMetadata: { issuer: oauthConfig.issuer } as AuthMetadataOptions['oauthMetadata'],
          resourceServerUrl: resourceUrl,
          scopesSupported: httpAuth?.requiredScopes,
          // The SDK's loopback exception omits IPv6, which startup has already validated.
          dangerouslyAllowInsecureIssuerUrl:
            httpAuth?.issuerUrl?.protocol === 'http:' && httpAuth.issuerUrl.hostname === '[::1]',
        }
      : undefined;

  const handler = createMcpHandler(createServer, { legacy: 'stateless' });

  async function handleMcpRequest(request: Request): Promise<Response> {
    let authInfo: AuthInfo | undefined;
    let identity = HTTP_ANONYMOUS_IDENTITY;
    if (httpAuth) {
      const authOptions = {
        verifier: httpAuth.verifier,
        requiredScopes: httpAuth.requiredScopes,
        expectedResource: httpAuth.expectedResource,
        resourceMetadataUrl: canonicalMetadataUrl,
      };

      const authorization = request.headers.get('authorization');
      try {
        // Normalize RFC 6750's space separator before the SDK splits the header on a single space.
        let normalized = authorization;
        if (authorization !== null) {
          const bearer = /^(Bearer) +([^\s,]+)$/i.exec(authorization);
          if (!bearer || (httpAuth.authSource === 'oauth' && !/^[\w.~+/-]+=*$/.test(bearer[2])))
            throw new InvalidBearerTokenError('malformed_authorization');
          normalized = `${bearer[1]} ${bearer[2]}`;
          if (normalized !== authorization) {
            const headers = new Headers(request.headers);
            headers.set('authorization', normalized);
            request = new Request(request, { headers });
          }
        }
        authInfo = await verifyBearerToken(normalized, authOptions);
      } catch (error) {
        const response = bearerAuthChallengeResponse(error, authOptions);
        logAuthFailure(httpAuth.authSource, authorization !== null, error, response.status);
        return response;
      }

      identity = {
        transport: 'http',
        authSource: httpAuth.authSource,
        callerId: authInfo.clientId,
        ...(authInfo.scopes.length ? { scopes: authInfo.scopes } : {}),
      };
    }

    return runWithRequestContext(createRequestContext(identity), async () => {
      try {
        return await (authInfo ? handler.fetch(request, { authInfo }) : handler.fetch(request));
      } catch (error) {
        console.error('MCP error:', error);
        return Response.json(
          {
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error' },
            id: null,
          },
          { status: 500 },
        );
      }
    });
  }

  return {
    async fetch(request: Request) {
      const pathname = new URL(request.url).pathname;
      const isRootMetadata = pathname === OAUTH_PROTECTED_RESOURCE_METADATA_PATH;

      if (
        canonicalMetadataUrl &&
        metadataOptions &&
        (isRootMetadata || pathname === canonicalMetadataPath)
      ) {
        // The SDK matches the path-aware route, so use it for the root alias as well.
        const metadataRequest = new Request(canonicalMetadataUrl, {
          method: request.method,
          headers: request.headers,
        });
        const response = oauthMetadataResponse(metadataRequest, metadataOptions);
        if (response) return response;
      }

      if (request.method === 'OPTIONS') return preflightResponse(request);

      return pathname === '/mcp'
        ? handleMcpRequest(request)
        : new Response('404 Not Found', { status: 404 });
    },
    close: () => handler.close(),
  };
}
