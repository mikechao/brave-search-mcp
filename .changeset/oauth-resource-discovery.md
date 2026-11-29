---
"brave-search-mcp": minor
---

Add canonical OAuth protected-resource discovery and optional required scopes for the HTTP MCP endpoint. Configure the public HTTPS `/mcp` URL to publish path-aware and root metadata and to validate the token's audience. Deployments that issue opaque audiences can configure a dedicated audience alongside the resource URL.
