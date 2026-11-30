# Deploy Brave Search MCP to Vercel

Deploy the Brave Search Model Context Protocol (MCP) server from GitHub in your browser. For an existing Vercel project, use the Vercel CLI to deploy with OAuth and verify the production endpoint.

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

For bearer-key authentication, set `Authorization` to `Bearer your_mcp_key_here` using `BRAVE_MCP_HTTP_API_KEY`. For OAuth, sign in through your MCP client. Run `brave_web_search` to confirm you get search results.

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

For Scalekit, use the resource-specific issuer from the MCP server's **Metadata JSON** tab and set `BRAVE_MCP_OAUTH_VERIFY_STRATEGY=jwt-introspect`. Set `BRAVE_MCP_OAUTH_CLIENT_ID` and `BRAVE_MCP_OAUTH_CLIENT_SECRET` to the credentials your server uses to call the introspection endpoint. Store the secret as a Vercel Secret. [Scalekit client setup](https://docs.scalekit.com/authenticate/mcp/managing-mcp-clients/) · [HTTP authentication settings](../README.md#http-authentication)

Start with a working access token from the OAuth client that connects to `/mcp`. Using the same introspection credentials, test an unexpired ID token from the same provider and client and a refresh token from the same client and grant. Test the refresh token while it is still usable. Verify that both tokens return `active: false` from introspection and `401 invalid_token` on `/mcp`. [Release verification procedure](auth-behavior-matrix.md#verify-the-release-candidate)

## Deploy to production with OAuth using the CLI

Use these steps to enable OAuth on an existing Vercel project. Run the commands from the repository root with a current Vercel CLI. If you need to sign in, run `vercel login` and approve the request in your browser. If your checkout needs linking, run `vercel link` and select your existing project. [Vercel CLI setup](https://vercel.com/docs/cli) · [Link a project](https://vercel.com/docs/cli/project-linking)

### Configure your OAuth provider

Register the public HTTPS `/mcp` URL on your production domain as the API resource and token audience. Grant your MCP client access to that resource. Copy the exact `issuer` value from your provider’s discovery document, including any trailing slash. [OAuth settings](../README.md#http-authentication)

For Auth0, create a custom API with the `/mcp` URL as its **Identifier**. Choose the **RFC 9068** token profile and **RS256** signing. Under the tenant’s **Settings → Advanced**, enable **Resource Parameter Compatibility Profile** and **Include Issuer in Authorization Responses**. [Auth0 MCP setup](https://auth0.com/ai/docs/mcp/get-started/authorization-for-your-mcp-server)

For interactive sign-in, set **User-delegated Access** to **Per-app authorization** and **Client Access** to **No apps allowed**. Grant your registered MCP client **User-Delegated Access** in the API’s **Application Access** tab. [Auth0 access policies](https://auth0.com/docs/get-started/apis/api-access-policies-for-applications)

### Set the production variables and deploy

Replace the example URLs with your issuer and production `/mcp` URL. Add the three OAuth settings to Production. Keep `BRAVE_API_KEY` and `ENABLE_EXPERIMENTAL_COREPACK=1` in Production for the search API and workspace build. [Vercel environment variables](https://vercel.com/docs/cli/env#extended-usage)

```sh
oauth_issuer='https://your-tenant.us.auth0.com/'
mcp_url='https://your-project.vercel.app/mcp'

vercel env add BRAVE_MCP_OAUTH_ISSUER --environment production \
  --value "$oauth_issuer" --type config --yes
vercel env add BRAVE_MCP_OAUTH_RESOURCE_URL --environment production \
  --value "$mcp_url" --type config --yes
vercel env add BRAVE_MCP_REQUIRE_AUTH --environment production \
  --value true --type config --yes
```

If a variable already exists with the expected value, skip that command. To change a variable, use `vercel env update`. Vercel applies the new value to every environment the variable covers. [Update Vercel environment variables](https://vercel.com/docs/cli/env#updating-environment-variables)

After all three variables are set, run `vercel deploy --prod` to apply them. Once the deployment is ready, existing bearer-key clients must sign in through OAuth. [Production deployments](https://vercel.com/docs/cli/deploy#prod) · [Authentication behavior](../README.md#http-authentication-responses)

### Verify OAuth in production

Check the endpoint without credentials. Expect HTTP `401` and a `WWW-Authenticate` header that includes `resource_metadata`. [Vercel curl](https://vercel.com/docs/cli/curl)

```sh
vercel curl "$mcp_url" -- --include
mcp_origin="${mcp_url%/mcp}"
vercel curl "$mcp_origin/.well-known/oauth-protected-resource/mcp" -- --include
vercel curl "$mcp_origin/.well-known/oauth-protected-resource" -- --include
```

Both metadata URLs should return HTTP `200` and list your production `/mcp` URL as `resource` and your issuer in `authorization_servers`. To verify sign-in, connect to that same URL with an MCP client that supports revision `2026-07-28`. Sign in and run `brave_web_search`.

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
