# Migrate from 2.1.0 to 3.0.0

## Runtime and clients

- Run the server on Node.js 20.19.0 or later.
- Use a client that supports MCP revision `2026-07-28` on your chosen transport. Both HTTP and stdio reject the legacy `initialize` handshake. Use `server/discover`. With the v2 TypeScript client, pin `versionNegotiation.mode` to `{ pin: '2026-07-28' }`.
- If the client only supports `initialize`, pin `brave-search-mcp@2.1.0`. Use Node.js 24 for legacy HTTP. The 2.1.0 HTTP server fails on Node.js 20.19.0, where legacy stdio works.

## Tool calls and results

- Rename the `brave_image_search` input from `searchTerm` to `query`. The result uses `query` as well. The supported count remains 1–50.
- Parse `structuredContent` for standard tool results. The text content mirrors it as JSON. Migrate any consumers that parse numbered search results or LLM context JSONL. The LLM context result uses an `items` array containing each source and its `snippets`.
- For widget-backed searches, use `_meta.structuredContent` to render the result. The text content gives the model a summary. Image details are shared with the model when the user adds them through the widget.
- Remove `contextThresholdMode` from LLM context calls. Use `responseMode: "compact"` for balanced Brave relevance filtering and local ranking and limits, or `"full"` for raw snippets. When `url` is set, Brave retrieves context for that URL alone. The query is used for local ranking in compact mode.

## HTTP deployments

- Set `BRAVE_MCP_AUTH_AUDIENCE` for JWT. If you configure `BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS`, use a non-negative safe integer.
- Set `BRAVE_MCP_REQUIRE_AUTH` to `true` or `false`, or leave it unset. Unset unused provider URLs such as `BRAVE_MCP_JWKS_URI` or `BRAVE_MCP_OAUTH_ISSUER`.
- Set `BRAVE_MCP_OAUTH_ISSUER` to the exact `issuer` value published by the provider's discovery metadata, including any trailing slash.
- Use direct HTTPS URLs for OAuth discovery and remote signing keys. Plain HTTP remains available for loopback issuer and signing-key endpoints during local development.
- Configure the client-facing HTTPS `/mcp` URL for OAuth, including behind a TLS-terminating proxy. Set `BRAVE_MCP_OAUTH_RESOURCE_URL` or use the URL itself as `BRAVE_MCP_OAUTH_AUDIENCE`. An opaque audience requires the resource URL alongside it.
- With OAuth JWKS, configure the issuer to use the `at+jwt` or `application/at+jwt` protected header type. For other access token formats, configure introspection backed by a direct HTTPS endpoint that verifies access tokens.
- Use bearer access tokens for JWT and OAuth authentication. Remove `offline_access` from `BRAVE_MCP_OAUTH_REQUIRED_SCOPES`. Clients can request it from the issuer for refresh tokens.
- Set `ALLOWED_ORIGINS` to the browser client hostnames on Vercel and non-loopback standalone HTTP deployments. Loopback standalone bindings allow loopback origins by default.
- Remove `BRAVE_MCP_REQUEST_LIMIT` from standalone HTTP and Vercel deployments. The built-in cap applies to stdio connections.
