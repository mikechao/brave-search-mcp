---
"brave-search-mcp": minor
---

Add opt-in JSON audit events and justification requirements for tool calls. Every tool accepts an optional `justification` field. Enable `BRAVE_MCP_REQUIRE_JUSTIFICATION` to require it and `BRAVE_MCP_AUDIT_LOG` to record tool outcomes with hashed inputs by default.

Add a configurable request cap, rolling window, and cooldown per stdio connection. Standalone HTTP and Vercel reject a configured request cap.
