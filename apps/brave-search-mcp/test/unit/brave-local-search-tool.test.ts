import type { BraveSearch } from 'brave-search';
import type { ToolInterceptor, ToolInterceptorContext } from '../../src/tools/tool-helpers.js';
import { SafeSearchLevel } from 'brave-search';
import { describe, expect, it, vi } from 'vitest';
import { createRequestContext, runWithRequestContext } from '../../src/auth/identity-context.js';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import { BraveLocalSearchTool } from '../../src/tools/BraveLocalSearchTool.js';
import { createMockBraveSearch } from '../mocks/index.js';
import {
  getFirstTextContent,
  getMetaStructuredContent,
  getStructuredContent,
} from './tool-result-helpers.js';

interface LocalStructuredContent {
  query: string;
  count: number;
  pageSize?: number;
  returnedCount?: number;
  offset?: number;
  moreResultsAvailable?: boolean;
  items: Array<{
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
  }>;
  webFallbackItems?: Array<{
    title: string;
    url: string;
    description: string;
    domain: string;
    favicon?: string;
    age?: string;
    thumbnail?: { src: string; height?: number; width?: number };
  }>;
  fallbackToWeb?: boolean;
  error?: string;
}

function createLogStub() {
  return vi.fn();
}

function createWebFallbackStub() {
  return vi.fn();
}

