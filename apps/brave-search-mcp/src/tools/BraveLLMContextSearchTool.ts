import type { CallToolResult } from '@modelcontextprotocol/server';
import type { BraveSearch, ContextThresholdMode } from 'brave-search';
import type { ToolInterceptor, ToolLogger } from './tool-helpers.js';
import { z } from 'zod';
import { TOOL_NAMES } from '../tool-catalog.js';
import {
  buildSearchToolResult,
  buildToolErrorResult,
  executeTool,
  justificationInputSchema,
} from './tool-helpers.js';

const COMPACT_DEFAULTS = {
  count: 8,
  maximumNumberOfUrls: 8,
  maximumNumberOfTokens: 2048,
  maximumNumberOfSnippets: 16,
  maximumNumberOfTokensPerUrl: 512,
  maximumNumberOfSnippetsPerUrl: 2,
  maxSnippetChars: 400,
  maxOutputChars: 8000,
  contextThresholdMode: 'balanced' as ContextThresholdMode,
};

const boilerplateSignals = [
  'table of contents',
  'related posts',
  'related videos',
  'recommended video',
  'share on facebook',
  'tweet on twitter',
  'pin on pinterest',
  'terms and privacy policy',
  'privacy policy',
  'home »',
  'sources:',
];

const llmContextSearchInputSchema = z.object({
  query: z.string().max(400).describe('The search query. Maximum 400 characters and 50 words.'),
  url: z
    .url()
    .optional()
    .describe(
      'Optional URL to target. When provided, the tool retrieves context for that URL and only returns snippets from that exact URL.',
    ),
  count: z
    .number()
    .min(1)
    .max(50)
    .default(COMPACT_DEFAULTS.count)
    .optional()
    .describe(
      `The maximum number of search results considered. Minimum 1, maximum 50. Default ${COMPACT_DEFAULTS.count} in compact mode, up to 50 in full mode.`,
    ),
  maximumNumberOfUrls: z
    .number()
    .min(1)
    .max(50)
    .default(COMPACT_DEFAULTS.maximumNumberOfUrls)
    .optional()
    .describe(
      `The maximum number of URLs to include in the response. Minimum 1, maximum 50. Default ${COMPACT_DEFAULTS.maximumNumberOfUrls} in compact mode, up to 50 in full mode.`,
    ),
  maximumNumberOfTokens: z
    .number()
    .min(1024)
    .max(32768)
    .default(COMPACT_DEFAULTS.maximumNumberOfTokens)
    .optional()
    .describe(
      `The approximate maximum number of tokens in the returned context. Minimum 1024, maximum 32768. Default ${COMPACT_DEFAULTS.maximumNumberOfTokens} in compact mode, up to 32768 in full mode.`,
    ),
  maximumNumberOfSnippets: z
    .number()
    .min(1)
    .max(100)
    .default(COMPACT_DEFAULTS.maximumNumberOfSnippets)
    .optional()
    .describe(
      `The maximum number of snippets across all URLs. Minimum 1, maximum 100. Default ${COMPACT_DEFAULTS.maximumNumberOfSnippets} in compact mode, up to 100 in full mode.`,
    ),
  maximumNumberOfTokensPerUrl: z
    .number()
    .min(512)
    .max(8192)
    .default(COMPACT_DEFAULTS.maximumNumberOfTokensPerUrl)
    .optional()
    .describe(
      `The maximum number of tokens per URL. Minimum 512, maximum 8192. Default ${COMPACT_DEFAULTS.maximumNumberOfTokensPerUrl} in compact mode, up to 8192 in full mode.`,
    ),
  maximumNumberOfSnippetsPerUrl: z
    .number()
    .min(1)
    .max(100)
    .default(COMPACT_DEFAULTS.maximumNumberOfSnippetsPerUrl)
    .optional()
    .describe(
      `The maximum number of snippets per URL. Minimum 1, maximum 100. Default ${COMPACT_DEFAULTS.maximumNumberOfSnippetsPerUrl} in compact mode, up to 100 in full mode.`,
    ),
  responseMode: z
    .enum(['compact', 'full'])
    .default('compact')
    .optional()
    .describe(
      "compact applies Brave's balanced relevance filtering plus local snippet filtering/truncation. full disables Brave's relevance filtering and returns raw snippets without local filtering or truncation.",
    ),
  maxSnippetChars: z
    .number()
    .int()
    .min(80)
    .max(4000)
    .default(COMPACT_DEFAULTS.maxSnippetChars)
    .optional()
    .describe(
      `Maximum characters per snippet in compact mode. Default ${COMPACT_DEFAULTS.maxSnippetChars}.`,
    ),
  maxOutputChars: z
    .number()
    .int()
    .min(1000)
    .max(100000)
    .default(COMPACT_DEFAULTS.maxOutputChars)
    .optional()
    .describe(
      `Approximate maximum serialized response size in compact mode. Default ${COMPACT_DEFAULTS.maxOutputChars}.`,
    ),
  justification: justificationInputSchema,
});

