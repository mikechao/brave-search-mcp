# brave-search-mcp

## 3.0.1

### Patch Changes

- Add a link in the README where users can share how they use Brave Search MCP and what updates from the server would help their workflows.

  Update transitive `semver` and `css-what` dependencies to patched versions.

## 3.0.0

### Major Changes

- 1173a72: Serve MCP revision `2026-07-28` and clients that use the older `initialize` handshake over stdio and stateless Streamable HTTP. Require Node.js 20.19.0 or later. Rename the image search input to `query` and return structured search results. [3.0.0 migration guide](https://github.com/mikechao/brave-search-mcp/blob/main/docs/migrate-3.0.md)

  Use OAuth for JWT access-token verification over HTTP. Reject the old standalone JWT settings and require HTTPS for OAuth introspection. The migration guide covers the updated configuration and result formats.

### Minor Changes

- 5a48532: Deploy Brave Search MCP to Cloudflare Workers with bearer authentication or OAuth. Cloudflare can serve the same search widgets as Vercel and standalone deployments. All three targets share the SDK and widget build steps.
- 5b085ba: Add `jwt-introspect` as an OAuth verification strategy for providers such as Scalekit. It validates the signed JWT audience locally and checks that the token is active through introspection on every authenticated request.
- c402b6d: Add canonical OAuth protected-resource discovery and optional required scopes for the HTTP MCP endpoint. Configure the public HTTPS `/mcp` URL to publish path-aware and root metadata and to validate the token's audience. Deployments that issue opaque audiences can configure a dedicated audience alongside the resource URL.

### Patch Changes

- de26487: Reject invalid Cloudflare Worker auth bindings and apply the HTTP request policy before contacting the OAuth provider. Clarify local-search fallback results and browser origin settings in the 3.0.0 migration guide.
- b5dcf00: Log HTTP authentication failures with a fixed reason code. Distinguish missing credentials, rejected JWTs or introspected tokens, insufficient scopes, and verification errors while keeping tokens and provider responses out of the logs.
- 7f8e562: Require OAuth discovery metadata to identify the configured issuer exactly and validate the issuer on introspection responses that report one. Require an explicit `ALLOWED_ORIGINS` allowlist for browser requests on non-loopback HTTP and Vercel deployments.

  Reject invalid HTTP auth flags and blank provider URLs for the selected mechanism. Keep JWKS URL queries and static bearer verification digests out of logs.

  Support path-inserted OpenID Connect metadata and accept resource-bound introspected tokens without a subject. Reset MCP Apps news pagination when the host delivers a new search.

  Require the OAuth JWT access-token type and use a configured public HTTPS resource URL for discovery. Reject malformed JWKS and JWT clock skew settings at startup. Keep malformed OAuth metadata out of logs and accept Bearer headers with multiple separator spaces.

  Validate public signing key material and OAuth introspection authentication methods before starting HTTP authentication. Keep provider-supplied method values out of startup diagnostics.

  Reject undersized RSA signing keys and invalid explicit JWK algorithms at startup. Allow unsupported signing keys alongside usable keys. Reject malformed token types in OAuth introspection responses.

  Reject sender-constrained tokens and non-signing JWT algorithms. Validate JWKS refreshes before updating the key cache, validate introspection token-type syntax, and reject `offline_access` in MCP resource scopes. Keep Vercel preflight and allowed-origin error responses available during auth initialization failures.
- 7032401: Share selected image details and links in MCP Apps that accept text context. Include image bytes when the host advertises image support, with a text fallback if the image upload fails. Update the image search guidance to describe what the client can share and when to attach the image directly.
- 2c0a4de: Restore maps in the Brave Local Search widget with OpenLayers and OpenFreeMap tiles.
- ae56c63: Show the add-to-context buttons in the web and local search MCP Apps and share selected results with the model.
- caad24c: Size inline MCP Apps from their rendered search results so more results are visible in Claude.
- d7658ed: Add an optional search widget toggle to the Claude Desktop bundle. Widgets are off by default, and the CLI now accepts `BRAVE_MCP_UI=true` to enable them.
- 1173a72: Require an expected token audience for standalone HTTP OAuth, and support form-encoded Basic credentials for token introspection. Record returned tool errors as audit failures and include raw error messages only when raw audit logging is enabled.

  Preserve justification on widget page requests and keep the video freshness filter across pages. Match local web fallback guidance to the available controls and preserve the documented 50-image limit. Package the bundled CLI and widgets in the MCPB and include only runtime artifacts in the Docker image.

  Require HTTPS for OAuth discovery and remote JWT signing keys, and preserve freshness across pages in the web and news widgets.

  Serve OAuth protected-resource metadata for IPv6 loopback issuers, mark local-to-web fallback as the last local page, and keep stdio launchers working with `--stdio` and inherited HTTP authentication settings.

  Bound OAuth discovery and startup key fetching, and preserve video results when a page fails to load.

  Bound OAuth introspection through response parsing and reuse startup signing keys for token verification. Audit output validation failures and clear MCP Apps video pagination when the host delivers a new search.
- acee5ed: Add a Send to chat button for selected search results in MCP Apps. Guide users through sharing their selection with the chat.
- eeea437: Add `BRAVE_MCP_AUTH_MODE=static` to require the static bearer key and disable OAuth for HTTP deployments.
- fb4ae5f: Make the video modal's close button visible and accessible by keyboard while preserving click-to-dismiss on the backdrop.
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
