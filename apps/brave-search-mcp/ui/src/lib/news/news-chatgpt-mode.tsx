/**
 * News Search - ChatGPT mode with pagination and context selection support
 * Uses custom useOpenAiGlobal hook for reactive updates
 */
import type { NewsSearchAppProps } from './NewsSearchApp';
import type { ContextArticle, NewsSearchData } from './types';
import { useCallback, useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { useOpenAiAppTheme } from '../../hooks/useAppTheme';
import {
  extractToolStructuredContent,
  useChatGptBridge,
  useChatGptSearchData,
} from '../../hooks/useChatGptBridge';
import NewsSearchApp from './NewsSearchApp';

/**
 * ChatGPT mode wrapper with context selection support
 */
export default function NewsChatGPTMode() {
  useOpenAiAppTheme();

  const { toolInput, query, data: initialData } = useChatGptSearchData<NewsSearchData>();
  const justification = toolInput?.justification;
  const freshness = toolInput?.freshness;

  const [contextArticles, setContextArticles] = useState<ContextArticle[]>([]);
  const {
    displayMode,
    hostContext,
    openLink,
    requestDisplayMode,
    noopLog,
    canCallTool,
    canSetWidgetState,
    callTool,
    setWidgetState,
    currentData,
    isLoading,
    setIsLoading,
    setPagedOutput,
  } = useChatGptBridge<NewsSearchData>({
    toolInputQuery: query,
    initialData,
  });

  // Pagination handler - calls the news search tool with new offset
  const handleLoadPage = useCallback(
    async (offset: number) => {
      if (!currentData) return;

      setIsLoading(true);
      try {
        const result = await callTool(TOOL_NAMES.news, {
          query: currentData.query,
          count: currentData.pageSize ?? currentData.count ?? 10,
          offset,
          ...(typeof justification === 'string' ? { justification } : {}),
          ...(typeof freshness === 'string' ? { freshness } : {}),
        });
        const newData = extractToolStructuredContent<NewsSearchData>(result);

        if (newData) {
          setPagedOutput(newData);
        }
      } catch (err) {
        console.error('Failed to load page:', err);
      } finally {
        setIsLoading(false);
      }
    },
    [callTool, currentData, freshness, justification, setIsLoading, setPagedOutput],
  );

  // Context selection handler - updates widgetState for model access
  const handleContextChange = useCallback(
    (articles: ContextArticle[]) => {
      setContextArticles(articles);

      // Expose selected articles to the model via widgetState
      setWidgetState({
        modelContent: {
          selectedArticles: articles.map((a, idx) => ({
            index: idx + 1,
            title: a.title,
            source: a.source,
            age: a.age,
            url: a.url,
          })),
          count: articles.length,
        },
      });
    },
    [setWidgetState],
  );

  // Derive initial loading state: tool invoked (has input) but no result yet
  const hasData = Boolean(currentData);
  const isInitialLoading = toolInput !== null && !hasData;
  const loadingQuery = query;

  const props: NewsSearchAppProps = {
    toolInputs: null,
    toolInputsPartial: null,
    toolResult: currentData ? { structuredContent: currentData } : null,
    hostContext,
    openLink,
    sendLog: noopLog,
    displayMode: displayMode ?? 'inline',
    requestDisplayMode,
    onLoadPage: canCallTool ? handleLoadPage : undefined,
    isLoading,
    isInitialLoading,
    loadingQuery,
    contextArticles,
    onContextChange: canSetWidgetState ? handleContextChange : undefined,
  };

  return <NewsSearchApp {...props} />;
}
