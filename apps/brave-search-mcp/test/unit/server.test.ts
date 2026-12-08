import type { CallToolResult } from '@modelcontextprotocol/client';
import type { BraveSearch } from 'brave-search';
import type { ToolInterceptor } from '../../src/tools/tool-helpers.js';
import type { MockBraveSearch } from '../mocks/index.js';
import process from 'node:process';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import packageJson from '../../package.json' with { type: 'json' };
import { createRequestContext, runWithRequestContext } from '../../src/auth/identity-context.js';
import { createDefaultFeatureConfig, resolveRuntimeConfig } from '../../src/config-loader.js';
import { BraveMcpServer } from '../../src/server.js';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import { createMockBraveSearch } from '../mocks/index.js';
import { getFirstTextContent, getStructuredContent } from './tool-result-helpers.js';

const ALL_UI_RESOURCE_URIS = [
  'ui://brave-image-search/mcp-app-v3.html',
  'ui://brave-image-search/chatgpt-widget.html',
  'ui://brave-news-search/mcp-app-v3.html',
  'ui://brave-news-search/chatgpt-widget.html',
  'ui://brave-video-search/mcp-app-v3.html',
  'ui://brave-video-search/chatgpt-widget.html',
  'ui://brave-web-search/mcp-app-v3.html',
  'ui://brave-web-search/chatgpt-widget.html',
  'ui://brave-local-search/mcp-app-v3.html',
  'ui://brave-local-search/chatgpt-widget.html',
];
const UI_RESOURCES = {
  image: { mcpApp: ALL_UI_RESOURCE_URIS[0], chatgpt: ALL_UI_RESOURCE_URIS[1] },
  news: { mcpApp: ALL_UI_RESOURCE_URIS[2], chatgpt: ALL_UI_RESOURCE_URIS[3] },
  video: { mcpApp: ALL_UI_RESOURCE_URIS[4], chatgpt: ALL_UI_RESOURCE_URIS[5] },
  web: { mcpApp: ALL_UI_RESOURCE_URIS[6], chatgpt: ALL_UI_RESOURCE_URIS[7] },
  local: { mcpApp: ALL_UI_RESOURCE_URIS[8], chatgpt: ALL_UI_RESOURCE_URIS[9] },
};

const { version: SERVER_VERSION } = packageJson;
const allToolNames = Object.values(TOOL_NAMES);

function resolveFeatureConfigFromCurrentEnv() {
  return resolveRuntimeConfig(process.env);
}

const UI_TOOL_METADATA_EXPECTATIONS = {
  [TOOL_NAMES.image]: {
    invoking: 'Searching for images…',
    invoked: 'Images found.',
    widgetAccessible: false,
  },
  [TOOL_NAMES.news]: {
    invoking: 'Searching for news…',
    invoked: 'News articles found.',
    widgetAccessible: true,
  },
  [TOOL_NAMES.video]: {
    invoking: 'Searching for videos…',
    invoked: 'Videos found.',
    widgetAccessible: true,
  },
  [TOOL_NAMES.web]: {
    invoking: 'Searching the web…',
    invoked: 'Search complete.',
    widgetAccessible: true,
  },
  [TOOL_NAMES.local]: {
    invoking: 'Searching local businesses…',
    invoked: 'Places found.',
    widgetAccessible: true,
  },
} as const;