export type BraveLLMContextSearchInput = z.infer<typeof llmContextSearchInputSchema>;

const contextSourceSchema = z.object({
  title: z.string(),
  url: z.string(),
  age: z.string().optional(),
  snippets: z
    .array(z.json())
    .describe('Extracted snippets. Full mode may include parsed JSON values.'),
});

const llmContextSearchOutputSchema = z.object({
  items: z.array(contextSourceSchema),
});

export class BraveLLMContextSearchTool {
  public readonly name = TOOL_NAMES.llmContext;
  public readonly description =
    'Best for questions that require reading and synthesizing web page content, ' +
    'such as "how does X work", "explain Y in detail", or "what are the tradeoffs of Z". ' +
    'Returns extracted text from web pages rather than just titles and descriptions. ' +
    'Also useful for extracting text from a specific URL. ' +
    `Not needed for simple factual lookups — use ${TOOL_NAMES.web} for those.`;

  public readonly inputSchema = llmContextSearchInputSchema;
  public readonly outputSchema = llmContextSearchOutputSchema;

  constructor(
    private logMessage: ToolLogger,
    private braveSearch: BraveSearch,
    private isUI: boolean = false,
    private interceptors: readonly ToolInterceptor[] = [],
  ) {}

  public async execute(
    input: z.infer<typeof llmContextSearchInputSchema>,
  ): Promise<CallToolResult> {
    return executeTool({
      toolName: this.name,
      input,
      outputSchema: this.outputSchema,
      executeCore: value => this.executeCore(value),
      buildErrorResult: (_value, error) => buildToolErrorResult(this.name, error),
      interceptors: this.interceptors,
    });
  }

  private buildNoContextResult(query: string, url?: string): CallToolResult {
    this.logMessage(
      url
        ? `No LLM context snippets found for URL "${url}" with query "${query}"`
        : `No LLM context results found for "${query}"`,
      'info',
    );
    return buildSearchToolResult({ items: [] });
  }

