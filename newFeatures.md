# Audit logging and justification

Operators can enable structured audit events for tool executions and optionally require callers to provide a business reason. Both features work in stdio and Streamable HTTP.

## What it does

- **Structured audit events:** When enabled, the server writes one JSON line to `stderr` for each tool execution that reaches a handler, including local-to-web fallback executions. Each event records the tool name, outcome, and whether `query`, `url`, or `justification` were present. The MCP SDK validates inputs before it invokes the handler.
- **Audit redaction:** By default, JSON audit events include SHA-256 hashes and field lengths for `query`, `url`, and `justification`, and report tool failures with an error code.
- **Optional justification enforcement:** When enabled, every tool call must include a non-empty `justification` string. Requests that omit it, or provide only whitespace, are denied before the Brave API is called.
- **Shared tool support:** Every tool now accepts an optional `justification` field. If `brave_local_search` falls back to `brave_web_search`, the same justification is preserved on the fallback call.

## How to turn on audit logging

Set `BRAVE_MCP_AUDIT_LOG=true` before starting the server:

```sh
BRAVE_API_KEY=your_key \
BRAVE_MCP_AUDIT_LOG=true \
npx brave-search-mcp
```

Audit events are written to `stderr`, not `stdout`, so stdio MCP traffic stays intact.

Diagnostic messages also use `stderr`. They are outside audit redaction and can include provider errors that echo request inputs.

## How to log raw inputs

Add `BRAVE_MCP_AUDIT_LOG_RAW=true`:

```sh
BRAVE_API_KEY=your_key \
BRAVE_MCP_AUDIT_LOG=true \
BRAVE_MCP_AUDIT_LOG_RAW=true \
npx brave-search-mcp
```

This includes raw query text, URLs, justifications, and tool error messages in JSON audit events.

## How to require justification

Add `BRAVE_MCP_REQUIRE_JUSTIFICATION=true`:

```sh
BRAVE_API_KEY=your_key \
BRAVE_MCP_AUDIT_LOG=true \
BRAVE_MCP_REQUIRE_JUSTIFICATION=true \
npx brave-search-mcp
```

When enforcement is enabled, every tool accepts the same additional request field:

```json
{
  "query": "test query",
  "justification": "User requested a web search"
}
```

Justification enforcement is independent of audit logging. Denied requests return a structured error to the caller but no audit events are written to `stderr` unless `BRAVE_MCP_AUDIT_LOG=true` is also set.

In stdio mode, the server checks the request limit before it checks justification. Audit logging records those denials when enabled.

## Representative success event

```json
{
  "schemaVersion": "1",
  "timestamp": "2026-05-26T18:11:23.124Z",
  "requestId": "72b168ef-9d63-4490-853e-c6fb9a570bf6",
  "transport": "stdio",
  "authSource": "stdio-process",
  "toolName": "brave_web_search",
  "outcome": "success",
  "isFallback": false,
  "durationMs": 0,
  "hasQuery": true,
  "queryHash": "050579eeae87a0436e1ff56d7a8388c2ee9b71b5f9170eb7aaaec1bcb405ca12",
  "queryLength": 10,
  "hasUrl": false,
  "justificationProvided": true,
  "justificationHash": "846c3fca0a9e2ed04fd7d44490acac0f169019789fe041d22d1199a79679c2a4",
  "justificationLength": 27,
  "wasRedacted": false
}
```

## Representative denial event

```json
{
  "schemaVersion": "1",
  "timestamp": "2026-05-26T18:11:23.121Z",
  "requestId": "27a9a4d8-67f5-4115-8a6e-bab02cdd34a6",
  "transport": "stdio",
  "authSource": "stdio-process",
  "toolName": "brave_web_search",
  "outcome": "denied",
  "isFallback": false,
  "durationMs": 0,
  "hasQuery": true,
  "queryHash": "050579eeae87a0436e1ff56d7a8388c2ee9b71b5f9170eb7aaaec1bcb405ca12",
  "queryLength": 10,
  "hasUrl": false,
  "justificationProvided": false,
  "wasRedacted": false,
  "denyCode": "JUSTIFICATION_REQUIRED",
  "denyReason": "A non-empty justification is required"
}
```

## Environment variables summary

| Variable | Required | Default | Description |
|---|---|---|---|
| `BRAVE_MCP_AUDIT_LOG` | No | `false` | Set to `true` to emit JSON audit events for calls that reach a tool handler. |
| `BRAVE_MCP_AUDIT_LOG_RAW` | No | `false` | Set to `true` with audit logging enabled to include raw inputs and tool error messages in audit events. |
| `BRAVE_MCP_REQUIRE_JUSTIFICATION` | No | `false` | Set to `true` to deny calls whose `justification` is missing or blank. Set `BRAVE_MCP_AUDIT_LOG=true` to record these denials. |
