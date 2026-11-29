---
"brave-search-mcp": patch
---

Require OAuth discovery metadata to identify the configured issuer exactly and validate the issuer on introspection responses that report one. Require an explicit `ALLOWED_ORIGINS` allowlist for browser requests on non-loopback HTTP and Vercel deployments.

Reject invalid HTTP auth flags and blank provider URLs for the selected mechanism. Ignore stale JWT settings when OAuth takes precedence. Keep JWKS URL queries and static bearer verification digests out of logs.

Support path-inserted OpenID Connect metadata and accept resource-bound introspected tokens without a subject. Reset MCP Apps news pagination when the host delivers a new search.

Require the OAuth JWT access-token type and use a configured public HTTPS resource URL for discovery. Reject malformed JWKS and JWT clock skew settings at startup. Keep malformed OAuth metadata out of logs and accept Bearer headers with multiple separator spaces.

Validate public signing key material and OAuth introspection authentication methods before starting HTTP authentication. Keep provider-supplied method values out of startup diagnostics.

Reject undersized RSA signing keys and invalid explicit JWK algorithms at startup. Allow unsupported signing keys alongside usable keys. Reject malformed token types in OAuth introspection responses.

Reject sender-constrained tokens and non-signing JWT algorithms. Validate JWKS refreshes before updating the key cache, validate introspection token-type syntax, and reject `offline_access` in MCP resource scopes. Keep Vercel preflight and allowed-origin error responses available during auth initialization failures.
