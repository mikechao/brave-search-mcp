import type { CallToolResult } from '@modelcontextprotocol/server';
import type { BraveSearch, LocalDescriptionsSearchApiResponse } from 'brave-search';
import type { UiToolSpecConfig } from '../ui-config.js';
import type { LocalWebFallbackExecutor, ToolInterceptor, ToolLogger } from './tool-helpers.js';
import { SafeSearchLevel } from 'brave-search';
import { z } from 'zod';
import { TOOL_NAMES } from '../tool-catalog.js';
import { OPENAI_CDN_RESOURCE_DOMAIN } from '../ui-config.js';
import {
  buildPagedStructuredContent,
  buildSearchToolResult,
  buildToolErrorResult,
  createPagedSearchOutputSchema,
  executeTool,
  getErrorMessage,
  justificationInputSchema,
  webResultSchema,
  webSearchOutputSchema,
} from './tool-helpers.js';

const localSearchInputSchema = z.object({
  query: z.string().describe("Local search query (e.g. 'pizza near Central Park')"),
  count: z
    .number()
    .min(1)
    .max(20)
    .default(10)
    .optional()
    .describe('The number of results to return, minimum 1, maximum 20'),
  offset: z
    .number()
    .min(0)
    .max(9)
    .default(0)
    .optional()
    .describe(
      'The zero-based offset for pagination, indicating the index of the first result to return. Maximum value is 9.',
    ),
  justification: justificationInputSchema,
});

const localBusinessSchema = z.object({
  id: z.string().optional(),
  name: z.string(),
  address: z.string(),
  coordinates: z.tuple([z.number(), z.number()]).optional(), // [lat, lng]
  phone: z.string().optional(),
  email: z.string().optional(),
  priceRange: z.string().optional(),
  rating: z.number().optional(),
  reviewCount: z.number().optional(),
  cuisine: z.array(z.string()).optional(),
  todayHours: z.string().optional(),
  weeklyHours: z.string().optional(),
  description: z.string().optional(),
});

export const localSearchOutputSchema = createPagedSearchOutputSchema(localBusinessSchema, {
  webFallbackItems: z.array(webResultSchema).optional(),
  fallbackToWeb: z.boolean().optional(),
});

export type BraveLocalSearchStructuredContent = z.infer<typeof localSearchOutputSchema>;

export type BraveLocalSearchInput = z.infer<typeof localSearchInputSchema>;

export class BraveLocalSearchTool {
  public readonly name = TOOL_NAMES.local;
  public readonly description =
    "Searches for local businesses and places using Brave's Local Search API. " +
    'Best for queries related to physical locations, businesses, restaurants, services, etc. ' +
    'Returns detailed information including:\n' +
    '- Business names and addresses\n' +
    '- Ratings and review counts\n' +
    '- Phone numbers and opening hours\n' +
    "Use this when the query implies 'near me' or mentions specific locations. " +
    'Automatically falls back to web search on the first page if no local results are found.';

  public readonly inputSchema = localSearchInputSchema;
  public readonly outputSchema = localSearchOutputSchema;

  public readonly uiSpec: UiToolSpecConfig = {
    mcpAppResourceUri: 'ui://brave-local-search/mcp-app.html',
    chatgptResourceUri: 'ui://brave-local-search/chatgpt-widget.html',
    title: 'Brave Local Search',
    mcpApp: {
      description: 'Brave Local Search UI (MCP-APP)',
      bundlePath: 'src/lib/local/mcp-app.html',
      csp: {
        resourceDomains: [
          'https://tile.openstreetmap.org',
          'https://a.tile.openstreetmap.org',
          'https://b.tile.openstreetmap.org',
          'https://c.tile.openstreetmap.org',
          OPENAI_CDN_RESOURCE_DOMAIN,
        ],
      },
    },
    chatgptWidget: {
      registrationName: 'brave-local-search-chatgpt',
      description: 'Brave Local Search Widget (ChatGPT)',
      bundlePath: 'src/lib/local/chatgpt-app.html',
      csp: {
        resource_domains: [
          'https://tile.openstreetmap.org',
          'https://a.tile.openstreetmap.org',
          'https://b.tile.openstreetmap.org',
          'https://c.tile.openstreetmap.org',
          OPENAI_CDN_RESOURCE_DOMAIN,
        ],
      },
    },
    toolMeta: {
      widgetAccessible: true,
      invokingText: 'Searching local businesses…',
      invokedText: 'Places found.',
    },
  };

