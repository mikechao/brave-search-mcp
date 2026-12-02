---
"brave-search-mcp": major
---

Serve MCP revision `2026-07-28` and clients that use the older `initialize` handshake over stdio and stateless Streamable HTTP. Require Node.js 20.19.0 or later. Rename the image search input to `query` and return structured search results. [3.0.0 migration guide](https://github.com/mikechao/brave-search-mcp/blob/main/docs/migrate-3.0.md)

Require an audience for standalone JWT, require HTTPS for OAuth introspection, and preserve OAuth credentials exactly as configured. Reject request caps on HTTP, package only runtime artifacts in Docker, and preserve selected images when a ChatGPT widget upload fails.
