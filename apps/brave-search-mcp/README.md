# Brave Search MCP Server

An MCP Server implementation that integrates the [Brave Search API](https://brave.com/search/api/), providing, Web Search, Local Points of Interest Search, Video Search, Image Search, News Search and LLM Context Search capabilities

<a href="https://glama.ai/mcp/servers/@mikechao/brave-search-mcp">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/@mikechao/brave-search-mcp/badge" alt="Brave Search MCP server" />
</a>

## MCP client compatibility

HTTP and stdio clients must support MCP protocol revision [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28) and use `server/discover`. The server rejects the older `initialize` handshake on both transports. When using the v2 TypeScript SDK, pin the client with `{ versionNegotiation: { mode: { pin: '2026-07-28' } } }`.

For clients that only support `initialize`, pin the server package to `brave-search-mcp@2.1.0`. Use Node.js 24 for the legacy HTTP server. Node.js 20.19.0 works with the 2.1.0 stdio server, but its HTTP server requires `Promise.withResolvers`, which is unavailable on that runtime.

See the [3.0.0 migration guide](https://github.com/mikechao/brave-search-mcp/blob/main/docs/migrate-3.0.md) for runtime, tool, and deployment changes.

## Features

- **Web Search**: Perform a regular search on the web
- **Image Search**: Search the web for images.
- **News Search**: Search the web for news
- **Video Search**: Search the web for videos
- **Local Points of Interest Search**: Search for local physical locations, businesses, restaurants, services, etc
- **LLM Context Search**: Fetch and extract full web page content optimized for reading and synthesizing sources

## Tools

- **brave_web_search**
  - Execute web searches using Brave's API
  - Inputs:
    - `query` (string): The term to search the internet for
    - `count` (number, optional): The number of results to return (max 20, default 10)
    - `offset` (number, optional, default 0): The offset for pagination
    - `freshness` (enum, optional): Filters search results by when they were discovered
      - The following values are supported
        - pd: Discovered within the last 24 hours.
        - pw: Discovered within the last 7 Days.
        - pm: Discovered within the last 31 Days.
        - py: Discovered within the last 365 Days
        - YYYY-MM-DDtoYYYY-MM-DD: Custom date range (e.g., 2022-04-01to2022-07-30)

- **brave_image_search**
  - Get images from the web relevant to the query
  - Inputs:
    - `query` (string): The term to search the internet for images of
    - `count` (number, optional): The number of images to return (max 50, default 10)

- **brave_news_search**
  - Searches the web for news
  - Inputs:
    - `query` (string): The term to search the internet for news articles, trending topics, or recent events
    - `count` (number, optional): The number of results to return (max 20, default 10)
    - `offset` (number, optional, default 0): The zero-based offset for pagination (max 9)
    - `freshness` (enum, optional): Filters search results by when they were discovered
      - The following values are supported
        - pd: Discovered within the last 24 hours.
        - pw: Discovered within the last 7 Days.
        - pm: Discovered within the last 31 Days.
        - py: Discovered within the last 365 Days
        - YYYY-MM-DDtoYYYY-MM-DD: Custom date range (e.g., 2022-04-01to2022-07-30)

- **brave_local_search**
  - Search for local businesses, services and points of interest
  - Falls back to brave_web_search on the initial page if no location results are found
  - Inputs:
    - `query` (string): Local search term
    - `count` (number, optional): The number of results to return (max 20, default 5)
    - `offset` (number, optional, default 0): The zero-based offset for pagination (max 9)

- **brave_video_search**
  - Search the web for videos
  - Inputs:
    - `query`: (string): The term to search for videos
    - `count`: (number, optional): The number of videos to return (max 20, default 10)
    - `offset` (number, optional, default 0): The zero-based offset for pagination (max 9)
    - `freshness` (enum, optional): Filters search results by when they were discovered
      - The following values are supported
        - pd: Discovered within the last 24 hours.
        - pw: Discovered within the last 7 Days.
        - pm: Discovered within the last 31 Days.
        - py: Discovered within the last 365 Days
        - YYYY-MM-DDtoYYYY-MM-DD: Custom date range (e.g., 2022-04-01to2022-07-30)

- **brave_llm_context_search**
  - Pre-extracted web content optimized for AI agents, LLM grounding, and RAG pipelines.
  - Uses Brave's `balanced` context threshold mode in `compact` mode and disables Brave relevance filtering in `full` mode.
  - Inputs:
    - `query` (string): The search query. Maximum 400 characters and 50 words. When `url` is provided, the query only ranks retrieved snippets locally in `compact` mode.
    - `url` (string, optional): When provided, Brave retrieves context using the URL alone in both response modes. The tool returns only snippets from that exact URL.
    - `count` (number, optional, default 8): The maximum number of search results considered. Minimum 1, maximum 50.
    - `maximumNumberOfUrls` (number, optional, default 8): The maximum number of URLs to include in the response. Minimum 1, maximum 50.
    - `maximumNumberOfTokens` (number, optional, default 2048): The approximate maximum number of tokens in the returned context. Minimum 1024, maximum 32768.
    - `maximumNumberOfSnippets` (number, optional, default 16): The maximum number of snippets across all URLs. Minimum 1, maximum 100.
    - `maximumNumberOfTokensPerUrl` (number, optional, default 512): The maximum number of tokens per URL. Minimum 512, maximum 8192.
    - `maximumNumberOfSnippetsPerUrl` (number, optional, default 2): The maximum number of snippets per URL. Minimum 1, maximum 100.
    - `responseMode` (enum, optional, default `compact`): `compact` applies Brave's `balanced` relevance filtering plus local snippet filtering/truncation. `full` disables Brave's relevance filtering and returns raw snippets without local filtering or truncation.
    - `maxSnippetChars` (number, optional, default 400): Maximum characters per snippet in compact mode. Minimum 80, maximum 4000.
    - `maxOutputChars` (number, optional, default 8000): Approximate maximum serialized response size in compact mode. Minimum 1000, maximum 100000.

## OpenAI Apps & MCP Apps Support

<p align="center">
  <a href="https://www.youtube.com/watch?v=Z5KiC00gBVE">
    <img src="https://img.youtube.com/vi/Z5KiC00gBVE/maxresdefault.jpg" alt="Watch the demo" width="80%">
  </a>
  <br>
  <a href="https://www.youtube.com/watch?v=Z5KiC00gBVE"><em>▶️ Click to watch the demo video</em></a>
</p>

There is now support for [OpenAI Apps](https://developers.openai.com/apps-sdk/) and [MCP Apps](https://modelcontextprotocol.io/docs/extensions/apps) in this MCP Server. When UI mode is enabled for each tool there is a corresponding UI widget that let's you control what gets added to the model's context. See the directions in [usage with ChatGPT section](#usage-with-chatgpt).

## Configuration

### Getting an API Key

1. Sign up for a [Brave Search API account](https://brave.com/search/api/)
2. Choose a plan
3. Generate your API key [from the developer dashboard](https://api.search.brave.com/app/keys)

### Runtime modes

By default the MCP server runs in stdio mode.

```bash
BRAVE_API_KEY="your_key_here" npx -y brave-search-mcp
```

To enable Streamable HTTP mode:

```bash
BRAVE_API_KEY="your_key_here" npx -y brave-search-mcp --http
```

By default the server listens on port 3001.
The URL is:

```
http://0.0.0.0:3001/mcp
```

### Environment variables

Set `BRAVE_API_KEY` for every deployment. The other requirements depend on your transport, hosting environment, and authentication method.

#### General and stdio settings

| Variable              | Required when | Default if unset | Purpose                                                                        |
| --------------------- | ------------- | ---------------- | ------------------------------------------------------------------------------ |
| `BRAVE_API_KEY`       | Always        | None             | Authenticates the server to Brave Search.                                      |
| `BRAVE_MCP_CALLER_ID` | Optional      | None             | Sets a caller identifier for local stdio connections.                          |
| `BRAVE_MCP_UI`        | Optional      | `false`          | Vercel only. Set to `true` to serve widget resources. For the CLI, use `--ui`. |

#### HTTP networking

| Variable          | Required when | Default if unset                                                 | Purpose                                                              |
| ----------------- | ------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------- |
| `HOST`            | Optional      | `0.0.0.0`                                                        | Sets the bind address for standalone HTTP.                           |
| `PORT`            | Optional      | `3001`                                                           | Sets the listening port for standalone HTTP.                         |
| `ALLOWED_HOSTS`   | Optional      | Loopback hostnames on loopback bindings. Any hostname otherwise. | Restricts the HTTP `Host` header to a list of hostnames.             |
| `ALLOWED_ORIGINS` | Optional      | Loopback origins on loopback bindings only.                      | Restricts browser `Origin` headers on `/mcp` to a list of hostnames. |

Use comma-separated hostnames such as `localhost,127.0.0.1,my-app.ngrok-free.app`. A configured list replaces the default. For example, `ALLOWED_ORIGINS=browser.example.com` allows a browser at `https://browser.example.com` to connect to `/mcp` on a different hostname.

Origin matching ignores the scheme and port. Set `ALLOWED_ORIGINS=[]` to reject all browser origins. Requests without an `Origin` header still follow the host and authentication rules.

To run the HTTP server locally and allow loopback hosts, use the following command.

```bash
HOST=127.0.0.1 ALLOWED_HOSTS=localhost,127.0.0.1 \
  BRAVE_API_KEY="your_brave_api_key_here" npx -y brave-search-mcp --http
```

To run with an ngrok tunnel and serve widget resources, add your tunnel hostname to `ALLOWED_HOSTS` and pass `--ui`.

```bash
HOST=127.0.0.1 ALLOWED_HOSTS=localhost,127.0.0.1,my-app.ngrok-free.app \
  BRAVE_API_KEY="your_brave_api_key_here" npx -y brave-search-mcp --http --ui
```

#### HTTP authentication

Standalone HTTP accepts anonymous requests when you leave authentication unconfigured. Vercel always requires an HTTP authentication mechanism. Any configured mechanism protects `/mcp`.

Set `BRAVE_MCP_REQUIRE_AUTH` to `true` or `false`, or leave it unset. Unset unused provider URLs instead of assigning empty values.

| Variable                            | Required when                                   | Default if unset           | Purpose                                                                                |
| ----------------------------------- | ----------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------- |
| `BRAVE_MCP_REQUIRE_AUTH`            | Optional                                        | `false` on standalone HTTP | Set to `true` to require an authentication mechanism at startup.                       |
| `BRAVE_MCP_HTTP_API_KEY`            | Using static bearer authentication              | None                       | Sets the bearer key for incoming MCP requests. Use a key without whitespace or commas. |
| `BRAVE_MCP_JWKS_URI`                | Configuring JSON Web Token (JWT) authentication | None                       | Sets the JSON Web Key Set (JWKS) endpoint for JWT verification.                        |
| `BRAVE_MCP_AUTH_AUDIENCE`           | Using JWT authentication                        | None                       | Sets the expected JWT audience.                                                        |
| `BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS` | Optional                                        | `30`                       | Sets the clock skew tolerance for JWT verification in seconds.                         |
| `BRAVE_MCP_OAUTH_ISSUER`            | Configuring OAuth authentication                | None                       | Sets the OAuth issuer URL.                                                             |
| `BRAVE_MCP_OAUTH_AUDIENCE`          | See OAuth requirements below                    | Resource URL, if set       | Sets the expected OAuth access token audience.                                         |
| `BRAVE_MCP_OAUTH_RESOURCE_URL`      | See OAuth requirements below                    | None                       | Sets the public HTTPS MCP endpoint URL, including `/mcp`, for resource discovery.      |
| `BRAVE_MCP_OAUTH_VERIFY_STRATEGY`   | Optional                                        | `jwks`                     | Chooses token verification by `jwks` or `introspect`.                                  |
| `BRAVE_MCP_OAUTH_CLIENT_ID`         | Using introspection or setting a client secret  | None                       | Sets the OAuth client ID.                                                              |
| `BRAVE_MCP_OAUTH_CLIENT_SECRET`     | Using introspection                             | None                       | Sets the OAuth client secret.                                                          |
| `BRAVE_MCP_OAUTH_REQUIRED_SCOPES`   | Optional                                        | No required scopes         | Sets comma-separated scopes, such as `search:read`, that an OAuth token must include.  |

OAuth on standalone HTTP and Vercel requires the public HTTPS `/mcp` URL. Set it in `BRAVE_MCP_OAUTH_RESOURCE_URL` or use the URL itself as `BRAVE_MCP_OAUTH_AUDIENCE`. Opaque audiences require a separate `BRAVE_MCP_OAUTH_RESOURCE_URL`.

Use direct HTTPS URLs for the OAuth issuer and JWKS endpoints. Set `BRAVE_MCP_OAUTH_ISSUER` to the exact `issuer` value from the provider's discovery metadata, including any trailing slash. Plain HTTP is allowed for loopback JWT endpoints and loopback OAuth issuers with loopback JWKS endpoints.

OAuth JWKS verification requires `typ: at+jwt` or `typ: application/at+jwt` in the protected header. For providers that issue opaque or differently typed access tokens, use introspection with a provider that verifies the token is an access token. Introspection requires an HTTPS endpoint from issuer metadata that accepts requests directly. Configure the OAuth client ID and secret exactly as provided by the issuer, including any spaces.

Use bearer access tokens for JWT and OAuth authentication. Tokens bound to a DPoP key or a client certificate are rejected.

#### Request limits and audit logging

| Variable                          | Required when      | Default if unset | Purpose                                                                                                 |
| --------------------------------- | ------------------ | ---------------- | ------------------------------------------------------------------------------------------------------- |
| `BRAVE_MCP_REQUEST_LIMIT`         | Optional for stdio | No request cap   | Sets a positive integer cap on tool calls. Fallback calls are exempt.                                   |
| `BRAVE_MCP_WINDOW_SECONDS`        | Optional           | `0`              | Sets the rolling window in seconds. Use `0` to count all calls in the connection.                       |
| `BRAVE_MCP_COOLDOWN_SECONDS`      | Optional           | `0`              | Sets how many seconds to block calls after they exceed the rolling limit. Use `0` to skip the cooldown. |
| `BRAVE_MCP_REQUIRE_JUSTIFICATION` | Optional           | `false`          | Set to `true` to require a non-empty `justification` string on tool calls.                              |
| `BRAVE_MCP_AUDIT_LOG`             | Optional           | `false`          | Set to `true` to emit audit logs.                                                                       |
| `BRAVE_MCP_AUDIT_LOG_RAW`         | Optional           | `false`          | Set to `true` to include raw queries, URLs, justifications, and tool error messages in audit events.    |
| `BRAVE_MCP_AUDIT_HMAC_SECRET`     | Reserved           | None             | Leave unset. This setting is reserved for keyed audit fingerprints.                                     |

The request cap tracks tool calls across a stdio connection. Standalone HTTP and Vercel reject a configured cap at startup.

For audit event examples and coverage, see the [audit logging and justification guide](https://github.com/mikechao/brave-search-mcp/blob/main/newFeatures.md).

### HTTP authentication responses

When multiple HTTP mechanisms are configured, the server selects OAuth first, JWT second, and the static key third. The selected mechanism alone verifies requests. Send a single `Authorization: Bearer <token>` header on `/mcp` requests.

When static-key auth is selected, startup now fails for an explicitly empty key or a key containing whitespace, commas, or characters that HTTP headers cannot carry. Earlier versions ignored an empty `BRAVE_MCP_HTTP_API_KEY` and trimmed surrounding whitespace from configured keys. For anonymous HTTP, unset the variable, leave other auth mechanisms unset, and leave the auth startup requirement off.

Missing or rejected credentials return HTTP `401` with an `invalid_token` JSON error and a `WWW-Authenticate: Bearer` challenge. OAuth challenges include `resource_metadata` for discovery. Allowed browser origins can read the challenge through CORS. Provider failures, such as an unavailable JWKS or introspection endpoint, return a generic `500 server_error`.

### OAuth discovery and required scopes

The server advertises `/.well-known/oauth-protected-resource/mcp` in its challenges and serves the same document at `/.well-known/oauth-protected-resource`. Both routes use the configured public HTTPS URL, including when a reverse proxy terminates TLS and forwards plain HTTP.

For URL audiences, configure the identity provider to issue the public `/mcp` URL as an audience. The server uses the resource URL as the expected audience by default. An explicit URL audience must identify the same endpoint. The server accepts the configured audience and the canonical URL it publishes in discovery, including when the configured audience spells out the default HTTPS port. For an opaque audience, set `BRAVE_MCP_OAUTH_AUDIENCE` to the identifier the provider issues specifically for this server. Configure the issuer to publish OAuth discovery metadata for the same issuer URL.

After the identity provider issues the scopes your clients need, set `BRAVE_MCP_OAUTH_REQUIRED_SCOPES=search:read`. The server advertises the required scopes in discovery and challenges. Valid credentials missing a required scope receive HTTP `403 insufficient_scope`. Leave the variable unset to keep scope enforcement off.

Use resource permissions in `BRAVE_MCP_OAUTH_REQUIRED_SCOPES`. The server rejects `offline_access`, which clients can request from the provider for refresh tokens.

### Vercel

See the [Vercel deployment guide](https://github.com/mikechao/brave-search-mcp/blob/main/docs/vercel.md).

### Usage with ChatGPT

The Brave Search MCP Server can be used with the web UI of ChatGPT. It takes a few steps.

#### 1. Enable Developer Mode in ChatGPT

Settings → Apps → Advanced settings → Developer mode

Additional instructions [here](https://platform.openai.com/docs/guides/developer-mode)

#### 2. Run the Brave Search MCP in HTTP mode and UI mode

```bash
BRAVE_API_KEY="your_key_here" npx -y brave-search-mcp --http --ui
```

#### 3. Create a local tunnel to expose the MCP Server to ChatGPT

Sign up and configure [ngrok](https://ngrok.com/), the free plan works.

```bash
ngrok http 3001
```

Take note of the forwarding URL.

```bash
...
Forwarding                    https://john-joe-asdf.ngrok-free.dev -> http://localhost:3001
...
```

#### 4. Add Brave Search MCP as a Connector to ChatGPT

Open [ChatGPT Apps settings](https://chatgpt.com/#settings/Connectors)

Click Apps

Click Create Apps

Fill out the form using the URL from step 3 as the MCP Server URL, but add `/mcp`.

```
https://john-joe-asdf.ngrok-free.dev/mcp
```

For Authentication, select 'No Auth'

Tick the checkbox for 'I understand and want to continue'

Then click Create.

#### 5. Using the Brave Search MCP Server

In the ChatGPT UI, click the '+' button, scroll to '...more', select the newly created Brave Search app, and enter your query.

### Usage with Claude Code

Claude Code can connect over stdio or HTTP when its v2 MCP runtime negotiates revision `2026-07-28`. On a Claude Code version that supports both runtimes, set `MCP_SDK_GENERATION=v2` and `MCP_PROTOCOL_NEGOTIATION=auto` in the environment that starts Claude Code to select the v2 runtime and enable discovery. See the [Claude Code MCP runtime documentation](https://code.claude.com/docs/en/mcp#mcp-client-runtimes).

For the v2 runtime, use the stdio command for your platform. If your setup uses the v1 runtime or forces legacy negotiation, replace `brave-search-mcp` in the command's arguments with `brave-search-mcp@2.1.0`.

**Windows:**

```bash
claude mcp add-json brave-search '{"command":"cmd","args":["/c","npx","-y","brave-search-mcp"],"env":{"BRAVE_API_KEY":"YOUR_API_KEY_HERE"}}'
```

**Linux/macOS:**

```bash
claude mcp add-json brave-search '{"command":"npx","args":["-y","brave-search-mcp"],"env":{"BRAVE_API_KEY":"YOUR_API_KEY_HERE"}}'
```

Replace `YOUR_API_KEY_HERE` with your actual Brave Search API key.

### Usage with Claude Desktop

#### MCP Bundle (MCPB)

1. Download the `mcpb` file from the [Releases](https://github.com/mikechao/brave-search-mcp/releases)
2. Open it with Claude Desktop
   or
   Go to File -> Settings -> Extensions and drag the .mcpb file to the window to install it

#### Docker

1. Clone the repo
2. Build the image from the repo root

```bash
docker build -t brave-search-mcp:latest -f apps/brave-search-mcp/Dockerfile .
```

3. Run it directly if you want HTTP mode:

```bash
docker run --rm -p 3001:3001 -e BRAVE_API_KEY="YOUR_API_KEY_HERE" brave-search-mcp:latest --http
```

4. Add this to your `claude_desktop_config.json` for stdio mode:

```json
{
  "mcpServers": {
    "brave-search": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "-e",
        "BRAVE_API_KEY",
        "brave-search-mcp"
      ],
      "env": {
        "BRAVE_API_KEY": "YOUR API KEY HERE"
      }
    }
  }
}
```

#### NPX

Add this to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "brave-search": {
      "command": "npx",
      "args": [
        "-y",
        "brave-search-mcp"
      ],
      "env": {
        "BRAVE_API_KEY": "YOUR API KEY HERE"
      }
    }
  }
}
```

### Usage with LibreChat

LibreChat's legacy MCP client uses `initialize`. Add this configuration to `librechat.yaml` to run the compatible `2.1.0` server. Use the modern server only with a LibreChat build that supports revision `2026-07-28` and enables `server/discover`. See [LibreChat's protocol support issue](https://github.com/LibreChat-AI/LibreChat/issues/17666).

```yaml
mcpServers:
  brave-search:
    command: npx
    args:
      - -y
      - brave-search-mcp@2.1.0
    env:
      BRAVE_API_KEY: YOUR_API_KEY_HERE
```

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, monorepo structure, and release instructions.
For UI build workflow details, including the entrypoint orchestrator, see [UI Build Orchestrator](CONTRIBUTING.md#ui-build-orchestrator).

## Disclaimer

This library is not officially associated with Brave Software. It is a third-party implementation of the Brave Search API with a MCP Server.

## License

This project is licensed under the GNU General Public License v3.0 - see the [LICENSE](LICENSE) file for details.
