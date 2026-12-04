# Deploy Brave Search MCP to Cloudflare Workers

Deploy the Brave Search Model Context Protocol (MCP) server to Cloudflare Workers Free with the Cloudflare CLI (`cf`). The Worker serves search tools over Streamable HTTP and requires a bearer key by default. Workers Free includes 100,000 requests per day and 10 ms of CPU time per request. [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) · [Cloudflare CLI](https://developers.cloudflare.com/cf/get-started/)

## Prepare the project

Have a Cloudflare account and a Brave Search API key ready. Use a current Node.js 24 LTS release with pnpm. The repo pins the `cf` 1.0 release candidate and includes the Worker configuration. [Brave Search API keys](https://brave.com/search/api/) · [Cloudflare CLI requirements](https://developers.cloudflare.com/cf/get-started/#requirements) · [Worker configuration](../apps/brave-search-mcp/cloudflare.config.ts)

From the repository root, install the workspace dependencies. Run the remaining commands from `apps/brave-search-mcp`. Cloudflare, Vercel, and standalone builds use the same Vite configuration to build the shared Brave Search package and widgets. [Build configuration](../apps/brave-search-mcp/vite.config.ts)

```sh
pnpm install --frozen-lockfile
cd apps/brave-search-mcp
```

The workspace installs `cf` in `apps/brave-search-mcp`. To sign in from the repository root, run `pnpm -C apps/brave-search-mcp exec cf auth login`.

Create `.dev.vars` in that directory with the two keys. Generate a separate bearer key without whitespace or commas and give it to the MCP clients you want to authorize. Git ignores `.dev.vars`. [Local variables and secrets](https://developers.cloudflare.com/cf/projects/#local-variables-and-secrets)

```dotenv
BRAVE_API_KEY=your_brave_api_key_here
BRAVE_MCP_HTTP_API_KEY=your_mcp_bearer_key_here
```

## Verify locally

Start the local Worker and copy the URL printed by `cf dev`. You can run this check before you sign in to Cloudflare. [Cloudflare local development](https://developers.cloudflare.com/cf/projects/#start-development)

```sh
pnpm exec cf dev
```

In another terminal, request `/mcp` at the local URL. Expect HTTP `401` and a `WWW-Authenticate: Bearer` header.

```sh
curl -i http://localhost:5173/mcp
```

## Deploy to Workers Free

Sign in and upload the Worker and its secrets together. If `cf` asks you to select an account, choose the one where you want to host the Worker. To check the build before signing in, run `pnpm exec cf deploy --dry-run`. [Cloudflare account selection](https://developers.cloudflare.com/cf/get-started/#select-an-account) · [Deploy a Worker](https://developers.cloudflare.com/cf/projects/#deploy)

```sh
pnpm exec cf auth login
pnpm exec cf deploy --secrets-file .dev.vars
```

Copy the `https://brave-search-mcp.<subdomain>.workers.dev` URL from the deploy output and append `/mcp`. If you use the same Cloudflare account for several deployments, give each Worker a distinct `name` in `cloudflare.config.ts`. [Workers URLs](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)

## Verify the deployment

Run the same unauthenticated `curl -i` check against your deployed `/mcp` URL and confirm it returns `401`. Add that URL to an MCP client as a Streamable HTTP server. Set the `Authorization` header to `Bearer your_mcp_bearer_key_here`, then call `brave_web_search` and confirm it returns results. [MCP Inspector web client](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector/web)

## Configure the MCP server

Set non-secret options under `worker.env` in `cloudflare.config.ts` using `bindings.text()`. Use `bindings.secret()` for secrets and supply their values through `--secrets-file`. [Worker bindings](https://developers.cloudflare.com/cf/projects/cloudflare-config/#declare-bindings) · [Server settings](../README.md#http-authentication)

- To restrict which hostnames can reach the server, set `ALLOWED_HOSTS` to a comma-separated list of hostnames.
- If browser clients connect directly to `/mcp`, set `ALLOWED_ORIGINS` to a comma-separated list of their origins. The server rejects browser origins by default.

### Enable search widgets

Set `BRAVE_MCP_UI=true` in the file you pass to `cf deploy --secrets-file`. The Cloudflare build packages the same widget HTML used by the standalone server. After deploying, refresh the tools in your MCP client and run `brave_image_search` to check the widget.

For local development, pass `BRAVE_MCP_UI=true` when starting `cf dev`. Add `--mode oauth` if your local Worker uses OAuth.

```sh
BRAVE_MCP_UI=true pnpm exec cf dev
```

### Use OAuth with token introspection

Determine the public `/mcp` URL first, then register it with your OAuth provider. The steps below use Scalekit with signed access tokens and introspection. [OAuth settings](../README.md#http-authentication)

#### Determine the public MCP URL

In Cloudflare, open **Workers & Pages** and find or set your account’s `workers.dev` subdomain. Combine it with `worker.name` in `cloudflare.config.ts` to get your `/mcp` URL before deploying. With the default Worker name, use `https://brave-search-mcp.<account-subdomain>.workers.dev/mcp`. [Configure your Workers subdomain](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/#configure-workersdev)

If you need the endpoint to be live first, [deploy with a bearer key](#deploy-to-workers-free) and copy the URL from the deploy output. Keep the same Cloudflare account and Worker name when you deploy with OAuth.

#### Register the resource in Scalekit

1. Under **MCP Servers**, add the Cloudflare `/mcp` URL as the **Server URL** and enable dynamic client registration (DCR) for clients that use it. If Scalekit shows **Resource bound issuer** for this resource, enable it. [Scalekit MCP setup](https://docs.scalekit.com/authenticate/mcp/quickstart/) · [Resource-bound issuers](https://docs.scalekit.com/authenticate/mcp/migrate-to-2026-07-28-mcp-spec/)
2. Open **Metadata JSON** for the MCP server and copy the exact URL from `authorization_servers` into `BRAVE_MCP_OAUTH_ISSUER`. Use the Cloudflare `/mcp` URL for `BRAVE_MCP_OAUTH_RESOURCE_URL`. Scalekit uses the registered **Server URL** as a token audience. [Scalekit resource setup](https://docs.scalekit.com/authenticate/mcp/quickstart/)
3. Under that server’s **Clients** tab, create a client with **Client Credentials Flow** for the Worker’s introspection requests. Copy its ID and secret into `BRAVE_MCP_OAUTH_CLIENT_ID` and `BRAVE_MCP_OAUTH_CLIENT_SECRET`. MCP clients that use DCR get their own credentials when they connect. [Scalekit client setup](https://docs.scalekit.com/authenticate/mcp/managing-mcp-clients/)

#### Set the deployment variables

Put the Cloudflare resource settings in `.dev.vars` in `apps/brave-search-mcp`. If `.dev.vars` already contains settings for a local tunnel, put the Cloudflare settings in `.dev.vars.production` and pass that file to `--secrets-file` when you deploy. [Cloudflare deployment options](https://developers.cloudflare.com/cf/projects/#deploy)

```dotenv
BRAVE_API_KEY=your_brave_api_key_here
BRAVE_MCP_OAUTH_ISSUER=https://your-issuer.example.com
BRAVE_MCP_OAUTH_RESOURCE_URL=https://brave-search-mcp.your-subdomain.workers.dev/mcp
BRAVE_MCP_OAUTH_VERIFY_STRATEGY=jwt-introspect
BRAVE_MCP_OAUTH_CLIENT_ID=your_introspection_client_id_here
BRAVE_MCP_OAUTH_CLIENT_SECRET=your_introspection_client_secret_here
```

To check your local OAuth setup, start the Worker with the OAuth bindings and request its challenge and metadata from another terminal.

```sh
pnpm exec cf dev --mode oauth
```

```sh
curl -i http://localhost:5173/mcp
curl -i http://localhost:5173/.well-known/oauth-protected-resource/mcp
```

Expect HTTP `401` with `resource_metadata` in the `WWW-Authenticate` header on `/mcp`. The metadata endpoint should return HTTP `200` and list the configured HTTPS `/mcp` URL as `resource`.

#### Deploy and verify OAuth

Sign in to Cloudflare and deploy with the OAuth bindings. Pass the file that holds the settings for the public Cloudflare `/mcp` URL.

```sh
pnpm exec cf auth login
pnpm exec cf deploy --mode oauth --secrets-file .dev.vars
```

Repeat the checks against the deployed URL. Connect with an OAuth-capable MCP client, sign in, and run `brave_web_search`.

If you deployed with a bearer key before switching to OAuth, delete the old `BRAVE_MCP_HTTP_API_KEY` secret after verifying OAuth. Deployments retain secrets from previous versions. [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