describe('braveLocalSearchTool', () => {
  it('falls back to web search when no locations are returned (non-UI)', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      false,
    );

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'pizza near me' },
      locations: { results: [] },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    const fallbackResult = {
      content: [],
      structuredContent: {
        query: 'pizza near me',
        count: 4,
        moreResultsAvailable: true,
        items: [
          { title: 'Pizza Place', url: 'https://example.com/pizza', description: 'Pizza nearby' },
        ],
      },
    };
    executeWebFallback.mockResolvedValue(fallbackResult);

    const result = await tool.executeCore({
      query: 'pizza near me',
      count: 4,
      offset: 0,
      justification: 'Find nearby food options for a traveler',
    });

    expect(mockBraveSearch.webSearch).toHaveBeenCalledWith('pizza near me', {
      count: 4,
      offset: 0,
      safesearch: SafeSearchLevel.Strict,
      result_filter: 'locations',
    });
    expect(executeWebFallback).toHaveBeenCalledWith({
      query: 'pizza near me',
      count: 4,
      offset: 0,
      justification: 'Find nearby food options for a traveler',
    });
    expect(getStructuredContent(result)).toEqual({
      query: 'pizza near me',
      count: 4,
      pageSize: 4,
      returnedCount: 1,
      offset: 0,
      moreResultsAvailable: false,
      items: [],
      webFallbackItems: [
        {
          title: 'Pizza Place',
          url: 'https://example.com/pizza',
          description: 'Pizza nearby',
          domain: '',
        },
      ],
      fallbackToWeb: true,
    });
    expect(log).toHaveBeenCalledWith(
      'No location results found for "pizza near me" falling back to web search. Make sure your API Plan is at least "Pro"',
    );
  });

  it('adds fallbackToWeb structured content in UI mode', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      true,
    );

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'brunch', more_results_available: false },
      locations: { results: [] },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    executeWebFallback.mockResolvedValue({
      content: [{ type: 'text' as const, text: 'Click the + icon to share a result.' }],
      structuredContent: { summary: 'Click the + icon to share a result.' },
      _meta: {
        structuredContent: {
          query: 'brunch',
          count: 2,
          pageSize: 2,
          returnedCount: 1,
          offset: 0,
          moreResultsAvailable: true,
          items: [
            {
              title: 'Brunch Guide',
              url: 'https://example.com/brunch',
              description: 'Best brunch spots',
              domain: 'example.com',
              favicon: 'https://example.com/favicon.ico',
            },
          ],
        },
      },
    });

    const result = await tool.executeCore({
      query: 'brunch',
      count: 2,
      offset: 0,
    });

    expect(getFirstTextContent(result)).toBe(
      'No local results found for "brunch". Web results are displayed in the widget. Ask the user to share any result they want to discuss.',
    );
    expect(result.structuredContent).toEqual({ summary: getFirstTextContent(result) });
    const structured = getMetaStructuredContent<LocalStructuredContent>(result);
    expect(structured).toEqual({
      query: 'brunch',
      count: 2,
      pageSize: 2,
      returnedCount: 1,
      offset: 0,
      items: [],
      webFallbackItems: [
        {
          title: 'Brunch Guide',
          url: 'https://example.com/brunch',
          description: 'Best brunch spots',
          domain: 'example.com',
          favicon: 'https://example.com/favicon.ico',
        },
      ],
      fallbackToWeb: true,
      moreResultsAvailable: false,
    });
  });

  it('accepts optional justification on the public input schema', () => {
    const tool = new BraveLocalSearchTool(
      createLogStub(),
      createMockBraveSearch() as unknown as BraveSearch,
      createWebFallbackStub(),
      false,
    );

    const parsed = tool.inputSchema.safeParse({
      query: 'coffee near me',
      justification: 'Locate a cafe for a user request',
    });

    expect(parsed.success).toBe(true);
    expect(tool.inputSchema.shape.justification.description).toContain('audit logging');
  });

  it('preserves empty fallback web payloads in UI mode', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      true,
    );

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'late night food', more_results_available: false },
      locations: { results: [] },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    executeWebFallback.mockResolvedValue({
      content: [{ type: 'text' as const, text: 'No results found for "late night food"' }],
      _meta: {
        structuredContent: {
          query: 'late night food',
          count: 3,
          pageSize: 3,
          returnedCount: 0,
          offset: 0,
          items: [],
        },
      },
    });

    const result = await tool.executeCore({
      query: 'late night food',
      count: 3,
      offset: 0,
    });

    expect(getFirstTextContent(result)).toBe('No results found for "late night food"');
    const structured = getMetaStructuredContent<LocalStructuredContent>(result);
    expect(structured).toEqual({
      query: 'late night food',
      count: 3,
      pageSize: 3,
      returnedCount: 0,
      offset: 0,
      items: [],
      webFallbackItems: [],
      fallbackToWeb: true,
      moreResultsAvailable: false,
    });
  });

  it('degrades gracefully when fallback web metadata is malformed', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      true,
    );

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'dim sum', more_results_available: false },
      locations: { results: [] },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    executeWebFallback.mockResolvedValue({
      content: [{ type: 'text' as const, text: 'fallback content' }],
      _meta: {
        structuredContent: {
          unexpected: true,
        },
      },
    });

    const result = await tool.executeCore({
      query: 'dim sum',
      count: 5,
      offset: 0,
    });

    expect(getFirstTextContent(result)).toBe('No results found for "dim sum"');
    const structured = getMetaStructuredContent<LocalStructuredContent>(result);
    expect(structured).toEqual({
      query: 'dim sum',
      count: 5,
      pageSize: 5,
      returnedCount: 0,
      offset: 0,
      items: [],
      webFallbackItems: [],
      fallbackToWeb: true,
      moreResultsAvailable: false,
    });
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('Invalid web fallback structured content for "dim sum"'),
      'warning',
    );
  });

  it('paginates location IDs, injects missing ids, and returns structured UI local items', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      true,
    );

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'coffee seattle', more_results_available: true },
      locations: {
        results: [{ id: 'loc-2' }],
      },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    mockBraveSearch.localPoiSearch.mockResolvedValue({
      type: 'local_pois',
      results: [
        {
          type: 'location_result',
          title: 'Cafe Prime',
          url: 'https://example.com/cafe-prime',
          description: 'Cafe',
          family_friendly: true,
          provider_url: 'https://maps.example.com/cafe-prime',
          postal_address: { displayAddress: '123 Pike St, Seattle, WA' },
          coordinates: [47.61, -122.33],
          contact: { telephone: '555-111-2222', email: 'hello@cafe.example' },
          price_range: '$$',
          rating: { ratingValue: 4.8, reviewCount: 210 },
          serves_cuisine: ['Coffee', 'Bakery'],
          opening_hours: {
            current_day: [
              { opens: '08:00', closes: '17:00', full_name: 'Monday', abbr_name: 'Mon' },
            ],
            days: [[{ opens: '08:00', closes: '17:00', full_name: 'Monday', abbr_name: 'Mon' }]],
          },
        },
      ],
    } as unknown as Awaited<ReturnType<BraveSearch['localPoiSearch']>>);

    mockBraveSearch.localDescriptionsSearch.mockResolvedValue({
      type: 'local_descriptions',
      results: [
        { type: 'local_description', id: 'loc-2', description: 'Great espresso and pastries.' },
      ],
    } as unknown as Awaited<ReturnType<BraveSearch['localDescriptionsSearch']>>);

    const result = await tool.executeCore({
      query: 'coffee seattle',
      count: 1,
      offset: 1,
    });

    expect(mockBraveSearch.webSearch).toHaveBeenCalledWith('coffee seattle', {
      count: 1,
      offset: 1,
      safesearch: SafeSearchLevel.Strict,
      result_filter: 'locations',
    });
    expect(mockBraveSearch.localPoiSearch).toHaveBeenCalledWith(['loc-2']);
    expect(mockBraveSearch.localDescriptionsSearch).toHaveBeenCalledWith(['loc-2']);
    const text = getFirstTextContent(result);
    expect(text).toContain('Found 1 local places for "coffee seattle".');
    expect(text).toContain('The widget displays the individual results');
    const structured = getMetaStructuredContent<LocalStructuredContent>(result);
    expect(structured.moreResultsAvailable).toBe(true);
    expect(structured.items[0]).toEqual({
      id: 'loc-2',
      name: 'Cafe Prime',
      address: '123 Pike St, Seattle, WA',
      coordinates: [47.61, -122.33],
      phone: '555-111-2222',
      email: 'hello@cafe.example',
      priceRange: '$$',
      rating: 4.8,
      reviewCount: 210,
      cuisine: ['Coffee', 'Bakery'],
      todayHours: '08:00 - 17:00',
      weeklyHours: 'Mon: 08:00-17:00',
      description: 'Great espresso and pastries.',
    });
    expect(log).toHaveBeenCalledWith(
      'Using 1 location IDs for "coffee seattle" (offset: 1)',
      'debug',
    );
  });

  it('does not paginate location ids twice when loading page 2', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      true,
    );

    mockBraveSearch.webSearch.mockImplementation(
      async (_query: string, options?: { offset?: number }) =>
        ({
          type: 'search',
          query: { original: 'coffee seattle', more_results_available: true },
          locations: {
            results:
              options?.offset === 1
                ? [{ id: 'loc-3' }, { id: 'loc-4' }]
                : [{ id: 'loc-1' }, { id: 'loc-2' }, { id: 'loc-3' }, { id: 'loc-4' }],
          },
        }) as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>,
    );

    mockBraveSearch.localPoiSearch.mockImplementation(
      async (ids: string[]) =>
        ({
          type: 'local_pois',
          results: ids.map(id => {
            if (id === 'loc-3') {
              return {
                type: 'location_result',
                title: 'Cafe Three',
                url: 'https://example.com/cafe-three',
                description: 'Cafe',
                family_friendly: true,
                provider_url: 'https://maps.example.com/cafe-three',
                postal_address: { displayAddress: '300 Pine St, Seattle, WA' },
                coordinates: [47.612, -122.338],
                contact: { telephone: '555-333-0000', email: 'three@cafe.example' },
                price_range: '$$',
                rating: { ratingValue: 4.6, reviewCount: 130 },
                serves_cuisine: ['Coffee', 'Pastries'],
                opening_hours: {
                  current_day: [
                    { opens: '07:00', closes: '16:00', full_name: 'Monday', abbr_name: 'Mon' },
                  ],
                  days: [
                    [{ opens: '07:00', closes: '16:00', full_name: 'Monday', abbr_name: 'Mon' }],
                  ],
                },
              };
            }

            return {
              type: 'location_result',
              title: 'Cafe Four',
              url: 'https://example.com/cafe-four',
              description: 'Cafe',
              family_friendly: true,
              provider_url: 'https://maps.example.com/cafe-four',
              postal_address: { displayAddress: '400 Pine St, Seattle, WA' },
              coordinates: [47.613, -122.339],
              contact: { telephone: '555-444-0000', email: 'four@cafe.example' },
              price_range: '$$$',
              rating: { ratingValue: 4.9, reviewCount: 90 },
              serves_cuisine: ['Coffee', 'Brunch'],
              opening_hours: {
                current_day: [
                  { opens: '08:00', closes: '17:00', full_name: 'Monday', abbr_name: 'Mon' },
                ],
                days: [
                  [{ opens: '08:00', closes: '17:00', full_name: 'Monday', abbr_name: 'Mon' }],
                ],
              },
            };
          }),
        }) as unknown as Awaited<ReturnType<BraveSearch['localPoiSearch']>>,
    );

    mockBraveSearch.localDescriptionsSearch.mockImplementation(
      async (ids: string[]) =>
        ({
          type: 'local_descriptions',
          results: ids.map(id => ({
            type: 'local_description',
            id,
            description:
              id === 'loc-3' ? 'Known for espresso drinks.' : 'Known for brunch specials.',
          })),
        }) as unknown as Awaited<ReturnType<BraveSearch['localDescriptionsSearch']>>,
    );

    const result = await tool.executeCore({
      query: 'coffee seattle',
      count: 2,
      offset: 1,
    });

    expect(mockBraveSearch.webSearch).toHaveBeenCalledWith('coffee seattle', {
      count: 2,
      offset: 1,
      safesearch: SafeSearchLevel.Strict,
      result_filter: 'locations',
    });
    expect(mockBraveSearch.localPoiSearch).toHaveBeenCalledWith(['loc-3', 'loc-4']);
    expect(mockBraveSearch.localDescriptionsSearch).toHaveBeenCalledWith(['loc-3', 'loc-4']);

    const text = getFirstTextContent(result);
    expect(text).toContain('Found 2 local places for "coffee seattle".');
    expect(text).toContain('The widget displays the individual results');

    const structured = getMetaStructuredContent<LocalStructuredContent>(result);
    expect(structured).toEqual({
      query: 'coffee seattle',
      count: 2,
      pageSize: 2,
      returnedCount: 2,
      offset: 1,
      moreResultsAvailable: true,
      items: [
        {
          id: 'loc-3',
          name: 'Cafe Three',
          address: '300 Pine St, Seattle, WA',
          coordinates: [47.612, -122.338],
          phone: '555-333-0000',
          email: 'three@cafe.example',
          priceRange: '$$',
          rating: 4.6,
          reviewCount: 130,
          cuisine: ['Coffee', 'Pastries'],
          todayHours: '07:00 - 16:00',
          weeklyHours: 'Mon: 07:00-16:00',
          description: 'Known for espresso drinks.',
        },
        {
          id: 'loc-4',
          name: 'Cafe Four',
          address: '400 Pine St, Seattle, WA',
          coordinates: [47.613, -122.339],
          phone: '555-444-0000',
          email: 'four@cafe.example',
          priceRange: '$$$',
          rating: 4.9,
          reviewCount: 90,
          cuisine: ['Coffee', 'Brunch'],
          todayHours: '08:00 - 17:00',
          weeklyHours: 'Mon: 08:00-17:00',
          description: 'Known for brunch specials.',
        },
      ],
    });
    expect(log).toHaveBeenCalledWith(
      'Using 2 location IDs for "coffee seattle" (offset: 1)',
      'debug',
    );
  });

  it('returns an empty local page instead of web fallback when a later page has no location ids', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      true,
    );

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'coffee seattle', more_results_available: false },
      locations: { results: [] },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    const result = await tool.executeCore({
      query: 'coffee seattle',
      count: 2,
      offset: 1,
    });

    expect(mockBraveSearch.webSearch).toHaveBeenCalledWith('coffee seattle', {
      count: 2,
      offset: 1,
      safesearch: SafeSearchLevel.Strict,
      result_filter: 'locations',
    });
    expect(executeWebFallback).not.toHaveBeenCalled();
    expect(mockBraveSearch.localPoiSearch).not.toHaveBeenCalled();
    expect(mockBraveSearch.localDescriptionsSearch).not.toHaveBeenCalled();
    expect(getFirstTextContent(result)).toBe('No local results found for "coffee seattle"');
    const structured = getMetaStructuredContent<LocalStructuredContent>(result);
    expect(structured).toEqual({
      query: 'coffee seattle',
      count: 2,
      pageSize: 2,
      returnedCount: 0,
      offset: 1,
      moreResultsAvailable: false,
      items: [],
    });
  });

  it('handles local description lookup failures and still returns structured POI results', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      false,
    );

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'library' },
      locations: { results: [{ id: 'loc-x' }] },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    mockBraveSearch.localPoiSearch.mockResolvedValue({
      type: 'local_pois',
      results: [
        {
          type: 'location_result',
          id: 'loc-x',
          title: 'City Library',
          url: 'https://example.com/library',
          description: 'Library',
          family_friendly: true,
          provider_url: 'https://maps.example.com/library',
          postal_address: { displayAddress: '1 Main St' },
        },
      ],
    } as unknown as Awaited<ReturnType<BraveSearch['localPoiSearch']>>);

    mockBraveSearch.localDescriptionsSearch.mockRejectedValue(
      new Error('descriptions unavailable'),
    );

    const result = await tool.executeCore({ query: 'library', count: 3, offset: 0 });

    const { items } = getStructuredContent<LocalStructuredContent>(result);
    expect(items).toEqual([{ id: 'loc-x', name: 'City Library', address: '1 Main St' }]);
    expect(log).toHaveBeenCalledWith('Error: descriptions unavailable', 'error');
  });

  it('returns no-local-results state when POI payload is empty', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      true,
    );

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'museum', more_results_available: true },
      locations: { results: [{ id: 'loc-m' }] },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    mockBraveSearch.localPoiSearch.mockResolvedValue({
      type: 'local_pois',
      results: [],
    } as unknown as Awaited<ReturnType<BraveSearch['localPoiSearch']>>);

    mockBraveSearch.localDescriptionsSearch.mockResolvedValue({
      type: 'local_descriptions',
      results: [],
    } as unknown as Awaited<ReturnType<BraveSearch['localDescriptionsSearch']>>);

    const result = await tool.executeCore({ query: 'museum', count: 5, offset: 1 });

    expect(getFirstTextContent(result)).toBe('No local results found for "museum"');
    const structured = getMetaStructuredContent<LocalStructuredContent>(result);
    expect(structured).toEqual({
      query: 'museum',
      count: 5,
      pageSize: 5,
      returnedCount: 0,
      offset: 1,
      moreResultsAvailable: true,
      items: [],
    });
  });

  it('returns structured error payload in UI mode when execute catches', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      true,
    );
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mockBraveSearch.webSearch.mockRejectedValue(new Error('local upstream failed'));
    const result = await tool.execute({ query: 'failure', count: 2, offset: 4 });

    expect(consoleSpy).toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: `Error in ${TOOL_NAMES.local}: local upstream failed` }],
      _meta: {
        structuredContent: {
          query: 'failure',
          count: 2,
          pageSize: 2,
          returnedCount: 0,
          offset: 4,
          items: [],
          error: 'local upstream failed',
        },
      },
    });
  });

  it(`returns a ${TOOL_NAMES.local} error when the web fallback throws`, async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const executeWebFallback = createWebFallbackStub();
    const tool = new BraveLocalSearchTool(
      log,
      mockBraveSearch as unknown as BraveSearch,
      executeWebFallback,
      true,
    );
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'pizza near me' },
      locations: { results: [] },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);
    executeWebFallback.mockRejectedValue(new Error('web fallback failed'));

    const result = await tool.execute({ query: 'pizza near me', count: 3, offset: 0 });

    expect(consoleSpy).toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: `Error in ${TOOL_NAMES.local}: web fallback failed` }],
      _meta: {
        structuredContent: {
          query: 'pizza near me',
          count: 3,
          pageSize: 3,
          returnedCount: 0,
          offset: 0,
          items: [],
          error: 'web fallback failed',
        },
      },
    });

    consoleSpy.mockRestore();
  });
});

