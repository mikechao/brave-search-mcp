# Vercel deployment guide

Set the Vercel project root to `apps/brave-search-mcp` and include workspace files outside the root so the build can compile the shared Brave Search SDK. Enable `ENABLE_EXPERIMENTAL_COREPACK=1` in the project to use the pnpm version pinned by the workspace. The included configuration routes `/mcp` and both OAuth protected-resource metadata paths to the Node Function. [Vercel monorepo settings](https://vercel.com/docs/monorepos) · [Vercel package managers](https://vercel.com/docs/package-managers)

In the Vercel dashboard, open **Project Settings → Environment Variables**. Set `BRAVE_API_KEY` and configure an HTTP authentication mechanism, such as `BRAVE_MCP_HTTP_API_KEY` for bearer-key authentication. The Vercel function requires HTTP authentication regardless of the value of `BRAVE_MCP_REQUIRE_AUTH`. JWT auth requires `BRAVE_MCP_AUTH_AUDIENCE`. For OAuth, set `BRAVE_MCP_OAUTH_RESOURCE_URL` to the public HTTPS `/mcp` URL or use the URL itself as `BRAVE_MCP_OAUTH_AUDIENCE`. If you use an opaque audience, configure the resource URL alongside it.

Set `ALLOWED_HOSTS` to the hostnames clients use to reach the function. If browser clients connect directly to `/mcp`, list their hostnames in `ALLOWED_ORIGINS`. By default, `/mcp` rejects requests with browser origins. Set `BRAVE_MCP_UI=true` to serve widget resources. Redeploy to apply changes to environment variables.

## Verify a preview

Use the URL of the preview built from the code you want to verify. `vercel curl` handles Vercel Deployment Protection separately from MCP authentication. [Vercel curl](https://vercel.com/docs/cli/curl)

```sh
MCP_PREVIEW_URL='https://your-preview.vercel.app'
vercel curl /mcp --deployment "$MCP_PREVIEW_URL" -- --include
```

Expect HTTP `401`, a `WWW-Authenticate: Bearer` challenge, and an `invalid_token` JSON error. With canonical OAuth configured, use `vercel curl` to fetch the challenge's `resource_metadata` URL and the root alias at `/.well-known/oauth-protected-resource`. Both documents should identify the public `/mcp` resource URL and the configured issuer.

Start MCP Inspector with a temporary catalog. Inspector saves custom headers in the catalog, so remove it after testing. [MCP Inspector web client](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector/web)

```sh
MCP_INSPECTOR_DIR=$(mktemp -d)
npx @modelcontextprotocol/inspector --catalog "$MCP_INSPECTOR_DIR/preview.json"
```

1. Add the preview's `/mcp` URL as a Streamable HTTP server and set **Protocol Era** to **modern** for revision `2026-07-28`.
2. If the preview uses Vercel Deployment Protection, set `x-vercel-protection-bypass` to the project's automation secret in the test client's headers. [Protection Bypass for Automation](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation)
3. For static key or JWT auth, set `Authorization` to `Bearer <token>`. For OAuth, sign in with the intended client.
4. Call `brave_web_search` and confirm it returns search results. If UI mode is enabled, read a widget in **Resources** and verify that its HTML loads.
