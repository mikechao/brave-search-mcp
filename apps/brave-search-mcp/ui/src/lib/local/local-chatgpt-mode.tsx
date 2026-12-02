/**
 * Local Search - ChatGPT mode with pagination and context selection support
 * Uses custom useOpenAiGlobal hook for reactive updates
 */
import type { LocalSearchAppProps } from './LocalSearchApp';
import type { ContextPlace, LocalSearchData } from './types';
import { useCallback, useState } from 'react';
import { TOOL_NAMES } from '#tool-catalog';
import { useOpenAiAppTheme } from '../../hooks/useAppTheme';
import {
  extractToolStructuredContent,
  useChatGptBridge,
  useChatGptSearchData,
} from '../../hooks/useChatGptBridge';
import LocalSearchApp from './LocalSearchApp';

/**
 * ChatGPT mode wrapper with context selection and pagination support
 */
export default function LocalChatGPTMode() {
  useOpenAiAppTheme();

  const { toolInput, query, data: initialData } = useChatGptSearchData<LocalSearchData>();
  const justification = toolInput?.justification;

  const [contextPlaces, setContextPlaces] = useState<ContextPlace[]>([]);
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
  } = useChatGptBridge<LocalSearchData>({
    toolInputQuery: query,
    initialData,
  });

  // Pagination handler - calls the local search tool with new offset
  const handleLoadPage = useCallback(
    async (offset: number) => {
      if (!currentData) return;

      setIsLoading(true);
      try {
        const result = await callTool(TOOL_NAMES.local, {
          query: currentData.query,
          count: currentData.pageSize ?? currentData.count ?? 10,
          offset,
          ...(typeof justification === 'string' ? { justification } : {}),
        });
        const newData = extractToolStructuredContent<LocalSearchData>(result);

        if (newData) {
          setPagedOutput(newData);
        }
      } catch (err) {
        console.error('Failed to load page:', err);
      } finally {
        setIsLoading(false);
      }
    },
    [callTool, currentData, justification, setIsLoading, setPagedOutput],
  );

  // Context selection handler - updates widgetState for model access
  const handleContextChange = useCallback(
    (places: ContextPlace[]) => {
      setContextPlaces(places);

      // Expose selected places to the model via widgetState
      setWidgetState({
        modelContent: {
          selectedPlaces: places.map((p, idx) => ({
            index: idx + 1,
            name: p.name,
            address: p.address,
            phone: p.phone,
            rating: p.rating,
          })),
          count: places.length,
        },
      });
    },
    [setWidgetState],
  );

  // Derive initial loading state: tool invoked (has input) but no result yet
  const hasData = Boolean(currentData);
  const isInitialLoading = toolInput !== null && !hasData;
  const loadingQuery = query;

  const props: LocalSearchAppProps = {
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
    contextPlaces,
    onContextChange: canSetWidgetState ? handleContextChange : undefined,
  };

  return <LocalSearchApp {...props} />;
}