  constructor(
    private logMessage: ToolLogger,
    private braveSearch: BraveSearch,
    private executeWebFallback: LocalWebFallbackExecutor,
    private isUI: boolean = false,
    private interceptors: readonly ToolInterceptor[] = [],
  ) {}

  public async execute(input: z.infer<typeof localSearchInputSchema>): Promise<CallToolResult> {
    return executeTool({
      toolName: this.name,
      input,
      outputSchema: this.isUI ? undefined : this.outputSchema,
      executeCore: value => this.executeCore(value),
      buildErrorResult: (value, error) =>
        buildToolErrorResult(
          this.name,
          error,
          this.isUI
            ? buildPagedStructuredContent({
                query: value.query,
                count: value.count ?? 10,
                offset: value.offset ?? 0,
                items: [],
                moreResultsAvailable: false,
                extra: { error: getErrorMessage(error) },
              })
            : undefined,
        ),
      interceptors: this.interceptors,
    });
  }

  public async executeCore(input: z.infer<typeof localSearchInputSchema>): Promise<CallToolResult> {
    const { query, count, offset, justification } = input;
    const requestedCount = count ?? 10;
    const requestedOffset = offset ?? 0;
    const results = await this.braveSearch.webSearch(query, {
      count: requestedCount,
      offset: requestedOffset,
      safesearch: SafeSearchLevel.Strict,
      result_filter: 'locations',
    });
    const moreResultsAvailable = results.query?.more_results_available;
    const ids = (results.locations?.results ?? [])
      .map(result => result.id)
      .filter(id => typeof id === 'string' && id.trim().length > 0);

    // Only the initial page falls back to web search when no local ids are available.
    if (ids.length === 0 && requestedOffset === 0) {
      this.logMessage(
        `No location results found for "${query}" falling back to web search. Make sure your API Plan is at least "Pro"`,
      );
      const webResult = await this.executeWebFallback({ query, count, offset: 0, justification });

      if (webResult.isError && !this.isUI) return webResult;

      const webPayload = this.isUI
        ? webResult._meta?.structuredContent
        : webResult.structuredContent;
      const parsedWebResult = webSearchOutputSchema.safeParse(webPayload);
      if (!parsedWebResult.success) {
        if (!this.isUI) throw parsedWebResult.error;
        if (webPayload !== undefined) {
          this.logMessage(
            `Invalid web fallback structured content for "${query}": ${parsedWebResult.error.message}`,
            'warning',
          );
        }
      }

      const webFallbackItems = parsedWebResult.data?.items ?? [];
      const fallbackError = webResult.isError
        ? webResult.content.find(block => block.type === 'text')?.text || 'Web fallback failed.'
        : undefined;
      const localPayload = buildPagedStructuredContent({
        query,
        count: requestedCount,
        offset: 0,
        items: [],
        returnedCount: webFallbackItems.length,
        moreResultsAvailable: false,
        extra: {
          webFallbackItems,
          fallbackToWeb: true,
          ...(fallbackError ? { error: fallbackError } : {}),
        },
      });
      if (this.isUI) {
        const widgetText = webFallbackItems.length
          ? `No local results found for "${query}". Web results are displayed in the widget. Ask the user to share any result they want to discuss.`
          : `No results found for "${query}"`;
        const localResult = buildSearchToolResult(localPayload, fallbackError ?? widgetText);
        return {
          ...webResult,
          ...localResult,
          content: webResult.isError ? webResult.content : localResult.content,
          _meta: { ...webResult._meta, ...localResult._meta },
        };
      }
      return buildSearchToolResult(localPayload);
    }

    if (ids.length === 0) {
      return buildSearchToolResult(
        buildPagedStructuredContent({
          query,
          count: requestedCount,
          offset: requestedOffset,
          items: [],
          moreResultsAvailable,
        }),
        this.isUI ? `No local results found for "${query}"` : undefined,
      );
    }

    this.logMessage(
      `Using ${ids.length} location IDs for "${query}" (offset: ${requestedOffset})`,
      'debug',
    );

    const localPoiSearchApiResponse = await this.braveSearch.localPoiSearch(ids);
    const poiResults = (localPoiSearchApiResponse.results || [])
      .map((result, index) => {
        if (!result) return null;
        const id = ids[index];
        if (id && !(result as any).id) (result as any).id = id;
        return result;
      })
      .filter(Boolean);
    localPoiSearchApiResponse.results = poiResults as typeof localPoiSearchApiResponse.results;

    let descriptions: LocalDescriptionsSearchApiResponse['results'] = [];
    try {
      const response = await this.braveSearch.localDescriptionsSearch(ids);
      descriptions = response.results ?? [];
    } catch (error) {
      this.logMessage(`${error}`, 'error');
    }

    const localItems: Array<{
      id?: string;
      name: string;
      address: string;
      coordinates?: [number, number];
      phone?: string;
      email?: string;
      priceRange?: string;
      rating?: number;
      reviewCount?: number;
      cuisine?: string[];
      todayHours?: string;
      weeklyHours?: string;
      description?: string;
    }> = [];

    for (const poi of localPoiSearchApiResponse.results || []) {
      const desc = descriptions.find(d => d.id === poi.id);
      const coordinates = localBusinessSchema.shape.coordinates.safeParse(
        poi.coordinates ?? undefined,
      ).data;
      const todayHours = poi.opening_hours?.current_day
        ?.map(slot => {
          const times = `${slot.opens} - ${slot.closes}`;
          const dayName = slot.full_name || slot.abbr_name;
          return !this.isUI && dayName ? `${dayName}: ${times}` : times;
        })
        .join(', ');

      // Format weekly hours
      const weeklyHours = poi.opening_hours?.days
        ?.map(daySlot => {
          const firstSlot = daySlot[0];
          if (!firstSlot) return null;

          const { full_name: fullName, abbr_name: abbreviation } = firstSlot;
          const dayName = this.isUI ? abbreviation || fullName : fullName || abbreviation;
          const times = daySlot.map(d => `${d.opens}-${d.closes}`).join(', ');
          return dayName ? `${dayName}: ${times}` : times;
        })
        .filter(Boolean)
        .join('\n');

      localItems.push({
        id: poi.id ?? undefined,
        name: poi.title,
        address: poi.postal_address?.displayAddress || '',
        coordinates,
        phone: poi.contact?.telephone ?? undefined,
        email: poi.contact?.email ?? undefined,
        priceRange: poi.price_range ?? undefined,
        rating: poi.rating?.ratingValue ?? undefined,
        reviewCount: poi.rating?.reviewCount ?? undefined,
        cuisine: poi.serves_cuisine ?? undefined,
        todayHours,
        weeklyHours,
        description: desc?.description ?? undefined,
      });
    }

    let widgetText: string | undefined;
    if (this.isUI) {
      widgetText =
        localItems.length === 0
          ? `No local results found for "${query}"`
          : `Found ${localItems.length} local places for "${query}". ` +
            'IMPORTANT: You CANNOT see the business names, addresses, or details. ' +
            'The user sees a widget with places displayed on a map, but you have NO information about them. ' +
            'Do NOT claim to see or describe any of the businesses. ' +
            'Simply tell the user the places are displayed in the widget and wait for them to share details. ' +
            'Tell the user to click the + icon on any place to add it to the conversation, ' +
            'then you will be able to see and discuss that place.';
    }

    return buildSearchToolResult(
      buildPagedStructuredContent({
        query,
        count: requestedCount,
        offset: requestedOffset,
        moreResultsAvailable,
        items: localItems,
      }),
      widgetText,
    );
  }
}
