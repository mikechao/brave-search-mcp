# Authentication behavior for Brave Search MCP 3.0.0

This draft defines the 3.0.0 release contract. HTTP supports a static bearer key or OAuth with a JSON Web Key Set (JWKS), token introspection, or both. Standalone HTTP and Vercel allow anonymous access when authentication is unconfigured and optional. Standard input/output (stdio) runs outside HTTP authentication.

In 3.0.0, JSON Web Tokens (JWTs) are available as OAuth access tokens. HTTP rejects configuration for the removed standalone JWT mode. [Vercel handler](../apps/brave-search-mcp/src/vercel.ts) · [HTTP handler](../apps/brave-search-mcp/src/http-handler.ts)

## Choose an authentication mode

Standalone HTTP initializes authentication before opening the listener. Vercel initializes it on the first request that needs the application. Both require `BRAVE_API_KEY` for Brave Search. On both, `BRAVE_MCP_REQUIRE_AUTH=true` requires a configured MCP authentication mode. Any configured mode applies even when the flag is unset or `false`.

| Configuration | Standalone HTTP | Vercel |
| --- | --- | --- |
| No mode configured and `BRAVE_MCP_REQUIRE_AUTH` unset or `false` | Starts. `/mcp` runs anonymously. | Initializes. `/mcp` runs anonymously. |
| No mode configured and `BRAVE_MCP_REQUIRE_AUTH=true` | Startup fails. | Initialization fails with a sanitized `500`. |
| `BRAVE_MCP_REQUIRE_AUTH` has a value other than `true` or `false` after trimming and case-insensitive comparison | Startup fails. | Initialization fails with a sanitized `500`. |
| Static key only, via `BRAVE_MCP_HTTP_API_KEY` | Starts with a valid key. An empty key, whitespace, commas, or characters invalid in HTTP headers cause startup to fail. | Same checks at initialization. Invalid configuration yields a sanitized `500`. |
| OAuth configured | Selects OAuth. An unset or blank `BRAVE_MCP_OAUTH_VERIFY_STRATEGY` defaults to `jwks`. Supported alternatives are `introspect` and `jwt-introspect`. Invalid configuration or provider discovery failure stops startup. | Same selection and validation at initialization. Failure yields a sanitized `500`. |
| OAuth and a static key configured | Selects OAuth and warns that it ignores the static key. An OAuth startup or request failure uses the OAuth outcome, with no fallback. | Same precedence and request behavior. |
| Any removed standalone JWT setting is present | Startup fails and names the obsolete setting. | Initialization fails with a sanitized `500`. Server diagnostics name the obsolete setting. |

The removed settings are `BRAVE_MCP_JWKS_URI`, `BRAVE_MCP_AUTH_AUDIENCE`, and `BRAVE_MCP_AUTH_CLOCK_SKEW_SECONDS`. Reject them on HTTP even when blank or when OAuth or a static key is configured. On stdio, ignore HTTP-only authentication settings and warn when present.

Treat a blank `BRAVE_MCP_OAUTH_AUDIENCE` or `BRAVE_MCP_OAUTH_VERIFY_STRATEGY` as unset. An empty `BRAVE_MCP_OAUTH_CLIENT_ID` or `BRAVE_MCP_OAUTH_CLIENT_SECRET` also counts as unset. Preserve nonempty client credentials as configured. Reject a blank issuer, resource URL, or required-scope list when its variable is present. Any remaining OAuth configuration requires `BRAVE_MCP_OAUTH_ISSUER`.

## Serve requests and advertise OAuth

The selected mode applies to every `/mcp` request that reaches the MCP handler. Failed authentication prevents tool execution. A nonempty `ALLOWED_HOSTS` list applies to all routes, including both metadata paths. With no list, standalone loopback listeners allow only loopback hosts. Vercel and non-loopback standalone listeners skip Host validation when the list is unset or empty.

