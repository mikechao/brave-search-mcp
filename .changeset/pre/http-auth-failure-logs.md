---
"brave-search-mcp": patch
---

Log HTTP authentication failures with a fixed reason code. Distinguish missing credentials, rejected JWTs or introspected tokens, insufficient scopes, and verification errors while keeping tokens and provider responses out of the logs.
