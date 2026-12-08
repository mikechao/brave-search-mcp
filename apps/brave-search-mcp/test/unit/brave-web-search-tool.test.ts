import type { BraveSearch } from 'brave-search';
import { SafeSearchLevel } from 'brave-search';
import { describe, expect, it, vi } from 'vitest';
import { TOOL_NAMES } from '../../src/tool-catalog.js';
import { BraveWebSearchTool } from '../../src/tools/BraveWebSearchTool.js';
import { createMockBraveSearch } from '../mocks/index.js';
import {
  getFirstTextContent,
  getMetaStructuredContent,
  getStructuredContent,
} from './tool-result-helpers.js';

interface WebStructuredContent {
  query: string;
  count: number;
  pageSize?: number;
  returnedCount?: number;
  offset?: number;
  moreResultsAvailable?: boolean;
  items: Array<{
    title: string;
    url: string;
    description: string;
    domain: string;
    favicon?: string;
    age?: string;
    thumbnail?: { src: string; height?: number; width?: number };
  }>;
  error?: string;
}

function createLogStub() {
  return vi.fn();
}

describe('braveWebSearchTool', () => {
  it('forwards strict safesearch and returns structured results', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const tool = new BraveWebSearchTool(log, mockBraveSearch as unknown as BraveSearch, false);

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'typescript patterns' },
      web: {
        type: 'search',
        results: [
          {
            type: 'search_result',
            subtype: 'generic',
            title: 'Result A',
            url: 'https://example.com/a',
            description: 'Alpha result',
            family_friendly: true,
            meta_url: {
              netloc: 'example.com',
              hostname: 'example.com',
              favicon: 'https://example.com/favicon.ico',
            },
          },
          {
            type: 'search_result',
            subtype: 'generic',
            title: 'Result B',
            url: 'https://example.com/b',
            description: 'Beta result',
            family_friendly: true,
            meta_url: {
              hostname: 'docs.example.com',
            },
          },
        ],
      },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    const result = await tool.executeCore({
      query: 'typescript patterns',
      count: 6,
      offset: 1,
      freshness: 'pm',
    });

    expect(mockBraveSearch.webSearch).toHaveBeenCalledWith('typescript patterns', {
      count: 6,
      offset: 1,
      safesearch: SafeSearchLevel.Strict,
      freshness: 'pm',
    });
    const { items } = getStructuredContent<WebStructuredContent>(result);
    expect(items).toMatchObject([
      { title: 'Result A', url: 'https://example.com/a' },
      { title: 'Result B', description: 'Beta result' },
    ]);
  });

  it('returns UI guidance text and structured metadata', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const tool = new BraveWebSearchTool(log, mockBraveSearch as unknown as BraveSearch, true);

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'open source', more_results_available: false },
      web: {
        type: 'search',
        results: [
          {
            type: 'search_result',
            subtype: 'generic',
            title: 'OSS Home',
            url: 'https://oss.example.com',
            description: 'Open source portal',
            family_friendly: true,
            age: '1 day ago',
            meta_url: {
              netloc: 'oss.example.com',
              favicon: 'https://oss.example.com/favicon.ico',
            },
            thumbnail: {
              src: 'https://oss.example.com/thumb.jpg',
              width: 120,
              height: 80,
            },
          },
        ],
      },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    const result = await tool.executeCore({ query: 'open source', count: 10, offset: 0 });

    const text = getFirstTextContent(result);
    expect(text).toContain('Found 1 web results for "open source".');
    expect(text).toContain('The widget displays the individual results');
    expect(text).toContain(
      'If the widget shows Send to chat, ask them to click it and send the draft.',
    );
    const structured = getMetaStructuredContent<WebStructuredContent>(result);
    expect(structured).toEqual({
      query: 'open source',
      offset: 0,
      count: 10,
      pageSize: 10,
      returnedCount: 1,
      moreResultsAvailable: false,
      items: [
        {
          title: 'OSS Home',
          url: 'https://oss.example.com',
          description: 'Open source portal',
          domain: 'oss.example.com',
          favicon: 'https://oss.example.com/favicon.ico',
          age: '1 day ago',
          thumbnail: {
            src: 'https://oss.example.com/thumb.jpg',
            height: 80,
            width: 120,
          },
        },
      ],
    });
  });

  it('returns no-results response and logs in UI mode', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const tool = new BraveWebSearchTool(log, mockBraveSearch as unknown as BraveSearch, true);

    mockBraveSearch.webSearch.mockResolvedValue({
      type: 'search',
      query: { original: 'none', more_results_available: false },
      web: {
        type: 'search',
        results: [],
      },
    } as unknown as Awaited<ReturnType<BraveSearch['webSearch']>>);

    const result = await tool.executeCore({ query: 'none', count: 5, offset: 2 });

    expect(getFirstTextContent(result)).toBe('No results found for "none"');
    const structured = getMetaStructuredContent<WebStructuredContent>(result);
    expect(structured).toEqual({
      query: 'none',
      offset: 2,
      count: 5,
      pageSize: 5,
      returnedCount: 0,
      moreResultsAvailable: false,
      items: [],
    });
    expect(log).toHaveBeenCalledWith('No results found for "none"', 'info');
  });

  it('returns structured error payload in UI mode when execute catches', async () => {
    const mockBraveSearch = createMockBraveSearch();
    const log = createLogStub();
    const tool = new BraveWebSearchTool(log, mockBraveSearch as unknown as BraveSearch, true);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mockBraveSearch.webSearch.mockRejectedValue(new Error('web upstream failed'));
    const result = await tool.execute({ query: 'failure', count: 3 });

    expect(consoleSpy).toHaveBeenCalled();
    expect(result).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: `Error in ${TOOL_NAMES.web}: web upstream failed` }],
      _meta: {
        structuredContent: {
          query: 'failure',
          count: 3,
          pageSize: 3,
          returnedCount: 0,
          moreResultsAvailable: false,
          items: [],
          error: 'web upstream failed',
        },
      },
    });
  });
});