| Condition | Expected result |
| --- | --- |
| Host fails host validation, or `/mcp` has a disallowed `Origin` | `403` before request authentication. An absent `Origin` passes the origin check. Standalone loopback listeners allow loopback origins by default. Vercel and non-loopback standalone listeners require an explicit `ALLOWED_ORIGINS` list for browser origins. |
| Allowed `OPTIONS /mcp` | `204` without credentials. Vercel handles this and Host or Origin rejection before auth initialization. |
| Vercel auth initialization fails | Requests that reach initialization receive a sanitized `500`. Responses to allowed origins retain cross-origin resource sharing (CORS) headers. The next request that needs the application can retry initialization. |
| Static key selected | A bearer token that matches the configured key exactly proceeds to MCP. The `Bearer` scheme is case-insensitive and accepts one or more spaces before the token. A missing, malformed, or mismatched credential returns `401 invalid_token` with a Bearer challenge. |
| OAuth startup configuration | Require the public HTTPS `/mcp` URL in `BRAVE_MCP_OAUTH_RESOURCE_URL` or `BRAVE_MCP_OAUTH_AUDIENCE`. The resource URL cannot contain credentials, a query, or a fragment. A URL audience must match the resource URL. An opaque audience requires a separate resource URL and must identify this MCP server. A configured client secret requires a client ID. |
| OAuth provider discovery | Try OAuth authorization server metadata first, then OpenID Connect discovery. Stop at the first JSON object with an exact `issuer` match. A missing or invalid endpoint for the selected strategy in that document fails initialization. Discovery and the initial key fetch share a five-second deadline. |
| OAuth protected-resource metadata | After initialization, both `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-protected-resource` return the same document on `GET` without a token. It identifies the public resource, configured issuer, and any required scopes. Without OAuth, both `GET` routes return `404`. |
| Missing, malformed, or rejected OAuth bearer token | `401 invalid_token`. The `WWW-Authenticate` challenge advertises the canonical metadata URL and any configured required scopes. Check bearer syntax before contacting the provider. |
| Valid OAuth token lacks any configured required scope | `403 insufficient_scope` with the metadata URL and required scopes. With no configured scopes, a valid token proceeds regardless of its scopes. |
| Blank or malformed scope, or `offline_access` in `BRAVE_MCP_OAUTH_REQUIRED_SCOPES` | Startup or initialization fails. This comma-separated list controls the scopes in resource metadata and challenges. ChatGPT requests any refresh permissions directly from the provider. |
| Provider fails during request verification | Sanitized `500 server_error` without a bearer challenge. Keep provider response bodies, tokens, and secrets out of client responses and logs. |

OAuth discovery and provider endpoints require direct HTTPS and reject redirects. HTTP is allowed for loopback issuer discovery and for loopback JWKS when the issuer also uses loopback HTTP. For issuers with a path, OpenID Connect discovery tries the well-known prefix before the well-known suffix.

Allowed browser origins can read `WWW-Authenticate`. OAuth uses the canonical resource URL in discovery regardless of whether the verifier compares URL or opaque audiences. When the configured URL audience and its canonical spelling differ only in URL normalization, either spelling can match the token claim.

Standalone HTTP and Vercel emit an `mcp_auth_failure` runtime log with the auth source, HTTP status, and a fixed reason code. The initial challenge for a missing `Authorization` header is logged at info level. Rejected credentials, insufficient scopes, and verification errors are logged at warning level. These events contain only the fixed fields and are available independently of tool audit logging.

## Verify OAuth access tokens with JWKS

At initialization, discover and load the provider’s `jwks_uri`. Apply the same validation to the initial key set and every refresh. Cache only public signing keys that pass validation and that the runtime can import. The server supplies the permitted signing algorithms, and `jose` matches keys, imports public keys, and verifies the signature and JWT claims.

Check every explicit `alg` for nonempty, visible ASCII before deciding whether it is supported. Skip entries marked for uses other than signing, entries with a `key_ops` list that lacks `verify`, and unsupported algorithms or curves such as Ed448. For candidate signing keys, check that the required public fields use canonical, unpadded base64url, enforce fixed lengths where the key format requires them, and reject private members. Then let `jose` import the key. Skip a candidate when the runtime reports `NotSupportedError`. Other import errors reject the whole set.

| Provider key set | At initialization | During refresh |
| --- | --- | --- |
| At least one usable public signing key and no validation error below | Starts. A key can omit `alg` when its type and any required curve identify a supported verification algorithm. | Replace the cache with the usable keys. |
| Empty set or no usable public signing keys | Startup fails. | Sanitized `500`. |
| Malformed JSON or key-set structure, malformed `alg`, or malformed or private key material in a candidate signing key, even alongside a usable key | Startup fails. | Sanitized `500`. |
| Any candidate RSA signing key under 2,048 bits, even alongside a usable key | Startup fails. | Sanitized `500`. |
| Endpoint timeout, network failure, redirect, or status other than `200` | Startup fails. | Sanitized `500`. Each refresh has a five-second deadline. |

