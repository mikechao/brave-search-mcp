<!--
meta.contentType: Troubleshooting
Content plan for maintainers: explain the production rollback, compare client tests, and identify what to verify before restoring OAuth.
-->

# OAuth connection failures with Scalekit

Claude completed two Scalekit sign-ins for the Brave Search Model Context Protocol (MCP) server. The server rejected the subsequent requests because Scalekit’s token introspection endpoint returned `active: false`. ChatGPT connected with dynamic registration, and a separate test using its published client identity failed. On December 1, 2026, the production Vercel deployment switched back to a static bearer key, which worked in the client.

## Connection tests

The tests used the same production MCP endpoint. Dynamic Client Registration (DCR) lets Scalekit assign a client ID. A Client ID Metadata Document (CIMD) lets the application use its published metadata URL as its client ID. [Scalekit client registration](https://docs.scalekit.com/authenticate/mcp/managing-mcp-clients/)

| Test (Pacific time) | Scalekit Auth Logs | Result at `/mcp` |
| --- | --- | --- |
| Claude using CIMD, Nov 30 at 4:19:20 and 4:20:17 p.m. | Two successful authorization code exchanges. Scalekit issued access, ID, and refresh tokens. | Requests returned `401` within seconds. Vercel logged `introspection_inactive`. |
| ChatGPT using DCR, Nov 30 at 4:26:13 p.m. | A successful authorization code exchange. Scalekit issued the same token types for the same resource, audiences, and scopes. | Requests returned `200`. |
| ChatGPT configured for CIMD, Dec 1 at 10:37:54 and 10:37:56 a.m. | No matching Auth Logs entry. The source of the tokens remains unknown. | Two requests returned `401` with `introspection_inactive`. ChatGPT displayed “We couldn’t confirm the connection.” |

Claude Desktop and Claude on the web displayed “Authorization with brave failed.” The failure persisted with the widget setting `BRAVE_MCP_UI` unset. A Claude DCR attempt also failed, and the investigation has no confirmed DCR code exchange for that attempt.

## Where the server rejected the requests

With `BRAVE_MCP_OAUTH_VERIFY_STRATEGY=jwt-introspect`, the server first checks the JSON Web Token (JWT) signature, issuer, audience, subject, and validity period. It then sends the original token to Scalekit’s `/oauth/introspect` endpoint using the same credentials for every MCP client. The `introspection_inactive` log means the token passed the local checks and Scalekit returned `active: false`. The server returns `401` before processing the MCP request. [OAuth verifier](../apps/brave-search-mcp/src/auth/oauth-resource-server.ts) · [Authentication log fields](auth-behavior-matrix.md)

An inactive response can mean the token was inactive or unrecognized, or that the introspection client lacked permission to inspect it. Scalekit’s code exchange records show which tokens it issued. The server logs leave open which token each failing client presented. [OAuth token introspection response (RFC 7662)](https://datatracker.ietf.org/doc/html/rfc7662#section-2.2)

## Checks before restoring OAuth

Use the confirmed Claude CIMD and ChatGPT DCR exchanges as the comparison for Scalekit support. Ask Scalekit to identify the token type presented on the failed requests and explain the `active: false` responses. Confirm which introspection client the deployment uses and whether it has permission to inspect access tokens issued to both client registrations. [Scalekit troubleshooting and support](https://docs.scalekit.com/authenticate/mcp/troubleshooting/#view-authentication-logs-to-debug-a-failed-connection)

Repeat the ChatGPT CIMD and Claude DCR tests on an OAuth test deployment. For each attempt, match a fresh code exchange in Scalekit to the first authenticated `/mcp` request in Vercel. Verify that a valid access token works and that the server rejects ID and refresh tokens before restoring OAuth in production. [Release verification procedure](auth-behavior-matrix.md#verify-the-release-candidate)