  public async executeCore(
    input: z.infer<typeof llmContextSearchInputSchema>,
  ): Promise<CallToolResult> {
    const {
      query,
      url,
      count,
      maximumNumberOfUrls,
      maximumNumberOfTokens,
      maximumNumberOfSnippets,
      maximumNumberOfTokensPerUrl,
      maximumNumberOfSnippetsPerUrl,
      responseMode,
      maxSnippetChars,
      maxOutputChars,
    } = input;

    const isCompact = responseMode !== 'full';
    const effectiveCount = isCompact
      ? Math.min(count ?? COMPACT_DEFAULTS.count, COMPACT_DEFAULTS.count)
      : count;
    const effectiveMaximumNumberOfUrls = isCompact
      ? Math.min(
          maximumNumberOfUrls ?? COMPACT_DEFAULTS.maximumNumberOfUrls,
          COMPACT_DEFAULTS.maximumNumberOfUrls,
        )
      : maximumNumberOfUrls;
    const effectiveMaximumNumberOfTokens = isCompact
      ? Math.min(
          maximumNumberOfTokens ?? COMPACT_DEFAULTS.maximumNumberOfTokens,
          COMPACT_DEFAULTS.maximumNumberOfTokens,
        )
      : maximumNumberOfTokens;
    const effectiveMaximumNumberOfSnippets = isCompact
      ? Math.min(
          maximumNumberOfSnippets ?? COMPACT_DEFAULTS.maximumNumberOfSnippets,
          COMPACT_DEFAULTS.maximumNumberOfSnippets,
        )
      : maximumNumberOfSnippets;
    const effectiveMaximumNumberOfTokensPerUrl = isCompact
      ? Math.min(
          maximumNumberOfTokensPerUrl ?? COMPACT_DEFAULTS.maximumNumberOfTokensPerUrl,
          COMPACT_DEFAULTS.maximumNumberOfTokensPerUrl,
        )
      : maximumNumberOfTokensPerUrl;
    const effectiveMaximumNumberOfSnippetsPerUrl = isCompact
      ? Math.min(
          maximumNumberOfSnippetsPerUrl ?? COMPACT_DEFAULTS.maximumNumberOfSnippetsPerUrl,
          COMPACT_DEFAULTS.maximumNumberOfSnippetsPerUrl,
        )
      : maximumNumberOfSnippetsPerUrl;
    const retrievalQuery = url ?? query;

    const results = await this.braveSearch.llmContextSearch(retrievalQuery, {
      count: effectiveCount,
      maximum_number_of_urls: effectiveMaximumNumberOfUrls,
      maximum_number_of_tokens: effectiveMaximumNumberOfTokens,
      maximum_number_of_snippets: effectiveMaximumNumberOfSnippets,
      maximum_number_of_tokens_per_url: effectiveMaximumNumberOfTokensPerUrl,
      maximum_number_of_snippets_per_url: effectiveMaximumNumberOfSnippetsPerUrl,
      context_threshold_mode: isCompact ? COMPACT_DEFAULTS.contextThresholdMode : 'disabled',
    });

    const genericItems = url
      ? (results.grounding?.generic ?? []).filter(item => item.url === url)
      : (results.grounding?.generic ?? []);

    if (genericItems.length === 0) return this.buildNoContextResult(query, url);

    if (!isCompact) {
      const items = genericItems.map(item => {
        const sourceUrl = item.url ?? '';
        const age = results.sources?.[sourceUrl]?.age?.[0];
        const snippets = (item.snippets ?? []).map(snippet => {
          const trimmed = snippet.trim();
          try {
            return JSON.parse(trimmed, (_key, value) =>
              typeof value === 'number' && !Number.isFinite(value) ? null : value,
            );
          } catch {
            return trimmed;
          }
        });
        return { title: item.title ?? '', url: sourceUrl, ...(age ? { age } : {}), snippets };
      });
      return buildSearchToolResult({ items });
    }

    const outputLimit = maxOutputChars ?? COMPACT_DEFAULTS.maxOutputChars;
    const snippetCharLimit = maxSnippetChars ?? COMPACT_DEFAULTS.maxSnippetChars;
    const queryTerms = this.extractQueryTerms(query);
    const items: z.infer<typeof contextSourceSchema>[] = [];
    let outputChars = JSON.stringify({ items: [] }).length;
    let totalSnippetCount = 0;
    const globalSnippetLimit =
      effectiveMaximumNumberOfSnippets ?? COMPACT_DEFAULTS.maximumNumberOfSnippets;
    const perUrlSnippetLimit =
      effectiveMaximumNumberOfSnippetsPerUrl ?? COMPACT_DEFAULTS.maximumNumberOfSnippetsPerUrl;

    for (const item of genericItems) {
      if (totalSnippetCount >= globalSnippetLimit) break;

      const sourceUrl = item.url ?? '';
      const source = results.sources?.[sourceUrl];
      const age = source?.age?.[0];
      const cleanedSnippets = this.compactSnippets(
        item.snippets ?? [],
        queryTerms,
        snippetCharLimit,
        perUrlSnippetLimit,
      );
      if (cleanedSnippets.length === 0) continue;

      const allowedSnippetCount = globalSnippetLimit - totalSnippetCount;
      const snippets: string[] = [];
      const contextSource = {
        title: item.title ?? '',
        url: sourceUrl,
        ...(age ? { age } : {}),
        snippets,
      };
      const delimiterLength = items.length > 0 ? 1 : 0;
      let sourceLength = 0;

      for (const snippet of cleanedSnippets.slice(0, allowedSnippetCount)) {
        const candidateLength = JSON.stringify({
          ...contextSource,
          snippets: [...snippets, snippet],
        }).length;
        if (outputChars + delimiterLength + candidateLength > outputLimit) break;
        snippets.push(snippet);
        sourceLength = candidateLength;
      }

      if (snippets.length === 0) break;

      items.push(contextSource);
      outputChars += delimiterLength + sourceLength;
      totalSnippetCount += snippets.length;
    }

    if (items.length === 0) return this.buildNoContextResult(query, url);

    return buildSearchToolResult({ items });
  }

