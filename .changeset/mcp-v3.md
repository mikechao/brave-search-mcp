---
"brave-search-mcp": major
---

Require MCP revision `2026-07-28` and Node.js 20.19.0 or later. Rename the image search input to `query` and return structured search results. See the [3.0.0 migration guide](https://github.com/mikechao/brave-search-mcp/blob/main/docs/migrate-3.0.md) for client, tool, and deployment changes.

Require an audience for standalone JWT, require HTTPS for OAuth introspection, and preserve OAuth credentials exactly as configured. Reject request caps on HTTP, package only runtime artifacts in Docker, and preserve selected images when a ChatGPT widget upload fails.