| Request or provider change | Expected result |
| --- | --- |
| Signed JWT has `typ` of `at+jwt` or `application/at+jwt` (case-insensitive), exact issuer, matching audience, nonempty `sub`, finite `exp`, and valid time claims | Proceed to scope checks. Apply a 30-second clock tolerance. A token expires at the first whole second at or after `exp` plus tolerance. |
| Opaque token, wrong type, invalid signature or claims, non-signing or unsupported algorithm, or any `cnf` claim | `401 invalid_token`. The same status applies if the accepted key set has no matching key or has several matching keys. |
| Provider rotates to a new `kid` | With a fresh cache, an unmatched key can trigger refresh at least 30 seconds after the last successful load. Until then, return `401` for the unmatched key. Verify against a successfully refreshed set. Return `401` if it still lacks a matching key. |
| Provider removes a key or reuses a `kid` | A successful refresh applies the new set. A signature failure alone never triggers refresh. Use a new `kid` for a new key. |
| Refresh fails while the cache is fresh | Return a sanitized `500` and preserve the cache and its timestamp. Requests with known keys can still verify. The next request that needs a refresh can retry immediately. |
| Cache reaches 10 minutes old | The next key lookup must refresh. If refresh fails, return a sanitized `500` even for a previously known key. Retry on the next lookup. |
| Provider changes `jwks_uri` | Reload the application to discover the new endpoint. |
| Provider revokes an individual token | Local verification continues to accept the token while its key and claims remain valid. |

## Verify OAuth access tokens by introspection

At initialization, require a direct HTTPS introspection endpoint from provider metadata and a configured client ID and secret. Use `client_secret_basic` if the provider advertises it or omits the method list. Otherwise, use `client_secret_post` when advertised. A malformed list or a list containing neither method fails initialization. Introspection starts during request verification and can handle opaque tokens or JWTs.

