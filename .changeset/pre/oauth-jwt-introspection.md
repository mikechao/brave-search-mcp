---
"brave-search-mcp": minor
---

Add `jwt-introspect` as an OAuth verification strategy for providers such as Scalekit. It validates the signed JWT audience locally and checks that the token is active through introspection on every authenticated request.
