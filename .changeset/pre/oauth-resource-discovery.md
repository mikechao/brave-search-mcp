---
"brave-search-mcp": minor
---

Add static bearer and OAuth authentication for standalone HTTP and Vercel. Set `BRAVE_MCP_REQUIRE_AUTH=true` to require a configured authentication mode. When both modes are configured, OAuth handles every request.

OAuth supports JWKS and token introspection, with optional required scopes. Configure the public HTTPS `/mcp` URL to publish path-aware and root protected-resource metadata and to validate the token audience. Deployments that issue opaque audiences can configure a dedicated audience alongside the resource URL.