describe('braveMcpServer', () => {
  let mockBraveSearch: MockBraveSearch;
  let server: () => BraveMcpServer;
  const originalAuditLog = process.env.BRAVE_MCP_AUDIT_LOG;
  const originalAuditLogRaw = process.env.BRAVE_MCP_AUDIT_LOG_RAW;
  const originalRequireJustification = process.env.BRAVE_MCP_REQUIRE_JUSTIFICATION;
  const CHATGPT_MIME_TYPE = 'text/html+skybridge';
  const OPEN_FREE_MAP_ORIGIN = 'https://tiles.openfreemap.org';
  const UI_RESOURCE_EXPECTATIONS: ReadonlyArray<{
    uri: string;
    mimeType: string;
    meta?: Record<string, unknown>;
  }> = [
    { uri: UI_RESOURCES.image.mcpApp, mimeType: RESOURCE_MIME_TYPE },
    { uri: UI_RESOURCES.image.chatgpt, mimeType: CHATGPT_MIME_TYPE },
    { uri: UI_RESOURCES.news.mcpApp, mimeType: RESOURCE_MIME_TYPE },
    { uri: UI_RESOURCES.news.chatgpt, mimeType: CHATGPT_MIME_TYPE },
    { uri: UI_RESOURCES.video.mcpApp, mimeType: RESOURCE_MIME_TYPE },
    { uri: UI_RESOURCES.video.chatgpt, mimeType: CHATGPT_MIME_TYPE },
    { uri: UI_RESOURCES.web.mcpApp, mimeType: RESOURCE_MIME_TYPE },
    { uri: UI_RESOURCES.web.chatgpt, mimeType: CHATGPT_MIME_TYPE },
    {
      uri: UI_RESOURCES.local.mcpApp,
      mimeType: RESOURCE_MIME_TYPE,
      meta: {
        ui: {
          csp: {
            connectDomains: expect.arrayContaining([OPEN_FREE_MAP_ORIGIN]),
            resourceDomains: expect.arrayContaining([OPEN_FREE_MAP_ORIGIN]),
          },
        },
      },
    },
    {
      uri: UI_RESOURCES.local.chatgpt,
      mimeType: CHATGPT_MIME_TYPE,
      meta: {
        'openai/widgetCSP': {
          connect_domains: expect.arrayContaining([OPEN_FREE_MAP_ORIGIN]),
          resource_domains: expect.arrayContaining([OPEN_FREE_MAP_ORIGIN]),
        },
      },
    },
  ];

  beforeEach(() => {
    delete process.env.BRAVE_MCP_AUDIT_LOG;
    delete process.env.BRAVE_MCP_AUDIT_LOG_RAW;
    delete process.env.BRAVE_MCP_REQUIRE_JUSTIFICATION;
    mockBraveSearch = createMockBraveSearch();
    // Pass the mock as the third parameter (dependency injection)
    server = () =>
      new BraveMcpServer(
        'fake-api-key',
        false,
        mockBraveSearch as unknown as BraveSearch,
        createDefaultFeatureConfig(),
      );
  });

  afterAll(() => {
    restoreEnv('BRAVE_MCP_AUDIT_LOG', originalAuditLog);
    restoreEnv('BRAVE_MCP_AUDIT_LOG_RAW', originalAuditLogRaw);
    restoreEnv('BRAVE_MCP_REQUIRE_JUSTIFICATION', originalRequireJustification);
  });

  async function createConnectedClient(createServer: () => BraveMcpServer): Promise<{
    client: Client;
    close: () => Promise<void>;
  }> {
    const client = new Client(
      { name: 'brave-search-mcp-test-client', version: '1.0.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    const handler = createMcpHandler(() => createServer().serverInstance);
    const transport = new StreamableHTTPClientTransport(new URL('http://mcp.test/mcp'), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    });
    await client.connect(transport);

    return {
      client,
      close: async () => {
        await Promise.all([client.close(), handler.close()]);
      },
    };
  }

  function restoreEnv(
    key: 'BRAVE_MCP_AUDIT_LOG' | 'BRAVE_MCP_AUDIT_LOG_RAW' | 'BRAVE_MCP_REQUIRE_JUSTIFICATION',
    value: string | undefined,
  ) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  describe('constructor', () => {
    it('should use the injected BraveSearch instance when executing tools', async () => {
      const { client, close } = await createConnectedClient(server);

      try {
        await runWithRequestContext(
          createRequestContext(
            { transport: 'stdio', authSource: 'stdio-process' },
            'req-server-ctor',
          ),
          () =>
            client.callTool({
              name: TOOL_NAMES.web,
              arguments: { query: 'dependency injection query' },
            }),
        );
      } finally {
        await close();
      }

      expect(mockBraveSearch.webSearch).toHaveBeenCalledTimes(1);
      expect(mockBraveSearch.webSearch).toHaveBeenCalledWith(
        'dependency injection query',
        expect.objectContaining({ count: 10 }),
      );
    });

    it('should thread built interceptors through direct and fallback tool execution', async () => {
      const seenContexts: Array<{
        toolName: string;
        isFallback: boolean;
        requestId: string;
        transport: string;
        authSource: string;
      }> = [];
      const interceptors: readonly ToolInterceptor[] = [
        {
          async before(context) {
            seenContexts.push({
              toolName: context.toolName,
              isFallback: context.isFallback,
              requestId: context.requestId,
              transport: context.transport,
              authSource: context.authSource,
            });
          },
        },
      ];
      const buildInterceptorsSpy = vi
        .spyOn(
          BraveMcpServer.prototype as unknown as {
            buildInterceptors: () => readonly ToolInterceptor[];
          },
          'buildInterceptors',
        )
        .mockReturnValue(interceptors);

      mockBraveSearch.webSearch
        .mockResolvedValueOnce({
          type: 'search',
          query: { original: 'pizza near me', more_results_available: false },
          locations: { results: [] },
        } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>)
        .mockResolvedValueOnce({
          type: 'search',
          query: { original: 'pizza near me', more_results_available: false },
          web: {
            results: [
              {
                title: 'Pizza Place',
                url: 'https://example.com/pizza',
                description: 'Pizza nearby',
                meta_url: {
                  netloc: 'example.com',
                  hostname: 'example.com',
                  favicon: 'https://example.com/favicon.ico',
                },
              },
            ],
          },
        } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

      const interceptedServer = () =>
        new BraveMcpServer(
          'fake-api-key',
          false,
          mockBraveSearch as unknown as BraveSearch,
          createDefaultFeatureConfig(),
        );
      const { client, close } = await createConnectedClient(interceptedServer);

      try {
        await runWithRequestContext(
          createRequestContext(
            { transport: 'stdio', authSource: 'stdio-env', callerId: 'ops-session-1' },
            'req-server-fallback',
          ),
          () =>
            client.callTool({
              name: TOOL_NAMES.local,
              arguments: { query: 'pizza near me', count: 2, offset: 0 },
            }),
        );
      } finally {
        buildInterceptorsSpy.mockRestore();
        await close();
      }

      expect(seenContexts).toEqual([
        {
          toolName: TOOL_NAMES.local,
          isFallback: false,
          requestId: 'req-server-fallback',
          transport: 'stdio',
          authSource: 'stdio-env',
        },
        {
          toolName: TOOL_NAMES.web,
          isFallback: true,
          requestId: 'req-server-fallback',
          transport: 'stdio',
          authSource: 'stdio-env',
        },
      ]);
    });

    it('audits invalid standard tool output as an error', async () => {
      mockBraveSearch.webSearch.mockResolvedValue({
        web: { results: [{ url: 'https://example.test/' }] },
      });
      const audit = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const config = createDefaultFeatureConfig();
      config.audit.enabled = true;
      const { client, close } = await createConnectedClient(
        () =>
          new BraveMcpServer(
            'fixture-key',
            false,
            mockBraveSearch as unknown as BraveSearch,
            config,
          ),
      );
      try {
        await client.listTools();
        const result = await client.callTool({
          name: TOOL_NAMES.web,
          arguments: { query: 'fixture' },
        });
        expect(result.isError).toBe(true);
        expect(getFirstTextContent(result)).toContain('Output validation error');
        expect(audit).toHaveBeenCalledOnce();
        expect(JSON.parse(String(audit.mock.calls[0][0]))).toMatchObject({
          toolName: TOOL_NAMES.web,
          outcome: 'error',
          errorCode: 'TOOL_EXECUTION_ERROR',
        });
      } finally {
        await close();
        audit.mockRestore();
        logError.mockRestore();
      }
    });

    it('should register standard tools without UI metadata when isUI=false', async () => {
      const { client, close } = await createConnectedClient(server);

      try {
        const toolList = await client.listTools();
        const toolNames = toolList.tools.map(tool => tool.name);

        expect(toolNames).toEqual(expect.arrayContaining(allToolNames));
        expect(toolList.tools).toHaveLength(allToolNames.length);

        for (const tool of toolList.tools) {
          const meta = tool._meta as Record<string, unknown> | undefined;
          const uiMeta = meta?.ui as { resourceUri?: string } | undefined;

          expect(uiMeta?.resourceUri).toBeUndefined();
          expect(meta?.['openai/outputTemplate']).toBeUndefined();
        }
      } finally {
        await close();
      }
    });

    it('accepts null web query metadata and falls back when all local IDs are unusable', async () => {
      mockBraveSearch.webSearch.mockResolvedValue({
        query: null,
        locations: { results: [{ id: null }, { id: '' }, { id: ' ' }] },
        web: {
          results: [
            {
              title: 'Incomplete result',
              url: 'https://example.com/web',
              age: null,
              meta_url: { favicon: null },
              thumbnail: { src: 'https://example.com/thumbnail', height: null, width: 320 },
            },
          ],
        },
      });
      const { client, close } = await createConnectedClient(server);

      try {
        await client.listTools();
        const expectedItem = {
          title: 'Incomplete result',
          url: 'https://example.com/web',
          description: '',
          domain: '',
          thumbnail: { src: 'https://example.com/thumbnail', width: 320 },
        };
        const web = await client.callTool({
          name: TOOL_NAMES.web,
          arguments: { query: 'incomplete' },
        });
        const webPayload = getStructuredContent(web);
        expect(webPayload).toMatchObject({ returnedCount: 1 });
        expect(webPayload).toHaveProperty('items', [expectedItem]);
        expect(webPayload).not.toHaveProperty('moreResultsAvailable');

        const local = await client.callTool({
          name: TOOL_NAMES.local,
          arguments: { query: 'incomplete' },
        });
        const localPayload = getStructuredContent(local);
        expect(localPayload).toMatchObject({ fallbackToWeb: true, returnedCount: 1 });
        expect(localPayload).toHaveProperty('webFallbackItems', [expectedItem]);
        expect(localPayload).toHaveProperty('moreResultsAvailable', false);
        expect(mockBraveSearch.localPoiSearch).not.toHaveBeenCalled();
        expect(mockBraveSearch.localDescriptionsSearch).not.toHaveBeenCalled();

        mockBraveSearch.webSearch.mockResolvedValueOnce({
          query: { more_results_available: null },
        });
        const empty = await client.callTool({
          name: TOOL_NAMES.web,
          arguments: { query: 'empty' },
        });
        const emptyPayload = getStructuredContent(empty);
        expect(emptyPayload).toMatchObject({ items: [], returnedCount: 0 });
        expect(emptyPayload).not.toHaveProperty('moreResultsAvailable');
      } finally {
        await close();
      }
    });

    it('normalizes incomplete news, video, and image hits over HTTP', async () => {
      mockBraveSearch.newsSearch.mockResolvedValue({
        query: {},
        results: [
          {
            title: 'Article',
            url: 'https://example.com/news',
            description: null,
            page_age: null,
            meta_url: { favicon: null },
            thumbnail: { src: null },
          },
        ],
      });
      mockBraveSearch.videoSearch.mockResolvedValue({
        query: {},
        results: [
          {
            title: 'Video',
            url: 'https://example.com/video',
            video: { tags: null, requires_subscription: null },
            thumbnail: { src: 'https://example.com/still', width: null, height: 90 },
            meta_url: { favicon: null },
          },
        ],
      });
      mockBraveSearch.imageSearch.mockResolvedValue({
        results: [
          {
            url: 'https://example.com/image-source',
            source: null,
            confidence: null,
            thumbnail: { src: 'https://example.com/image', width: null, height: 90 },
          },
          { url: null, thumbnail: { src: 'https://example.com/no-page' } },
        ],
      });
      const { client, close } = await createConnectedClient(server);

      try {
        await client.listTools();
        const news = await client.callTool({
          name: TOOL_NAMES.news,
          arguments: { query: 'article' },
        });
        expect(getStructuredContent(news)).toHaveProperty('items', [
          {
            title: 'Article',
            url: 'https://example.com/news',
            description: '',
            age: '',
            source: 'Unknown',
            breaking: false,
          },
        ]);

        const video = await client.callTool({
          name: TOOL_NAMES.video,
          arguments: { query: 'video' },
        });
        expect(getStructuredContent(video)).toHaveProperty('items', [
          {
            title: 'Video',
            url: 'https://example.com/video',
            description: '',
            duration: '',
            views: '',
            creator: '',
            age: '',
            thumbnail: { src: 'https://example.com/still', height: 90 },
          },
        ]);

        const image = await client.callTool({
          name: TOOL_NAMES.image,
          arguments: { query: 'image' },
        });
        expect(getStructuredContent(image)).toEqual({
          query: 'image',
          count: 1,
          items: [
            {
              title: '',
              pageUrl: 'https://example.com/image-source',
              imageUrl: 'https://example.com/image',
              source: '',
              height: 90,
            },
          ],
        });
      } finally {
        await close();
      }
    });

    it.each(['compact', 'full'])(
      'keeps %s LLM context with missing upstream fields',
      async responseMode => {
        mockBraveSearch.llmContextSearch.mockResolvedValue({
          grounding: {
            generic: [
              { title: 'Source without snippets', url: 'https://example.com/empty' },
              { url: 'https://example.com/context', snippets: ['A snippet with its URL.'] },
              { title: 'Source without URL', snippets: ['A snippet with its title.'] },
            ],
          },
        });
        const { client, close } = await createConnectedClient(server);

        try {
          await client.listTools();
          const result = await client.callTool({
            name: TOOL_NAMES.llmContext,
            arguments: { query: 'context', responseMode },
          });
          expect(getStructuredContent(result)).toEqual({
            items: [
              ...(responseMode === 'full'
                ? [
                    {
                      title: 'Source without snippets',
                      url: 'https://example.com/empty',
                      snippets: [],
                    },
                  ]
                : []),
              {
                title: '',
                url: 'https://example.com/context',
                snippets: ['A snippet with its URL.'],
              },
              { title: 'Source without URL', url: '', snippets: ['A snippet with its title.'] },
            ],
          });
        } finally {
          await close();
        }
      },
    );

    it('keeps valid local places alongside incomplete POIs and preserves pagination and weekdays', async () => {
      mockBraveSearch.webSearch
        .mockResolvedValueOnce({
          query: null,
          locations: { results: [{ id: null }, { id: 'cafe' }, { id: '' }, { id: 'bakery' }] },
        })
        .mockResolvedValueOnce({
          query: { more_results_available: true },
          locations: { results: [{ id: 'missing' }] },
        })
        .mockResolvedValueOnce({
          query: { more_results_available: false },
          locations: { results: [{ id: 'diner' }] },
        });
      mockBraveSearch.localPoiSearch
        .mockResolvedValueOnce({
          results: [
            { id: 'cafe', title: 'Test Cafe', coordinates: [47.61, -122.33] },
            {
              id: 'bakery',
              title: 'Test Bakery',
              coordinates: [],
              contact: { telephone: null, email: null },
              rating: { ratingValue: 4.5, reviewCount: null },
              price_range: null,
              serves_cuisine: null,
              opening_hours: {
                days: [
                  [{ full_name: 'Saturday', abbr_name: 'Sat', opens: '10:00', closes: '17:00' }],
                ],
              },
            },
          ],
        })
        .mockResolvedValueOnce({ results: [null] })
        .mockResolvedValueOnce({
          results: [
            {
              id: 'diner',
              title: 'Test Diner',
              coordinates: null,
              opening_hours: {
                current_day: [
                  { full_name: 'Tuesday', abbr_name: 'Tue', opens: '08:00', closes: '12:00' },
                ],
              },
            },
          ],
        });
      mockBraveSearch.localDescriptionsSearch.mockResolvedValue({ results: null });
      const { client, close } = await createConnectedClient(server);

      try {
        await client.listTools();
        const first = await client.callTool({
          name: TOOL_NAMES.local,
          arguments: { query: 'cafe' },
        });
        const firstPayload = getStructuredContent(first);
        expect(firstPayload).toMatchObject({
          offset: 0,
          items: [
            { name: 'Test Cafe', coordinates: [47.61, -122.33] },
            { name: 'Test Bakery', rating: 4.5, weeklyHours: 'Saturday: 10:00-17:00' },
          ],
        });
        expect(firstPayload).not.toHaveProperty('moreResultsAvailable');
        expect(firstPayload).toHaveProperty('items.1', {
          id: 'bakery',
          name: 'Test Bakery',
          address: '',
          rating: 4.5,
          weeklyHours: 'Saturday: 10:00-17:00',
        });
        expect(mockBraveSearch.localPoiSearch).toHaveBeenNthCalledWith(1, ['cafe', 'bakery']);
        expect(mockBraveSearch.localDescriptionsSearch).toHaveBeenNthCalledWith(1, [
          'cafe',
          'bakery',
        ]);
        const next = await client.callTool({
          name: TOOL_NAMES.local,
          arguments: { query: 'cafe', offset: 1 },
        });
        expect(getStructuredContent(next)).toMatchObject({
          offset: 1,
          moreResultsAvailable: true,
          returnedCount: 0,
          items: [],
        });
        const last = await client.callTool({
          name: TOOL_NAMES.local,
          arguments: { query: 'cafe', offset: 2 },
        });
        expect(getStructuredContent(last)).toMatchObject({
          offset: 2,
          moreResultsAvailable: false,
          items: [{ name: 'Test Diner', todayHours: 'Tuesday: 08:00 - 12:00' }],
        });
      } finally {
        await close();
      }
    });

    it('puts a failed local web fallback in widget error metadata', async () => {
      mockBraveSearch.webSearch
        .mockResolvedValueOnce({ query: {}, locations: { results: [] } })
        .mockRejectedValueOnce(new Error('Brave Search returned 503'));
      const uiServer = () =>
        new BraveMcpServer('fake-api-key', true, mockBraveSearch as unknown as BraveSearch);
      const { client, close } = await createConnectedClient(uiServer);

      try {
        const result = await client.callTool({
          name: TOOL_NAMES.local,
          arguments: { query: 'coffee' },
        });
        expect(result.isError).toBe(true);
        expect(getFirstTextContent(result)).toContain('Brave Search returned 503');
        expect(result.structuredContent).toEqual({ summary: getFirstTextContent(result) });
        expect(result._meta?.structuredContent).toMatchObject({
          query: 'coffee',
          items: [],
          fallbackToWeb: true,
          error: expect.stringContaining('Brave Search returned 503'),
        });
      } finally {
        await close();
      }
    });

    it('denies tool calls without justification when BRAVE_MCP_REQUIRE_JUSTIFICATION=true', async () => {
      process.env.BRAVE_MCP_REQUIRE_JUSTIFICATION = 'true';
      process.env.BRAVE_MCP_AUDIT_LOG = 'true';
      const enforcedServer = () =>
        new BraveMcpServer(
          'fake-api-key',
          false,
          mockBraveSearch as unknown as BraveSearch,
          resolveFeatureConfigFromCurrentEnv(),
        );
      const stderrSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      const { client, close } = await createConnectedClient(enforcedServer);

      try {
        const result = await runWithRequestContext(
          createRequestContext({ transport: 'stdio', authSource: 'stdio-process' }, 'req-audit-1'),
          () =>
            client.callTool({
              name: TOOL_NAMES.web,
              arguments: { query: 'dependency injection query' },
            }),
        );

        expect(result.isError).toBe(true);
        const toolResult = result as CallToolResult;
        const text =
          toolResult.content[0] && 'text' in toolResult.content[0]
            ? toolResult.content[0].text
            : '';
        expect(text).toContain('[POLICY:DENIED]');
        expect(text).toContain('justification is required');
        expect(mockBraveSearch.webSearch).not.toHaveBeenCalled();

        const event = JSON.parse(String(stderrSpy.mock.calls[0][0]));
        expect(event.outcome).toBe('denied');
        expect(event.denyCode).toBe('JUSTIFICATION_REQUIRED');
        expect(event.requestId).toBe('req-audit-1');
        expect(event.transport).toBe('stdio');
        expect(event.authSource).toBe('stdio-process');
      } finally {
        stderrSpy.mockRestore();
        await close();
      }
    });

    it('exposes justification in the MCP input schema', async () => {
      const { client, close } = await createConnectedClient(server);

      try {
        const toolList = await client.listTools();
        const webTool = toolList.tools.find(tool => tool.name === TOOL_NAMES.web);

        expect(webTool?.inputSchema).toBeDefined();
        expect(webTool?.inputSchema).toMatchObject({
          type: 'object',
          properties: {
            justification: {
              type: 'string',
            },
          },
        });
      } finally {
        await close();
      }
    });

    it('should register UI resources and UI tool metadata when isUI=true', async () => {
      const uiServer = () =>
        new BraveMcpServer(
          'fake-api-key',
          true,
          mockBraveSearch as unknown as BraveSearch,
          createDefaultFeatureConfig(),
        );
      const { client, close } = await createConnectedClient(uiServer);

      try {
        const [resourceList, toolList] = await Promise.all([
          client.listResources(),
          client.listTools(),
        ]);
        const resourceUris = resourceList.resources.map(resource => resource.uri);
        const tools = toolList.tools;

        expect(resourceUris).toHaveLength(ALL_UI_RESOURCE_URIS.length);
        expect(resourceUris).toEqual(expect.arrayContaining(ALL_UI_RESOURCE_URIS));
        expect(tools).toHaveLength(6);
        expect(tools.find(tool => tool.name === TOOL_NAMES.llmContext)?.outputSchema).toBeDefined();

        const uiTools = tools.filter(tool => {
          const meta = tool._meta as Record<string, unknown> | undefined;
          const uiMeta = meta?.ui as { resourceUri?: string } | undefined;
          return (
            typeof uiMeta?.resourceUri === 'string' &&
            typeof meta?.['openai/outputTemplate'] === 'string'
          );
        });
        expect(uiTools).toHaveLength(5);
        expect(uiTools.map(tool => tool.name).sort()).toEqual(
          Object.keys(UI_TOOL_METADATA_EXPECTATIONS).sort(),
        );

        const resourceUriSet = new Set(resourceUris);
        for (const tool of uiTools) {
          expect(tool.outputSchema).toBeUndefined();
          const meta = tool._meta as Record<string, unknown> | undefined;
          const ui = meta?.ui as { resourceUri?: string } | undefined;
          const mcpAppUri = ui?.resourceUri;
          const chatgptUri = meta?.['openai/outputTemplate'];
          const expectedMeta =
            UI_TOOL_METADATA_EXPECTATIONS[tool.name as keyof typeof UI_TOOL_METADATA_EXPECTATIONS];

          expect(mcpAppUri).toBeTypeOf('string');
          expect(chatgptUri).toBeTypeOf('string');
          expect(expectedMeta).toBeDefined();
          if (typeof mcpAppUri !== 'string' || typeof chatgptUri !== 'string') {
            throw new TypeError('Expected UI metadata to include tool resource URIs');
          }

          expect(mcpAppUri).toMatch(/^ui:\/\/.+\/mcp-app-v3\.html$/);
          expect(chatgptUri).toMatch(/^ui:\/\/.+\/chatgpt-widget\.html$/);
          expect(resourceUriSet.has(mcpAppUri)).toBe(true);
          expect(resourceUriSet.has(chatgptUri)).toBe(true);
          expect(mcpAppUri.replace(/\/mcp-app-v3\.html$/, '')).toBe(
            chatgptUri.replace(/\/chatgpt-widget\.html$/, ''),
          );
          expect(meta?.['openai/toolInvocation/invoking']).toBe(expectedMeta.invoking);
          expect(meta?.['openai/toolInvocation/invoked']).toBe(expectedMeta.invoked);

          if (expectedMeta.widgetAccessible) expect(meta?.['openai/widgetAccessible']).toBe(true);
          else expect(meta?.['openai/widgetAccessible']).toBeUndefined();
        }

        const result = await client.callTool({
          name: TOOL_NAMES.web,
          arguments: { query: 'widget search' },
        });
        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toEqual({ summary: getFirstTextContent(result) });
        expect(result._meta?.structuredContent).toMatchObject({
          items: expect.arrayContaining([expect.objectContaining({ title: 'Test Result 1' })]),
        });
        expect(getFirstTextContent(result)).toContain('Found 2 web results');
        expect(getFirstTextContent(result)).not.toContain('Test Result 1');
      } finally {
        await close();
      }
    });
  });

  describe('ui resource callbacks', () => {
    for (const { uri, mimeType, meta } of UI_RESOURCE_EXPECTATIONS) {
      it(`should return ReadResourceResult for "${uri}"`, async () => {
        const uiServer = () =>
          new BraveMcpServer(
            'fake-api-key',
            true,
            mockBraveSearch as unknown as BraveSearch,
            createDefaultFeatureConfig(),
          );
        const { client, close } = await createConnectedClient(uiServer);

        try {
          const result = await client.readResource({ uri });
          const content = result.contents[0];

          expect(result.contents).toHaveLength(1);
          expect(content).toEqual(
            expect.objectContaining({
              uri,
              mimeType,
              text: expect.any(String),
            }),
          );
          if (!content || !('text' in content)) {
            throw new TypeError(`Expected text resource content for URI "${uri}"`);
          }
          expect(content.text).not.toContain('Missing UI bundle at');
          if (meta) expect(content._meta).toMatchObject(meta);
        } finally {
          await close();
        }
      });
    }
  });

  describe('server metadata', () => {
    it('should have correct server name and version', async () => {
      const { client, close } = await createConnectedClient(server);

      try {
        expect(client.getServerVersion()).toEqual({
          name: 'Brave Search MCP Server',
          description:
            'A server that provides tools for searching the web, images, videos, and local businesses using the Brave Search API.',
          version: SERVER_VERSION,
        });
      } finally {
        await close();
      }
    });
  });

  describe('guardrail env wiring', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('treats malformed BRAVE_MCP_WINDOW_SECONDS as 0 (process-lifetime cap)', async () => {
      vi.useFakeTimers();
      vi.stubEnv('BRAVE_MCP_REQUEST_LIMIT', '1');
      vi.stubEnv('BRAVE_MCP_WINDOW_SECONDS', '1oops');

      try {
        const guardedServer = new BraveMcpServer(
          'fake-api-key',
          false,
          mockBraveSearch as unknown as BraveSearch,
          resolveFeatureConfigFromCurrentEnv(),
        );
        const interceptors = (
          guardedServer as unknown as {
            buildInterceptors: () => readonly ToolInterceptor[];
          }
        ).buildInterceptors();
        const guardrail = interceptors[0];

        expect(guardrail).toBeDefined();
        expect(
          await guardrail?.before?.({
            toolName: TOOL_NAMES.web,
            input: Object.freeze({ query: 'test' }),
            isFallback: false,
            startedAtMs: Date.now(),
            requestId: 'req-window-1',
            transport: 'stdio',
            authSource: 'stdio-process',
          }),
        ).toBeUndefined();

        vi.advanceTimersByTime(5000);

        const result = await guardrail?.before?.({
          toolName: TOOL_NAMES.web,
          input: Object.freeze({ query: 'test 2' }),
          isFallback: false,
          startedAtMs: Date.now(),
          requestId: 'req-window-2',
          transport: 'stdio',
          authSource: 'stdio-process',
        });
        expect(result).toMatchObject({ allow: false, code: 'RATE_LIMITED' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('treats malformed BRAVE_MCP_COOLDOWN_SECONDS as 0 (no extra cooldown)', async () => {
      vi.useFakeTimers();
      vi.stubEnv('BRAVE_MCP_REQUEST_LIMIT', '1');
      vi.stubEnv('BRAVE_MCP_WINDOW_SECONDS', '1');
      vi.stubEnv('BRAVE_MCP_COOLDOWN_SECONDS', '5oops');

      try {
        const guardedServer = new BraveMcpServer(
          'fake-api-key',
          false,
          mockBraveSearch as unknown as BraveSearch,
          resolveFeatureConfigFromCurrentEnv(),
        );
        const interceptors = (
          guardedServer as unknown as {
            buildInterceptors: () => readonly ToolInterceptor[];
          }
        ).buildInterceptors();
        const guardrail = interceptors[0];

        expect(guardrail).toBeDefined();
        expect(
          await guardrail?.before?.({
            toolName: TOOL_NAMES.web,
            input: Object.freeze({ query: 'test' }),
            isFallback: false,
            startedAtMs: Date.now(),
            requestId: 'req-cooldown-1',
            transport: 'stdio',
            authSource: 'stdio-process',
          }),
        ).toBeUndefined();

        expect(
          await guardrail?.before?.({
            toolName: TOOL_NAMES.web,
            input: Object.freeze({ query: 'test 2' }),
            isFallback: false,
            startedAtMs: Date.now(),
            requestId: 'req-cooldown-2',
            transport: 'stdio',
            authSource: 'stdio-process',
          }),
        ).toMatchObject({ allow: false, code: 'RATE_LIMITED' });

        vi.advanceTimersByTime(1001);

        expect(
          await guardrail?.before?.({
            toolName: TOOL_NAMES.web,
            input: Object.freeze({ query: 'test 3' }),
            isFallback: false,
            startedAtMs: Date.now(),
            requestId: 'req-cooldown-3',
            transport: 'stdio',
            authSource: 'stdio-process',
          }),
        ).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
