import type { CallToolResult } from '@modelcontextprotocol/server';
import type { BraveSearch } from 'brave-search';
import type { UiToolSpecConfig } from '../ui-config.js';
import type { ToolInterceptor, ToolLogger } from './tool-helpers.js';
import { SafeSearchLevel } from 'brave-search';
import { z } from 'zod';
import { TOOL_NAMES } from '../tool-catalog.js';
import { OPENAI_CDN_RESOURCE_DOMAIN } from '../ui-config.js';
import {
  buildSearchToolResult,
  buildToolErrorResult,
  executeTool,
  getErrorMessage,
  justificationInputSchema,
} from './tool-helpers.js';

const imageSearchInputSchema = z.object({
  query: z.string().describe('The term to search the internet for images of'),
  count: z
    .number()
    .min(1)
    .max(50)
    .optional()
    .default(10)
    .describe('The number of images to search for, minimum 1, maximum 50'),
  justification: justificationInputSchema,
});

export type BraveImageSearchInput = z.infer<typeof imageSearchInputSchema>;

const imageSearchItemSchema = z.object({
  title: z.string(),
  pageUrl: z.string(),
  imageUrl: z.string(),
  source: z.string(),
  confidence: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
});

export const imageSearchOutputSchema = z.object({
  query: z.string(),
  count: z.number(),
  items: z.array(imageSearchItemSchema),
  error: z.string().optional(),
});

export type BraveImageSearchItem = z.infer<typeof imageSearchItemSchema>;
export type BraveImageSearchStructuredContent = z.infer<typeof imageSearchOutputSchema>;

export class BraveImageSearchTool {
  public readonly name = TOOL_NAMES.image;
  public readonly description =
    'A tool for searching the web for images using the Brave Search API.';
  public readonly inputSchema = imageSearchInputSchema;
  public readonly outputSchema = imageSearchOutputSchema;

  public readonly uiSpec: UiToolSpecConfig = {
    mcpAppResourceUri: 'ui://brave-image-search/mcp-app.html',
    chatgptResourceUri: 'ui://brave-image-search/chatgpt-widget.html',
    title: 'Brave Image Search',
    mcpApp: {
      description: 'Brave Image Search UI (MCP-APP)',
      bundlePath: 'src/lib/image/mcp-app.html',
      csp: {
        connectDomains: ['https://imgs.search.brave.com'],
        resourceDomains: ['https://imgs.search.brave.com', OPENAI_CDN_RESOURCE_DOMAIN],
      },
    },
    chatgptWidget: {
      registrationName: 'brave-image-search-chatgpt',
      description: 'Brave Image Search Widget (ChatGPT)',
      bundlePath: 'src/lib/image/chatgpt-app.html',
      csp: {
        connect_domains: ['https://imgs.search.brave.com'],
        resource_domains: ['https://imgs.search.brave.com', OPENAI_CDN_RESOURCE_DOMAIN],
      },
    },
    toolMeta: {
      invokingText: 'Searching for images…',
      invokedText: 'Images found.',
    },
  };

  constructor(
    private logMessage: ToolLogger,
    private braveSearch: BraveSearch,
    private isUI: boolean = false,
    private interceptors: readonly ToolInterceptor[] = [],
  ) {}

  public async execute(input: z.infer<typeof imageSearchInputSchema>): Promise<CallToolResult> {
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
            ? {
                query: value.query,
                count: 0,
                items: [],
                error: getErrorMessage(error),
              }
            : undefined,
        ),
      interceptors: this.interceptors,
    });
  }

  public async executeCore(input: z.infer<typeof imageSearchInputSchema>): Promise<CallToolResult> {
    const { query, count } = input;
    this.logMessage(`Searching for images of "${query}" with count ${count}`, 'debug');

    const imageResults = await this.braveSearch.imageSearch(query, {
      count,
      safesearch: SafeSearchLevel.Strict,
    });
    if (!imageResults.results || imageResults.results.length === 0) {
      this.logMessage(`No image results found for "${query}"`, 'info');
      return buildSearchToolResult(
        { query, count: 0, items: [] },
        this.isUI ? `No image results found for "${query}"` : undefined,
      );
    }
    this.logMessage(`Found ${imageResults.results.length} images for "${query}"`, 'debug');
    const imageItems: BraveImageSearchItem[] = [];
    for (const result of imageResults.results) {
      // Use thumbnail.src (proxied through imgs.search.brave.com) for CSP compatibility
      const thumbnail = result.thumbnail;
      const pageUrl = result.url;
      if (!thumbnail?.src || !pageUrl) continue;

      imageItems.push({
        title: result.title ?? '',
        pageUrl,
        imageUrl: thumbnail.src,
        source: result.source ?? '',
        confidence: result.confidence ?? undefined,
        width: thumbnail.width ?? undefined,
        height: thumbnail.height ?? undefined,
      });
    }
    const widgetText = this.isUI
      ? `Found ${imageItems.length} image results for "${query}". ` +
        'IMPORTANT: You CANNOT see the image titles, sources, URLs, metadata, or pixel contents. ' +
        'The user sees an image widget, but you have NO information about the individual results. ' +
        'Do NOT claim to recognize, describe, or analyze any image from this result set. ' +
        'Simply tell the user the images are displayed in the widget and wait for them to share details. ' +
        'Tell the user to click the + icon on any image to add it to the conversation, ' +
        'then you will be able to discuss that specific image.'
      : undefined;
    return buildSearchToolResult(
      { query, count: imageItems.length, items: imageItems },
      widgetText,
    );
  }
}
