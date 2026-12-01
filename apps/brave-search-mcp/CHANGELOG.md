# brave-search-mcp

## 3.0.0-rc.0

### Major Changes

- 1173a72: Require MCP revision `2026-07-28` and Node.js 20.19.0 or later. HTTP and stdio reject the legacy `initialize` handshake. Clients can discover server capabilities with `server/discover`.

  Return structured search results and rename the image search input from `searchTerm` to `query`. LLM context results group snippets by source in an `items` array. Remove `contextThresholdMode` and continue to use `responseMode` to select compact or full results.

  Require an explicit `ALLOWED_ORIGINS` list for browser origins on Vercel and non-loopback HTTP listeners. HTTP rejects the obsolete standalone JWT environment variables. Configure OAuth to verify JWT access tokens.

  See the [3.0.0 migration guide](https://github.com/mikechao/brave-search-mcp/blob/main/docs/migrate-3.0.md) for client, tool, and deployment changes.

### Minor Changes

- a20b4d4: Add opt-in JSON audit events and justification requirements for tool calls. Every tool accepts an optional `justification` field. Enable `BRAVE_MCP_REQUIRE_JUSTIFICATION` to require it and `BRAVE_MCP_AUDIT_LOG` to record tool outcomes with hashed inputs by default.

  Add a configurable request cap, rolling window, and cooldown per stdio connection. Standalone HTTP and Vercel reject a configured request cap.
- 5b085ba: Add `jwt-introspect` as an OAuth verification strategy for providers such as Scalekit. It validates the signed JWT audience locally and checks that the token is active through introspection on every authenticated request.
- c402b6d: Add static bearer and OAuth authentication for standalone HTTP and Vercel. Set `BRAVE_MCP_REQUIRE_AUTH=true` to require a configured authentication mode. When both modes are configured, OAuth handles every request.

  OAuth supports JWKS and token introspection, with optional required scopes. Configure the public HTTPS `/mcp` URL to publish path-aware and root protected-resource metadata and to validate the token audience. Deployments that issue opaque audiences can configure a dedicated audience alongside the resource URL.

### Patch Changes

- b5dcf00: Log HTTP authentication failures with a fixed reason code. Distinguish missing credentials, rejected JWTs or introspected tokens, insufficient scopes, and verification errors while keeping tokens and provider responses out of the logs.
- 7f8e562: Require OAuth discovery metadata to identify the configured issuer exactly and validate the issuer on introspection responses that report one.

  Reject invalid HTTP auth flags and blank provider URLs for the selected mechanism. Preserve nonempty OAuth credentials exactly as configured. Keep JWKS URL queries and static bearer verification digests out of logs.

  Support path-inserted OpenID Connect metadata and accept resource-bound introspected tokens without a subject. Reset MCP Apps news pagination when the host delivers a new search.

  Require the JWT access-token type in JWKS mode and reject malformed JWKS settings at startup. Keep malformed OAuth metadata out of logs and accept Bearer headers with multiple separator spaces.

  Validate public signing key material and OAuth introspection authentication methods before starting HTTP authentication. Keep provider-supplied method values out of startup diagnostics.

  Reject undersized RSA signing keys and invalid explicit JWK algorithms at startup. Allow unsupported signing keys alongside usable keys. Reject malformed token types in OAuth introspection responses.

  Reject sender-constrained tokens and non-signing JWT algorithms. Validate JWKS refreshes before updating the key cache, validate introspection token-type syntax, and reject `offline_access` in MCP resource scopes. Keep Vercel preflight and allowed-origin error responses available during auth initialization failures.
- 1173a72: Require an expected token audience for standalone HTTP OAuth, and support form-encoded Basic credentials for token introspection. Record returned tool errors as audit failures and include raw error messages only when raw audit logging is enabled.

  Preserve justification on widget page requests and keep the video freshness filter across pages. Match local web fallback guidance to the available controls and preserve the documented 50-image limit. Include LLM context search and the CLI's runtime dependencies in the MCP Bundle. Package only runtime artifacts in Docker.

  Require HTTPS for OAuth discovery and remote JWT signing keys, and preserve freshness across pages in the web and news widgets.

  Serve OAuth protected-resource metadata for IPv6 loopback issuers, mark local-to-web fallback as the last local page, and keep stdio launchers working with `--stdio` and inherited HTTP authentication settings.

  Bound OAuth discovery and startup key fetching. Keep image selections visible until the MCP Apps host confirms removal or if a ChatGPT upload fails. Preserve video results when a page fails to load.

  Bound OAuth introspection through response parsing and reuse startup signing keys for token verification. Audit output validation failures and clear MCP Apps video pagination when the host delivers a new search.
- 9b4e3e1: Reset pagination in web and local MCP Apps when the host runs a new search, even when the query text stays the same. Ignore late page responses from an earlier search.
- 87b77b7: Restore initial search results in MCPJam widgets by returning a structured summary alongside the widget data. Read ChatGPT's widget result envelope in all search widgets.

## 2.1.0

### Minor Changes

- Reduced bundle size
  Include LLM Context Search

## 2.0.1

### Patch Changes

- Added OpenAI Apps SDK and MCP Apps support

## 2.0.0

### Major Changes

- Add OpenAI Apps SDK and MCP Apps support

## 1.0.3

### Patch Changes

- MCPB package cleanup
- Rewrite workspace dependency for publish

## 1.0.2

### Patch Changes

- MCPB package cleanup

## 1.0.1

### Patch Changes

- Fix mcpb issues

## 1.0.0

### Major Changes

- - Added streamable http server
  - Removed image results as a resource
  - Removed return base64 string of image results

## 0.9.0

### Minor Changes

- - Update to latest @modelcontextprotocol/sdk
  - Address security issues
  - Update to mcpb format
