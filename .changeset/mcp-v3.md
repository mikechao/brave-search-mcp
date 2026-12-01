---
"brave-search-mcp": major
---

Require MCP revision `2026-07-28` and Node.js 20.19.0 or later. HTTP and stdio reject the legacy `initialize` handshake. Clients can discover server capabilities with `server/discover`.

Return structured search results and rename the image search input from `searchTerm` to `query`. LLM context results group snippets by source in an `items` array. Remove `contextThresholdMode` and continue to use `responseMode` to select compact or full results.

Require an explicit `ALLOWED_ORIGINS` list for browser origins on Vercel and non-loopback HTTP listeners. HTTP rejects the obsolete standalone JWT environment variables. Configure OAuth to verify JWT access tokens.

See the [3.0.0 migration guide](https://github.com/mikechao/brave-search-mcp/blob/main/docs/migrate-3.0.md) for client, tool, and deployment changes.