Use an endpoint and credentials that report only access tokens as active. The server relies on the provider for that distinction. Start with a working access token. Test an unexpired ID token from the same provider and client and a refresh token from the same client and grant that is still usable at the time of the test. Follow the [release verification procedure](#verify-the-release-candidate). [OAuth token introspection](https://www.rfc-editor.org/rfc/rfc7662.html#section-2.2)

Check the provider response in the order below. The first failure determines the response.

| Condition | Expected result |
| --- | --- |
| Endpoint times out, fails at the network level, redirects, or returns a non-success status | Sanitized `500 server_error`. The five-second deadline includes reading the response body. |
| Invalid JSON, non-object response, or missing or non-boolean `active` | Sanitized `500 server_error`. |
| `active: false`, including when the provider receives one of its refresh tokens | `401 invalid_token`. Other fields in an inactive response have no effect. |
| `active: true` with any `cnf` claim | `401 invalid_token`, including when `token_type` is absent or another claim is malformed. |
| `exp` or `nbf` is present and is nonnumeric or nonfinite | Sanitized `500 server_error`. |
| `token_type` is present | Continue for `Bearer` case-insensitively. Return `401` for a well-formed non-Bearer type and a sanitized `500` for a malformed type. |
| Missing or mismatched `aud`, mismatched `iss` when present, or empty or non-string `sub` when present | `401 invalid_token`. Accept an audience string or a list containing a matching string. |
| Finite `exp` or `nbf` | Apply a 30-second clock tolerance. Accept the last whole second at or before `exp` plus tolerance. Return `401` after that second or if the token is still too early. |

An active response with a matching audience can omit `iss`, `exp`, `nbf`, `token_type`, `sub`, `client_id`, and `scope`. After token validation, use `sub` as the caller identity if present, then a nonempty string `client_id`, then `oauth-introspection`.

For scope checks, accept a whitespace-separated string or an array of strings. Ignore non-string array entries. A missing scope claim or a value of another type grants no scopes. A valid token receives `403` if the server requires a scope the token lacks.

Every request that reaches introspection checks the provider again, even when the previous response included `exp`. The next result determines access after revocation, a scope change, or outage recovery. Reload the application to discover a changed endpoint or auth method, or to apply new client credentials.

### Verify signed JWTs and check their activity

`jwt-introspect` requires the JWKS and introspection endpoints at startup. Verify the JWT signature, issuer, audience, subject, and time claims before contacting introspection. The JWT can omit `typ` or provide a string such as `JWT` because the configured introspection endpoint must report only access tokens as active. The signed JWT supplies the audience and caller identity. Apply both expiry limits when the introspection response includes `exp`. When the response includes `scope`, grant only scopes present in both sources. Invalid JWTs and inactive tokens return `401 invalid_token`.

## Verify the release candidate

Verify that standalone HTTP and Vercel allow anonymous MCP requests when only blank optional OAuth settings are present and `BRAVE_MCP_REQUIRE_AUTH` is unset or `false`. Verify that a partial OAuth configuration and every removed standalone JWT setting fail HTTP initialization even alongside a static key. Verify that stdio starts and warns when it inherits those settings.

Run the same key fixtures at OAuth JWKS startup and during refresh. At the exact ten-minute cache boundary, a failed refresh returns a sanitized `500` for a known key and the next request can retry. For a failed refresh while the cache is fresh, verify that known keys still work and that a new key works on the first retry after the provider recovers.

Review the contract and implementation with an independent reviewer. Release requires zero open auth P1 or P2 findings and passing checks on one fixed candidate. The publish workflow requires stdio, static bearer, OAuth JWKS, and both OAuth introspection strategies on the versioned npm tarball, unpacked MCP bundle, and Docker image. The default integration suite runs the HTTP smoke checks against the built CLI using a test-only loopback TLS fixture. The checks verify that ordinary introspection rejects the refresh token and that JWT introspection accepts a signed token whose introspection response omits the audience, then rejects the same token once the provider reports it inactive. Publication and MCP bundle upload also require recorded Vercel and ChatGPT results for the tagged commit.

Deploy the same commit to Vercel and verify public discovery, the auth challenge, and an authenticated request. On ChatGPT.com, add a hosted HTTPS `/mcp` endpoint for that commit. Sign in with one real provider and run `brave_web_search`. Confirm that the successful tool request uses `MCP-Protocol-Version: 2026-07-28`. [Vercel verification guide](vercel.md) · [OpenAI OAuth guide](https://developers.openai.com/plugins/build/auth)

If the hosted deployment uses either introspection strategy, obtain an access token and refresh token from the same client and grant, plus an unexpired ID token from the same provider and client. Use the access token for a successful MCP request. Test the ID token and the refresh token with the deployment’s introspection credentials and send each to `/mcp`. Confirm that the provider returns `active: false` and that `/mcp` returns `401 invalid_token` for each. Record the ID token’s `exp` and the times of both rejection checks as redacted evidence that the token was still unexpired. Test the refresh token before using or rotating it. Confirm that it was still usable, for example by exchanging it successfully immediately afterward. Record redacted evidence for each result.

If the connection needs to stay signed in, enable refresh grants for the ChatGPT client at the provider. Enable provider-side `offline_access` if the provider requires it. Wait until the original access token receives `401` on `/mcp`, accounting for JWKS clock tolerance or the provider’s introspection result. Confirm a successful `refresh_token` grant in the provider’s audit log and a subsequent successful ChatGPT tool call on revision `2026-07-28` without signing in again. Record timestamps and redacted audit event references. [MCP SDK authorization guide](https://ts.sdk.modelcontextprotocol.io/v2/serving/authorization#verify-tokens-your-way)

### Record hosted verification

Attach `auth-verification.json` to the draft GitHub release before publishing it. Record the full commit SHA, public endpoints, verification results, and non-secret evidence. The publish workflow checks that the SHA matches the tagged commit. Use the actual results in place of the example values below.

```json
{
  "commit_sha": "full_candidate_commit_sha",
  "vercel": {
    "endpoint": "https://preview.example.com/mcp",
    "result": "pass",
    "evidence": "Deployment commit and auth check references"
  },
  "chatgpt": {
    "endpoint": "https://preview.example.com/mcp",
    "provider": "Provider name",
    "strategy": "jwks",
    "protocol_version": "2026-07-28",
    "tool": "brave_web_search",
    "result": "pass",
    "evidence": "Sign-in and successful tool call references",
    "renewal": { "required": false }
  }
}
```

For either introspection strategy, set `strategy` to `"introspect"` or `"jwt-introspect"` and include this object under `chatgpt.introspection` with the actual results.

```json
{
  "same_client_and_grant": true,
  "refresh_token_valid": true,
  "access_token_status": 200,
  "provider_active": false,
  "refresh_token_status": 401,
  "refresh_token_error": "invalid_token",
  "id_token_same_provider_and_client": true,
  "id_token_unexpired": true,
  "id_token_provider_active": false,
  "id_token_status": 401,
  "id_token_error": "invalid_token",
  "evidence": "Redacted references for the provider, client, grant, ID-token expiry and rejection times, refresh-token validity, introspection responses, and MCP requests"
}
```

For persistent sign-in, record `renewal.required` as `true` and include `refresh_grant: "confirmed"`, `old_access_token_status: 401`, `tool_result: "pass"`, and an `evidence` string referencing the provider event and subsequent tool call. Keep tokens, authorization headers, client secrets, and personal account data out of the release asset.
