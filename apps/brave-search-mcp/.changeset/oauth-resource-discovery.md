---
"brave-search-mcp": minor
---

Add optional canonical OAuth protected-resource discovery and required scopes for the HTTP MCP endpoint. Configure the public HTTPS `/mcp` URL to publish path-aware metadata and validate the token's audience. Deployments that issue opaque audiences can configure a dedicated audience explicitly. Existing configurations keep root discovery, and scope enforcement is opt-in.
