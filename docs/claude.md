# Usage with Claude Products

## Prerequites

- A [Brave Search API key](https://brave.com/api/)
- [Claude Desktop](https://claude.com/downloads)

## Claude Desktop

1. Download `brave-search-mcp.mcpb` from [Releases](https://github.com/mikechao/brave-search-mcp/releases).
2. In Claude Desktop, go to **Settings → Desktop app** and click **Manage** next to **Extensions**. In the older layout, go to **Settings → Extensions**.
3. Open **Advanced settings**, click **Install Extension…**, and select the `.mcpb` file.
4. Enter your Brave Search API key. Turn on **Enable search widgets** if you want interactive results. The toggle is off by default.

### Use selected results in chat

Select results with **Add to context**, then click **Send to chat** at the bottom right of the widget. If Claude Desktop accepts the message, review and send it from the composer. If the selection does not appear, paste the result link into chat or turn off **Enable search widgets** and rerun the search. [Claude Desktop composer behavior](https://github.com/anthropics/claude-ai-mcp/issues/33#issuecomment-3819152422)

## Claude Code

Both Claude Code MCP runtimes can connect over stdio or Streamable HTTP. The v1 runtime uses `initialize`, and the v2 runtime can also discover revision `2026-07-28`. To explicitly select the v2 runtime and enable discovery, start Claude Code with `MCP_SDK_GENERATION=v2` and `MCP_PROTOCOL_NEGOTIATION=auto`. [Claude Code MCP runtimes](https://code.claude.com/docs/en/mcp#mcp-client-runtimes)

*Windows:**

```bash
claude mcp add-json brave-search '{"command":"cmd","args":["/c","npx","-y","brave-search-mcp"],"env":{"BRAVE_API_KEY":"YOUR_API_KEY_HERE"}}'
```

**Linux/macOS:**

```bash
claude mcp add-json brave-search '{"command":"npx","args":["-y","brave-search-mcp"],"env":{"BRAVE_API_KEY":"YOUR_API_KEY_HERE"}}'
```

Replace `YOUR_API_KEY_HERE` with your actual Brave Search API key.
