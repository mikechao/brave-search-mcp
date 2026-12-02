# Usage with Claude Products

## Prerequites

- A [Brave Search API key](https://brave.com/api/)
- [Claude Desktop](https://claude.com/downloads)

## Claude Desktop

1. Download `brave-search-mcp.mcpb` from [Releases](https://github.com/mikechao/brave-search-mcp/releases).
2. In Claude Desktop, go to **Settings → Desktop app** and click **Manage** next to **Extensions**. In the older layout, go to **Settings → Extensions**.
3. Open **Advanced settings**, click **Install Extension…**, and select the `.mcpb` file.
4. Enter your Brave Search API key. Turn on **Enable search widgets** if you want interactive results. The toggle is off by default.

## Claude Code

Claude Code can connect over stdio or HTTP when its v2 MCP runtime negotiates revision `2026-07-28`. On a Claude Code version that supports both runtimes, set `MCP_SDK_GENERATION=v2` and `MCP_PROTOCOL_NEGOTIATION=auto` in the environment that starts Claude Code to select the v2 runtime and enable discovery. See the [Claude Code MCP runtime documentation](https://code.claude.com/docs/en/mcp#mcp-client-runtimes).

*Windows:**

```bash
claude mcp add-json brave-search '{"command":"cmd","args":["/c","npx","-y","brave-search-mcp"],"env":{"BRAVE_API_KEY":"YOUR_API_KEY_HERE"}}'
```

**Linux/macOS:**

```bash
claude mcp add-json brave-search '{"command":"npx","args":["-y","brave-search-mcp"],"env":{"BRAVE_API_KEY":"YOUR_API_KEY_HERE"}}'
```

Replace `YOUR_API_KEY_HERE` with your actual Brave Search API key.