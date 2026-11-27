# Contributing to Brave Search MCP Server

Thank you for your interest in contributing! This guide covers the development workflow, project structure, and release process.

## Prerequisites

- **Node.js 24** is recommended for development and used in CI. The published server declares Node.js 20.19.0 or newer.
- **pnpm 12.23.0**. Install with `npm install -g pnpm@12.23.0`.
- **Brave Search API Key** - [Get one here](https://api.search.brave.com/app/keys)

## Monorepo Structure

This repository is a monorepo managed with **pnpm workspaces** and **Turbo**.

```
brave-search-mcp/
├── apps/
│   └── brave-search-mcp/     # The MCP Server (published to npm)
├── packages/
│   └── brave-search/         # Shared Brave Search SDK (bundled into server)
├── turbo.json                # Turbo pipeline configuration
└── pnpm-workspace.yaml       # Workspace definitions
```

- **`apps/brave-search-mcp`** - The main MCP server application. This is the only package published to npm.
- **`packages/brave-search`** - A typed SDK/wrapper for the Brave Search API. It's bundled into the server build and not published separately.

## Getting Started

1. **Clone the repository**

   ```bash
   git clone https://github.com/mikechao/brave-search-mcp.git
   cd brave-search-mcp
   ```

2. **Install dependencies**

   ```bash
   pnpm install
   ```

   The workspace approves the `esbuild` and `@swc/core` install scripts in `pnpm-workspace.yaml`.

3. **Build all packages**

   ```bash
   pnpm build
   ```

4. **Run the server locally**

   ```bash
   BRAVE_API_KEY=your_key_here node apps/brave-search-mcp/dist/index.js
   ```

   With HTTP and UI mode enabled:

   ```bash
   BRAVE_API_KEY=your_key_here node apps/brave-search-mcp/dist/index.js --http --ui
   ```

## Development Commands

Run these from the **monorepo root**:

| Command      | Description                    |
| ------------ | ------------------------------ |
| `pnpm build` | Build all packages and apps    |
| `pnpm dev`   | Run development mode           |
| `pnpm lint`  | Lint all packages              |
| `pnpm check` | Typecheck and lint all         |
| `pnpm test`  | Run the default app test suite |
| `pnpm clean` | Clean dist folders             |

To run commands for a specific workspace:

```bash
pnpm -C apps/brave-search-mcp build
pnpm -C packages/brave-search build
```

### UI Build Orchestrator

UI entrypoint builds are managed by `scripts/build-ui.js` in the `apps/brave-search-mcp` workspace.

Build all discovered UI entrypoints:

```bash
pnpm -C apps/brave-search-mcp run build:ui
```

List discovered entrypoints without building:

```bash
pnpm -C apps/brave-search-mcp run build:ui -- --list
```

Entrypoints are auto-discovered from:

- `ui/src/lib/*/mcp-app.html`
- `ui/src/lib/*/chatgpt-app.html`

To add a new UI route, add one or both entrypoint HTML files under `ui/src/lib/<route>/`.
No `package.json` script updates are required.

## Testing

The canonical repo-level test command is:

```bash
pnpm test
```

That command delegates to the `apps/brave-search-mcp` workspace and runs the default unit + integration suite. The targeted commands below are still useful when you want to focus on one slice of the test surface.

### Quick Test Matrix

| Test Type         | Command                                                                     | Notes                                          |
| ----------------- | --------------------------------------------------------------------------- | ---------------------------------------------- |
| Default suite     | `pnpm test`                                                                 | Runs unit + integration from the repo root     |
| Unit tests        | `pnpm -C apps/brave-search-mcp run test:unit`                               | Fast, deterministic                            |
| Unit watch mode   | `pnpm -C apps/brave-search-mcp run test:unit:watch`                         | Re-runs on file changes                        |
| Integration tests | `pnpm -C apps/brave-search-mcp run test:integration`                        | Runs against built server + mocked test server |
| Eval smoke        | `OPENAI_API_KEY=your_key pnpm -C apps/brave-search-mcp run test:eval:smoke` | Minimal iterations for quick validation        |
| Full eval         | `OPENAI_API_KEY=your_key pnpm -C apps/brave-search-mcp run test:eval`       | LLM tool-routing evals                         |
| Eval watch mode   | `OPENAI_API_KEY=your_key pnpm -C apps/brave-search-mcp run test:eval:watch` | Useful while tuning prompts/eval thresholds    |

### Unit Tests

Use unit tests for tool behavior, server utilities, and deterministic logic.

```bash
pnpm -C apps/brave-search-mcp run test:unit
```

### Integration Tests

Integration tests verify MCP server wiring/tool registration and execution behavior.

```bash
pnpm -C apps/brave-search-mcp run test:integration
```

Notes:

- `test:integration` rebuilds the shared SDK, builds `dist/index.js`, and builds the local mocked test server automatically.
- Integration tests also include a live-server suite.
- Live API execution checks run only when `BRAVE_API_KEY` is set.

Example with live API key:

```bash
BRAVE_API_KEY=your_key pnpm -C apps/brave-search-mcp run test:integration
```

### Eval Tests (LLM Tool-Use Accuracy)

Eval tests check whether an LLM chooses the expected Brave MCP tools.

```bash
OPENAI_API_KEY=your_key pnpm -C apps/brave-search-mcp run test:eval
```

Current eval defaults are defined in `test/eval/brave-search.eval.test.ts` and support runtime overrides:

- `EVAL_MODEL` (default: `openai/gpt-5-mini`)
- `EVAL_CONCURRENCY` (default: `2`)
- `EVAL_ITERATIONS`
- `EVAL_MULTI_TURN_ITERATIONS`
- `EVAL_MIN_ACCURACY`
- `EVAL_TIMEOUT_MS`
- `EVAL_TEST_TIMEOUT_MS`

Example with overrides:

```bash
OPENAI_API_KEY=your_key \
EVAL_MODEL=openai/gpt-5.1 \
EVAL_CONCURRENCY=2 \
pnpm -C apps/brave-search-mcp run test:eval
```

Smoke eval (fast sanity check):

```bash
OPENAI_API_KEY=your_key pnpm -C apps/brave-search-mcp run test:eval:smoke
```

### Eval Troubleshooting

If evals are flaky or slow, try these adjustments:

- Use a stronger model for routing consistency:

  ```bash
  OPENAI_API_KEY=your_key EVAL_MODEL=openai/gpt-5.1 pnpm -C apps/brave-search-mcp run test:eval
  ```

- Increase concurrency to reduce wall-clock time:

  ```bash
  OPENAI_API_KEY=your_key EVAL_CONCURRENCY=2 pnpm -C apps/brave-search-mcp run test:eval
  ```

  If you see rate limits or unstable results, lower it back to `1`.

- Increase sample size when accuracy is borderline:

  ```bash
  OPENAI_API_KEY=your_key EVAL_ITERATIONS=8 EVAL_MULTI_TURN_ITERATIONS=8 pnpm -C apps/brave-search-mcp run test:eval
  ```

- Keep a smoke-first workflow:
  - Run `test:eval:smoke` first to verify configuration quickly.
  - Run full `test:eval` only after smoke passes.

- If evals fail with missing key errors, ensure `OPENAI_API_KEY` is set in the same shell session as the command.

### Recommended CI/PR Check

Before opening a PR, run:

```bash
pnpm check
pnpm test
```

## Code Style

This project uses ESLint with [`@antfu/eslint-config`](https://github.com/antfu/eslint-config). Run `pnpm lint` to check for issues.

## MCP Bundles (MCPB)

[MCP Bundles](https://github.com/modelcontextprotocol/mcpb/) allow one-click installation of local MCP Servers in Claude Desktop.

### Prerequisites

Install the MCPB CLI globally:

```bash
npm install -g @anthropic-ai/mcpb
```

### Creating a manifest.json

From the `apps/brave-search-mcp` directory:

```bash
mcpb init
```

This starts an interactive CLI to generate `manifest.json`.

### Creating the .mcpb file

1. **Install dependencies and build**

   ```bash
   pnpm install
   pnpm build
   ```

2. **Install production dependencies only** (creates a smaller bundle)

   ```bash
   pnpm install --prod
   ```

3. **Generate the bundle**

   ```bash
   mcpb pack
   ```

   This validates `manifest.json` and creates a `.mcpb` file (essentially a zip) containing the directory contents.

## Releasing the Package

Only `apps/brave-search-mcp` is published to npm. The `brave-search` SDK is bundled into the server build.

### Release Process

1. **Create a changeset**

   ```bash
   pnpm -C apps/brave-search-mcp exec changeset
   ```

   Select `brave-search-mcp` and choose the appropriate version bump (patch/minor/major).

2. **Apply versions and sync manifest version**

   ```bash
   pnpm -C apps/brave-search-mcp changeset:version
   ```

   If tool names or tool descriptions changed, update `apps/brave-search-mcp/manifest.json` intentionally and run `pnpm -C apps/brave-search-mcp run check` before publishing.

3. **Commit and push**

   ```bash
   git add .
   git commit -m "chore: version bump"
   git push
   ```

4. **Create a GitHub release/tag**

   This triggers the publish workflow in `.github/workflows/publish.yml`.

### Pre-release Verification

Before releasing, verify the built HTTP server works on the minimum supported Node version:

```bash
HOST=127.0.0.1 ALLOWED_HOSTS=localhost,127.0.0.1 BRAVE_API_KEY=your_key_here npx -y node@20.19.0 apps/brave-search-mcp/dist/index.js --http
```

### Changeset Guidelines

- Create a changeset for any user-facing behavior changes
- Changesets are stored in `.changeset/` directory
- Include a clear description of what changed

## Pull Requests

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/my-feature`)
3. Make your changes
4. Run `pnpm check` and `pnpm test` to ensure static checks and tests pass
5. Commit your changes
6. Push to your fork and open a Pull Request

## Questions?

Feel free to open an issue if you have questions or run into problems!
