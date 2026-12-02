import type { ContextResult, WebSearchData } from './types';
/**
 * Web Search - ChatGPT mode with pagination and context selection support
 * Uses custom useOpenAiGlobal hook for reactive updates
 */
import type { WebSearchAppProps } from './WebSearchApp';
import { useCallback, useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { useOpenAiAppTheme } from '../../hooks/useAppTheme';
import {
  extractToolStructuredContent,
  useChatGptBridge,
  useChatGptSearchData,
} from '../../hooks/useChatGptBridge';
import WebSearchApp from './WebSearchApp';

/**
 * ChatGPT mode wrapper with context selection support
 */
export default function WebChatGPTMode() {
  useOpenAiAppTheme();

  const { toolInput, query, data: initialData } = useChatGptSearchData<WebSearchData>();
  const justification = toolInput?.justification;
  const freshness = toolInput?.freshness;

  const [contextResults, setContextResults] = useState<ContextResult[]>([]);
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
  } = useChatGptBridge<WebSearchData>({
    toolInputQuery: query,
    initialData,
  });

  // Pagination handler - calls the web search tool with new offset
  const handleLoadPage = useCallback(
    async (offset: number) => {
      if (!currentData) return;

      setIsLoading(true);
      try {
        const result = await callTool(TOOL_NAMES.web, {
          query: currentData.query,
          count: currentData.pageSize ?? currentData.count ?? 10,
          offset,
          ...(typeof justification === 'string' ? { justification } : {}),
          ...(typeof freshness === 'string' ? { freshness } : {}),
        });
        const newData = extractToolStructuredContent<WebSearchData>(result);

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
    (results: ContextResult[]) => {
      setContextResults(results);

      // Expose selected results to the model via widgetState
      setWidgetState({
        modelContent: {
          selectedResults: results.map((r, idx) => ({
            index: idx + 1,
            title: r.title,
            domain: r.domain,
            description: r.description,
            url: r.url,
          })),
          count: results.length,
        },
      });
    },
    [setWidgetState],
  );

  // Derive initial loading state: tool invoked (has input) but no result yet
  const hasData = Boolean(currentData);
  const isInitialLoading = toolInput !== null && !hasData;
  const loadingQuery = query;

  const props: WebSearchAppProps = {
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
    contextResults,
    onContextChange: canSetWidgetState ? handleContextChange : undefined,
  };

  return <WebSearchApp {...props} />;
}