  private compactSnippets(
    rawSnippets: string[],
    queryTerms: string[],
    maxSnippetChars: number,
    maxPerUrl: number,
  ): string[] {
    const normalizedSeen = new Set<string>();
    const candidates: Array<{ value: string; score: number }> = [];

    for (const rawSnippet of rawSnippets) {
      const sanitized = this.sanitizeSnippet(rawSnippet);
      if (!sanitized) continue;
      if (this.isLikelyStructuredData(sanitized)) continue;
      if (this.isLikelyBoilerplate(sanitized)) continue;

      const normalized = this.normalizeSnippet(sanitized);
      if (!normalized || normalizedSeen.has(normalized)) continue;
      normalizedSeen.add(normalized);

      candidates.push({
        value: this.truncateSnippet(sanitized, maxSnippetChars),
        score: this.scoreSnippet(sanitized, queryTerms),
      });
    }

    candidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.value.length - a.value.length;
    });

    const selected: string[] = [];
    for (const candidate of candidates) {
      if (selected.some(existing => this.areNearDuplicates(existing, candidate.value))) continue;
      selected.push(candidate.value);
      if (selected.length >= maxPerUrl) break;
    }

    return selected;
  }

  private sanitizeSnippet(snippet: string): string {
    return snippet
      .trim()
      .replace(/\*\[Image:[^\]]*\]\*/gi, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private isLikelyStructuredData(snippet: string): boolean {
    const trimmed = snippet.trim();
    const lower = trimmed.toLowerCase();
    if (lower.includes('"@graph"') || lower.includes('"@context"') || lower.includes('"@type"'))
      return true;
    if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length > 160) return true;
    return false;
  }

  private isLikelyBoilerplate(snippet: string): boolean {
    const lower = snippet.toLowerCase();
    return boilerplateSignals.some(signal => lower.includes(signal));
  }

  private extractQueryTerms(query: string): string[] {
    return [
      ...new Set(
        query
          .toLowerCase()
          .split(/\W+/)
          .map(s => s.trim())
          .filter(s => s.length >= 3),
      ),
    ];
  }

  private scoreSnippet(snippet: string, queryTerms: string[]): number {
    const lower = snippet.toLowerCase();
    const overlap = queryTerms.reduce((score, term) => score + (lower.includes(term) ? 1 : 0), 0);
    const lengthBonus = Math.min(snippet.length, 300) / 1000;
    return overlap + lengthBonus;
  }

  private normalizeSnippet(snippet: string): string {
    return snippet
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private areNearDuplicates(a: string, b: string): boolean {
    const left = this.normalizeSnippet(a);
    const right = this.normalizeSnippet(b);
    if (!left || !right) return false;
    if (left === right) return true;
    if (Math.min(left.length, right.length) < 80) return false;
    return left.includes(right) || right.includes(left);
  }

  private truncateSnippet(snippet: string, maxSnippetChars: number): string {
    if (snippet.length <= maxSnippetChars) return snippet;
    return `${snippet.slice(0, maxSnippetChars - 3).trimEnd()}...`;
  }
}
