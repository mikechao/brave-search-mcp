# Usage with ChatGPT

The Brave Search MCP Server can be used with the Web UI of ChatGPT by using the custom MCP server feature.

The guide will walk you through the steps to connect this MCP Server with the ChatGPT Web UI using a local checkout of the server.

## Clone and setup the repo

### Step 1 Clone the Repo

```bash
git clone git@github.com:brave/brave-search-mcp.git
cd brave-search-mcp
```

### Step 2 Install the dependencies

```bash
pnpm -C apps/brave-search-mcp install
```

### Step 3 Build the server

```bash
pnpm -C apps/brave-search-mcp build
```

## Connect the MCP Server to ChatGPT

### Step 1 Launch the server in http mode with the UI enabled

```bash
BRAVE_API_KEY="your-key-here" node ~/brave-search-mcp/apps/brave-search-mcp/dist/index.js --http --ui 
```

### Step 2 Create a local tunnel to expose MCP Server to ChatGPT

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

### Step 3 Add the MCP Server to ChatGPT (as of December 1st, 2026)

Open [ChatGPT Plugins](https://chatgpt.com/plugins)

Click Add

Click 'Add custom MCP Server'

Fill out the form with:

Connection: https://<your-ngrok-id>.ngrok-free.dev/mcp

Select No authentication

Check the I understand and want to contine checkbox.

Click create as plugin