import { bindings, defineConfig } from 'cf/config';

export default defineConfig(({ mode }) => ({
  worker: {
    name: 'brave-search-mcp',
    entrypoint: './src/cloudflare.ts',
    compatibilityDate: '2026-11-30',
    assets: { htmlHandling: 'none', runWorkerFirst: true },
    env: {
      UI_ASSETS: bindings.assets(),
      BRAVE_API_KEY: bindings.secret(),
      BRAVE_MCP_REQUIRE_AUTH: bindings.text('true'),
      BRAVE_MCP_UI: process.env.BRAVE_MCP_UI === 'true' ? bindings.text('true') : undefined,
      ...(mode === 'oauth'
        ? {
            BRAVE_MCP_OAUTH_ISSUER: bindings.secret(),
            BRAVE_MCP_OAUTH_RESOURCE_URL: bindings.secret(),
            BRAVE_MCP_OAUTH_VERIFY_STRATEGY: bindings.secret(),
            BRAVE_MCP_OAUTH_CLIENT_ID: bindings.secret(),
            BRAVE_MCP_OAUTH_CLIENT_SECRET: bindings.secret(),
          }
        : { BRAVE_MCP_HTTP_API_KEY: bindings.secret() }),
    },
  },
}));