describe('braveLocalSearchTool interceptors', () => {
  it('passes interceptors to executeTool with isFallback false on direct execute', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const capturedContexts: ToolInterceptorContext[] = [];
    const spyInterceptor: ToolInterceptor = {
      async before(ctx) {
        capturedContexts.push({ ...ctx });
      },
    };
    const tool = new BraveLocalSearchTool(
      vi.fn(),
      mockBraveSearch as unknown as BraveSearch,
      vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'fallback' }] }),
      false,
      [spyInterceptor],
    );

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'pizza near me' },
      locations: { results: [{ id: '1' }] },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    mockBraveSearch.localPoiSearch.mockResolvedValue({
      type: 'local_pois',
      results: [
        {
          id: '1',
          name: 'Pizza Place',
          address: { street_address: '1 Main St', city: 'Springfield', state: 'IL', country: 'US' },
          coordinates: { latitude: 0, longitude: 0 },
          phone: '',
          rating: { ratingValue: 4.5, ratingCount: 10 },
        },
      ],
    } as unknown as Awaited<ReturnType<BraveSearch['localPoiSearch']>>);

    mockBraveSearch.localDescriptionsSearch.mockResolvedValue({
      type: 'local_descriptions',
      results: [],
    } as unknown as Awaited<ReturnType<BraveSearch['localDescriptionsSearch']>>);

    await runWithRequestContext(
      createRequestContext({ transport: 'http', authSource: 'none' }, 'req-local-1'),
      () => tool.execute({ query: 'pizza near me', count: 1 }),
    );

    expect(capturedContexts).toHaveLength(1);
    expect(capturedContexts[0]?.toolName).toBe(TOOL_NAMES.local);
    expect(capturedContexts[0]?.isFallback).toBe(false);
    expect(capturedContexts[0]).toMatchObject({
      requestId: 'req-local-1',
      transport: 'http',
      authSource: 'none',
    });
  });
});
