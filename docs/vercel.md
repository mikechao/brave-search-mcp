# Deploy Brave Search MCP to Vercel

Deploy the Brave Search Model Context Protocol (MCP) server from GitHub in your browser. Use the Vercel CLI to check the deployed endpoint, then run a search from your MCP client.

## Deploy from GitHub

Use the Deploy button to create a copy of the repository in your GitHub account and deploy with bearer authentication. Have a Brave Search API key ready and generate a separate secret for your MCP clients. [Brave Search API keys](https://brave.com/search/api/)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fmikechao%2Fbrave-search-mcp&root-directory=apps%2Fbrave-search-mcp&env=BRAVE_API_KEY%2CBRAVE_MCP_HTTP_API_KEY%2CENABLE_EXPERIMENTAL_COREPACK&envDefaults=%7B%22ENABLE_EXPERIMENTAL_COREPACK%22%3A%221%22%7D)

1. Click **Deploy with Vercel**, connect your GitHub account, and choose a name for the new repository.
2. Enter your Brave Search API key as `BRAVE_API_KEY`. Enter your separate bearer key as `BRAVE_MCP_HTTP_API_KEY`. Use a bearer key without whitespace or commas.
3. Click **Deploy**. Copy the production domain from your project’s **Overview** page.

The button sets **Root Directory** to `apps/brave-search-mcp` and prefills `ENABLE_EXPERIMENTAL_COREPACK=1` so Vercel uses the workspace’s pinned pnpm version. [Deploy Button settings](https://vercel.com/docs/deploy-button/build-settings) · [Vercel Corepack setup](https://vercel.com/docs/builds/configure-a-build#corepack)

## Verify the deployment

Install the Vercel CLI if needed, sign in, and use your production domain to check `/mcp`. Run these commands from any directory. [Vercel CLI](https://vercel.com/docs/cli) · [Test a deployment by URL](https://vercel.com/docs/cli/curl#request-a-protected-deployment-by-url)

```sh
npm install --global vercel
vercel login
vercel curl https://your-project.vercel.app/mcp -- --include
```

For a server with authentication, expect HTTP `401` and a `WWW-Authenticate: Bearer` header. Add the same `/mcp` URL to your client as a Streamable HTTP server.

If you set `BRAVE_MCP_HTTP_API_KEY`, set `Authorization` to `Bearer your_mcp_key_here` using that key. For OAuth, sign in through your MCP client. Run `brave_web_search` to confirm you get search results.

## Import from the Vercel dashboard

Import the repository from the dashboard to configure OAuth or other settings before the first deployment.

1. In Vercel, create a **New Project**. Choose **Import Third-Party Git Repository** and paste `https://github.com/mikechao/brave-search-mcp`. If you already have a GitHub fork, import it from the repository list. [Vercel Git import](https://vercel.com/docs/git#deploying-a-git-repository)
2. Set **Root Directory** to `apps/brave-search-mcp`. Keep **Include source files outside of the Root Directory in the Build Step** enabled so Vercel can build the shared Brave Search SDK. New projects enable this by default. [Vercel monorepo settings](https://vercel.com/docs/monorepos/monorepo-faq#can-i-share-source-files-between-projects-are-shared-packages-supported)
3. Under **Environment Variables**, set `ENABLE_EXPERIMENTAL_COREPACK` to `1` and enter your `BRAVE_API_KEY`. Set the environment variables you need before clicking **Deploy**. [MCP server settings](#configure-the-mcp-server)
4. Copy the production domain and [verify the deployment](#verify-the-deployment).

## Configure the MCP server

Set these environment variables when you import the project or under **Project Settings → Environment Variables**. If you change them after setup, redeploy to apply the changes.

- To require authentication, configure OAuth or `BRAVE_MCP_HTTP_API_KEY` and set `BRAVE_MCP_REQUIRE_AUTH=true`. The server allows anonymous access when you leave authentication unconfigured and the flag unset or `false`. [HTTP authentication settings](../README.md#http-authentication)
- For OAuth, set `BRAVE_MCP_OAUTH_RESOURCE_URL` to the public HTTPS `/mcp` URL or use that URL as `BRAVE_MCP_OAUTH_AUDIENCE`. If you use an opaque audience, also set the resource URL.
- To restrict the hostnames clients can use to reach the server, list them in `ALLOWED_HOSTS`.
- If browser clients connect directly to `/mcp`, list their hostnames in `ALLOWED_ORIGINS`. By default, `/mcp` rejects requests with browser origins.
- To serve widget resources, set `BRAVE_MCP_UI=true`.

## Verify a preview

Use the preview URL to check authentication headers, OAuth discovery, and tool calls before a production deployment. Run `vercel curl` with the full `/mcp` URL to include the response headers. The CLI can use your project’s bypass secret for Vercel Deployment Protection. [Vercel curl](https://vercel.com/docs/cli/curl)

```sh
MCP_PREVIEW_URL='https://your-preview.vercel.app'
vercel curl "$MCP_PREVIEW_URL/mcp" -- --include
```

With authentication enabled, expect HTTP `401`, a `WWW-Authenticate: Bearer` challenge, and an `invalid_token` JSON error. For OAuth, use `vercel curl` to fetch the `resource_metadata` URL from the challenge. Then fetch `/.well-known/oauth-protected-resource` on the preview domain. Both documents should identify the public `/mcp` resource URL and your OAuth issuer.

To test tools and resources, start MCP Inspector with a temporary catalog. Inspector saves custom headers in that file, so remove it after testing. [MCP Inspector web client](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector/web)

```sh
MCP_INSPECTOR_DIR=$(mktemp -d)
npx @modelcontextprotocol/inspector --catalog "$MCP_INSPECTOR_DIR/preview.json"
```

1. Add the preview’s `/mcp` URL as a Streamable HTTP server. Set **Protocol Era** to **modern** for revision `2026-07-28`.
2. If the preview uses Vercel Deployment Protection, set the `x-vercel-protection-bypass` header to the project’s automation secret. [Protection Bypass for Automation](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-automation)
3. For bearer-key authentication, set `Authorization` to `Bearer your_mcp_key_here`. For OAuth, sign in with the client you configured.
4. Call `brave_web_search` and confirm it returns search results. If you enabled widgets, read one in **Resources** and verify that its HTML loads.
