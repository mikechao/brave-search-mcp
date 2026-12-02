/**
 * News Search - MCP App mode with pagination and context selection support
 */
import type { DisplayMode, ToolResult } from '../../widget-props';
import type { NewsSearchAppProps } from './NewsSearchApp';
import type { ContextArticle, NewsSearchData } from './types';
import { useCallback, useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { useMcpApp } from '../../hooks/useMcpApp';
import NewsSearchApp from './NewsSearchApp';

interface NewsToolInput extends Record<string, unknown> {
  query?: string;
  count?: number;
  offset?: number;
}

interface PaginationState {
  search: { inputs: NewsToolInput | null; result: ToolResult | null };
  page?: ToolResult;
  isLoading?: boolean;
  awaitingResult?: boolean;
}

const APP_INFO = { name: 'Brave News Search', version: '1.0.0' };
const APP_CAPABILITIES = {
  availableDisplayModes: ['inline', 'fullscreen', 'pip'] as DisplayMode[],
};

function getStructuredContent(result: ToolResult | null): NewsSearchData | null {
  const content = (result?._meta?.structuredContent ?? result?.structuredContent) as
    | NewsSearchData
    | undefined;
  return content ?? null;
}

/**
 * MCP App mode wrapper
 */
export default function NewsMcpAppMode() {
  const {
    app,
    error,
    toolInputs,
    toolInputsPartial,
    toolResult,
    hostContext,
    callServerTool,
    sendMessage,
    openLink,
    sendLog,
    requestDisplayMode,
  } = useMcpApp<NewsToolInput>({ appInfo: APP_INFO, capabilities: APP_CAPABILITIES });
  const [pagination, setPagination] = useState<PaginationState>(() => ({
    search: { inputs: toolInputs, result: toolResult },
  }));
  const [contextArticles, setContextArticles] = useState<ContextArticle[]>([]);
  const { search } = pagination;
  if (search.inputs !== toolInputs || search.result !== toolResult) {
    setPagination({
      search: { inputs: toolInputs, result: toolResult },
      awaitingResult: search.result === toolResult,
    });
  }
  const currentQuery = toolInputs?.query ?? null;
  const hostData = getStructuredContent(toolResult);
  const currentResult = pagination.awaitingResult
    ? null
    : (pagination.page ??
      (currentQuery === null || hostData?.query === currentQuery ? toolResult : null));
  const currentData = getStructuredContent(currentResult);

  const justification = toolInputs?.justification;
  const freshness = toolInputs?.freshness;

  const handleLoadPage = useCallback(
    async (offset: number) => {
      if (!currentData) return;

      setPagination(current =>
        current.search === search ? { ...current, isLoading: true } : current,
      );
      try {
        const result = await callServerTool({
          name: TOOL_NAMES.news,
          arguments: {
            query: currentData.query,
            count: currentData.pageSize ?? currentData.count ?? 10,
            offset,
            ...(typeof justification === 'string' ? { justification } : {}),
            ...(typeof freshness === 'string' ? { freshness } : {}),
          },
        });
        setPagination(current =>
          current.search === search ? { ...current, page: result } : current,
        );
      } catch (err) {
        console.error('Failed to load page:', err);
      } finally {
        setPagination(current =>
          current.search === search ? { ...current, isLoading: false } : current,
        );
      }
    },
    [callServerTool, currentData, freshness, justification, search],
  );

  const handleContextChange = useCallback(
    (articles: ContextArticle[]) => {
      setContextArticles(articles);

      if (app) {
        const contentText =
          articles.length > 0
            ? articles
                .map(
                  (article, index) =>
                    `${index + 1}: Title: ${article.title}\nURL: ${article.url}\nAge: ${article.age}\nSource: ${article.source}`,
                )
                .join('\n\n')
            : 'No articles selected.';

        app
          .updateModelContext({
            content: [{ type: 'text', text: contentText }],
          })
          .catch(err => console.error('Failed to update model context:', err));
      }
    },
    [app],
  );

  if (error) {
    return (
      <div className="error">
        Error:
        {error.message}
      </div>
    );
  }
  if (!app) return <div className="loading">Connecting...</div>;

  const props: NewsSearchAppProps = {
    toolInputs,
    toolInputsPartial,
    toolResult: currentResult,
    hostContext,
    callServerTool,
    sendMessage,
    openLink,
    sendLog,
    displayMode: hostContext?.displayMode ?? 'inline',
    requestDisplayMode,
    onLoadPage: handleLoadPage,
    isLoading: pagination.isLoading ?? false,
    isInitialLoading: toolInputs !== null && currentResult === null,
    loadingQuery: toolInputs?.query,
    contextArticles,
    onContextChange: handleContextChange,
  };

  return <NewsSearchApp {...props} />;
}
